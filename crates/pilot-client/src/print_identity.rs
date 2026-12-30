//! Computer- and physical-store-bound proof, not a portable UUID adoption file.
use crate::device_files::{read, resolved_path, write_new};
use crate::protected_bytes::{self, Scope};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use uuid::Uuid;

const FAILURE: &str = "Print device identity is unavailable or belongs to another store";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    version: u8,
    device_id: Uuid,
    instance: Uuid,
    physical_store: String,
}

fn transform(bytes: &[u8], decrypt: bool) -> Result<Vec<u8>, &'static str> {
    protected_bytes::transform(bytes, decrypt, Scope::Machine).map_err(|_| FAILURE)
}

pub(crate) fn seal(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    transform(bytes, false)
}
pub(crate) fn unseal(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    transform(bytes, true)
}

/// Caller holds the exclusive store lock and its verified directory handle.
pub(crate) fn device(root: &Path, instance: Uuid) -> Result<Uuid, &'static str> {
    let physical_store = resolved_path(&crate::device_files::directory(root)?)?
        .to_str()
        .ok_or(FAILURE)?
        .to_owned();
    let path = root.join("device.bin");
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // A missing proof alongside any history is never an invitation to
            // adopt that history under a fresh identity.
            for entry in fs::read_dir(root).map_err(|_| FAILURE)? {
                if entry.map_err(|_| FAILURE)?.file_name() != ".lock" {
                    return Err(FAILURE);
                }
            }
            let value = Identity {
                version: 1,
                device_id: Uuid::new_v4(),
                instance,
                physical_store: physical_store.clone(),
            };
            write_new(
                &path,
                &transform(&serde_json::to_vec(&value).map_err(|_| FAILURE)?, false)?,
            )?;
        }
        Err(_) => return Err(FAILURE),
        Ok(_) => {}
    }
    let (_held, bytes) = read(&path, 16 * 1024)?;
    let identity: Identity =
        serde_json::from_slice(&transform(&bytes, true)?).map_err(|_| FAILURE)?;
    if identity.version != 1
        || identity.device_id.is_nil()
        || identity.instance != instance
        || identity.physical_store != physical_store
    {
        return Err(FAILURE);
    }
    Ok(identity.device_id)
}
