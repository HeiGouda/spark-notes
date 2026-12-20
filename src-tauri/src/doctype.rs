//! 笔记库里 Spark 认识的文件：笔记 `.md`、思维导图 `.mind.mmd`、流程图 `.flow.mmd`，
//! 以及普通文件夹里单独列出的图片和 HTML。扩展名不区分大小写。
//! 笔记和图显示时去掉整个扩展名；只读文件保留扩展名，也不算进 `DocKind`（不是 Markdown）。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocKind {
    Note,
    Mind,
    Flow,
}

impl DocKind {
    pub fn ext(self) -> &'static str {
        match self {
            DocKind::Note => ".md",
            DocKind::Mind => ".mind.mmd",
            DocKind::Flow => ".flow.mmd",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            DocKind::Note => "笔记",
            DocKind::Mind => "思维导图",
            DocKind::Flow => "流程图",
        }
    }

    /// 前端传来的类型名：`note`、`mind`、`flow`
    pub fn parse(name: &str) -> Result<DocKind, String> {
        match name {
            "note" => Ok(DocKind::Note),
            "mind" => Ok(DocKind::Mind),
            "flow" => Ok(DocKind::Flow),
            _ => Err(format!("未知的文件类型：{name}")),
        }
    }
}

/// 拆成“去掉扩展名的部分”和类型，如 `工作/上线.flow.mmd` → (`工作/上线`, Flow)；不认识的文件返回 None
pub fn split(path: &str) -> Option<(&str, DocKind)> {
    // 只转换 ASCII，字节位置不变，可以直接按长度切原字符串
    let lower = path.to_ascii_lowercase();
    for kind in [DocKind::Mind, DocKind::Flow, DocKind::Note] {
        let ext = kind.ext();
        if lower.len() > ext.len() && lower.ends_with(ext) {
            let stem = &path[..path.len() - ext.len()];
            if !stem.ends_with(['/', '\\']) {
                return Some((stem, kind));
            }
        }
    }
    None
}

pub fn kind_of(path: &str) -> Option<DocKind> {
    split(path).map(|(_, k)| k)
}

pub fn is_doc(path: &str) -> bool {
    split(path).is_some()
}

/// 目录里单独成行的图片。顺序把 `.jpeg` 放在 `.jpg` 前面，避免短后缀先截断。
const IMAGE_EXTS: &[&str] = &[".jpeg", ".jpg", ".png", ".gif", ".webp", ".svg"];

/// 只看最后一段，保留原扩展名大小写，排除没有主名的文件。
fn parts<'a>(name: &'a str, extensions: &[&str]) -> Option<(&'a str, &'a str)> {
    let file = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let (stem, ext) = file.split_at(file.rfind('.')?);
    if stem.is_empty() || !extensions.iter().any(|e| ext.eq_ignore_ascii_case(e)) {
        return None;
    }
    Some((stem, ext))
}

pub fn image_parts(name: &str) -> Option<(&str, &str)> {
    parts(name, IMAGE_EXTS)
}

fn html_parts(name: &str) -> Option<(&str, &str)> {
    parts(name, &[".html", ".htm"])
}

pub fn is_html_name(name: &str) -> bool {
    html_parts(name).is_some()
}

pub fn preview_parts(name: &str) -> Option<(&str, &str)> {
    html_parts(name).or_else(|| image_parts(name))
}

pub fn is_image_name(name: &str) -> bool {
    image_parts(name).is_some()
}

/// 文件名去掉扩展名，如 `工作/上线.flow.mmd` → `上线`；不认识的文件返回完整文件名
pub fn display_name(path: &str) -> &str {
    let file = path.rsplit(['/', '\\']).next().unwrap_or(path);
    split(file).map(|(stem, _)| stem).unwrap_or(file)
}

/// 路径去掉扩展名，如 `工作/上线.flow.mmd` → `工作/上线`；不认识的文件原样返回
pub fn strip_ext(path: &str) -> &str {
    split(path).map(|(stem, _)| stem).unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_three_kinds_case_insensitively() {
        assert_eq!(split("工作/周报.md"), Some(("工作/周报", DocKind::Note)));
        assert_eq!(split("a.MD"), Some(("a", DocKind::Note)));
        assert_eq!(split("工作/上线流程.flow.mmd"), Some(("工作/上线流程", DocKind::Flow)));
        assert_eq!(split("路线.Mind.MMD"), Some(("路线", DocKind::Mind)));
        assert_eq!(split("x.mind.md"), Some(("x.mind", DocKind::Note)));
        assert_eq!(split("x.mmd"), None);
        assert_eq!(split("readme.txt"), None);
        assert_eq!(split(".md"), None);
        assert_eq!(split("d/.flow.mmd"), None);
    }

    #[test]
    fn names_without_extension() {
        assert_eq!(display_name("工作/上线流程.flow.mmd"), "上线流程");
        assert_eq!(display_name("周报.md"), "周报");
        assert_eq!(display_name("d/img.png"), "img.png");
        assert_eq!(strip_ext("工作/读书 导图.mind.mmd"), "工作/读书 导图");
        assert_eq!(strip_ext("img.png"), "img.png");
    }

    #[test]
    fn html_keeps_extension_and_is_neither_image_nor_markdown() {
        assert_eq!(preview_parts("学习/练习.HtML"), Some(("练习", ".HtML")));
        assert!(is_html_name("a.htm"));
        assert!(!is_html_name("dir/.html"));
        assert!(!is_html_name("笔记.html.md"));
        assert!(!is_image_name("笔记.html"));
        assert!(!is_doc("笔记.html"));
    }

    #[test]
    fn images_keep_their_extension_and_are_not_documents() {
        assert_eq!(image_parts("工作/评分.png"), Some(("评分", ".png")));
        assert_eq!(image_parts("Photo.JPEG"), Some(("Photo", ".JPEG")));
        assert_eq!(image_parts("a.JPG"), Some(("a", ".JPG")));
        assert_eq!(image_parts("图.webp"), Some(("图", ".webp")));
        assert_eq!(image_parts("icon.SVG"), Some(("icon", ".SVG")));
        assert_eq!(image_parts("a.gif"), Some(("a", ".gif")));
        assert!(is_image_name("dir/a.jpeg"));
        assert!(!is_image_name("图.bmp"));
        assert!(!is_image_name("评分.png.md"));
        assert!(!is_image_name(".png"));
        assert!(!is_image_name("说明.txt"));
        assert_eq!(split("评分.png"), None);
        assert!(!is_doc("评分.png"));
    }
}
