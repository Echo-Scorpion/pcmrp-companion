use super::*;
use crate::{ReportOriginal, ServiceContext};
use sha2::{Digest, Sha256};
use std::panic::{catch_unwind, AssertUnwindSafe};

const PDF: &[u8] = b"%PDF-1.4\nexact retained fixture bytes\n%%EOF\n";

struct Fixture {
    root: PathBuf,
    instance: Uuid,
    device: Uuid,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pcmrp-report-print-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let instance = Uuid::new_v4();
        let store = PrintStore::new(&root, instance).unwrap();
        let _lock = store.lock().unwrap();
        let device = print_identity::device(&store.root, instance).unwrap();
        Self {
            root,
            instance,
            device,
        }
    }
    fn store(&self) -> PrintStore {
        PrintStore::new(&self.root, self.instance).unwrap()
    }
    fn request(&self) -> PrintRequest {
        PrintRequest {
            submission_id: Uuid::new_v4().to_string(),
            device_id: self.device.to_string(),
            selection: ReportSelection {
                context: ServiceContext {
                    instance_id: self.instance.to_string(),
                    actor_sid: "S-1-5-21-1-2-3-1001".into(),
                },
                job_id: Uuid::new_v4().simple().to_string(),
                artifact: ReportOriginal {
                    version: 1,
                    artifact_id: Uuid::new_v4().simple().to_string(),
                    sha256: format!("{:x}", Sha256::digest(PDF)),
                    byte_length: PDF.len() as u64,
                    page_count: 1,
                    page_sizes: vec![[612.0, 792.0]],
                },
            },
            printer_name: "Fixture direct-PDF queue".into(),
            copies: 1,
            staple: Staple::None,
            direct_pdf_confirmed: true,
            replaces: None,
            duplicate_risk_confirmed: false,
        }
    }
}

#[derive(Default)]
struct Fake {
    calls: Vec<&'static str>,
    payload: Vec<u8>,
    document: String,
    crash: &'static str,
    fail: &'static str,
    short: bool,
    target_changed: bool,
    evidence: Option<SpoolEvidence>,
    intent_folder: Option<PathBuf>,
}
impl Spooler for Fake {
    fn open(&mut self, name: &str) -> Result<PrinterTarget, u32> {
        self.calls.push("open");
        if let Some(folder) = &self.intent_folder {
            assert!(folder.join("intent.bin").is_file());
            assert!(folder.join("001.bin").is_file());
        }
        if self.fail == "open" {
            return Err(53);
        }
        Ok(PrinterTarget {
            name: name.into(),
            server: "fixture-server".into(),
            driver: "fixture-driver".into(),
            port: if self.target_changed {
                "changed"
            } else {
                "fixture-port"
            }
            .into(),
        })
    }
    fn begin(&mut self, document: &str) -> Result<u32, u32> {
        self.calls.push("begin");
        self.document = document.into();
        assert_ne!(
            self.crash, "begin",
            "Simulated StartDoc acknowledgement loss"
        );
        if self.fail == "begin" {
            Err(1722)
        } else {
            Ok(701)
        }
    }
    fn write(&mut self, bytes: &[u8]) -> Written {
        self.calls.push("write");
        self.payload = bytes.to_vec();
        assert_ne!(
            self.crash, "write",
            "Simulated WritePrinter acknowledgement loss"
        );
        Written {
            bytes: if self.short { 7 } else { bytes.len() as u32 },
            error: (self.fail == "write").then_some(1722),
        }
    }
    fn end(&mut self) -> Result<(), u32> {
        self.calls.push("end");
        assert_ne!(self.crash, "end", "Simulated EndDoc acknowledgement loss");
        if self.fail == "end" {
            Err(1722)
        } else {
            Ok(())
        }
    }
    fn abort(&mut self) -> bool {
        self.calls.push("abort");
        self.fail != "abort"
    }
    fn close(&mut self) -> bool {
        self.calls.push("close");
        assert_ne!(self.crash, "close", "Simulated lost final response");
        self.fail != "close"
    }
    fn observe(&mut self, _id: Option<u32>, document: &str) -> SpoolEvidence {
        self.calls.push("observe");
        self.document = document.into();
        assert_ne!(self.crash, "observe", "Simulated lost observation response");
        self.evidence.clone().unwrap_or(SpoolEvidence {
            state: SpoolState::Observed,
            job_id: Some(701),
            status_bits: Some(0x80),
            total_pages: Some(1),
            pages_printed: Some(1),
            win32_error: None,
        })
    }
}
fn submit(store: &PrintStore, request: &PrintRequest, spool: &mut Fake) -> PrintReceipt {
    received(
        store
            .submit_with(request, || Ok(()), || Ok(PDF.to_vec()), spool)
            .unwrap(),
    )
}
fn received(outcome: PrintOutcome) -> PrintReceipt {
    match outcome {
        PrintOutcome::Receipt(receipt) => receipt,
        PrintOutcome::Refused(reason) => panic!("Unexpected refusal: {reason:?}"),
    }
}

#[test]
fn durable_intent_precedes_windows_and_exact_replay_never_resends() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    let mut spool = Fake {
        intent_folder: Some(store.folder(&request.submission_id)),
        ..Fake::default()
    };
    let receipt = submit(&store, &request, &mut spool);
    assert_eq!(
        spool.calls,
        ["open", "begin", "write", "end", "observe", "close"]
    );
    assert_eq!(
        spool.document,
        format!("PCMRP Report {}", request.submission_id)
    );
    assert_eq!(receipt.state, SubmissionState::Submitted);
    assert!(receipt.end_doc_confirmed);
    assert_eq!(receipt.spool_job_id, Some(701));
    assert_eq!(receipt.bytes_written, receipt.bytes_expected);
    assert_eq!(
        spool.payload,
        [
            b"\x1b%-12345X@PJL ENTER LANGUAGE=PDF\r\n".as_slice(),
            PDF,
            b"\x1b%-12345X"
        ]
        .concat()
    );
    drop(store);
    let mut replay = Fake::default();
    let reopened = received(
        fixture
            .store()
            .submit_with(
                &request,
                || Ok(()),
                || panic!("Replay never reads or submits another original"),
                &mut replay,
            )
            .unwrap(),
    );
    assert_eq!(receipt, reopened);
    assert!(replay.calls.is_empty());
    assert_eq!(
        fixture.store().history_with(&request.selection).unwrap(),
        [receipt]
    );
}

#[test]
fn individual_packet_journal_keeps_the_device_and_serializes_with_report_printing() {
    let fixture = Fixture::new();
    let report = fixture.store();
    let group_id = Uuid::new_v4();
    let group = PrintStore::in_individual_group(&fixture.root, fixture.instance, group_id).unwrap();
    assert_eq!(group.device_id().unwrap(), fixture.device.to_string());
    let request = fixture.request();
    let mut spool = Fake::default();
    let report_lock = report.lock().unwrap();
    assert!(group
        .submit_with(&request, || Ok(()), || Ok(PDF.to_vec()), &mut spool)
        .is_err());
    assert!(spool.calls.is_empty());
    drop(report_lock);
    let first = submit(&group, &request, &mut spool);
    assert_eq!(
        spool.document,
        format!("PCMRP Work Order {}", request.submission_id)
    );
    assert!(report.history_with(&request.selection).unwrap().is_empty());
    let reopened =
        PrintStore::in_individual_group(&fixture.root, fixture.instance, group_id).unwrap();
    let mut replay = Fake::default();
    assert_eq!(submit(&reopened, &request, &mut replay), first);
    assert!(replay.calls.is_empty());
    let held = reopened.lock().unwrap();
    assert!(report
        .submit_with(
            &fixture.request(),
            || Ok(()),
            || Ok(PDF.to_vec()),
            &mut replay
        )
        .is_err());
    assert!(replay.calls.is_empty());
    drop(held);
    assert_eq!(reopened.history_with(&request.selection).unwrap(), [first]);
}

#[test]
fn individual_reprint_uses_a_verified_prior_packet_journal_without_adopting_report_history() {
    let fixture = Fixture::new();
    let parent =
        PrintStore::in_individual_group(&fixture.root, fixture.instance, Uuid::new_v4()).unwrap();
    let request = fixture.request();
    let first = submit(&parent, &request, &mut Fake::default());
    let group_id = Uuid::new_v4();
    let next = PrintStore::in_individual_group(&fixture.root, fixture.instance, group_id).unwrap();
    let mut reprint = request.clone();
    reprint.submission_id = Uuid::new_v4().to_string();
    reprint.replaces = Some(first.request.submission_id.clone());
    reprint.duplicate_risk_confirmed = true;
    let mut spool = Fake::default();
    let receipt = received(
        next.submit_linked_with(
            &reprint,
            || Ok(()),
            || Ok(PDF.to_vec()),
            &mut spool,
            &parent,
        )
        .unwrap(),
    );
    assert_eq!(receipt.request.replaces, reprint.replaces);
    assert_eq!(
        spool
            .calls
            .iter()
            .filter(|value| **value == "begin")
            .count(),
        1
    );
    let mut replay = Fake::default();
    assert_eq!(
        received(
            next.submit_linked_with(
                &reprint,
                || Ok(()),
                || Ok(PDF.to_vec()),
                &mut replay,
                &parent
            )
            .unwrap()
        ),
        receipt
    );
    assert!(replay.calls.is_empty());
    let wrong_parent = fixture.store();
    let mut another = reprint.clone();
    another.submission_id = Uuid::new_v4().to_string();
    assert!(next
        .submit_linked_with(
            &another,
            || Ok(()),
            || Ok(PDF.to_vec()),
            &mut replay,
            &wrong_parent
        )
        .is_err());
    assert!(replay.calls.is_empty());
}

#[test]
fn pjl_matches_existing_copy_and_staple_envelopes_without_rewriting_pdf() {
    let fixture = Fixture::new();
    for (staple, command) in [
        (Staple::None, ""),
        (Staple::StapleTopLeft, "@PJL SET STAPLE=LEFTTOP\r\n"),
        (Staple::StapleTopRight, "@PJL SET STAPLE=RIGHTTOP\r\n"),
        (Staple::StapleDualLeft, "@PJL SET STAPLE=LEFTDOUBLE\r\n"),
        (Staple::StapleDualTop, "@PJL SET STAPLE=TOPDOUBLE\r\n"),
    ] {
        let mut request = fixture.request();
        request.copies = 3;
        request.staple = staple;
        assert_eq!(
            payload(&request, PDF),
            [
                format!("\x1b%-12345X@PJL SET QTY=3\r\n{command}@PJL ENTER LANGUAGE=PDF\r\n")
                    .as_bytes(),
                PDF,
                b"\x1b%-12345X"
            ]
            .concat()
        );
    }
}

#[test]
fn lost_native_acknowledgements_survive_restart_and_only_observe() {
    for stage in ["begin", "write", "end"] {
        let fixture = Fixture::new();
        let request = fixture.request();
        let store = fixture.store();
        let mut spool = Fake {
            crash: stage,
            ..Fake::default()
        };
        assert!(catch_unwind(AssertUnwindSafe(|| submit(&store, &request, &mut spool))).is_err());
        drop(store);
        let store = fixture.store();
        let mut replay = Fake::default();
        let receipt = submit(&store, &request, &mut replay);
        assert_eq!(receipt.state, SubmissionState::Uncertain);
        assert!(!receipt.end_doc_confirmed);
        assert!(replay.calls.is_empty());
        let mut observer = Fake::default();
        let observed = store.observe_with(&request, &mut observer).unwrap();
        assert_eq!(observer.calls, ["open", "observe", "close"]);
        assert_eq!(observed.spool_job_id, Some(701));
        assert_eq!(observed.state, SubmissionState::Uncertain); // Even reported PRINTED is not EndDoc or physical proof.
        assert!(!observed.end_doc_confirmed);
    }
}

#[test]
fn failed_partial_and_unacknowledged_submissions_never_claim_completion() {
    for stage in ["open", "begin", "write", "end"] {
        let fixture = Fixture::new();
        let request = fixture.request();
        let mut spool = Fake {
            fail: stage,
            ..Fake::default()
        };
        let receipt = submit(&fixture.store(), &request, &mut spool);
        assert_eq!(
            receipt.state,
            if stage == "open" {
                SubmissionState::NotSubmitted
            } else {
                SubmissionState::Uncertain
            }
        );
        assert!(!receipt.end_doc_confirmed);
        assert!(!spool.calls.contains(&"begin") || stage != "open");
        assert!(!spool.calls.contains(&"end") || stage == "end");
        let mut replay = Fake::default();
        submit(&fixture.store(), &request, &mut replay);
        assert!(replay.calls.is_empty());
    }
    let fixture = Fixture::new();
    let request = fixture.request();
    let mut spool = Fake {
        short: true,
        ..Fake::default()
    };
    let receipt = submit(&fixture.store(), &request, &mut spool);
    assert_eq!(receipt.state, SubmissionState::Uncertain);
    assert_eq!(receipt.bytes_written, 7);
    assert!(spool.calls.contains(&"abort"));
    assert!(!spool.calls.contains(&"end"));
}

#[test]
fn cleanup_failure_does_not_erase_acknowledged_end_doc() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let mut spool = Fake {
        fail: "close",
        ..Fake::default()
    };
    let receipt = submit(&fixture.store(), &request, &mut spool);
    assert_eq!(receipt.state, SubmissionState::Submitted);
    assert!(receipt.cleanup_failed);
    assert!(receipt.end_doc_confirmed);
}

#[test]
fn missing_recycled_or_changed_printer_evidence_never_causes_takeover() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    let original = submit(&store, &request, &mut Fake::default());
    for state in [
        SpoolState::Missing,
        SpoolState::IdentityMismatch,
        SpoolState::Unavailable,
    ] {
        let mut spool = Fake {
            evidence: Some(SpoolEvidence {
                state: state.clone(),
                ..SpoolEvidence::unavailable(87)
            }),
            ..Fake::default()
        };
        let observed = store.observe_with(&request, &mut spool).unwrap();
        assert_eq!(observed.state, original.state);
        assert_eq!(observed.spool_job_id, original.spool_job_id);
        assert_eq!(observed.spool.unwrap().state, state);
        assert!(!spool.calls.contains(&"begin"));
    }
    let mut changed = Fake {
        target_changed: true,
        ..Fake::default()
    };
    assert_eq!(
        store
            .observe_with(&request, &mut changed)
            .unwrap()
            .spool
            .unwrap()
            .state,
        SpoolState::IdentityMismatch
    );
    assert_eq!(changed.calls, ["open", "close"]);
}

#[test]
fn another_copy_requires_a_new_linked_explicit_duplicate_confirmation() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    let mut lost = Fake {
        crash: "begin",
        ..Fake::default()
    };
    assert!(catch_unwind(AssertUnwindSafe(|| submit(&store, &request, &mut lost))).is_err());
    let mut next = request.clone();
    next.submission_id = Uuid::new_v4().to_string();
    let mut spool = Fake::default();
    assert!(matches!(
        store.submit_with(&next, || Ok(()), || Ok(PDF.to_vec()), &mut spool),
        Ok(PrintOutcome::Refused(PrintRejection {
            reason: PrintRejectionReason::PreviousSubmissionRequired,
            ..
        }))
    ));
    assert!(spool.calls.is_empty());
    next.replaces = Some(request.submission_id.clone());
    next.duplicate_risk_confirmed = true;
    let receipt = submit(&store, &next, &mut spool);
    assert_eq!(receipt.state, SubmissionState::Submitted);
    assert_eq!(
        receipt.request.replaces,
        Some(request.submission_id.clone())
    );
    assert_eq!(store.history_with(&request.selection).unwrap().len(), 2);
    let before = spool.calls.len();
    submit(&store, &next, &mut spool);
    assert_eq!(before, spool.calls.len());
}

#[test]
fn changed_identity_body_person_or_service_cannot_reuse_a_claim() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    submit(&store, &request, &mut Fake::default());
    for field in [
        "printer", "copies", "actor", "instance", "artifact", "staple",
    ] {
        let mut changed = request.clone();
        match field {
            "printer" => changed.printer_name = "Other queue".into(),
            "copies" => changed.copies = 2,
            "actor" => changed.selection.context.actor_sid = "S-1-5-21-1-2-3-1002".into(),
            "instance" => changed.selection.context.instance_id = Uuid::new_v4().to_string(),
            "artifact" => changed.selection.artifact.sha256 = "f".repeat(64),
            _ => changed.staple = Staple::StapleTopLeft,
        }
        let mut spool = Fake::default();
        assert!(store
            .submit_with(&changed, || Ok(()), || panic!("Changed replay"), &mut spool)
            .is_err());
        assert!(spool.calls.is_empty());
    }
    let mut other = request.selection.clone();
    other.context.actor_sid = "S-1-5-21-1-2-3-1002".into();
    assert!(store.history_with(&other).unwrap().is_empty());
}

#[test]
fn authorization_or_original_failure_precedes_intent_and_windows() {
    for deny_auth in [false, true] {
        let fixture = Fixture::new();
        let request = fixture.request();
        let store = fixture.store();
        let mut spool = Fake::default();
        let result = store.submit_with(
            &request,
            || {
                if deny_auth {
                    Err("Actual service actor refused")
                } else {
                    Ok(())
                }
            },
            || Err("Changed original"),
            &mut spool,
        );
        if deny_auth {
            assert!(result.is_err());
        } else {
            assert!(matches!(
                result,
                Ok(PrintOutcome::Refused(PrintRejection {
                    reason: PrintRejectionReason::OriginalUnavailable,
                    ..
                }))
            ));
        }
        assert!(!store.folder(&request.submission_id).exists());
        assert!(spool.calls.is_empty());
    }
}

fn copy_tree(source: &Path, target: &Path) {
    fs::create_dir_all(target).unwrap();
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy_tree(&entry.path(), &target.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), target.join(entry.file_name())).unwrap();
        }
    }
}

#[test]
fn real_machine_proof_refuses_a_copied_store_even_on_this_computer() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    submit(&store, &request, &mut Fake::default());
    let copy = Fixture::new();
    let other = PrintStore::new(&copy.root, fixture.instance).unwrap();
    copy_tree(&store.root, &other.root);
    assert!(other.history_with(&request.selection).is_err());
    assert_eq!(store.history_with(&request.selection).unwrap().len(), 1);
}

#[test]
fn missing_or_damaged_proof_and_modified_records_fail_closed_without_repair() {
    for kind in ["missing", "proof", "event"] {
        let fixture = Fixture::new();
        let request = fixture.request();
        let store = fixture.store();
        let receipt = submit(&store, &request, &mut Fake::default());
        let path = if kind == "event" {
            store
                .folder(&request.submission_id)
                .join(format!("{:03}.bin", receipt.revision))
        } else {
            store.root.join("device.bin")
        };
        let bytes = fs::read(&path).unwrap();
        fs::copy(&path, fixture.root.join("preserved-before-negative.bin")).unwrap();
        if kind == "missing" {
            fs::rename(&path, fixture.root.join("missing-device-proof.bin")).unwrap();
        } else {
            let mut changed = bytes.clone();
            let end = changed.len() - 1;
            changed[end] ^= 1;
            fs::write(&path, &changed).unwrap();
        }
        let mut spool = Fake::default();
        assert!(store
            .submit_with(&request, || Ok(()), || Ok(PDF.to_vec()), &mut spool)
            .is_err());
        assert!(spool.calls.is_empty());
        assert_eq!(
            fs::read(fixture.root.join("preserved-before-negative.bin")).unwrap(),
            bytes
        );
    }
}

#[test]
fn independent_windows_share_one_actual_work_lock() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let other = fixture.store();
    let held = store.lock().unwrap();
    assert!(other.history_with(&fixture.request().selection).is_err());
    let mut spool = Fake::default();
    assert!(other
        .submit_with(
            &fixture.request(),
            || Ok(()),
            || Ok(PDF.to_vec()),
            &mut spool
        )
        .is_err());
    assert!(spool.calls.is_empty());
    drop(held);
    assert!(other
        .history_with(&fixture.request().selection)
        .unwrap()
        .is_empty());
}

#[test]
fn invalid_requests_are_rejected_without_native_or_journal_work() {
    let fixture = Fixture::new();
    let store = fixture.store();
    for field in [
        "zero-id",
        "uppercase-id",
        "nul-printer",
        "copies",
        "pdf",
        "parent",
    ] {
        let mut request = fixture.request();
        match field {
            "zero-id" => request.submission_id = Uuid::nil().to_string(),
            "uppercase-id" => request.submission_id = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA".into(),
            "nul-printer" => request.printer_name.push('\0'),
            "copies" => request.copies = 0,
            "pdf" => request.direct_pdf_confirmed = false,
            _ => request.replaces = Some(Uuid::new_v4().to_string()),
        }
        let mut spool = Fake::default();
        assert!(store
            .submit_with(&request, || Ok(()), || Ok(PDF.to_vec()), &mut spool)
            .is_err());
        assert!(spool.calls.is_empty());
    }
    assert_eq!(fs::read_dir(&store.root).unwrap().count(), 2); // Proof/lock only; no intent.
}

#[test]
fn a_copied_pending_webview_intent_cannot_start_on_another_device() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let copy = Fixture::new();
    let other = PrintStore::new(&copy.root, fixture.instance).unwrap();
    let mut spool = Fake::default();
    assert!(other
        .submit_with(&request, || Ok(()), || Ok(PDF.to_vec()), &mut spool)
        .is_err());
    assert!(spool.calls.is_empty());
    assert!(!other.folder(&request.submission_id).exists());
}

#[test]
fn durable_end_doc_survives_loss_of_the_final_response() {
    for stage in ["observe", "close"] {
        let fixture = Fixture::new();
        let request = fixture.request();
        let store = fixture.store();
        let mut spool = Fake {
            crash: stage,
            ..Fake::default()
        };
        assert!(catch_unwind(AssertUnwindSafe(|| submit(&store, &request, &mut spool))).is_err());
        let mut replay = Fake::default();
        let recovered = submit(&fixture.store(), &request, &mut replay);
        assert_eq!(recovered.state, SubmissionState::Submitted);
        assert!(recovered.end_doc_confirmed);
        assert_eq!(recovered.bytes_written, recovered.bytes_expected);
        assert!(replay.calls.is_empty());
    }
}

#[test]
fn observation_history_is_bounded_without_hiding_the_last_receipt() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    submit(&store, &request, &mut Fake::default());
    let device = print_identity::device(&store.root, store.instance).unwrap();
    let (intent, mut event) = store.load(&request.submission_id, device).unwrap();
    while event.revision < EVENTS {
        store
            .append(&request.submission_id, device, &mut event)
            .unwrap();
    }
    let mut observer = Fake::default();
    assert!(store.observe_with(&request, &mut observer).is_err());
    assert!(observer.calls.is_empty());
    let mut replay = Fake::default();
    let result = submit(&store, &request, &mut replay);
    assert_eq!(result, PrintStore::receipt(intent, event));
    assert!(replay.calls.is_empty());
}

#[test]
fn full_history_refuses_new_windows_work_and_keeps_exact_replay_available() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    let original = submit(&store, &request, &mut Fake::default());
    let device = print_identity::device(&store.root, store.instance).unwrap();
    for _ in 1..HISTORY {
        let next = fixture.request();
        let folder = store.folder(&next.submission_id);
        fs::create_dir(&folder).unwrap();
        let intent = Intent {
            version: 1,
            device_id: device,
            request: next.clone(),
        };
        write_new(
            &folder.join("intent.bin"),
            &seal(&intent, device, &next.submission_id, "intent").unwrap(),
        )
        .unwrap();
        let mut event = Event {
            revision: 0,
            observed_at: 0,
            step: Step::Intent,
            target: None,
            spool_job_id: None,
            bytes_expected: PDF.len() as u64 + payload(&next, &[]).len() as u64,
            bytes_written: 0,
            end_doc_confirmed: false,
            win32_error: None,
            cleanup_failed: false,
            spool: None,
        };
        store
            .append(&next.submission_id, device, &mut event)
            .unwrap();
    }
    let mut spool = Fake::default();
    assert!(matches!(
        store.submit_with(
            &fixture.request(),
            || Ok(()),
            || panic!("Full history must stop before original reads"),
            &mut spool
        ),
        Ok(PrintOutcome::Refused(PrintRejection {
            reason: PrintRejectionReason::HistoryFull,
            ..
        }))
    ));
    assert!(spool.calls.is_empty());
    assert_eq!(submit(&store, &request, &mut spool), original);
    assert!(spool.calls.is_empty());
    assert_eq!(store.intents(device).unwrap().len(), HISTORY);
}

#[test]
fn real_record_integrity_binds_device_submission_and_record_kind() {
    let fixture = Fixture::new();
    let request = fixture.request();
    let store = fixture.store();
    let receipt = submit(&store, &request, &mut Fake::default());
    let device = print_identity::device(&store.root, store.instance).unwrap();
    let path = store.folder(&request.submission_id).join("intent.bin");
    assert!(unseal::<Intent>(&path, Uuid::new_v4(), &request.submission_id, "intent").is_err());
    assert!(unseal::<Intent>(&path, device, &Uuid::new_v4().to_string(), "intent").is_err());
    assert!(unseal::<Intent>(&path, device, &request.submission_id, "event").is_err());
    let event = store
        .folder(&request.submission_id)
        .join(format!("{:03}.bin", receipt.revision));
    let link = fixture.root.join("linked-negative.bin");
    fs::hard_link(&event, &link).unwrap();
    assert!(store.history_with(&request.selection).is_err());
}
