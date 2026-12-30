//! DPAPI for private workstation properties. Print ownership is machine-wide.
//! Employee library choices stay tied to the current Windows profile.
use std::ptr;
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

pub(crate) enum Scope {
    Machine,
    User,
}
const FAILURE: &str = "Cannot read or protect this workstation property";

// The returned allocation belongs to Windows, including when decrypting.
struct Blob(CRYPT_INTEGER_BLOB);
impl Drop for Blob {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            // SAFETY: DPAPI allocated this buffer; ownership is released once.
            unsafe { LocalFree(self.0.pbData.cast()) };
        }
    }
}

pub(crate) fn transform(
    bytes: &[u8],
    decrypt: bool,
    scope: Scope,
) -> Result<Vec<u8>, &'static str> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| FAILURE)?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = Blob(CRYPT_INTEGER_BLOB::default());
    // SAFETY: input lives through this synchronous call; DPAPI reads it and
    // initializes output. Null prompt plus UI_FORBIDDEN never asks for secrets.
    let success = unsafe {
        if decrypt {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        } else {
            CryptProtectData(
                &input,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN
                    | match scope {
                        Scope::Machine => CRYPTPROTECT_LOCAL_MACHINE,
                        Scope::User => 0,
                    },
                &mut output.0,
            )
        }
    };
    if success == 0 || output.0.pbData.is_null() || output.0.cbData > 256 * 1024 {
        return Err(FAILURE);
    }
    // SAFETY: DPAPI returned cbData readable bytes; copy before Blob frees them.
    Ok(unsafe { std::slice::from_raw_parts(output.0.pbData, output.0.cbData as usize) }.to_vec())
}
