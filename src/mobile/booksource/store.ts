import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { bundledCatalogText } from "./bundledCatalog";
import { applyDefaultCatalog } from "./seed";
import { type BookSource, EMPTY_HEALTH, type SourceHealth, groupsOf, healthOf, ruleHash } from "./types";
import { type VerifyResult, reasonText } from "./verify";

/** 书源列表：内存里只有一份，页面之间共享 */
const sources = ref<BookSource[]>([]);
const ready = ref(false);
const saving = ref(false);
const checking = ref(false);
let loading: Promise<void> | null = null;
/** 读失败时不能再写，否则一次空列表会把原来的书源文件盖掉 */
let loadOk = false;
let loadError = "";
let writeChain: Promise<void> = Promise.resolve();

/** 文件可能被手改过、也可能是旧版本存的：尽量补全成合法结构，坏数据直接丢 */
function normalize(raw: unknown): BookSource | null {
  if (!raw || typeof raw !== "object") return null;
  const src = raw as BookSource;
  const url = String(src.bookSourceUrl ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const health: SourceHealth = { ...EMPTY_HEALTH, ...(src.health ?? {}) };
  const out: BookSource = {
    ...src,
    bookSourceUrl: url,
    bookSourceName: String(src.bookSourceName ?? "").trim() || url.replace(/^https?:\/\//, ""),
    enabled: src.enabled !== false,
    lastUpdateTime: Number(src.lastUpdateTime ?? 0) || 0,
    health,
  };
  if (!health.ruleHash) health.ruleHash = ruleHash(out);
  return out;
}

async function load(): Promise<void> {
  try {
    const text = await invoke<string>("bs_load");
    const parsed: unknown = JSON.parse(text || "[]");
    if (!Array.isArray(parsed)) {
      loadOk = false;
      loadError = "书源文件不是列表";
      sources.value = [];
      return;
    }
    const loaded = parsed.map(normalize).filter((s): s is BookSource => s !== null);
    sources.value = loaded;
    loadOk = true;
    loadError = "";
    // 删掉只属于旧内置、且不在新清单里的地址，再补新清单里还没有的。
    // 解析失败就保持刚读到的列表，不写盘，也不删已有书源。
    const merged = applyDefaultCatalog(loaded, bundledCatalogText());
    if (merged.added > 0 || merged.removed > 0) {
      const old = new Set(loaded);
      sources.value = merged.list.map((s) => (old.has(s) ? s : normalize(s))).filter((s): s is BookSource => s !== null);
      try {
        await persist();
      } catch {
        // 补写失败先留在内存里，下次打开再写。不要清空，也不要把这次读盘判成失败。
      }
    }
  } catch (e) {
    // 读不出来就当空库，不让整页崩掉；同时禁止保存，避免把磁盘上的书源盖成 []
    if (!loadOk) {
      loadError = e instanceof Error && e.message ? e.message : "读取书源失败";
      sources.value = [];
    }
  } finally {
    ready.value = true;
  }
}

async function init(): Promise<void> {
  loading ??= load();
  await loading;
}

function blockedSave(): Error {
  return new Error(
    loadError ? `书源没读出来（${loadError}），已取消保存，避免覆盖原来的文件` : "书源没读出来，已取消保存，避免覆盖原来的文件",
  );
}

async function persist(): Promise<void> {
  if (!loadOk) throw blockedSave();
  // 在排队之前就拍下内容。后一次保存必须等前一次写完，不然后写入的旧内容会盖住新的
  const json = JSON.stringify(sources.value);
  const job = writeChain.then(async () => {
    saving.value = true;
    try {
      await invoke("bs_save", { json });
    } finally {
      saving.value = false;
    }
  });
  writeChain = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

async function ensureLoaded(): Promise<void> {
  await init();
  if (!loadOk) throw blockedSave();
}

function groups(): string[] {
  const set = new Set<string>();
  for (const s of sources.value) for (const g of groupsOf(s)) set.add(g);
  return [...set].sort((a, b) => a.localeCompare(b, "zh"));
}

const stats = computed(() => ({
  total: sources.value.length,
  enabled: sources.value.filter((s) => s.enabled).length,
  broken: sources.value.filter((s) => healthOf(s).state === "quarantined" || (!s.enabled && healthOf(s).failStreak > 0)).length,
}));

/** 写入一条或多条（按 bookSourceUrl 覆盖） */
async function upsert(list: BookSource[]): Promise<void> {
  await ensureLoaded();
  const map = new Map(sources.value.map((s) => [s.bookSourceUrl, s]));
  for (const item of list) {
    const normalized = normalize(item);
    if (!normalized) continue;
    const old = map.get(normalized.bookSourceUrl);
    if (old) {
      // 保留原有的检测记录，换了规则就重置指纹
      normalized.health = { ...healthOf(old), ruleHash: ruleHash(normalized) };
    }
    map.set(normalized.bookSourceUrl, normalized);
  }
  sources.value = [...map.values()];
  await persist();
}

async function remove(urls: string[]): Promise<number> {
  await ensureLoaded();
  const set = new Set(urls);
  const before = sources.value.length;
  sources.value = sources.value.filter((s) => !set.has(s.bookSourceUrl));
  await persist();
  return before - sources.value.length;
}

async function setEnabled(url: string, enabled: boolean): Promise<void> {
  await ensureLoaded();
  const src = sources.value.find((s) => s.bookSourceUrl === url);
  if (!src) return;
  src.enabled = enabled;
  // 手动打开了就当作「我要再给它一次机会」，清掉失效标记
  if (enabled && src.health) {
    src.health.state = "active";
    src.health.failStreak = 0;
    src.health.lastFailReason = "";
  }
  await persist();
}

/** 把一次校验结果写回内存（批量检测时不要每条都落盘，最后调一次 save） */
function applyVerify(url: string, result: VerifyResult): void {
  const src = sources.value.find((s) => s.bookSourceUrl === url);
  if (!src) return;
  const now = Date.now();
  const health: SourceHealth = { ...healthOf(src), lastCheckMs: now, ruleHash: ruleHash(src) };
  if (result.ok) {
    health.failStreak = 0;
    health.lastOkMs = now;
    health.lastFailReason = "";
    health.state = "active";
  } else {
    health.failStreak += 1;
    health.lastFailReason = reasonText(result);
    if (health.failStreak >= 2) {
      health.state = "quarantined";
      src.enabled = false;
    }
  }
  src.health = health;
}

/** 整体替换（导入用） */
async function replaceAll(list: BookSource[]): Promise<void> {
  await ensureLoaded();
  sources.value = list.map(normalize).filter((s): s is BookSource => s !== null);
  await persist();
}

async function updateGroup(url: string, group: string): Promise<void> {
  await ensureLoaded();
  const src = sources.value.find((s) => s.bookSourceUrl === url);
  if (!src) return;
  src.bookSourceGroup = group;
  await persist();
}

export function useBookSources() {
  return {
    sources,
    ready,
    saving,
    checking,
    stats,
    init,
    save: persist,
    groups,
    upsert,
    remove,
    setEnabled,
    applyVerify,
    replaceAll,
    updateGroup,
  };
}
