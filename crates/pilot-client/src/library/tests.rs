use super::*;
use serde_json::Value;
use std::collections::BTreeMap;

struct Fixture {
    root: PathBuf,
    instance: Uuid,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pcmrp-drawing-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self {
            root,
            instance: Uuid::new_v4(),
        }
    }
    fn store(&self) -> DrawingStore {
        DrawingStore::new(&self.root, self.instance).unwrap()
    }
    fn select(&self, bytes: &[u8]) -> DrawingSelection {
        DrawingSelection {
            context: DrawingContext {
                instance_id: self.instance.to_string(),
                actor_sid: "S-1-5-21-1-2-3-1001".into(),
            },
            resource_id: Uuid::new_v4().to_string(),
            generation_id: "a".repeat(64),
            item_id: "opaque-item".into(),
            sha256: format!("{:x}", Sha256::digest(bytes)),
            byte_length: bytes.len() as u64,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        assert_eq!(self.root.parent(), Some(std::env::temp_dir().as_path()));
        assert!(self
            .root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("pcmrp-drawing-test-"));
        fs::remove_dir_all(&self.root).unwrap();
    }
}
fn content(selected: &DrawingSelection, bytes: &[u8], offset: u64) -> Value {
    let end = (offset + CHUNK).min(bytes.len() as u64);
    json!({"contract":"companion-v1","context":selected.context,"resource_id":selected.resource_id,
        "generation_id":selected.generation_id,"item_id":selected.item_id,"sha256":selected.sha256,
        "byte_length":selected.byte_length,"offset":offset,
        "next_offset":(end < bytes.len() as u64).then_some(end),
        "data_base64":STANDARD.encode(&bytes[offset as usize..end as usize])})
}
fn reply(value: Value) -> Reply {
    Reply {
        status: 200,
        headers: BTreeMap::new(),
        body_base64: STANDARD.encode(value.to_string()),
    }
}
fn requested_offset(request: &Request, selected: &DrawingSelection) -> u64 {
    request.validate_for(crate::Surface::Companion).unwrap();
    assert_eq!(request.path, "/library/content");
    let body: Value = serde_json::from_str(&request.body).unwrap();
    assert_eq!(body["generation_id"], selected.generation_id);
    assert_eq!(body["sha256"], selected.sha256);
    assert_eq!(body.as_object().unwrap().len(), 5);
    body["offset"].as_u64().unwrap()
}

#[test]
fn copy_review_is_scoped_and_rejects_unverified_manifests() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = b"%PDF-1.4 synthetic";
    let selected = fixture.select(bytes);
    let mut other_actor = selected.clone();
    other_actor.context.actor_sid = "S-1-5-21-1-2-3-1002".into();
    let other_library = fixture.select(bytes);
    for item in [&selected, &other_actor, &other_library] {
        store
            .retain_with(item, |_| Ok(reply(content(item, bytes, 0))))
            .unwrap();
    }
    fs::create_dir(store.root.join("pending-incomplete")).unwrap();
    let status = |request: Request| {
        request.validate_for(crate::Surface::Companion).unwrap();
        assert_eq!(request.path, "/library/status");
        assert_eq!(request.body, "{}");
        Ok(reply(json!({
            "contract":"companion-v1", "context":selected.context, "configured":true,
            "resource_id":selected.resource_id, "generation_id":"c".repeat(64)
        })))
    };
    assert_eq!(
        store.copies_with(&selected.context, status).unwrap(),
        vec![selected.clone()]
    );
    assert_eq!(
        store.copies_with(&other_actor.context, status),
        Err("Shared drawing access unavailable")
    );
    assert_eq!(
        store.copies_with(&selected.context, |request| {
            let mut denied = status(request)?;
            denied.status = 403;
            Ok(denied)
        }),
        Err("Shared drawing access unavailable")
    );
    let folder = store.root.join(selected.key().unwrap());
    fs::write(folder.join("drawing.pdf"), b"replaced").unwrap();
    assert!(store.available(&selected).is_err());
    fs::rename(folder, store.root.join("0".repeat(64))).unwrap();
    assert!(store.copies_with(&selected.context, status).is_err());
}

#[test]
fn preview_verifies_bytes_without_consuming_offline_slots() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = b"%PDF-1.4 testing";
    let selected = fixture.select(bytes);
    let fetch = |request: Request| {
        Ok(reply(content(
            &selected,
            bytes,
            requested_offset(&request, &selected),
        )))
    };
    assert_eq!(
        store.preview_with(&selected, true, fetch).unwrap(),
        (STANDARD.encode(bytes), false)
    );
    assert!(!store.available(&selected).unwrap());
    assert!(store
        .preview_with(&selected, false, |_| panic!(
            "Offline preview contacted the server"
        ))
        .is_err());
    let mut changed = selected.clone();
    changed.sha256 = "1".repeat(64);
    assert!(store
        .preview_with(&changed, true, |_| Ok(reply(content(&changed, bytes, 0))))
        .is_err());
    store.retain_with(&selected, fetch).unwrap();
    assert_eq!(
        store
            .preview_with(&selected, false, |_| panic!(
                "Retained original fetched again"
            ))
            .unwrap(),
        (STANDARD.encode(bytes), true)
    );
}

#[test]
fn original_bytes_survive_multiple_chunks_restart_and_both_handoffs() {
    let fixture = Fixture::new();
    let bytes = vec![42; CHUNK as usize + 37];
    let selected = fixture.select(&bytes);
    let mut offsets = Vec::new();
    fixture
        .store()
        .retain_with(&selected, |request| {
            let offset = requested_offset(&request, &selected);
            offsets.push(offset);
            Ok(reply(content(&selected, &bytes, offset)))
        })
        .unwrap();
    assert_eq!(offsets, [0, CHUNK]);
    let store = fixture.store();
    assert!(store.available(&selected).unwrap());
    store
        .retain_with(&selected, |_| {
            panic!("Verified copy needs no new network read")
        })
        .unwrap();
    store
        .open_with(&selected, false, |path| {
            assert_eq!(
                path,
                fs::canonicalize(store.root.join(selected.key().unwrap()).join("drawing.pdf"))
                    .unwrap()
            );
            assert_eq!(fs::read(path).unwrap(), bytes);
            assert!(fs::rename(
                path.parent().unwrap(),
                path.parent().unwrap().with_extension("moved")
            )
            .is_err());
            assert!(fs::write(path, b"changed").is_err());
            assert!(fs::remove_file(path).is_err());
            Ok(())
        })
        .unwrap();
    store
        .open_with(&selected, true, |path| {
            // Shell consumers outside a virtualized process need the physical
            // location, rather than that process's AppData alias.
            assert_eq!(
                path,
                fs::canonicalize(store.root.join(selected.key().unwrap())).unwrap()
            );
            assert_eq!(fs::read(path.join("drawing.pdf")).unwrap(), bytes);
            assert!(fs::rename(path, path.with_extension("moved")).is_err());
            assert!(fs::write(path.join("drawing.pdf"), b"changed").is_err());
            assert!(fs::remove_file(path.join("drawing.pdf")).is_err());
            Ok(())
        })
        .unwrap();
    for field in [
        "context",
        "generation_id",
        "item_id",
        "resource_id",
        "sha256",
        "byte_length",
    ] {
        let mut value = serde_json::to_value(&selected).unwrap();
        match field {
            "context" => value[field]["actor_sid"] = json!("S-1-5-21-1-2-3-1002"),
            "resource_id" => value[field] = json!(Uuid::new_v4().to_string()),
            "byte_length" => value[field] = json!(bytes.len() + 1),
            "item_id" => value[field] = json!("another-item"),
            _ => value[field] = json!("b".repeat(64)),
        }
        let other = serde_json::from_value(value).unwrap();
        assert!(!store.available(&other).unwrap(), "{field}");
    }
}

#[test]
fn interrupted_download_keeps_partial_evidence_invisible_and_never_retries() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = vec![23; CHUNK as usize + 1];
    let selected = fixture.select(&bytes);
    let mut calls = 0;
    assert!(store
        .retain_with(&selected, |request| {
            calls += 1;
            let offset = requested_offset(&request, &selected);
            if offset != 0 {
                return Err("Disconnected");
            }
            Ok(reply(content(&selected, &bytes, offset)))
        })
        .is_err());
    assert_eq!(calls, 2);
    assert!(!store.available(&selected).unwrap());
    assert!(store
        .open_with(&selected, true, |_| panic!("No incomplete folder handoff"))
        .is_err());
    let pending: Vec<_> = fs::read_dir(&store.root)
        .unwrap()
        .map(|x| x.unwrap().path())
        .filter(|x| {
            x.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("pending-")
        })
        .collect();
    assert_eq!(pending.len(), 1);
    assert_eq!(
        fs::metadata(pending[0].join("drawing.pdf")).unwrap().len(),
        CHUNK
    );
    assert!(!pending[0].join("manifest.json").exists());
    // A later explicit request is a fresh complete transfer, preserving failure.
    store
        .retain_with(&selected, |request| {
            Ok(reply(content(
                &selected,
                &bytes,
                requested_offset(&request, &selected),
            )))
        })
        .unwrap();
    assert!(pending[0].exists());
}

#[test]
fn changed_context_identity_lengths_continuations_and_bytes_never_publish() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = b"original PDF bytes admitted by the service";
    let selected = fixture.select(bytes);
    let good = content(&selected, bytes, 0);
    let changes = [
        ("contract", json!("other")),
        ("resource_id", json!(Uuid::new_v4())),
        ("generation_id", json!("b".repeat(64))),
        ("item_id", json!("changed")),
        ("sha256", json!("0".repeat(64))),
        ("byte_length", json!(bytes.len() + 1)),
        ("offset", json!(CHUNK)),
        ("next_offset", json!(CHUNK)),
        ("data_base64", json!(STANDARD.encode(vec![0; bytes.len()]))),
        (
            "data_base64",
            json!(STANDARD.encode(&bytes[..bytes.len() - 1])),
        ),
        (
            "data_base64",
            json!("?".repeat(bytes.len().div_ceil(3) * 4)),
        ),
        (
            "context",
            json!({"instance_id":fixture.instance,"actor_sid":"S-1-5-21-1-2-3-1002"}),
        ),
        (
            "context",
            json!({"instance_id":Uuid::new_v4(),"actor_sid":selected.context.actor_sid}),
        ),
        ("unexpected", json!(true)),
    ];
    for (field, changed) in changes {
        let mut value = good.clone();
        value[field] = changed;
        let mut calls = 0;
        assert!(
            store
                .retain_with(&selected, |_| {
                    calls += 1;
                    Ok(reply(value.clone()))
                })
                .is_err(),
            "{field}"
        );
        assert_eq!(calls, 1);
        assert!(!store.available(&selected).unwrap(), "{field}");
    }
    for status in [401, 403, 404, 503] {
        assert!(store
            .retain_with(&selected, |_| {
                let mut response = reply(good.clone());
                response.status = status;
                Ok(response)
            })
            .is_err());
        assert!(!store.available(&selected).unwrap());
    }
    let mut missing = good.clone();
    missing.as_object_mut().unwrap().remove("next_offset");
    assert!(store
        .retain_with(&selected, |_| Ok(reply(missing.clone())))
        .is_err());
}

#[test]
fn second_chunk_cannot_change_generation_or_skip_tail() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = vec![7; CHUNK as usize + 1];
    let selected = fixture.select(&bytes);
    for field in ["generation_id", "offset", "next_offset"] {
        assert!(store
            .retain_with(&selected, |request| {
                let offset = requested_offset(&request, &selected);
                let mut value = content(&selected, &bytes, offset);
                if offset != 0 {
                    value[field] = if field == "generation_id" {
                        json!("b".repeat(64))
                    } else {
                        json!(0)
                    };
                }
                Ok(reply(value))
            })
            .is_err());
        assert!(!store.available(&selected).unwrap());
    }
}

#[test]
fn corrupt_local_files_metadata_and_hard_links_cannot_reach_viewer() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let bytes = b"original";
    let selected = fixture.select(bytes);
    store
        .retain_with(&selected, |_| Ok(reply(content(&selected, bytes, 0))))
        .unwrap();
    let folder = store.root.join(selected.key().unwrap());
    let pdf = folder.join("drawing.pdf");
    fs::write(&pdf, b"changed!").unwrap();
    assert!(store
        .open_with(&selected, false, |_| panic!("Changed original"))
        .is_err());
    assert!(store
        .retain_with(&selected, |_| panic!(
            "Never silently repair changed original"
        ))
        .is_err());
    fs::write(&pdf, bytes).unwrap();
    fs::hard_link(&pdf, fixture.root.join("alias.pdf")).unwrap();
    assert!(store.available(&selected).is_err());
    fs::remove_file(fixture.root.join("alias.pdf")).unwrap();
    fs::write(folder.join("manifest.json"), b"{}").unwrap();
    assert!(store.available(&selected).is_err());
}

#[test]
fn unsafe_selection_capacity_and_owned_lock_fail_before_fetch() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let selected = fixture.select(b"original");
    let mut invalid = Vec::new();
    let mut value = selected.clone();
    value.byte_length = LIMIT + 1;
    invalid.push(value);
    let mut value = selected.clone();
    value.byte_length = 0;
    invalid.push(value);
    let mut value = selected.clone();
    value.context.instance_id = Uuid::new_v4().to_string();
    invalid.push(value);
    let mut value = selected.clone();
    value.context.actor_sid = "S-1-5-21-01-2-3-1001".into();
    invalid.push(value);
    let mut value = selected.clone();
    value.item_id = "bad\nitem".into();
    invalid.push(value);
    let mut value = selected.clone();
    value.item_id = "a".repeat(513);
    invalid.push(value);
    let mut value = selected.clone();
    value.generation_id = "../outside".into();
    invalid.push(value);
    let mut value = selected.clone();
    value.resource_id = Uuid::nil().to_string();
    invalid.push(value);
    for value in invalid {
        assert!(store
            .retain_with(&value, |_| panic!("Invalid selection reached network"))
            .is_err());
    }
    let lock = store.lock().unwrap();
    assert!(fixture
        .store()
        .retain_with(&selected, |_| panic!("Concurrent download"))
        .is_err());
    drop(lock);
    for index in 0..64 {
        fs::create_dir(store.root.join(format!("pending-{index}"))).unwrap();
    }
    assert!(store
        .retain_with(&selected, |_| panic!("Full store reached network"))
        .is_err());
}
