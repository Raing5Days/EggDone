use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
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
    let url = parse_validated_url(&candidate)?;

    let worker = crate::cloud::worker()?;
    worker
        .spawn(async move { fetch(&url).await })
        .await
        .map_err(|_| "网页解析意外中断".to_string())?
}

async fn fetch(url: &Url) -> Result<String, String> {
    let request = tokio::time::timeout(Duration::from_secs(10), async {
        let mut current = url.clone();
        let mut redirects = 0;
        let mut response = loop {
            validate_url(&current)?;
            let addresses = resolve_public(&current).await?;
            // A fresh client pins this hop's DNS result and cannot reuse an old connection.
            let client = preview_client(&current, &addresses)?;
            let response = client
                .get(current.clone())
                .header(
                    reqwest::header::ACCEPT,
                    "text/html,application/xhtml+xml;q=0.9",
                )
                .send()
                .await
                .map_err(request_error)?;
            if let Some(next) =
                redirect_target(&current, response.status(), response.headers(), redirects)?
            {
                current = next;
                redirects += 1;
                continue;
            }
            break response;
        };
        let final_url = current.to_string();
        let status = response.status();
        if !status.is_success() {
            return Err(format!("网页返回 HTTP {}", status.as_u16()));
        }
        validate_content_type(response.headers())?;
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

fn parse_validated_url(raw: &str) -> Result<Url, String> {
    reject_userinfo(raw)?;
    let url = Url::parse(raw).map_err(|_| "网页链接格式不正确".to_string())?;
    validate_url(&url)?;
    Ok(url)
}

fn reject_userinfo(raw: &str) -> Result<(), String> {
    let authority = raw
        .split_once("://")
        .map(|(_, rest)| rest)
        .or_else(|| raw.strip_prefix("//"))
        .unwrap_or_default()
        .split(['/', '\\', '?', '#'])
        .next()
        .unwrap_or_default();
    if authority.contains('@') {
        return Err("网页链接不能包含用户名或密码".to_string());
    }
    Ok(())
}

fn validate_url(url: &Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("仅支持有效的 http 或 https 链接".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("网页链接不能包含用户名或密码".to_string());
    }
    if let Some(host) = url.host() {
        if let url::Host::Ipv4(ip) = host {
            if !is_public_ip(IpAddr::V4(ip)) {
                return Err("网页链接不能指向非公网地址".to_string());
            }
        } else if let url::Host::Ipv6(ip) = host {
            if !is_public_ip(IpAddr::V6(ip)) {
                return Err("网页链接不能指向非公网地址".to_string());
            }
        }
    }
    Ok(())
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(a == 0
                || a == 10
                || a == 100 && (64..=127).contains(&b)
                || a == 127
                || a == 169 && b == 254
                || a == 172 && (16..=31).contains(&b)
                || a == 192 && b == 168
                || a == 192 && b == 0 && (c == 0 || c == 2)
                || a == 192 && b == 88 && c == 99
                || a == 198 && (b == 18 || b == 19)
                || a == 198 && b == 51 && c == 100
                || a == 203 && b == 0 && c == 113
                || a >= 224)
        }
        IpAddr::V6(ip) => {
            if let Some(ipv4) = ip.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(ipv4));
            }
            let segments = ip.segments();
            // Only global unicast (2000::/3) is eligible. Exclude protocol and
            // documentation assignments from 2001::/23 and 2002::/16 as well.
            (segments[0] & 0xe000) == 0x2000
                && !(segments[0] == 0x2001 && segments[1] <= 0x01ff)
                && !(segments[0] == 0x2001 && segments[1] == 0x0db8)
                && segments[0] != 0x2002
                && !(segments[0] == 0x3fff && (segments[1] & 0xfff0) == 0x0000)
        }
    }
}

async fn resolve_public(url: &Url) -> Result<Vec<SocketAddr>, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "网页链接格式不正确".to_string())?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "网页链接格式不正确".to_string())?;
    let addresses = match url.host() {
        Some(url::Host::Ipv4(ip)) => vec![SocketAddr::new(IpAddr::V4(ip), port)],
        Some(url::Host::Ipv6(ip)) => vec![SocketAddr::new(IpAddr::V6(ip), port)],
        _ => tokio::net::lookup_host((host, port))
            .await
            .map_err(|_| "无法解析网页地址".to_string())?
            .collect(),
    };
    validate_resolved_addrs(&addresses)?;
    Ok(addresses)
}

fn validate_resolved_addrs(addresses: &[SocketAddr]) -> Result<(), String> {
    if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
        return Err("网页链接解析到了非公网地址".to_string());
    }
    Ok(())
}

fn preview_client(url: &Url, addresses: &[SocketAddr]) -> Result<reqwest::Client, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "网页链接格式不正确".to_string())?;
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) EggDone/1.0");
    if matches!(url.host(), Some(url::Host::Domain(_))) {
        builder = builder.resolve_to_addrs(host, addresses);
    }
    builder
        .build()
        .map_err(|_| "初始化网页请求失败".to_string())
}

fn redirect_target(
    current: &Url,
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
    redirects: usize,
) -> Result<Option<Url>, String> {
    if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
        return Ok(None);
    }
    if redirects >= 5 {
        return Err("网页重定向次数过多，无法解析".to_string());
    }
    let location = headers
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "网页重定向地址无效".to_string())?;
    reject_userinfo(location)?;
    let target = current
        .join(location)
        .map_err(|_| "网页重定向地址无效".to_string())?;
    validate_url(&target)?;
    Ok(Some(target))
}

fn validate_content_type(headers: &reqwest::header::HeaderMap) -> Result<(), String> {
    let content_type = headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "该链接不是网页（缺少有效的 Content-Type）".to_string())?;
    let media_type = content_type.split(';').next().unwrap_or_default().trim();
    if media_type.eq_ignore_ascii_case("text/html")
        || media_type.eq_ignore_ascii_case("application/xhtml+xml")
    {
        Ok(())
    } else {
        Err("该链接不是网页（不是 HTML 内容）".to_string())
    }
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
    fn rejects_credentials_and_non_public_url_addresses() {
        for raw in [
            "http://user:pass@example.com/",
            "http://127.0.0.1/",
            "http://169.254.169.254/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[fd00::1]/",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://user@example.com/",
            "http://@example.com/",
            "https://example.com@127.0.0.1/",
            "ftp://example.com/",
        ] {
            assert!(parse_validated_url(raw).is_err(), "accepted {raw}");
        }
        assert!(validate_url(&Url::parse("https://example.com/").unwrap()).is_ok());
    }

    #[test]
    fn rejects_private_dns_answers_and_mapped_ipv4() {
        for raw in [
            "10.0.0.1:443",
            "172.16.0.1:443",
            "192.168.1.1:443",
            "[::ffff:10.0.0.1]:443",
        ] {
            let address: SocketAddr = raw.parse().expect("test address must parse");
            assert!(
                validate_resolved_addrs(&[address]).is_err(),
                "accepted {raw}"
            );
        }
        let public: SocketAddr = "203.0.114.1:443".parse().unwrap();
        let private: SocketAddr = "192.168.1.2:443".parse().unwrap();
        assert!(validate_resolved_addrs(&[public, private]).is_err());
        assert!(validate_resolved_addrs(&[]).is_err());
    }

    #[test]
    fn classifies_special_use_and_public_ip_ranges() {
        for raw in [
            "0.1.2.3",
            "100.64.0.1",
            "192.0.2.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::127.0.0.1",
            "64:ff9b::a00:1",
            "fe80::1",
            "ff02::1",
            "2001:db8::1",
            "2001::1",
            "2002:7f00:1::",
            "3fff::1",
        ] {
            assert!(!is_public_ip(raw.parse().unwrap()), "accepted {raw}");
        }
        for raw in [
            "1.1.1.1",
            "8.8.8.8",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
        ] {
            assert!(is_public_ip(raw.parse().unwrap()), "rejected {raw}");
        }
    }

    #[test]
    fn validates_every_redirect_and_caps_hops() {
        let start = Url::parse("https://example.com/start").unwrap();
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            reqwest::header::LOCATION,
            "http://127.0.0.1/".parse().unwrap(),
        );
        assert!(redirect_target(&start, reqwest::StatusCode::FOUND, &headers, 0).is_err());
        headers.insert(reqwest::header::LOCATION, "/next".parse().unwrap());
        assert!(redirect_target(&start, reqwest::StatusCode::FOUND, &headers, 5).is_err());
        assert_eq!(
            redirect_target(&start, reqwest::StatusCode::FOUND, &headers, 0).unwrap(),
            Some(Url::parse("https://example.com/next").unwrap())
        );
    }

    #[test]
    fn accepts_only_html_and_xhtml_content_types() {
        for value in [
            "text/html",
            "TEXT/HTML; charset=utf-8",
            "application/xhtml+xml",
        ] {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(reqwest::header::CONTENT_TYPE, value.parse().unwrap());
            assert!(validate_content_type(&headers).is_ok(), "rejected {value}");
        }
        for value in ["application/xml", "text/plain", "application/not-html"] {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(reqwest::header::CONTENT_TYPE, value.parse().unwrap());
            assert!(validate_content_type(&headers).is_err(), "accepted {value}");
        }
        assert!(validate_content_type(&reqwest::header::HeaderMap::new()).is_err());
    }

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
