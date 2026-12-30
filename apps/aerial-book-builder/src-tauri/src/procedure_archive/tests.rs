use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageFormat};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::sync::MutexGuard;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

static TEST_WINDOW: Mutex<()> = Mutex::new(());

mod desktop;
mod manual;

struct Window {
    _guard: MutexGuard<'static, ()>,
    root: PathBuf,
    context: ServiceContext,
}

impl Window {
    fn new() -> Self {
        let guard = TEST_WINDOW.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("procedure-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self {
            _guard: guard,
            root,
            context: ServiceContext {
                instance_id: Uuid::new_v4().to_string(),
                actor_sid: "S-1-5-21-1-2-3-4".into(),
            },
        }
    }

    fn call(&self, request: Value, destination: Option<&Path>) -> Result<Value> {
        run(
            &self.context,
            &self.root,
            serde_json::from_value(request).unwrap(),
            destination,
        )
    }

    fn begin(&self) -> Uuid {
        let response = self
            .call(json!({"action":"begin","items":[item("INS-10")]}), None)
            .unwrap();
        serde_json::from_value(response["id"].clone()).unwrap()
    }

    fn source(&self, id: Uuid, content: Value) -> Result<Value> {
        self.call(
            json!({"action":"content","id":id,"revision":"2","content":content,"held":true}),
            None,
        )
    }

    fn word(&self, id: Uuid, procedure: &str, language: &str, bytes: &[u8]) -> Result<Value> {
        self.call(
            json!({"action":"word","id":id,"procedure_id":procedure,"revision":"2",
            "language":language,"data":STANDARD.encode(bytes)}),
            None,
        )
    }

    fn media(&self, id: Uuid, reference: &Value, bytes: &[u8]) -> Result<Value> {
        self.call(
            json!({"action":"media","id":id,"procedure_id":"INS-10","revision":"2",
            "mime":reference["mime"],"sha256":reference["sha256"],"data":STANDARD.encode(bytes)}),
            None,
        )
    }

    fn complete(&self) -> Uuid {
        let id = self.begin();
        self.source(id, source("INS-10")).unwrap();
        self.word(id, "INS-10", "en", &docx()).unwrap();
        id
    }

    fn finish(&self, id: Uuid, path: &Path) -> Result<Value> {
        self.call(json!({"action":"choose","id":id}), Some(path))?;
        self.call(json!({"action":"finish","id":id}), None)
    }

    fn empty(&self) {
        assert_eq!(fs::read_dir(&self.root).unwrap().count(), 0);
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if active
            .as_ref()
            .is_some_and(|session| session.root == self.root)
        {
            *active = None;
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn item(id: &str) -> Value {
    json!({"procedure_id":id,"revision":"2","languages":["en"]})
}

fn step() -> Value {
    json!({"title":"Check","instruction":"Fit the guard","expected":"Guard is closed"})
}

fn source(id: &str) -> Value {
    json!({"procedure_id":id,"language":"en","title":"Guards","station":"Assembly",
        "requires_reverification":false,"revision_note":"Revised","steps":[step()]})
}

fn picture(format: ImageFormat) -> Vec<u8> {
    let mut output = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(2, 1)
        .write_to(&mut output, format)
        .unwrap();
    output.into_inner()
}

fn reference(mime: &str, bytes: &[u8]) -> Value {
    let mut data = json!({"mime":mime,"sha256":format!("{:x}", Sha256::digest(bytes)),
        "size":bytes.len(),"alt":"Guard","role":"show"});
    if mime.starts_with("video/") {
        data["duration_ms"] = json!(500);
    }
    data
}

fn docx() -> Vec<u8> {
    word_copy("INS-10", "en")
}

fn word_copy(procedure: &str, language: &str) -> Vec<u8> {
    document_package(&format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
         <w:body><w:p><w:r><w:t>{procedure} {language} test</w:t></w:r></w:p></w:body>
         </w:document>"#,
    ))
}

fn document_package(document: &str) -> Vec<u8> {
    let mut package = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, xml) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
            <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
            <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
            </Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
                </Relationships>"#,
        ),
        ("word/document.xml", document),
    ] {
        let method = if name == "word/document.xml" {
            zip::CompressionMethod::Stored // Let the corrupt-CRC fixture flip a literal byte.
        } else {
            zip::CompressionMethod::Deflated
        };
        let options = SimpleFileOptions::default().compression_method(method);
        package.start_file(name, options).unwrap();
        package.write_all(xml.as_bytes()).unwrap();
    }
    package.finish().unwrap().into_inner()
}

fn member(archive: &mut ZipArchive<File>, name: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    bytes
}

// Same minimal half-second container records as the service's clip validation fixtures.
fn mp4() -> Vec<u8> {
    fn atom(tag: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        [
            ((payload.len() + 8) as u32).to_be_bytes().as_slice(),
            tag,
            payload,
        ]
        .concat()
    }
    let header = atom(
        b"mvhd",
        &[
            &[0u8; 12][..],
            &1000_u32.to_be_bytes(),
            &500_u32.to_be_bytes(),
        ]
        .concat(),
    );
    let handler = atom(b"hdlr", b"\0\0\0\0\0\0\0\0vide");
    let track = atom(b"trak", &atom(b"mdia", &handler));
    [
        atom(b"ftyp", b"mp42"),
        atom(b"moov", &[header, track].concat()),
        atom(b"mdat", b"test data"),
    ]
    .concat()
}

fn webm() -> Vec<u8> {
    fn element(tag: &[u8], payload: &[u8]) -> Vec<u8> {
        [tag, &[128 + payload.len() as u8], payload].concat()
    }
    let header = element(b"\x1a\x45\xdf\xa3", &element(b"\x42\x82", b"webm"));
    let info = element(
        b"\x15\x49\xa9\x66",
        &element(b"\x44\x89", &500_f64.to_be_bytes()),
    );
    let tracks = element(
        b"\x16\x54\xae\x6b",
        &element(b"\xae", &element(b"\x83", &[1])),
    );
    let cluster = element(b"\x1f\x43\xb6\x75", b"test data");
    [
        header,
        element(b"\x18\x53\x80\x67", &[info, tracks, cluster].concat()),
    ]
    .concat()
}

#[test]
fn complete_archive_preserves_both_sources_all_languages_and_unique_original_media() {
    let window = Window::new();
    let mut first = item("INS-10");
    first["languages"] = json!(["en", "es-MX"]);
    let response = window
        .call(
            json!({"action":"begin","items":[first,item("SET.2")]}),
            None,
        )
        .unwrap();
    let id = serde_json::from_value(response["id"].clone()).unwrap();
    let files = [
        ("image/png", "png", picture(ImageFormat::Png)),
        ("image/jpeg", "jpg", picture(ImageFormat::Jpeg)),
        ("video/mp4", "mp4", mp4()),
        ("video/webm", "webm", webm()),
    ];
    let mut media = files
        .iter()
        .map(|(mime, _, bytes)| reference(mime, bytes))
        .collect::<Vec<_>>();
    media.push(media[0].clone());
    media[4]["role"] = json!("good");
    let mut content = source("INS-10");
    content["steps"][0]["media"] = json!(media);
    content["steps"][0]["photo"] =
        json!({"mime":"image/jpeg","alt":"Closed guard","data":STANDARD.encode(&files[1].2)});
    content["translations"] = json!([{"language":"es-MX","title":"Protecciones","steps":[{
        "title":"Revisar","instruction":"Coloque el protector","expected":"Cerrado",
        "captions":["Uno","Dos","Tres","Cuatro","Cinco","Seis"]}]}]);
    assert_eq!(window.source(id, content.clone()), Ok(json!({"ok":true})));
    window.source(id, source("SET.2")).unwrap();
    for (value, (_, _, bytes)) in media.iter().zip(&files) {
        window.media(id, value, bytes).unwrap();
    }
    for (procedure, language) in [("INS-10", "es-MX"), ("SET.2", "en"), ("INS-10", "en")] {
        window
            .word(id, procedure, language, &word_copy(procedure, language))
            .unwrap();
    }
    let destination = window.root.join("Procedures — December.ZIP");
    assert_eq!(window.finish(id, &destination), Ok(json!({"saved":true})));
    assert_eq!(fs::read_dir(&window.root).unwrap().count(), 1);
    let mut zip = ZipArchive::new(File::open(destination).unwrap()).unwrap();
    assert_eq!(zip.len(), 10);
    let index: Value = serde_json::from_slice(&member(&mut zip, "index.json")).unwrap();
    let first = &index["procedures"][0];
    assert_eq!(first["procedure_id"], "INS-10");
    assert_eq!(first["held"], true);
    assert_eq!(first["station"], "Assembly");
    assert_eq!(first["revision"], "2");
    assert_eq!(first["languages"], json!(["en", "es-MX"]));
    for (p, original) in [(first, content), (&index["procedures"][1], source("SET.2"))] {
        let restored: Value =
            serde_json::from_slice(&member(&mut zip, p["source"].as_str().unwrap())).unwrap();
        assert_eq!(restored, original);
        for language in p["languages"].as_array().unwrap() {
            let path = p["word"][language.as_str().unwrap()].as_str().unwrap();
            assert_eq!(
                member(&mut zip, path),
                word_copy(
                    p["procedure_id"].as_str().unwrap(),
                    language.as_str().unwrap()
                )
            );
        }
    }
    for (value, (_, ext, bytes)) in media.iter().zip(&files) {
        let digest = value["sha256"].as_str().unwrap();
        let name = format!("procedures/INS-10/rev-2/media/{digest}.{ext}");
        assert_eq!(first["media"][digest]["file"], name);
        assert_eq!(&member(&mut zip, &name), bytes);
    }
}

#[test]
fn commands_reject_webview_paths_unsafe_components_and_invalid_plans() {
    let window = Window::new();
    let id = Uuid::new_v4();
    for command in [
        json!({"action":"finish","id":id,"path":"bad.zip"}),
        json!({"action":"choose","id":id,"path":"bad.zip"}),
        json!({"action":"begin","items":[item("AA")],"root":"bad"}),
        json!({"action":"cancel","id":"invalid"}),
        json!({"action":"begin","items":[{"procedure_id":"AA","languages":["en"],"revision":1}]}),
    ] {
        assert!(serde_json::from_value::<Command>(command).is_err());
    }
    for name in [
        "", "../A", "C:\\TMP", "AB/CD", "AA:BB", "A.", "LPT1.PDF", "NUL", "CON", "small", "Å",
    ] {
        assert!(window
            .call(json!({"action":"begin","items":[item(name)]}), None)
            .is_err());
    }
    for revision in ["-1", "0", "01", "1.1", "9999999999999999999"] {
        let mut invalid = item("OK");
        invalid["revision"] = json!(revision);
        assert!(window
            .call(json!({"action":"begin","items":[invalid]}), None)
            .is_err());
    }
    for languages in [
        json!([]),
        json!(["en", "en"]),
        json!(["es-mx"]),
        json!(["../fr"]),
        json!(["EN"]),
    ] {
        let mut invalid = item("OK");
        invalid["languages"] = languages;
        assert!(window
            .call(json!({"action":"begin","items":[invalid]}), None)
            .is_err());
    }
    assert!(window
        .call(
            json!({"action":"begin","items":[item("OK"),item("OK")]}),
            None
        )
        .is_err());
    assert!(window
        .call(json!({"action":"begin","items":[]}), None)
        .is_err());
    window.empty();
}

#[test]
fn session_is_exclusive_and_cannot_move_between_owners_or_directories() {
    let window = Window::new();
    let id = window.begin();
    let scratch = fs::read_dir(&window.root)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert!(File::open(scratch).is_err());
    assert!(window
        .call(json!({"action":"begin","items":[item("OTHER")]}), None)
        .is_err());
    for (context, root, wrong_id) in [
        (
            ServiceContext {
                actor_sid: "other".into(),
                ..window.context.clone()
            },
            window.root.clone(),
            id,
        ),
        (
            ServiceContext {
                instance_id: "other".into(),
                ..window.context.clone()
            },
            window.root.clone(),
            id,
        ),
        (window.context.clone(), window.root.join("elsewhere"), id),
        (window.context.clone(), window.root.clone(), Uuid::new_v4()),
    ] {
        assert_eq!(
            run(&context, &root, Command::Cancel { id: wrong_id }, None),
            Err(MISSING)
        );
    }
    assert_eq!(
        window.call(json!({"action":"cancel","id":id}), None),
        Ok(json!({"saved":false}))
    );
    window.empty();
    let id = window.begin();
    assert_eq!(
        window.call(json!({"action":"choose","id":id}), None),
        Ok(json!({"chosen":false}))
    );
    window.empty();
    let id = window.complete();
    assert_eq!(
        window.call(json!({"action":"finish","id":id}), None),
        Err(INVALID)
    );
    window.empty();
    let id = window.complete();
    let path = window.root.join("discarded-after-hold.zip");
    assert_eq!(
        window.call(json!({"action":"choose","id":id}), Some(&path)),
        Ok(json!({"chosen":true}))
    );
    assert!(!path.exists());
    window
        .call(json!({"action":"cancel","id":id}), None)
        .unwrap();
    window.empty();
    let old = window.begin();
    ACTIVE.lock().unwrap().as_mut().unwrap().expires = Instant::now();
    assert_eq!(
        window.call(json!({"action":"cancel","id":old}), None),
        Err(MISSING)
    );
    window.empty();
}

#[test]
fn missing_duplicate_or_mismatched_payloads_discard_the_batch() {
    let window = Window::new();
    let destination = window.root.join("must-not-exist.zip");
    assert_eq!(window.finish(window.begin(), &destination), Err(INCOMPLETE));
    let id = window.begin();
    window.source(id, source("INS-10")).unwrap();
    assert_eq!(window.finish(id, &destination), Err(INCOMPLETE));
    let id = window.begin();
    window.source(id, source("INS-10")).unwrap();
    assert!(window.source(id, source("INS-10")).is_err());
    let id = window.complete();
    assert!(window.word(id, "INS-10", "en", &docx()).is_err());
    assert_eq!(window.finish(id, &destination), Err(MISSING));
    let id = window.begin();
    assert!(window.source(id, source("OTHER")).is_err());
    let id = window.begin();
    let mut content = source("INS-10");
    content["language"] = json!("fr");
    assert!(window.source(id, content).is_err());
    for (procedure, language) in [("OTHER", "en"), ("INS-10", "de")] {
        let id = window.begin();
        window.source(id, source("INS-10")).unwrap();
        assert!(window.word(id, procedure, language, &docx()).is_err());
    }
    let id = window.begin();
    assert!(window.call(json!({"action":"content","id":id,"revision":"1","content":source("INS-10"),"held":false}),None).is_err());
    window.empty();
}

#[test]
fn bad_or_missing_media_and_corrupt_documents_never_publish() {
    let window = Window::new();
    let bytes = picture(ImageFormat::Png);
    let photo = reference("image/png", &bytes);
    let mut content = source("INS-10");
    content["steps"][0]["media"] = json!([photo]);
    let id = window.begin();
    window.source(id, content.clone()).unwrap();
    window.word(id, "INS-10", "en", &docx()).unwrap();
    assert_eq!(
        window.finish(id, &window.root.join("missing.zip")),
        Err(INCOMPLETE)
    );
    let id = window.begin();
    window.source(id, content.clone()).unwrap();
    window.media(id, &photo, &bytes).unwrap();
    assert!(window.media(id, &photo, &bytes).is_err());
    let id = window.begin();
    window.source(id, content.clone()).unwrap();
    assert!(window.media(id, &photo, &vec![0; bytes.len()]).is_err());
    for (name, value) in [
        ("sha256", json!("../../clip")),
        ("mime", json!("image/svg+xml")),
        ("size", json!(120_001)),
        ("duration_ms", json!(12)),
    ] {
        let mut bad = content.clone();
        bad["steps"][0]["media"][0][name] = value;
        assert!(window.source(window.begin(), bad).is_err());
    }
    let mut bad = content.clone();
    bad["steps"][0]["media"] = json!([photo, photo]);
    bad["steps"][0]["media"][1]["size"] = json!(7);
    assert!(window.source(window.begin(), bad).is_err());
    let mut bad = source("INS-10");
    bad["steps"][0]["photo"] = json!({"mime":"image/png","alt":"Invalid","data":"AQID"});
    assert!(window.source(window.begin(), bad).is_err());
    for mime in ["image/jpeg", "video/mp4", "video/webm"] {
        let id = window.begin();
        let invalid = reference(mime, &bytes);
        let mut bad = source("INS-10");
        bad["steps"][0]["media"] = json!([invalid]);
        window.source(id, bad).unwrap();
        assert!(window.media(id, &invalid, &bytes).is_err());
    }
    let mut broken = docx();
    let pos = broken
        .windows(4)
        .position(|chunk| chunk == b"test")
        .unwrap();
    broken[pos] = b'b';
    for invalid in [
        broken,
        vec![0, 1, 2],
        document_package("<document><body/>"),
        document_package("<document/>"),
        document_package("<!DOCTYPE d><document><body/></document>"),
    ] {
        let id = window.begin();
        window.source(id, source("INS-10")).unwrap();
        assert!(window.word(id, "INS-10", "en", &invalid).is_err());
    }
    window.empty();
}

#[test]
fn save_rejects_existing_paths_streams_and_unsupported_extensions() {
    let window = Window::new();
    for bad in [
        "different.docx",
        "archive.zip:other.zip",
        "NUL.zip",
        "parent/../escape.zip",
        "missing/folder.zip",
    ] {
        assert!(window
            .finish(window.complete(), &window.root.join(bad))
            .is_err());
        window.empty();
    }
    let previous = window.root.join("important.zip");
    fs::write(&previous, b"original").unwrap();
    assert!(window.finish(window.complete(), &previous).is_err());
    assert_eq!(fs::read(previous).unwrap(), b"original");
    assert_eq!(fs::read_dir(&window.root).unwrap().count(), 1);
}

#[test]
fn limits_apply_before_transferring_the_next_file() {
    let window = Window::new();
    let items = (0..=MAX_PROCEDURES)
        .map(|_| Item {
            procedure_id: String::new(),
            revision: String::new(),
            languages: Vec::new(),
        })
        .collect();
    assert_eq!(
        run(
            &window.context,
            &window.root,
            Command::Begin { items },
            None
        ),
        Err(LIMIT)
    );
    let id = window.begin();
    ACTIVE.lock().unwrap().as_mut().unwrap().file_count = MAX_FILES;
    let mut content = source("INS-10");
    let mut clip = reference("video/mp4", b"clip");
    clip["size"] = json!(8 * 1024 * 1024);
    content["steps"][0]["media"] = json!([clip]);
    assert_eq!(window.source(id, content.clone()), Err(LIMIT));
    // Count each reference against the service's per-procedure limit, even
    // when the actual clip will only be stored once.
    content["steps"][0]["media"] = json!([clip, clip, clip, clip]);
    assert!(window.source(window.begin(), content).is_err());
    window.empty();
}
