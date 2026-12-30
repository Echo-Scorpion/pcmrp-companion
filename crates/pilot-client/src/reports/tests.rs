use super::*;
use serde_json::Value;
use std::collections::BTreeMap;

struct Fixture {
    root: PathBuf,
    instance: Uuid,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("pcmrp-report-original-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self {
            root,
            instance: Uuid::new_v4(),
        }
    }
    fn store(&self) -> ReportStore {
        ReportStore::new(&self.root, self.instance).unwrap()
    }
    fn select(&self, bytes: &[u8]) -> ReportSelection {
        ReportSelection {
            context: ServiceContext {
                instance_id: self.instance.to_string(),
                actor_sid: "S-1-5-21-1-2-3-1001".into(),
            },
            job_id: Uuid::new_v4().simple().to_string(),
            artifact: ReportOriginal {
                version: 1,
                artifact_id: Uuid::new_v4().simple().to_string(),
                sha256: format!("{:x}", Sha256::digest(bytes)),
                byte_length: bytes.len() as u64,
                page_count: 1,
                page_sizes: vec![[612.0, 792.0]],
            },
        }
    }
}
// Keep synthetic cache evidence for independent inspection; no original cleanup.
fn content(selected: &ReportSelection, bytes: &[u8], offset: u64) -> Value {
    let end = (offset + CHUNK).min(bytes.len() as u64);
    json!({"contract":"companion-v1","context":selected.context,"job_id":selected.job_id,
        "artifact_id":selected.artifact.artifact_id,"sha256":selected.artifact.sha256,
        "byte_length":selected.artifact.byte_length,"offset":offset,
        "next_offset":(end<bytes.len() as u64).then_some(end),
        "data_base64":STANDARD.encode(&bytes[offset as usize..end as usize])})
}
fn reply(value: Value) -> Reply {
    Reply {
        status: 200,
        headers: BTreeMap::new(),
        body_base64: STANDARD.encode(value.to_string()),
    }
}
fn job(selected: &ReportSelection) -> Value {
    json!({"contract":"companion-v1","context":selected.context,"job_id":selected.job_id,
        "operation":"generate","generation_id":"a".repeat(64),"policy_revision":"1",
        "business_date":"2026-11-04","state":"completed","state_revision":"3","error":null,
        "table":null,"reviewed":null,"pdf":{"preparation_id":Uuid::new_v4().simple().to_string(),
        "source":{"last_load":null,"is_stale":false,"offline":false},"artifact":selected.artifact}})
}

fn individual_job(combined: &ReportSelection, packet: &ReportSelection) -> Value {
    let mut value = job(combined);
    value.as_object_mut().unwrap().remove("table");
    value["bom"] = Value::Null;
    value["pdf"]["packets"] =
        json!([{"part_number":"UTLN-TEST","qty":3,"has_drawing":false,"artifact":packet.artifact}]);
    value["pdf"]["skipped"] = json!([]);
    value
}

#[test]
fn individual_combined_and_packet_originals_use_isolated_retained_storage() {
    let fixture = Fixture::new();
    let combined = fixture.select(b"combined original");
    let mut packet = fixture.select(b"packet original");
    packet.job_id = combined.job_id.clone();
    let completed = individual_job(&combined, &packet);
    let store = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
    for (selection, bytes) in [
        (&combined, b"combined original".as_slice()),
        (&packet, b"packet original".as_slice()),
    ] {
        store
            .retain_with(selection, |request| {
                request.validate_for(crate::Surface::Companion).unwrap();
                if request.path == "/work-orders/job-status" {
                    return Ok(reply(completed.clone()));
                }
                assert_eq!(request.path, "/work-orders/pdf-content");
                assert!(request.is_original_content());
                assert!(!request.is_report_content());
                Ok(reply(content(selection, bytes, 0)))
            })
            .unwrap();
        assert!(store.available(selection).unwrap());
        assert!(!fixture.store().available(selection).unwrap());
        let reopened = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
        reopened
            .retain_with(selection, |_| {
                panic!("Retained original unexpectedly downloaded again")
            })
            .unwrap();
        let saved = fixture
            .root
            .join(format!("{}.pdf", selection.artifact.artifact_id));
        reopened.save(selection, &saved).unwrap();
        assert_eq!(fs::read(saved).unwrap(), bytes);
        reopened
            .open_with(selection, |path| {
                assert_eq!(fs::read(path).unwrap(), bytes);
                Ok(())
            })
            .unwrap();
    }
}

#[test]
fn individual_original_rejects_other_kind_nonmember_or_changed_packet_group_before_content() {
    let fixture = Fixture::new();
    let combined = fixture.select(b"combined");
    let mut packet = fixture.select(b"packet");
    packet.job_id = combined.job_id.clone();
    let completed = individual_job(&combined, &packet);
    let mut cases = vec![job(&combined)];
    let mut changed = completed.clone();
    changed["pdf"]["packets"][0]["artifact"]["page_sizes"][0][0] = json!(999);
    cases.push(changed);
    let mut duplicate = completed.clone();
    duplicate["pdf"]["packets"]
        .as_array_mut()
        .unwrap()
        .push(completed["pdf"]["packets"][0].clone());
    cases.push(duplicate);
    let mut empty = completed.clone();
    empty["pdf"]["packets"] = json!([]);
    cases.push(empty);
    let mut wrong_person = completed.clone();
    wrong_person["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-1002");
    cases.push(wrong_person);
    for value in cases {
        let store = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
        let mut calls = 0;
        assert!(store
            .retain_with(&packet, |request| {
                calls += 1;
                assert_eq!(request.path, "/work-orders/job-status");
                Ok(reply(value.clone()))
            })
            .is_err());
        assert_eq!(calls, 1);
        assert!(!store.available(&packet).unwrap());
    }
    let mut nonmember = fixture.select(b"stranger");
    nonmember.job_id = combined.job_id;
    assert!(ReportStore::new_individual(&fixture.root, fixture.instance)
        .unwrap()
        .retain_with(&nonmember, |_| Ok(reply(completed.clone())))
        .is_err());
}

#[test]
fn individual_group_is_the_authenticated_root_and_exact_packet_order() {
    let fixture = Fixture::new();
    let mut combined = fixture.select(b"combined");
    combined.artifact.page_count = 2;
    combined.artifact.page_sizes.push([612.0, 792.0]);
    let mut first = fixture.select(b"first");
    first.job_id = combined.job_id.clone();
    let mut second = fixture.select(b"second");
    second.job_id = combined.job_id.clone();
    let mut value = individual_job(&combined, &first);
    value["pdf"]["packets"].as_array_mut().unwrap().push(json!({
        "part_number":"COMP-TEST","qty":30,"has_drawing":false,"artifact":second.artifact
    }));
    let store = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
    let mut calls = 0;
    let group = store
        .individual_group_with(&combined, |request| {
            calls += 1;
            assert_eq!(request.path, "/work-orders/job-status");
            Ok(reply(value.clone()))
        })
        .unwrap();
    assert_eq!(calls, 1);
    assert_eq!(group.selection, combined);
    assert_eq!(
        group
            .packets
            .iter()
            .map(|row| (row.part_number.as_str(), row.qty))
            .collect::<Vec<_>>(),
        [("UTLN-TEST", 3), ("COMP-TEST", 30)]
    );
    assert_eq!(group.packets[0].artifact, first.artifact);
    assert_eq!(group.packets[1].artifact, second.artifact);
    assert!(
        store
            .individual_group_with(&first, |_| Ok(reply(value.clone())))
            .is_err(),
        "A member cannot replace the combined group identity"
    );
    value["pdf"]["packets"][1]["artifact"]["byte_length"] = json!(LIMIT);
    let mut large = combined.clone();
    large.artifact.byte_length = LIMIT;
    value["pdf"]["artifact"] = json!(large.artifact);
    assert!(
        store
            .individual_group_with(&large, |_| Ok(reply(value.clone())))
            .is_err(),
        "All originals together must fit the existing backend group byte bound"
    );
}

#[test]
fn individual_group_can_retain_more_than_the_report_cache_capacity_without_eviction() {
    let fixture = Fixture::new();
    let store = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
    for index in 0..64 {
        fs::create_dir(store.root.join(format!("{index:064x}"))).unwrap();
    }
    let selected = fixture.select(b"packet");
    let mut combined = fixture.select(b"combined");
    combined.job_id = selected.job_id.clone();
    let value = individual_job(&combined, &selected);
    store
        .retain_with(&selected, |request| {
            Ok(reply(if request.path == "/work-orders/job-status" {
                value.clone()
            } else {
                content(&selected, b"packet", 0)
            }))
        })
        .unwrap();
    assert!(store.available(&selected).unwrap());
    assert_eq!(fs::read_dir(&store.root).unwrap().count(), 66);
    for index in 64..511 {
        fs::create_dir(store.root.join(format!("{index:064x}"))).unwrap();
    }
    let other = fixture.select(b"another packet");
    assert!(store
        .retain_with(&other, |_| panic!(
            "A full cache must refuse before any request"
        ))
        .is_err());
    assert!(store.available(&selected).unwrap());
}

#[test]
fn individual_group_uses_the_service_character_bound_for_part_identity() {
    let fixture = Fixture::new();
    let combined = fixture.select(b"combined");
    let mut packet = fixture.select(b"packet");
    packet.job_id = combined.job_id.clone();
    let store = ReportStore::new_individual(&fixture.root, fixture.instance).unwrap();
    for part in ["\u{c9}".repeat(200), "UTLN\u{85}TEST".to_owned()] {
        let mut value = individual_job(&combined, &packet);
        value["pdf"]["packets"][0]["part_number"] = json!(part);
        assert!(store
            .individual_group_with(&combined, |_| Ok(reply(value.clone())))
            .is_ok());
    }
    for part in ["\u{c9}".repeat(257), "BAD\nPART".to_owned()] {
        let mut value = individual_job(&combined, &packet);
        value["pdf"]["packets"][0]["part_number"] = json!(part);
        assert!(store
            .individual_group_with(&combined, |_| Ok(reply(value.clone())))
            .is_err());
    }
}

#[test]
fn page_metadata_must_match_the_authenticated_completed_job() {
    let fixture = Fixture::new();
    let bytes = b"original Report";
    let actual = fixture.select(bytes);
    let mut supplied = actual.clone();
    supplied.artifact.page_sizes[0][0] = 999.0;
    let store = fixture.store();
    assert!(
        store
            .retain_with(&supplied, |request| {
                Ok(reply(if request.path == "/reports/job-status" {
                    job(&actual)
                } else {
                    content(&actual, bytes, offset(&request, &actual))
                }))
            })
            .is_err(),
        "Caller-supplied page metadata was adopted without an authenticated receipt"
    );
    assert!(!store.available(&supplied).unwrap());
}
fn offset(request: &Request, selected: &ReportSelection) -> u64 {
    request.validate_for(crate::Surface::Companion).unwrap();
    assert!(request.is_report_content());
    let body: Value = serde_json::from_str(&request.body).unwrap();
    assert_eq!(body["job_id"], selected.job_id);
    assert_eq!(body["artifact_id"], selected.artifact.artifact_id);
    assert_eq!(body["sha256"], selected.artifact.sha256);
    assert_eq!(body.as_object().unwrap().len(), 4);
    body["offset"].as_u64().unwrap()
}

#[test]
fn exact_report_original_survives_chunks_restart_save_and_view() {
    let fixture = Fixture::new();
    let bytes = vec![42; CHUNK as usize + 37];
    let selected = fixture.select(&bytes);
    let mut offsets = Vec::new();
    fixture
        .store()
        .retain_with(&selected, |request| {
            if request.path == "/reports/job-status" {
                return Ok(reply(job(&selected)));
            }
            let at = offset(&request, &selected);
            offsets.push(at);
            Ok(reply(content(&selected, &bytes, at)))
        })
        .unwrap();
    assert_eq!(offsets, [0, CHUNK]);
    let store = fixture.store();
    assert!(store.available(&selected).unwrap());
    store
        .retain_with(&selected, |_| panic!("No network for retained original"))
        .unwrap();
    let destination = fixture.root.join("saved.pdf");
    store.save(&selected, &destination).unwrap();
    assert_eq!(fs::read(&destination).unwrap(), bytes);
    assert!(store.save(&selected, &destination).is_err());
    assert_eq!(fs::read(&destination).unwrap(), bytes);
    store
        .open_with(&selected, |path| {
            assert_eq!(fs::read(path).unwrap(), bytes);
            assert_eq!(
                path,
                fs::canonicalize(store.root.join(selected.key().unwrap()).join("report.pdf"))
                    .unwrap()
            );
            assert!(fs::write(path, b"replaced").is_err());
            assert!(fs::rename(
                path.parent().unwrap(),
                path.parent().unwrap().with_extension("moved")
            )
            .is_err());
            Ok(())
        })
        .unwrap();
    let mut other = selected.clone();
    other.context.actor_sid = "S-1-5-21-1-2-3-1002".into();
    assert!(!store.available(&other).unwrap());
    other = selected.clone();
    other.job_id = Uuid::new_v4().simple().to_string();
    assert!(!store.available(&other).unwrap());
}

#[test]
fn refused_or_mismatched_chunks_never_become_usable_or_retry() {
    for field in [
        "context",
        "job_id",
        "artifact_id",
        "sha256",
        "byte_length",
        "offset",
        "next_offset",
        "data_base64",
        "extra",
    ] {
        let fixture = Fixture::new();
        let bytes = b"original report bytes";
        let selected = fixture.select(bytes);
        let mut value = content(&selected, bytes, 0);
        value[field] = match field {
            "context" => {
                json!({"instance_id":fixture.instance.to_string(),"actor_sid":"S-1-5-21-1-2-3-1002"})
            }
            "byte_length" | "offset" | "next_offset" => json!(7),
            _ => json!("changed"),
        };
        let store = fixture.store();
        let mut calls = 0;
        assert!(
            store
                .retain_with(&selected, |request| {
                    if request.path == "/reports/job-status" {
                        return Ok(reply(job(&selected)));
                    }
                    calls += 1;
                    Ok(reply(value.clone()))
                })
                .is_err(),
            "{field}"
        );
        assert_eq!(calls, 1);
        assert!(!store.available(&selected).unwrap());
        assert_eq!(
            fs::read_dir(&store.root)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|e| e.file_name().to_string_lossy().starts_with("pending-"))
                .count(),
            1
        );
    }
    let fixture = Fixture::new();
    let selected = fixture.select(b"original");
    let store = fixture.store();
    let mut calls = 0;
    assert!(store
        .retain_with(&selected, |_| {
            calls += 1;
            Ok(Reply {
                status: 403,
                headers: BTreeMap::new(),
                body_base64: String::new(),
            })
        })
        .is_err());
    assert_eq!(calls, 1);
    assert!(!store.available(&selected).unwrap());
}

#[test]
fn interrupted_copy_preserves_prior_original_and_never_publishes_partial() {
    let fixture = Fixture::new();
    let first = b"earlier original";
    let earlier = fixture.select(first);
    let store = fixture.store();
    store
        .retain_with(&earlier, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&earlier)
            } else {
                content(&earlier, first, 0)
            }))
        })
        .unwrap();
    let bytes = vec![33; CHUNK as usize + 9];
    let selected = fixture.select(&bytes);
    let mut calls = 0;
    assert!(store
        .retain_with(&selected, |request| {
            if request.path == "/reports/job-status" {
                return Ok(reply(job(&selected)));
            }
            calls += 1;
            let at = offset(&request, &selected);
            if at == 0 {
                Ok(reply(content(&selected, &bytes, at)))
            } else {
                Err("Native connection interrupted")
            }
        })
        .is_err());
    assert_eq!(calls, 2);
    assert!(!fixture.store().available(&selected).unwrap());
    assert!(fixture.store().available(&earlier).unwrap());
}

#[test]
fn changed_cached_original_is_preserved_and_not_replaced() {
    let fixture = Fixture::new();
    let bytes = b"original";
    let selected = fixture.select(bytes);
    let store = fixture.store();
    store
        .retain_with(&selected, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&selected)
            } else {
                content(&selected, bytes, 0)
            }))
        })
        .unwrap();
    let original = store.root.join(selected.key().unwrap()).join("report.pdf");
    fs::write(&original, b"changed!").unwrap();
    assert!(store.available(&selected).is_err());
    assert!(store
        .retain_with(&selected, |_| panic!("Never repair a changed original"))
        .is_err());
    assert_eq!(fs::read(original).unwrap(), b"changed!");
}

#[test]
fn independent_store_cannot_take_a_held_device_action() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let _guard = store.lock().unwrap();
    let selected = fixture.select(b"original");
    assert!(fixture
        .store()
        .retain_with(&selected, |_| panic!("Held action owns capacity"))
        .is_err());
}

#[test]
fn unsafe_selection_has_no_network_or_partial_file() {
    let fixture = Fixture::new();
    let selected = fixture.select(b"original");
    let mut cases = Vec::new();
    let mut x = selected.clone();
    x.job_id = Uuid::nil().simple().to_string();
    cases.push(x);
    let mut x = selected.clone();
    x.job_id = Uuid::new_v4().to_string();
    cases.push(x);
    let mut x = selected.clone();
    x.context.instance_id = Uuid::new_v4().to_string();
    cases.push(x);
    let mut x = selected.clone();
    x.context.actor_sid = "S-1-5-21-01-2-3-1001".into();
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.artifact_id = "../file".into();
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.sha256 = "A".repeat(64);
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.byte_length = LIMIT + 1;
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.page_count = 2001;
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.page_sizes.clear();
    cases.push(x);
    let mut x = selected.clone();
    x.artifact.page_sizes[0][0] = f64::NAN;
    cases.push(x);
    for candidate in cases {
        let store = fixture.store();
        assert!(store
            .retain_with(&candidate, |_| panic!("Unsafe selection reached network"))
            .is_err());
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), 0);
    }
}

#[test]
fn nonmatching_job_receipts_cannot_start_a_download() {
    for field in [
        "contract",
        "context",
        "job_id",
        "operation",
        "state",
        "error",
        "pdf",
    ] {
        let fixture = Fixture::new();
        let selected = fixture.select(b"original");
        let mut value = job(&selected);
        value[field] = match field {
            "context" => {
                json!({"instance_id":fixture.instance.to_string(),"actor_sid":"S-1-5-21-1-2-3-1002"})
            }
            "pdf" => Value::Null,
            _ => json!("different"),
        };
        let store = fixture.store();
        let mut calls = 0;
        assert!(
            store
                .retain_with(&selected, |request| {
                    calls += 1;
                    assert_eq!(request.path, "/reports/job-status");
                    assert_eq!(
                        serde_json::from_str::<Value>(&request.body).unwrap(),
                        json!({"job_id":selected.job_id})
                    );
                    Ok(reply(value.clone()))
                })
                .is_err(),
            "{field}"
        );
        assert_eq!(calls, 1);
        assert!(!store.available(&selected).unwrap());
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), 1); // only the admission lock
    }
}

#[test]
fn complete_digest_rejects_equal_length_changed_bytes() {
    let fixture = Fixture::new();
    let original = b"original";
    let selected = fixture.select(original);
    let store = fixture.store();
    assert!(store
        .retain_with(&selected, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&selected)
            } else {
                let mut changed = content(&selected, original, 0);
                changed["data_base64"] = json!(STANDARD.encode(b"changed!"));
                changed
            }))
        })
        .is_err());
    assert!(!store.available(&selected).unwrap());
    let partial = fs::read_dir(&store.root)
        .unwrap()
        .filter_map(Result::ok)
        .find(|item| item.file_name().to_string_lossy().starts_with("pending-"))
        .unwrap()
        .path();
    assert_eq!(fs::read(partial.join("report.pdf")).unwrap(), b"changed!");
    assert!(!partial.join("manifest.json").exists());
}

#[test]
fn linked_or_changed_manifest_cannot_adopt_an_original() {
    let fixture = Fixture::new();
    let bytes = b"original";
    let selected = fixture.select(bytes);
    let store = fixture.store();
    store
        .retain_with(&selected, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&selected)
            } else {
                content(&selected, bytes, 0)
            }))
        })
        .unwrap();
    let folder = store.root.join(selected.key().unwrap());
    fs::hard_link(folder.join("report.pdf"), fixture.root.join("linked.pdf")).unwrap();
    assert!(store.available(&selected).is_err());
    // Use a separate completed copy to keep the hard-link failure evidence.
    let other = fixture.select(bytes);
    store
        .retain_with(&other, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&other)
            } else {
                content(&other, bytes, 0)
            }))
        })
        .unwrap();
    let manifest = store.root.join(other.key().unwrap()).join("manifest.json");
    let mut value: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    value["selection"]["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-1002");
    fs::write(&manifest, value.to_string()).unwrap();
    assert!(store.available(&other).is_err());
    assert!(store
        .retain_with(&other, |_| panic!("Never repair changed metadata"))
        .is_err());
}

#[test]
fn actual_native_transport_verifies_receipt_then_each_original_chunk() {
    use std::io::Read;
    let fixture = Fixture::new();
    let bytes = vec![29u8; CHUNK as usize + 37];
    let selected = fixture.select(&bytes);
    let expected = selected.clone();
    let served = bytes.clone();
    // Owned HTTP fixture disables authentication; it exercises actual WinHTTP
    // and byte storage, not installed TLS/Windows-authentication acceptance.
    let (port, server) = crate::test_server::serve(3, move |mut socket, input| {
        let (head, initial) = input.split_once("\r\n\r\n").unwrap();
        let length: usize = head
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .map(str::to_owned)
            })
            .unwrap()
            .parse()
            .unwrap();
        let mut body = initial.as_bytes().to_vec();
        let mut remaining = vec![0; length - body.len()];
        socket.read_exact(&mut remaining).unwrap();
        body.extend(remaining);
        let query: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(query["job_id"], expected.job_id);
        let value = if head.starts_with("POST /reports/job-status ") {
            assert_eq!(query.as_object().unwrap().len(), 1);
            job(&expected)
        } else {
            assert!(head.starts_with("POST /reports/pdf-content "));
            assert_eq!(query["artifact_id"], expected.artifact.artifact_id);
            assert_eq!(query["sha256"], expected.artifact.sha256);
            let at = query["offset"].as_u64().unwrap();
            assert!(at == 0 || at == CHUNK);
            content(&expected, &served, at)
        };
        let body = value.to_string();
        write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
        socket.write_all(body.as_bytes()).unwrap();
    });
    let client = Client::service_fixture(port, fixture.instance);
    let store = fixture.store();
    let result = store.retain(&client, &selected);
    server.join().unwrap();
    result.unwrap();
    assert!(store.available(&selected).unwrap());
    store.retain(&client, &selected).unwrap(); // peer is closed: no network on reuse
    let saved = fixture.root.join("native-saved.pdf");
    store.save(&selected, &saved).unwrap();
    assert_eq!(fs::read(saved).unwrap(), bytes);
}

#[test]
fn full_device_history_preserves_reuse_and_refuses_another_attempt() {
    let fixture = Fixture::new();
    let selected = fixture.select(b"original");
    let store = fixture.store();
    store
        .retain_with(&selected, |request| {
            Ok(reply(if request.path == "/reports/job-status" {
                job(&selected)
            } else {
                content(&selected, b"original", 0)
            }))
        })
        .unwrap();
    for _ in 0..63 {
        fs::create_dir(store.root.join(format!("pending-{}", Uuid::new_v4()))).unwrap();
    }
    store
        .retain_with(&selected, |_| {
            panic!("Full history still reuses an original")
        })
        .unwrap();
    let next = fixture.select(b"other original");
    let before = fs::read_dir(&store.root).unwrap().count();
    assert!(store
        .retain_with(&next, |_| panic!(
            "Full history must not contact the server"
        ))
        .is_err());
    assert_eq!(fs::read_dir(&store.root).unwrap().count(), before);
    assert!(store.available(&selected).unwrap());
}

#[test]
fn print_history_freshly_checks_the_actual_native_service_context() {
    use std::io::Read;
    for mode in ["valid", "actor", "metadata", "refused"] {
        let fixture = Fixture::new();
        let selected = fixture.select(b"fixture original");
        let expected = selected.clone();
        let (port, server) = crate::test_server::serve(1, move |mut socket, input| {
            let (head, initial) = input.split_once("\r\n\r\n").unwrap();
            assert!(head.starts_with("POST /reports/job-status "));
            let length: usize = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length: ")
                        .map(str::to_owned)
                })
                .unwrap()
                .parse()
                .unwrap();
            let mut body = initial.as_bytes().to_vec();
            let mut remaining = vec![0; length - body.len()];
            socket.read_exact(&mut remaining).unwrap();
            body.extend(remaining);
            assert_eq!(
                serde_json::from_slice::<Value>(&body).unwrap(),
                json!({"job_id":expected.job_id})
            );
            let mut value = job(&expected);
            if mode == "actor" {
                value["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-1002");
            }
            if mode == "metadata" {
                value["pdf"]["artifact"]["page_count"] = json!(2);
            }
            let body = value.to_string();
            write!(socket,"HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", if mode == "refused" {"403 Forbidden"} else {"200 OK"},body.len()).unwrap();
            socket.write_all(body.as_bytes()).unwrap();
        });
        // Real WinHTTP, auth disabled only for this owned loopback fixture.
        let client = Client::service_fixture(port, fixture.instance);
        let originals = fixture.store();
        let store = crate::PrintStore::new(&fixture.root, fixture.instance).unwrap();
        let result = store.history(&client, &originals, &selected);
        server.join().unwrap();
        assert_eq!(result.is_ok(), mode == "valid");
        if let Ok(history) = result {
            assert_eq!(history.selection, selected);
            assert!(history.receipts.is_empty());
            assert!(Uuid::parse_str(&history.device_id).is_ok());
        }
    }
}

#[test]
fn individual_original_uses_service_part_identity_bounds() {
    let fixture = Fixture::new();
    let combined = fixture.select(b"combined");
    let mut packet = fixture.select(b"packet");
    packet.job_id = combined.job_id.clone();
    for part in [
        "\u{c9}".repeat(200),
        "\u{10400}".repeat(256),
        "UTLN\u{85}TEST".to_owned(),
    ] {
        let mut value = individual_job(&combined, &packet);
        value["pdf"]["packets"][0]["part_number"] = json!(part);
        assert!(verify_job(reply(value), &packet, DocumentKind::Individual).is_ok());
    }
    for part in [
        "\u{c9}".repeat(257),
        "\u{10400}".repeat(257),
        "BAD\nPART".to_owned(),
    ] {
        let mut value = individual_job(&combined, &packet);
        value["pdf"]["packets"][0]["part_number"] = json!(part);
        assert!(verify_job(reply(value), &packet, DocumentKind::Individual).is_err());
    }
}
