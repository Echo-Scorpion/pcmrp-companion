//! Receive a bounded, self-contained Word copy. Only the native dialog chooses a path.
use base64::Engine;
use serde::Deserialize;
use std::io::Cursor;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WordCopy {
    procedure: String,
    revision: String,
    encoded: String,
}

fn allowed_entry(name: zip::result::ZipResult<std::borrow::Cow<'_, str>>) -> bool {
    let Ok(name) = name else {
        return false;
    };
    !name.contains("..")
        && !name.contains(['\\', ':'])
        && !name.starts_with('/')
        && [".xml", ".rels", ".jpg", ".jpeg", ".png"]
            .iter()
            .any(|&ending| name.ends_with(ending))
}

pub(crate) fn prepare(params: serde_json::Value) -> Result<(String, Vec<u8>), &'static str> {
    let copy: WordCopy = serde_json::from_value(params).map_err(|_| "Invalid procedure export")?;
    if copy.procedure.is_empty()
        || copy.procedure.len() > 31
        || !copy
            .procedure
            .starts_with(|c: char| c.is_ascii_alphanumeric())
        || !copy
            .procedure
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        || !copy
            .revision
            .parse::<i64>()
            .is_ok_and(|n| n > 0 && n.to_string() == copy.revision)
        || copy.encoded.len() > 16 * 1024 * 1024
    {
        return Err("Invalid procedure reference or file size");
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(copy.encoded)
        .map_err(|_| "Invalid Word encoding")?;
    let archive = zip::ZipArchive::new(Cursor::new(&bytes)).map_err(|_| "Invalid Word document")?;
    if bytes.len() > 11 * 1024 * 1024
        || !bytes.starts_with(b"PK\x03\x04")
        || archive.index_for_name("word/document.xml").is_none()
        || archive.index_for_name("[Content_Types].xml").is_none()
        || !archive.file_names().all(allowed_entry)
    {
        return Err("Unrecognized Word document");
    }
    let name = format!("UTEM-{}-rev{}.docx", copy.procedure, copy.revision);
    Ok((name, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unreadable_names_and_unknown_word_parts_stop_the_entire_export() {
        use std::borrow::Cow;
        use zip::result::ZipError;

        // A future decoder error must not silently remove that entry from the check.
        for ending in [".xml", ".rels", ".jpg", ".jpeg", ".png"] {
            for prefix in ["word/", "../", "/word/", "d:", "word\\"] {
                let entry = format!("{prefix}piece{ending}");
                assert_eq!(allowed_entry(Ok(Cow::Borrowed(&entry))), prefix == "word/");
            }
        }
        for entry in ["", "word/", "image.png.bak", "picture.txt"] {
            assert!(!allowed_entry(Ok(Cow::Borrowed(entry))));
        }
        let mut names = [
            Ok(Cow::Borrowed("word/document.xml")),
            Err(ZipError::FileNotFound),
            Ok(Cow::Borrowed("word/media/example.png")),
        ]
        .into_iter();
        assert!(!names.all(allowed_entry));
    }

    #[test]
    fn sop_word_accepts_a_package_only_for_a_literal_procedure_id() {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for path in [
            "[Content_Types].xml",
            "word/document.xml",
            "word/media/image1.png",
        ] {
            zip.start_file(path, zip::write::SimpleFileOptions::default())
                .unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let input = json!({
            "procedure": "INS-10",
            "revision": "2",
            "encoded": base64::engine::general_purpose::STANDARD.encode(&bytes),
        });
        assert_eq!(
            prepare(input.clone()).unwrap(),
            ("UTEM-INS-10-rev2.docx".into(), bytes)
        );
        for (field, value) in [
            ("procedure", "../file"),
            ("revision", "-1"),
            ("encoded", "UEsDBA=="),
            ("path", "anything"),
        ] {
            let mut invalid = input.clone();
            invalid[field] = json!(value);
            assert!(prepare(invalid).is_err());
        }
    }
}
