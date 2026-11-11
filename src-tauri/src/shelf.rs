//! 手机书架：本地导入的书和从云端下载的书。云端目录默认 spark-books，和笔记库分开。

use crate::vault::{atomic_write, atomic_write_bytes};
use crate::webdav::{Dav, RemoteEntry};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const BOOK_EXTS: [&str; 5] = ["epub", "txt", "mobi", "azw3", "pdf"];
/// 能在手机上打开的格式
const READABLE: [&str; 5] = ["epub", "txt", "mobi", "azw3", "pdf"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBook {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub added_ms: u64,
    /// import：手机导入的；cloud：从云端下载的
    pub origin: String,
    /// 这本对应的云端文件名。下载因同名另存为「名字 (2)」时，这里仍是云端原来的文件名。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudBook {
    pub rel: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified: String,
    /// 手机书架上已有同名文件时，给出它的 id
    pub local_id: Option<String>,
    pub readable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UploadPlan {
    Put { name: String },
    Conflict { size: u64, modified: String },
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn books_dir(base: &Path) -> PathBuf {
    base.join("mobile").join("shelf")
}

fn catalog_path(base: &Path) -> PathBuf {
    books_dir(base).join("books.json")
}

fn file_dir(base: &Path, id: &str) -> PathBuf {
    books_dir(base).join("files").join(id)
}

pub fn book_ext(name: &str) -> Option<String> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    BOOK_EXTS.contains(&ext.as_str()).then_some(ext)
}

fn readable(ext: &str) -> bool {
    READABLE.contains(&ext)
}

fn load(base: &Path) -> Result<Vec<LocalBook>, String> {
    match fs::read_to_string(catalog_path(base)) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("书架记录损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("读取书架失败：{e}")),
    }
}

fn save(base: &Path, books: &[LocalBook]) -> Result<(), String> {
    let path = catalog_path(base);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建书架目录失败：{e}"))?;
    }
    atomic_write(&path, &serde_json::to_string_pretty(books).map_err(|e| e.to_string())?)
}

fn new_id(books: &[LocalBook]) -> String {
    let mut n = now_ms();
    loop {
        let id = format!("{n:x}");
        if !books.iter().any(|b| b.id == id) {
            return id;
        }
        n += 1;
    }
}

/// 同名时在扩展名前加“ (2)”“ (3)”
pub fn alt_name(name: &str, n: u32) -> String {
    let path = Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = path.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    format!("{stem} ({n}){ext}")
}

fn unique_name(taken: &[String], name: &str) -> String {
    if !taken.iter().any(|t| t == name) {
        return name.to_string();
    }
    let mut n = 2;
    loop {
        let candidate = alt_name(name, n);
        if !taken.iter().any(|t| t == &candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn add_book(base: &Path, name: &str, bytes: &[u8], origin: &str) -> Result<LocalBook, String> {
    let mut books = load(base)?;
    let name = unique_name(&books.iter().map(|b| b.name.clone()).collect::<Vec<_>>(), name);
    let id = new_id(&books);
    let dir = file_dir(base, &id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建书籍目录失败：{e}"))?;
    atomic_write_bytes(&dir.join(&name), bytes)?;
    let book = LocalBook { id, name, size: bytes.len() as u64, added_ms: now_ms(), origin: origin.to_string(), cloud_name: None };
    books.push(book.clone());
    save(base, &books)?;
    Ok(book)
}

pub fn import_bytes(base: &Path, name: &str, bytes: &[u8]) -> Result<LocalBook, String> {
    if book_ext(name).is_none() {
        return Err(format!("不支持的格式：{name}（支持 epub、txt、mobi、azw3、pdf）"));
    }
    add_book(base, name, bytes, "import")
}

pub fn import_path(base: &Path, source: &Path) -> Result<LocalBook, String> {
    let name = source.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let bytes = fs::read(source).map_err(|e| format!("读取书籍失败：{e}"))?;
    import_bytes(base, &name, &bytes)
}

pub fn list_local(base: &Path) -> Result<Vec<LocalBook>, String> {
    let mut books = load(base)?;
    books.sort_by(|a, b| b.added_ms.cmp(&a.added_ms).then(a.name.cmp(&b.name)));
    Ok(books)
}

pub fn book_file(base: &Path, id: &str) -> Result<(LocalBook, PathBuf), String> {
    let book = load(base)?.into_iter().find(|b| b.id == id).ok_or("书架上没有这本书")?;
    Ok((book.clone(), file_dir(base, id).join(&book.name)))
}

pub fn remove_local(base: &Path, id: &str) -> Result<(), String> {
    let mut books = load(base)?;
    if !books.iter().any(|b| b.id == id) {
        return Err("书架上没有这本书".into());
    }
    books.retain(|b| b.id != id);
    save(base, &books)?;
    let dir = file_dir(base, id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("删除书籍失败：{e}"))?;
    }
    for path in [cover_path(base, id), no_cover_path(base, id)] {
        let _ = fs::remove_file(path);
    }
    drop_notes(base, id)?;
    drop_bookmarks(base, id)?;
    Ok(())
}

fn covers_dir(base: &Path) -> PathBuf {
    books_dir(base).join("covers")
}

fn cover_path(base: &Path, id: &str) -> PathBuf {
    covers_dir(base).join(format!("{id}.jpg"))
}

/// 书里没有封面时留一个空标记，下次不再去书里找
fn no_cover_path(base: &Path, id: &str) -> PathBuf {
    covers_dir(base).join(format!("{id}.none"))
}

/// 已经处理过封面的书：有封面的给出图片路径，没有封面的是空字符串；没处理过的不在里面
pub fn list_covers(base: &Path) -> Result<std::collections::BTreeMap<String, String>, String> {
    let mut out = std::collections::BTreeMap::new();
    for book in load(base)? {
        let cover = cover_path(base, &book.id);
        if cover.is_file() {
            out.insert(book.id, cover.to_string_lossy().into_owned());
        } else if no_cover_path(base, &book.id).is_file() {
            out.insert(book.id, String::new());
        }
    }
    Ok(out)
}

/// 保存封面（前端从书里取出、缩小后的 JPEG）；`data` 为空表示这本书没有封面
pub fn save_cover(base: &Path, id: &str, data: &[u8]) -> Result<(), String> {
    if !load(base)?.iter().any(|b| b.id == id) {
        return Err("书架上没有这本书".into());
    }
    fs::create_dir_all(covers_dir(base)).map_err(|e| format!("创建封面目录失败：{e}"))?;
    if data.is_empty() {
        return atomic_write(&no_cover_path(base, id), "");
    }
    atomic_write_bytes(&cover_path(base, id), data)
}

/// 只删从云端下载的副本，导入的书留着
pub fn remove_downloads(base: &Path) -> Result<u32, String> {
    let books = load(base)?;
    let ids: Vec<String> = books.iter().filter(|b| b.origin == "cloud").map(|b| b.id.clone()).collect();
    let n = ids.len() as u32;
    for id in ids {
        remove_local(base, &id)?;
    }
    Ok(n)
}

pub fn usage(base: &Path) -> Result<(u32, u64), String> {
    let books = load(base)?;
    Ok((books.len() as u32, books.iter().map(|b| b.size).sum()))
}

fn file_name(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}

fn hidden(rel: &str) -> bool {
    rel.split('/').any(|p| p.starts_with('.'))
}

/// 云端书架里的书：跳过隐藏目录和回收站，子文件夹里的书摊平
pub fn cloud_books(entries: &[RemoteEntry], local: &[LocalBook]) -> Vec<CloudBook> {
    let mut out = Vec::new();
    for e in entries {
        if e.is_dir || hidden(&e.rel) {
            continue;
        }
        let Some(ext) = book_ext(file_name(&e.rel)) else { continue };
        let name = file_name(&e.rel).to_string();
        let can_read = readable(&ext);
        out.push(CloudBook {
            rel: e.rel.clone(),
            name: name.clone(),
            ext,
            size: e.size.unwrap_or(0),
            modified: e.modified.clone(),
            local_id: local.iter().find(|b| b.name == name).map(|b| b.id.clone()),
            readable: can_read,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub fn trash_rel(rel: &str, stamp: &str) -> String {
    format!(".spark-trash/{stamp}/{}", rel.trim_matches('/'))
}

/// 决定这次上传写到哪个文件名。云端已有同名文件时，check 先停下来问用户。
pub fn plan_upload(name: &str, remote: &[CloudBook], mode: &str) -> UploadPlan {
    let hit = remote.iter().find(|b| b.name == name);
    match (hit, mode) {
        (None, _) => UploadPlan::Put { name: name.to_string() },
        (Some(b), "overwrite") => UploadPlan::Put { name: b.name.clone() },
        (Some(_), "rename") => {
            let taken: Vec<String> = remote.iter().map(|b| b.name.clone()).collect();
            UploadPlan::Put { name: unique_name(&taken, name) }
        }
        (Some(b), _) => UploadPlan::Conflict { size: b.size, modified: b.modified.clone() },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadPoint {
    pub cfi: String,
    pub fraction: f64,
    pub updated_ms: u64,
    /// 原生左右翻页的章节号。没有时仍用 cfi
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<i32>,
    /// 这一章正文里的字符偏移。没有时仍用 cfi
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub char_offset: Option<i32>,
}

fn progress_path(base: &Path) -> PathBuf {
    books_dir(base).join("progress.json")
}

fn load_progress(base: &Path) -> Result<std::collections::BTreeMap<String, ReadPoint>, String> {
    match fs::read_to_string(progress_path(base)) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("阅读进度损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(std::collections::BTreeMap::new()),
        Err(e) => Err(format!("读取阅读进度失败：{e}")),
    }
}

fn save_progress(base: &Path, map: &std::collections::BTreeMap<String, ReadPoint>) -> Result<(), String> {
    let path = progress_path(base);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建书架目录失败：{e}"))?;
    }
    atomic_write(&path, &serde_json::to_string_pretty(map).map_err(|e| e.to_string())?)
}

pub fn read_point(base: &Path, id: &str) -> Result<Option<ReadPoint>, String> {
    Ok(load_progress(base)?.get(id).cloned())
}

pub fn write_point(base: &Path, id: &str, point: ReadPoint) -> Result<(), String> {
    let mut map = load_progress(base)?;
    map.insert(id.to_string(), point);
    save_progress(base, &map)
}

fn notes_path(base: &Path) -> PathBuf {
    books_dir(base).join("notes.json")
}

/// 每本书一份读书笔记（划线、心得、总结）。只在这台手机上，不进笔记库
fn load_notes(base: &Path) -> Result<std::collections::BTreeMap<String, String>, String> {
    match fs::read_to_string(notes_path(base)) {
        Ok(s) if s.trim().is_empty() => Ok(std::collections::BTreeMap::new()),
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("读书笔记损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(std::collections::BTreeMap::new()),
        Err(e) => Err(format!("读取读书笔记失败：{e}")),
    }
}

fn save_notes_map(base: &Path, map: &std::collections::BTreeMap<String, String>) -> Result<(), String> {
    let path = notes_path(base);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建书架目录失败：{e}"))?;
    }
    atomic_write(&path, &serde_json::to_string(map).map_err(|e| e.to_string())?)
}

pub fn read_notes(base: &Path, id: &str) -> Result<String, String> {
    Ok(load_notes(base)?.get(id).cloned().unwrap_or_default())
}

pub fn write_notes(base: &Path, id: &str, content: &str) -> Result<(), String> {
    let mut map = load_notes(base)?;
    if content.trim().is_empty() {
        map.remove(id);
    } else {
        map.insert(id.to_string(), content.to_string());
    }
    save_notes_map(base, &map)
}

fn drop_notes(base: &Path, id: &str) -> Result<(), String> {
    let mut map = load_notes(base)?;
    if map.remove(id).is_none() {
        return Ok(());
    }
    save_notes_map(base, &map)
}

fn bookmarks_path(base: &Path) -> PathBuf {
    books_dir(base).join("bookmarks.json")
}

fn load_bookmarks(base: &Path) -> Result<std::collections::BTreeMap<String, String>, String> {
    match fs::read_to_string(bookmarks_path(base)) {
        Ok(s) if s.trim().is_empty() => Ok(std::collections::BTreeMap::new()),
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("书签损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(std::collections::BTreeMap::new()),
        Err(e) => Err(format!("读取书签失败：{e}")),
    }
}

fn save_bookmarks_map(base: &Path, map: &std::collections::BTreeMap<String, String>) -> Result<(), String> {
    let path = bookmarks_path(base);
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建书架目录失败：{e}"))?;
    }
    atomic_write(&path, &serde_json::to_string(map).map_err(|e| e.to_string())?)
}

pub fn read_bookmarks(base: &Path, id: &str) -> Result<String, String> {
    Ok(load_bookmarks(base)?.get(id).cloned().unwrap_or_default())
}

pub fn write_bookmarks(base: &Path, id: &str, content: &str) -> Result<(), String> {
    let mut map = load_bookmarks(base)?;
    if content.trim().is_empty() || content.trim() == "[]" {
        map.remove(id);
    } else {
        map.insert(id.to_string(), content.to_string());
    }
    save_bookmarks_map(base, &map)
}

fn drop_bookmarks(base: &Path, id: &str) -> Result<(), String> {
    let mut map = load_bookmarks(base)?;
    if map.remove(id).is_none() {
        return Ok(());
    }
    save_bookmarks_map(base, &map)
}

/// 云端更新的那份胜出；时间相同用本地的
pub fn newer_point(local: Option<ReadPoint>, cloud: Option<ReadPoint>) -> Option<ReadPoint> {
    match (local, cloud) {
        (Some(a), Some(b)) if b.updated_ms > a.updated_ms => Some(b),
        (Some(a), _) => Some(a),
        (None, cloud) => cloud,
    }
}

/// 只有云端的 `updated_ms` 更大才算云端更新。相等时用本地。
pub fn cloud_is_newer(local: Option<&ReadPoint>, cloud: Option<&ReadPoint>) -> bool {
    match (local, cloud) {
        (Some(a), Some(b)) => b.updated_ms > a.updated_ms,
        (None, Some(_)) => true,
        _ => false,
    }
}

/// 云端目录里有没有这个文件名。「名字 (2)」和原名不是同一本。
pub fn remote_has_name(books: &[CloudBook], name: &str) -> bool {
    books.iter().any(|b| b.name == name)
}

/// 改一本书在本机书架上的文件名。别的书不动。
pub fn rename_local(base: &Path, id: &str, new_name: &str) -> Result<LocalBook, String> {
    if new_name.is_empty() || new_name.contains('/') || new_name.contains('\\') || new_name == "." || new_name == ".." {
        return Err("书名不对".into());
    }
    let mut books = load(base)?;
    if books.iter().any(|b| b.id != id && b.name == new_name) {
        return Err(format!("本机已有同名文件：{new_name}"));
    }
    let book = books.iter_mut().find(|b| b.id == id).ok_or("书架上没有这本书")?;
    if book.name == new_name {
        return Ok(book.clone());
    }
    let old = file_dir(base, id).join(&book.name);
    let new_path = file_dir(base, id).join(new_name);
    fs::rename(&old, &new_path).map_err(|e| format!("重命名书籍失败：{e}"))?;
    book.name = new_name.to_string();
    let out = book.clone();
    if let Err(e) = save(base, &books) {
        let _ = fs::rename(&new_path, &old);
        return Err(e);
    }
    Ok(out)
}

/// 把一本书的进度合进云端的 progress.json，其他书的记录保留
pub fn merge_progress_json(raw: &str, name: &str, point: &ReadPoint) -> Result<String, String> {
    let mut map: std::collections::BTreeMap<String, ReadPoint> =
        if raw.trim().is_empty() { std::collections::BTreeMap::new() } else { serde_json::from_str(raw).map_err(|e| format!("云端阅读进度损坏：{e}"))? };
    map.insert(name.to_string(), point.clone());
    serde_json::to_string_pretty(&map).map_err(|e| e.to_string())
}

/// 云端 progress.json 不存在。超时、401 和其他失败不能当成这个。
pub fn progress_file_missing(err: &str) -> bool {
    err.contains("HTTP 404")
}

/// 下载 progress.json。404 是空文件；其他错误原样向上，调用方不得 PUT。
pub fn read_progress_body(result: Result<Vec<u8>, String>) -> Result<String, String> {
    match result {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(err) if progress_file_missing(&err) => Ok(String::new()),
        Err(err) => Err(format!("读取云端阅读进度失败：{err}")),
    }
}

/// 准备要写回的 progress.json。`Ok(None)` 表示云端这本更新，不要 PUT。损坏的 JSON 会报错。
pub fn prepare_progress_put(result: Result<Vec<u8>, String>, name: &str, point: &ReadPoint) -> Result<Option<String>, String> {
    let raw = read_progress_body(result)?;
    if !raw.trim().is_empty() {
        let map: std::collections::BTreeMap<String, ReadPoint> = serde_json::from_str(&raw).map_err(|e| format!("云端阅读进度损坏：{e}"))?;
        if let Some(cloud) = map.get(name) {
            if cloud.updated_ms > point.updated_ms {
                return Ok(None);
            }
        }
    }
    Ok(Some(merge_progress_json(&raw, name, point)?))
}

/// 记下这本对应哪个云端文件名。上传成功或下载完成后调用。
pub fn set_cloud_name(base: &Path, id: &str, cloud_name: &str) -> Result<LocalBook, String> {
    let mut books = load(base)?;
    let book = books.iter_mut().find(|b| b.id == id).ok_or("书架上没有这本书")?;
    book.cloud_name = Some(cloud_name.to_string());
    let out = book.clone();
    save(base, &books)?;
    Ok(out)
}

/// 云端这个文件名对应的本机书。另存为「名字 (2)」靠 `cloud_name` 对上，不能把同名导入当成它。
pub fn local_for_cloud<'a>(local: &'a [LocalBook], cloud_name: &str) -> Option<&'a LocalBook> {
    if let Some(book) = local.iter().find(|b| b.cloud_name.as_deref() == Some(cloud_name)) {
        return Some(book);
    }
    local.iter().find(|b| b.origin == "cloud" && b.cloud_name.is_none() && b.name == cloud_name)
}

/// 电脑端云端列表：已在书架只认实际对上的那一本。
pub fn cloud_books_for_desk(entries: &[RemoteEntry], local: &[LocalBook]) -> Vec<CloudBook> {
    let mut books = cloud_books(entries, &[]);
    for book in &mut books {
        book.local_id = local_for_cloud(local, &book.name).map(|b| b.id.clone());
    }
    books
}

/// 关书时合并进度用的云端文件名。同名导入、以及另存为「名字 (2)」的下载，都不写到另一本上。
pub fn cloud_progress_name(book: &LocalBook) -> Option<&str> {
    match book.cloud_name.as_deref() {
        Some(linked) if linked == book.name => Some(book.name.as_str()),
        Some(_) => None,
        None if book.origin == "cloud" => Some(book.name.as_str()),
        None => None,
    }
}

/// 书架云端目录。拒绝 `.`、`..` 和空段，避免 `../` 写进笔记目录。空字符串由调用方换成默认目录。
pub fn validate_books_dir(dir: &str) -> Result<(), String> {
    if dir.split(['/', '\\']).any(|part| part.is_empty() || part == "." || part == "..") {
        return Err("云端目录不能包含 .、.. 或空段".into());
    }
    Ok(())
}

fn cancel_set() -> &'static Mutex<HashSet<String>> {
    static CELL: std::sync::OnceLock<Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn mark_cancel(id: &str) -> Result<(), String> {
    cancel_set().lock().map_err(|_| "上传状态锁损坏".to_string())?.insert(id.to_string());
    Ok(())
}

pub(crate) fn clear_cancel(id: &str) -> Result<(), String> {
    cancel_set().lock().map_err(|_| "上传状态锁损坏".to_string())?.remove(id);
    Ok(())
}

pub(crate) fn is_cancelled(id: &str) -> Result<bool, String> {
    Ok(cancel_set().lock().map_err(|_| "上传状态锁损坏".to_string())?.contains(id))
}

/// 本机删除失败时拿掉取消标记。删成了才留着，用来停掉还没传完的上传。
pub(crate) fn release_cancel_if_failed(id: &str, remove: Result<(), String>) -> Result<(), String> {
    if remove.is_err() {
        clear_cancel(id)?;
    }
    remove
}

/// 同名另存为「名字 (2)」，保留刚下到的字节。
pub fn save_download(base: &Path, name: &str, bytes: &[u8]) -> Result<LocalBook, String> {
    if book_ext(name).filter(|e| readable(e)).is_none() {
        return Err(format!("还不能下载：{name}"));
    }
    add_book(base, name, bytes, "cloud")
}

/// 书源按章下载时，把已经抓到的正文写回书架上的那本 txt。
/// 只覆盖这一本的文件，不新开一条书架记录。
/// `update_catalog` 为 false 时不重写书架目录，文件大小留到换源或最后一章再记。
pub fn write_book_text(base: &Path, id: &str, content: &str, update_catalog: bool) -> Result<u64, String> {
    let mut books = load(base)?;
    let size = content.len() as u64;
    let path = {
        let book = books.iter().find(|b| b.id == id).ok_or("书架上没有这本书")?;
        if book_ext(&book.name).as_deref() != Some("txt") {
            return Err("只能更新 txt 书籍".into());
        }
        file_dir(base, id).join(&book.name)
    };
    atomic_write(&path, content)?;
    if update_catalog {
        if let Some(book) = books.iter_mut().find(|b| b.id == id) {
            book.size = size;
        }
        save(base, &books)?;
    }
    Ok(size)
}

/// 覆盖这一本 txt，并更新书架目录里的大小。
pub fn replace_book_text(base: &Path, id: &str, content: &str) -> Result<u64, String> {
    write_book_text(base, id, content, true)
}

/// 手机和电脑都用这一条：书源章节写进已经在书架上的 txt。
#[tauri::command]
pub async fn shelf_write_text(app: tauri::AppHandle, id: String, content: String, update_catalog: bool) -> Result<u64, String> {
    use tauri::Manager;
    let base = app.path().app_data_dir().map_err(|e| format!("找不到应用数据目录：{e}"))?;
    tauri::async_runtime::spawn_blocking(move || write_book_text(&base, &id, &content, update_catalog))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/// 电脑端书架命令。书仍放在应用数据目录的同一套书架里，云端账号用笔记库的 WebDAV 凭据，不用手机的 `Spark:mobile:{id}`。
#[cfg(not(target_os = "android"))]
#[path = "shelf_desk.rs"]
pub mod desk;

#[cfg(target_os = "android")]
pub mod commands {
    use super::*;
    use crate::mobile::{list_vaults, VaultConfig};
    use crate::secret::read_secret;
    use crate::webdav::UreqDav;
    use std::fs::File;
    use std::io::Read;
    use tauri::{AppHandle, Manager};

    fn app_base(app: &AppHandle) -> Result<PathBuf, String> {
        app.path().app_data_dir().map_err(|e| format!("找不到应用数据目录：{e}"))
    }

    async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
        tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("后台任务失败：{e}"))?
    }

    fn vault(base: &Path, id: &str) -> Result<VaultConfig, String> {
        list_vaults(base)?.into_iter().find(|v| v.id == id).ok_or_else(|| "没有这个笔记库".into())
    }

    fn dav_for(base: &Path, vault_id: &str, remote_dir: &str) -> Result<UreqDav, String> {
        let v = vault(base, vault_id)?;
        let password = read_secret(&format!("Spark:mobile:{vault_id}"))?.ok_or("没有保存密码，请在「我的」里重新填写")?;
        UreqDav::new(&v.url, remote_dir, &v.username, &password)
    }

    fn stamp() -> String {
        chrono::Local::now().format("%Y-%m-%d/%H%M%S").to_string()
    }

    fn read_book(base: &Path, id: &str) -> Result<(LocalBook, Vec<u8>), String> {
        let (book, path) = book_file(base, id)?;
        let mut file = File::open(&path).map_err(|e| format!("读取书籍失败：{e}"))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| format!("读取书籍失败：{e}"))?;
        Ok((book, bytes))
    }

    #[tauri::command]
    pub async fn shelf_list(app: AppHandle) -> Result<Vec<LocalBook>, String> {
        blocking(move || list_local(&app_base(&app)?)).await
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ShelfUsage {
        pub books: u32,
        pub bytes: u64,
    }

    #[tauri::command]
    pub async fn shelf_usage(app: AppHandle) -> Result<ShelfUsage, String> {
        blocking(move || {
            let (books, bytes) = usage(&app_base(&app)?)?;
            Ok(ShelfUsage { books, bytes })
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_import(app: AppHandle, paths: Vec<String>) -> Result<Vec<LocalBook>, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let mut out = Vec::new();
            for path in &paths {
                // 系统文件选择器给的是 content:// 地址，不能按路径读，先拷到缓存目录
                if path.starts_with("content://") {
                    let cached = crate::secret_android::copy_to_cache(path)?;
                    let copied = PathBuf::from(&cached.path);
                    let result = import_path(&base, &copied);
                    if let Some(dir) = copied.parent() {
                        let _ = fs::remove_dir_all(dir);
                    }
                    out.push(result?);
                } else {
                    out.push(import_path(&base, Path::new(path.strip_prefix("file://").unwrap_or(path)))?);
                }
            }
            Ok(out)
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_remove(app: AppHandle, id: String) -> Result<(), String> {
        blocking(move || remove_local(&app_base(&app)?, &id)).await
    }

    #[tauri::command]
    pub async fn shelf_remove_downloads(app: AppHandle) -> Result<u32, String> {
        blocking(move || remove_downloads(&app_base(&app)?)).await
    }

    #[tauri::command]
    pub async fn shelf_cloud(app: AppHandle, vault_id: String, remote_dir: String) -> Result<Vec<CloudBook>, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            let local = list_local(&base)?;
            Ok(cloud_books(&dav.list()?, &local))
        })
        .await
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct UploadOutcome {
        pub done: bool,
        pub name: String,
        pub size: u64,
        pub modified: String,
    }

    #[tauri::command]
    pub async fn shelf_upload(app: AppHandle, vault_id: String, remote_dir: String, id: String, mode: String) -> Result<UploadOutcome, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let (book, bytes) = read_book(&base, &id)?;
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            let remote = cloud_books(&dav.list()?, &[]);
            match plan_upload(&book.name, &remote, &mode) {
                UploadPlan::Conflict { size, modified } => Ok(UploadOutcome { done: false, name: book.name, size, modified }),
                UploadPlan::Put { .. } => {
                    let name = upload_book(&dav, &book.name, &bytes, &remote, &mode, &stamp(), &|| Ok(false))?;
                    Ok(UploadOutcome { done: true, name, size: 0, modified: String::new() })
                }
            }
        })
        .await
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DownloadProgress {
        pub done: u64,
        pub total: Option<u64>,
    }

    #[tauri::command]
    pub async fn shelf_download(
        app: AppHandle,
        vault_id: String,
        remote_dir: String,
        rel: String,
        on_progress: tauri::ipc::Channel<DownloadProgress>,
    ) -> Result<LocalBook, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
            let bytes = dav.get_with_progress(&rel, &|done, total| {
                let _ = on_progress.send(DownloadProgress { done, total });
            })?;
            // 手机上同名就是已经下过的那本，不另存一份
            if let Some(existing) = list_local(&base)?.into_iter().find(|b| b.name == name) {
                return Ok(existing);
            }
            save_download(&base, &name, &bytes)
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_delete_cloud(app: AppHandle, vault_id: String, remote_dir: String, rel: String) -> Result<(), String> {
        blocking(move || {
            let base = app_base(&app)?;
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            dav.ensure_dir(".spark-trash")?;
            dav.move_to(&rel, &trash_rel(&rel, &stamp()))?;
            if let Some(name) = rel.rsplit('/').next() {
                if let Some(book) = list_local(&base)?.into_iter().find(|b| b.name == name) {
                    remove_local(&base, &book.id)?;
                }
            }
            Ok(())
        })
        .await
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct OpenedBook {
        pub path: String,
        pub name: String,
    }

    #[tauri::command]
    pub async fn shelf_book_file(app: AppHandle, id: String) -> Result<OpenedBook, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let (book, path) = book_file(&base, &id)?;
            if let Some(dir) = path.parent() {
                app.asset_protocol_scope().allow_directory(dir, true).map_err(|e| format!("放行书籍目录失败：{e}"))?;
            }
            Ok(OpenedBook { path: path.to_string_lossy().into_owned(), name: book.name })
        })
        .await
    }

    /// 手机上记下的阅读位置，打开书时先用它，不等网络
    #[tauri::command]
    pub async fn shelf_read_point(app: AppHandle, id: String) -> Result<Option<ReadPoint>, String> {
        blocking(move || read_point(&app_base(&app)?, &id)).await
    }

    /// 书架封面：有封面的给出图片路径（已放行给页面读取），没有封面的是空字符串
    #[tauri::command]
    pub async fn shelf_covers(app: AppHandle) -> Result<std::collections::BTreeMap<String, String>, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let dir = covers_dir(&base);
            if dir.exists() {
                app.asset_protocol_scope().allow_directory(&dir, false).map_err(|e| format!("放行封面目录失败：{e}"))?;
            }
            list_covers(&base)
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_cover_save(app: AppHandle, id: String, data: Vec<u8>) -> Result<(), String> {
        blocking(move || save_cover(&app_base(&app)?, &id, &data)).await
    }

    /// 书架上每本书读到哪里（0～1），书架页显示“读到 23%”用
    #[tauri::command]
    pub async fn shelf_progress(app: AppHandle) -> Result<std::collections::BTreeMap<String, f64>, String> {
        blocking(move || Ok(load_progress(&app_base(&app)?)?.into_iter().map(|(id, p)| (id, p.fraction)).collect())).await
    }

    #[tauri::command]
    pub async fn shelf_save_point(app: AppHandle, id: String, point: ReadPoint) -> Result<(), String> {
        blocking(move || write_point(&app_base(&app)?, &id, point)).await
    }

    /// 这本书的划线、心得和总结。没有时是空字符串
    #[tauri::command]
    pub async fn shelf_read_notes(app: AppHandle, id: String) -> Result<String, String> {
        blocking(move || read_notes(&app_base(&app)?, &id)).await
    }

    /// 整份覆盖这本书的读书笔记。空内容表示删掉
    #[tauri::command]
    pub async fn shelf_save_notes(app: AppHandle, id: String, content: String) -> Result<(), String> {
        blocking(move || write_notes(&app_base(&app)?, &id, &content)).await
    }

    /// 这本书的书签。没有时是空字符串
    #[tauri::command]
    pub async fn shelf_read_bookmarks(app: AppHandle, id: String) -> Result<String, String> {
        blocking(move || read_bookmarks(&app_base(&app)?, &id)).await
    }

    /// 整份覆盖这本书的书签。空内容或 [] 表示删掉
    #[tauri::command]
    pub async fn shelf_save_bookmarks(app: AppHandle, id: String, content: String) -> Result<(), String> {
        blocking(move || write_bookmarks(&app_base(&app)?, &id, &content)).await
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SyncedPoint {
        pub point: Option<ReadPoint>,
        pub from_cloud: bool,
    }

    /// 打开书时调用：云端进度更新就用云端的，否则把本地进度传上去
    #[tauri::command]
    pub async fn shelf_sync_point(app: AppHandle, vault_id: String, remote_dir: String, id: String) -> Result<SyncedPoint, String> {
        blocking(move || {
            let base = app_base(&app)?;
            let (book, _) = book_file(&base, &id)?;
            let local = read_point(&base, &id)?;
            if vault_id.is_empty() {
                return Ok(SyncedPoint { point: local, from_cloud: false });
            }
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            let raw = match dav.get(".spark/progress.json") {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => String::new(),
            };
            let map: std::collections::BTreeMap<String, ReadPoint> =
                if raw.trim().is_empty() { std::collections::BTreeMap::new() } else { serde_json::from_str(&raw).unwrap_or_default() };
            let cloud = map.get(&book.name).cloned();
            let chosen = newer_point(local.clone(), cloud.clone());
            let from_cloud = match (&local, &cloud) {
                (Some(a), Some(b)) => b.updated_ms > a.updated_ms,
                (None, Some(_)) => true,
                _ => false,
            };
            if from_cloud {
                if let Some(point) = &chosen {
                    write_point(&base, &id, point.clone())?;
                }
            } else if let Some(point) = &local {
                let next = merge_progress_json(&raw, &book.name, point)?;
                dav.ensure_dir(".spark")?;
                dav.put(".spark/progress.json", next.as_bytes())?;
            }
            Ok(SyncedPoint { point: chosen, from_cloud })
        })
        .await
    }

    /// 退出阅读时把这本书的进度写上云端，不覆盖别的书
    #[tauri::command]
    pub async fn shelf_push_point(app: AppHandle, vault_id: String, remote_dir: String, id: String) -> Result<(), String> {
        blocking(move || {
            if vault_id.is_empty() {
                return Ok(());
            }
            let base = app_base(&app)?;
            let Some(point) = read_point(&base, &id)? else { return Ok(()) };
            let (book, _) = book_file(&base, &id)?;
            let dav = dav_for(&base, &vault_id, &remote_dir)?;
            let raw = match dav.get(".spark/progress.json") {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(_) => String::new(),
            };
            let next = merge_progress_json(&raw, &book.name, &point)?;
            dav.ensure_dir(".spark")?;
            dav.put(".spark/progress.json", next.as_bytes())?;
            Ok(())
        })
        .await
    }

    fn check_rel(rel: &str) -> Result<(), String> {
        if rel.is_empty() || rel.split('/').any(|p| p.is_empty() || p == "." || p == "..") {
            Err("路径不对".into())
        } else {
            Ok(())
        }
    }

    fn read_dav(dav: &UreqDav, rel: &str) -> String {
        match dav.get(rel) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(_) => String::new(),
        }
    }

    /// 读笔记库里的一个文件：先读云端，云端没有时用手机上的副本
    #[tauri::command]
    pub async fn vault_text_read(app: AppHandle, vault_id: String, rel: String) -> Result<String, String> {
        blocking(move || {
            check_rel(&rel)?;
            let base = app_base(&app)?;
            let v = vault(&base, &vault_id)?;
            let password = read_secret(&format!("Spark:mobile:{vault_id}"))?.ok_or("没有保存密码，请在「我的」里重新填写")?;
            let dav = UreqDav::new(&v.url, &v.remote_dir, &v.username, &password)?;
            let remote = read_dav(&dav, &rel);
            if !remote.is_empty() {
                return Ok(remote);
            }
            let path = crate::mobile::vault_root(&base, &vault_id)?.join(&rel);
            match fs::read_to_string(&path) {
                Ok(s) => Ok(s),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
                Err(e) => Err(format!("读取笔记失败：{e}")),
            }
        })
        .await
    }

    /// 先上传到这个库的云端目录，成功后再写入手机上的副本
    #[tauri::command]
    pub async fn vault_text_write(app: AppHandle, vault_id: String, rel: String, content: String) -> Result<(), String> {
        blocking(move || {
            check_rel(&rel)?;
            let base = app_base(&app)?;
            let v = vault(&base, &vault_id)?;
            let password = read_secret(&format!("Spark:mobile:{vault_id}"))?.ok_or("没有保存密码，请在「我的」里重新填写")?;
            let dav = UreqDav::new(&v.url, &v.remote_dir, &v.username, &password)?;
            if let Some(parent) = Path::new(&rel).parent() {
                let parent = parent.to_string_lossy().replace('\\', "/");
                if !parent.is_empty() {
                    dav.ensure_dir(&parent)?;
                }
            }
            // 先上传。上传失败时不改手机上的副本，避免下次用旧的云端内容盖掉没传上去的划线
            dav.put(&rel, content.as_bytes())?;
            let path = crate::mobile::vault_root(&base, &vault_id)?.join(&rel);
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir).map_err(|e| format!("创建笔记目录失败：{e}"))?;
            }
            crate::vault::atomic_write(&path, &content)?;
            Ok(())
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_text_read(app: AppHandle, vault_id: String, remote_dir: String, rel: String) -> Result<String, String> {
        blocking(move || {
            check_rel(&rel)?;
            let dav = dav_for(&app_base(&app)?, &vault_id, &remote_dir)?;
            Ok(read_dav(&dav, &rel))
        })
        .await
    }

    #[tauri::command]
    pub async fn shelf_text_write(app: AppHandle, vault_id: String, remote_dir: String, rel: String, content: String) -> Result<(), String> {
        blocking(move || {
            check_rel(&rel)?;
            let dav = dav_for(&app_base(&app)?, &vault_id, &remote_dir)?;
            if let Some(parent) = Path::new(&rel).parent() {
                let parent = parent.to_string_lossy().replace('\\', "/");
                if !parent.is_empty() {
                    dav.ensure_dir(&parent)?;
                }
            }
            dav.put(&rel, content.as_bytes())?;
            Ok(())
        })
        .await
    }
}

fn restore_trashed(dav: &dyn Dav, trashed: &str, original: &str) -> Result<(), String> {
    dav.move_to(trashed, original).map_err(|e| format!("旧文件没能从回收站移回：{e}"))
}

/// 上传一本书。overwrite 时先把云端旧文件移进回收站；PUT 失败或这时取消，再移回去。
/// PUT 已经成功就留下新文件。`cancelled` 在破坏性步骤之前，以及旧文件进回收站之后、PUT 之前各看一次。
pub fn upload_book(
    dav: &dyn Dav,
    name: &str,
    bytes: &[u8],
    remote: &[CloudBook],
    mode: &str,
    stamp: &str,
    cancelled: &dyn Fn() -> Result<bool, String>,
) -> Result<String, String> {
    if cancelled()? {
        return Err("上传已取消".into());
    }
    match plan_upload(name, remote, mode) {
        UploadPlan::Conflict { .. } => Err("云端已有同名文件".into()),
        UploadPlan::Put { name: target } => {
            let overwritten = mode == "overwrite" && remote.iter().any(|b| b.name == name);
            if overwritten {
                if cancelled()? {
                    return Err("上传已取消".into());
                }
                let rel = remote.iter().find(|b| b.name == name).map(|b| b.rel.clone()).unwrap_or_else(|| name.to_string());
                let trashed = trash_rel(&rel, stamp);
                dav.ensure_dir(".spark-trash")?;
                dav.move_to(&rel, &trashed)?;
                if cancelled()? {
                    restore_trashed(dav, &trashed, &rel)?;
                    return Err("上传已取消".into());
                }
                dav.ensure_root()?;
                if let Err(e) = dav.put(&target, bytes) {
                    if let Err(back) = restore_trashed(dav, &trashed, &rel) {
                        return Err(format!("{e}（{back}）"));
                    }
                    return Err(e);
                }
                Ok(target)
            } else {
                if cancelled()? {
                    return Err("上传已取消".into());
                }
                dav.ensure_root()?;
                dav.put(&target, bytes)?;
                Ok(target)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    fn entry(rel: &str, dir: bool, size: u64) -> RemoteEntry {
        RemoteEntry { rel: rel.into(), etag: String::new(), is_dir: dir, size: Some(size), modified: "2026-10-09".into() }
    }

    struct MemDav {
        files: RefCell<BTreeMap<String, Vec<u8>>>,
    }

    impl Dav for MemDav {
        fn list(&self) -> Result<Vec<RemoteEntry>, String> {
            Ok(self.files.borrow().iter().map(|(k, v)| entry(k, false, v.len() as u64)).collect())
        }
        fn get(&self, rel: &str) -> Result<Vec<u8>, String> {
            self.files.borrow().get(rel).cloned().ok_or_else(|| "没有".into())
        }
        fn put(&self, rel: &str, bytes: &[u8]) -> Result<String, String> {
            self.files.borrow_mut().insert(rel.into(), bytes.to_vec());
            Ok(String::new())
        }
        fn delete(&self, rel: &str) -> Result<(), String> {
            self.files.borrow_mut().remove(rel);
            Ok(())
        }
        fn ensure_dir(&self, _rel: &str) -> Result<(), String> {
            Ok(())
        }
        fn move_to(&self, from: &str, to: &str) -> Result<(), String> {
            let bytes = self.get(from)?;
            self.put(to, &bytes)?;
            self.delete(from)
        }
    }

    #[test]
    fn imports_and_renames_duplicates() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-{}", now_ms()));
        let a = import_bytes(&dir, "三体.epub", b"aaa").unwrap();
        let b = import_bytes(&dir, "三体.epub", b"bbbb").unwrap();
        assert_eq!(a.name, "三体.epub");
        assert_eq!(b.name, "三体 (2).epub");
        assert_eq!(a.origin, "import");
        assert!(import_bytes(&dir, "图片.png", b"x").is_err());
        assert_eq!(import_bytes(&dir, "笔记.pdf", b"pdf").unwrap().name, "笔记.pdf");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_txt_keeps_the_same_book_and_updates_size() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-replace-{}", now_ms()));
        let book = import_bytes(&dir, "三体.txt", "旧".as_bytes()).unwrap();
        let next = "第一章\n新的正文";
        let size = replace_book_text(&dir, &book.id, next).unwrap();
        assert_eq!(size, next.len() as u64);
        let (loaded, path) = book_file(&dir, &book.id).unwrap();
        assert_eq!(loaded.id, book.id);
        assert_eq!(loaded.size, size);
        assert_eq!(fs::read_to_string(path).unwrap(), next);
        let epub = import_bytes(&dir, "三体.epub", b"e").unwrap();
        assert!(replace_book_text(&dir, &epub.id, "no").is_err());
        assert!(replace_book_text(&dir, "missing", "no").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_txt_can_leave_catalog_size_unchanged() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-replace-nocatalog-{}", now_ms()));
        let book = import_bytes(&dir, "三体.txt", "旧".as_bytes()).unwrap();
        let next = "第一章\n新的正文";
        let size = write_book_text(&dir, &book.id, next, false).unwrap();
        assert_eq!(size, next.len() as u64);
        let (loaded, path) = book_file(&dir, &book.id).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), next);
        assert_eq!(loaded.size, book.size);
        let updated = replace_book_text(&dir, &book.id, next).unwrap();
        assert_eq!(book_file(&dir, &book.id).unwrap().0.size, updated);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn notes_stay_on_this_phone_and_leave_with_the_book() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-notes-{}", now_ms()));
        let book = import_bytes(&dir, "三体.epub", b"a").unwrap();
        assert_eq!(read_notes(&dir, &book.id).unwrap(), "");
        write_notes(&dir, &book.id, "{\"annos\":[]}").unwrap();
        assert_eq!(read_notes(&dir, &book.id).unwrap(), "{\"annos\":[]}");
        write_notes(&dir, &book.id, "").unwrap();
        assert_eq!(read_notes(&dir, &book.id).unwrap(), "");
        write_notes(&dir, &book.id, "{\"summary\":\"读完了\"}").unwrap();
        write_bookmarks(&dir, &book.id, "[{\"id\":\"b1\"}]").unwrap();
        assert_eq!(read_bookmarks(&dir, &book.id).unwrap(), "[{\"id\":\"b1\"}]");
        remove_local(&dir, &book.id).unwrap();
        assert_eq!(read_notes(&dir, &book.id).unwrap(), "");
        assert_eq!(read_bookmarks(&dir, &book.id).unwrap(), "");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn covers_are_remembered_and_removed_with_the_book() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-cover-{}", now_ms()));
        let a = import_bytes(&dir, "三体.epub", b"a").unwrap();
        let b = import_bytes(&dir, "平凡的世界.txt", b"b").unwrap();
        assert!(list_covers(&dir).unwrap().is_empty());
        save_cover(&dir, &a.id, b"jpeg").unwrap();
        save_cover(&dir, &b.id, b"").unwrap();
        let covers = list_covers(&dir).unwrap();
        assert!(covers[&a.id].ends_with(&format!("{}.jpg", a.id)));
        assert_eq!(covers[&b.id], "");
        assert!(save_cover(&dir, "nope", b"x").is_err());
        remove_local(&dir, &a.id).unwrap();
        assert!(!cover_path(&dir, &a.id).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_downloads_keeps_imports() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-rm-{}", now_ms()));
        import_bytes(&dir, "三体.epub", b"a").unwrap();
        save_download(&dir, "原则.mobi", b"bb").unwrap();
        assert_eq!(remove_downloads(&dir).unwrap(), 1);
        let left = list_local(&dir).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "三体.epub");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cloud_list_flattens_and_skips_hidden() {
        let entries = vec![
            entry("人类简史.epub", false, 10),
            entry("小说/三体.epub", false, 20),
            entry(".spark/progress.json", false, 1),
            entry(".spark-trash/2026/旧.epub", false, 5),
            entry("封面.png", false, 3),
            entry("深入理解计算机系统.pdf", false, 30),
        ];
        let local = vec![LocalBook { id: "1".into(), name: "人类简史.epub".into(), size: 10, added_ms: 1, origin: "cloud".into(), cloud_name: None }];
        let books = cloud_books(&entries, &local);
        assert_eq!(books.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), ["三体.epub", "人类简史.epub", "深入理解计算机系统.pdf"]);
        assert_eq!(books.iter().find(|b| b.name == "人类简史.epub").unwrap().local_id.as_deref(), Some("1"));
        assert!(books.iter().find(|b| b.name.ends_with(".pdf")).unwrap().readable);
    }

    #[test]
    fn upload_asks_before_overwrite_and_keeps_old_in_trash() {
        let remote = cloud_books(&[entry("三体.epub", false, 18)], &[]);
        assert!(matches!(plan_upload("三体.epub", &remote, "check"), UploadPlan::Conflict { size: 18, .. }));
        let dav = MemDav { files: RefCell::new(BTreeMap::from([("三体.epub".into(), b"old".to_vec())])) };
        let written = upload_book(&dav, "三体.epub", b"new", &remote, "overwrite", "2026-10-09/153000", &|| Ok(false)).unwrap();
        assert_eq!(written, "三体.epub");
        assert_eq!(dav.get("三体.epub").unwrap(), b"new");
        assert_eq!(dav.get(".spark-trash/2026-10-09/153000/三体.epub").unwrap(), b"old");
        let renamed = upload_book(&dav, "三体.epub", b"copy", &cloud_books(&dav.list().unwrap(), &[]), "rename", "x", &|| Ok(false)).unwrap();
        assert_eq!(renamed, "三体 (2).epub");
    }

    struct ScriptDav {
        files: RefCell<BTreeMap<String, Vec<u8>>>,
        /// 对原文件名的 PUT 前几次失败
        fail_puts: RefCell<u32>,
    }

    impl Dav for ScriptDav {
        fn list(&self) -> Result<Vec<RemoteEntry>, String> {
            Ok(self.files.borrow().iter().map(|(k, v)| entry(k, false, v.len() as u64)).collect())
        }
        fn get(&self, rel: &str) -> Result<Vec<u8>, String> {
            self.files.borrow().get(rel).cloned().ok_or_else(|| "没有".into())
        }
        fn put(&self, rel: &str, bytes: &[u8]) -> Result<String, String> {
            if rel == "三体.epub" {
                let mut left = self.fail_puts.borrow_mut();
                if *left > 0 {
                    *left -= 1;
                    return Err("上传失败：超时".into());
                }
            }
            self.files.borrow_mut().insert(rel.into(), bytes.to_vec());
            Ok(String::new())
        }
        fn delete(&self, rel: &str) -> Result<(), String> {
            self.files.borrow_mut().remove(rel);
            Ok(())
        }
        fn ensure_dir(&self, _rel: &str) -> Result<(), String> {
            Ok(())
        }
        fn move_to(&self, from: &str, to: &str) -> Result<(), String> {
            let bytes = self.get(from)?;
            self.put(to, &bytes)?;
            self.delete(from)
        }
    }

    #[test]
    fn overwrite_put_failure_or_cancel_restores_old_file() {
        let remote = cloud_books(&[entry("三体.epub", false, 3)], &[]);
        let dav = ScriptDav { files: RefCell::new(BTreeMap::from([("三体.epub".into(), b"old".to_vec())])), fail_puts: RefCell::new(1) };
        let err = upload_book(&dav, "三体.epub", b"new", &remote, "overwrite", "2026-10-09/153000", &|| Ok(false)).unwrap_err();
        assert!(err.contains("超时"), "{err}");
        assert_eq!(dav.get("三体.epub").unwrap(), b"old");
        assert!(dav.get(".spark-trash/2026-10-09/153000/三体.epub").is_err());

        let dav = ScriptDav { files: RefCell::new(BTreeMap::from([("三体.epub".into(), b"old".to_vec())])), fail_puts: RefCell::new(0) };
        let calls = RefCell::new(0u32);
        let err = upload_book(&dav, "三体.epub", b"new", &remote, "overwrite", "2026-10-09/153000", &|| {
            let mut n = calls.borrow_mut();
            *n += 1;
            Ok(*n >= 3)
        })
        .unwrap_err();
        assert!(err.contains("已取消"), "{err}");
        assert_eq!(dav.get("三体.epub").unwrap(), b"old");
        assert!(dav.get(".spark-trash/2026-10-09/153000/三体.epub").is_err());
    }

    #[test]
    fn progress_download_errors_are_not_an_empty_file() {
        let point = ReadPoint { cfi: "local".into(), fraction: 0.2, updated_ms: 10, section: None, char_offset: None };
        let missing = prepare_progress_put(Err("下载失败：HTTP 404".into()), "三体.epub", &point).unwrap().unwrap();
        assert!(missing.contains("三体.epub"));
        assert!(missing.contains("local"));
        for err in ["下载失败：账号或密码不正确（HTTP 401）", "下载失败：Connection timed out", "下载失败：HTTP 500"] {
            assert!(prepare_progress_put(Err(err.into()), "三体.epub", &point).is_err(), "{err}");
        }
        assert!(prepare_progress_put(Ok(b"{".to_vec()), "三体.epub", &point).unwrap_err().contains("损坏"));
        let newer = prepare_progress_put(
            Ok(r#"{"三体.epub":{"cfi":"cloud","fraction":0.8,"updatedMs":20}}"#.as_bytes().to_vec()),
            "三体.epub",
            &point,
        )
        .unwrap();
        assert!(newer.is_none());
        let older = prepare_progress_put(
            Ok(r#"{"另一本.epub":{"cfi":"x","fraction":0.1,"updatedMs":1},"三体.epub":{"cfi":"old","fraction":0.1,"updatedMs":5}}"#.as_bytes().to_vec()),
            "三体.epub",
            &point,
        )
        .unwrap()
        .unwrap();
        assert!(older.contains("另一本.epub"));
        assert!(older.contains("local"));
        assert!(!older.contains("\"cfi\": \"old\"") && !older.contains("\"cfi\":\"old\""));
    }

    #[test]
    fn download_same_name_keeps_bytes_and_does_not_alias_import() {
        let dir = std::env::temp_dir().join(format!("spark-shelf-dl-{}", now_ms()));
        let _ = fs::remove_dir_all(&dir);
        let imported = import_bytes(&dir, "三体.epub", b"local-import").unwrap();
        let downloaded = save_download(&dir, "三体.epub", b"from-cloud").unwrap();
        assert_eq!(downloaded.name, "三体 (2).epub");
        assert_ne!(downloaded.id, imported.id);
        assert_eq!(fs::read(book_file(&dir, &downloaded.id).unwrap().1).unwrap(), b"from-cloud");
        assert_eq!(fs::read(book_file(&dir, &imported.id).unwrap().1).unwrap(), b"local-import");
        set_cloud_name(&dir, &downloaded.id, "三体.epub").unwrap();
        let local = list_local(&dir).unwrap();
        let linked = local_for_cloud(&local, "三体.epub").unwrap();
        assert_eq!(linked.id, downloaded.id);
        assert_eq!(linked.name, "三体 (2).epub");
        let listed = cloud_books_for_desk(&[entry("三体.epub", false, 10)], &local);
        assert_eq!(listed.iter().find(|b| b.name == "三体.epub").unwrap().local_id.as_deref(), Some(downloaded.id.as_str()));
        assert!(cloud_progress_name(&imported).is_none());
        assert!(cloud_progress_name(local_for_cloud(&local, "三体.epub").unwrap()).is_none());
        let uploaded = LocalBook {
            id: "up".into(),
            name: "三体.epub".into(),
            size: 1,
            added_ms: 1,
            origin: "import".into(),
            cloud_name: Some("三体.epub".into()),
        };
        assert_eq!(cloud_progress_name(&uploaded), Some("三体.epub"));
        let only_import = cloud_books_for_desk(&[entry("三体.epub", false, 12)], std::slice::from_ref(&imported));
        assert!(only_import[0].local_id.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn books_dir_rejects_dot_segments() {
        assert!(validate_books_dir("spark-books").is_ok());
        assert!(validate_books_dir("书架/2026").is_ok());
        for bad in ["..", ".", "../笔记", "spark-books/../笔记", "a//b", "a/", "/a", "a/.", "a/..", r"a\..\笔记"] {
            assert!(validate_books_dir(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn failed_remove_clears_cancel_so_upload_can_retry() {
        let id = format!("cancel-{}", now_ms());
        mark_cancel(&id).unwrap();
        let err = release_cancel_if_failed(&id, Err("删除书籍失败：忙".into())).unwrap_err();
        assert!(err.contains("忙"));
        assert!(!is_cancelled(&id).unwrap());
        mark_cancel(&id).unwrap();
        release_cancel_if_failed(&id, Ok(())).unwrap();
        assert!(is_cancelled(&id).unwrap());
        clear_cancel(&id).unwrap();
    }

    #[test]
    fn newer_progress_wins_and_merge_keeps_other_books() {
        let local = ReadPoint { cfi: "local".into(), fraction: 0.2, updated_ms: 10, section: None, char_offset: None };
        let cloud = ReadPoint { cfi: "cloud".into(), fraction: 0.8, updated_ms: 20, section: None, char_offset: None };
        assert_eq!(newer_point(Some(local.clone()), Some(cloud.clone())).unwrap().cfi, "cloud");
        assert_eq!(newer_point(Some(cloud.clone()), Some(local.clone())).unwrap().cfi, "cloud");
        let merged = merge_progress_json(r#"{"另一本.epub":{"cfi":"x","fraction":0.1,"updatedMs":1}}"#, "三体.epub", &local).unwrap();
        assert!(merged.contains("另一本.epub"));
        assert!(merged.contains("三体.epub"));
        assert!(merged.contains("local"));
        assert!(cloud_is_newer(Some(&local), Some(&cloud)));
        assert!(!cloud_is_newer(Some(&cloud), Some(&local)));
        assert!(!cloud_is_newer(Some(&local), Some(&local)));
        assert!(cloud_is_newer(None, Some(&cloud)));
        assert!(!cloud_is_newer(Some(&local), None));
    }

    #[test]
    fn remote_name_match_is_exact() {
        let remote = cloud_books(&[entry("三体.epub", false, 1), entry("三体 (2).epub", false, 1)], &[]);
        assert!(remote_has_name(&remote, "三体.epub"));
        assert!(remote_has_name(&remote, "三体 (2).epub"));
        assert!(!remote_has_name(&remote, "三体 (3).epub"));
    }

    #[test]
    fn rename_local_only_changes_that_book() {
        let base = std::env::temp_dir().join(format!("spark-shelf-rename-{}", now_ms()));
        let _ = fs::remove_dir_all(&base);
        let book = import_bytes(&base, "三体.epub", b"hello").unwrap();
        let other = import_bytes(&base, "另一本.epub", b"x").unwrap();
        let renamed = rename_local(&base, &book.id, "三体 (2).epub").unwrap();
        assert_eq!(renamed.name, "三体 (2).epub");
        assert_eq!(book_file(&base, &book.id).unwrap().0.name, "三体 (2).epub");
        assert!(file_dir(&base, &book.id).join("三体 (2).epub").is_file());
        assert_eq!(book_file(&base, &other.id).unwrap().0.name, "另一本.epub");
        let _ = fs::remove_dir_all(&base);
    }
}
