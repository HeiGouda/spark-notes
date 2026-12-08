//! 老板键：一次藏起或恢复本进程里的全部窗口。
//! 快捷键会先到达当前窗口，再到达系统热键，两个窗口可能各收到一次。
//! 状态放在进程里，第二次在短时间内进来就忽略，避免刚藏起又被叫回来。

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

const DEBOUNCE_MS: u128 = 250;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BossOp {
    Hide,
    Show,
}

pub struct BossState {
    inner: Mutex<BossInner>,
}

struct BossInner {
    last_ms: u128,
    armed: bool,
    /// 同一次按键的后一次到达时，前一次可能还没记下藏起的窗口。先记在这里，藏完再补上任务栏。
    pending_skip: bool,
    hidden: Vec<String>,
    focus: Option<String>,
}

impl Default for BossState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(BossInner {
                last_ms: 0,
                armed: false,
                pending_skip: false,
                hidden: Vec::new(),
                focus: None,
            }),
        }
    }
}

/// 还有窗口露在外面就全部藏起；都藏起来了，再把记下的窗口叫回来。
pub fn next_boss_move(
    recorded: &[String],
    known: &[String],
    shown: &[String],
) -> (BossOp, Vec<String>) {
    if !shown.is_empty() {
        return (BossOp::Hide, union(recorded, shown));
    }
    if !recorded.is_empty() {
        return (BossOp::Show, recorded.to_vec());
    }
    (BossOp::Show, known.to_vec())
}

fn union(recorded: &[String], shown: &[String]) -> Vec<String> {
    let mut labels = Vec::new();
    for label in recorded.iter().chain(shown.iter()) {
        if !labels.contains(label) {
            labels.push(label.clone());
        }
    }
    labels
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn lock(state: &BossState) -> std::sync::MutexGuard<'_, BossInner> {
    state.inner.lock().unwrap_or_else(|err| err.into_inner())
}

/// 全局快捷键登记成功时为 true。这时藏窗口可以连任务栏按钮一起去掉。
#[tauri::command]
pub fn boss_set_armed(state: tauri::State<'_, BossState>, armed: bool) {
    lock(&state).armed = armed;
}

enum Plan {
    Hide {
        labels: Vec<String>,
        shown: Vec<String>,
        skip: bool,
        focus: Option<String>,
    },
    Show {
        labels: Vec<String>,
        focus: Option<String>,
    },
    SkipTaskbar(Vec<String>),
}

#[tauri::command]
pub fn boss_toggle(
    app: AppHandle,
    state: tauri::State<'_, BossState>,
    skip_taskbar: bool,
) -> Result<(), String> {
    let plan = {
        let mut guard = lock(&state);
        let now = now_ms();
        let skip = skip_taskbar || guard.armed;
        if now.saturating_sub(guard.last_ms) < DEBOUNCE_MS {
            if skip {
                guard.pending_skip = true;
            }
            let labels = if guard.pending_skip {
                guard.hidden.clone()
            } else {
                Vec::new()
            };
            drop(guard);
            if labels.is_empty() {
                return Ok(());
            }
            return finish(&app, &state, Plan::SkipTaskbar(labels));
        }
        let snap = snapshot(&app)?;
        let (op, labels) = next_boss_move(&guard.hidden, &snap.known, &snap.shown);
        let skip = skip || guard.pending_skip;
        guard.pending_skip = false;
        guard.last_ms = now;
        match op {
            BossOp::Hide => Plan::Hide {
                labels,
                shown: snap.shown,
                skip,
                focus: snap.focused.or_else(|| guard.focus.clone()),
            },
            BossOp::Show => Plan::Show {
                labels,
                focus: guard.focus.clone(),
            },
        }
    };
    finish(&app, &state, plan)
}

/// 窗口操作放在锁外面，避免藏窗口时系统消息重入把锁卡住。
fn finish(app: &AppHandle, state: &BossState, plan: Plan) -> Result<(), String> {
    match plan {
        Plan::SkipTaskbar(labels) => {
            let _ = skip_taskbar_for(app, &labels);
            Ok(())
        }
        Plan::Hide {
            labels,
            shown,
            skip,
            focus,
        } => {
            hide_shown(app, &shown, skip)?;
            let mut guard = lock(state);
            let extra_skip = guard.pending_skip;
            guard.pending_skip = false;
            guard.hidden = labels.clone();
            guard.focus = focus;
            drop(guard);
            if extra_skip && !skip {
                let _ = skip_taskbar_for(app, &labels);
            }
            Ok(())
        }
        Plan::Show { labels, focus } => {
            show_labels(app, &labels, focus.as_deref())?;
            let mut guard = lock(state);
            guard.hidden.clear();
            guard.focus = None;
            Ok(())
        }
    }
}

/// 快捷键被清掉或注册失败时，把已经藏起来的窗口找回来。
#[tauri::command]
pub fn boss_reveal(app: AppHandle, state: tauri::State<'_, BossState>) -> Result<(), String> {
    let (labels, focus) = {
        let mut guard = lock(&state);
        if guard.hidden.is_empty() {
            return Ok(());
        }
        guard.last_ms = now_ms();
        (guard.hidden.clone(), guard.focus.clone())
    };
    show_labels(&app, &labels, focus.as_deref())?;
    let mut guard = lock(&state);
    guard.hidden.clear();
    guard.focus = None;
    Ok(())
}

struct Snapshot {
    known: Vec<String>,
    shown: Vec<String>,
    focused: Option<String>,
}

fn snapshot(app: &AppHandle) -> Result<Snapshot, String> {
    let mut known = Vec::new();
    let mut shown = Vec::new();
    let mut focused = None;
    for (label, win) in app.webview_windows() {
        known.push(label.clone());
        let visible = win
            .is_visible()
            .map_err(|e| format!("读取窗口状态失败：{e}"))?;
        let minimized = win.is_minimized().unwrap_or(false);
        if visible || minimized {
            shown.push(label.clone());
        }
        if win.is_focused().unwrap_or(false) {
            focused = Some(label);
        }
    }
    Ok(Snapshot {
        known,
        shown,
        focused,
    })
}

/// 任务栏按钮只有 Windows 能藏。其它系统没有这项，调用直接成功。
fn set_skip_taskbar(win: &tauri::WebviewWindow, skip: bool) -> Result<(), tauri::Error> {
    #[cfg(windows)]
    {
        win.set_skip_taskbar(skip)
    }
    #[cfg(not(windows))]
    {
        let _ = (win, skip);
        Ok(())
    }
}

/// 从最小化恢复。手机端没有这项窗口操作。
fn unminimize(win: &tauri::WebviewWindow) -> Result<(), tauri::Error> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        win.unminimize()
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = win;
        Ok(())
    }
}

fn hide_shown(app: &AppHandle, shown: &[String], skip: bool) -> Result<(), String> {
    let mut hid = Vec::new();
    for label in shown {
        let Some(win) = app.get_webview_window(label) else {
            continue;
        };
        if skip {
            if let Err(e) = set_skip_taskbar(&win, true) {
                restore(app, &hid);
                return Err(format!("隐藏任务栏按钮失败：{e}"));
            }
        }
        if let Err(e) = win.hide() {
            let _ = set_skip_taskbar(&win, false);
            restore(app, &hid);
            return Err(format!("隐藏窗口失败：{e}"));
        }
        hid.push(label.clone());
    }
    Ok(())
}

fn show_labels(app: &AppHandle, labels: &[String], focus: Option<&str>) -> Result<(), String> {
    let mut shown = Vec::new();
    for label in labels {
        let Some(win) = app.get_webview_window(label) else {
            continue;
        };
        set_skip_taskbar(&win, false).map_err(|e| format!("恢复任务栏按钮失败：{e}"))?;
        win.show().map_err(|e| format!("恢复窗口失败：{e}"))?;
        unminimize(&win).map_err(|e| format!("恢复窗口失败：{e}"))?;
        shown.push(label.clone());
    }
    let focus_label = shown
        .iter()
        .find(|label| focus == Some(label.as_str()))
        .cloned()
        .or_else(|| shown.iter().find(|label| label.as_str() == "main").cloned())
        .or_else(|| shown.first().cloned());
    if let Some(label) = focus_label {
        if let Some(win) = app.get_webview_window(&label) {
            win.set_focus()
                .map_err(|e| format!("恢复窗口焦点失败：{e}"))?;
        }
    }
    Ok(())
}

fn skip_taskbar_for(app: &AppHandle, labels: &[String]) -> Result<(), String> {
    for label in labels {
        if let Some(win) = app.get_webview_window(label) {
            set_skip_taskbar(&win, true).map_err(|e| format!("隐藏任务栏按钮失败：{e}"))?;
        }
    }
    Ok(())
}

fn restore(app: &AppHandle, labels: &[String]) {
    for label in labels {
        if let Some(win) = app.get_webview_window(label) {
            let _ = set_skip_taskbar(&win, false);
            let _ = win.show();
            let _ = unminimize(&win);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{next_boss_move, BossOp};

    fn labels(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_string()).collect()
    }

    #[test]
    fn hides_every_visible_window() {
        let (op, got) = next_boss_move(
            &[],
            &labels(&["main", "page-a"]),
            &labels(&["main", "page-a"]),
        );
        assert_eq!(op, BossOp::Hide);
        assert_eq!(got, labels(&["main", "page-a"]));
    }

    #[test]
    fn second_press_brings_recorded_windows_back() {
        let recorded = labels(&["main", "page-a"]);
        let (op, got) = next_boss_move(&recorded, &labels(&["main", "page-a"]), &[]);
        assert_eq!(op, BossOp::Show);
        assert_eq!(got, recorded);
    }

    #[test]
    fn hiding_again_keeps_windows_already_stored() {
        let (op, got) = next_boss_move(
            &labels(&["main", "page-a"]),
            &labels(&["main", "page-a", "page-b"]),
            &labels(&["page-b"]),
        );
        assert_eq!(op, BossOp::Hide);
        assert_eq!(got, labels(&["main", "page-a", "page-b"]));
    }

    #[test]
    fn showing_with_nothing_recorded_uses_known_windows() {
        let (op, got) = next_boss_move(&[], &labels(&["main"]), &[]);
        assert_eq!(op, BossOp::Show);
        assert_eq!(got, labels(&["main"]));
    }
}
