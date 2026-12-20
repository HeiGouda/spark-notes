mod ai;
mod boss;
mod archive;
mod book;
mod booksource;
mod chat;
mod diagram_text;
mod doctype;
mod fsops;
mod git;
mod history;
mod index;
#[cfg(any(test, target_os = "android"))]
mod mobile;
mod notes;
mod secret;
#[cfg(target_os = "android")]
mod secret_android;
mod shelf;
mod times;
mod vault;
mod watch;
mod webdav;

use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::collections::HashMap;
#[cfg(windows)]
use std::sync::OnceLock;
use vault::{NoteFile, TreeNode};

/// 当前笔记库的索引连接（切换笔记库时重新打开）
#[derive(Default)]
struct IndexState(Mutex<Option<(PathBuf, Connection)>>);

/// 在后台线程里使用索引，避免首次建索引等耗时操作阻塞界面线程
async fn with_index<T: Send + 'static>(
    app: AppHandle,
    root: String,
    f: impl FnOnce(&mut Connection, &Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<IndexState>();
        let mut guard = state.0.lock().map_err(|_| "索引状态异常".to_string())?;
        let root = PathBuf::from(root);
        if guard.as_ref().map(|(r, _)| r != &root).unwrap_or(true) {
            *guard = Some((root.clone(), index::open(&root)?));
        }
        let (_, conn) = guard.as_mut().expect("just set");
        f(conn, &root)
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[derive(serde::Serialize)]
struct ScanResult {
    nodes: Vec<TreeNode>,
    /// 文件时间记录读写失败：文件树照常显示，时间可能不准
    warning: Option<String>,
}

/// 扫描文件树，时间按 `.ttnote/config/times.json` 记录的显示。手机只读，不更新记录。
#[tauri::command]
async fn vault_scan(root: String) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        let mut nodes = vault::scan(root)?;
        let write = cfg!(not(target_os = "android")) && times::writable();
        let warning = times::apply(root, &mut nodes, write).err();
        Ok(ScanResult { nodes, warning })
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
fn vault_watch(
    app: AppHandle,
    state: tauri::State<'_, watch::WatchState>,
    root: String,
) -> Result<(), String> {
    watch::watch(app, &state, &root)
}

#[tauri::command]
async fn index_sync(app: AppHandle, root: String) -> Result<index::SyncStats, String> {
    with_index(app, root, index::sync).await
}

#[tauri::command]
async fn index_search(
    app: AppHandle,
    root: String,
    query: String,
    limit: usize,
) -> Result<Vec<index::SearchHit>, String> {
    with_index(app, root, move |c, _| index::search(c, &query, limit)).await
}

#[tauri::command]
async fn index_tags(app: AppHandle, root: String) -> Result<Vec<index::TagCount>, String> {
    with_index(app, root, |c, _| index::tags(c)).await
}

#[tauri::command]
async fn index_tag_notes(
    app: AppHandle,
    root: String,
    tag: String,
) -> Result<Vec<index::NoteRef>, String> {
    with_index(app, root, move |c, _| index::tag_notes(c, &tag)).await
}

#[tauri::command]
async fn link_backlinks(
    app: AppHandle,
    root: String,
    path: String,
) -> Result<Vec<index::Backlink>, String> {
    with_index(app, root, move |c, _| index::backlinks(c, &path)).await
}

/// 改名 / 移动之后、刷新索引之前调用，返回被改写的笔记
#[tauri::command]
async fn link_rewrite(
    app: AppHandle,
    root: String,
    from: String,
    to: String,
) -> Result<Vec<String>, String> {
    with_index(app, root, move |c, r| {
        index::rewrite_links(c, r, &from, &to)
    })
    .await
}

/// 打开笔记库时调用：只把这个笔记库目录加入 asset 协议白名单，用于显示笔记里的相对路径图片
#[tauri::command]
fn vault_allow_assets(app: tauri::AppHandle, root: String) -> Result<(), String> {
    let path = Path::new(&root);
    if !path.is_dir() {
        return Err(format!("笔记库目录不存在：{root}"));
    }
    app.asset_protocol_scope()
        .allow_directory(path, true)
        .map_err(|e| format!("放行附件目录失败：{e}"))
}

#[tauri::command]
fn note_read(root: String, path: String) -> Result<NoteFile, String> {
    let root = Path::new(&root);
    let mut file = vault::read_note(root, &path)?;
    if let Some(created) = times::created_of(root, &path) {
        file.created_ms = Some(created);
    }
    Ok(file)
}

#[tauri::command]
fn note_write(root: String, path: String, content: String) -> Result<(), String> {
    let root_path = Path::new(&root);
    history::before_write(root_path, &path, &content)?;
    vault::write_note(root_path, &path, &content)
}

#[tauri::command]
fn history_list(root: String, path: String) -> Result<Vec<history::HistoryVersion>, String> {
    history::list(Path::new(&root), &path)
}

#[tauri::command]
fn history_read(root: String, path: String, id: String) -> Result<String, String> {
    history::read(Path::new(&root), &path, &id)
}

#[tauri::command]
fn history_snapshot(root: String, path: String) -> Result<(), String> {
    history::snapshot_now(Path::new(&root), &path)
}

#[tauri::command]
fn history_restore(root: String, path: String, id: String) -> Result<(), String> {
    history::restore(Path::new(&root), &path, &id)
}

#[tauri::command]
fn trash_list(root: String) -> Result<Vec<fsops::TrashItem>, String> {
    fsops::trash_list(Path::new(&root))
}

#[tauri::command]
fn trash_restore(root: String, id: String) -> Result<(), String> {
    fsops::trash_restore(Path::new(&root), &id)
}

#[tauri::command]
fn trash_delete(root: String, id: String) -> Result<(), String> {
    fsops::trash_delete(Path::new(&root), &id)
}

#[tauri::command]
async fn trash_empty(root: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fsops::trash_empty(Path::new(&root)))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn retain_prune(root: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        let (history_days, trash_days) = history::retention_days(root);
        history::prune(root, history_days)?;
        fsops::trash_prune(root, trash_days)
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

fn resolve_webdav_password(root: &Path, password: &str) -> Result<String, String> {
    if !password.is_empty() {
        return Ok(password.to_string());
    }
    webdav::load_password(root)?.ok_or_else(|| "请先填写 WebDAV 密码".into())
}

#[tauri::command]
async fn webdav_test(
    root: String,
    url: String,
    remote_dir: String,
    username: String,
    password: String,
) -> Result<webdav::RemoteInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let password = resolve_webdav_password(Path::new(&root), &password)?;
        webdav::test_connection(&url, &remote_dir, &username, &password)
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn webdav_preview(
    root: String,
    url: String,
    remote_dir: String,
    username: String,
) -> Result<webdav::Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = Path::new(&root);
        let password = resolve_webdav_password(root_path, "")?;
        webdav::preview_vault(root_path, &url, &remote_dir, &username, &password)
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn webdav_run(
    root: String,
    url: String,
    remote_dir: String,
    username: String,
    direction: webdav::Direction,
    accept: Vec<String>,
    force: bool,
) -> Result<webdav::SyncReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = Path::new(&root);
        let password = resolve_webdav_password(root_path, "")?;
        webdav::run_vault(
            root_path,
            &url,
            &remote_dir,
            &username,
            &password,
            direction,
            &accept,
            force,
        )
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
fn webdav_save_password(root: String, password: String) -> Result<(), String> {
    webdav::save_password(Path::new(&root), &password)
}

#[tauri::command]
fn webdav_has_password(root: String) -> Result<bool, String> {
    Ok(webdav::load_password(Path::new(&root))?.is_some_and(|p| !p.is_empty()))
}

#[tauri::command]
async fn vault_export_zip(root: String, dest: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        archive::export_zip(Path::new(&root), Path::new(&dest))
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn vault_import_zip(zip_path: String, dest: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        archive::import_zip(Path::new(&zip_path), Path::new(&dest))
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
fn vault_create(parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty()
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.starts_with('.')
    {
        return Err("笔记库名称无效".into());
    }
    let path = Path::new(&parent).join(name);
    if path.exists() {
        return Err("已存在同名文件夹".into());
    }
    std::fs::create_dir(&path).map_err(|e| format!("无法创建笔记库：{e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn note_create(
    root: String,
    dir: String,
    name: Option<String>,
    kind: Option<String>,
) -> Result<String, String> {
    let kind = doctype::DocKind::parse(kind.as_deref().unwrap_or("note"))?;
    fsops::create_doc(Path::new(&root), &dir, name.as_deref(), kind)
}

#[tauri::command]
fn folder_create(root: String, dir: String, name: Option<String>) -> Result<String, String> {
    fsops::create_folder(Path::new(&root), &dir, name.as_deref())
}

#[tauri::command]
fn book_create(root: String, dir: String, name: Option<String>) -> Result<String, String> {
    book::create_book(Path::new(&root), &dir, name.as_deref())
}

#[tauri::command]
fn sheet_create(
    root: String,
    book: String,
    kind: String,
    name: Option<String>,
) -> Result<String, String> {
    book::create_sheet(
        Path::new(&root),
        &book,
        doctype::DocKind::parse(&kind)?,
        name.as_deref(),
    )
}

#[tauri::command]
fn sheet_duplicate(root: String, path: String) -> Result<String, String> {
    book::duplicate_sheet(Path::new(&root), &path)
}

#[tauri::command]
fn book_set_order(root: String, book: String, order: Vec<String>) -> Result<(), String> {
    book::set_order(Path::new(&root), &book, &order)
}

#[tauri::command]
fn entry_rename(root: String, path: String, name: String) -> Result<String, String> {
    let root = Path::new(&root);
    // 表格簿里的表要检查同簿重名并保持顺序
    let rel = if book::parent_book(&path).is_some() {
        book::rename_sheet(root, &path, &name)?
    } else {
        fsops::rename_entry(root, &path, &name)?
    };
    relocate_history(root, &path, &rel);
    Ok(rel)
}

/// 文件已经改名 / 移动成功，历史版本和时间记录迁移失败不应让前端以为操作失败
fn relocate_history(root: &Path, from: &str, to: &str) {
    if let Err(e) = history::relocate(root, from, to) {
        eprintln!("{e}");
    }
    if let Err(e) = times::relocate(root, from, to) {
        eprintln!("迁移文件时间记录失败：{e}");
    }
}

#[tauri::command]
fn entry_move(root: String, path: String, target_dir: String) -> Result<String, String> {
    let root = Path::new(&root);
    let rel = fsops::move_entry(root, &path, &target_dir)?;
    relocate_history(root, &path, &rel);
    Ok(rel)
}

#[tauri::command]
fn entry_trash(root: String, path: String) -> Result<(), String> {
    let root = Path::new(&root);
    fsops::trash_entry(root, &path)?;
    if let Err(e) = times::forget(root, &path) {
        eprintln!("清除文件时间记录失败：{e}");
    }
    Ok(())
}

/// 用系统默认程序打开笔记库里的文件（Spark 无法显示的图）
#[tauri::command]
fn entry_open_external(root: String, path: String) -> Result<(), String> {
    let full = vault::resolve(Path::new(&root), &path)?;
    if !full.is_file() {
        return Err(format!("文件不存在：{path}"));
    }
    tauri_plugin_opener::open_path(&full, None::<&str>)
        .map_err(|e| format!("用默认程序打开失败：{e}"))
}

fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| format!("无效编码：{s}"))?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// 附件内容以原始二进制传输，避免把大图片编码成 JSON 数组；参数放在请求头里（URL 编码）
#[tauri::command]
fn attachment_save(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("附件数据格式错误".into());
    };
    let header = |key: &str| -> Result<String, String> {
        let raw = request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("缺少参数 {key}"))?;
        percent_decode(raw)
    };
    fsops::save_attachment(
        Path::new(&header("x-root")?),
        &header("x-note")?,
        &header("x-name")?,
        bytes,
    )
}

#[tauri::command]
fn preview_import(request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("文件数据格式错误".into());
    };
    let header = |key: &str| -> Result<String, String> {
        let raw = request.headers().get(key).and_then(|v| v.to_str().ok()).ok_or_else(|| format!("缺少参数 {key}"))?;
        percent_decode(raw)
    };
    fsops::place_preview(Path::new(&header("x-root")?), &header("x-dir")?, &header("x-name")?, bytes)
}

#[tauri::command]
fn preview_import_paths(root: String, dir: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    fsops::place_preview_paths(Path::new(&root), &dir, &paths)
}

#[tauri::command]
fn attachment_import(root: String, note: String, source: String) -> Result<String, String> {
    fsops::import_attachment(Path::new(&root), &note, &source)
}

#[tauri::command]
fn attachment_copy(root: String, src_note: String, link: String, dst_note: String) -> Result<String, String> {
    fsops::copy_attachment(Path::new(&root), &src_note, &link, &dst_note)
}

#[tauri::command]
fn vault_config_read(root: String, name: String) -> Result<Option<String>, String> {
    fsops::config_read(Path::new(&root), &name)
}

#[tauri::command]
fn vault_config_write(root: String, name: String, content: String) -> Result<(), String> {
    fsops::config_write(Path::new(&root), &name, &content)
}

#[tauri::command]
async fn git_status(root: String) -> Result<git::GitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || git::status(Path::new(&root)))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_log(root: String) -> Result<Vec<git::GitLogEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || git::log(Path::new(&root)))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_init(root: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::init_repo(Path::new(&root)))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_commit(root: String, message: String) -> Result<git::GitAction, String> {
    tauri::async_runtime::spawn_blocking(move || git::commit(Path::new(&root), &message))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_auto_commit(root: String, prefix: String) -> Result<git::GitAction, String> {
    tauri::async_runtime::spawn_blocking(move || git::auto_commit(Path::new(&root), &prefix))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_pull(root: String, local: git::LocalChanges) -> Result<git::GitAction, String> {
    tauri::async_runtime::spawn_blocking(move || git::pull(Path::new(&root), local))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_push(root: String) -> Result<git::GitAction, String> {
    tauri::async_runtime::spawn_blocking(move || git::push(Path::new(&root)))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_sync(root: String, local: git::LocalChanges) -> Result<git::GitAction, String> {
    tauri::async_runtime::spawn_blocking(move || git::sync(Path::new(&root), local))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_set_identity(root: String, name: String, email: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::set_identity(Path::new(&root), &name, &email))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_set_remote(root: String, url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || git::set_remote(Path::new(&root), &url))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
async fn git_connect(
    root: String,
    url: String,
    username: String,
    password: String,
) -> Result<git::ConnectResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git::connect(Path::new(&root), &url, &username, &password)
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
fn git_set_credentials(root: String, username: String, password: String) -> Result<(), String> {
    git::set_credentials(Path::new(&root), &username, &password)
}

#[tauri::command]
async fn git_change_diff(root: String, max_chars: usize) -> Result<git::ChangeDiff, String> {
    tauri::async_runtime::spawn_blocking(move || git::change_diff(Path::new(&root), max_chars))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

#[tauri::command]
fn ai_save_key(base_url: String, key: String) -> Result<(), String> {
    ai::save_key(&base_url, &key)
}

#[tauri::command]
fn ai_has_key(base_url: String) -> Result<bool, String> {
    ai::has_key(&base_url)
}

#[tauri::command]
fn ai_clear_key(base_url: String) -> Result<(), String> {
    ai::clear_key(&base_url)
}

#[tauri::command]
fn ai_migrate_key(base_url: String) -> Result<bool, String> {
    ai::migrate_legacy_key(&base_url)
}

/// key 为添加模型时输入、还没保存的 Key；为空时用这个接口地址保存的
#[tauri::command]
async fn ai_test(base_url: String, model: String, key: Option<String>) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || ai::test(&base_url, &model, key.as_deref()))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/// 流式对话：文字通过 on_event 逐段送回；请求结束（完成、取消或失败）时返回
#[tauri::command]
async fn ai_chat(
    app: AppHandle,
    id: String,
    base_url: String,
    model: String,
    messages: Vec<ai::ChatMessage>,
    on_event: tauri::ipc::Channel<ai::AiEvent>,
    extra: Option<serde_json::Value>,
) -> Result<(), String> {
    let flag = app.state::<ai::AiState>().register(&id);
    let extra = extra.unwrap_or(serde_json::Value::Null);
    let result = tauri::async_runtime::spawn_blocking(move || {
        ai::chat_stream(&base_url, &model, &messages, &extra, &flag, |text| {
            on_event
                .send(ai::AiEvent::Delta { text })
                .map_err(|e| format!("界面已关闭：{e}"))
        })
    })
    .await
    .map_err(|e| format!("后台任务失败：{e}"));
    app.state::<ai::AiState>().finish(&id);
    result?
}

#[tauri::command]
fn ai_cancel(state: tauri::State<'_, ai::AiState>, id: String) {
    state.cancel(&id);
}

#[tauri::command]
async fn ai_list_models(
    base_url: String,
    key: Option<String>,
) -> Result<Vec<ai::ProviderModel>, String> {
    tauri::async_runtime::spawn_blocking(move || ai::list_models(&base_url, key.as_deref()))
        .await
        .map_err(|e| format!("后台任务失败：{e}"))?
}

/// AI 对话存放在应用数据目录的 ai-chats/，不进入笔记库
fn chats_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("找不到应用数据目录：{e}"))?
        .join("ai-chats"))
}

#[tauri::command]
fn chat_list(app: AppHandle) -> Result<Vec<chat::ChatSummary>, String> {
    chat::list(&chats_dir(&app)?)
}

#[tauri::command]
fn chat_read(app: AppHandle, id: String) -> Result<String, String> {
    chat::read(&chats_dir(&app)?, &id)
}

#[tauri::command]
fn chat_write(app: AppHandle, id: String, json: String) -> Result<(), String> {
    chat::write(&chats_dir(&app)?, &id, &json)
}

#[tauri::command]
fn chat_delete(app: AppHandle, id: String) -> Result<(), String> {
    chat::delete(&chats_dir(&app)?, &id)
}

#[tauri::command]
fn chat_delete_image(app: AppHandle, id: String, file: String) -> Result<(), String> {
    chat::delete_image(&chats_dir(&app)?, &id, &file)
}

/// 粘贴或拖入的图片以原始二进制传输，参数放在请求头里（URL 编码）
#[tauri::command]
fn chat_save_image(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("图片数据格式错误".into());
    };
    let header = |key: &str| -> Result<String, String> {
        let raw = request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("缺少参数 {key}"))?;
        percent_decode(raw)
    };
    chat::save_image(
        &chats_dir(&app)?,
        &header("x-chat")?,
        &header("x-name")?,
        bytes,
    )
}

#[tauri::command]
fn chat_import_image(app: AppHandle, id: String, source: String) -> Result<String, String> {
    chat::import_image(&chats_dir(&app)?, &id, Path::new(&source))
}

#[tauri::command]
fn chat_image_data(app: AppHandle, id: String, file: String) -> Result<String, String> {
    chat::image_data(&chats_dir(&app)?, &id, &file)
}

/// 读写用户在对话框中选定的文本文件（快捷键配置的导入 / 导出）
#[tauri::command]
fn text_file_read(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("读取文件失败 {path}：{e}"))
}

#[tauri::command]
fn text_file_write(path: String, content: String) -> Result<(), String> {
    vault::atomic_write(Path::new(&path), &content)
}

/// 导出图片等二进制文件到用户在保存对话框里选的位置；路径放在请求头里（URL 编码）
#[tauri::command]
fn binary_file_write(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("文件数据格式错误".into());
    };
    let raw = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少参数 x-path")?;
    vault::atomic_write_bytes(Path::new(&percent_decode(raw)?), bytes)
}

/// macOS 菜单栏。网页里的 Cmd+C / V / X / A 要靠“编辑”菜单里的系统菜单项才生效；
/// 撤销 / 重做不放进来，交给编辑器自己的历史。
/// “退出”不用系统菜单项，改为通知前端走关闭窗口的流程，先保存未存盘的笔记。
#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出 Spark", true, Some("CmdOrCtrl+Q"))?;
    let app_menu = Submenu::with_items(
        app,
        "Spark",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("关于 Spark"), Some(AboutMetadata::default()))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("服务"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏 Spark"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?,
            &PredefinedMenuItem::show_all(app, Some("全部显示"))?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &PredefinedMenuItem::copy(app, Some("复制"))?,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::maximize(app, Some("缩放"))?,
            &PredefinedMenuItem::fullscreen(app, Some("进入全屏幕"))?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}

#[cfg(target_os = "macos")]
const MENU_QUIT: &str = "app.quit";

/// WebView2 默认把一批浏览器快捷键吃掉，页面收不到。
/// 查找、打印、刷新、开发者工具、缩放都属于这一批，和新建、保存、关闭标签、替换、表格、插入图片、标题级别撞在一起。
/// 这个开关要等下一次顶层导航才生效。不能取消第一次打开，否则安装包里的自定义协议页面起不来，窗口会一直藏着。
/// 页面先正常显示，加载完成后再刷新一次。
#[cfg(windows)]
fn browser_shortcut_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("browser-shortcuts")
        .on_navigation(|webview, url| {
            if url.scheme() == "about" {
                return true;
            }
            let label = webview.label().to_string();
            let mut states = shortcut_states()
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            let state = states.get(&label).copied().unwrap_or(SHORTCUT_NEW);
            if state != SHORTCUT_NEW {
                return true;
            }
            let turned_off = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let flag = std::sync::Arc::clone(&turned_off);
            let scheduled =
                webview.with_webview(move |platform| {
                    match disable_browser_accelerators(&platform) {
                        Ok(()) => flag.store(true, std::sync::atomic::Ordering::Relaxed),
                        Err(err) => eprintln!("无法把浏览器快捷键交给应用：{err}"),
                    }
                });
            // 设不上就放弃刷新，先保证窗口能出来
            let next =
                if scheduled.is_err() || !turned_off.load(std::sync::atomic::Ordering::Relaxed) {
                    SHORTCUT_DONE
                } else {
                    SHORTCUT_RELOAD
                };
            states.insert(label, next);
            true
        })
        .on_page_load(|webview, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            // 页面出来之后再报一次窗口位置。创建时若没赶上 WM_MOVE，候选窗会一直停在左上角
            let _ = webview.with_webview(|platform| notify_ime_platform(&platform));
            let label = webview.label().to_string();
            let mut states = shortcut_states()
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            if states.get(&label).copied() != Some(SHORTCUT_RELOAD) {
                return;
            }
            states.insert(label, SHORTCUT_DONE);
            drop(states);
            let retry = webview.clone();
            if let Err(err) = std::thread::Builder::new()
                .name("shortcut-nav".into())
                .spawn(move || {
                    let opener = retry.clone();
                    if let Err(err) = retry.run_on_main_thread(move || {
                        if let Err(err) = opener.reload() {
                            eprintln!("刷新页面以使快捷键生效失败：{err}");
                        }
                    }) {
                        eprintln!("刷新页面以使快捷键生效失败：{err}");
                    }
                })
            {
                eprintln!("刷新页面以使快捷键生效失败：{err}");
            }
        })
        .build()
}

#[cfg(windows)]
const SHORTCUT_NEW: u8 = 0;
#[cfg(windows)]
const SHORTCUT_RELOAD: u8 = 1;
#[cfg(windows)]
const SHORTCUT_DONE: u8 = 2;

#[cfg(windows)]
fn shortcut_states() -> &'static Mutex<HashMap<String, u8>> {
    static STATES: OnceLock<Mutex<HashMap<String, u8>>> = OnceLock::new();
    STATES.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(windows)]
fn notify_ime_platform(platform: &tauri::webview::PlatformWebview) {
    // 透明无边框窗口里，WebView2 偶发还把输入法锚在 (0, 0)
    let _ = unsafe { platform.controller().NotifyParentWindowPositionChanged() };
}

#[cfg(windows)]
fn disable_browser_accelerators(
    platform: &tauri::webview::PlatformWebview,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;
    unsafe {
        let core = platform.controller().CoreWebView2()?;
        let settings = core.Settings()?;
        let settings3: ICoreWebView2Settings3 = settings.cast()?;
        settings3.SetAreBrowserAcceleratorKeysEnabled(false)?;
    }
    Ok(())
}

/// 组字开始时由页面调用：把父窗口的屏幕位置交给 WebView2，候选窗才能离开左上角。
#[tauri::command]
fn ime_anchor(webview: tauri::Webview) {
    #[cfg(windows)]
    {
        let _ = webview.with_webview(|platform| notify_ime_platform(&platform));
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .manage(IndexState::default())
        .manage(watch::WatchState::default())
        .manage(ai::AiState::default())
        .manage(boss::BossState::default());
    // 插件在安卓上是空实现，老板键只给桌面
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(windows)]
    let builder = builder.plugin(browser_shortcut_plugin::<tauri::Wry>());
    // 移动、缩放、聚焦、换屏幕时再报一次。只在拖动窗口时上报的话，候选窗仍会偶发停在左上角
    #[cfg(windows)]
    let builder = builder.on_window_event(|window, event| {
        let refresh = matches!(
            event,
            tauri::WindowEvent::Focused(true)
                | tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::ScaleFactorChanged { .. }
        );
        if !refresh {
            return;
        }
        for webview in window.webviews() {
            let _ = webview.with_webview(|platform| notify_ime_platform(&platform));
        }
    });
    #[cfg(target_os = "android")]
    let builder = builder.plugin(secret_android::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        use tauri::Emitter;
        if event.id() == MENU_QUIT {
            if let Err(e) = app.emit("app-quit-requested", ()) {
                eprintln!("通知退出失败：{e}");
            }
        }
    });
    builder
        .invoke_handler(tauri::generate_handler![
            ime_anchor,
            boss::boss_set_armed,
            boss::boss_toggle,
            boss::boss_reveal,
            vault_scan,
            vault_watch,
            index_sync,
            index_search,
            index_tags,
            index_tag_notes,
            link_backlinks,
            link_rewrite,
            text_file_read,
            text_file_write,
            binary_file_write,
            vault_allow_assets,
            note_read,
            note_write,
            history_list,
            history_read,
            history_restore,
            history_snapshot,
            trash_list,
            trash_restore,
            trash_delete,
            trash_empty,
            retain_prune,
            webdav_test,
            webdav_preview,
            webdav_run,
            webdav_save_password,
            webdav_has_password,
            vault_export_zip,
            vault_import_zip,
            vault_create,
            note_create,
            folder_create,
            book_create,
            sheet_create,
            sheet_duplicate,
            book_set_order,
            entry_rename,
            entry_move,
            entry_trash,
            entry_open_external,
            attachment_save,
            preview_import,
            preview_import_paths,
            attachment_import,
            attachment_copy,
            vault_config_read,
            vault_config_write,
            git_status,
            git_log,
            git_init,
            git_commit,
            git_auto_commit,
            git_pull,
            git_push,
            git_sync,
            git_set_identity,
            git_set_remote,
            git_set_credentials,
            git_connect,
            git_change_diff,
            ai_save_key,
            ai_has_key,
            ai_clear_key,
            ai_migrate_key,
            ai_test,
            ai_chat,
            ai_cancel,
            ai_list_models,
            chat_list,
            chat_read,
            chat_write,
            chat_delete,
            chat_delete_image,
            chat_save_image,
            chat_import_image,
            chat_image_data,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_list,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_root,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_add,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_update,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_remove,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_test,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_vault_libraries,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_sync_check,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_sync,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_network_metered,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_move_to_back,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_note_delete,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_system_bars,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_selection_menu,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_page_turn_config,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_page_turn_start,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_page_turn_ready,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_page_turn_prefetch,
            #[cfg(target_os = "android")]
            mobile::commands::mobile_page_turn_stop,
    booksource::bs_fetch,
    booksource::bs_read_file,
    booksource::bs_write_text,
    booksource::bs_load,
    booksource::bs_save,
    shelf::shelf_write_text,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_list,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_usage,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_import,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_remove,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_remove_downloads,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_cloud,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_upload,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_download,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_delete_cloud,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_book_file,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_save_point,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_read_notes,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_save_notes,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_read_bookmarks,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_save_bookmarks,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_progress,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_covers,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_read_point,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_cover_save,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_sync_point,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_push_point,
            #[cfg(target_os = "android")]
            shelf::commands::vault_text_read,
            #[cfg(target_os = "android")]
            shelf::commands::vault_text_write,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_text_read,
            #[cfg(target_os = "android")]
            shelf::commands::shelf_text_write,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_list,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_import,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_import_bytes,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_remove,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_book_file,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_covers,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_cover_save,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_progress,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_read_point,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_save_point,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_cloud,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_upload,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_download,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_delete_cloud,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_pull_point,
            #[cfg(not(target_os = "android"))]
            shelf::desk::desk_shelf_push_point
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn percent_decode_utf8() {
        assert_eq!(
            percent_decode("%E5%91%A8%E6%8A%A5%20a.png").unwrap(),
            "周报 a.png"
        );
        assert_eq!(percent_decode("C%3A%5Cvault").unwrap(), "C:\\vault");
        assert!(percent_decode("%ZZ").is_err());
    }
}
