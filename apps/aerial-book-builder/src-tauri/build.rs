// Include the exact signed reader in the desktop image. Other builds keep the
// existing open-client bridge and report a missing direct connector explicitly.
fn vault_reader() {
    const KEY: &str = "COMPANION_VAULT_READER_SHA256";
    println!("cargo:rerun-if-env-changed={KEY}");
    let target =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo build directory"))
            .join("VaultReader.bin");
    let bytes = match std::env::var(KEY) {
        Ok(hash) if !hash.is_empty() => {
            use sha2::{Digest, Sha256};
            assert!(std::env::var_os("CARGO_FEATURE_COMPANION_SERVICE_RELEASE").is_some());
            assert!(hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()));
            let source = "release-build/vault/UTEM.Vault.Reader.exe";
            println!("cargo:rerun-if-changed={source}");
            let bytes = std::fs::read(source).expect("Missing signed Vault reader");
            assert!(bytes.starts_with(b"MZ") && bytes.len() <= 16 * 1024 * 1024);
            assert_eq!(
                format!("{:X}", Sha256::digest(&bytes)),
                hash.to_ascii_uppercase(),
                "Signed Vault reader changed before embedding"
            );
            bytes
        }
        _ => Vec::new(),
    };
    std::fs::write(target, bytes).expect("Cannot stage the Vault reader");
}

fn main() {
    vault_reader();
    const PACK: &str = "COMPANION_TRANSLATION_MANIFEST_SHA256";
    println!("cargo:rerun-if-env-changed={PACK}");
    if let Ok(value) = std::env::var(PACK) {
        assert!(std::env::var_os("CARGO_FEATURE_COMPANION_SERVICE_RELEASE").is_some());
        assert!(
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()),
            "Invalid offline language manifest pin"
        );
    }
    if std::env::var_os("CARGO_FEATURE_COMPANION_SERVICE_RELEASE").is_some() {
        // The two products share a crate. winres uses Cargo's version for the
        // visible Windows strings even when Tauri sets a different numeric version.
        let config = std::env::var("TAURI_CONFIG").unwrap_or_default();
        let overrides: serde_json::Value = serde_json::from_str(&config).unwrap_or_default();
        let defaults: serde_json::Value =
            serde_json::from_str(include_str!("tauri.companion.conf.json"))
                .expect("Companion config");
        let version = overrides["version"]
            .as_str()
            .or_else(|| defaults["version"].as_str());
        std::env::set_var(
            "CARGO_PKG_VERSION",
            version.expect("Companion release version"),
        );
    }
    tauri_build::build()
}
