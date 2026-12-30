//! Public image search has a dedicated lane, separate from company files and service HTTP.
//! Only decoded pixels, public credit and a Commons page number are returned to the editor.
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{codecs::jpeg::JpegEncoder, ImageFormat, ImageReader, Limits, Rgb, RgbImage};
use pcmrp_pilot_client::{
    card_image::{self, Search},
    ServiceContext,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::Cursor,
    sync::{Arc, OnceLock},
};
use tokio::sync::Semaphore;

const INVALID: &str = "card-image-invalid";
static CAPACITY: OnceLock<Arc<Semaphore>> = OnceLock::new();
pub(crate) fn capacity() -> &'static Arc<Semaphore> {
    CAPACITY.get_or_init(|| Arc::new(Semaphore::new(1)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub(crate) expected_context: ServiceContext,
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Details {},
    Search { contact: String, terms: Search },
}

fn cleaned(mime: &str, bytes: &[u8]) -> Option<String> {
    let format = match mime {
        "image/jpeg" if bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9") => {
            ImageFormat::Jpeg
        }
        "image/png"
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                && bytes.ends_with(b"IEND\xaeB\x60\x82")
                && !bytes.windows(4).any(|s| s == b"acTL") =>
        {
            ImageFormat::Png
        }
        _ => return None,
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(1024);
    limits.max_image_height = Some(1024);
    limits.max_alloc = Some(16 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    if decoded.width().min(decoded.height()) < 20 {
        return None;
    }
    let rgba = if decoded.width().max(decoded.height()) > 500 {
        decoded.thumbnail(500, 500)
    } else {
        decoded
    }
    .into_rgba8();
    let image = RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let alpha = u32::from(a);
        let over_white = |v: u8| ((u32::from(v) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
        Rgb([over_white(r), over_white(g), over_white(b)])
    });
    for quality in [86, 72, 58, 45] {
        let mut jpg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpg, quality)
            .encode_image(&image)
            .ok()?;
        if jpg.len() <= 120_000 {
            return Some(STANDARD.encode(jpg));
        }
    }
    None
}

pub(crate) fn search(request: Request) -> Result<Value, &'static str> {
    #[cfg(test)]
    let lookup = |_: &Search| Err("HTTP disabled for tests");
    #[cfg(not(test))]
    let lookup = card_image::search;
    search_with(request, lookup)
}

fn search_with(
    request: Request,
    lookup: impl FnOnce(&Search) -> Result<card_image::Listing, &'static str>,
) -> Result<Value, &'static str> {
    let contact = card_image::public_contact()?;
    let context = request.expected_context;
    let terms = match request.command {
        Command::Details {} => return Ok(json!({"context":context,"contact":contact})),
        Command::Search {
            contact: seen,
            terms,
        } if seen == contact => terms,
        _ => return Err(INVALID),
    };
    let page = lookup(&terms)?;
    let mut skipped = page.skipped;
    let mut items = Vec::new();
    for file in page.items {
        if let Some(data) = cleaned(&file.mime, &file.bytes) {
            items.push(json!({"id":file.id,"creator":file.creator,"title":file.title,"mime":"image/jpeg","data":data}));
        } else {
            skipped = true;
        }
    }
    Ok(
        json!({"context":context,"contact":contact,"items":items,"offset":page.offset,
        "query":page.query,"next_offset":page.next_offset,"skipped":skipped}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::DynamicImage;
    fn image(size: u32) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(size, 45)
            .write_to(&mut out, ImageFormat::Png)
            .expect("synthetic png");
        out.into_inner()
    }

    #[test]
    fn converts_pixels_only_and_limits_dimensions() {
        let bytes = image(600);
        let raw = STANDARD
            .decode(cleaned("image/png", &bytes).expect("marked as PNG"))
            .expect("base64");
        assert!(raw.len() <= 120_000);
        let preview =
            image::load_from_memory_with_format(&raw, ImageFormat::Jpeg).expect("JPEG preview");
        assert_eq!(preview.width(), 500);
        assert!(preview
            .to_rgb8()
            .get_pixel(0, 0)
            .0
            .iter()
            .all(|value| *value > 245));
        assert!(cleaned("image/jpeg", &bytes).is_none());
        assert!(cleaned("image/png", &image(1200)).is_none());
        assert!(cleaned("image/png", &image(2)).is_none());
        assert!(cleaned("image/jpeg", b"<html></html>").is_none());
        assert!(cleaned("image/png", &[bytes, b"trailing data".to_vec()].concat()).is_none());
    }

    #[test]
    #[ignore = "opt in to one generic public Commons query on a connected test machine"]
    fn commons_public_generic_image_through_the_desktop() {
        assert_eq!(
            std::env::var("COMPANION_TEST_PUBLIC_IMAGES").as_deref(),
            Ok("allow-one-generic-query")
        );
        let contact = card_image::public_contact().expect("project contact");
        // This query is a constant, never a part, screen or user value.
        let request = serde_json::from_value(json!({
            "expected_context": { "actor_sid":"S-1-5-21-1-2-3-1001",
                "instance_id":"12345678-0000-4000-8000-000000000001" },
            "command":{"action":"search","contact":contact,
                "terms":{"query":"steel washer","offset":0,"consent":true}}
        }))
        .expect("valid request");
        let page = search_with(request, card_image::search).expect("live listing");
        let items = page["items"].as_array().expect("previews");
        assert!(
            !items.is_empty(),
            "no eligible previews, skipped={}",
            page["skipped"]
        );
        for item in items {
            assert!(item["id"].as_u64().is_some_and(|id| id != 0));
            assert!(item.get("url").is_none());
            assert_eq!(item["mime"], "image/jpeg");
            let jpeg = STANDARD
                .decode(item["data"].as_str().expect("data"))
                .unwrap();
            assert!(jpeg.len() <= 120_000);
            let preview = image::load_from_memory_with_format(&jpeg, ImageFormat::Jpeg)
                .expect("readable preview");
            assert!(preview.width() <= 500 && preview.height() <= 500);
        }
        println!(
            "Re-encoded {} CC0 previews with no original URLs",
            items.len()
        );
    }

    #[test]
    fn details_and_unapproved_contacts_cannot_invoke_a_search() {
        let context = json!({"actor_sid":"S-1-5-21-1-2-3-1001","instance_id":"12345678-0000-4000-8000-000000000001"});
        let input = |command: Value| {
            serde_json::from_value::<Request>(json!({"expected_context":context,"command":command}))
        };
        assert!(input(json!({"action":"details","part":"P-1"})).is_err());
        let details = search(input(json!({"action":"details"})).expect("request"))
            .expect("local contact only");
        assert_eq!(details["context"], context);
        assert!(details["items"].is_null());
        let wrong = input(
            json!({"action":"search","contact":"https://invalid.example/",
                "terms":{"consent":true,"query":"washer","offset":0}}),
        )
        .expect("shape");
        assert_eq!(search(wrong), Err(INVALID));
    }

    #[test]
    fn search_returns_safe_pixels_and_skips_corrupt_files_without_leaking_urls() {
        let context = json!({"actor_sid":"S-1-5-21-1-2-3-1001","instance_id":"12345678-0000-4000-8000-000000000001"});
        let contact = card_image::public_contact().expect("configured project contact");
        let request = serde_json::from_value(json!({
            "expected_context":context, "command":{"action":"search","contact":contact,
             "terms":{"query":"washer","offset":0,"consent":true}}
        }))
        .expect("valid request");
        let file = |id, bytes| card_image::Picture {
            id,
            bytes,
            title: "Washer".into(),
            creator: Some("Public Workshop".into()),
            mime: "image/png".into(),
        };
        let result = search_with(request, |_| {
            Ok(card_image::Listing {
                query: "washer".into(),
                offset: 0,
                next_offset: Some(6),
                skipped: false,
                items: vec![file(91, image(91)), file(92, b"bad bytes".to_vec())],
            })
        })
        .expect("synthetic response");
        assert_eq!(result["context"], context);
        assert_eq!(result["skipped"], true);
        assert_eq!(result["next_offset"], 6);
        let items = result["items"].as_array().expect("items");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], 91);
        assert_eq!(items[0]["mime"], "image/jpeg");
        assert!(items[0]["data"]
            .as_str()
            .is_some_and(|d| d.starts_with("/9j/")));
        assert_eq!(items[0]["creator"], "Public Workshop");
        assert!(items[0].get("url").is_none());
    }
}
