export const FOLDER_FILE = "folder-styles.json";
export const folderIcons = {
  folder: "文件夹", brief: "工作", peak: "旅行", open: "阅读", nib: "写作", lamp: "灵感", star: "收藏", sparkle: "星光",
  target: "目标", cal: "日程", gear: "设置", chat: "对话", image: "图片", notebook: "笔记", mind: "思维导图", tag: "标签",
};
export const folderColors = ["雾蓝", "陶橙", "松绿", "藤紫", "琥珀", "青碧"];
export type FolderStyle = { icon: keyof typeof folderIcons; color: number };
export type FolderStyles = Record<string, FolderStyle>;

export function parseFolderStyles(value: unknown): FolderStyles {
  const result: FolderStyles = Object.create(null);
  if (!value || Array.isArray(value) || typeof value !== "object") return result;
  for (const [path, item] of Object.entries(value)) {
    if (item && typeof item.icon === "string" && Object.prototype.hasOwnProperty.call(folderIcons, item.icon)
      && Number.isInteger(item.color) && item.color >= 0 && item.color < folderColors.length) {
      result[path] = { icon: item.icon, color: item.color };
    }
  }
  return result;
}

export function defaultStyle(name: string): FolderStyle {
  if (/工作|项目|办公|会议/.test(name)) return { icon: "brief", color: 0 };
  if (/旅行|旅游|出行|游记/.test(name)) return { icon: "peak", color: 1 };
  if (/读书|阅读|学习|课程/.test(name)) return { icon: "open", color: 2 };
  if (/生活|随笔|日记|写作/.test(name)) return { icon: "nib", color: 3 };
  if (/灵感|创意|想法/.test(name)) return { icon: "lamp", color: 4 };
  return { icon: "folder", color: 5 };
}

export function styleOf(styles: FolderStyles, path: string): FolderStyle {
  return Object.prototype.hasOwnProperty.call(styles, path) ? styles[path] : defaultStyle(path.slice(path.lastIndexOf("/") + 1));
}
