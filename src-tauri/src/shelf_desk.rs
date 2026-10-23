//! 电脑端书架。本地书和进度沿用 `shelf` 的目录；WebDAV 密码从笔记库凭据读取。

use super::{
    book_file, cloud_books, cloud_books_for_desk, cloud_is_newer, cloud_progress_name, import_bytes, import_path, is_cancelled, list_covers,
    list_local, local_for_cloud, mark_cancel, newer_point, prepare_progress_put, read_point, release_cancel_if_failed, remote_has_name,
    remove_local, rename_local, save_cover, save_download, set_cloud_name, trash_rel, upload_book, validate_books_dir, write_point, CloudBook,
    LocalBook, ReadPoint, UploadPlan,
};
use crate::webdav::{Dav, UreqDav};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn app_base(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| format!("找不到应用数据目录：{e}"))
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("后台任务失败：{e}"))?
}

fn books_dir_name(remote_dir: &str) -> Result<String, String> {
    let dir = remote_dir.trim();
    let dir = if dir.is_empty() { "spark-books" } else { dir };
    validate_books_dir(dir)?;
    Ok(dir.to_string())
}

fn dav_for(root: &Path, url: &str, username: &str, remote_dir: &str) -> Result<UreqDav, String> {
    let dir = books_dir_name(remote_dir)?;
    if url.trim().is_empty() || username.trim().is_empty() {
        return Err("这个笔记库没有配置 WebDAV".into());
    }
    let password = crate::webdav::load_password(root)?.filter(|p| !p.is_empty()).ok_or_else(|| "请先填写 WebDAV 密码".to_string())?;
    UreqDav::new(url.trim(), &dir, username.trim(), &password)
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

fn allow_file(app: &AppHandle, path: &Path) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        app.asset_protocol_scope().allow_directory(dir, true).map_err(|e| format!("放行书籍目录失败：{e}"))?;
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadOutcome {
    pub done: bool,
    pub name: String,
    pub size: u64,
    pub modified: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub done: u64,
    pub total: Option<u64>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedBook {
    pub path: String,
    pub name: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedPoint {
    pub point: Option<ReadPoint>,
    pub from_cloud: bool,
}

#[tauri::command]
pub async fn desk_shelf_list(app: AppHandle) -> Result<Vec<LocalBook>, String> {
    blocking(move || list_local(&app_base(&app)?)).await
}

#[tauri::command]
pub async fn desk_shelf_import(app: AppHandle, paths: Vec<String>) -> Result<Vec<LocalBook>, String> {
    blocking(move || {
        let base = app_base(&app)?;
        let mut out = Vec::new();
        for path in &paths {
            out.push(import_path(&base, Path::new(path))?);
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_import_bytes(app: AppHandle, name: String, data: Vec<u8>) -> Result<LocalBook, String> {
    blocking(move || import_bytes(&app_base(&app)?, &name, &data)).await
}

#[tauri::command]
pub async fn desk_shelf_remove(app: AppHandle, id: String) -> Result<(), String> {
    mark_cancel(&id)?;
    let id2 = id.clone();
    let result = blocking(move || remove_local(&app_base(&app)?, &id)).await;
    release_cancel_if_failed(&id2, result)
}

#[tauri::command]
pub async fn desk_shelf_book_file(app: AppHandle, id: String) -> Result<OpenedBook, String> {
    let app2 = app.clone();
    blocking(move || {
        let base = app_base(&app)?;
        let (book, path) = book_file(&base, &id)?;
        allow_file(&app2, &path)?;
        Ok(OpenedBook { path: path.to_string_lossy().into_owned(), name: book.name })
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_covers(app: AppHandle) -> Result<std::collections::BTreeMap<String, String>, String> {
    let app2 = app.clone();
    blocking(move || {
        let base = app_base(&app)?;
        let found = list_covers(&base)?;
        if let Some((_, path)) = found.iter().find(|(_, p)| !p.is_empty()) {
            allow_file(&app2, Path::new(path))?;
        }
        Ok(found)
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_cover_save(app: AppHandle, id: String, data: Vec<u8>) -> Result<(), String> {
    blocking(move || save_cover(&app_base(&app)?, &id, &data)).await
}

#[tauri::command]
pub async fn desk_shelf_progress(app: AppHandle) -> Result<std::collections::BTreeMap<String, f64>, String> {
    blocking(move || Ok(super::load_progress(&app_base(&app)?)?.into_iter().map(|(id, p)| (id, p.fraction)).collect())).await
}

#[tauri::command]
pub async fn desk_shelf_read_point(app: AppHandle, id: String) -> Result<Option<ReadPoint>, String> {
    blocking(move || read_point(&app_base(&app)?, &id)).await
}

#[tauri::command]
pub async fn desk_shelf_save_point(app: AppHandle, id: String, point: ReadPoint) -> Result<(), String> {
    blocking(move || write_point(&app_base(&app)?, &id, point)).await
}

#[tauri::command]
pub async fn desk_shelf_cloud(app: AppHandle, root: String, url: String, username: String, remote_dir: String) -> Result<Vec<CloudBook>, String> {
    blocking(move || {
        let base = app_base(&app)?;
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        let local = list_local(&base)?;
        Ok(cloud_books_for_desk(&dav.list()?, &local))
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_upload(
    app: AppHandle,
    root: String,
    url: String,
    username: String,
    remote_dir: String,
    id: String,
    mode: String,
) -> Result<UploadOutcome, String> {
    blocking(move || {
        if is_cancelled(&id)? {
            return Err("上传已取消".into());
        }
        let base = app_base(&app)?;
        let (book, bytes) = read_book(&base, &id)?;
        if is_cancelled(&id)? {
            return Err("上传已取消".into());
        }
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        let remote = cloud_books(&dav.list()?, &[]);
        match super::plan_upload(&book.name, &remote, &mode) {
            UploadPlan::Conflict { size, modified } => {
                let suggest = match super::plan_upload(&book.name, &remote, "rename") {
                    UploadPlan::Put { name } => name,
                    UploadPlan::Conflict { .. } => super::alt_name(&book.name, 2),
                };
                Ok(UploadOutcome { done: false, name: suggest, size, modified })
            }
            UploadPlan::Put { .. } => {
                let uploaded = upload_book(&dav, &book.name, &bytes, &remote, &mode, &stamp(), &|| is_cancelled(&id))?;
                let stored = if uploaded != book.name {
                    match rename_local(&base, &id, &uploaded) {
                        Ok(renamed) => renamed.name,
                        Err(e) if e.contains("书架上没有这本书") => uploaded,
                        Err(e) => return Err(e),
                    }
                } else {
                    uploaded
                };
                if book_file(&base, &id).is_ok() {
                    set_cloud_name(&base, &id, &stored)?;
                }
                Ok(UploadOutcome { done: true, name: stored, size: 0, modified: String::new() })
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_download(
    app: AppHandle,
    root: String,
    url: String,
    username: String,
    remote_dir: String,
    rel: String,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<LocalBook, String> {
    blocking(move || {
        let base = app_base(&app)?;
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
        let bytes = dav.get_with_progress(&rel, &|done, total| {
            let _ = on_progress.send(DownloadProgress { done, total });
        })?;
        let book = save_download(&base, &name, &bytes)?;
        set_cloud_name(&base, &book.id, &name)
    })
    .await
}

#[tauri::command]
pub async fn desk_shelf_delete_cloud(app: AppHandle, root: String, url: String, username: String, remote_dir: String, rel: String) -> Result<(), String> {
    blocking(move || {
        let base = app_base(&app)?;
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        dav.ensure_dir(".spark-trash")?;
        dav.move_to(&rel, &trash_rel(&rel, &stamp()))?;
        let file_name = rel.rsplit('/').next().unwrap_or(&rel);
        let local = list_local(&base)?;
        if let Some(book) = local_for_cloud(&local, file_name) {
            let id = book.id.clone();
            mark_cancel(&id)?;
            if let Err(e) = release_cancel_if_failed(&id, remove_local(&base, &id)) {
                if e.contains("书架上没有这本书") {
                    return Ok(());
                }
                return Err(format!("云端已删除，这台电脑上的副本还在：{e}"));
            }
        }
        Ok(())
    })
    .await
}

/// 打开时只比较进度：云端较新才写入本机。不在这里上传。
#[tauri::command]
pub async fn desk_shelf_pull_point(app: AppHandle, root: String, url: String, username: String, remote_dir: String, id: String) -> Result<SyncedPoint, String> {
    blocking(move || {
        let base = app_base(&app)?;
        let (book, _) = book_file(&base, &id)?;
        let Some(progress_name) = cloud_progress_name(&book).map(|s| s.to_string()) else {
            return Ok(SyncedPoint { point: read_point(&base, &id)?, from_cloud: false });
        };
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        let raw = super::read_progress_body(dav.get(".spark/progress.json"))?;
        let map: std::collections::BTreeMap<String, ReadPoint> = if raw.trim().is_empty() {
            std::collections::BTreeMap::new()
        } else {
            serde_json::from_str(&raw).map_err(|e| format!("云端阅读进度损坏：{e}"))?
        };
        // 网络回来后再读一次本机进度，避免阅读中刚记下的位置被旧的云端进度盖掉
        let local = read_point(&base, &id)?;
        let cloud = map.get(&progress_name).cloned();
        let from_cloud = cloud_is_newer(local.as_ref(), cloud.as_ref());
        let chosen = newer_point(local, cloud);
        if from_cloud {
            if let Some(point) = &chosen {
                write_point(&base, &id, point.clone())?;
            }
        }
        Ok(SyncedPoint { point: chosen, from_cloud })
    })
    .await
}

fn progress_write_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

/// 云端目录有这个文件名时，只合并这一本。没有上传过的书不写云端。
#[tauri::command]
pub async fn desk_shelf_push_point(app: AppHandle, root: String, url: String, username: String, remote_dir: String, id: String) -> Result<(), String> {
    blocking(move || {
        let base = app_base(&app)?;
        let Some(point) = read_point(&base, &id)? else { return Ok(()) };
        let (book, _) = book_file(&base, &id)?;
        let Some(progress_name) = cloud_progress_name(&book).map(|s| s.to_string()) else { return Ok(()) };
        let dav = dav_for(Path::new(&root), &url, &username, &remote_dir)?;
        let remote = cloud_books(&dav.list()?, &[]);
        if !remote_has_name(&remote, &progress_name) {
            return Ok(());
        }
        // 整份 progress.json 是读出来、合并这一本、再写回去。两本同时上传时必须串行，否则后一次 PUT 会盖掉前一本。
        let _guard = progress_write_lock().lock().unwrap_or_else(|err| err.into_inner());
        let Some(next) = prepare_progress_put(dav.get(".spark/progress.json"), &progress_name, &point)? else {
            return Ok(());
        };
        dav.ensure_dir(".spark")?;
        dav.put(".spark/progress.json", next.as_bytes())?;
        Ok(())
    })
    .await
}
