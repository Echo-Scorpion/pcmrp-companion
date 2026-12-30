mod browser;

use super::*;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs};

fn pair() -> Pair {
    Pair {
        source: "en".to_owned(),
        target: "es".to_owned(),
    }
}
/// Run only against the isolated build tree with a separately supplied manifest
/// pin. Exercises the same file locks, child process, empty environment, bounded
/// replies and timeout used by the desktop. No WebView, account or service.
#[test]
#[ignore = "requires the isolated model build and synthetic mono 16 kHz fixture"]
fn packaged_language_examples_end_to_end() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let root = std::env::var_os("COMPANION_TEST_MODEL_BUILD").expect("staged package");
    let root = Path::new(&root);
    let pin = std::env::var("COMPANION_TEST_MODEL_PIN").expect("independent manifest hash");
    let audio =
        fs::read(std::env::var_os("COMPANION_TEST_VOICE_PCM").expect("synthetic PCM")).unwrap();
    let job = Job {
        id: Uuid::new_v4(),
        stop: Arc::new(AtomicBool::new(false)),
    };
    let translated = translate(
        root,
        &pin,
        &pair(),
        &[
            "Inspect the bracket.".into(),
            "Count 12 washers.".into(),
            "Part 617894".into(),
        ],
        &job,
    )
    .expect("translate with pinned worker");
    let rows = translated["translations"].as_array().unwrap();
    assert_eq!(rows[0], "Inspeccione el soporte.");
    assert!(rows[1].as_str().unwrap().contains("12"));
    assert!(rows[2].as_str().unwrap().contains("617894"));
    let speech = voice::transcribe(root, &pin, "en", STANDARD.encode(audio), &job)
        .expect("synthetic narration");
    let lines = speech["segments"].as_array().unwrap();
    assert_eq!(lines.len(), 4);
    assert!(lines[2]["text"].as_str().unwrap().contains("12 washers"));
    let draft = |data: Value| {
        let req: writer::Draft = serde_json::from_value(data).unwrap();
        req.run(root, &pin, &job).expect("bounded local drafting")
    };
    let words =
        draft(json!({"kind":"polish","language":"en","text":"Um, chekc teh blue lable on TB-30."}));
    let options = words["options"].as_array().unwrap();
    assert_eq!(options.len(), 3);
    assert!(options
        .iter()
        .all(|s| s.as_str().unwrap().contains("the blue label on TB-30")));
    let mut image = vec![255_u8; 512 * 512 * 3];
    for y in 80..410 {
        for x in 80..410 {
            let i = (y * 512 + x) * 3;
            image[i..i + 3].copy_from_slice(&[0, 0, 234]);
        }
    }
    let reason = draft(
        json!({"kind":"reason","language":"en","keyPoints":"Check the blue label.","rgb":STANDARD.encode(image)}),
    );
    assert!(reason["reason"].as_str().unwrap().contains("blue label"));
    let quiz = draft(json!({"kind":"quiz","language":"en","steps":[
        {"step":1,"title":"Tray label","instruction":"Check the blue label.","expected":"The label is readable.","warning":""},
        {"step":2,"title":"Washer count","instruction":"Count 12 washers in TB-30.","expected":"The count matches the card.","warning":""},
        {"step":3,"title":"Complete the entry","instruction":"Record the lot.","expected":"The record is saved.","warning":""}
    ]}));
    assert_eq!(quiz["questions"].as_array().unwrap().len(), 5);
}

#[test]
fn additional_model_requires_a_distinct_supported_pair_and_fixed_download_request() {
    let mut pair = pair();
    assert!(!extra_pair(&pair));
    pair.target = "ja".into();
    assert!(extra_pair(&pair));
    for denied in ["en-US", "en", "sv-XX/..", "zz", "en-GB", "EN", "en;fr"] {
        pair.target = denied.into();
        assert!(!extra_pair(&pair));
    }
    pair.source = "zh-TW".into();
    pair.target = "en".into();
    assert!(extra_pair(&pair));
    pair.source = "xy".into();
    assert!(!extra_pair(&pair));
    let body = json!({"action":"get_languages","id":Uuid::new_v4(),"consent":true});
    assert!(serde_json::from_value::<Command>(body.clone()).is_ok());
    let context = ServiceContext {
        instance_id: "test".into(),
        actor_sid: "author".into(),
    };
    assert!(Job::download(Uuid::new_v4(), &context, false).is_err());
    for field in ["source", "folder", "url", "path", "texts", "pin", "token"] {
        let mut extra = body.clone();
        extra[field] = json!("forbidden");
        assert!(serde_json::from_value::<Command>(extra).is_err());
    }
    assert!(serde_json::from_value::<Command>(
        json!({"action":"get_languages","id":Uuid::new_v4()})
    )
    .is_err());
    assert!(serde_json::from_value::<Command>(json!({"action":"language_status"})).is_ok());
}

#[test]
#[ignore = "requires a private release fixture and the four pinned multilingual data files"]
fn offline_extra_language_through_the_packaged_worker() {
    let directory = std::env::var_os("COMPANION_TEST_MODEL_BUILD").expect("worker");
    let root = Path::new(&directory);
    let pin = std::env::var("COMPANION_TEST_MODEL_PIN").expect("worker pin");
    let extra = std::env::var_os("COMPANION_TEST_LANGUAGE_DATA").expect("data");
    let job = Job {
        id: Uuid::new_v4(),
        stop: Arc::new(AtomicBool::new(false)),
    };
    let pack = languages::verify_fixture(Path::new(&extra), &job.stop).expect("data package");
    let pair = Pair {
        source: "en".into(),
        target: "de".into(),
    };
    let request = serde_json::to_vec(&json!({
        "source":pair.source, "target":pair.target, "texts":["Check the plate.", "Read the label."]
    }))
    .unwrap();
    let bytes = exchange_with_data(root, &pin, Model::ExtraText, request, &job, Some(&pack))
        .expect("offline translation");
    let result = reply(&bytes, 2).expect("review text");
    assert!(result["translations"][0]
        .as_str()
        .is_some_and(|text| text != "Check the plate."));
    assert!(result["translations"][1]
        .as_str()
        .is_some_and(|text| text != "Read the label."));
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn accepts_only_absolute_system_drive_paths_before_accessing_the_bundle() {
    for root in [r"C:\App\translation", r"\\?\C:\App\translation"] {
        assert!(bundle::system_path(Path::new(root), "c:"));
    }
    for root in [
        r"C:App\translation",
        r"D:\App\translation",
        r"\\example.invalid\share\translation",
        r"\\?\UNC\example.invalid\share\translation",
    ] {
        assert!(!bundle::system_path(Path::new(root), "C:"));
    }
    assert!(!bundle::system_path(
        Path::new(r"\\example.invalid\share\translation"),
        r"\\example.invalid\share"
    ));
}

#[test]
fn approves_only_the_exact_pinned_bundle_and_direct_pair() {
    let root = std::env::temp_dir().join(format!("translation-fixture-{}", Uuid::new_v4()));
    fs::create_dir_all(root.join("models/en/es")).unwrap();
    let mut files = BTreeMap::new();
    for path in [
        "translate.exe",
        "models/en/es/model.bin",
        "models/en/es/config.json",
        "models/en/es/source.spm",
        "models/en/es/target.spm",
    ] {
        fs::write(root.join(path), path.as_bytes()).unwrap();
        files.insert(path, digest(path.as_bytes()));
    }
    let manifest = json!({"format":"companion-ct2-v1","files":files}).to_string();
    fs::write(root.join("manifest.json"), &manifest).unwrap();
    let pin = digest(manifest.as_bytes());
    let stop = AtomicBool::new(false);
    // Synthetic files are opened for validation only. Never spawn the fixture.
    assert!(bundle::verify(&root, &pin, Model::Text(&pair()), &stop).is_ok());
    assert!(bundle::verify(&root, &"f".repeat(64), Model::Text(&pair()), &stop).is_err());
    let other = Pair {
        source: "es".to_owned(),
        target: "en".to_owned(),
    };
    assert!(bundle::verify(&root, &pin, Model::Text(&other), &stop).is_err());
    let bad = Pair {
        source: "..".to_owned(),
        target: "es".to_owned(),
    };
    assert!(bundle::verify(&root, &pin, Model::Text(&bad), &stop).is_err());
    fs::write(root.join("unlisted.dll"), "extra").unwrap();
    assert!(bundle::verify(&root, &pin, Model::Text(&pair()), &stop).is_err());
    fs::remove_file(root.join("unlisted.dll")).unwrap();
    stop.store(true, Ordering::Release);
    assert!(bundle::verify(&root, &pin, Model::Text(&pair()), &stop).is_err());
    stop.store(false, Ordering::Release);
    fs::write(root.join("models/en/es/model.bin"), "changed").unwrap();
    assert!(bundle::verify(&root, &pin, Model::Text(&pair()), &stop).is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn speech_is_advertised_only_for_the_bundled_vocabulary() {
    let root = std::env::temp_dir().join(format!("speech-fixture-{}", Uuid::new_v4()));
    fs::create_dir_all(root.join("voice")).unwrap();
    let mut files = BTreeMap::new();
    for (path, contents) in [
        ("translate.exe", "stub"),
        ("voice/model.bin", "fixture"),
        ("voice/config.json", "{}"),
        ("voice/vocabulary.txt", "<|en|>\n<|es|>\n"),
    ] {
        fs::write(root.join(path), contents).unwrap();
        files.insert(path, digest(contents.as_bytes()));
    }
    let manifest = json!({"format":"companion-ct2-v1","files":files}).to_string();
    let pin = digest(manifest.as_bytes());
    fs::write(root.join("manifest.json"), &manifest).unwrap();
    let stop = AtomicBool::new(false);
    for language in ["es-MX", "en"] {
        assert!(bundle::available(&root, &pin, Model::Speech(language)));
        assert!(bundle::verify(&root, &pin, Model::Speech(language), &stop).is_ok());
    }
    for language in ["Es", "es-xx", "ee-", "de", "..", "en/../es", ""] {
        assert!(!bundle::available(&root, &pin, Model::Speech(language)));
        assert!(bundle::verify(&root, &pin, Model::Speech(language), &stop).is_err());
    }
    assert!(!bundle::available(&root, &pin, Model::Text(&pair())));
    fs::write(root.join("voice/model.bin"), "changed").unwrap();
    assert!(bundle::verify(&root, &pin, Model::Speech("en"), &stop).is_err());
    fs::remove_file(root.join("voice/config.json")).unwrap();
    assert!(!bundle::available(&root, &pin, Model::Speech("en")));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn accepts_only_the_language_and_bounded_audio_input_contract() {
    let request =
        json!({"action":"transcribe","id":Uuid::new_v4(),"language":"es-MX","pcm":"AAAA"});
    assert!(serde_json::from_value::<Command>(request.clone()).is_ok());
    for key in [
        "executable",
        "model",
        "url",
        "recording",
        "sampleRate",
        "path",
    ] {
        let mut unsafe_request = request.clone();
        unsafe_request[key] = json!("other");
        assert!(serde_json::from_value::<Command>(unsafe_request).is_err());
    }
    assert!(
        serde_json::from_value::<Command>(json!({"action":"speech_status","language":"en"}))
            .is_ok()
    );
}

#[test]
fn drafts_accept_one_supported_task_and_no_runtime_settings() {
    let args = json!({"kind":"polish","language":"en","text":"Check the tray."});
    let action = json!({"action":"draft","id":Uuid::new_v4(),"request":args});
    assert!(serde_json::from_value::<Command>(action.clone()).is_ok());
    for key in [
        "executable",
        "url",
        "folder",
        "args",
        "temperature",
        "image",
        "audio",
        "rgb",
    ] {
        let mut broken = action.clone();
        broken["request"][key] = json!("forbidden");
        assert!(serde_json::from_value::<Command>(broken).is_err());
    }
    for kind in ["polish", "reason", "quiz"] {
        assert!(serde_json::from_value::<Command>(
            json!({"action":"writer_status","language":"en","kind":kind})
        )
        .is_ok());
    }
    assert!(serde_json::from_value::<Command>(
        json!({"action":"writer_status","language":"en","kind":"chat"})
    )
    .is_err());
}

#[test]
fn draft_images_and_questions_are_bounded_and_sources_are_preserved() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let decode = |v: Value| serde_json::from_value::<writer::Draft>(v).unwrap();
    let picture = |bytes| {
        decode(
            json!({"kind":"reason","language":"en-US","keyPoints":"Look at the tray.","rgb":STANDARD.encode(vec![0u8;bytes])}),
        )
    };
    assert!(picture(512 * 512 * 3).payload().is_ok());
    assert!(picture(512 * 512 * 3 - 1).payload().is_err());
    assert!(picture(512 * 512 * 3 + 1).payload().is_err());
    let steps = json!([{"step":1,"title":"Tray","instruction":"Check the tray.","expected":"Ready","warning":""},{"step":2,"title":"Record","instruction":"Write the code.","expected":"Saved","warning":""}]);
    let quiz = decode(json!({"kind":"quiz","language":"en","steps":steps}));
    assert!(quiz.payload().is_ok());
    assert!(matches!(quiz.grant(), Grant::Quiz));
    let mut invalid = steps.clone();
    invalid[0]["step"] = json!(2);
    assert!(
        decode(json!({"kind":"quiz","language":"en","steps":invalid}))
            .payload()
            .is_err()
    );
    let mut questions=(0..5).map(|n|json!({"step":1,"prompt":format!("Question {n}"),"choices":["Tray","Record","Saved"],"correct":0})).collect::<Vec<_>>();
    let reply = |qs: &[Value]| serde_json::to_vec(&json!({"questions":qs})).unwrap();
    assert!(quiz.result(&reply(&questions)).is_ok());
    assert!(quiz.result(&reply(&questions[1..])).is_err());
    questions[3]["correct"] = json!(1);
    assert!(quiz.result(&reply(&questions)).is_err());
    questions[3]["correct"] = json!(0);
    questions[2]["choices"][2] = json!("Unsourced");
    assert!(quiz.result(&reply(&questions)).is_err());
}
#[test]
fn draft_output_rejects_cross_task_responses_and_extra_fields() {
    let draft: writer::Draft =
        serde_json::from_value(json!({"kind":"polish","language":"en","text":"Check the tray."}))
            .unwrap();
    assert!(matches!(draft.grant(), Grant::Author));
    assert!(draft
        .result(br#"{"options":["Look","Read","See"]}"#)
        .is_ok());
    for bad in [
        br#"{"options":["One","Two","One"]}"#.as_slice(),
        br#"{"options":["One","Two","Three"],"log":1}"#,
        br#"{"reason":"Unknown"}"#,
        br#"{"options":["Check the tray.","Two","Three"]}"#,
    ] {
        assert!(draft.result(bad).is_err());
    }
}

#[test]
fn rejects_unknown_arguments_and_partial_or_excess_output() {
    for key in ["path", "executable", "model", "url", "shell"] {
        let mut action = json!({"action":"availability","source":"en","target":"es"});
        action[key] = json!("other");
        assert!(serde_json::from_value::<Command>(action).is_err());
    }
    assert!(reply(br#"{"translations":["Uno","Dos"]}"#, 2).is_ok());
    assert!(reply(br#"{"translations":["Uno"]}"#, 2).is_err());
    assert!(reply(br#"{"translations":[""]}"#, 1).is_err());
    assert!(reply(br#"{"translations":["Uno"],"log":"other"}"#, 1).is_err());
    assert!(reply(&vec![0; MAX_REPLY + 1], 1).is_err());
}

#[test]
fn cancellation_is_bound_to_the_active_request_and_current_actor() {
    let context = ServiceContext {
        instance_id: Uuid::new_v4().to_string(),
        actor_sid: "S-1-5-21-1-2-3-1".into(),
    };
    let id = Uuid::new_v4();
    let work = Job::reserve(id, &context).unwrap();
    assert!(Job::reserve(id, &context).is_err());
    cancel(Uuid::new_v4(), &context);
    let mut other = context.clone();
    other.actor_sid.push('2');
    cancel(id, &other);
    assert!(!work.stop.load(Ordering::Acquire));
    cancel(id, &context);
    assert!(work.stop.load(Ordering::Acquire));
    drop(work);
    assert!(Job::reserve(Uuid::new_v4(), &context).is_ok());
}
