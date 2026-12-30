use super::*;

const PDF: &str = "application/pdf";
const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SAMPLE: &[u8] = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";

fn marked(bytes: &[u8]) -> Value {
    let mut content = source("INS-10");
    content["steps"][0]["document_source"] = json!({
        "manual":true,"code":"GUIDE-4","revision":"17","page":1,
        "sha256":format!("{:x}",Sha256::digest(bytes))
    });
    content
}

fn original(id: Uuid, mime: &str, bytes: &[u8]) -> Value {
    json!({"action":"manual","id":id,"procedure_id":"INS-10","revision":"2",
        "mime":mime,"sha256":format!("{:x}",Sha256::digest(bytes)),"data":STANDARD.encode(bytes)})
}

#[test]
fn marked_text_only_step_preserves_exact_pdf_or_docx_and_both_revision_numbers() {
    let window = Window::new();
    for (mime, ext, bytes) in [(PDF, "pdf", SAMPLE.to_vec()), (DOCX, "docx", docx())] {
        let id = window.begin();
        let source = marked(&bytes);
        window.source(id, source.clone()).unwrap();
        window.call(original(id, mime, &bytes), None).unwrap();
        window.word(id, "INS-10", "en", &docx()).unwrap();
        let destination = window.root.join(format!("{ext}-manual.zip"));
        window.finish(id, &destination).unwrap();
        let mut zip = ZipArchive::new(File::open(destination).unwrap()).unwrap();
        assert_eq!(zip.len(), 4);
        let index: Value = serde_json::from_slice(&member(&mut zip, "index.json")).unwrap();
        let entry = &index["procedures"][0];
        let file = format!("procedures/INS-10/rev-2/manual.{ext}");
        assert_eq!(entry["revision"], "2");
        assert_eq!(
            entry["manual"],
            json!({"code":"GUIDE-4","revision":"17","mime":mime,
            "file":file,"size":bytes.len(),"sha256":source["steps"][0]["document_source"]["sha256"]})
        );
        assert_eq!(member(&mut zip, &file), bytes);
        assert_eq!(
            serde_json::from_slice::<Value>(&member(&mut zip, entry["source"].as_str().unwrap()))
                .unwrap(),
            source
        );
    }
}

#[test]
fn an_ordinary_citation_cannot_attach_a_manual_and_keeps_legacy_index_shape() {
    let window = Window::new();
    let mut citation = marked(SAMPLE);
    citation["steps"][0]["document_source"]
        .as_object_mut()
        .unwrap()
        .remove("manual");
    let id = window.begin();
    window.source(id, citation.clone()).unwrap();
    assert!(window.call(original(id, PDF, SAMPLE), None).is_err());
    window.empty();
    let id = window.begin();
    window.source(id, citation).unwrap();
    window.word(id, "INS-10", "en", &docx()).unwrap();
    let path = window.root.join("ordinary.zip");
    window.finish(id, &path).unwrap();
    let mut zip = ZipArchive::new(File::open(path).unwrap()).unwrap();
    let index: Value = serde_json::from_slice(&member(&mut zip, "index.json")).unwrap();
    assert!(index["procedures"][0].get("manual").is_none());
}

#[test]
fn reject_missing_duplicate_or_mismatched_controlled_original_and_cancel_the_batch() {
    let window = Window::new();
    let id = window.begin();
    window.source(id, marked(SAMPLE)).unwrap();
    window.word(id, "INS-10", "en", &docx()).unwrap();
    assert_eq!(
        window.finish(id, &window.root.join("missing.zip")),
        Err(INCOMPLETE)
    );
    window.empty();
    let id = window.begin();
    window.source(id, marked(SAMPLE)).unwrap();
    let request = original(id, PDF, SAMPLE);
    window.call(request.clone(), None).unwrap();
    assert!(window.call(request, None).is_err());
    window.empty();
    for (field, value) in [
        ("sha256", json!("a".repeat(64))),
        ("data", json!(STANDARD.encode(b"%PDF-1.4\nWrong\n%%EOF"))),
        ("data", json!("AAAA@")),
        ("mime", json!(DOCX)),
        ("mime", json!("text/html")),
        ("procedure_id", json!("OTHER")),
        ("revision", json!("17")),
    ] {
        let id = window.begin();
        window.source(id, marked(SAMPLE)).unwrap();
        let mut request = original(id, PDF, SAMPLE);
        request[field] = value;
        assert!(window.call(request, None).is_err());
        window.empty();
    }
    let mut path = original(Uuid::new_v4(), PDF, SAMPLE);
    path["filename"] = json!("override.pdf");
    assert!(serde_json::from_value::<Command>(path).is_err());
}

#[test]
fn marker_and_digest_are_validated_before_allocating_a_slot() {
    let window = Window::new();
    for (key, value) in [
        ("page", json!(2)),
        ("revision", json!("01")),
        ("sha256", json!("F".repeat(64))),
        ("code", json!("../OTHER")),
        ("manual", json!("true")),
    ] {
        let mut content = marked(SAMPLE);
        content["steps"][0]["document_source"][key] = value;
        assert!(window.source(window.begin(), content).is_err());
        window.empty();
    }
    let mut mixed = marked(SAMPLE);
    mixed["steps"].as_array_mut().unwrap().push(step());
    assert!(window.source(window.begin(), mixed).is_err());
    let id = window.begin();
    ACTIVE.lock().unwrap().as_mut().unwrap().file_count = MAX_FILES;
    assert_eq!(window.source(id, marked(SAMPLE)), Err(LIMIT));
    window.empty();
}

#[test]
fn an_exact_digest_does_not_admit_a_mislabeled_or_damaged_original() {
    let window = Window::new();
    for (mime, bytes) in [
        (PDF, b"%PDF-1.7\ntruncated".to_vec()),
        (PDF, docx()),
        (DOCX, b"PK\x03\x04".to_vec()),
        (DOCX, document_package("<not-a-document/>")),
    ] {
        let id = window.begin();
        window.source(id, marked(&bytes)).unwrap();
        assert!(window.call(original(id, mime, &bytes), None).is_err());
        window.empty();
    }
}

#[test]
fn original_is_bound_to_the_session_identity_and_requires_prior_source() {
    let window = Window::new();
    let early = window.begin();
    assert!(window.call(original(early, PDF, SAMPLE), None).is_err());
    window.empty();
    let id = window.begin();
    window.source(id, marked(SAMPLE)).unwrap();
    let wrong = ServiceContext {
        actor_sid: "S-1-5-21-1-2-3-5".into(),
        ..window.context.clone()
    };
    let command = serde_json::from_value(original(id, PDF, SAMPLE)).unwrap();
    assert_eq!(run(&wrong, &window.root, command, None), Err(MISSING));
    assert_eq!(
        window.call(original(early, PDF, SAMPLE), None),
        Err(MISSING)
    );
    window.call(original(id, PDF, SAMPLE), None).unwrap();
    window
        .call(json!({"action":"cancel","id":id}), None)
        .unwrap();
    window.empty();
}

#[test]
fn controlled_original_limit_applies_to_decoded_bytes_even_with_identical_encoded_length() {
    let window = Window::new();
    let size = 8 * 1024 * 1024;
    // One extra byte consumes the last padding character without growing the encoded string.
    let mut bytes = vec![b' '; size + 1];
    bytes[..SAMPLE.len()].copy_from_slice(SAMPLE);
    let id = window.begin();
    window.source(id, marked(&bytes)).unwrap();
    let data = STANDARD.encode(&bytes);
    assert_eq!(data.len(), size.div_ceil(3) * 4);
    let command = Command::Manual {
        id,
        procedure_id: "INS-10".into(),
        revision: "2".into(),
        sha256: format!("{:x}", Sha256::digest(&bytes)),
        mime: PDF.into(),
        data,
    };
    assert!(run(&window.context, &window.root, command, None).is_err());
    window.empty();
}

#[test]
fn a_translation_cannot_add_a_manual_to_a_regular_procedure() {
    let window = Window::new();
    let result = window
        .call(
            json!({"action":"begin","items":[{
                "procedure_id":"INS-10","revision":"2","languages":["en","es"]
            }]}),
            None,
        )
        .unwrap();
    let id = serde_json::from_value(result["id"].clone()).unwrap();
    let mut content = source("INS-10");
    content["translations"] =
        json!([{"language":"es","title":"Guía","steps":marked(SAMPLE)["steps"]}]);
    assert!(window.source(id, content).is_err());
    window.empty();
}
