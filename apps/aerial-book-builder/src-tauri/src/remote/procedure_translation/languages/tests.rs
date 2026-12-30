use super::*;
use std::sync::atomic::AtomicU64;
use uuid::Uuid;

pub(super) struct Scratch(pub(super) PathBuf);
impl Scratch {
    pub(super) fn new() -> Self {
        let p = std::env::temp_dir().join(format!("companion-translation-test-{}", Uuid::new_v4()));
        fs::create_dir(&p).expect("private test directory");
        Self(p)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        // Tests create only the files below this unique directory.
        fs::remove_dir_all(&self.0).expect("remove temporary data");
    }
}

fn fixture() -> [Pin; 2] {
    ["config.json", "model.bin"].map(|name| Pin {
        name,
        size: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        xet: None,
    })
}

#[test]
fn fixed_source_requires_all_four_names_sizes_and_pins() {
    assert_eq!(PINS.iter().map(|item| item.size).sum::<u64>(), BYTES);
    assert_eq!(BYTES, 2_960_113_496);
    assert_eq!(PINS.len(), 4);
    for pin in PINS {
        assert!(pin.sha256.len() == 64 && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(matches!(
            pin.name,
            "config.json" | "shared_vocabulary.json" | "model.bin" | "spiece.model"
        ));
    }
}

#[test]
fn installation_resumes_only_whole_pinned_files_and_does_not_publish_partial_data() {
    let scratch = Scratch::new();
    let stop = AtomicBool::new(false);
    let bytes = AtomicU64::new(0);
    let pins = fixture();
    let root = scratch.0.join(PACK);
    let mut count = 0;
    let fail = install_to(&scratch.0, &pins, &stop, &bytes, |_, emit| {
        count += 1;
        emit(b"a")?;
        if count == 2 {
            return Err(DOWNLOAD);
        }
        emit(b"bc")
    });
    assert_eq!(fail, Err(DOWNLOAD));
    assert_eq!(fs::read(root.join("config.json")).unwrap(), b"abc");
    assert!(!root.join("model.bin").exists());
    assert!(!scratch.0.join(PART).exists());
    assert!(verified(&root, &pins, &stop).is_err());
    install_to(&scratch.0, &pins, &stop, &bytes, |pin, emit| {
        assert_eq!(pin.name, "model.bin");
        emit(b"abc")
    })
    .unwrap();
    assert_eq!(bytes.load(Ordering::Acquire), 6);
    let active = verified(&root, &pins, &stop).unwrap();
    assert_eq!(active.root, root);
    assert!(fs::write(root.join("config.json"), b"bad").is_err());
    assert!(fs::rename(&root, scratch.0.join("moved")).is_err());
    assert_eq!(fs::read(root.join("model.bin")).unwrap(), b"abc");
    drop(active);
    fs::write(root.join("model.bin"), b"abcx").unwrap();
    assert!(checked(&root, &pins, None).is_err());
    fs::write(root.join("model.bin"), b"xyz").unwrap();
    assert!(checked(&root, &pins, None).is_ok());
    assert!(verified(&root, &pins, &stop).is_err());
    install_to(&scratch.0, &pins, &stop, &bytes, |pin, emit| {
        assert_eq!(pin.name, "model.bin");
        emit(b"abc")
    })
    .unwrap();
    assert!(verified(&root, &pins, &stop).is_ok());
}

#[test]
fn rejects_injected_entries_hardlinks_truncation_overruns_corruption_and_cancel() {
    let scratch = Scratch::new();
    let root = scratch.0.join(PACK);
    fs::create_dir(&root).unwrap();
    let pins = fixture();
    let stop = AtomicBool::new(false);
    let bytes = AtomicU64::new(0);
    for data in [b"ab".as_slice(), b"abcd", b"xyz"] {
        assert!(install_to(&scratch.0, &pins, &stop, &bytes, |_, emit| emit(data)).is_err());
        assert!(!scratch.0.join(PART).exists());
        assert!(!root.join("config.json").exists());
    }
    assert_eq!(
        install_to(&scratch.0, &pins, &stop, &bytes, |_, emit| {
            emit(b"ab")?;
            stop.store(true, Ordering::Release);
            emit(b"c")
        }),
        Err(FAILED)
    );
    assert!(!root.join("config.json").exists());
    stop.store(false, Ordering::Release);
    fs::write(root.join("wrong.file"), b"leave this file alone").unwrap();
    assert!(install_to(&scratch.0, &pins, &stop, &bytes, |_, _| panic!(
        "unexpected network request"
    ))
    .is_err());
    assert_eq!(
        fs::read(root.join("wrong.file")).unwrap(),
        b"leave this file alone"
    );
    fs::remove_file(root.join("wrong.file")).unwrap();
    let original = scratch.0.join("other");
    fs::write(&original, b"abc").unwrap();
    fs::hard_link(&original, root.join("config.json")).unwrap();
    fs::write(root.join("model.bin"), b"abc").unwrap();
    assert!(verified(&root, &pins, &stop).is_err());
    assert!(install_to(&scratch.0, &pins, &stop, &bytes, |_, _| panic!(
        "unexpected network request"
    ))
    .is_err());
    assert_eq!(fs::read(original).unwrap(), b"abc");
}
