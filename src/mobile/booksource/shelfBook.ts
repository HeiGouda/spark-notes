import { reactive } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { load } from "@tauri-apps/plugin-store";
import { mobileApi, type ShelfBook } from "../api";
import { toast } from "../nav";
import { sectionHtml } from "../reader/txt";
import { continueNear, remapDownloaded, sortSourceChapters, titlesMatch } from "./chapterOrder";
import { absoluteCover, catalogCollapsed, chapterLink, ContentPaused, loadBookInfo, loadChapters, loadContent, normalizeTarget, sourceScope, type Chapter } from "./engine";
import { plainText, UnsupportedRuleError, type RuleScope } from "./rule";
import { startLiveSearch } from "./search";
import { fetchBytes, type FetchRetryControl } from "./fetch";
import { compressCover } from "../reader/cover";
import { useBookSources } from "./store";
import type { BookSource } from "./types";

/**
 * 从书源加进书架的书。
 *
 * 先落一本 txt，目录记在旁边。阅读用现有阅读器按章打开：这一章还没有就现抓，
 * 不必等整本下完。批量下载在这个模块里跑，离开阅读页也不会停。
 * 抓到的章节写回书架上的同一本 txt。同一本同时只写一笔，静默预取会合并。
 */

const CHAPTER_MARK = "<<<spark-chapter>>>";
const BODY_MARK = "<<<spark-body>>>";

export type DownloadMode = "rest" | "all";

export interface SourceChapter {
  title: string;
  url: string;
}

export interface StoredSourceBook {
  shelfId: string;
  sourceUrl: string;
  bookUrl: string;
  name: string;
  author: string;
  sourceName: string;
  tocUrl: string;
  path: string;
  /** 加入时的封面地址。书架上的图存在封面缓存里，这里留着下次还能再取 */
  coverUrl?: string;
  chapters: SourceChapter[];
}

export interface SourceJob {
  mode: DownloadMode;
  from: number;
  done: number;
  total: number;
  title: string;
  failed: number;
  running: boolean;
}

export interface TocLimit {
  maxPages?: number;
  enough?: number;
}

interface TocLoaded {
  name: string;
  author: string;
  tocUrl: string;
  chapters: Chapter[];
  coverUrl?: string;
  /** 规则只命中了整页这一个节点 */
  wholePage?: boolean;
}

/** 和书源检测一样：够 3 章或最多 8 页，只用来判断这个源抽不抽得出章节。 */
const PROBE_LIMIT: TocLimit = { enough: 3, maxPages: 8 };
/** 一个候选源的轻量探测时限。超时就换下一个。 */
const PROBE_MS = 12_000;
/** 静默预取凑满这么多章，或大约 1.5 秒，再把整本 txt 写一次。阅读中的当前章不等这个间隔。 */
const WRITE_EVERY = 4;
const WRITE_GAP_MS = 1500;

export interface AddSourceInput {
  source: BookSource;
  bookUrl: string;
  name: string;
  author: string;
  intro?: string;
  coverUrl?: string;
  kind?: string;
  tocUrl?: string;
  chapters?: SourceChapter[];
  /**
   * 详情页还在翻目录时，加入等这一份，不要再爬一遍。
   * 解析完的章节仍通过 chapters 带上，请求失败时用已经拿到的那些。
   */
  pendingChapters?: Promise<readonly { title: string; url: string }[]>;
  /** 已经从别的源接过来，不要再递归找 */
  adopted?: boolean;
}

export interface SameBookHit {
  source: BookSource;
  name: string;
  author: string;
  bookUrl: string;
  intro?: string;
  coverUrl?: string;
  kind?: string;
}

export interface AddResult {
  shelfId: string;
  already: boolean;
  book?: ShelfBook;
  /** 当前源没有目录，已经换成另一个能读的源 */
  switched?: boolean;
  sourceName?: string;
}

export interface SwitchSourceInput {
  source: BookSource;
  bookUrl: string;
  name: string;
  author: string;
  intro?: string;
}

export interface SwitchSourceResult {
  /** 换完后接着看的章节下标 */
  index: number;
  /** 对上并留下的已下载章数 */
  kept: number;
  /** 换之前有没有已下载正文 */
  had: boolean;
  /** 当前章在新目录里对得上。对不上时 index 是原来的位置附近 */
  aligned: boolean;
}

export interface SourceDeps {
  loadContent(source: BookSource, url: string, scope?: RuleScope, retry?: FetchRetryControl): Promise<string>;
  findSource(url: string): Promise<BookSource | undefined> | BookSource | undefined;
  readText(path: string): Promise<string>;
  /** updateCatalog 为 false 时只覆盖这一本 txt，不重写书架目录 */
  writeText(id: string, content: string, updateCatalog?: boolean): Promise<void>;
  loadRecords(): Promise<StoredSourceBook[]>;
  saveRecords(records: StoredSourceBook[]): Promise<void>;
  importText(name: string, content: string): Promise<ShelfBook>;
  bookPath(id: string): Promise<string>;
  loadToc(
    source: BookSource,
    hit: { name: string; author: string; bookUrl: string; intro: string; coverUrl?: string; kind?: string },
    limit?: TocLimit,
  ): Promise<TocLoaded>;
  /**
   * 按书名在其他已启用书源里找。
   * `onHit` 在一条书名对上时立刻调用，返回 true 就不用再搜后面的源。
   * 测试可以不调用 `onHit`，只返回结果数组。
   */
  searchSame?(keyword: string, except: BookSource, onHit?: (hit: SameBookHit) => boolean | Promise<boolean>): Promise<SameBookHit[]>;
  /** 把网络封面写进书架已有的封面缓存。失败就当这本书没有封面 */
  saveCover?(id: string, url: string): Promise<void>;
  /** 封面写进缓存之后刷新书架上的图 */
  onCover?(id: string): void;
  notify(message: string): void;
}

interface Slot {
  promise: Promise<string>;
  resolve: (text: string) => void;
  readers: number;
}

interface Task {
  gen: number;
  pumping: boolean;
  /** 阅读章单独一条请求，不跟在静默预取后面 */
  reading: boolean;
  readerDone: Promise<void>;
  resolveReader: () => void;
  bulkStop: boolean;
  bulk: number[];
  planned: Set<number>;
  counted: Set<number>;
  /** 阅读页前后各 20 章。离开阅读页就清掉，不影响用户点的下载 */
  warm: number[];
  /** stopWarm 加一。正在重试的预取看到变化就停，不再请求 */
  warmGen: number;
  slots: Map<number, Slot>;
  /** 已经发出去的章节，阅读和后台不要各抓一次 */
  inflight: Set<number>;
}

interface WriteGate {
  dirty: boolean;
  soon: boolean;
  force: boolean;
  catalog: boolean;
  switchWrite: boolean;
  catalogSynced: boolean;
  since: number;
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  tail: Promise<void>;
}

function plainChapter(chapter: SourceChapter): SourceChapter {
  return { title: chapter.title, url: chapter.url };
}

function linkedChapters(chapters: readonly { title: string; url: string }[]): SourceChapter[] {
  return chapters.map(plainChapter).filter((chapter) => chapterLink(chapter.url));
}

/** 有带链接的章节，并且不是整页被收成一个节点。 */
function readableToc(loaded: { chapters: readonly { title: string; url: string }[]; wholePage?: boolean }): boolean {
  if (loaded.wholePage || catalogCollapsed(loaded.chapters)) return false;
  return linkedChapters(loaded.chapters).length > 0;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("这一源超时")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function addKey(sourceUrl: string, bookUrl: string): string {
  return `${sourceUrl}\n${bookUrl}`;
}

function withoutMarks(text: string): string {
  return text.split(CHAPTER_MARK).join("〈spark-chapter〉").split(BODY_MARK).join("〈spark-body〉");
}

/** 还没下过的章节。rest 从当前章开始，all 从第一章开始。 */
export function planDownload(count: number, mode: DownloadMode, from: number, have: ReadonlySet<number>): number[] {
  const raw = Number.isFinite(from) ? Math.floor(from) : 0;
  const start = mode === "all" ? 0 : Math.min(Math.max(0, raw), count);
  const out: number[] = [];
  for (let i = start; i < count; i++) {
    if (!have.has(i)) out.push(i);
  }
  return out;
}

/** 写成一本 txt。章节下标写在标记里，标题不像「第X章」也能对回去。 */
export function renderSourceTxt(book: Pick<StoredSourceBook, "name" | "author" | "sourceName" | "chapters">, texts: ReadonlyMap<number, string>): string {
  const lines = [book.name.trim() || "未命名"];
  if (book.author.trim()) lines.push(`作者：${book.author.trim()}`);
  if (book.sourceName.trim()) lines.push(`来源：${book.sourceName.trim()}`);
  lines.push("");
  const indexes = [...texts.keys()].filter((index) => (texts.get(index) ?? "").trim()).sort((a, b) => a - b);
  for (const index of indexes) {
    const title = (book.chapters[index]?.title || `第${index + 1}章`).replace(/\s+/g, " ").trim() || `第${index + 1}章`;
    const body = withoutMarks(texts.get(index) ?? "").trim();
    lines.push(CHAPTER_MARK, String(index), title, BODY_MARK, body, "");
  }
  return lines.join("\n");
}

/** 从 txt 里把已经写下的章节取回来。下标对不上的片段丢掉。 */
export function parseSourceTxt(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  const parts = raw.split(`\n${CHAPTER_MARK}\n`);
  const mark = `\n${BODY_MARK}\n`;
  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i];
    const bodyAt = chunk.indexOf(mark);
    if (bodyAt < 0) continue;
    const index = Number(chunk.slice(0, bodyAt).split("\n")[0]?.trim() ?? "");
    if (!Number.isInteger(index) || index < 0) continue;
    const text = chunk.slice(bodyAt + mark.length).replace(/\s+$/, "");
    if (text) out.set(index, text);
  }
  return out;
}

function isStored(raw: unknown): raw is StoredSourceBook {
  if (!raw || typeof raw !== "object") return false;
  const item = raw as StoredSourceBook;
  if (typeof item.shelfId !== "string" || !item.shelfId) return false;
  if (typeof item.sourceUrl !== "string" || typeof item.bookUrl !== "string") return false;
  if (!Array.isArray(item.chapters)) return false;
  return item.chapters.every((chapter) => chapter && typeof chapter.title === "string" && typeof chapter.url === "string");
}

export class SourceLibrary {
  readonly records = reactive<Record<string, StoredSourceBook>>({});
  readonly jobs = reactive<Record<string, SourceJob>>({});
  /** 已经有正文的章节。目录用它把已下载的显示成正文色，没下载的显示成灰色。 */
  readonly have = reactive<Record<string, Record<number, true>>>({});
  /** 正在给某一本换能读的源。只有这一本的加入按钮显示「换源中」。 */
  readonly switching = reactive<{ on: boolean; keys: Record<string, true> }>({ on: false, keys: {} });

  private switchingDepth = 0;
  private readonly texts = new Map<string, Map<number, string>>();
  /** 换源前的正文，按旧下标。新目录接上之前，旧阅读页翻页还用它，不写进新目录。 */
  private readonly staleTexts = new Map<string, Map<number, string>>();
  /** 换源时加一。已经发出去的旧章节请求回来后不再写入。 */
  private readonly stamps = new Map<string, number>();
  private readonly tasks = new Map<string, Task>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly writeGates = new Map<string, WriteGate>();
  private readonly hydrated = new Set<string>();
  private readonly dropped = new Set<string>();
  private readonly adding = new Map<string, Promise<AddResult>>();
  private readonly saveWarned = new Set<string>();
  private saving: Promise<void> = Promise.resolve();
  private ready: Promise<void> | null = null;

  constructor(private readonly deps: SourceDeps) {}

  init(): Promise<void> {
    if (!this.ready) {
      this.ready = this.load().catch((e: unknown) => {
        this.ready = null;
        throw e;
      });
    }
    return this.ready;
  }

  record(id: string): StoredSourceBook | undefined {
    return this.records[id];
  }

  find(sourceUrl: string, bookUrl: string): StoredSourceBook | undefined {
    return Object.values(this.records).find((item) => item.sourceUrl === sourceUrl && item.bookUrl === bookUrl);
  }

  chapterText(id: string, index: number): string | undefined {
    return this.texts.get(id)?.get(index);
  }

  /** 等这一本的 txt 写完。还没到点的合并写入也会立刻刷出去。测试用来确认章节已经落盘。 */
  flush(id?: string): Promise<void> {
    const ids = id ? [id] : [...this.writeGates.keys()];
    for (const item of ids) {
      const gate = this.writeGates.get(item);
      if (!gate) continue;
      if (gate.timer) {
        clearTimeout(gate.timer);
        gate.timer = null;
      }
      if (gate.dirty) gate.soon = true;
      this.planWrite(item);
    }
    if (id) return this.settleWrite(id);
    return Promise.all(ids.map((item) => this.settleWrite(item))).then(() => undefined);
  }

  async add(input: AddSourceInput): Promise<AddResult> {
    const key = `${input.source.bookSourceUrl}\n${input.bookUrl}`;
    const pending = this.adding.get(key);
    if (pending) return pending;
    const run = this.insert(input).finally(() => {
      if (this.adding.get(key) === run) this.adding.delete(key);
    });
    this.adding.set(key, run);
    return run;
  }

  /** 打开某一章。没有正文就去抓，只等这一章，不等整本。 */
  readChapter(id: string, index: number): Promise<string> {
    return this.openChapter(id, index);
  }

  /**
   * 换成另一个书源。目录按新源重拉并排序。
   * 已经下过、标题或章节号对得上的正文留在新目录里，对不上的下次再下。
   * 拉目录期间不改这本书，阅读页可以继续用旧目录。
   */
  async switchSource(id: string, input: SwitchSourceInput, from: number | (() => number)): Promise<SwitchSourceResult> {
    await this.hydrate(id);
    const meta = this.records[id];
    if (!meta || this.dropped.has(id)) throw new Error("这本书不是从书源加入的");
    const bookUrl = input.bookUrl.trim();
    if (!bookUrl) throw new Error("没有这本书的地址");
    if (meta.sourceUrl === input.source.bookSourceUrl && meta.bookUrl === bookUrl) {
      const at = this.place(from, meta.chapters.length);
      const size = this.texts.get(id)?.size ?? 0;
      return { index: at, kept: size, had: size > 0, aligned: true };
    }
    const taken = Object.values(this.records).some(
      (item) => item.shelfId !== id && !this.dropped.has(item.shelfId) && item.sourceUrl === input.source.bookSourceUrl && item.bookUrl === bookUrl,
    );
    if (taken) throw new Error("这个书源上的这本书已经在书架里");
    const loaded = await this.deps.loadToc(input.source, {
      name: input.name.trim() || meta.name,
      author: input.author.trim() || meta.author,
      bookUrl,
      intro: input.intro ?? "",
    });
    if (this.dropped.has(id) || this.records[id] !== meta) throw new Error("这本书已从书架移除");
    const chapters = sortSourceChapters(loaded.chapters.map(plainChapter).filter((chapter) => chapterLink(chapter.url)));
    if (!chapters.length) throw new Error("目录是空的，这个源可能已经失效");
    return this.commitSource(id, meta, input, bookUrl, loaded.tocUrl || bookUrl, chapters, from);
  }

  /** 换源后的新阅读页已经接上，旧正文可以放开。 */
  releaseStale(id: string) {
    this.staleTexts.delete(id);
  }

  /**
   * 后台下载。离开页面不用取消：任务挂在这个对象上，不挂在页面上。
   * rest 从 from 开始，all 从第一章开始。已经在文件里的章会跳过。
   */
  async download(id: string, mode: DownloadMode, from: number): Promise<void> {
    await this.hydrate(id);
    const meta = this.records[id];
    if (!meta || this.dropped.has(id)) throw new Error("这本书不是从书源加入的");
    const have = new Set(this.texts.get(id)?.keys() ?? []);
    const plan = planDownload(meta.chapters.length, mode, from, have);
    const task = this.task(id);
    task.gen += 1;
    task.bulkStop = false;
    task.bulk = [...plan];
    task.planned = new Set(plan);
    task.counted = new Set();
    if (!plan.length) {
      this.jobs[id] = { mode, from, done: 0, total: 0, title: "", failed: 0, running: false };
      this.deps.notify("已经下完了");
      return;
    }
    this.jobs[id] = {
      mode,
      from,
      done: 0,
      total: plan.length,
      title: meta.chapters[plan[0]]?.title ?? "",
      failed: 0,
      running: true,
    };
    void this.pump(id);
  }

  /** 停掉批量下载。正在看的那一章如果还没回来，仍会抓完。 */
  stop(id: string) {
    const task = this.tasks.get(id);
    if (!task) return;
    task.gen += 1;
    task.bulkStop = true;
    task.bulk = [];
    const job = this.jobs[id];
    if (job) job.running = false;
    void this.pump(id);
  }

  forget(id: string) {
    const task = this.tasks.get(id);
    if (task) {
      task.gen += 1;
      task.bulkStop = true;
      task.bulk = [];
      task.warm = [];
      for (const slot of task.slots.values()) slot.resolve("（这本书已从书架移除）");
      task.slots.clear();
    }
    this.dropped.add(id);
    const gate = this.writeGates.get(id);
    if (gate?.timer) {
      clearTimeout(gate.timer);
      gate.timer = null;
    }
    if (gate) gate.dirty = false;
    delete this.records[id];
    delete this.jobs[id];
    delete this.have[id];
    this.texts.delete(id);
    this.staleTexts.delete(id);
    this.hydrated.delete(id);
    void this.persist();
  }

  async hydrate(id: string): Promise<void> {
    await this.init();
    if (this.hydrated.has(id) || this.dropped.has(id)) return;
    const meta = this.records[id];
    if (!meta) return;
    try {
      const path = meta.path || (await this.deps.bookPath(id));
      const parsed = parseSourceTxt(await this.deps.readText(path));
      const map = this.texts.get(id) ?? new Map<number, string>();
      for (const [index, text] of parsed) {
        if (!map.has(index)) map.set(index, text);
      }
      this.texts.set(id, map);
      for (const index of map.keys()) this.markHave(id, index);
    } catch {
      // 文件暂时读不出来就当还没下过，打开章节时再抓
    }
    this.hydrated.add(id);
  }

  /** 现有阅读器能打开的书。每一章第一次显示时才取正文。 */
  readerBook(id: string) {
    const meta = this.records[id];
    if (!meta) throw new Error("这本书不是从书源加入的");
    const sourceUrl = meta.sourceUrl;
    const chapters = meta.chapters;
    return {
      dir: "ltr" as const,
      metadata: { title: meta.name, author: meta.author },
      toc: chapters.map((chapter, index) => ({ label: chapter.title, href: String(index) })),
      sections: chapters.map((chapter, index) => ({
        id: index,
        linear: "yes" as const,
        size: 1000,
        load: async () => {
          const html = sectionHtml({ title: chapter.title, text: await this.readPinned(id, index, sourceUrl, chapter.url) });
          return URL.createObjectURL(new Blob([html], { type: "text/html" }));
        },
        createDocument: async () => {
          const html = sectionHtml({ title: chapter.title, text: await this.readPinned(id, index, sourceUrl, chapter.url) });
          return new DOMParser().parseFromString(html, "text/html");
        },
      })),
      resolveHref: (href: string) => ({ index: Number(href) || 0 }),
      splitTOCHref: (href: string) => [Number(href) || 0, null] as [number, null],
      getTOCFragment: (doc: Document) => doc.body ?? doc.documentElement,
    };
  }

  private async load(): Promise<void> {
    const list = await this.deps.loadRecords();
    for (const item of list) this.records[item.shelfId] = { ...item, coverUrl: typeof item.coverUrl === "string" ? item.coverUrl : "" };
  }

  private persist(): Promise<void> {
    const run = this.saving.then(async () => {
      const plain = Object.values(this.records).map((item) => ({
        shelfId: item.shelfId,
        sourceUrl: item.sourceUrl,
        bookUrl: item.bookUrl,
        name: item.name,
        author: item.author,
        sourceName: item.sourceName,
        tocUrl: item.tocUrl,
        path: item.path,
        coverUrl: item.coverUrl ?? "",
        chapters: item.chapters.map(plainChapter),
      }));
      await this.deps.saveRecords(plain);
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  private async insert(input: AddSourceInput): Promise<AddResult> {
    await this.init();
    const existing = this.find(input.source.bookSourceUrl, input.bookUrl);
    if (existing && !this.dropped.has(existing.shelfId)) {
      try {
        await this.deps.bookPath(existing.shelfId);
        if (!input.adopted) return { shelfId: existing.shelfId, already: true };
        return {
          shelfId: existing.shelfId,
          already: true,
          switched: true,
          sourceName: plainText(input.source.bookSourceName) || input.source.bookSourceName,
        };
      } catch {
        this.forget(existing.shelfId);
      }
    }
    let name = plainText(input.name).trim() || input.name.trim() || "未命名";
    let author = plainText(input.author).trim() || input.author.trim();
    let tocUrl = input.tocUrl || input.bookUrl;
    let coverUrl = absoluteCover(input.coverUrl, input.bookUrl);
    const given = linkedChapters(input.chapters ?? []);
    // 详情页已经看到的目录按原样入库，短篇真有 1 章也照存。没给目录才现拉这一源。
    let chapters = input.adopted || given.length ? given : [];
    let failure: unknown;
    if (input.pendingChapters) {
      try {
        const loaded = linkedChapters(await input.pendingChapters);
        chapters = loaded.length ? loaded : given;
      } catch (e) {
        failure = e;
        chapters = given;
      }
    } else if (!chapters.length && !input.adopted) {
      try {
        const loaded = await this.deps.loadToc(input.source, {
          name,
          author,
          bookUrl: input.bookUrl,
          intro: input.intro ?? "",
          coverUrl,
          kind: input.kind,
        });
        if (loaded.name.trim()) name = plainText(loaded.name).trim() || loaded.name.trim();
        if (loaded.author.trim()) author = plainText(loaded.author).trim() || loaded.author.trim();
        if (loaded.tocUrl) tocUrl = loaded.tocUrl;
        if (!coverUrl && loaded.coverUrl) coverUrl = absoluteCover(loaded.coverUrl, loaded.tocUrl || input.bookUrl);
        chapters = readableToc(loaded) ? linkedChapters(loaded.chapters) : [];
      } catch (e) {
        failure = e;
        chapters = [];
      }
    }
    if (!chapters.length && !input.adopted && this.deps.searchSame) {
      const alt = await this.adopt(input, name, author, coverUrl);
      if (alt) return this.insert(alt);
      if (failure instanceof UnsupportedRuleError) throw failure;
      throw new Error("没有找到能读的目录，加入失败");
    }
    if (!chapters.length) {
      if (failure instanceof Error) throw failure;
      throw new Error("目录是空的，这个源可能已经失效");
    }
    chapters = sortSourceChapters(chapters);
    const draft: StoredSourceBook = {
      shelfId: "",
      sourceUrl: input.source.bookSourceUrl,
      bookUrl: input.bookUrl,
      name,
      author,
      sourceName: plainText(input.source.bookSourceName) || input.source.bookSourceName,
      tocUrl,
      path: "",
      coverUrl,
      chapters,
    };
    const book = await this.deps.importText(`${name}-${input.source.bookSourceName}`, renderSourceTxt(draft, new Map()));
    let path = "";
    try {
      path = await this.deps.bookPath(book.id);
    } catch {
      path = "";
    }
    const stored: StoredSourceBook = { ...draft, shelfId: book.id, path };
    this.dropped.delete(book.id);
    this.records[book.id] = stored;
    this.texts.set(book.id, new Map());
    this.have[book.id] = {};
    this.hydrated.add(book.id);
    await this.persist();
    if (coverUrl) void this.cacheCover(book.id).catch(() => undefined);
    const sourceName = plainText(input.source.bookSourceName) || input.source.bookSourceName;
    if (!input.adopted) return { shelfId: book.id, already: false, book };
    return { shelfId: book.id, already: false, book, switched: true, sourceName };
  }

  /**
   * 当前这本书按现有目录读不了时，在其他已启用书源里找同名书。
   * 找到第一本能抽出带链接章节的源就返回，不加入书架。
   */
  async findReadable(input: AddSourceInput): Promise<AddSourceInput | null> {
    await this.init();
    const name = plainText(input.name).trim() || input.name.trim() || "未命名";
    const author = plainText(input.author).trim() || input.author.trim();
    return this.adopt(input, name, author, absoluteCover(input.coverUrl, input.bookUrl));
  }

  private pushSwitching(on: boolean, key = "") {
    if (on) {
      this.switchingDepth += 1;
      if (key) this.switching.keys[key] = true;
    } else {
      this.switchingDepth -= 1;
      if (key) delete this.switching.keys[key];
    }
    if (this.switchingDepth < 0) this.switchingDepth = 0;
    this.switching.on = this.switchingDepth > 0;
    if (!this.switching.on) {
      for (const name of Object.keys(this.switching.keys)) delete this.switching.keys[name];
    }
  }

  private async adopt(input: AddSourceInput, name: string, author: string, coverUrl: string): Promise<AddSourceInput | null> {
    if (!this.deps.searchSame) return null;
    const key = addKey(input.source.bookSourceUrl, input.bookUrl);
    this.pushSwitching(true, key);
    try {
      this.deps.notify("正在换一个能读的源");
      const seen = new Set<string>();
      let chosen: AddSourceInput | null = null;
      let tail = Promise.resolve();
      const take = (hit: SameBookHit): Promise<boolean> => {
        const run = tail.then(async () => {
          if (chosen) return true;
          try {
            const hitName = plainText(hit.name).trim() || hit.name.trim();
            if (!hitName || !titlesMatch(name, hitName)) return false;
            if (hit.source.bookSourceUrl === input.source.bookSourceUrl && hit.bookUrl === input.bookUrl) return false;
            const id = addKey(hit.source.bookSourceUrl, hit.bookUrl);
            if (seen.has(id)) return false;
            seen.add(id);
            const alt = await this.catalogFrom(hit, hitName, author, coverUrl, input);
            if (!alt) return false;
            chosen = alt;
            return true;
          } catch {
            return false;
          }
        });
        tail = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      };
      let hits: SameBookHit[] = [];
      try {
        hits = (await this.deps.searchSame(name, input.source, take)) ?? [];
      } catch {
        return chosen;
      }
      if (!chosen) {
        for (const hit of hits) {
          if (await take(hit)) break;
        }
      }
      return chosen;
    } finally {
      this.pushSwitching(false, key);
    }
  }

  /** 先用检测参数探一下。通过后再拉不带 enough 的完整目录，探测到的几章不写入书架。 */
  private async catalogFrom(hit: SameBookHit, hitName: string, author: string, coverUrl: string, input: AddSourceInput): Promise<AddSourceInput | null> {
    const info = {
      name: hitName,
      author: plainText(hit.author).trim() || hit.author.trim() || author,
      bookUrl: hit.bookUrl,
      intro: hit.intro ?? input.intro ?? "",
      coverUrl: hit.coverUrl || coverUrl,
      kind: hit.kind ?? input.kind,
    };
    try {
      const probed = await withTimeout(this.deps.loadToc(hit.source, info, PROBE_LIMIT), PROBE_MS);
      if (!readableToc(probed)) return null;
    } catch {
      return null;
    }
    let loaded: TocLoaded;
    try {
      loaded = await this.deps.loadToc(hit.source, info);
    } catch {
      return null;
    }
    if (!readableToc(loaded)) return null;
    return {
      source: hit.source,
      bookUrl: hit.bookUrl,
      name: plainText(loaded.name).trim() || hitName,
      author: plainText(loaded.author).trim() || info.author,
      intro: plainText(hit.intro ?? input.intro ?? ""),
      coverUrl: absoluteCover(loaded.coverUrl || hit.coverUrl || coverUrl, loaded.tocUrl || hit.bookUrl),
      kind: hit.kind ?? input.kind,
      tocUrl: loaded.tocUrl || hit.bookUrl,
      chapters: linkedChapters(loaded.chapters),
      adopted: true,
    };
  }

  /** 把加入时的封面下载到书架封面缓存。已经有图、或这本书没有封面地址，就什么也不做 */
  async cacheCover(id: string): Promise<void> {
    const meta = this.records[id];
    const url = absoluteCover(meta?.coverUrl, meta?.bookUrl || meta?.tocUrl);
    if (!url || !this.deps.saveCover) return;
    await this.deps.saveCover(id, url);
    this.deps.onCover?.(id);
  }

  /**
   * 正在看的这一章前后各 20 章（不够就到目录头尾）。
   * 不包含当前章，当前章由阅读页自己去取。已经在本地的跳过。
   */
  warmAround(id: string, index: number, radius = 20): void {
    const meta = this.records[id];
    if (!meta || this.dropped.has(id)) return;
    const task = this.task(id);
    const have = this.texts.get(id);
    const span = Number.isFinite(radius) ? Math.max(0, Math.floor(radius)) : 20;
    const plan: number[] = [];
    const last = meta.chapters.length - 1;
    for (let dist = 1; dist <= span; dist++) {
      for (const at of [index + dist, index - dist]) {
        if (at < 0 || at > last) continue;
        if (have?.has(at)) continue;
        plan.push(at);
      }
    }
    task.warm = plan;
    void this.pump(id);
  }

  /** 停掉前后章预取。已经在下的「后续 / 整本」继续。还在重试的预取章也不再请求。 */
  stopWarm(id: string): void {
    const task = this.tasks.get(id);
    if (!task) return;
    task.warm = [];
    task.warmGen += 1;
  }

  private async openChapter(id: string, index: number): Promise<string> {
    await this.hydrate(id);
    const meta = this.records[id];
    if (!meta || this.dropped.has(id)) return "（这本书已从书架移除）";
    if (index < 0 || index >= meta.chapters.length) return "（没有这一章）";
    const have = this.texts.get(id)?.get(index);
    if (have != null) return have;
    return this.enqueue(id, index);
  }

  private enqueue(id: string, index: number): Promise<string> {
    const have = this.texts.get(id)?.get(index);
    if (have != null) return Promise.resolve(have);
    const task = this.task(id);
    let slot = task.slots.get(index);
    if (!slot) {
      let resolve: (text: string) => void = () => {};
      const promise = new Promise<string>((done) => {
        resolve = done;
      });
      slot = { promise, resolve, readers: 0 };
      task.slots.set(index, slot);
    }
    slot.readers = 1;
    void this.pumpReader(id);
    void this.pump(id);
    return slot.promise;
  }

  private task(id: string): Task {
    let task = this.tasks.get(id);
    if (!task) {
      task = {
        gen: 0,
        pumping: false,
        bulkStop: false,
        bulk: [],
        planned: new Set(),
        counted: new Set(),
        warm: [],
        warmGen: 0,
        slots: new Map(),
        reading: false,
        readerDone: Promise.resolve(),
        resolveReader: () => {},
        inflight: new Set(),
      };
      this.tasks.set(id, task);
    }
    return task;
  }

  private async pump(id: string): Promise<void> {
    const task = this.task(id);
    if (task.pumping || this.dropped.has(id)) return;
    task.pumping = true;
    const gen = task.gen;
    try {
      while (task.gen === gen && !this.dropped.has(id)) {
        if (this.peekReader(id) != null && !task.reading) void this.pumpReader(id);
        if (task.reading) {
          await task.readerDone;
          continue;
        }
        const next = this.takeBackground(id);
        if (next == null) break;
        if (task.reading || this.peekReader(id) != null) {
          this.putBack(id, next);
          if (!task.reading) void this.pumpReader(id);
          if (task.reading) await task.readerDone;
          continue;
        }
        await this.fetch(id, next.index, gen, next.quiet);
      }
    } finally {
      task.pumping = false;
      if (task.gen !== gen) {
        void this.pump(id);
        return;
      }
      const job = this.jobs[id];
      if (job?.running && !task.bulkStop && !this.dropped.has(id)) {
        job.running = false;
        job.title = "";
        this.deps.notify(job.failed ? `下载结束，${job.failed} 章失败` : "下载完成");
      }
    }
  }

  /** 正在读的章。已经在抓的那一章不重复发请求。 */
  private peekReader(id: string): number | null {
    const task = this.tasks.get(id);
    if (!task) return null;
    const map = this.texts.get(id);
    for (const [index, slot] of task.slots) {
      if (slot.readers > 0 && !map?.has(index) && !task.inflight.has(index)) return index;
    }
    return null;
  }

  private takeReader(id: string): number | null {
    const index = this.peekReader(id);
    if (index == null) return null;
    const task = this.task(id);
    task.bulk = task.bulk.filter((item) => item !== index);
    task.warm = task.warm.filter((item) => item !== index);
    return index;
  }

  /** 阅读章一条请求。静默预取还在飞时也不排队等它。 */
  private async pumpReader(id: string): Promise<void> {
    const task = this.task(id);
    if (task.reading || this.dropped.has(id) || this.peekReader(id) == null) return;
    task.reading = true;
    task.readerDone = new Promise<void>((resolve) => {
      task.resolveReader = resolve;
    });
    try {
      while (!this.dropped.has(id)) {
        const index = this.takeReader(id);
        if (index == null) break;
        await this.fetch(id, index, task.gen, false);
      }
    } finally {
      task.reading = false;
      task.resolveReader();
      task.resolveReader = () => {};
      if (!this.dropped.has(id) && this.peekReader(id) != null) void this.pumpReader(id);
      if (!this.dropped.has(id)) void this.pump(id);
    }
  }

  private takeBackground(id: string): { index: number; quiet: boolean } | null {
    const task = this.task(id);
    const map = this.texts.get(id);
    const count = this.records[id]?.chapters.length ?? 0;
    while (task.warm.length) {
      const index = task.warm.shift();
      if (index == null) break;
      if (index < 0 || index >= count || map?.has(index) || task.inflight.has(index)) continue;
      return { index, quiet: true };
    }
    if (task.bulkStop) return null;
    while (task.bulk.length) {
      const index = task.bulk.shift();
      if (index == null) break;
      if (task.inflight.has(index)) continue;
      if (map?.has(index)) {
        this.note(id, index);
        continue;
      }
      return { index, quiet: false };
    }
    return null;
  }

  private putBack(id: string, next: { index: number; quiet: boolean }) {
    const task = this.task(id);
    if (next.quiet) {
      if (!task.warm.includes(next.index)) task.warm.unshift(next.index);
      return;
    }
    if (!task.bulk.includes(next.index)) task.bulk.unshift(next.index);
  }

  private requeueWarm(id: string, index: number) {
    const task = this.tasks.get(id);
    if (!task || task.warm.includes(index)) return;
    task.warm.unshift(index);
  }

  private note(id: string, index: number) {
    const task = this.task(id);
    const job = this.jobs[id];
    if (!job?.running || !task.planned.has(index) || task.counted.has(index)) return;
    task.counted.add(index);
    job.done = task.counted.size;
    const map = this.texts.get(id);
    const next = task.bulk.find((item) => !map?.has(item));
    const meta = this.records[id];
    if (next != null && meta) job.title = meta.chapters[next]?.title ?? "";
  }

  private fail(id: string, index: number, gen: number, reason: string) {
    const task = this.task(id);
    if (task.gen !== gen) return;
    const job = this.jobs[id];
    if (job?.running) job.failed += 1;
    task.slots.get(index)?.resolve(`（本章下载失败：${reason}）`);
    task.slots.delete(index);
    this.note(id, index);
  }

  private async fetch(id: string, index: number, gen: number, quiet = false): Promise<void> {
    const task = this.task(id);
    if (task.inflight.has(index)) return;
    task.inflight.add(index);
    try {
      const meta = this.records[id];
      const chapter = meta?.chapters[index];
      if (!meta || !chapter) {
        this.fail(id, index, gen, "没有这一章");
        return;
      }
      const job = this.jobs[id];
      if (task.gen === gen && job?.running) job.title = chapter.title;
      const stamp = this.stamps.get(id) ?? 0;
      const warmGen = task.warmGen;
      const chapterUrl = normalizeTarget(meta.tocUrl || meta.bookUrl, chapter.url);
      let body = "";
      try {
        const source = await this.deps.findSource(meta.sourceUrl);
        if (!source) throw new Error("书源不见了（可能被删掉了）");
        const scope: RuleScope = {
          baseUrl: chapterUrl,
          book: {
            name: meta.name,
            author: meta.author,
            bookUrl: meta.bookUrl,
            tocUrl: meta.tocUrl || meta.bookUrl,
            coverUrl: meta.coverUrl ?? "",
            intro: "",
            kind: "",
            lastChapter: "",
            origin: meta.sourceUrl,
            originName: meta.sourceName,
          },
          source: { bookSourceUrl: meta.sourceUrl, bookSourceName: meta.sourceName },
          chapter: { title: chapter.title, name: chapter.title, url: chapter.url, index: String(index) },
        };
        const pause = () => this.chapterFetchCancelled(id, index, gen, quiet, stamp, warmGen);
        const text = (
          await this.deps.loadContent(source, chapterUrl, scope, {
            shouldStop: pause,
            yieldPage: quiet ? pause : undefined,
          })
        ).trim();
        body = text || "（这一章没有正文）";
      } catch (e) {
        if (this.dropped.has(id) || (this.stamps.get(id) ?? 0) !== stamp) return;
        if (e instanceof ContentPaused) {
          if (quiet && task.warmGen === warmGen) this.requeueWarm(id, index);
          if ((task.slots.get(index)?.readers ?? 0) === 0) task.slots.delete(index);
          return;
        }
        if (task.gen !== gen) return;
        const slot = task.slots.get(index);
        if (quiet && !(slot && slot.readers > 0)) {
          task.slots.delete(index);
          return;
        }
        this.fail(id, index, gen, e instanceof Error ? e.message : String(e));
        return;
      }
      if (this.dropped.has(id) || (this.stamps.get(id) ?? 0) !== stamp) return;
      if (this.records[id]?.chapters[index]?.url !== chapterUrl) return;
      const map = this.texts.get(id) ?? new Map<number, string>();
      map.set(index, body);
      this.texts.set(id, map);
      this.markHave(id, index);
      const soon = (task.slots.get(index)?.readers ?? 0) > 0;
      task.slots.get(index)?.resolve(body);
      task.slots.delete(index);
      this.queueWrite(id, soon);
      if (task.gen === gen) this.note(id, index);
    } finally {
      task.inflight.delete(index);
    }
  }

  /**
   * 已经取消的章节不再重试。
   * 有人正在等这一章时，停下载也不打断。离开阅读页只停预取。换源或删书则停。
   * 静默预取在每一页之前再看一眼：有人在等别的阅读章，就把这一次预取搁下。
   */
  private chapterFetchCancelled(id: string, index: number, gen: number, quiet: boolean, stamp: number, warmGen: number): boolean {
    if (this.dropped.has(id)) return true;
    if ((this.stamps.get(id) ?? 0) !== stamp) return true;
    const task = this.tasks.get(id);
    if (!task) return true;
    if ((task.slots.get(index)?.readers ?? 0) > 0) return false;
    if (quiet) return task.warmGen !== warmGen || this.readerWaiting(id);
    return task.gen !== gen || task.bulkStop;
  }

  private readerWaiting(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    if (task.reading) return true;
    const map = this.texts.get(id);
    for (const [index, slot] of task.slots) {
      if (slot.readers > 0 && !map?.has(index)) return true;
    }
    return false;
  }

  private place(from: number | (() => number), count: number): number {
    const raw = typeof from === "function" ? from() : from;
    const n = Number.isFinite(raw) ? Math.floor(raw) : 0;
    if (count <= 0) return 0;
    return Math.min(Math.max(0, n), count - 1);
  }

  private bumpStamp(id: string) {
    this.stamps.set(id, (this.stamps.get(id) ?? 0) + 1);
  }

  private markHave(id: string, index: number) {
    let bag = this.have[id];
    if (!bag) {
      bag = {};
      this.have[id] = bag;
    }
    bag[index] = true;
  }

  private replaceHave(id: string, indexes: Iterable<number>) {
    const bag: Record<number, true> = {};
    for (const index of indexes) bag[index] = true;
    this.have[id] = bag;
  }

  /**
   * 这一页打开时钉住的书源和章节地址。
   * 目录已经换成新源时，不再把旧请求写进新目录。
   */
  private readPinned(id: string, index: number, sourceUrl: string, url: string): Promise<string> {
    const meta = this.records[id];
    if (meta && meta.sourceUrl === sourceUrl && meta.chapters[index]?.url === url) return this.openChapter(id, index);
    const stale = this.staleTexts.get(id)?.get(index);
    if (stale) return Promise.resolve(stale);
    if (!meta || this.dropped.has(id)) return Promise.resolve("（这本书已从书架移除）");
    return Promise.resolve("（正在切换书源）");
  }

  private commitSource(
    id: string,
    meta: StoredSourceBook,
    input: SwitchSourceInput,
    bookUrl: string,
    tocUrl: string,
    chapters: SourceChapter[],
    from: number | (() => number),
  ): Promise<SwitchSourceResult> {
    this.bumpStamp(id);
    const task = this.task(id);
    task.gen += 1;
    task.bulkStop = true;
    task.bulk = [];
    task.warm = [];
    task.planned = new Set();
    task.counted = new Set();
    const oldTexts = new Map(this.texts.get(id) ?? []);
    const oldChapters = meta.chapters.map(plainChapter);
    for (const [index, slot] of task.slots) slot.resolve(oldTexts.get(index) ?? "（正在切换书源）");
    task.slots.clear();
    delete this.jobs[id];
    const fromIndex = this.place(from, oldChapters.length);
    const remapped = remapDownloaded(oldChapters, oldTexts, chapters);
    const place = continueNear(fromIndex, oldChapters, chapters, remapped.moved);
    meta.sourceUrl = input.source.bookSourceUrl;
    meta.bookUrl = bookUrl;
    meta.sourceName = plainText(input.source.bookSourceName) || input.source.bookSourceName;
    meta.tocUrl = tocUrl;
    meta.chapters = chapters;
    this.texts.set(id, remapped.texts);
    this.replaceHave(id, remapped.texts.keys());
    this.staleTexts.set(id, oldTexts);
    const result: SwitchSourceResult = {
      index: place.index,
      kept: remapped.kept,
      had: [...oldTexts.values()].some((text) => text.trim()),
      aligned: place.aligned,
    };
    return this.writeNow(id)
      .catch(() => undefined)
      .then(() => this.persist())
      .catch((e: unknown) => {
        const reason = e instanceof Error ? e.message : String(e);
        this.deps.notify(`换源后的目录没记下：${reason}`);
      })
      .then(() => result);
  }

  /** 换源后整本重写，包括一本正文都没留下的情况，避免旧下标还在文件里。 */
  private writeNow(id: string): Promise<void> {
    const gate = this.writeGate(id);
    if (gate.timer) {
      clearTimeout(gate.timer);
      gate.timer = null;
    }
    gate.dirty = true;
    gate.force = true;
    gate.catalog = true;
    gate.switchWrite = true;
    gate.soon = true;
    this.planWrite(id);
    return this.settleWrite(id);
  }

  /** 阅读中的当前章马上写。静默预取隔几章或大约 1.5 秒合并成一笔，写的时候用最新正文。 */
  private queueWrite(id: string, soon: boolean) {
    const gate = this.writeGate(id);
    gate.dirty = true;
    gate.since += 1;
    if (soon) gate.soon = true;
    if (!gate.catalogSynced && this.sizeDue(id)) gate.catalog = true;
    this.planWrite(id);
  }

  private sizeDue(id: string): boolean {
    const meta = this.records[id];
    const texts = this.texts.get(id);
    if (!meta?.chapters.length || !texts?.size) return false;
    if (texts.size >= meta.chapters.length) return true;
    return texts.has(meta.chapters.length - 1);
  }

  private writeGate(id: string): WriteGate {
    let gate = this.writeGates.get(id);
    if (!gate) {
      gate = {
        dirty: false,
        soon: false,
        force: false,
        catalog: false,
        switchWrite: false,
        catalogSynced: false,
        since: 0,
        busy: false,
        timer: null,
        tail: Promise.resolve(),
      };
      this.writeGates.set(id, gate);
    }
    return gate;
  }

  private planWrite(id: string) {
    const gate = this.writeGate(id);
    if (gate.busy || !gate.dirty) return;
    const ready = gate.force || gate.soon || gate.since >= WRITE_EVERY;
    if (!ready) {
      if (!gate.timer) {
        gate.timer = setTimeout(() => {
          gate.timer = null;
          gate.soon = true;
          this.planWrite(id);
        }, WRITE_GAP_MS);
      }
      return;
    }
    if (gate.timer) {
      clearTimeout(gate.timer);
      gate.timer = null;
    }
    const force = gate.force;
    const catalog = gate.catalog || force;
    const switchWrite = force || gate.switchWrite;
    gate.force = false;
    gate.catalog = false;
    gate.switchWrite = false;
    gate.dirty = false;
    gate.soon = false;
    gate.since = 0;
    gate.busy = true;
    const run = (async () => {
      try {
        if (this.dropped.has(id)) return;
        const meta = this.records[id];
        if (!meta) return;
        const texts = this.texts.get(id) ?? new Map<number, string>();
        if (!force && texts.size === 0) return;
        await this.deps.writeText(id, renderSourceTxt(meta, texts), catalog);
        if (catalog) gate.catalogSynced = true;
      } catch (e: unknown) {
        const reason = e instanceof Error ? e.message : String(e);
        if (switchWrite) {
          this.deps.notify(`换源后的章节没写进书架：${reason}`);
          return;
        }
        if (this.saveWarned.has(id)) return;
        this.saveWarned.add(id);
        this.deps.notify(`章节先留在本次阅读里，写入书架失败：${reason}`);
      } finally {
        gate.busy = false;
        if (gate.dirty && !this.dropped.has(id)) this.planWrite(id);
      }
    })();
    gate.tail = run;
    this.writes.set(id, run);
  }

  private settleWrite(id: string): Promise<void> {
    const gate = this.writeGates.get(id);
    if (!gate || this.dropped.has(id)) return Promise.resolve();
    if (gate.timer && gate.dirty) {
      clearTimeout(gate.timer);
      gate.timer = null;
      gate.soon = true;
      this.planWrite(id);
    }
    const tail = gate.tail;
    return tail.then(() => {
      if (this.dropped.has(id)) return;
      if (gate.busy || gate.dirty) return this.settleWrite(id);
    });
  }
}

function storedList(raw: unknown): StoredSourceBook[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isStored);
}

async function recordsStore() {
  return load("source-shelf.json", { defaults: {}, autoSave: false });
}

/** 一个源的书名对上就交给 onHit。返回 true 时停掉还没开始的源，不等全部搜完。 */
function searchSameLive(
  keyword: string,
  except: BookSource,
  onHit?: (hit: SameBookHit) => boolean | Promise<boolean>,
): Promise<SameBookHit[]> {
  return (async () => {
    const box = useBookSources();
    await box.init();
    const wanted = keyword.trim();
    if (!wanted) return [];
    const others = box.sources.value.filter((item) => item.enabled !== false && (item.bookSourceType ?? 0) === 0 && item.bookSourceUrl !== except.bookSourceUrl);
    if (!others.length) return [];
    const matched: SameBookHit[] = [];
    let stopped = false;
    let pending = 0;
    let finished = false;
    let settled = false;
    let settle: (hits: SameBookHit[]) => void = () => {};
    const done = new Promise<SameBookHit[]>((resolve) => {
      settle = resolve;
    });
    const finish = () => {
      if (settled) return;
      if (!stopped && !(finished && pending === 0)) return;
      settled = true;
      settle(matched);
    };
    let handle: { cancel: () => void } = { cancel() {} };
    handle = startLiveSearch(others, wanted, {
      onHits(added) {
        pending += 1;
        void (async () => {
          try {
            for (const hit of added) {
              if (stopped) return;
              const name = plainText(hit.name).trim() || hit.name.trim();
              if (!name || !titlesMatch(wanted, name)) continue;
              const same: SameBookHit = {
                source: hit.source,
                name,
                author: plainText(hit.author).trim() || hit.author.trim(),
                bookUrl: hit.bookUrl,
                intro: plainText(hit.intro),
                coverUrl: hit.coverUrl,
                kind: hit.kind,
              };
              matched.push(same);
              if (onHit && (await onHit(same))) {
                stopped = true;
                handle.cancel();
                finish();
                return;
              }
            }
          } finally {
            pending -= 1;
            if (stopped || finished) finish();
          }
        })();
      },
      onProgress() {},
      onFailure() {},
      onDone() {
        finished = true;
        finish();
      },
    });
    return done;
  })();
}

const sourceLibrary = new SourceLibrary({
  loadContent: (source, url, scope, retry) => loadContent(source, url, undefined, scope, retry),
  findSource: async (url) => {
    const sources = useBookSources();
    await sources.init();
    return sources.sources.value.find((item) => item.bookSourceUrl === url);
  },
  readText: (path) => invoke<string>("text_file_read", { path }),
  writeText: async (id, content, updateCatalog = true) => {
    await mobileApi.shelfWriteText(id, content, updateCatalog);
  },
  loadRecords: async () => storedList(await (await recordsStore()).get<unknown>("books")),
  saveRecords: async (books) => {
    const store = await recordsStore();
    await store.set("books", books);
    await store.save();
  },
  importText: async (name, content) => {
    const path = await invoke<string>("bs_write_text", { name, content });
    const added = await mobileApi.shelfImport([path]);
    if (!added[0]) throw new Error("没有放进书架");
    return added[0];
  },
  bookPath: async (id) => (await mobileApi.shelfBookFile(id)).path,
  searchSame: (keyword, except, onHit) => searchSameLive(keyword, except, onHit),
  loadToc: async (source, hit, limit) => {
    const scope = sourceScope(source, {
      name: hit.name,
      author: hit.author,
      bookUrl: hit.bookUrl,
      coverUrl: hit.coverUrl ?? "",
      intro: hit.intro,
      lastChapter: "",
      kind: hit.kind ?? "",
      tocUrl: hit.bookUrl,
    });
    let name = hit.name;
    let author = hit.author;
    let tocUrl = hit.bookUrl;
    let coverUrl = hit.coverUrl ?? "";
    try {
      const info = await loadBookInfo(
        source,
        {
          name: hit.name,
          author: hit.author,
          bookUrl: hit.bookUrl,
          coverUrl: coverUrl,
          intro: hit.intro,
          lastChapter: "",
          kind: hit.kind ?? "",
        },
        undefined,
        scope,
      );
      if (info.name.trim()) name = info.name.trim();
      if (info.author.trim()) author = info.author.trim();
      if (info.intro.trim()) scope.book && (scope.book.intro = info.intro);
      if (info.tocUrl) tocUrl = info.tocUrl;
      if (info.coverUrl) coverUrl = info.coverUrl;
      if (scope.book) scope.book.tocUrl = tocUrl;
    } catch {
      // 详情页失败时仍用书籍地址拉目录，一个字段的脚本不能把整本挡掉
    }
    const chapters = await loadChapters(source, tocUrl, undefined, limit, scope);
    return { name, author, tocUrl, coverUrl, chapters, wholePage: catalogCollapsed(chapters) };
  },
  saveCover: async (id, url) => {
    const bytes = await fetchBytes(url);
    const jpeg = await compressCover(bytes);
    if (!jpeg?.byteLength) return;
    await mobileApi.shelfCoverSave(id, jpeg);
  },
  onCover: () => {
    void import("../shelf").then(({ useShelf }) => {
      void useShelf().reloadCovers().catch(() => undefined);
    });
  },
  notify: (message) => toast(message),
});

export { sourceLibrary };
