/** 电子书的阅读主题和排版样式。和 App 的主题分开：阅读页整页（包括菜单和面板）都用这里的颜色 */

export type ReaderTheme = "浅色" | "纸张" | "护眼" | "夜读" | "纯黑";

export interface ReaderPalette {
  bg: string;
  fg: string;
  fg2: string;
  muted: string;
  line: string;
  lineStrong: string;
  chrome: string;
  hover: string;
  accent: string;
  accentSoft: string;
  dark: boolean;
}

/** 配色取自 tokens.css 的五套主题，正文底色和字色沿用以前阅读页的值 */
export const READER_THEMES: Record<ReaderTheme, ReaderPalette> = {
  浅色: { bg: "#ffffff", fg: "#222222", fg2: "#454C5C", muted: "#7A8191", line: "#E1E4EA", lineStrong: "#CDD2DB", chrome: "#F3F4F7", hover: "rgba(30, 35, 48, .06)", accent: "#3446A8", accentSoft: "#E9ECF9", dark: false },
  纸张: { bg: "#f3ead7", fg: "#3a3126", fg2: "#554D42", muted: "#8A8072", line: "#DFD5C3", lineStrong: "#CCBEA7", chrome: "#ECE4D4", hover: "rgba(70, 50, 20, .07)", accent: "#A0452B", accentSoft: "#EFDCCB", dark: false },
  护眼: { bg: "#d7e6cf", fg: "#243024", fg2: "#3F4E43", muted: "#6E7D71", line: "#C2D4BB", lineStrong: "#B7C8B1", chrome: "#CADBC2", hover: "rgba(30, 60, 35, .07)", accent: "#2E6B4A", accentSoft: "#C6DCC6", dark: false },
  夜读: { bg: "#1b1c1e", fg: "#e4e4e4", fg2: "#B3B8C3", muted: "#80868F", line: "#2C2E33", lineStrong: "#3A3D44", chrome: "#232428", hover: "rgba(255, 255, 255, .06)", accent: "#D9A55B", accentSoft: "rgba(217, 165, 91, .14)", dark: true },
  纯黑: { bg: "#000000", fg: "#d0d0d0", fg2: "#B8B8BE", muted: "#7A7A82", line: "#1E1E22", lineStrong: "#2C2C32", chrome: "#0D0D0F", hover: "rgba(255, 255, 255, .06)", accent: "#D9A55B", accentSoft: "rgba(217, 165, 91, .14)", dark: true },
};

/** 只挂在阅读工具栏和阅读状态栏上，不写到应用根节点，笔记窗口的主题不变。 */
export function readerChromeVars(p: ReaderPalette): Record<string, string> {
  return {
    "--paper": p.bg,
    "--ink": p.fg,
    "--ink-2": p.fg2,
    "--muted": p.muted,
    "--line": p.line,
    "--line-strong": p.lineStrong,
    "--chrome": p.chrome,
    "--hover": p.hover,
    "--accent": p.accent,
    "--accent-soft": p.accentSoft,
  };
}

/** 手机阅读的行距。电脑阅读用 DESK_LEADING，不跟这三档共用。 */
export const LEADING = { 紧凑: "1.5", 标准: "1.8", 宽松: "2.2" } as const;

/**
 * 电脑阅读的三档行距。设置里只有这三档。
 * 元素选择器上的 !important 压不过书里带类名或写在行内的行距，排版时再写进行内样式。
 * 手机阅读不使用这组数。
 */
export const DESK_LEADING = { 紧凑: "1.45", 标准: "1.8", 宽松: "2.4" } as const;

/** 上一版三档曾经按这些倍数存下来。仍落到原来的那一档。 */
const OLD_DESK_LEADING: Record<string, keyof typeof DESK_LEADING> = {
  "1.35": "紧凑",
  "1.9": "标准",
  "2.7": "宽松",
};

/**
 * 电脑阅读的三档页边距，是一行大约多少个字。栏宽再用当前字号乘出来，在阅读区里居中。
 * 窄最长，以正文铺到阅读区里那条红框为准（大约 56 字）。标准和宽按同样比例收短。
 * 手机仍是 4% / 7% / 12%，不使用这组数。
 */
export const DESK_MARGIN = { 窄: 56, 标准: 44, 宽: 32 } as const;

/** 上下留白（px）。页边距越宽，上下也越松。 */
export const DESK_VERT_MARGIN = { 窄: 44, 标准: 72, 宽: 108 } as const;

/** 阅读区比目标栏宽更窄时，单侧至少留出的空隙（px）。窄只留一细条，才能铺到基准框。 */
export const DESK_MARGIN_SIDE = { 窄: 8, 标准: 64, 宽: 104 } as const;

/** 行距只有紧凑、标准、宽松。旧的自由倍数和上一版三档落到最接近的一档，对不上时用标准。 */
export function deskLeadingTier(raw: unknown): keyof typeof DESK_LEADING {
  if (typeof raw === "string" && raw in DESK_LEADING) return raw as keyof typeof DESK_LEADING;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return "标准";
  const old = OLD_DESK_LEADING[String(n)];
  if (old) return old;
  let best: keyof typeof DESK_LEADING = "标准";
  let dist = Number.POSITIVE_INFINITY;
  for (const key of Object.keys(DESK_LEADING) as (keyof typeof DESK_LEADING)[]) {
    const d = Math.abs(n - Number(DESK_LEADING[key]));
    if (d < dist) {
      dist = d;
      best = key;
    }
  }
  return best;
}

/** 电脑阅读行距。默认 1.8，和原来的「标准」相同。步进 0.05，才能正好落到 1.45 / 1.8 / 2.4。 */
export const READ_LEADING_MIN = 1.2;
export const READ_LEADING_MAX = 2.8;
export const READ_LEADING_STEP = 0.05;
export const READ_LEADING_DEFAULT = 1.8;

const ENUM_LEADING: Record<string, number> = { 紧凑: 1.45, 标准: 1.8, 宽松: 2.4 };
/** 更早一版把三档直接存成这三个倍数，读出来时换成当时真正用来排的数字。只在升级旧设置时用一次。 */
const OLD_LEADING_EXACT: Record<string, number> = { "1.35": 1.45, "1.9": 1.8, "2.7": 2.4 };

/** 档位名字换成排版数字；其它数字按步进夹在范围内，排版直接用它。1.35、1.9、2.7 也是合法行距。 */
export function deskLineHeightNumber(raw: unknown): number {
  if (typeof raw === "string" && raw in ENUM_LEADING) return ENUM_LEADING[raw];
  if (typeof raw !== "number" && typeof raw !== "string") return READ_LEADING_DEFAULT;
  const text = typeof raw === "number" ? String(raw) : raw.trim();
  if (text === "") return READ_LEADING_DEFAULT;
  const n = typeof raw === "number" ? raw : Number(text);
  if (!Number.isFinite(n)) return READ_LEADING_DEFAULT;
  const stepped = Math.round(n / READ_LEADING_STEP) * READ_LEADING_STEP;
  const clamped = Math.min(READ_LEADING_MAX, Math.max(READ_LEADING_MIN, stepped));
  return Math.round(clamped * 100) / 100;
}

/** 升级旧设置：三个旧倍数换成当时的排版值。之后用户再加减到这三个数，就按字面保留。 */
export function migrateDeskLeading(raw: unknown): number {
  if (typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "")) {
    const text = typeof raw === "number" ? String(raw) : raw.trim();
    if (text in OLD_LEADING_EXACT) return OLD_LEADING_EXACT[text];
  }
  return deskLineHeightNumber(raw);
}

/**
 * 很多安卓手机只自带一套中文黑体，没有宋体、楷体，所以这两种字体打包在安装包里（只含 GB2312 的常用字，
 * 各约 1.6MB，见 src/mobile/fonts）。不在字表里的字落到系统字体。
 */
export const FONT = {
  书籍自带: "",
  宋体: '"Spark Serif", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", serif',
  楷体: '"Spark Kai", "LXGW WenKai", "Kaiti SC", "KaiTi", serif',
} as const;

export type ReaderFont = keyof typeof FONT;

export function isReaderFont(value: unknown): value is ReaderFont {
  return typeof value === "string" && value in FONT;
}

export function isReaderTheme(value: unknown): value is ReaderTheme {
  return typeof value === "string" && value in READER_THEMES;
}

/** 打包的字体文件地址（绝对地址：书页在 blob: 的 iframe 里，相对地址找不到） */
export interface FontFiles {
  serif: string;
  kai: string;
}

function fontFaces(files: FontFiles): string {
  return [
    `@font-face { font-family: "Spark Serif"; src: url("${files.serif}") format("woff2"); font-display: block; }`,
    `@font-face { font-family: "Spark Kai"; src: url("${files.kai}") format("woff2"); font-display: block; }`,
  ].join("\n");
}

/**
 * 书自带的样式常给段落写死行距和字体，只改 body 不起作用，所以正文元素都带 !important。
 * 带类名或写在行内的行距仍可能更优先，电脑端排版时再把行距写进行内样式。
 * 底色写在 html 和 body 上，阅读器四周的留白取的是这个颜色。
 */
function lineHeightOf(leading: keyof typeof LEADING | number | string, desk?: boolean): string {
  if (desk) return String(deskLineHeightNumber(leading));
  if (typeof leading === "string" && leading in LEADING) return LEADING[leading as keyof typeof LEADING];
  return LEADING["标准"];
}

const LEADING_SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "TEMPLATE", "SVG", "IMG", "VIDEO", "CANVAS", "PICTURE", "AUDIO", "IFRAME", "OBJECT", "BR", "WBR", "HR"]);

function hasDirectText(el: Element): boolean {
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && (node.textContent ?? "").trim()) return true;
  }
  return false;
}

function paintLineHeight(el: Element, value: string) {
  const style = (el as HTMLElement).style;
  if (!style || typeof style.setProperty !== "function") return;
  style.setProperty("line-height", value, "important");
}

/**
 * 把电脑端行距写进正文元素的行内样式。样式表里的元素选择器压不过书中带 !important 的类名和行内样式。
 * 只有直接写着字的元素才改，包着图片、没有字的容器保持原样。
 */
export function applyDeskLineHeight(doc: Document, leading: string): void {
  const value = String(deskLineHeightNumber(leading));
  if (doc.documentElement) paintLineHeight(doc.documentElement, value);
  if (doc.body) paintLineHeight(doc.body, value);
  if (!doc.body) return;
  for (const el of doc.body.querySelectorAll("*")) {
    if (LEADING_SKIP.has(el.tagName)) continue;
    if (el.closest("svg, script, style")) continue;
    if (!hasDirectText(el)) continue;
    paintLineHeight(el, value);
  }
}

/**
 * 电书协竖排书在根上标 `vrtl`，悬挂缩进写在 `padding-top`。
 * 电脑改成横排后若类名还在，负的 `text-indent` 会把行首的图拖进上一栏。
 * 换成书里已有的横排类 `hltr`。竖排书常另写 `dir=rtl`，留下会整页翻到视口外，所以只在原来是竖排时改成 ltr。
 */
export function useHorizontalBookClass(doc: Document): void {
  const root = doc.documentElement;
  const body = doc.body;
  if (!root) return;
  const hadVerticalClass = root.classList.contains("vrtl") || !!body?.classList.contains("vrtl");
  const mode = body ? doc.defaultView?.getComputedStyle(body).writingMode ?? "" : "";
  const vertical = hadVerticalClass || mode.startsWith("vertical");
  for (const el of [root, body]) {
    if (!el?.classList.contains("vrtl")) continue;
    el.classList.remove("vrtl");
    if (!el.classList.contains("hltr")) el.classList.add("hltr");
  }
  if (!vertical) return;
  root.classList.add("spark-horizontal");
  for (const el of [root, body]) {
    if (el && (el.getAttribute("dir") || "").toLowerCase() === "rtl") el.setAttribute("dir", "ltr");
  }
}

export function readerCss(o: { palette: ReaderPalette; size: number; leading: keyof typeof LEADING | number; font: ReaderFont; files?: FontFiles; horizontal?: boolean; desk?: boolean }): string {
  const { bg, fg, accent } = o.palette;
  const text = "p, div, li, blockquote, dd, dt, td, th, span, a, em, strong, i, b, h1, h2, h3, h4, h5, h6";
  const family = FONT[o.font];
  const leading = lineHeightOf(o.leading, o.desk);
  return [
    o.files && family ? fontFaces(o.files) : "",
    `html, body { background: ${bg} !important; color: ${fg} !important; }`,
    // 电脑端可重排的书强制横排，压过书里的 vertical-rl。手机端不传，竖排书仍按书自己的方向
    o.horizontal ? ".spark-horizontal, .spark-horizontal body { direction: ltr !important; }" : "",
    o.horizontal ? "html, body, body * { writing-mode: horizontal-tb !important; }" : "",
    // 根上若仍是 vrtl，竖排悬挂缩进会把项目符号拖进上一页
    o.horizontal ? ".vrtl [class*='indent'] { text-indent: 0 !important; padding-top: 0 !important; }" : "",
    // 只许单指拖动，不许双指缩放（缩放后翻页和分页的位置都会错）
    `html { touch-action: pan-x pan-y !important; }`,
    `body { font-size: ${o.size}px !important; line-height: ${leading} !important; }`,
    `${text} { line-height: ${leading} !important; color: inherit !important; background-color: transparent !important; }`,
    `p, li, blockquote { font-size: 1em !important; }`,
    // 书里常把标题写成固定像素，只放大正文时标题不动。按正文字号的倍数压过去，和原生排版一致
    `h1 { font-size: 1.5em !important; } h2 { font-size: 1.35em !important; } h3 { font-size: 1.22em !important; } h4 { font-size: 1.12em !important; } h5, h6 { font-size: 1.05em !important; }`,
    // 左对齐时一行放不满的那点空隙全落在右边，右边距就比左边宽。不加 !important，书里用 class 写的居中、右对齐照旧
    `p, li, blockquote, dd { text-align: justify; }`,
    family ? `body, ${text} { font-family: ${family} !important; }` : "",
    `a:any-link { color: ${accent} !important; }`,
    `::selection { background: ${accent}55; }`,
    `img, svg { background: transparent !important; }`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** 目录缩进最多两级，再深在手机上就挤得放不下了 */
export function tocDepth(depth: number): number {
  return Math.min(Math.max(depth, 0), 2);
}
