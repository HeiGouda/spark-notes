import { defineStore } from "pinia";
import { computed, ref, shallowRef, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { load, type Store } from "@tauri-apps/plugin-store";
import { api } from "../lib/api";
import { deskApi, type CloudAuth, type DeskBook, type DeskCloudBook, type ReadPoint } from "../lib/deskApi";
import {
  bookExt,
  booksDirError,
  cloudBlockReason,
  cloudDeleteNotice,
  isStaleDeleteNotice,
  clampReadSize,
  flowOf,
  READ_LEADING_DEFAULT,
  READ_MARGIN_DEFAULT,
  quietUploadFailure,
  restoreShelf,
  shelfIconAction,
  sortDeskBooks,
  splitImportNames,
  unsupportedMessage,
  PROGRESS_SAVE_MS,
  progressHandoff,
  type DeskSort,
  normalizeDeskLeading,
  normalizeDeskMargin,
  migrateDeskLeading,
  migrateDeskMargin,
  READ_PREFS_VERSION,
  type ReadFlow,
  type ReadFont,
} from "../lib/deskShelf";
import { bookStem, progressLabel, resolveShelfVault } from "../mobile/shelf";
import { preOpenFixed } from "../reader/probeBook";
import { isReaderFont, isReaderTheme, type ReaderTheme } from "../mobile/reader/style";
import { extractCover } from "../mobile/reader/cover";
import { useNoticeStore } from "./notice";
import { useSettingsStore } from "./settings";
import { useTabsStore } from "./tabs";
import { useUiStore } from "./ui";
import { useBookStore } from "./book";
import { useVaultStore } from "./vault";
import { parseSyncConfig } from "./webdav";

export interface BookTab {
  id: string;
  /** 不含扩展名 */
  name: string;
  fileName: string;
  fixed: boolean;
}

export interface BookBridge {
  toggleToc: () => void;
  openFind: () => void;
  toggleFlow: () => void;
  toggleSettings: () => void;
  prev: () => void;
  next: () => void;
}

export interface ReadStatus {
  chapter: string;
  page: string;
  percent: string;
  /** 章内位置。没有页概念时是百分比。空字符串不显示。 */
  place: string;
  /** 左右翻页，或 PDF / 固定版式：状态栏带页码和上一页、下一页 */
  paged: boolean;
}

interface ConfirmAsk {
  title: string;
  body: string;
  ok: string;
  resolve: (yes: boolean) => void;
}

interface ConflictAsk {
  name: string;
  suggest: string;
  detail: string;
  resolve: (mode: "overwrite" | "rename" | "skip") => void;
}

let store: Store | null = null;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const useReadingStore = defineStore("reading", () => {
  const notice = useNoticeStore();
  const settings = useSettingsStore();
  const tabs = useTabsStore();
  const ui = useUiStore();
  const vault = useVaultStore();
  const sheets = useBookStore();

  const chosenVault = ref<string | null>(null);
  const remoteDir = ref("spark-books");
  const sort = ref<DeskSort>("recent");
  const openedAt = ref<Record<string, number>>({});
  const flow = ref<Record<string, ReadFlow>>({});
  const size = ref(16);
  const leading = ref(READ_LEADING_DEFAULT);
  const margin = ref(READ_MARGIN_DEFAULT);
  const font = ref<ReadFont>("书籍自带");
  const readerTheme = ref<ReaderTheme>("浅色");

  const books = ref<DeskBook[]>([]);
  const progress = ref<Record<string, number>>({});
  const covers = ref<Record<string, string>>({});
  const cloud = ref<DeskCloudBook[]>([]);
  const cloudError = ref("");
  const cloudLoaded = ref(false);
  const cloudLoading = ref(false);
  let cloudRequest = 0;
  const blockReason = ref<string | null>(null);
  const access = ref<CloudAuth | null>(null);
  const downloads = ref<Record<string, { name: string; percent: number }>>({});
  const uploads = ref<Record<string, { name: string }>>({});
  const pane = ref<"shelf" | "cloud">("shelf");

  /** 同一时间只读一本。阅读页不是笔记标签。 */
  const bookTabs = ref<BookTab[]>([]);
  const activeBookId = ref<string | null>(null);
  const showingBook = ref(false);
  const readStatus = ref<ReadStatus | null>(null);
  const bridge = shallowRef<BookBridge | null>(null);
  const confirmAsk = ref<ConfirmAsk | null>(null);
  const conflictAsk = ref<ConflictAsk | null>(null);

  const points = new Map<string, ReadPoint>();
  const pointTimers = new Map<string, number>();
  // 进度共用一个文件，同步、切书、退出和定时写入可能重叠。
  let localWrites = Promise.resolve();
  const savedPoints = new WeakSet<ReadPoint>();
  /** 进度文件是整本合并后再 PUT。按书排队，后一本的写入才能看见前一本。 */
  let pushChain: Promise<void> = Promise.resolve();
  /** 进入书架时的笔记标签和侧栏。阅读页回到书架时不改写。离开书架才恢复，不跟期间的 Ctrl+Tab、Ctrl+Shift+B。 */
  let shelfReturn: { tabKey: string | null; sidebar: boolean } | null = null;
  const coverFailed = new Set<string>();
  let coverRun: Promise<void> | null = null;
  let ready: Promise<void> | null = null;

  const vaultIds = computed(() => {
    const list = [...settings.vaultList];
    if (vault.root && !list.includes(vault.root)) list.unshift(vault.root);
    return list;
  });
  const vaultId = computed(() => resolveShelfVault(chosenVault.value, vaultIds.value, vault.root));
  const resume = computed(() => sortDeskBooks(books.value, openedAt.value, "recent")
    .find((book) => openedAt.value[book.id] || progress.value[book.id] > 0));
  const shown = computed(() => sortDeskBooks(books.value, openedAt.value, sort.value));
  const activeBook = computed(() => bookTabs.value.find((t) => t.id === activeBookId.value) ?? null);
  const onCloud = computed(() => new Set(cloud.value.filter((b) => b.localId).map((b) => b.localId as string)));

  function labelOf(id: string): string {
    const book = books.value.find((b) => b.id === id);
    return book ? bookStem(book.name) : (bookTabs.value.find((t) => t.id === id)?.name ?? "这本书");
  }

  async function openStore(): Promise<Store> {
    store ??= await load("shelf.json", { defaults: {}, autoSave: false });
    return store;
  }

  async function persist() {
    const s = await openStore();
    await s.set("chosenVault", chosenVault.value);
    await s.set("remoteDir", remoteDir.value);
    await s.set("sort", sort.value);
    await s.set("opened", openedAt.value);
    await s.set("flow", flow.value);
    await s.set("size", size.value);
    await s.set("leading", leading.value);
    await s.set("margin", margin.value);
    await s.set("readPrefs", READ_PREFS_VERSION);
    await s.set("font", font.value);
    await s.set("readerTheme", readerTheme.value);
    await s.save();
  }

  let accessGen = 0;

  /**
   * 是否能开云端书架只看笔记库里的 sync.json 和已经保存的密码。
   * 不看内存里的同步状态：启动时那份状态常常还是「未配置」，会把已经绑定的库误报成没绑定。
   */
  async function refreshAccess() {
    const gen = ++accessGen;
    const root = vaultId.value;
    if (!root) {
      if (gen !== accessGen) return;
      access.value = null;
      blockReason.value = cloudBlockReason({ vault: null, mode: "off", url: "", username: "", hasPassword: false });
      return;
    }
    let cfg;
    let hasPassword: boolean;
    try {
      cfg = parseSyncConfig(await api.readConfig(root, "sync.json"));
      hasPassword = await api.webdavHasPassword(root);
    } catch (e) {
      if (gen !== accessGen) return;
      access.value = null;
      blockReason.value = errorText(e);
      return;
    }
    if (gen !== accessGen) return;
    blockReason.value = cloudBlockReason({ vault: root, mode: cfg.mode, url: cfg.url, username: cfg.username, hasPassword });
    access.value = blockReason.value
      ? null
      : { root, url: cfg.url.trim(), username: cfg.username.trim(), remoteDir: remoteDir.value.trim() || "spark-books" };
  }

  watch([vaultId, remoteDir], () => {
    cloudRequest++;
    accessGen++;
    access.value = null;
    cloud.value = [];
    cloudLoaded.value = false;
    cloudLoading.value = false;
    cloudError.value = "";
    if (ready) void refreshAccess();
  }, { flush: "sync" });

  async function refreshLocal() {
    books.value = await deskApi.list();
    progress.value = await deskApi.progress();
  }

  async function loadCovers() {
    const found = await deskApi.covers();
    covers.value = Object.fromEntries(Object.entries(found).map(([id, path]) => [id, path ? convertFileSrc(path) : ""]));
  }

  function ensureCovers(): Promise<void> {
    coverRun ??= (async () => {
      try {
        await loadCovers();
        let saved = 0;
        for (const book of books.value) {
          if (book.id in covers.value || coverFailed.has(book.id)) continue;
          let timeout = 0;
          try {
            const opened = await deskApi.bookFile(book.id);
            const data = await Promise.race([
              extractCover(convertFileSrc(opened.path), opened.name),
              new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error("取封面超时")), 20_000); }),
            ]);
            await deskApi.coverSave(book.id, data ?? new Uint8Array());
            // 每次读取的是整个书架，首张立即显示，后续分批刷新。
            if (++saved === 1 || saved % 12 === 0) await loadCovers();
          } catch (e) {
            coverFailed.add(book.id);
            console.warn("取封面失败", book.name, e);
          } finally {
            clearTimeout(timeout);
          }
        }
        if (saved > 1 && saved % 12) await loadCovers();
      } finally {
        coverRun = null;
      }
    })();
    return coverRun;
  }

  function init(): Promise<void> {
    ready ??= (async () => {
      const s = await openStore();
      const chosen = await s.get<unknown>("chosenVault");
      const dir = await s.get<unknown>("remoteDir");
      const savedSort = await s.get<unknown>("sort");
      const savedOpened = await s.get<unknown>("opened");
      const savedFlow = await s.get<unknown>("flow");
      const savedSize = await s.get<unknown>("size");
      const savedLeading = await s.get<unknown>("leading");
      const savedMargin = await s.get<unknown>("margin");
      const savedPrefs = await s.get<unknown>("readPrefs");
      const savedFont = await s.get<unknown>("font");
      const savedTheme = await s.get<unknown>("readerTheme");
      chosenVault.value = typeof chosen === "string" && chosen ? chosen : null;
      remoteDir.value = typeof dir === "string" && dir.trim() ? dir.trim() : "spark-books";
      sort.value = savedSort === "name" ? "name" : "recent";
      openedAt.value = savedOpened && typeof savedOpened === "object" ? savedOpened as Record<string, number> : {};
      flow.value = savedFlow && typeof savedFlow === "object" ? savedFlow as Record<string, ReadFlow> : {};
      size.value = clampReadSize(typeof savedSize === "number" ? savedSize : 16);
      const prefsReady = savedPrefs === READ_PREFS_VERSION;
      leading.value = prefsReady ? normalizeDeskLeading(savedLeading) : migrateDeskLeading(savedLeading);
      margin.value = prefsReady ? normalizeDeskMargin(savedMargin) : migrateDeskMargin(savedMargin);
      font.value = isReaderFont(savedFont) ? savedFont : "书籍自带";
      readerTheme.value = isReaderTheme(savedTheme) ? savedTheme : "浅色";
      await refreshLocal();
      if (!prefsReady) await persist();
      try {
        await refreshAccess();
      } catch (e) {
        access.value = null;
        blockReason.value = errorText(e);
      }
    })();
    return ready;
  }

  function requireAuth(): CloudAuth {
    if (!access.value) throw new Error(blockReason.value || "不能上传或下载");
    return { ...access.value, remoteDir: remoteDir.value.trim() || "spark-books" };
  }

  function addLocal(added: DeskBook[]) {
    const ids = new Set(added.map((b) => b.id));
    books.value = [...added, ...books.value.filter((b) => !ids.has(b.id))];
  }

  async function importPaths(paths: string[]) {
    const names = paths.map((p) => p.split(/[\\/]/).pop() || p);
    const { bad } = splitImportNames(names);
    const good = paths.filter((p) => bookExt(p.split(/[\\/]/).pop() || p));
    if (bad.length) notice.inform(unsupportedMessage(bad));
    if (!good.length) return;
    try {
      const added = await deskApi.importPaths(good);
      addLocal(added);
      notice.inform(added.length === 1 ? `已导入《${bookStem(added[0].name)}》` : `已导入 ${added.length} 本`);
      void ensureCovers();
    } catch (e) {
      await refreshLocal().catch((err) => notice.report("刷新书架失败", err));
      throw e;
    }
  }

  async function importFiles(files: { name: string; data: Uint8Array }[]) {
    const { bad } = splitImportNames(files.map((f) => f.name));
    const good = files.filter((f) => bookExt(f.name));
    if (bad.length) notice.inform(unsupportedMessage(bad));
    const added: DeskBook[] = [];
    for (const file of good) {
      added.push(await deskApi.importBytes(file.name, file.data));
    }
    if (!added.length) return;
    addLocal(added);
    notice.inform(added.length === 1 ? `已导入《${bookStem(added[0].name)}》` : `已导入 ${added.length} 本`);
    void ensureCovers();
  }

  function askConfirm(title: string, body: string, ok: string): Promise<boolean> {
    return new Promise((resolve) => {
      confirmAsk.value = { title, body, ok, resolve };
    });
  }

  function answerConfirm(yes: boolean) {
    const ask = confirmAsk.value;
    confirmAsk.value = null;
    ask?.resolve(yes);
  }

  function askConflict(name: string, suggest: string, detail: string): Promise<"overwrite" | "rename" | "skip"> {
    return new Promise((resolve) => {
      conflictAsk.value = { name, suggest, detail, resolve };
    });
  }

  function answerConflict(mode: "overwrite" | "rename" | "skip") {
    const ask = conflictAsk.value;
    conflictAsk.value = null;
    ask?.resolve(mode);
  }

  async function flushPoint(id: string) {
    const timer = pointTimers.get(id);
    if (timer) window.clearTimeout(timer);
    pointTimers.delete(id);
    const point = points.get(id);
    if (!point) return;
    const write = localWrites.then(async () => {
      if (savedPoints.has(point)) return;
      await deskApi.savePoint(id, point);
      savedPoints.add(point);
    });
    localWrites = write.catch(() => {});
    await write;
  }

  function notePoint(id: string, point: ReadPoint) {
    points.set(id, { ...point });
    progress.value[id] = point.fraction;
    const prev = pointTimers.get(id);
    if (prev) window.clearTimeout(prev);
    pointTimers.set(id, window.setTimeout(() => {
      pointTimers.delete(id);
      void flushPoint(id).catch((e) => notice.report("保存阅读进度失败", e));
    }, PROGRESS_SAVE_MS));
  }

  function enqueueUpload(job: () => Promise<string | null>): Promise<string | null> {
    const run = pushChain.then(job, job);
    pushChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function pushPoint(id: string, silent = false): Promise<string | null> {
    await init();
    try {
      await refreshAccess();
    } catch (e) {
      const msg = `《${labelOf(id)}》的阅读进度没能上传，本机进度还在：${errorText(e)}`;
      if (!silent) notice.inform(msg);
      return msg;
    }
    if (progressHandoff(!!access.value) === "skip") return null;
    return enqueueUpload(async () => {
      try {
        await flushPoint(id);
        await refreshAccess();
        if (progressHandoff(!!access.value) === "skip") return null;
        await deskApi.pushPoint(requireAuth(), id);
        return null;
      } catch (e) {
        const msg = `《${labelOf(id)}》的阅读进度没能上传，本机进度还在：${errorText(e)}`;
        if (!silent) notice.inform(msg);
        return msg;
      }
    });
  }

  async function pushOpen(): Promise<string[]> {
    const out: string[] = [];
    for (const id of bookTabs.value.map((t) => t.id)) {
      // 关闭窗口时本机落盘不能依赖云端是否可用。
      try {
        await flushPoint(id);
      } catch (e) {
        out.push(`《${labelOf(id)}》本机进度保存失败：${errorText(e)}`);
        continue;
      }
      const msg = await pushPoint(id, true);
      if (msg) out.push(msg);
    }
    return out;
  }

  function noteKey(): string | null {
    return tabs.activePath ? `d:${tabs.groupKey(tabs.activePath)}` : null;
  }

  function activateKey(key: string) {
    if (!key.startsWith("d:")) return;
    showingBook.value = false;
    const group = key.slice(2);
    const tab = tabs.tabs.find((t) => tabs.groupKey(t.path) === group);
    if (!tab) return;
    ui.showNotes();
    if (group !== tab.path) void sheets.openBook(group);
    else tabs.activate(tab.path);
  }

  /** 结束这一本：先落本机进度，需要时再按原规则上传。不改当前页面。 */
  async function releaseBook(id: string, push: boolean) {
    const snapshot = points.get(id);
    await flushPoint(id);
    bookTabs.value = bookTabs.value.filter((t) => t.id !== id);
    if (activeBookId.value === id) {
      activeBookId.value = null;
      readStatus.value = null;
    }
    if (push) await pushPoint(id);
    if (points.get(id) === snapshot) points.delete(id);
  }

  function showShelf() {
    if (isStaleDeleteNotice(notice.info)) {
      for (const t of [...notice.toasts]) {
        if (isStaleDeleteNotice(t.text)) notice.dismiss(t.id);
      }
      notice.clear();
    }
    ui.shelfOpen = true;
    void init().then(() => ensureCovers()).catch((e) => notice.report("打开书架失败", e));
  }

  async function closeBook(id: string, push: boolean) {
    const wasShowing = showingBook.value && activeBookId.value === id;
    await releaseBook(id, push);
    if (!wasShowing) return;
    showingBook.value = false;
    if (!ui.shelfOpen) {
      if (!shelfReturn) shelfReturn = { tabKey: noteKey(), sidebar: settings.sidebarVisible };
      showShelf();
    }
  }

  async function openBook(id: string) {
    await init();
    const book = books.value.find((b) => b.id === id);
    if (!book) {
      notice.inform("书架上没有这本书");
      return;
    }
    if (bookTabs.value.some((t) => t.id === id)) {
      activeBookId.value = id;
      showingBook.value = true;
      ui.shelfOpen = false;
      openedAt.value = { ...openedAt.value, [id]: Date.now() };
      await persist();
      return;
    }
    const prev = activeBookId.value;
    if (prev && prev !== id) {
      await flushPoint(prev);
      const leaving = prev;
      const snapshot = points.get(leaving);
      void pushPoint(leaving).finally(() => {
        if (points.get(leaving) === snapshot) points.delete(leaving);
      });
    }
    // TXT 不探测。PDF 看扩展名就是固定版式。EPUB、MOBI、AZW3 这里定不了，先打开，阅读页解析后再记。没有结果不算打不开。
    const fixed = /\.txt$/i.test(book.name) ? false : preOpenFixed(book.name) === true;
    bookTabs.value = [{ id, name: bookStem(book.name), fileName: book.name, fixed }];
    activeBookId.value = id;
    showingBook.value = true;
    ui.shelfOpen = false;
    openedAt.value = { ...openedAt.value, [id]: Date.now() };
    await persist();
  }

  function noteFixed(id: string, fixed: boolean) {
    if (!bookTabs.value.some((t) => t.id === id && t.fixed !== fixed)) return;
    bookTabs.value = bookTabs.value.map((t) => (t.id === id ? { ...t, fixed } : t));
  }

  function showNotes() {
    // 阅读页不能直接回到笔记，只能先回书架。
    if (showingBook.value) return;
  }

  async function upload(id: string) {
    await init();
    if (uploads.value[id]) return;
    const book = books.value.find((b) => b.id === id);
    if (!book) return;
    let auth: CloudAuth;
    try {
      await refreshAccess();
      auth = requireAuth();
    } catch (e) {
      notice.inform(errorText(e));
      return;
    }
    if (blockReason.value) {
      notice.inform(blockReason.value);
      return;
    }
    uploads.value = { ...uploads.value, [id]: { name: book.name } };
    try {
      let mode: "check" | "overwrite" | "rename" = "check";
      for (;;) {
        if (!books.value.some((b) => b.id === id)) return;
        const outcome = await deskApi.upload(auth, id, mode);
        if (!books.value.some((b) => b.id === id)) return;
        if (outcome.done) {
          await refreshLocal();
          await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
          notice.inform(`《${bookStem(outcome.name)}》已上传`);
          return;
        }
        const choice = await askConflict(book.name, outcome.name, `云端已有同名文件${outcome.size ? `（${outcome.size} 字节）` : ""}`);
        if (choice === "skip" || !books.value.some((b) => b.id === id)) return;
        mode = choice;
      }
    } catch (e) {
      const msg = errorText(e);
      const still = books.value.some((b) => b.id === id);
      if (!quietUploadFailure(msg, still)) notice.inform(`《${bookStem(book.name)}》上传失败：${msg}`);
    } finally {
      const next = { ...uploads.value };
      delete next[id];
      uploads.value = next;
    }
  }

  function setDownload(rel: string, state: { name: string; percent: number } | null) {
    const next = { ...downloads.value };
    if (state) next[rel] = state;
    else delete next[rel];
    downloads.value = next;
  }

  async function download(book: DeskCloudBook) {
    await init();
    if (downloads.value[book.rel]) return;
    let auth: CloudAuth;
    try {
      await refreshAccess();
      auth = requireAuth();
    } catch (e) {
      notice.inform(errorText(e));
      return;
    }
    if (blockReason.value) {
      notice.inform(blockReason.value);
      return;
    }
    setDownload(book.rel, { name: book.name, percent: 0 });
    try {
      await deskApi.download(auth, book.rel, ({ done, total }) => {
        const size = total || book.size;
        setDownload(book.rel, { name: book.name, percent: size ? Math.min(99, Math.floor((done / size) * 100)) : 0 });
      });
      setDownload(book.rel, null);
      await refreshLocal();
      await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
      void ensureCovers();
      notice.inform(`《${bookStem(book.name)}》已加入书架`);
    } catch (e) {
      setDownload(book.rel, null);
      notice.inform(`《${bookStem(book.name)}》下载失败：${errorText(e)}`);
    }
  }

  async function refreshCloud() {
    await init();
    const request = ++cloudRequest;
    cloudLoading.value = true;
    cloudError.value = "";
    try {
      const dirErr = booksDirError(remoteDir.value);
      if (dirErr) throw new Error(dirErr);
      await refreshAccess();
      if (request !== cloudRequest) return;
      const result = await deskApi.cloud(requireAuth());
      if (request !== cloudRequest) return;
      cloud.value = result;
      cloudLoaded.value = true;
    } catch (e) {
      if (request === cloudRequest) throw e;
    } finally {
      if (request === cloudRequest) cloudLoading.value = false;
    }
  }

  async function removeLocal(id: string) {
    const book = books.value.find((b) => b.id === id);
    if (!book) return;
    const ok = await askConfirm(`删除《${bookStem(book.name)}》`, "只从这台电脑去掉。还没上传的书，云端本来就没有。", "删除");
    if (!ok) return;
    if (conflictAsk.value?.name === book.name) answerConflict("skip");
    await closeBook(id, false);
    try {
      await deskApi.remove(id);
    } catch (e) {
      const msg = errorText(e);
      if (!msg.includes("书架上没有这本书")) notice.inform(`删除失败：${msg}`);
      return;
    }
    await refreshLocal();
    notice.inform(`已删除《${bookStem(book.name)}》`);
  }

  async function removeDownload(id: string) {
    const book = books.value.find((b) => b.id === id);
    if (!book) return;
    const ok = await askConfirm(`移除《${bookStem(book.name)}》`, "从这台电脑去掉，云端仍保留。", "移除");
    if (!ok) return;
    await closeBook(id, true);
    await deskApi.remove(id);
    await refreshLocal();
    await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
    notice.inform(`已从这台电脑移除《${bookStem(book.name)}》`);
  }

  async function deleteCloud(rel: string) {
    const book = cloud.value.find((b) => b.rel === rel);
    if (!book) return;
    const target = access.value;
    const ok = await askConfirm(`从云端删除《${bookStem(book.name)}》`, "文件会进云端书架的回收站，这台电脑上的副本也去掉。", "删除");
    if (!ok || !cloud.value.includes(book)) return;
    if (book.localId) await closeBook(book.localId, false);
    try {
      await refreshAccess();
      const auth = requireAuth();
      if (!target || target.root !== auth.root || target.remoteDir !== auth.remoteDir ||
        target.url !== auth.url || target.username !== auth.username) {
        notice.inform("云端书架已切换，取消删除");
        return;
      }
      await deskApi.deleteCloud(auth, rel);
    } catch (e) {
      notice.inform(cloudDeleteNotice(errorText(e)));
      await refreshLocal().catch((err) => notice.report("刷新书架失败", err));
      await refreshCloud().catch((err) => { cloudError.value = errorText(err); });
      return;
    }
    await refreshLocal();
    await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
    notice.inform(`已从云端删除《${bookStem(book.name)}》`);
  }

  async function setVault(root: string | null) {
    chosenVault.value = root;
    cloudLoaded.value = false;
    await persist();
    try {
      await refreshAccess();
    } catch (e) {
      access.value = null;
      blockReason.value = errorText(e);
    }
    if (!blockReason.value) await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
  }

  async function setRemoteDir(dir: string) {
    const err = booksDirError(dir);
    if (err) {
      notice.inform(err);
      return;
    }
    remoteDir.value = dir.trim() || "spark-books";
    cloudLoaded.value = false;
    await persist();
    try {
      await refreshAccess();
    } catch (e) {
      access.value = null;
      blockReason.value = errorText(e);
    }
    if (!blockReason.value) await refreshCloud().catch((e) => { cloudError.value = errorText(e); });
  }

  async function setSort(next: DeskSort) {
    sort.value = next;
    await persist();
  }

  async function setFlow(id: string, next: ReadFlow) {
    flow.value = { ...flow.value, [id]: next };
    await persist();
  }

  async function setSize(next: number) {
    size.value = clampReadSize(next);
    await persist();
  }

  async function setLeading(next: number) {
    const value = normalizeDeskLeading(next);
    if (value === leading.value) return;
    leading.value = value;
    await persist();
  }

  async function setMargin(next: number) {
    const value = normalizeDeskMargin(next);
    if (value === margin.value) return;
    margin.value = value;
    await persist();
  }

  async function setFont(next: ReadFont) {
    font.value = next;
    await persist();
  }

  async function setReaderTheme(next: ReaderTheme) {
    readerTheme.value = next;
    await persist();
  }

  function bookFlow(id: string, fixed: boolean): ReadFlow {
    return flowOf(flow.value[id], fixed);
  }

  function tabExists(key: string): boolean {
    if (!key.startsWith("d:")) return false;
    const group = key.slice(2);
    return tabs.tabs.some((t) => tabs.groupKey(t.path) === group);
  }

  async function toggleShelf() {
    const action = shelfIconAction(showingBook.value ? "reading" : ui.shelfOpen ? "shelf" : "notes");
    if (action === "reading-to-shelf") {
      showingBook.value = false;
      readStatus.value = null;
      if (!shelfReturn) shelfReturn = { tabKey: noteKey(), sidebar: settings.sidebarVisible };
      showShelf();
      return;
    }
    if (action === "leave-shelf") {
      const saved = shelfReturn;
      shelfReturn = null;
      const leaving = activeBookId.value;
      if (saved && settings.sidebarVisible !== saved.sidebar) settings.toggleSidebar();
      ui.shelfOpen = false;
      showingBook.value = false;
      if (leaving) await releaseBook(leaving, true);
      if (saved) {
        const back = restoreShelf(saved, tabExists);
        if (back.tabKey) activateKey(back.tabKey);
        else ui.showNotes();
      }
      return;
    }
    shelfReturn = { tabKey: noteKey(), sidebar: settings.sidebarVisible };
    showShelf();
  }

  function progressText(id: string): string {
    return progressLabel(progress.value[id]);
  }

  return {
    chosenVault, remoteDir, sort, size, leading, margin, font, readerTheme, books, progress, covers, cloud, cloudError, cloudLoaded, cloudLoading, blockReason,
    downloads, uploads, pane, bookTabs, activeBookId, showingBook, activeBook, shown, resume, vaultId, vaultIds, onCloud, readStatus, bridge,
    confirmAsk, conflictAsk, access,
    init, refreshLocal, refreshCloud, refreshAccess, ensureCovers, importPaths, importFiles, upload, download,
    removeLocal, removeDownload, deleteCloud, openBook, closeBook, showNotes, notePoint, pushOpen,
    setVault, setRemoteDir, setSort, setFlow, setSize, setLeading, setMargin, setFont, setReaderTheme, bookFlow, toggleShelf, progressText, saveLocal: flushPoint, noteFixed,
    answerConfirm, answerConflict,
  };
});
