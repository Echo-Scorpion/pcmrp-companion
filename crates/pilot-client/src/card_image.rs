//! Deliberately separate from the enrolled service transport. No actor, card, supplier,
//! credentials, service endpoint or caller-controlled URL reaches the public connection.
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

mod http;
#[cfg(test)]
mod tests;

const INVALID: &str = "card-image-invalid";
const SERVICE: &str = "card-image-offline";
const RATE_LIMIT: &str = "card-image-rate";
const UNAVAILABLE: &str = "card-image-config";
const MAX_PAGES: u16 = 10;
const SIZE: u16 = 6;
const LIMIT: usize = 640 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Search {
    query: String,
    offset: u16,
    consent: bool,
}

impl Search {
    fn path(&self) -> Result<String, &'static str> {
        if !self.consent
            || self.offset.checked_rem(SIZE) != Some(0)
            || self.offset >= MAX_PAGES * SIZE
            || !(2..=48).contains(&self.query.len())
            || self.query.split(' ').count() > 5
            || self.query.split(' ').any(|word| {
                !(2..=24).contains(&word.len()) || !word.bytes().all(|b| b.is_ascii_lowercase())
            })
        {
            return Err(INVALID);
        }
        let words = self.query.replace(' ', "%20");
        Ok(format!(
            "/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6\
             &gsrsearch={words}%20incategory%3ACC-Zero%20filetype%3Abitmap&gsrlimit={SIZE}&gsroffset={}\
             &prop=imageinfo&iiprop=url%7Cmime%7Cthumbmime%7Csize%7Cextmetadata&iiurlwidth=500&iiurlheight=500\
             &iiextmetadatalanguage=en&iiextmetadatafilter=LicenseShortName%7CLicenseUrl%7CLicense\
             %7CAttributionRequired%7CCopyrighted%7CRestrictions%7CArtist&maxlag=5",
            self.offset
        ))
    }
}

pub struct Picture {
    pub id: u64,
    pub title: String,
    pub creator: Option<String>,
    pub mime: String,
    pub bytes: Vec<u8>,
}

pub struct Listing {
    pub query: String,
    pub offset: u16,
    pub next_offset: Option<u16>,
    pub skipped: bool,
    pub items: Vec<Picture>,
}

struct Candidate {
    id: u64,
    title: String,
    creator: Option<String>,
    mime: String,
    path: String,
}

pub fn public_contact() -> Result<&'static str, &'static str> {
    let url =
        option_env!("PCMRP_COMMONS_PROJECT_URL").unwrap_or("https://utembuckets.com/contact/");
    contact(url).then_some(url).ok_or(UNAVAILABLE)
}

fn contact(url: &str) -> bool {
    let Some((host, path)) = url.strip_prefix("https://").and_then(|s| s.split_once('/')) else {
        return false;
    };
    let domain = host.strip_prefix("www.").unwrap_or(host);
    let Some((org, tld)) = domain.split_once('.') else {
        return false;
    };
    (2..=63).contains(&org.len())
        && org
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !org.starts_with('-')
        && !org.ends_with('-')
        && matches!(
            tld,
            "org" | "com" | "net" | "us" | "ca" | "io" | "co" | "co.uk" | "com.au" | "edu"
        )
        && matches!(
            path,
            "" | "contact" | "contact/" | "contact-us" | "contact-us/"
        )
}

fn label(raw: &str, limit: usize) -> Option<String> {
    let mut text = String::new();
    let mut tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => tag = true,
            '>' => tag = false,
            _ if tag => continue,
            _ if ch.is_control() => text.push(' '),
            '[' | ']' | '|' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => return None,
            _ => text.push(ch),
        }
    }
    let visible = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("&amp;", "&");
    if tag
        || visible.is_empty()
        || visible.chars().count() > limit
        || visible.contains("://")
        || visible.contains('@')
    {
        return None;
    }
    Some(visible)
}

fn cc_zero(metadata: &Value) -> bool {
    let field = |key: &str| metadata[key]["value"].as_str().unwrap_or("").trim();
    let short = field("LicenseShortName");
    let license = field("License");
    let link = field("LicenseUrl");
    let url = link
        .strip_prefix("https://")
        .or_else(|| link.strip_prefix("http://"))
        .unwrap_or("");
    let unrestricted = |key: &str| {
        let flag = &metadata[key]["value"];
        metadata.get(key).is_none()
            || flag == false
            || flag
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case("false") || v == "0")
    };
    // CommonsMetadata sets Copyrighted=True whenever UsageTerms is not
    // literally "Public domain". CC0 has a dedicated template. Accept this
    // combination only with explicit agreement from both metadata sources.
    let explicit_waiver = field("Copyrighted") == "True"
        && license == "cc0"
        && metadata["License"]["source"] == "commons-templates"
        && [
            "LicenseShortName",
            "LicenseUrl",
            "Copyrighted",
            "Restrictions",
            "AttributionRequired",
        ]
        .iter()
        .all(|&key| metadata[key]["source"] == "commons-desc-page")
        && metadata["Restrictions"]["value"] == ""
        && metadata["AttributionRequired"]["value"] == "false";
    matches!(short, "CC0" | "CC0 1.0")
        && matches!(license, "" | "cc-zero" | "cc0")
        && matches!(
            url.trim_end_matches('/'),
            "creativecommons.org/publicdomain/zero/1.0"
                | "creativecommons.org/publicdomain/zero/1.0/deed.en"
        )
        && unrestricted("AttributionRequired")
        && (unrestricted("Copyrighted") || explicit_waiver)
        && (metadata.get("Restrictions").is_none()
            || metadata["Restrictions"]["value"].as_str() == Some(""))
}

// Only the CDN's canonical Commons raster paths. Neither a scheme, an authority nor a
// query string is accepted from the webview. Never follow redirects, even on this host.
fn image_path(url: &str, mime: &str, thumbnail: bool) -> Option<String> {
    // Do not send a query to the image host. Only strip the exact fixed
    // suffix produced by imageinfo. Other queries and fragments are invalid.
    const THUMB_TAG: &str =
        "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail";
    const ORIGINAL_TAG: &str =
        "?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original";
    let tag = if thumbnail { THUMB_TAG } else { ORIGINAL_TAG };
    let url = url.strip_suffix(tag).unwrap_or(url);
    let path = url
        .strip_prefix("https://upload.wikimedia.org")
        .or_else(|| {
            url.strip_prefix("https://thumb.wikimedia.org")
                .filter(|path| thumbnail && path.starts_with("/wikipedia/commons/thumb/"))
        })?;
    let rest = path.strip_prefix("/wikipedia/commons/")?;
    if path.len() > 1400 || !path.is_ascii() {
        return None;
    }
    let segments: Vec<_> = rest.split('/').collect();
    let (first, second, original, served) = match segments.as_slice() {
        ["thumb", a, ab, name, scaled] => {
            let (width, file) = scaled.split_once("px-")?;
            if file != *name
                || !width.bytes().all(|b| b.is_ascii_digit())
                || !(1..=1024).contains(&width.parse::<u16>().ok()?)
            {
                return None;
            }
            (*a, *ab, *name, *scaled)
        }
        [a, ab, name] => (*a, *ab, *name, *name),
        _ => return None,
    };
    if first.len() != 1
        || second.len() != 2
        || !second.starts_with(first)
        || !second.bytes().all(|b| b.is_ascii_hexdigit())
        || original.starts_with('.')
        || !safe_file(original)
        || !safe_file(served)
    {
        return None;
    }
    let ext = original.rsplit_once('.')?.1.to_ascii_lowercase();
    match (mime, ext.as_str()) {
        ("image/jpeg", "jpg" | "jpeg") | ("image/png", "png") => Some(path.to_owned()),
        _ => None,
    }
}

fn safe_file(raw: &str) -> bool {
    let mut rest = raw.as_bytes();
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let Some(escaped) = tail.get(..2) else {
                return false;
            };
            if !escaped.iter().all(u8::is_ascii_hexdigit) {
                return false;
            }
            let Some(decoded) = std::str::from_utf8(escaped)
                .ok()
                .and_then(|s| u8::from_str_radix(s, 16).ok())
            else {
                return false;
            };
            if decoded.is_ascii_control() || b"%./\\?#:".contains(&decoded) {
                return false;
            }
            rest = &tail[2..];
        } else {
            if !byte.is_ascii_alphanumeric() && !b"_.-(),!~'".contains(&byte) {
                return false;
            }
            rest = tail;
        }
    }
    true
}

fn candidate(page: &Value) -> Option<Candidate> {
    if page["ns"] != 6 || page.get("missing").is_some() || page.get("invalid").is_some() {
        return None;
    }
    let id = page["pageid"]
        .as_u64()
        .filter(|id| (1..=9_999_999_999).contains(id))?;
    let name = page["title"]
        .as_str()?
        .strip_prefix("File:")?
        .rsplit_once('.')?
        .0;
    let title = label(name, 120)?;
    let info = page["imageinfo"].as_array()?.first()?;
    if info.get("filehidden").is_some() || info.get("suppressed").is_some() {
        return None;
    }
    let metadata = &info["extmetadata"];
    if !cc_zero(metadata) {
        return None;
    }
    let creator = metadata["Artist"]["value"]
        .as_str()
        .and_then(|s| label(s, 36));
    let mime = info["mime"].as_str()?;
    let thumbnail = info.get("thumburl");
    let (url, width, height) = if let Some(thumb) = thumbnail {
        if info["thumbmime"] != mime {
            return None;
        }
        (
            thumb.as_str()?,
            info["thumbwidth"].as_u64()?,
            info["thumbheight"].as_u64()?,
        )
    } else {
        if info["size"].as_u64()? > LIMIT as u64 {
            return None;
        }
        (
            info["url"].as_str()?,
            info["width"].as_u64()?,
            info["height"].as_u64()?,
        )
    };
    if !(20..=1024).contains(&width) || !(20..=1024).contains(&height) {
        return None;
    }
    Some(Candidate {
        id,
        title,
        creator,
        mime: mime.to_owned(),
        path: image_path(url, mime, thumbnail.is_some())?,
    })
}

fn assemble(
    terms: &Search,
    root: &Value,
    mut get: impl FnMut(&str, &str) -> Result<Vec<u8>, &'static str>,
) -> Result<Listing, &'static str> {
    if root.get("error").is_some() || root.get("errors").is_some() {
        let busy = |entry: &Value| {
            matches!(
                entry["code"].as_str(),
                Some("ratelimited" | "maxlag" | "cirrussearch-too-busy-error")
            )
        };
        if busy(&root["error"])
            || root["errors"]
                .as_array()
                .is_some_and(|all| all.iter().any(busy))
        {
            return Err(RATE_LIMIT);
        }
        return Err(SERVICE);
    }
    let mut pages = match root["query"]["pages"].as_array() {
        Some(rows) if rows.len() <= usize::from(SIZE) => rows.iter().collect::<Vec<_>>(),
        None if root.get("batchcomplete").is_some() => Vec::new(),
        _ => return Err(SERVICE),
    };
    pages.sort_by_key(|p| p["index"].as_u64().unwrap_or(u64::MAX));
    let next_offset = root["continue"]["gsroffset"]
        .as_u64()
        .filter(|offset| {
            *offset == u64::from(terms.offset + SIZE) && *offset < u64::from(SIZE * MAX_PAGES)
        })
        .map(|offset| offset as u16);
    let mut items = Vec::new();
    let count = pages.len();
    let mut seen = HashSet::new();
    for page in pages {
        let Some(photo) = candidate(page) else {
            continue;
        };
        if !seen.insert(photo.id) {
            continue;
        }
        let bytes = match get(&photo.path, &photo.mime) {
            Ok(bytes) if !bytes.is_empty() && bytes.len() <= LIMIT => bytes,
            Err(RATE_LIMIT) => return Err(RATE_LIMIT),
            _ => continue,
        };
        items.push(Picture {
            id: photo.id,
            title: photo.title,
            creator: photo.creator,
            mime: photo.mime,
            bytes,
        });
    }
    Ok(Listing {
        query: terms.query.clone(),
        offset: terms.offset,
        next_offset,
        skipped: items.len() != count,
        items,
    })
}

pub fn search(terms: &Search) -> Result<Listing, &'static str> {
    let path = terms.path()?;
    let agent = format!(
        "PCMRPCompanionCardImage/1.0 ({}) WinHTTP",
        public_contact()?
    );
    let transport = http::Transport::open(&agent)?;
    let json = transport.catalog(&path)?;
    let root = serde_json::from_slice(&json).map_err(|_| SERVICE)?;
    let response = assemble(terms, &root, |path, mime| transport.thumbnail(path, mime));
    if matches!(response, Err(RATE_LIMIT)) {
        http::cooldown(60);
    }
    response
}
