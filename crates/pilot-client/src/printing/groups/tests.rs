use super::*;
use crate::{ReportOriginal, ServiceContext};
use std::cell::RefCell;
use std::panic::{catch_unwind, AssertUnwindSafe};

const PDF: &[u8] = b"%PDF-1.4\nretained packet fixture\n%%EOF\n";
struct Fixture {
    root: PathBuf,
    instance: Uuid,
    device: Uuid,
    group: IndividualOriginalGroup,
}
impl Fixture {
    fn new(count: usize) -> Self {
        let root =
            std::env::temp_dir().join(format!("pcmrp-work-order-group-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let instance = Uuid::new_v4();
        let store = PrintGroupStore::new(&root, instance).unwrap();
        let _lock = store.lock().unwrap();
        let device = store.device().unwrap();
        let artifact = || ReportOriginal {
            version: 1,
            artifact_id: Uuid::new_v4().simple().to_string(),
            sha256: format!("{:x}", Sha256::digest(PDF)),
            byte_length: PDF.len() as u64,
            page_count: 1,
            page_sizes: vec![[612.0, 792.0]],
        };
        let mut combined = artifact();
        combined.page_count = count as u32;
        combined.page_sizes = vec![[612.0, 792.0]; count];
        let group = IndividualOriginalGroup {
            selection: ReportSelection {
                context: ServiceContext {
                    instance_id: instance.to_string(),
                    actor_sid: "S-1-5-21-1-2-3-1001".into(),
                },
                job_id: Uuid::new_v4().simple().to_string(),
                artifact: combined,
            },
            packets: (0..count)
                .map(|index| IndividualPacket {
                    part_number: format!("PART-{index}"),
                    qty: index as u64 + 1,
                    has_drawing: false,
                    book_sections: None,
                    book_staple: None,
                    artifact: artifact(),
                })
                .collect(),
        };
        Self {
            root,
            instance,
            device,
            group,
        }
    }
    fn store(&self) -> PrintGroupStore {
        PrintGroupStore::new(&self.root, self.instance).unwrap()
    }
    fn request(&self) -> PrintGroupRequest {
        PrintGroupRequest {
            group_id: Uuid::new_v4().to_string(),
            device_id: self.device.to_string(),
            selection: self.group.selection.clone(),
            printer_name: "Fixture direct-PDF queue".into(),
            copies: 1,
            staple: Staple::StapleTopLeft,
            direct_pdf_confirmed: true,
            replaces: None,
            replaces_revision: None,
            duplicate_risk_confirmed: false,
        }
    }
    fn status(&self, request: &PrintGroupRequest) -> PrintGroupStatus {
        let store = self.store();
        let _lock = store.lock().unwrap();
        store
            .status_with(
                &store.admission(&request.group_id, self.device).unwrap(),
                self.device,
            )
            .unwrap()
    }
}

#[test]
fn group_plan_is_bounded_ordered_durable_and_replay_is_read_only() {
    let fixture = Fixture::new(500);
    let request = fixture.request();
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    assert!(store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    let saved = store
        .status_with(
            &store.admission(&request.group_id, fixture.device).unwrap(),
            fixture.device,
        )
        .unwrap();
    assert_eq!(saved.packets.len(), 500);
    assert_eq!(saved.packets[499].qty, 500);
    assert!(saved.packets.iter().all(|row| !row.attempted));
    let folder = store.root.join(&request.group_id);
    assert!(fs::read_dir(&folder)
        .unwrap()
        .all(|entry| entry.unwrap().metadata().unwrap().len() < 128 * 1024));
    assert!(!store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    assert_eq!(
        saved,
        store
            .status_with(
                &store.admission(&request.group_id, fixture.device).unwrap(),
                fixture.device
            )
            .unwrap()
    );
    let mut changed = request.clone();
    changed.copies = 2;
    assert!(store
        .admit(&changed, &fixture.group, fixture.device)
        .is_err());
    let mut duplicate = fixture.request();
    duplicate.replaces = Some(request.group_id.clone());
    duplicate.replaces_revision = Some(saved.revision);
    assert!(duplicate.validate(fixture.instance).is_err());
}

#[test]
fn group_dispatch_verifies_every_original_before_windows_and_stops_after_uncertainty() {
    let fixture = Fixture::new(3);
    let request = fixture.request();
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    assert!(store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    let order = RefCell::new(Vec::new());
    let result = store.run_with(
        &request,
        &fixture.group,
        fixture.device,
        None,
        |selection| {
            order
                .borrow_mut()
                .push(selection.artifact.artifact_id.clone());
            if selection.artifact == fixture.group.packets[2].artifact {
                Err("missing original")
            } else {
                Ok(())
            }
        },
        |_, _, _| panic!("No Windows operation before every original is verified"),
    );
    assert!(result.is_err());
    assert_eq!(order.borrow().len(), 3);
    drop(_lock);
    assert!(fixture
        .status(&request)
        .packets
        .iter()
        .all(|row| !row.attempted));
}

#[test]
fn missing_header_never_treats_a_submission_journal_as_an_unattempted_group() {
    let fixture = Fixture::new(2);
    let request = fixture.request();
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap();
    let admission = store.admission(&request.group_id, fixture.device).unwrap();
    let folder = store.root.join(&request.group_id);
    fs::remove_file(folder.join("header.bin")).unwrap();
    assert!(
        !store
            .status_with(&admission, fixture.device)
            .unwrap()
            .admitted
    );
    fs::create_dir(folder.join("submissions")).unwrap();
    assert!(store.status_with(&admission, fixture.device).is_err());
}

#[test]
fn changed_packet_plan_and_lost_device_proof_fail_closed() {
    let fixture = Fixture::new(2);
    let request = fixture.request();
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap();
    let admission = store.admission(&request.group_id, fixture.device).unwrap();
    let path = PrintGroupStore::packet_path(&store.root.join(&request.group_id), 0);
    let mut changed = fs::read(&path).unwrap();
    changed[20] ^= 1;
    fs::write(path, changed).unwrap();
    assert!(store.status_with(&admission, fixture.device).is_err());
    let identity = PrintStore::new(&fixture.root, fixture.instance).unwrap();
    fs::remove_file(identity.identity_root.join("device.bin")).unwrap();
    assert!(store.device().is_err());
    assert!(!identity.identity_root.join("device.bin").exists());
}

#[derive(Default)]
struct MockSpooler {
    opened: usize,
    documents: Vec<String>,
    payloads: Vec<Vec<u8>>,
    fail_packet: usize,
    failure: &'static str,
    group_folder: PathBuf,
}
impl Spooler for MockSpooler {
    fn open(&mut self, name: &str) -> Result<PrinterTarget, u32> {
        assert!(self.group_folder.join("header.bin").is_file());
        self.opened += 1;
        if self.opened == self.fail_packet && self.failure == "open" {
            return Err(53);
        }
        Ok(PrinterTarget {
            name: name.into(),
            server: "fixture".into(),
            driver: "fixture".into(),
            port: "fixture".into(),
        })
    }
    fn begin(&mut self, document: &str) -> Result<u32, u32> {
        self.documents.push(document.into());
        assert!(
            !(self.opened == self.fail_packet && self.failure == "crash"),
            "Simulated lost StartDoc acknowledgement"
        );
        Ok(self.opened as u32)
    }
    fn write(&mut self, bytes: &[u8]) -> Written {
        self.payloads.push(bytes.to_vec());
        Written {
            bytes: bytes.len() as u32,
            error: None,
        }
    }
    fn end(&mut self) -> Result<(), u32> {
        if self.opened == self.fail_packet && self.failure == "end" {
            Err(1722)
        } else {
            Ok(())
        }
    }
    fn abort(&mut self) -> bool {
        true
    }
    fn close(&mut self) -> bool {
        !(self.opened == self.fail_packet && self.failure == "close")
    }
    fn observe(&mut self, id: Option<u32>, _: &str) -> SpoolEvidence {
        SpoolEvidence {
            state: SpoolState::Observed,
            job_id: id,
            status_bits: Some(0x80),
            total_pages: Some(1),
            pages_printed: Some(1),
            win32_error: None,
        }
    }
}
fn send(
    store: &PrintStore,
    request: &PrintRequest,
    parent: Option<&PrintStore>,
    spool: &mut MockSpooler,
) -> Result<PrintOutcome, &'static str> {
    if let Some(parent) = parent {
        store.submit_linked_with(request, || Ok(()), || Ok(PDF.to_vec()), spool, parent)
    } else {
        store.submit_with(request, || Ok(()), || Ok(PDF.to_vec()), spool)
    }
}

#[test]
fn interrupted_middle_packet_is_never_retried_and_reprint_links_exact_retained_receipts() {
    for failure in ["end", "crash", "open", "close"] {
        let fixture = Fixture::new(3);
        let request = fixture.request();
        let store = fixture.store();
        let _lock = store.lock().unwrap();
        store
            .admit(&request, &fixture.group, fixture.device)
            .unwrap();
        let mut spool = MockSpooler {
            fail_packet: 2,
            failure,
            group_folder: store.root.join(&request.group_id),
            ..MockSpooler::default()
        };
        let result = catch_unwind(AssertUnwindSafe(|| {
            store.run_with(
                &request,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |store, packet, parent| send(store, packet, parent, &mut spool),
            )
        }));
        if failure == "crash" {
            assert!(result.is_err());
        } else {
            result.unwrap().unwrap();
        }
        assert_eq!(spool.opened, 2);
        let before = store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap();
        assert!(
            before.packets[0]
                .receipt
                .as_ref()
                .unwrap()
                .end_doc_confirmed
        );
        assert!(before.packets[1].attempted);
        assert!(!before.packets[2].attempted);
        assert!(!store
            .admit(&request, &fixture.group, fixture.device)
            .unwrap());
        assert_eq!(spool.opened, 2); // Exact Submit replay never calls run.
        assert!(store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision - 1,
                true
            )
            .is_err());
        assert!(store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision,
                false
            )
            .is_err());
        store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision,
                true,
            )
            .unwrap();
        let after = store
            .run_with(
                &request,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |store, packet, parent| send(store, packet, parent, &mut spool),
            )
            .unwrap();
        assert_eq!(spool.opened, 3);
        assert_eq!(before.packets[1].receipt, after.packets[1].receipt);
        assert!(after.packets[2].receipt.as_ref().unwrap().end_doc_confirmed);
        assert!(after.revision > before.revision);
        let mut reprint = fixture.request();
        reprint.replaces = Some(request.group_id.clone());
        reprint.replaces_revision = Some(before.revision);
        reprint.duplicate_risk_confirmed = true;
        assert!(store
            .admit(&reprint, &fixture.group, fixture.device)
            .is_err());
        reprint.replaces_revision = Some(after.revision);
        assert!(store
            .admit(&reprint, &fixture.group, fixture.device)
            .unwrap());
        let plan = store
            .matching_status(&reprint, &fixture.group, fixture.device)
            .unwrap();
        for (old, next) in after.packets.iter().zip(&plan.packets) {
            assert_eq!(
                next.request.replaces.as_ref(),
                Some(&old.request.submission_id)
            );
            assert_eq!(old.request.selection, next.request.selection);
        }
        assert!(store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                after.revision,
                true
            )
            .is_err());
        spool.group_folder = store.root.join(&reprint.group_id);
        let completed = store
            .run_with(
                &reprint,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |store, packet, parent| send(store, packet, parent, &mut spool),
            )
            .unwrap();
        assert!(completed.packets.iter().all(|row| row
            .receipt
            .as_ref()
            .unwrap()
            .end_doc_confirmed));
        assert_eq!(spool.opened, 6);
        assert!(spool
            .payloads
            .iter()
            .all(|bytes| *bytes == payload(&completed.packets[0].request, PDF)));
        let final_documents: Vec<_> = completed
            .packets
            .iter()
            .map(|row| format!("PCMRP Work Order {}", row.request.submission_id))
            .collect();
        assert_eq!(
            &spool.documents[spool.documents.len() - 3..],
            &final_documents
        );
    }
}

#[test]
fn refusal_or_lost_coordinator_ack_remains_an_attempt_and_resume_only_sends_remaining() {
    for crash in [false, true] {
        let fixture = Fixture::new(2);
        let request = fixture.request();
        let store = fixture.store();
        let _lock = store.lock().unwrap();
        store
            .admit(&request, &fixture.group, fixture.device)
            .unwrap();
        let result = store.run_with(
            &request,
            &fixture.group,
            fixture.device,
            None,
            |_| Ok(()),
            |_, packet, _| {
                if crash {
                    Err("Lost before per-original acknowledgement")
                } else {
                    Ok(refused(packet, PrintRejectionReason::OriginalUnavailable))
                }
            },
        );
        assert_eq!(result.is_err(), crash);
        let before = store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap();
        assert!(before.packets[0].attempted);
        assert!(!before.packets[1].attempted);
        assert!(before.packets[0].receipt.is_none());
        assert_eq!(before.packets[0].refused.is_some(), !crash);
        store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision,
                true,
            )
            .unwrap();
        let mut spool = MockSpooler {
            group_folder: store.root.join(&request.group_id),
            ..MockSpooler::default()
        };
        let after = store
            .run_with(
                &request,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |store, packet, parent| send(store, packet, parent, &mut spool),
            )
            .unwrap();
        assert_eq!(spool.opened, 1);
        assert_eq!(before.packets[0], after.packets[0]);
    }
}

#[test]
fn explicit_partial_admission_recovery_preserves_allocated_packet_ids() {
    let fixture = Fixture::new(3);
    let request = fixture.request();
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap();
    let folder = store.root.join(&request.group_id);
    let first = fs::read(PrintGroupStore::packet_path(&folder, 0)).unwrap();
    fs::remove_file(folder.join("header.bin")).unwrap();
    fs::remove_file(PrintGroupStore::packet_path(&folder, 2)).unwrap();
    let partial = store
        .matching_status(&request, &fixture.group, fixture.device)
        .unwrap();
    assert_eq!(partial.revision, 1);
    assert!(!partial.admitted);
    assert!(!store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    assert!(!folder.join("header.bin").exists());
    store
        .resume_with(&request, &fixture.group, fixture.device, 1, false)
        .unwrap();
    assert_eq!(
        first,
        fs::read(PrintGroupStore::packet_path(&folder, 0)).unwrap()
    );
    assert_eq!(
        store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap()
            .revision,
        2
    );
}

#[test]
fn full_group_history_preserves_replay_and_refuses_new_admission() {
    let fixture = Fixture::new(1);
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    let first = fixture.request();
    store.admit(&first, &fixture.group, fixture.device).unwrap();
    for _ in 1..GROUPS {
        let mut group = fixture.group.clone();
        group.selection.job_id = Uuid::new_v4().simple().to_string();
        let mut request = fixture.request();
        request.selection = group.selection.clone();
        store.admit(&request, &group, fixture.device).unwrap();
    }
    assert!(!store.admit(&first, &fixture.group, fixture.device).unwrap());
    let mut group = fixture.group.clone();
    group.selection.job_id = Uuid::new_v4().simple().to_string();
    let mut request = fixture.request();
    request.selection = group.selection.clone();
    assert!(store.admit(&request, &group, fixture.device).is_err());
    assert_eq!(store.ids().unwrap().len(), GROUPS);
}

#[test]
fn torn_first_journal_preserves_unknown_attempt_and_allows_only_untouched_remainder() {
    for stage in ["before-event", "torn-first-event", "torn-later-event"] {
        let fixture = Fixture::new(2);
        let request = fixture.request();
        let store = fixture.store();
        let _lock = store.lock().unwrap();
        store
            .admit(&request, &fixture.group, fixture.device)
            .unwrap();
        assert!(store
            .run_with(
                &request,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |journal, packet, _| {
                    let folder = journal.folder(&packet.submission_id);
                    fs::create_dir(&folder).unwrap();
                    let intent = Intent {
                        version: 1,
                        device_id: fixture.device,
                        request: packet.clone(),
                    };
                    write_new(
                        &folder.join("intent.bin"),
                        &seal(&intent, fixture.device, &packet.submission_id, "intent").unwrap(),
                    )
                    .unwrap();
                    match stage {
                        "before-event" => {}
                        "torn-first-event" => {
                            write_new(&folder.join("001.bin"), b"incomplete sealed event").unwrap()
                        }
                        _ => {
                            let mut event = Event {
                                revision: 0,
                                observed_at: 0,
                                step: Step::Intent,
                                target: None,
                                spool_job_id: None,
                                bytes_expected: PDF.len() as u64
                                    + payload(packet, &[]).len() as u64,
                                bytes_written: 0,
                                end_doc_confirmed: false,
                                win32_error: None,
                                cleanup_failed: false,
                                spool: None,
                            };
                            journal
                                .append(&packet.submission_id, fixture.device, &mut event)
                                .unwrap();
                            write_new(&folder.join("002.bin"), b"incomplete sealed event").unwrap();
                        }
                    }
                    Err("Simulated interruption during primitive journal creation")
                }
            )
            .is_err());
        let before = store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap();
        assert!(before.packets[0].attempted && before.packets[0].journal_unavailable);
        assert!(before.packets[0].receipt.is_none());
        assert!(!before.packets[1].attempted);
        assert!(store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision,
                false
            )
            .is_err());
        store
            .resume_with(
                &request,
                &fixture.group,
                fixture.device,
                before.revision,
                true,
            )
            .unwrap();
        let mut spool = MockSpooler {
            group_folder: store.root.join(&request.group_id),
            ..MockSpooler::default()
        };
        let after = store
            .run_with(
                &request,
                &fixture.group,
                fixture.device,
                None,
                |_| Ok(()),
                |store, packet, parent| send(store, packet, parent, &mut spool),
            )
            .unwrap();
        assert_eq!(spool.opened, 1);
        assert_eq!(before.packets[0], after.packets[0]);
        assert!(after.packets[1].receipt.as_ref().unwrap().end_doc_confirmed);
        assert!(!store
            .admit(&request, &fixture.group, fixture.device)
            .unwrap());
    }
}

#[test]
fn unpublished_torn_admission_does_not_poison_history_or_authorize_dispatch() {
    let fixture = Fixture::new(1);
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    let stage = store.root.join(format!(".admitting-{}", Uuid::new_v4()));
    fs::create_dir(&stage).unwrap();
    write_new(
        &stage.join("admission.bin"),
        b"interrupted sealed admission",
    )
    .unwrap();
    assert!(store.all(fixture.device).unwrap().is_empty());
    let request = fixture.request();
    assert!(store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    assert!(!store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    assert!(stage.join("admission.bin").is_file());
    assert_eq!(store.all(fixture.device).unwrap().len(), 1);
}

#[test]
fn unpublished_packet_and_header_writes_keep_published_ids_and_do_not_poison_other_groups() {
    let fixture = Fixture::new(2);
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    let request = fixture.request();
    store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap();
    let folder = store.root.join(&request.group_id);
    let first = fs::read(PrintGroupStore::packet_path(&folder, 0)).unwrap();
    fs::remove_file(PrintGroupStore::packet_path(&folder, 1)).unwrap();
    fs::remove_file(folder.join("header.bin")).unwrap();
    for _ in 0..2 {
        write_new(
            &folder.join(format!(".writing-{}", Uuid::new_v4())),
            b"torn unpublished plan or header",
        )
        .unwrap();
    }
    let mut unrelated = fixture.group.clone();
    unrelated.selection.job_id = Uuid::new_v4().simple().to_string();
    let mut other_request = fixture.request();
    other_request.selection = unrelated.selection.clone();
    assert!(store
        .admit(&other_request, &unrelated, fixture.device)
        .unwrap());
    assert!(
        !store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap()
            .admitted
    );
    store
        .resume_with(&request, &fixture.group, fixture.device, 1, false)
        .unwrap();
    assert_eq!(
        first,
        fs::read(PrintGroupStore::packet_path(&folder, 0)).unwrap()
    );
    assert!(
        store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap()
            .admitted
    );
    assert_eq!(
        fs::read_dir(&folder)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_str().is_some_and(unpublished))
            .count(),
        2
    );
}

#[test]
fn atomic_publication_cannot_replace_an_existing_record() {
    let fixture = Fixture::new(1);
    let store = fixture.store();
    let _lock = store.lock().unwrap();
    let request = fixture.request();
    store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap();
    let folder = store.root.join(&request.group_id);
    let before = fs::read(folder.join("header.bin")).unwrap();
    assert!(publish(&folder, "header.bin", b"must not replace retained header").is_err());
    assert_eq!(before, fs::read(folder.join("header.bin")).unwrap());
    assert!(
        store
            .matching_status(&request, &fixture.group, fixture.device)
            .unwrap()
            .admitted
    );
}

#[test]
fn book_cancel_preserves_inflight_receipt_and_continues_only_unstarted_groups() {
    let mut fixture = Fixture::new(3);
    for (index, packet) in fixture.group.packets.iter_mut().enumerate() {
        packet.part_number = format!("BOOK GROUP {}", index + 1);
        packet.qty = 1;
        packet.book_sections = Some(vec![format!("section-{index}")]);
        packet.book_staple = Some(index == 1);
    }
    fixture.group.selection.artifact = fixture.group.packets[0].artifact.clone();
    let request = fixture.request();
    let store = PrintGroupStore::new_book(&fixture.root, fixture.instance).unwrap();
    let _lock = store.lock().unwrap();
    assert!(store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    let mut spool = MockSpooler {
        group_folder: store.root.join(&request.group_id),
        ..Default::default()
    };
    let mut started = Vec::new();
    let mut before_cancel = 0;
    let paused = store
        .run_with(
            &request,
            &fixture.group,
            fixture.device,
            None,
            |_| Ok(()),
            |print_store, packet, parent| {
                started.push(packet.selection.artifact.artifact_id.clone());
                let result = send(print_store, packet, parent, &mut spool)?;
                before_cancel = store
                    .matching_status(&request, &fixture.group, fixture.device)?
                    .revision;
                assert!(store
                    .mark_cancelled(&request.group_id, fixture.device)
                    .unwrap());
                Ok(result)
            },
        )
        .unwrap();
    assert_eq!(paused.remaining_cancelled, Some(true));
    assert_eq!(
        started,
        [fixture.group.packets[0].artifact.artifact_id.clone()]
    );
    assert_eq!(
        paused.packets[0].receipt.as_ref().unwrap().state,
        SubmissionState::Submitted
    );
    assert!(paused.packets[1..].iter().all(|row| !row.attempted));
    assert!(!store
        .admit(&request, &fixture.group, fixture.device)
        .unwrap());
    assert!(store
        .run_with(
            &request,
            &fixture.group,
            fixture.device,
            Some((before_cancel, false)),
            |_| panic!("A stale resume must not retain originals"),
            |_, _, _| panic!("A stale resume must not print"),
        )
        .is_err());
    let completed = store
        .run_with(
            &request,
            &fixture.group,
            fixture.device,
            Some((paused.revision, false)),
            |_| Ok(()),
            |print_store, packet, parent| {
                started.push(packet.selection.artifact.artifact_id.clone());
                send(print_store, packet, parent, &mut spool)
            },
        )
        .unwrap();
    assert_eq!(completed.remaining_cancelled, Some(false));
    assert_eq!(
        started,
        fixture
            .group
            .packets
            .iter()
            .map(|p| p.artifact.artifact_id.clone())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        completed
            .packets
            .iter()
            .map(|p| p.request.staple.clone())
            .collect::<Vec<_>>(),
        [Staple::None, Staple::StapleTopLeft, Staple::None]
    );
    assert!(completed
        .packets
        .iter()
        .all(|row| row.receipt.as_ref().unwrap().state == SubmissionState::Submitted));
}

#[test]
#[ignore = "requires the retained frozen Book evidence"]
fn frozen_backend_book_can_be_downloaded_and_sent_as_ordered_groups() {
    exercise_frozen_backend_book(None);
}

#[test]
#[ignore = "physically prints one synthetic Book on the explicitly selected Windows queue"]
fn physical_frozen_backend_book_prints_one_copy_without_stapling() {
    let queue = std::env::var("PCMRP_BOOK_QA_PRINTER").expect("Explicit physical printer required");
    exercise_frozen_backend_book(Some(&queue));
}

fn exercise_frozen_backend_book(queue: Option<&str>) {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Write;
    let evidence = PathBuf::from(
        std::env::var("PCMRP_BOOK_PRINT_EVIDENCE").expect("Frozen Book evidence required"),
    );
    let metadata: serde_json::Value =
        serde_json::from_slice(&fs::read(evidence.join("evidence.json")).unwrap()).unwrap();
    let rows = metadata["outputs"]["print"].as_array().unwrap();
    let fixture = Fixture::new(rows.len());
    let mut delivery = Vec::new();
    let mut pdfs = std::collections::HashMap::new();
    for row in rows {
        let name = row["file"].as_str().unwrap();
        assert!(
            name.starts_with("print-group-")
                && name.ends_with(".pdf")
                && !name.contains(['/', '\\'])
        );
        let data = fs::read(evidence.join(name)).unwrap();
        let artifact: ReportOriginal = serde_json::from_value(row["artifact"].clone()).unwrap();
        assert_eq!(artifact.sha256, format!("{:x}", Sha256::digest(&data)));
        assert_eq!(artifact.byte_length, data.len() as u64);
        assert!(data.len() < 2 * 1024 * 1024);
        pdfs.insert(artifact.artifact_id.clone(), (artifact.clone(), data));
        delivery.push(serde_json::json!({
            "artifact": artifact, "section_names": row["section_names"], "staple": row["staple"],
        }));
    }
    let mut selection = fixture.group.selection.clone();
    selection.artifact = serde_json::from_value(delivery[0]["artifact"].clone()).unwrap();
    let context = selection.context.clone();
    let job = selection.job_id.clone();
    let result = serde_json::json!({
        "contract": "companion-v1", "context": context, "job_id": job,
        "operation": "generate", "state": "completed", "error": null,
        "delivery": {
            "preparation_id": Uuid::new_v4().simple().to_string(), "source": {},
            "delivery_mode": "print", "originals": delivery,
        },
    });
    let (stop, finished) = std::sync::mpsc::channel();
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    server.set_nonblocking(true).unwrap();
    let port = server.local_addr().unwrap().port();
    let thread = std::thread::spawn(move || {
        use std::io::Read;
        let limit = std::time::Instant::now() + std::time::Duration::from_secs(90);
        loop {
            if finished.try_recv().is_ok() {
                break;
            }
            assert!(
                std::time::Instant::now() < limit,
                "Book HTTP fixture deadline"
            );
            let mut socket = match server.accept() {
                Ok((socket, _)) => socket,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    continue;
                }
                Err(error) => panic!("{error}"),
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            socket
                .set_write_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let mut buffer = Vec::new();
            let mut block = [0; 4096];
            let (headers, body) = loop {
                let size = socket.read(&mut block).unwrap();
                assert!(size > 0 && buffer.len() < 16 * 1024);
                buffer.extend_from_slice(&block[..size]);
                if let Some(split) = buffer.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&buffer[..split]);
                    let length = headers
                        .lines()
                        .filter_map(|line| line.split_once(':'))
                        .find(|(key, _)| key.eq_ignore_ascii_case("Content-Length"))
                        .map(|(_, value)| value.trim().parse::<usize>().unwrap())
                        .unwrap();
                    if buffer.len() >= split + 4 + length {
                        break (
                            headers,
                            serde_json::from_slice::<serde_json::Value>(
                                &buffer[split + 4..split + 4 + length],
                            )
                            .unwrap(),
                        );
                    }
                }
            };
            let value = if headers.starts_with("POST /books/job-status ") {
                assert_eq!(body["job_id"], job);
                result.clone()
            } else if headers.starts_with("POST /books/print-claim ") {
                assert_eq!(body["job_id"], job);
                assert_eq!(
                    body["expected_context"],
                    serde_json::to_value(&context).unwrap()
                );
                let command = headers
                    .lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(key, _)| key.eq_ignore_ascii_case("X-PCMRP-Command-Id"))
                    .map(|(_, value)| value.trim())
                    .unwrap();
                serde_json::json!({
                    "contract": "companion-v1", "context": context, "job_id": job,
                    "device_id": body["device_id"], "group_id": command,
                })
            } else {
                assert!(headers.starts_with("POST /books/pdf-content "));
                let (artifact, data) = &pdfs[body["artifact_id"].as_str().unwrap()];
                assert_eq!(body["job_id"], job);
                assert_eq!(body["sha256"], artifact.sha256);
                assert_eq!(body["offset"], 0);
                serde_json::json!({
                    "contract": "companion-v1", "context": context, "job_id": job,
                    "artifact_id": artifact.artifact_id, "sha256": artifact.sha256,
                    "byte_length": artifact.byte_length, "offset": 0, "next_offset": null,
                    "data_base64": STANDARD.encode(data),
                })
            };
            let bytes = value.to_string();
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", bytes.len(), bytes).unwrap();
        }
    });
    let client = Client::service_fixture(port, fixture.instance);
    let originals = ReportStore::new_book(&fixture.root, fixture.instance).unwrap();
    let store = PrintGroupStore::new_book(&fixture.root, fixture.instance).unwrap();
    if let Some(queue) = queue {
        let mut request = fixture.request();
        request.selection = selection;
        request.printer_name = queue.to_owned();
        request.copies = 1;
        request.staple = Staple::None;
        let path = evidence.join("physical-print-intent.json");
        write_new(&path, &serde_json::to_vec_pretty(&request).unwrap()).unwrap();
        let completed = store.submit(&client, &originals, &request).unwrap();
        write_new(
            &evidence.join("physical-print-result.json"),
            &serde_json::to_vec_pretty(&completed).unwrap(),
        )
        .unwrap();
        assert_eq!(completed.packets.len(), rows.len());
        assert!(completed
            .packets
            .iter()
            .all(|packet| packet
                .receipt
                .as_ref()
                .is_some_and(|r| r.state == SubmissionState::Submitted
                    && r.end_doc_confirmed
                    && r.bytes_expected == r.bytes_written)));
        stop.send(()).unwrap();
        thread.join().unwrap();
        return;
    }
    let _held = store.lock().unwrap();
    let mut request = fixture.request();
    request.selection = selection;
    let group = originals
        .print_group(&client, &request.selection, true)
        .unwrap();
    originals
        .claim_book_print(
            &client,
            &request.selection,
            fixture.device,
            Uuid::parse_str(&request.group_id).unwrap(),
        )
        .unwrap();
    assert_eq!(group.packets.len(), rows.len());

    let mut spool = MockSpooler {
        group_folder: store.root.join(&request.group_id),
        ..Default::default()
    };
    assert!(store.admit(&request, &group, fixture.device).unwrap());
    let completed = store
        .run_with(
            &request,
            &group,
            fixture.device,
            None,
            |selection| originals.retain(&client, selection),
            |printer, packet, parent| {
                assert!(parent.is_none());
                printer.submit_with(
                    packet,
                    || originals.authorize_print(&client, &packet.selection),
                    || originals.print_bytes(&packet.selection),
                    &mut spool,
                )
            },
        )
        .unwrap();
    assert_eq!(spool.payloads.len(), rows.len());
    for (index, (row, payload)) in rows.iter().zip(&spool.payloads).enumerate() {
        let original = fs::read(evidence.join(row["file"].as_str().unwrap())).unwrap();
        assert!(payload
            .windows(original.len())
            .any(|window| window == original));
        let stapled = payload
            .windows(b"@PJL SET STAPLE=".len())
            .any(|window| window == b"@PJL SET STAPLE=");
        assert_eq!(stapled, row["staple"].as_bool().unwrap());
        assert_eq!(
            completed.packets[index].receipt.as_ref().unwrap().state,
            SubmissionState::Submitted
        );
    }
    stop.send(()).unwrap();
    thread.join().unwrap();
}
