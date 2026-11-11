//! 书源：给移动端抓页面（搜索页 / 详情页 / 目录页 / 正文页 / 订阅清单）以及本地存取。
//!
//! 这里只负责「把字节取回来」，规则解析全部放在前端（TS），避免规则引擎写两套、行为跑偏。
//! 书源文件名固定为 `<应用数据>/mobile/booksources.json`，和 `mobile/vaults.json` 同一套约定。

use crate::vault::atomic_write;
use base64::Engine as _;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// 单个响应最多读 2 MB，防止被超大页面拖死
const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// 书源文件一般几十 KB，8 MB 足够，也挡住误选的超大文件
const MAX_FILE: u64 = 8 * 1024 * 1024;
const UA: &str = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 \
(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedPage {
    /// HTTP 状态码；非 2xx 也会把 body 带回去，前端自己判断
    pub status: u16,
    /// 跟随重定向之后的最终地址（解析相对链接要用它）
    pub final_url: String,
    pub content_type: String,
    /// base64；前端按 charset 解码，GBK 站点才不乱码
    pub body_b64: String,
}

fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            let seg0 = v6.segments()[0];
            // fc00::/7 本地地址，fe80::/10 链路本地
            if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 {
                return true;
            }
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_private(IpAddr::V4(v4));
            }
            false
        }
    }
}

/// 只放行公网 http/https。书源地址是用户填的，等于把一台内网探测器交到手上，必须挡一下。
fn check_url(raw: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| "地址格式不对".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("只支持 http / https 地址".into()),
    }
    // 用解析后的 Host，不要拿 host_str 再 parse：IPv6 带方括号时 parse 会失败，::1 就放行了。
    match parsed.host() {
        Some(url::Host::Domain(host)) => {
            let host = host.to_ascii_lowercase();
            if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
                return Err("不允许访问本机地址".into());
            }
        }
        Some(url::Host::Ipv4(v4)) => {
            if is_private(IpAddr::V4(v4)) {
                return Err("不允许访问内网地址".into());
            }
        }
        Some(url::Host::Ipv6(v6)) => {
            if is_private(IpAddr::V6(v6)) {
                return Err("不允许访问内网地址".into());
            }
        }
        None => return Err("地址里没有域名".into()),
    }
    Ok(())
}

const MAX_REDIRECTS: usize = 5;
const MAX_COOKIES_PER_HOST: usize = 32;
const MAX_COOKIE_HOSTS: usize = 64;

fn shared_agent() -> ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT
        .get_or_init(|| {
            ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(10))
                .timeout_read(Duration::from_secs(20))
                .timeout_write(Duration::from_secs(15))
                // 自己跟着重定向走，每一跳都过 check_url。交给 ureq 的话，公网地址 302 到内网就穿过去了。
                // 307/308 的 POST 它也不会把 body 再送一次。
                .redirects(0)
                .user_agent(UA)
                .build()
        })
        .clone()
}

fn host_of(raw: &str) -> String {
    url::Url::parse(raw)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default()
}

fn cookie_jar() -> &'static Mutex<HashMap<String, HashMap<String, String>>> {
    static JAR: OnceLock<Mutex<HashMap<String, HashMap<String, String>>>> = OnceLock::new();
    JAR.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parse_set_cookie(header: &str) -> Option<(String, String)> {
    let pair = header.split(';').next()?.trim();
    let (name, value) = pair.split_once('=')?;
    let name = name.trim();
    if name.is_empty() || name.starts_with('$') {
        return None;
    }
    let value = value.trim();
    if value.len() > 4096 {
        return None;
    }
    Some((name.to_string(), value.to_string()))
}

/// 只按响应里的主机存。不认 Domain= 别的站，避免一个书源把 cookie 写到另一个源上。
fn store_cookies(url: &str, headers: &[String]) {
    let host = host_of(url);
    if host.is_empty() {
        return;
    }
    let Ok(mut guard) = cookie_jar().lock() else {
        return;
    };
    if !guard.contains_key(&host) && guard.len() >= MAX_COOKIE_HOSTS {
        return;
    }
    let slot = guard.entry(host).or_default();
    for header in headers {
        if let Some((name, value)) = parse_set_cookie(header) {
            if slot.len() >= MAX_COOKIES_PER_HOST && !slot.contains_key(&name) {
                continue;
            }
            slot.insert(name, value);
        }
    }
}

fn cookie_header(url: &str) -> Option<String> {
    let host = host_of(url);
    if host.is_empty() {
        return None;
    }
    let Ok(guard) = cookie_jar().lock() else {
        return None;
    };
    let slot = guard.get(&host)?;
    if slot.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = slot.iter().map(|(k, v)| format!("{k}={v}")).collect();
    parts.sort();
    Some(parts.join("; "))
}

fn redirect_target(current: &str, location: &str) -> Result<String, String> {
    let base = url::Url::parse(current.trim()).map_err(|_| "地址格式不对".to_string())?;
    let next = base
        .join(location.trim())
        .map_err(|_| format!("重定向地址不对：{location}"))?;
    let serialized = next.to_string();
    check_url(&serialized)?;
    Ok(serialized)
}

fn header_name_ok(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn has_header(headers: &[(String, String)], name: &str) -> bool {
    headers.iter().any(|(k, _)| k.eq_ignore_ascii_case(name))
}

fn fetch_blocking(
    url_str: &str,
    method: &str,
    headers: &[(String, String)],
    body: Option<&str>,
) -> Result<FetchedPage, String> {
    check_url(url_str)?;
    let agent = shared_agent();
    let mut current = url_str.to_string();
    let mut method = method.to_string();
    let mut body = body.map(str::to_string);
    let mut headers: Vec<(String, String)> = headers
        .iter()
        .filter(|(k, _)| header_name_ok(k))
        .map(|(k, v)| (k.clone(), v.replace(['\r', '\n'], "")))
        .collect();
    let mut seen = Vec::new();

    loop {
        check_url(&current)?;
        if seen.iter().any(|item: &String| item == &current) {
            return Err("重定向发生了循环".into());
        }
        if seen.len() > MAX_REDIRECTS {
            return Err("重定向次数过多".into());
        }
        seen.push(current.clone());

        let mut req_headers = headers.clone();
        if !has_header(&req_headers, "cookie") {
            if let Some(cookie) = cookie_header(&current) {
                req_headers.push(("Cookie".into(), cookie));
            }
        }

        let mut req = agent.request(&method, &current);
        for (k, v) in &req_headers {
            req = req.set(k, v);
        }
        let sent = if matches!(method.as_str(), "GET" | "HEAD") {
            req.call()
        } else if let Some(payload) = body.as_deref() {
            req.send_string(payload)
        } else {
            req.call()
        };
        // 4xx/5xx 也当作结果返回：校验失败原因里要带上状态码
        let resp = match sent {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(e) => return Err(format!("请求失败：{e}")),
        };

        let set_cookies: Vec<String> = resp.all("set-cookie").into_iter().map(str::to_string).collect();
        store_cookies(&current, &set_cookies);

        let status = resp.status();
        let location = resp.header("location").unwrap_or("").trim().to_string();
        let follow = matches!(status, 301 | 302 | 303 | 307 | 308)
            && !location.is_empty()
            && seen.len() <= MAX_REDIRECTS;
        if follow {
            let next = match redirect_target(&current, &location) {
                Ok(next) => next,
                Err(e) => {
                    // 丢掉这一跳的 body，共享连接池才不会把半截响应留给下一次请求
                    let _ = resp.into_reader().take(MAX_BYTES).read_to_end(&mut Vec::new());
                    return Err(e);
                }
            };
            let _ = resp.into_reader().take(MAX_BYTES).read_to_end(&mut Vec::new());
            if host_of(&next) != host_of(&current) {
                headers.retain(|(k, _)| {
                    !k.eq_ignore_ascii_case("cookie") && !k.eq_ignore_ascii_case("authorization")
                });
            }
            // 301/302/303 跟浏览器一样改成 GET，body 不能再送。307/308 保持原方法和 body。
            if matches!(status, 301 | 302 | 303) && !matches!(method.as_str(), "GET" | "HEAD") {
                method = "GET".into();
                body = None;
            }
            current = next;
            continue;
        }

        let final_url = resp.get_url().to_string();
        let content_type = resp.header("content-type").unwrap_or("").to_string();
        let mut buf = Vec::new();
        resp.into_reader()
            .take(MAX_BYTES)
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取响应失败：{e}"))?;
        return Ok(FetchedPage {
            status,
            final_url,
            content_type,
            body_b64: base64::engine::general_purpose::STANDARD.encode(buf),
        });
    }
}

pub fn file_path(base: &Path) -> PathBuf {
    base.join("mobile").join("booksources.json")
}

pub fn load_sources(base: &Path) -> Result<String, String> {
    match std::fs::read_to_string(file_path(base)) {
        Ok(text) => Ok(text),
        // 第一次用：给个空数组，前端不用判空文件
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("[]".into()),
        Err(e) => Err(format!("读取书源失败：{e}")),
    }
}

pub fn save_sources(base: &Path, json: &str) -> Result<(), String> {
    let path = file_path(base);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    atomic_write(&path, json)
}

fn base(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("找不到应用数据目录：{e}"))
}

#[tauri::command]
pub async fn bs_fetch(
    url: String,
    method: Option<String>,
    headers: Option<Vec<(String, String)>>,
    body: Option<String>,
) -> Result<FetchedPage, String> {
    let method = method.unwrap_or_else(|| "GET".into()).to_uppercase();
    let headers = headers.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        fetch_blocking(&url, &method, &headers, body.as_deref())
    })
    .await
    .map_err(|e| format!("请求中断：{e}"))?
}

/// 系统文件选择器给的是 content:// 地址，Rust 不能直接按路径读：
/// 先让 Kotlin 拷到缓存目录，读完删掉；桌面端就是普通路径。
fn resolve_local(path: &str) -> Result<(String, bool), String> {
    if path.starts_with("content://") {
        #[cfg(target_os = "android")]
        {
            let cached = crate::secret_android::copy_to_cache(path)?;
            return Ok((cached.path, true));
        }
        #[cfg(not(target_os = "android"))]
        return Err("这台设备不能直接读 content:// 路径".into());
    }
    Ok((path.strip_prefix("file://").unwrap_or(path).to_string(), false))
}

fn read_all(path: &str) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("打不开这个文件：{e}"))?;
    let mut buf = Vec::new();
    file.take(MAX_FILE)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取文件失败：{e}"))?;
    Ok(buf)
}

/// 读一个本地书源文件，返回 base64。
/// 交给前端解码的原因：社区书源里有 GBK 存的，TextDecoder 认得，Rust 这边不引编码库。
#[tauri::command]
pub async fn bs_read_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let (local, copied) = resolve_local(&path)?;
        let bytes = read_all(&local);
        if copied {
            if let Some(dir) = std::path::Path::new(&local).parent() {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes?))
    })
    .await
    .map_err(|e| format!("读取中断：{e}"))?
}

/// 下载整本时把正文拼成一个 txt 交给书架导入。
/// 文件先落在应用私有目录的 booksources/downloads 下，书架导入会拷一份进来。
#[tauri::command]
pub async fn bs_write_text(app: AppHandle, name: String, content: String) -> Result<String, String> {
    let base = base(&app)?;
    let dir = base.join("mobile").join("booksources").join("downloads");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建下载目录失败：{e}"))?;
    let safe: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let safe = safe.trim();
    let file_name = format!("{}.txt", if safe.is_empty() { "book" } else { safe });
    let path = dir.join(file_name);
    atomic_write(&path, &content)?;
    Ok(path.to_string_lossy().to_string())
}
#[tauri::command]
pub async fn bs_load(app: AppHandle) -> Result<String, String> {
    load_sources(&base(&app)?)
}

#[tauri::command]
pub async fn bs_save(app: AppHandle, json: String) -> Result<(), String> {
    save_sources(&base(&app)?, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_targets() {
        assert!(check_url("http://127.0.0.1/a.json").is_err());
        assert!(check_url("http://localhost:8080/x").is_err());
        assert!(check_url("http://192.168.1.9/x").is_err());
        assert!(check_url("http://10.0.0.3/x").is_err());
        assert!(check_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("ftp://example.com/a").is_err());
        assert!(check_url("https://example.com/booksource.json").is_ok());
        assert!(check_url("http://[::1]/a").is_err());
        assert!(check_url("http://[::ffff:127.0.0.1]/a").is_err());
        assert!(check_url("http://[::ffff:169.254.169.254]/latest").is_err());
        assert!(check_url("http://[fe80::1]/a").is_err());
        assert!(check_url("http://[::ffff:8.8.8.8]/a").is_ok());
    }

    #[test]
    fn redirect_stays_on_public_http() {
        let next = redirect_target("https://example.com/book/1", "2.html").unwrap();
        assert_eq!(next, "https://example.com/book/2.html");
        assert!(redirect_target("https://example.com/a", "http://127.0.0.1/secret").is_err());
        assert!(redirect_target("https://example.com/a", "http://192.168.0.8/x").is_err());
        assert!(redirect_target("https://example.com/a", "file:///etc/passwd").is_err());
    }

    #[test]
    fn cookies_do_not_cross_hosts() {
        store_cookies(
            "https://books.example/search",
            &["sid=abc; Path=/".into(), "bad".into()],
        );
        assert_eq!(cookie_header("https://books.example/chap/1").as_deref(), Some("sid=abc"));
        assert_eq!(cookie_header("https://other.example/chap/1"), None);
    }

    #[test]
    fn empty_store_is_empty_array() {
        let dir = std::env::temp_dir().join(format!("spark-bs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load_sources(&dir).unwrap(), "[]");
        save_sources(&dir, r#"[{"bookSourceUrl":"https://a.example"}]"#).unwrap();
        assert!(load_sources(&dir).unwrap().contains("a.example"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
