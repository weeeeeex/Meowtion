//! Explicit browser drops only. Opening a notebook never fetches a remote image.
use reqwest::{Client, Url, header, redirect};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

const LIMIT: usize = 32 * 1024 * 1024;
const INVALID: &str = "This link is not a public attachment.";
const UNAVAILABLE: &str = "The site didn't provide a downloadable file.";
const LARGE: &str = "This download exceeds 32 MB.";

fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_link_local()
                || v.is_loopback()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
                || (a == 198 && matches!(b, 18 | 19)))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (a & 0xe000) == 0x2000
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && (a & 0xfff0) != 0x3ff0
        }
    }
}

// WebView drop QA can opt in to one exact fixture origin, in a disposable profile.
fn fixture(url: &Url) -> bool {
    std::env::var_os("NOTIONIFY_TEST_HIDDEN").is_some()
        && url.host_str() == Some("127.0.0.1")
        && url.scheme() == "http"
        && std::env::var("NOTIONIFY_TEST_DROP_ORIGIN")
            .is_ok_and(|s| s == url.origin().ascii_serialization())
}

async fn client(url: &Url) -> Result<Client, &'static str> {
    let host = url.host_str().ok_or(INVALID)?;
    let port = url.port_or_known_default().ok_or(INVALID)?;
    let local = fixture(url);
    if !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.scheme(), "https" | "http")
        || (!local
            && (url.port().is_some()
                || host.trim_end_matches('.').split('.').count() < 2
                || host.trim_end_matches('.').ends_with(".local")
                || host.ends_with(".localhost")))
    {
        return Err(INVALID);
    }
    // Resolve once per hop and pin the transport to the checked addresses. Never
    // inherit cookies, credentials, a proxy or the referring notebook path.
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| UNAVAILABLE)?
        .collect();
    if addrs.is_empty()
        || !addrs
            .iter()
            .all(|a| public(a.ip()) || (local && a.ip() == Ipv4Addr::LOCALHOST))
    {
        return Err(INVALID);
    }
    Client::builder()
        .redirect(redirect::Policy::none())
        .no_proxy()
        .referer(false)
        .resolve_to_addrs(host, &addrs)
        .connect_timeout(Duration::from_secs(6))
        .build()
        .map_err(|_| UNAVAILABLE)
}

fn extension(bytes: &[u8], mime: &str, name: &str) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("png");
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return Some("jpg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Some("webp");
    }
    if matches!(bytes.get(4..12), Some(b"ftypavif" | b"ftypavis")) {
        return Some("avif");
    }
    if bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    if bytes.starts_with(b"\0\0\x01\0") {
        return Some("ico");
    }
    if bytes.starts_with(b"%PDF-") {
        return Some("pdf");
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return Some(
            match name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
                "docx" => "docx",
                "pptx" => "pptx",
                "xlsx" => "xlsx",
                "epub" => "epub",
                "odt" => "odt",
                _ => "zip",
            },
        );
    }
    if bytes.is_empty() || bytes.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'<') {
        return None;
    }
    match mime {
        "text/plain" => Some("txt"),
        "text/csv" => Some("csv"),
        "text/markdown" => Some("md"),
        "audio/mpeg" => Some("mp3"),
        "audio/ogg" => Some("ogg"),
        "audio/wav" => Some("wav"),
        "audio/mp4" => Some("m4a"),
        "video/mp4" => Some("mp4"),
        "video/webm" => Some("webm"),
        "application/json" => Some("json"),
        "application/msword" => Some("doc"),
        "application/vnd.ms-excel" => Some("xls"),
        "application/vnd.ms-powerpoint" => Some("ppt"),
        _ => None,
    }
}

fn filename(name: &str, ext: &str) -> String {
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    let stem: String = stem
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_()".contains(*c))
        .take(82)
        .collect();
    let stem = stem.trim();
    let name = format!("{stem}.{ext}");
    if stem.is_empty() || !crate::store::component(&name) {
        format!("Attachment.{ext}")
    } else {
        name
    }
}

async fn fetch(raw: &str) -> Result<(String, Vec<u8>), &'static str> {
    if raw.len() > 16384 {
        return Err(INVALID);
    }
    let mut url = Url::parse(raw).map_err(|_| INVALID)?;
    for _ in 0..5 {
        let mut response = client(&url)
            .await?
            .get(url.clone())
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if response.status().is_redirection() {
            let to = response
                .headers()
                .get(header::LOCATION)
                .and_then(|h| h.to_str().ok())
                .ok_or(UNAVAILABLE)?;
            let next = url.join(to).map_err(|_| INVALID)?;
            if url.scheme() == "https" && next.scheme() != "https" {
                return Err(INVALID);
            }
            url = next;
            continue;
        }
        if response.status() != reqwest::StatusCode::OK {
            return Err(UNAVAILABLE);
        }
        if response.content_length().unwrap_or(0) > LIMIT as u64 {
            return Err(LARGE);
        }
        let mime = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let part = url
            .path_segments()
            .and_then(|mut p| p.next_back())
            .unwrap_or("");
        let name = crate::store::decode(part).unwrap_or_default();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
            if bytes.len() + chunk.len() > LIMIT {
                return Err(LARGE);
            }
            bytes.extend_from_slice(&chunk)
        }
        let ext = extension(&bytes, &mime, &name).ok_or(UNAVAILABLE)?;
        return Ok((filename(&name, ext), bytes));
    }
    Err(UNAVAILABLE)
}

pub async fn download(url: &str) -> Result<(String, Vec<u8>), String> {
    tokio::time::timeout(Duration::from_secs(20), fetch(url))
        .await
        .map_err(|_| "The download timed out.")?
        .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_addresses_stay_local() {
        for ip in [
            "127.0.0.1",
            "10.0.2.1",
            "100.64.1.1",
            "192.168.0.1",
            "169.254.1.2",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "fd00::1",
            "fe80::1",
            "2001:db8::1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
        assert!(public("1.1.1.1".parse().unwrap()));
    }
    #[test]
    fn response_format_controls_saved_extension() {
        assert_eq!(
            extension(b"<html>sign in</html>", "image/png", "photo.png"),
            None
        );
        assert_eq!(
            extension(b"%PDF-1.4", "application/octet-stream", "/download"),
            Some("pdf")
        );
        assert_eq!(extension(b"GIF89a", "image/png", "x.jpeg"), Some("gif"));
        assert_eq!(filename("CON.jpeg", "png"), "Attachment.png");
        assert_eq!(filename("Photo 2.exe", "jpg"), "Photo 2.jpg");
    }
}
