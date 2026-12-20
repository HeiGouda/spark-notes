//! 笔记库内的文件操作：新建、重命名、移动、移入回收站、附件、笔记库配置。
//! 笔记的附件目录 `笔记名.assets/` 随笔记一起重命名、移动和删除。
//! 思维导图的附件目录是 `名称.mind.assets/`（不是 `名称.mind.mmd.assets`，也不是 `名称.assets`），同样跟着走。
//! 流程图没有附件目录。

use crate::book;
use crate::doctype::{self, DocKind};
use crate::vault::{atomic_write, rel_of, resolve, resolve_dir};
use serde::Serialize;
use serde_json::json;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const INVALID_CHARS: &[char] = &['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 校验用户输入的名称（不含扩展名），返回去掉首尾空白后的名称
pub fn validate_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("名称不能为空".into());
    }
    if let Some(c) = n.chars().find(|c| INVALID_CHARS.contains(c) || c.is_control()) {
        return Err(format!("名称不能包含字符 {c:?}"));
    }
    if n.starts_with('.') {
        return Err("名称不能以 . 开头".into());
    }
    if n.ends_with('.') {
        return Err("名称不能以 . 结尾".into());
    }
    let stem = n.split('.').next().unwrap_or(n).to_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        return Err(format!("{n} 是系统保留名称"));
    }
    if n.chars().count() > 200 {
        return Err("名称过长".into());
    }
    Ok(n.to_string())
}

fn io_err(ctx: &str, path: &Path, e: std::io::Error) -> String {
    format!("{ctx} {}：{e}", path.display())
}

/// 在目录下找一个不重名的路径：`名称.ext`、`名称 1.ext`、`名称 2.ext`……
pub(crate) fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}{ext}"));
    if !first.exists() {
        return first;
    }
    (1..)
        .map(|i| dir.join(format!("{stem} {i}{ext}")))
        .find(|p| !p.exists())
        .expect("unbounded range")
}

/// 附件目录的主名。
/// 笔记 `周报.md` → `周报`（目录 `周报.assets`）。
/// 思维导图 `读书笔记.mind.mmd` → `读书笔记.mind`（目录 `读书笔记.mind.assets`）。
/// 不能收成 `读书笔记.assets`，那会和同名笔记的附件撞在一起；
/// 只剥 `.md` 的话又会得到 `读书笔记.mind.mmd.assets`。
pub(crate) fn asset_stem(path: &Path) -> String {
    let name = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".mind.mmd") && name.len() > ".mind.mmd".len() {
        return name[..name.len() - ".mmd".len()].to_string();
    }
    if lower.ends_with(".md") && name.len() > 3 {
        return name[..name.len() - 3].to_string();
    }
    name
}

pub fn assets_dir(note: &Path) -> PathBuf {
    note.with_file_name(format!("{}.assets", asset_stem(note)))
}

fn same_path_ignoring_case(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

fn require_dir(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        Ok(())
    } else {
        Err(format!("文件夹不存在：{}", path.display()))
    }
}

#[cfg(test)]
pub fn create_note(root: &Path, dir_rel: &str, name: Option<&str>) -> Result<String, String> {
    create_doc(root, dir_rel, name, DocKind::Note)
}

/// 新建空文件。空的思维导图和流程图打开时按空白图显示，第一次编辑才写入内容。
pub fn create_doc(root: &Path, dir_rel: &str, name: Option<&str>, kind: DocKind) -> Result<String, String> {
    let dir = resolve_dir(root, dir_rel)?;
    require_dir(&dir)?;
    let stem = validate_name(name.unwrap_or("未命名"))?;
    let path = unique_path(&dir, &stem, kind.ext());
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| io_err(&format!("新建{}失败", kind.label()), &path, e))?;
    rel_of(root, &path)
}

pub fn create_folder(root: &Path, dir_rel: &str, name: Option<&str>) -> Result<String, String> {
    let dir = resolve_dir(root, dir_rel)?;
    require_dir(&dir)?;
    let stem = validate_name(name.unwrap_or("新建文件夹"))?;
    if stem.ends_with(".assets") {
        return Err("文件夹名不能以 .assets 结尾（该后缀保留给附件目录）".into());
    }
    if book::is_book_name(&stem) {
        return Err("文件夹名不能以 .book 结尾（该后缀保留给表格簿）".into());
    }
    let path = unique_path(&dir, &stem, "");
    fs::create_dir(&path).map_err(|e| io_err("新建文件夹失败", &path, e))?;
    rel_of(root, &path)
}

/// 把 `from` 替换为 `to`，只替换前面是路径边界的出现位置，避免把 `ab.assets/` 误当成 `b.assets/`
fn replace_bounded(text: &str, from: &str, to: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut prev: Option<char> = None;
    while let Some(i) = rest.find(from) {
        let before = rest[..i].chars().last().or(if i == 0 { prev } else { None });
        // `=` 是思维导图 `image=` 的分界；笔记链接前面是 `(` 或 `<`
        let boundary = matches!(before, None | Some('(' | '<' | '/' | '"' | '\'' | ' ' | '\t' | '\n' | '\r' | '[' | '='));
        out.push_str(&rest[..i]);
        out.push_str(if boundary { to } else { from });
        prev = from.chars().last();
        rest = &rest[i + from.len()..];
    }
    out.push_str(rest);
    out
}

/// 思维导图 `image=` 的路径里不留空格：新目录名里的空格写成 `%20`，和前端 encodeSparkPath 一致
pub(crate) fn rewrite_mind_asset_refs(content: &str, old_stem: &str, new_stem: &str) -> String {
    let enc = |s: &str| s.replace('%', "%25").replace(' ', "%20");
    let new_prefix = format!("{}.assets/", enc(new_stem));
    let mut out = replace_bounded(content, &format!("{}.assets/", enc(old_stem)), &new_prefix);
    if enc(old_stem) != old_stem {
        out = replace_bounded(&out, &format!("{old_stem}.assets/"), &new_prefix);
    }
    out
}

/// 笔记改名后，把正文里对旧附件目录的引用改成新目录
pub fn rewrite_asset_refs(content: &str, old_stem: &str, new_stem: &str) -> String {
    let mut out = replace_bounded(content, &format!("{old_stem}.assets/"), &format!("{new_stem}.assets/"));
    let enc = |s: &str| s.replace(' ', "%20");
    if old_stem.contains(' ') {
        out = replace_bounded(&out, &format!("{}.assets/", enc(old_stem)), &format!("{}.assets/", enc(new_stem)));
    }
    out
}

fn carries_assets(path: &Path) -> bool {
    matches!(doctype::kind_of(&path.to_string_lossy()), Some(DocKind::Note | DocKind::Mind))
}

/// 移动或重命名文件；笔记和思维导图带上附件目录，移动失败时把文件移回原处。流程图不带。
fn move_note(src: &Path, dst: &Path) -> Result<(), String> {
    let src_assets = assets_dir(src);
    let dst_assets = assets_dir(dst);
    let has_assets = carries_assets(src) && src_assets.is_dir();
    if has_assets && dst_assets.exists() && !same_path_ignoring_case(&src_assets, &dst_assets) {
        return Err(format!("目标位置已存在附件目录：{}", dst_assets.display()));
    }
    fs::rename(src, dst).map_err(|e| io_err("移动笔记失败", src, e))?;
    if has_assets {
        if let Err(e) = fs::rename(&src_assets, &dst_assets) {
            let rollback = fs::rename(dst, src);
            return Err(format!(
                "移动附件目录失败 {}：{e}{}",
                src_assets.display(),
                if rollback.is_err() { "（笔记已移动，回滚失败）" } else { "（笔记已还原）" }
            ));
        }
    }
    Ok(())
}

pub fn rename_entry(root: &Path, rel: &str, new_name: &str) -> Result<String, String> {
    let src = resolve(root, rel)?;
    let meta = fs::metadata(&src).map_err(|e| io_err("读取失败", &src, e))?;
    let name = validate_name(new_name)?;
    let parent = src.parent().ok_or("无效路径")?;
    if meta.is_dir() {
        if name.ends_with(".assets") {
            return Err("文件夹名不能以 .assets 结尾（该后缀保留给附件目录）".into());
        }
        let src_is_book = src.file_name().is_some_and(|n| book::is_book_name(&n.to_string_lossy()));
        // 表格簿改名时保留 .book 后缀，用户输入的名称不带也行；普通文件夹不能改成 .book 结尾
        let name = if src_is_book {
            format!("{}{}", book::book_stem(&name), book::EXT)
        } else if book::is_book_name(&name) {
            return Err("文件夹名不能以 .book 结尾（该后缀保留给表格簿）".into());
        } else {
            name
        };
        let dst = parent.join(&name);
        if dst == src {
            return Ok(rel.to_string());
        }
        if dst.exists() && !same_path_ignoring_case(&src, &dst) {
            return Err(format!("已存在同名文件夹：{name}"));
        }
        fs::rename(&src, &dst).map_err(|e| io_err("重命名失败", &src, e))?;
        return rel_of(root, &dst);
    }

    let file_name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    if let Some((_, ext)) = doctype::preview_parts(&file_name) {
        let dst = parent.join(format!("{name}{ext}"));
        if dst == src {
            return Ok(rel.to_string());
        }
        if dst.exists() && !same_path_ignoring_case(&src, &dst) {
            let label = if doctype::is_html_name(&file_name) { "HTML 文件" } else { "图片" };
            return Err(format!("已存在同名{label}：{name}"));
        }
        fs::rename(&src, &dst).map_err(|e| io_err("重命名失败", &src, e))?;
        return rel_of(root, &dst);
    }

    let kind = doctype::kind_of(rel).ok_or_else(|| format!("不支持的文件类型：{rel}"))?;
    let dst = parent.join(format!("{name}{}", kind.ext()));
    if dst == src {
        return Ok(rel.to_string());
    }
    if dst.exists() && !same_path_ignoring_case(&src, &dst) {
        return Err(format!("已存在同名{}：{name}", kind.label()));
    }
    let old_stem = asset_stem(&src);
    let had_assets = carries_assets(&src) && assets_dir(&src).is_dir();
    move_note(&src, &dst)?;
    if had_assets {
        let content = fs::read_to_string(&dst).map_err(|e| io_err("读取文件失败", &dst, e))?;
        let new_stem = asset_stem(&dst);
        // 思维导图的 image= 按空白拆开，新名字里的空格必须写成 %20，否则路径会被拆成两段
        let updated = if kind == DocKind::Mind {
            rewrite_mind_asset_refs(&content, &old_stem, &new_stem)
        } else {
            rewrite_asset_refs(&content, &old_stem, &new_stem)
        };
        if updated != content {
            atomic_write(&dst, &updated).map_err(|e| format!("笔记已重命名，但更新附件引用失败：{e}"))?;
        }
    }
    rel_of(root, &dst)
}

pub fn move_entry(root: &Path, rel: &str, target_dir_rel: &str) -> Result<String, String> {
    let src = resolve(root, rel)?;
    let dir = resolve_dir(root, target_dir_rel)?;
    require_dir(&dir)?;
    let meta = fs::metadata(&src).map_err(|e| io_err("读取失败", &src, e))?;
    let file_name = src.file_name().ok_or("无效路径")?;
    let dst = dir.join(file_name);
    if dst == src {
        return Ok(rel.to_string());
    }
    if meta.is_dir() && dir.starts_with(&src) {
        return Err("不能把文件夹移动到它自己或它的子文件夹里".into());
    }
    if dst.exists() {
        return Err(format!("目标文件夹里已有同名项：{}", file_name.to_string_lossy()));
    }
    if meta.is_dir() {
        fs::rename(&src, &dst).map_err(|e| io_err("移动文件夹失败", &src, e))?;
    } else {
        move_note(&src, &dst)?;
    }
    rel_of(root, &dst)
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// 移入 `.ttnote/trash/<时间戳>/`，保留原相对路径，并写入 meta.json 供之后恢复
pub fn trash_entry(root: &Path, rel: &str) -> Result<(), String> {
    let src = resolve(root, rel)?;
    let meta = fs::metadata(&src).map_err(|e| io_err("读取失败", &src, e))?;
    let trash_root = root.join(".ttnote").join("trash");
    let stamp = now_ms();
    let bucket = unique_path(&trash_root, &stamp.to_string(), "");
    let dst = bucket.join(Path::new(rel));
    let dst_parent = dst.parent().ok_or("无效路径")?;
    fs::create_dir_all(dst_parent).map_err(|e| io_err("创建回收站目录失败", dst_parent, e))?;
    if meta.is_dir() {
        fs::rename(&src, &dst).map_err(|e| io_err("移入回收站失败", &src, e))?;
    } else {
        move_note(&src, &dst)?;
    }
    let info = json!({ "originalPath": rel, "deletedAt": stamp as u64, "isDir": meta.is_dir() });
    atomic_write(&bucket.join("meta.json"), &info.to_string())
        .map_err(|e| format!("已移入回收站，但记录原位置失败：{e}"))
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub id: String,
    pub original_path: String,
    pub name: String,
    pub deleted_at: u64,
    pub is_dir: bool,
}

fn valid_bucket_id(id: &str) -> bool {
    !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\']) && id.chars().all(|c| c.is_ascii_digit() || c == ' ')
}

fn trash_root(root: &Path) -> PathBuf {
    root.join(".ttnote").join("trash")
}

fn bucket_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_bucket_id(id) {
        return Err("无效的回收站记录".into());
    }
    let path = trash_root(root).join(id);
    if !path.is_dir() {
        return Err("回收站里没有这项".into());
    }
    Ok(path)
}

fn read_meta(bucket: &Path) -> Result<serde_json::Value, String> {
    let raw = fs::read_to_string(bucket.join("meta.json")).map_err(|e| format!("读取回收站记录失败：{e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("回收站记录损坏：{e}"))
}

fn item_name(path: &str, is_dir: bool) -> String {
    if is_dir {
        path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
    } else {
        doctype::display_name(path).to_string()
    }
}

pub fn trash_list(root: &Path) -> Result<Vec<TrashItem>, String> {
    let base = trash_root(root);
    let Ok(entries) = fs::read_dir(&base) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取回收站失败：{e}"))?;
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = read_meta(&entry.path()) else { continue };
        let original_path = meta["originalPath"].as_str().unwrap_or("").to_string();
        if original_path.is_empty() {
            continue;
        }
        let is_dir = meta["isDir"].as_bool().unwrap_or(false);
        let deleted_at = meta["deletedAt"].as_u64().unwrap_or(0);
        out.push(TrashItem { name: item_name(&original_path, is_dir), id, original_path, deleted_at, is_dir });
    }
    out.sort_by_key(|t| std::cmp::Reverse(t.deleted_at));
    Ok(out)
}

pub fn trash_restore(root: &Path, id: &str) -> Result<(), String> {
    let bucket = bucket_dir(root, id)?;
    let meta = read_meta(&bucket)?;
    let rel = meta["originalPath"].as_str().ok_or("回收站记录缺少原位置")?;
    let is_dir = meta["isDir"].as_bool().unwrap_or(false);
    let dst = resolve(root, rel)?;
    if dst.exists() {
        return Err(format!("原位置已有同名项：{rel}"));
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| io_err("创建原目录失败", parent, e))?;
    }
    let src = bucket.join(Path::new(rel));
    if is_dir {
        fs::rename(&src, &dst).map_err(|e| io_err("恢复失败", &src, e))?;
    } else {
        move_note(&src, &dst)?;
    }
    fs::remove_dir_all(&bucket).map_err(|e| format!("已恢复，但清理回收站记录失败：{e}"))?;
    Ok(())
}

pub fn trash_delete(root: &Path, id: &str) -> Result<(), String> {
    let bucket = bucket_dir(root, id)?;
    fs::remove_dir_all(&bucket).map_err(|e| format!("彻底删除失败：{e}"))
}

pub fn trash_empty(root: &Path) -> Result<(), String> {
    let base = trash_root(root);
    let Ok(entries) = fs::read_dir(&base) else { return Ok(()) };
    for entry in entries.flatten() {
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            fs::remove_dir_all(entry.path()).map_err(|e| format!("清空回收站失败：{e}"))?;
        }
    }
    Ok(())
}

/// `days == 0` 时不清理。
pub fn trash_prune(root: &Path, days: u32) -> Result<(), String> {
    if days == 0 {
        return Ok(());
    }
    let cutoff = now_ms().saturating_sub(days as u128 * 24 * 60 * 60 * 1000);
    for item in trash_list(root)? {
        if (item.deleted_at as u128) < cutoff {
            trash_delete(root, &item.id)?;
        }
    }
    Ok(())
}

fn split_ext(file_name: &str) -> (String, String) {
    match file_name.rfind('.') {
        Some(i) if i > 0 => (file_name[..i].to_string(), file_name[i..].to_string()),
        _ => (file_name.to_string(), String::new()),
    }
}

/// 空名字，或 `image.png` 这种通用名（与前端 `attachmentName` 同一判断）
fn is_generic_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("image.") else { return false };
    !rest.is_empty()
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && doctype::image_parts(name).is_some()
}

/// 放进目录前的文件名。不支持的文件返回 None。截图用 `image-年月日-时分秒.ext`。
fn directory_preview_name(raw: &str, stamp: &str) -> Option<String> {
    let file = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
    if file.is_empty() {
        return Some(format!("image-{stamp}.png"));
    }
    if is_generic_image_name(file) {
        let ext = doctype::image_parts(file)?.1;
        return Some(format!("image-{stamp}{ext}"));
    }
    doctype::preview_parts(file)?;
    Some(file.to_string())
}

fn image_stamp_now() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// 把图片或 HTML 复制进文件夹。不支持的文件返回 None（跳过，不报错）。同名加序号，不覆盖。
pub fn place_preview(root: &Path, dir_rel: &str, raw_name: &str, bytes: &[u8]) -> Result<Option<String>, String> {
    place_preview_at(root, dir_rel, raw_name, bytes, &image_stamp_now())
}

pub(crate) fn place_preview_at(root: &Path, dir_rel: &str, raw_name: &str, bytes: &[u8], stamp: &str) -> Result<Option<String>, String> {
    let Some(stored) = directory_preview_name(raw_name, stamp) else {
        return Ok(None);
    };
    if book::is_book_path(dir_rel) {
        return Err("不能把图片或 HTML 放进表格簿".into());
    }
    let dir = resolve_dir(root, dir_rel)?;
    require_dir(&dir)?;
    let (stem, ext) = doctype::preview_parts(&stored).ok_or_else(|| format!("不支持的文件：{stored}"))?;
    let stem = validate_name(stem)?;
    let path = unique_path(&dir, &stem, ext);
    let mut f = OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| io_err("添加文件失败", &path, e))?;
    f.write_all(bytes).and_then(|_| f.sync_all()).map_err(|e| {
        let _ = fs::remove_file(&path);
        io_err("添加文件失败", &path, e)
    })?;
    rel_of(root, &path).map(Some)
}

/// 从磁盘复制图片或 HTML 到文件夹，跳过不支持的路径。
pub fn place_preview_paths(root: &Path, dir_rel: &str, sources: &[String]) -> Result<Vec<String>, String> {
    let stamp = image_stamp_now();
    let mut out = Vec::new();
    for source in sources {
        let src = Path::new(source);
        let name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        if directory_preview_name(&name, &stamp).is_none() {
            continue;
        }
        let bytes = fs::read(src).map_err(|e| io_err("读取文件失败", src, e))?;
        if let Some(rel) = place_preview_at(root, dir_rel, &name, &bytes, &stamp)? {
            out.push(rel);
        }
    }
    Ok(out)
}

/// 保存附件到笔记的附件目录，返回相对笔记所在目录的引用路径，如 `周报.assets/image.png`
pub fn save_attachment(root: &Path, note_rel: &str, file_name: &str, bytes: &[u8]) -> Result<String, String> {
    let note = resolve(root, note_rel)?;
    let dir = assets_dir(&note);
    fs::create_dir_all(&dir).map_err(|e| io_err("创建附件目录失败", &dir, e))?;
    let (stem, ext) = split_ext(file_name.trim());
    let stem = validate_name(&stem).unwrap_or_else(|_| "attachment".into());
    let ext: String = ext.chars().filter(|c| !INVALID_CHARS.contains(c) && !c.is_control()).collect();
    let path = unique_path(&dir, &stem, &ext);
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| io_err("保存附件失败", &path, e))?;
    f.write_all(bytes).and_then(|_| f.sync_all()).map_err(|e| {
        let _ = fs::remove_file(&path);
        io_err("保存附件失败", &path, e)
    })?;
    let file = path.file_name().ok_or("无效路径")?.to_string_lossy();
    Ok(format!("{}.assets/{file}", asset_stem(&note)))
}

/// 把一张图里的附件复制到另一张图的附件目录，返回新的相对引用。源文件读不到时返回错误，不改目标。
pub fn copy_attachment(root: &Path, src_note: &str, link: &str, dst_note: &str) -> Result<String, String> {
    let src = resolve(root, src_note)?;
    let dir = src.parent().ok_or("无效路径")?;
    let rel = link.replace('\\', "/");
    if rel.is_empty() || rel.split('/').any(|p| p.is_empty() || p == "." || p == "..") {
        return Err("非法附件路径".into());
    }
    let file = dir.join(&rel);
    if !file.starts_with(dir) {
        return Err("非法附件路径".into());
    }
    let bytes = fs::read(&file).map_err(|e| io_err("读取附件失败", &file, e))?;
    let name = file.file_name().ok_or("无效路径")?.to_string_lossy().into_owned();
    save_attachment(root, dst_note, &name, &bytes)
}

pub fn import_attachment(root: &Path, note_rel: &str, source: &str) -> Result<String, String> {
    let src = Path::new(source);
    let bytes = fs::read(src).map_err(|e| io_err("读取文件失败", src, e))?;
    let name = src.file_name().ok_or("无效文件路径")?.to_string_lossy().into_owned();
    save_attachment(root, note_rel, &name, &bytes)
}

fn config_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) || name.starts_with('.') {
        return Err(format!("非法配置名：{name}"));
    }
    Ok(root.join(".ttnote").join("config").join(name))
}

/// 读取笔记库配置（`.ttnote/config/<name>`），不存在时返回 None
pub fn config_read(root: &Path, name: &str) -> Result<Option<String>, String> {
    let path = config_path(root, name)?;
    match fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err("读取配置失败", &path, e)),
    }
}

pub fn config_write(root: &Path, name: &str, content: &str) -> Result<(), String> {
    let path = config_path(root, name)?;
    let dir = path.parent().ok_or("无效路径")?;
    fs::create_dir_all(dir).map_err(|e| io_err("创建配置目录失败", dir, e))?;
    atomic_write(&path, content)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    #[test]
    fn validate_rejects_bad_names() {
        for bad in ["", "  ", "a/b", "a\\b", "a:b", "a?b", ".hidden", "end.", "CON", "nul.txt"] {
            assert!(validate_name(bad).is_err(), "{bad:?} should be rejected");
        }
        assert_eq!(validate_name("  周报 1 ").unwrap(), "周报 1");
    }

    #[test]
    fn create_note_and_folder_pick_unique_names() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(create_note(root, "", None).unwrap(), "未命名.md");
        assert_eq!(create_note(root, "", None).unwrap(), "未命名 1.md");
        assert_eq!(create_folder(root, "", None).unwrap(), "新建文件夹");
        assert_eq!(create_note(root, "新建文件夹", Some("周报")).unwrap(), "新建文件夹/周报.md");
        assert!(create_note(root, "missing", None).is_err());
        assert!(create_folder(root, "", Some("x.assets")).is_err());
    }

    #[test]
    fn create_diagrams_as_empty_files_with_their_extension() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(create_doc(root, "", None, DocKind::Mind).unwrap(), "未命名.mind.mmd");
        assert_eq!(create_doc(root, "", None, DocKind::Mind).unwrap(), "未命名 1.mind.mmd");
        assert_eq!(create_doc(root, "", Some("上线"), DocKind::Flow).unwrap(), "上线.flow.mmd");
        assert_eq!(create_note(root, "", Some("上线")).unwrap(), "上线.md");
        assert_eq!(fs::read_to_string(root.join("上线.flow.mmd")).unwrap(), "");
    }

    #[test]
    fn diagrams_keep_extension_and_never_take_the_notes_assets() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("d/周报.md"), "![](周报.assets/a.png)");
        touch(&root.join("d/周报.assets/a.png"), "img");
        touch(&root.join("d/周报.flow.mmd"), "flowchart TD\n");
        assert!(rename_entry(root, "d/周报.flow.mmd", "周报").is_ok());
        assert_eq!(rename_entry(root, "d/周报.flow.mmd", "上线").unwrap(), "d/上线.flow.mmd");
        assert!(root.join("d/周报.assets/a.png").exists());
        touch(&root.join("d/上线.mind.mmd"), "mindmap\n");
        assert!(rename_entry(root, "d/上线.mind.mmd", "上线").is_ok());
        touch(&root.join("d/x.mind.mmd"), "");
        assert!(rename_entry(root, "d/x.mind.mmd", "上线").unwrap_err().contains("已存在同名思维导图"));
        fs::create_dir_all(root.join("e")).unwrap();
        assert_eq!(move_entry(root, "d/上线.flow.mmd", "e").unwrap(), "e/上线.flow.mmd");
        trash_entry(root, "e/上线.flow.mmd").unwrap();
        assert_eq!(trash_list(root).unwrap()[0].name, "上线");
        assert!(root.join("d/周报.assets/a.png").exists());
    }

    #[test]
    fn rename_note_moves_assets_and_rewrites_refs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("d/old name.md"), "![](<old name.assets/a.png>) ![](old%20name.assets/b.png) xold name.assets/ keep\n");
        touch(&root.join("d/old name.assets/a.png"), "img");
        let rel = rename_entry(root, "d/old name.md", "新 名").unwrap();
        assert_eq!(rel, "d/新 名.md");
        assert!(!root.join("d/old name.md").exists());
        assert!(root.join("d/新 名.assets/a.png").exists());
        let content = fs::read_to_string(root.join("d/新 名.md")).unwrap();
        assert_eq!(content, "![](<新 名.assets/a.png>) ![](新%20名.assets/b.png) xold name.assets/ keep\n");
    }

    #[test]
    fn rename_conflict_and_case_only() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("a.md"), "a");
        touch(&root.join("b.md"), "b");
        assert!(rename_entry(root, "a.md", "b").unwrap_err().contains("已存在"));
        assert_eq!(rename_entry(root, "a.md", "A").unwrap(), "A.md");
        assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "a");
    }

    #[test]
    fn book_suffix_is_reserved_for_books() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert!(create_folder(root, "", Some("x.book")).unwrap_err().contains(".book"));
        let folder = create_folder(root, "", Some("夹")).unwrap();
        assert!(rename_entry(root, &folder, "夹.book").unwrap_err().contains(".book"));
        let book = book::create_book(root, "", Some("簿")).unwrap();
        assert_eq!(rename_entry(root, &book, "新簿").unwrap(), "新簿.book");
        assert_eq!(rename_entry(root, "新簿.book", "再改.book").unwrap(), "再改.book");
        assert!(root.join("再改.book/.book.json").is_file());
    }

    #[test]
    fn move_note_with_assets_and_reject_bad_targets() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("n.md"), "![](n.assets/x.png)");
        touch(&root.join("n.assets/x.png"), "x");
        fs::create_dir_all(root.join("dst/sub")).unwrap();
        assert_eq!(move_entry(root, "n.md", "dst").unwrap(), "dst/n.md");
        assert!(root.join("dst/n.assets/x.png").exists());
        assert!(!root.join("n.assets").exists());
        assert!(move_entry(root, "dst", "dst/sub").is_err());
        touch(&root.join("n.md"), "again");
        assert!(move_entry(root, "n.md", "dst").unwrap_err().contains("同名"));
        assert_eq!(move_entry(root, "dst/sub", "").unwrap(), "sub");
    }

    #[test]
    fn trash_keeps_relative_path_and_meta() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("d/n.md"), "n");
        touch(&root.join("d/n.assets/x.png"), "x");
        trash_entry(root, "d/n.md").unwrap();
        assert!(!root.join("d/n.md").exists());
        assert!(!root.join("d/n.assets").exists());
        let bucket = fs::read_dir(root.join(".ttnote/trash")).unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read_to_string(bucket.join("d/n.md")).unwrap(), "n");
        assert!(bucket.join("d/n.assets/x.png").exists());
        let meta: serde_json::Value = serde_json::from_str(&fs::read_to_string(bucket.join("meta.json")).unwrap()).unwrap();
        assert_eq!(meta["originalPath"], "d/n.md");
        let items = trash_list(root).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "n");
        trash_restore(root, &items[0].id).unwrap();
        assert_eq!(fs::read_to_string(root.join("d/n.md")).unwrap(), "n");
        assert!(root.join("d/n.assets/x.png").exists());
        assert!(trash_list(root).unwrap().is_empty());
    }

    #[test]
    fn mind_assets_follow_rename_move_trash_and_stay_beside_the_note() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("d/读书笔记.md"), "note");
        touch(&root.join("d/读书笔记.assets/n.png"), "n");
        touch(
            &root.join("d/读书笔记.mind.mmd"),
            "mindmap\n  %% spark: image=读书笔记.mind.assets/a%20b.png\n  根\n",
        );
        touch(&root.join("d/读书笔记.mind.assets/a b.png"), "img");
        assert_eq!(
            save_attachment(root, "d/读书笔记.mind.mmd", "image.png", b"1").unwrap(),
            "读书笔记.mind.assets/image.png"
        );
        assert!(root.join("d/读书笔记.assets/n.png").exists());
        let rel = rename_entry(root, "d/读书笔记.mind.mmd", "新 笔记").unwrap();
        assert_eq!(rel, "d/新 笔记.mind.mmd");
        assert!(root.join("d/新 笔记.mind.assets/a b.png").exists());
        assert!(root.join("d/读书笔记.assets/n.png").exists());
        assert!(!root.join("d/读书笔记.mind.assets").exists());
        let content = fs::read_to_string(root.join("d/新 笔记.mind.mmd")).unwrap();
        assert!(content.contains("image=新%20笔记.mind.assets/a%20b.png"), "{content}");
        assert!(!content.contains("image=新 笔记"));
        fs::create_dir_all(root.join("e")).unwrap();
        assert_eq!(move_entry(root, "d/新 笔记.mind.mmd", "e").unwrap(), "e/新 笔记.mind.mmd");
        assert!(root.join("e/新 笔记.mind.assets/a b.png").exists());
        assert!(!root.join("d/新 笔记.mind.assets").exists());
        trash_entry(root, "e/新 笔记.mind.mmd").unwrap();
        assert!(!root.join("e/新 笔记.mind.mmd").exists());
        assert!(!root.join("e/新 笔记.mind.assets").exists());
        let bucket = fs::read_dir(root.join(".ttnote/trash")).unwrap().next().unwrap().unwrap().path();
        assert!(bucket.join("e/新 笔记.mind.assets/a b.png").exists());
        // 流程图不带走附件目录
        touch(&root.join("d/流程.flow.mmd"), "flowchart TD\n");
        fs::create_dir_all(root.join("d/流程.flow.assets")).unwrap();
        assert_eq!(rename_entry(root, "d/流程.flow.mmd", "别的").unwrap(), "d/别的.flow.mmd");
        assert!(root.join("d/流程.flow.assets").exists());
    }

    #[test]
    fn copy_attachment_into_another_mind_map() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("a/读书.mind.mmd"), "mindmap\n");
        touch(&root.join("a/读书.mind.assets/a.png"), "img");
        touch(&root.join("b/笔记.mind.mmd"), "mindmap\n");
        assert_eq!(
            copy_attachment(root, "a/读书.mind.mmd", "读书.mind.assets/a.png", "b/笔记.mind.mmd").unwrap(),
            "笔记.mind.assets/a.png"
        );
        assert_eq!(fs::read(root.join("b/笔记.mind.assets/a.png")).unwrap(), b"img");
        assert_eq!(
            copy_attachment(root, "a/读书.mind.mmd", "读书.mind.assets/a.png", "b/笔记.mind.mmd").unwrap(),
            "笔记.mind.assets/a 1.png"
        );
        assert!(copy_attachment(root, "a/读书.mind.mmd", "../读书.mind.assets/a.png", "b/笔记.mind.mmd").is_err());
        assert!(copy_attachment(root, "a/读书.mind.mmd", "读书.mind.assets/missing.png", "b/笔记.mind.mmd").is_err());
        assert!(root.join("a/读书.mind.assets/a.png").exists());
    }

    #[test]
    fn attachments_go_to_note_assets_with_unique_names() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        touch(&root.join("d/周报.md"), "");
        assert_eq!(save_attachment(root, "d/周报.md", "image.png", b"1").unwrap(), "周报.assets/image.png");
        assert_eq!(save_attachment(root, "d/周报.md", "image.png", b"2").unwrap(), "周报.assets/image 1.png");
        assert_eq!(save_attachment(root, "d/周报.md", "a:b.png", b"3").unwrap(), "周报.assets/attachment.png");
        assert_eq!(fs::read(root.join("d/周报.assets/image 1.png")).unwrap(), b"2");
    }

    #[test]
    fn config_roundtrip_and_name_check() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(config_read(root, "order.json").unwrap(), None);
        config_write(root, "order.json", "{}").unwrap();
        assert_eq!(config_read(root, "order.json").unwrap().as_deref(), Some("{}"));
        assert!(config_read(root, "../x").is_err());
    }

    #[test]
    fn place_previews_copies_with_unique_names_and_skips_others() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("工作")).unwrap();
        fs::write(root.join("工作/评分.png"), b"old").unwrap();
        assert_eq!(
            place_preview_at(root, "工作", "评分.png", b"new", "20260924-160509").unwrap().as_deref(),
            Some("工作/评分 1.png")
        );
        assert_eq!(fs::read(root.join("工作/评分.png")).unwrap(), b"old");
        assert_eq!(fs::read(root.join("工作/评分 1.png")).unwrap(), b"new");
        assert_eq!(
            place_preview_at(root, "工作", "image.png", b"shot", "20260924-160509").unwrap().as_deref(),
            Some("工作/image-20260924-160509.png")
        );
        assert_eq!(
            place_preview_at(root, "工作", "", b"shot2", "20260924-160509").unwrap().as_deref(),
            Some("工作/image-20260924-160509 1.png")
        );
        assert_eq!(
            place_preview_at(root, "工作", "image.JPEG", b"j", "20260924-160509").unwrap().as_deref(),
            Some("工作/image-20260924-160509.JPEG")
        );
        assert_eq!(place_preview_at(root, "", "Photo.JPEG", b"j", "s").unwrap().as_deref(), Some("Photo.JPEG"));
        assert!(place_preview_at(root, "工作", "说明.txt", b"t", "x").unwrap().is_none());
        assert!(place_preview_at(root, "工作", "图.bmp", b"b", "x").unwrap().is_none());
        fs::create_dir_all(root.join("周报.book")).unwrap();
        assert!(place_preview_at(root, "周报.book", "a.png", b"a", "x").unwrap_err().contains("表格簿"));

        let outside = tmp.path().join("src");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("照片.jpg"), b"jpg").unwrap();
        fs::write(outside.join("笔记.txt"), b"txt").unwrap();
        let saved = place_preview_paths(
            root,
            "",
            &[
                outside.join("照片.jpg").to_string_lossy().into_owned(),
                outside.join("笔记.txt").to_string_lossy().into_owned(),
            ],
        )
        .unwrap();
        assert_eq!(saved, vec!["照片.jpg"]);
        assert_eq!(fs::read(root.join("照片.jpg")).unwrap(), b"jpg");
    }

    #[test]
    fn html_import_rename_move_and_trash_preserve_bytes_and_extension() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("学习")).unwrap();
        let src = "<h1>示例</h1>".as_bytes();
        let file = place_preview(root, "学习", "例子.HtML", src).unwrap().unwrap();
        let second = place_preview(root, "学习", "例子.HtML", b"second").unwrap().unwrap();
        assert_ne!(file, second);
        let renamed = rename_entry(root, &file, "示例").unwrap();
        assert_eq!(renamed, "学习/示例.HtML");
        let moved = move_entry(root, &renamed, "").unwrap();
        assert_eq!(fs::read(root.join(&moved)).unwrap(), src);
        trash_entry(root, &moved).unwrap();
        assert!(!root.join(&moved).exists());
        trash_restore(root, &trash_list(root).unwrap()[0].id).unwrap();
        assert_eq!(fs::read(root.join(&moved)).unwrap(), src);
    }

    #[test]
    fn rename_image_keeps_extension_and_move_rejects_same_name() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("评分.PNG"), b"p").unwrap();
        assert_eq!(rename_entry(root, "评分.PNG", "分数").unwrap(), "分数.PNG");
        assert!(!root.join("评分.PNG").exists());
        assert_eq!(fs::read(root.join("分数.PNG")).unwrap(), b"p");
        fs::write(root.join("其他.PNG"), b"o").unwrap();
        assert!(rename_entry(root, "其他.PNG", "分数").unwrap_err().contains("已存在同名图片"));
        fs::create_dir_all(root.join("目标")).unwrap();
        fs::write(root.join("目标/分数.PNG"), b"exists").unwrap();
        assert!(move_entry(root, "分数.PNG", "目标").unwrap_err().contains("同名"));
        fs::create_dir_all(root.join("空")).unwrap();
        assert_eq!(move_entry(root, "其他.PNG", "空").unwrap(), "空/其他.PNG");
    }
}
