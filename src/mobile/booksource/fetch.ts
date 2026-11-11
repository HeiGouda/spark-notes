import { invoke } from "@tauri-apps/api/core";

/** `bs_fetch` 的返回：解码前的原始响应 */
interface RawPage {
  status: number;
  finalUrl: string;
  contentType: string;
  /** base64 */
  bodyB64: string;
}

export interface Page {
  status: number;
  url: string;
  contentType: string;
  text: string;
}

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** 强制用某个编码解码（书源里的 charset 选项） */
  charset?: string;
}

/** 响应/文件都是 base64 过来的，前端自己解码成字节 */
export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function canonCharset(label: string): string {
  const name = label.toLowerCase().replace(/_/g, "-");
  if (name === "utf8") return "utf-8";
  return name;
}

/** 响应头或 meta 里写了编码才返回；没写就返回空，交给调用方在 utf-8 / gbk 之间试 */
function sniffCharset(bytes: Uint8Array, contentType: string): string {
  const fromHeader = /charset\s*=\s*["']?([\w.-]+)/i.exec(contentType);
  if (fromHeader) return canonCharset(fromHeader[1]);
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 8192));
  const meta =
    /<meta[^>]+charset\s*=\s*["']?([\w.-]+)/i.exec(head) ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w.-]+)/i.exec(head);
  return meta ? canonCharset(meta[1]) : "";
}

/** 依次尝试 utf-8 / gbk；社区书源里两种都有 */
export function decodeBytes(bytes: Uint8Array, charset?: string): string {
  // 文件里常见的 BOM 会让 JSON.parse 直接报错，这里先去掉
  const clean = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  const labels = charset ? [charset, "utf-8", "gbk"] : ["utf-8", "gbk"];
  for (const label of labels) {
    try {
      return new TextDecoder(label, { fatal: true }).decode(clean);
    } catch {
      // 换下一个编码再试
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(clean);
}

function decodeWith(bytes: Uint8Array, label: string, fatal: boolean): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 页面解码。声明了编码就按声明来；没声明时先按严格 utf-8，
 * 失败再试 gbk。老站经常不写 charset，直接按 utf-8 读会把正文解成乱码。
 */
export function decodePageBytes(bytes: Uint8Array, contentType: string, charset?: string): string {
  const clean = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  const declared = canonCharset(charset || sniffCharset(clean, contentType));
  if (declared) {
    return decodeWith(clean, declared, false) ?? new TextDecoder("utf-8", { fatal: false }).decode(clean);
  }
  return (
    decodeWith(clean, "utf-8", true) ??
    decodeWith(clean, "gbk", true) ??
    new TextDecoder("utf-8", { fatal: false }).decode(clean)
  );
}

/** 抓原始字节。封面这类二进制不能按文本解码。非 2xx 直接失败。 */
export async function fetchBytes(url: string): Promise<Uint8Array> {
  const raw = await invoke<RawPage>("bs_fetch", {
    url,
    method: "GET",
    headers: null,
    body: null,
  });
  if (raw.status >= 400) throw new Error(`请求失败 ${raw.status}`);
  return decodeBase64(raw.bodyB64);
}

/** 目录、正文重试时可以提前停，也可以在测试里换成不等待的 sleep。 */
export interface FetchRetryControl {
  /** 返回 true 就不再发起下一次。已经发出去的那一次会走完。 */
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /**
   * 正文每一页发出去之前问一声。返回 true 就不再请求后面的页。
   * 已经发出去的那一页会走完。这里不改变重试次数，也不改变哪些错误会重试。
   */
  yieldPage?: () => boolean;
}

/** 两次重试之间的间隔：第一次失败后再等 0.4 秒，第二次失败后再等 1 秒。 */
const RETRY_GAPS_MS = [400, 1000];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message;
  return "";
}

/** 超时、连不上、读响应中断。规则写错、内网拒绝、重定向问题不在这里。 */
function isRetryableFetchError(error: unknown): boolean {
  const text = errorText(error);
  if (!text) return false;
  if (/不允许访问|地址格式不对|地址是空|重定向次数|重定向发生|重定向地址/.test(text)) return false;
  const status = /\b([45]\d\d)\b/.exec(text);
  if (status?.[1] && status[1] !== "429" && status[1].startsWith("4")) return false;
  if (/请求失败[:：]|读取响应失败[:：]|请求中断[:：]/.test(text)) return true;
  return /timed?\s*out|timeout|econnreset|econnrefused|enotfound|eai_again|enetunreach|ehostunreach|epipe|econnaborted|network|socket hang up|connection (?:refused|reset|aborted|closed)|fetch failed|failed to fetch|\bdns\b/i.test(text);
}

/** 429 和 5xx 再试。其它 4xx 原样返回，调用方按失败处理。 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * 在一次抓取旁边重试。最多 3 次（含第一次），中间用定时器让出 UI。
 * 搜索不走这里。
 */
export async function fetchWithRetry(run: () => Promise<Page>, retry: FetchRetryControl = {}): Promise<Page> {
  const sleep = retry.sleep ?? delay;
  let lastPage: Page | undefined;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      if (retry.shouldStop?.()) break;
      await sleep(RETRY_GAPS_MS[attempt - 1] ?? 1000);
      if (retry.shouldStop?.()) break;
    }
    try {
      const page = await run();
      if (!isRetryableStatus(page.status)) return page;
      lastPage = page;
      lastError = undefined;
    } catch (error) {
      if (!isRetryableFetchError(error)) throw error;
      lastError = error;
      lastPage = undefined;
    }
  }
  if (lastError !== undefined) throw lastError;
  if (lastPage) return lastPage;
  throw new Error("请求失败");
}

/** 抓一个页面。非 2xx 不抛错，交给上层判断（校验失败原因里要带状态码）。 */
export async function fetchPage(url: string, opts: FetchOptions = {}): Promise<Page> {
  const raw = await invoke<RawPage>("bs_fetch", {
    url,
    method: opts.method ?? "GET",
    headers: opts.headers ? Object.entries(opts.headers) : null,
    body: opts.body ?? null,
  });
  const bytes = decodeBase64(raw.bodyB64);
  return {
    status: raw.status,
    url: raw.finalUrl || url,
    contentType: raw.contentType,
    text: decodePageBytes(bytes, raw.contentType, opts.charset),
  };
}

/** 书源 header 字段是 JSON 字符串；导入时也可能已经是对象。坏 JSON 就当没有 */
export function headersOf(srcHeader: string | Record<string, unknown> | null | undefined): Record<string, string> {
  if (!srcHeader) return {};
  try {
    const parsed: unknown = typeof srcHeader === "string" ? JSON.parse(srcHeader) : srcHeader;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    }
    return out;
  } catch {
    return {};
  }
}
