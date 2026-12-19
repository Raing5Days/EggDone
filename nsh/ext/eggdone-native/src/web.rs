use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde_json::json;
use url::Url;

const MAX_BYTES: usize = 512 * 1024;
const MAX_TITLE_CHARS: usize = 200;
const MAX_DESCRIPTION_CHARS: usize = 400;

static TITLE_TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title\s*>").unwrap());
static META_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<meta\s+[^>]*>").unwrap());
static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<[^>]*>").unwrap());
static ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)([a-z_:][-a-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#)
        .unwrap()
});

pub async fn preview(raw: &str) -> Result<String, String> {
    let input = raw.trim();
    if input.is_empty() {
        return Err("请输入网页链接".to_string());
    }
    let candidate = if input.contains("://") {
        input.to_string()
    } else {
        format!("https://{input}")
    };
    let url = Url::parse(&candidate).map_err(|_| "网页链接格式不正确".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("仅支持 http 或 https 链接".to_string());
    }
    if url.host_str().is_none() {
        return Err("网页链接格式不正确".to_string());
    }

    let worker = crate::cloud::worker()?;
    worker
        .spawn(async move { fetch(&url).await })
        .await
        .map_err(|_| "网页解析意外中断".to_string())?
}

async fn fetch(url: &Url) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) EggDone/1.0")
        .build()
        .map_err(|_| "初始化网页请求失败".to_string())?;
    let request = tokio::time::timeout(Duration::from_secs(10), async {
        let mut response = client
            .get(url.clone())
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
            )
            .send()
            .await
            .map_err(request_error)?;
        let final_url = response.url().to_string();
        let status = response.status();
        if !status.is_success() {
            return Err(format!("网页返回 HTTP {}", status.as_u16()));
        }
        if let Some(content_type) = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
        {
            let lower = content_type.to_ascii_lowercase();
            if !lower.contains("html") && !lower.contains("xml") {
                return Err("该链接不是网页（不是 HTML 内容）".to_string());
            }
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(request_error)? {
            if bytes.len() >= MAX_BYTES {
                break;
            }
            let remaining = MAX_BYTES - bytes.len();
            bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        }
        Ok((final_url, String::from_utf8_lossy(&bytes).into_owned()))
    })
    .await
    .map_err(|_| "网页加载超时，请检查网络后重试".to_string())??;
    let (final_url, html) = request;
    let mut page = parse_page(&html);
    if page.title.is_empty() {
        page.title = url.host_str().unwrap_or("网页").to_string();
    }
    Ok(json!({
        "title": page.title,
        "description": page.description,
        "url": final_url,
    })
    .to_string())
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "网页加载超时，请检查网络或稍后重试".to_string()
    } else if error.is_connect() {
        "无法连接该网页，请检查网络或链接".to_string()
    } else if error.is_redirect() {
        "网页重定向次数过多，无法解析".to_string()
    } else {
        "网页读取失败，请检查链接是否正确".to_string()
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
struct PageInfo {
    title: String,
    description: String,
}

fn parse_page(html: &str) -> PageInfo {
    let mut metas: HashMap<String, String> = HashMap::new();
    for tag in META_TAG.find_iter(html) {
        let attrs = parse_attributes(tag.as_str());
        let key = attrs
            .get("property")
            .or_else(|| attrs.get("name"))
            .or_else(|| attrs.get("itemprop"))
            .map(|value| value.to_ascii_lowercase());
        let Some(key) = key else { continue };
        let content = attrs.get("content").cloned().unwrap_or_default();
        let content = collapse_whitespace(&decode_entities(&strip_tags(&content)));
        if !content.is_empty() {
            metas.entry(key).or_insert(content);
        }
    }

    let tag_title = TITLE_TAG
        .captures(html)
        .and_then(|captures| captures.get(1))
        .map(|matched| collapse_whitespace(&decode_entities(&strip_tags(matched.as_str()))))
        .unwrap_or_default();
    let title = first_meta(&metas, &["og:title", "twitter:title"])
        .filter(|value| !value.is_empty())
        .unwrap_or(tag_title);
    let description = first_meta(
        &metas,
        &["description", "og:description", "twitter:description"],
    )
    .unwrap_or_default();

    PageInfo {
        title: truncate(title, MAX_TITLE_CHARS),
        description: truncate(description, MAX_DESCRIPTION_CHARS),
    }
}

fn first_meta(metas: &HashMap<String, String>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| metas.get(*key).cloned())
}

fn parse_attributes(tag: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    for captures in ATTRIBUTE.captures_iter(tag) {
        let Some(name) = captures.get(1) else {
            continue;
        };
        let value = captures
            .get(2)
            .or_else(|| captures.get(3))
            .or_else(|| captures.get(4))
            .map(|m| m.as_str())
            .unwrap_or("");
        attrs.insert(name.as_str().to_ascii_lowercase(), value.to_string());
    }
    attrs
}

fn strip_tags(input: &str) -> String {
    TAG.replace_all(input, " ").into_owned()
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate(value: String, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        value
    } else {
        let mut short: String = value.chars().take(max_chars.saturating_sub(1)).collect();
        short.push('…');
        short
    }
}

fn decode_entities(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut index = 0;
    while index < input.len() {
        let rest = &input[index..];
        let Some(ch) = rest.chars().next() else { break };
        if ch == '&' {
            if let Some(offset) = rest.find(';').filter(|&offset| offset <= 14) {
                let entity = &rest[1..offset];
                if let Some(decoded) = decode_entity(entity) {
                    output.push(decoded);
                    index += offset + 1;
                    continue;
                }
            }
        }
        output.push(ch);
        index += ch.len_utf8();
    }
    output
}

fn decode_entity(entity: &str) -> Option<char> {
    if let Some(hex) = entity
        .strip_prefix("#x")
        .or_else(|| entity.strip_prefix("#X"))
    {
        return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
    }
    if let Some(decimal) = entity.strip_prefix('#') {
        return decimal.parse::<u32>().ok().and_then(char::from_u32);
    }
    match entity.to_ascii_lowercase().as_str() {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        "ndash" => Some('–'),
        "mdash" => Some('—'),
        "hellip" => Some('…'),
        "lsquo" => Some('‘'),
        "rsquo" => Some('’'),
        "ldquo" => Some('“'),
        "rdquo" => Some('”'),
        "middot" => Some('·'),
        "copy" => Some('©'),
        "reg" => Some('®'),
        "trade" => Some('™'),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_graph_title_description_and_entities() {
        let html = r#"
            <html><head>
            <title>备用标题 - 站点</title>
            <meta content="真正的 &amp; 标题" property="og:title">
            <meta name="description" content="第一段&nbsp;摘要 &mdash; 含 &#39;引号&#39; 和 &#x4e2d;文">
            <meta property="og:description" content="不应覆盖 description">
            </head><body>正文</body></html>
        "#;
        let page = parse_page(html);
        assert_eq!(page.title, "真正的 & 标题");
        assert_eq!(page.description, "第一段 摘要 — 含 '引号' 和 中文");
    }

    #[test]
    fn falls_back_to_title_tag_and_truncates_long_text() {
        let title = "长".repeat(260);
        let description = "述".repeat(500);
        let html =
            format!("<title>  {title}  </title><meta name='description' content='{description}'>");
        let page = parse_page(&html);
        assert_eq!(page.title.chars().count(), MAX_TITLE_CHARS);
        assert!(page.title.ends_with('…'));
        assert_eq!(page.description.chars().count(), MAX_DESCRIPTION_CHARS);
        assert!(page.description.ends_with('…'));
    }

    #[test]
    fn parses_single_quoted_and_unquoted_meta_attributes() {
        let html = r#"<meta name='twitter:title' content='单引号标题'><meta name=twitter:description content=摘要>"#;
        let page = parse_page(html);
        assert_eq!(page.title, "单引号标题");
        assert_eq!(page.description, "摘要");
    }
}
