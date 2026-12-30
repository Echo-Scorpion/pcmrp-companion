//! Finite-buffer Winspool adapter. Calls run under actual-work ownership, never UI.
use crate::printing::{
    PrinterCapabilities, PrinterQueue, PrinterTarget, SpoolEvidence, SpoolState, Spooler, Written,
};
use std::{
    mem::{align_of, size_of},
    ptr,
};
use windows_sys::Win32::{
    Foundation::GetLastError,
    Graphics::{
        Gdi::{
            DMPAPER_A4, DMPAPER_A4SMALL, DMPAPER_A4_ROTATED, DMPAPER_LEDGER, DMPAPER_LEGAL,
            DMPAPER_LETTER, DMPAPER_LETTERSMALL, DMPAPER_LETTER_ROTATED, DMPAPER_TABLOID,
        },
        Printing::*,
    },
    Storage::Xps::{DeviceCapabilitiesW, DC_COPIES, DC_PAPERS, DC_STAPLE},
};

const BUFFER_LIMIT: u32 = 8 * 1024 * 1024;
const INVALID: u32 = 13;
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

fn paper_labels(codes: &[u16]) -> Option<Vec<&'static str>> {
    let mut labels = Vec::new();
    for &code in codes {
        let label = match u32::from(code) {
            DMPAPER_LETTER | DMPAPER_LETTERSMALL | DMPAPER_LETTER_ROTATED => "Letter",
            DMPAPER_LEGAL => "Legal",
            DMPAPER_TABLOID | DMPAPER_LEDGER => "Tabloid",
            DMPAPER_A4 | DMPAPER_A4SMALL | DMPAPER_A4_ROTATED => "A4",
            _ => continue,
        };
        if !labels.contains(&label) {
            labels.push(label);
        }
    }
    (!labels.is_empty()).then_some(labels)
}

fn papers(device: &str, port: &str) -> Option<Vec<&'static str>> {
    // DC_PAPERS returns a WORD for each supported paper size. Reserve the
    // complete ID range so a changed count can't outgrow a sizing-call buffer.
    const MAX_CODES: usize = u16::MAX as usize + 1;
    let device = wide(device);
    let port = wide(port);
    // SAFETY: both arguments are live, terminated wide strings. Null output sizes the list.
    let count = unsafe {
        DeviceCapabilitiesW(
            device.as_ptr(),
            port.as_ptr(),
            DC_PAPERS,
            ptr::null_mut(),
            ptr::null(),
        )
    };
    if count <= 0 || count as usize > MAX_CODES {
        return None;
    }
    let mut codes = vec![0u16; MAX_CODES];
    // SAFETY: DC_PAPERS writes WORDs to a live aligned buffer covering the
    // paper ID domain. The strings are terminated and no DEVMODE is supplied.
    let written = unsafe {
        DeviceCapabilitiesW(
            device.as_ptr(),
            port.as_ptr(),
            DC_PAPERS,
            codes.as_mut_ptr(),
            ptr::null(),
        )
    };
    if written != count {
        return None;
    }
    paper_labels(&codes[..count as usize])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_only_known_paper_sizes_without_contacting_a_queue() {
        assert_eq!(paper_labels(&[]), None);
        assert_eq!(paper_labels(&[0, u16::MAX]), None);
        assert_eq!(
            paper_labels(&[1, 1, 3, 4, 5, 9]),
            Some(vec!["Letter", "Tabloid", "Legal", "A4"])
        );
    }
    #[test]
    fn buffers_refuse_overflow_unterminated_and_external_pointers() {
        assert!(Buffer::new(0).is_err());
        assert!(Buffer::new(BUFFER_LIMIT + 1).is_err());
        let buffer = Buffer::new(16).unwrap();
        assert!(buffer.structure::<JOB_INFO_1W>(0).is_err());
        let external = wide("external");
        assert!(buffer.text(external.as_ptr()).is_err());
        let mut buffer = Buffer::new(8).unwrap();
        buffer.words.fill(usize::MAX);
        assert!(buffer.text(buffer.words.as_ptr().cast()).is_err());
    }
    fn info(document: &str) -> (Buffer, JOB_INFO_1W) {
        let mut buffer = Buffer::new(2048).unwrap();
        let words = wide(document);
        let raw = wide("RAW");
        let first = buffer.pointer().cast::<u16>();
        // SAFETY: both terminated strings fit disjointly within the allocation.
        unsafe {
            ptr::copy_nonoverlapping(words.as_ptr(), first, words.len());
            ptr::copy_nonoverlapping(raw.as_ptr(), first.add(512), raw.len());
        }
        let value = JOB_INFO_1W {
            JobId: 701,
            pDocument: first,
            pDatatype: first.wrapping_add(512),
            Status: 0x80,
            TotalPages: 1,
            PagesPrinted: 1,
            ..JOB_INFO_1W::default()
        };
        (buffer, value)
    }
    #[test]
    fn a_recycled_numeric_id_does_not_match_a_different_document() {
        let (buffer, value) = info("another job using recycled ID 701");
        let evidence =
            NativeSpooler::evidence(&buffer, value, "PCMRP Report original-uuid").unwrap();
        assert_eq!(evidence.state, SpoolState::IdentityMismatch);
        assert!(evidence.job_id.is_none());
        assert!(evidence.status_bits.is_none());
        let (buffer, value) = info("PCMRP Report original-uuid");
        let evidence =
            NativeSpooler::evidence(&buffer, value, "PCMRP Report original-uuid").unwrap();
        assert_eq!(evidence.state, SpoolState::Observed);
        assert_eq!(evidence.job_id, Some(701));
        assert_eq!(evidence.status_bits, Some(0x80));
    }
}
fn error() -> u32 {
    // SAFETY: GetLastError reads the calling thread's status.
    let value = unsafe { GetLastError() };
    if value == 0 {
        31
    } else {
        value
    }
}

// usize alignment is sufficient for the pointer/DWORD Winspool structures.
struct Buffer {
    words: Vec<usize>,
    length: usize,
}
impl Buffer {
    fn new(length: u32) -> Result<Self, u32> {
        if length == 0 || length > BUFFER_LIMIT {
            return Err(INVALID);
        }
        Ok(Self {
            words: vec![0; (length as usize).div_ceil(size_of::<usize>())],
            length: length as usize,
        })
    }
    fn pointer(&mut self) -> *mut u8 {
        self.words.as_mut_ptr().cast()
    }
    fn structure<T: Copy>(&self, index: usize) -> Result<T, u32> {
        let start = index.checked_mul(size_of::<T>()).ok_or(INVALID)?;
        if align_of::<T>() > align_of::<usize>() || start + size_of::<T>() > self.length {
            return Err(INVALID);
        }
        // SAFETY: bounds/alignment checked above; native initialized this buffer.
        Ok(unsafe {
            self.words
                .as_ptr()
                .cast::<u8>()
                .add(start)
                .cast::<T>()
                .read()
        })
    }
    fn text(&self, value: *const u16) -> Result<String, u32> {
        if value.is_null() {
            return Ok(String::new());
        }
        let base = self.words.as_ptr() as usize;
        let address = value as usize;
        if address < base
            || address >= base + self.length
            || !address.is_multiple_of(align_of::<u16>())
        {
            return Err(INVALID);
        }
        let count = ((base + self.length - address) / 2).min(2049);
        // SAFETY: pointer lies inside the native output allocation; bounded by
        // its declared length. Strings never escape without being copied.
        let units = unsafe { std::slice::from_raw_parts(value, count) };
        let end = units.iter().position(|unit| *unit == 0).ok_or(INVALID)?;
        String::from_utf16(&units[..end]).map_err(|_| INVALID)
    }
}

#[derive(Default)]
pub(crate) struct NativeSpooler {
    handle: PRINTER_HANDLE,
    active: bool,
}
impl Drop for NativeSpooler {
    fn drop(&mut self) {
        if self.active {
            self.abort();
        }
        self.close();
    }
}

impl NativeSpooler {
    pub(crate) fn capabilities(name: &str) -> Result<PrinterCapabilities, &'static str> {
        // Never let an IPC argument select an arbitrary remote path. Only
        // open an exact match from this user's current Windows queue list.
        let available = Self::printers()?.iter().any(|queue| queue.name == name);
        let mut answer = PrinterCapabilities {
            name: name.to_owned(),
            available,
            max_copies: None,
            staple: None,
            papers: None,
        };
        if !available {
            return Ok(answer);
        }
        let mut spooler = Self::default();
        let Ok(target) = spooler.open(name) else {
            return Ok(answer);
        };
        if target.port.is_empty() || target.name != name {
            return Ok(answer);
        }
        let device = wide(name);
        let port = wide(&target.port);
        // SAFETY: both strings live across the synchronous call. The two
        // scalar capabilities below use no output buffer or DEVMODE.
        let query = |capability| unsafe {
            DeviceCapabilitiesW(
                device.as_ptr(),
                port.as_ptr(),
                capability,
                ptr::null_mut(),
                ptr::null(),
            )
        };
        let copies = query(DC_COPIES);
        let staple = query(DC_STAPLE);
        answer.max_copies = (copies > 0).then_some(copies as u32);
        answer.staple = (staple >= 0).then_some(staple != 0);
        answer.papers = papers(name, &target.port);
        Ok(answer)
    }

    pub(crate) fn printers() -> Result<Vec<PrinterQueue>, &'static str> {
        Self::list().map_err(|_| "Windows printer enumeration is unavailable")
    }
    fn list() -> Result<Vec<PrinterQueue>, u32> {
        let (mut needed, mut returned) = (0, 0);
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        // SAFETY: sizing call has no output buffer; both DWORD outputs are live.
        let ok = unsafe {
            EnumPrintersW(
                flags,
                ptr::null(),
                4,
                ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            )
        };
        if ok != 0 && needed == 0 {
            return Ok(Vec::new());
        }
        if ok == 0 && error() != 122 {
            return Err(error());
        }
        let mut buffer = Buffer::new(needed)?;
        let length = buffer.length as u32;
        // SAFETY: buffer is writable/aligned and has the declared capacity.
        if unsafe {
            EnumPrintersW(
                flags,
                ptr::null(),
                4,
                buffer.pointer(),
                length,
                &mut needed,
                &mut returned,
            )
        } == 0
        {
            return Err(error());
        }
        if returned > 1024 {
            return Err(INVALID);
        }
        let mut queues = Vec::new();
        for index in 0..returned as usize {
            let info: PRINTER_INFO_4W = buffer.structure(index)?;
            let name = buffer.text(info.pPrinterName)?;
            if name.is_empty()
                || name.encode_utf16().count() > 512
                || name.chars().any(char::is_control)
            {
                return Err(INVALID);
            }
            queues.push(PrinterQueue {
                name,
                attributes: info.Attributes,
            });
        }
        queues.sort_by(|left, right| left.name.cmp(&right.name));
        queues.dedup_by(|left, right| left.name == right.name);
        Ok(queues)
    }
    fn target(&mut self) -> Result<PrinterTarget, u32> {
        let mut needed = 0;
        // SAFETY: handle is owned/live; this sizing call has no output buffer.
        unsafe { GetPrinterW(self.handle, 2, ptr::null_mut(), 0, &mut needed) };
        let mut buffer = Buffer::new(needed)?;
        let length = buffer.length as u32;
        // SAFETY: handle remains live; buffer has the declared size/alignment.
        if unsafe { GetPrinterW(self.handle, 2, buffer.pointer(), length, &mut needed) } == 0 {
            return Err(error());
        }
        let info: PRINTER_INFO_2W = buffer.structure(0)?;
        Ok(PrinterTarget {
            name: buffer.text(info.pPrinterName)?,
            server: buffer.text(info.pServerName)?,
            driver: buffer.text(info.pDriverName)?,
            port: buffer.text(info.pPortName)?,
        })
    }
    fn evidence(buffer: &Buffer, info: JOB_INFO_1W, document: &str) -> Result<SpoolEvidence, u32> {
        if info.JobId == 0
            || buffer.text(info.pDocument)? != document
            || buffer.text(info.pDatatype)? != "RAW"
        {
            return Ok(SpoolEvidence {
                state: SpoolState::IdentityMismatch,
                ..SpoolEvidence::unavailable(0)
            });
        }
        Ok(SpoolEvidence {
            state: SpoolState::Observed,
            job_id: Some(info.JobId),
            status_bits: Some(info.Status),
            total_pages: Some(info.TotalPages),
            pages_printed: Some(info.PagesPrinted),
            win32_error: None,
        })
    }
    fn query(&mut self, id: Option<u32>, document: &str) -> Result<SpoolEvidence, u32> {
        let mut needed = 0;
        if let Some(id) = id {
            // SAFETY: owned live handle; sizing query with initialized DWORD.
            unsafe { GetJobW(self.handle, id, 1, ptr::null_mut(), 0, &mut needed) };
            if needed == 0 {
                let code = error();
                if code == 87 || code == 2 {
                    return Ok(SpoolEvidence {
                        state: SpoolState::Missing,
                        ..SpoolEvidence::unavailable(code)
                    });
                }
                return Err(code);
            }
            let mut buffer = Buffer::new(needed)?;
            let length = buffer.length as u32;
            // SAFETY: owned handle and writable native buffer remain live.
            if unsafe { GetJobW(self.handle, id, 1, buffer.pointer(), length, &mut needed) } == 0 {
                return Err(error());
            }
            let info: JOB_INFO_1W = buffer.structure(0)?;
            if info.JobId != id {
                return Err(INVALID);
            }
            return Self::evidence(&buffer, info, document);
        }
        let mut returned = 0;
        // A lost StartDoc acknowledgement has no numeric ID. Search at most
        // 1024 live entries by the unique document identity, never by ID alone.
        // SAFETY: handle/output DWORDs live; sizing call has no output buffer.
        let ok = unsafe {
            EnumJobsW(
                self.handle,
                0,
                1024,
                1,
                ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            )
        };
        if ok != 0 && needed == 0 {
            return Ok(SpoolEvidence {
                state: SpoolState::Missing,
                ..SpoolEvidence::unavailable(0)
            });
        }
        if ok == 0 && error() != 122 {
            return Err(error());
        }
        let mut buffer = Buffer::new(needed)?;
        let length = buffer.length as u32;
        // SAFETY: buffer owns the declared writable region through the call.
        if unsafe {
            EnumJobsW(
                self.handle,
                0,
                1024,
                1,
                buffer.pointer(),
                length,
                &mut needed,
                &mut returned,
            )
        } == 0
        {
            return Err(error());
        }
        if returned > 1024 {
            return Err(INVALID);
        }
        let mut found = None;
        for index in 0..returned as usize {
            let info: JOB_INFO_1W = buffer.structure(index)?;
            if buffer.text(info.pDocument)? == document {
                if found.is_some() {
                    return Err(INVALID);
                }
                found = Some(Self::evidence(&buffer, info, document)?);
            }
        }
        Ok(found.unwrap_or_else(|| {
            if returned == 1024 {
                SpoolEvidence::unavailable(0)
            } else {
                SpoolEvidence {
                    state: SpoolState::Missing,
                    ..SpoolEvidence::unavailable(0)
                }
            }
        }))
    }
}

impl Spooler for NativeSpooler {
    fn open(&mut self, name: &str) -> Result<PrinterTarget, u32> {
        if !self.handle.Value.is_null() {
            return Err(INVALID);
        }
        let name = wide(name);
        // SAFETY: terminated name and output handle live; default printer-use access.
        if unsafe { OpenPrinterW(name.as_ptr(), &mut self.handle, ptr::null()) } == 0 {
            return Err(error());
        }
        self.target()
    }
    fn begin(&mut self, document: &str) -> Result<u32, u32> {
        let (mut document, mut raw) = (wide(document), wide("RAW"));
        let info = DOC_INFO_1W {
            pDocName: document.as_mut_ptr(),
            pOutputFile: ptr::null_mut(),
            pDatatype: raw.as_mut_ptr(),
        };
        // SAFETY: handle/info/strings remain live through synchronous submission.
        let id = unsafe { StartDocPrinterW(self.handle, 1, &info) };
        if id == 0 {
            return Err(error());
        }
        self.active = true;
        Ok(id)
    }
    fn write(&mut self, bytes: &[u8]) -> Written {
        let mut written = 0;
        let Ok(length) = bytes.len().try_into() else {
            return Written {
                bytes: 0,
                error: Some(INVALID),
            };
        };
        // PDF/PJL carries its own page information; no Start/EndPage rewriting.
        // SAFETY: immutable bytes and writable count live through the call.
        let ok = unsafe { WritePrinter(self.handle, bytes.as_ptr().cast(), length, &mut written) };
        Written {
            bytes: written,
            error: (ok == 0).then(error),
        }
    }
    fn end(&mut self) -> Result<(), u32> {
        // SAFETY: owned printer handle has an active document.
        if unsafe { EndDocPrinter(self.handle) } == 0 {
            return Err(error());
        }
        self.active = false;
        Ok(())
    }
    fn abort(&mut self) -> bool {
        if !self.active {
            return true;
        }
        self.active = false;
        // SAFETY: owned printer handle; a failed/partial document is uncertain
        // even if abort succeeds, since device output may already have started.
        unsafe { AbortPrinter(self.handle) != 0 }
    }
    fn close(&mut self) -> bool {
        if self.handle.Value.is_null() {
            return true;
        }
        let handle = std::mem::take(&mut self.handle);
        self.active = false;
        // SAFETY: this is the sole close of the owned handle, even on failure.
        unsafe { ClosePrinter(handle) != 0 }
    }
    fn observe(&mut self, id: Option<u32>, document: &str) -> SpoolEvidence {
        self.query(id, document)
            .unwrap_or_else(SpoolEvidence::unavailable)
    }
}
