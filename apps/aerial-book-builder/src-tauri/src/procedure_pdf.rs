//! Capture one tracked procedure through the reviewed print portal. Saving a reopened
//! copy always reads the original bytes from the service under the current account.
use super::{Mode, RemoteState};
use crate::library::{Grant, DENIED};
use base64::{engine::general_purpose::STANDARD, Engine};
use pcmrp_pilot_client::ServiceContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow, Window};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{oneshot, OwnedSemaphorePermit};
use tokio::time::timeout;
use webview2_com::{
    ExecuteScriptCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_16, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
    },
    PrintToPdfStreamCompletedHandler,
};
use windows::{
    core::{Interface, HSTRING},
    Win32::System::Com::IStream,
};

#[path = "procedure_approval_pdf.rs"]
mod approval;
#[path = "procedure_protected_pdf.rs"]
mod protected;

pub(super) const RENDER: &str = "service.procedure.render-pdf";
pub(super) const SAVE: &str = "service.procedure.save-pdf";
const MAX_BYTES: usize = 8 * 1024 * 1024;
const INVALID: &str = "Reopen the reviewed procedure copy and try again.";
const RENDER_FAILED: &str = "WebView2 could not prepare this procedure PDF. Reopen the preview.";
const TOO_LARGE: &str = "This PDF exceeds 8 MiB. Reduce the image size and try again.";
const UNAVAILABLE: &str = "Could not verify the stored procedure copy. Reopen it and try again.";
const COPY_CHANGED: &str = "Review the paper copy again before saving.";
const WAIT: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Render {
    expected_context: ServiceContext,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Disposition {
    Issued,
    Placed,
    Withdrawn,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct CopyState {
    status: Disposition,
    current: String,
    version: String,
    held: bool,
    replace: bool,
}

fn positive_version(value: &str) -> bool {
    value
        .parse::<i64>()
        .is_ok_and(|n| n > 0 && n.to_string() == value)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    expected_context: ServiceContext,
    expected_state: CopyState,
    procedure_id: String,
    revision: String,
    copy_id: String,
    sha256: String,
}

fn valid_copy(id: &str) -> bool {
    id.len() == 25
        && id.starts_with('P')
        && id[1..]
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'A'..=b'F'))
}

fn valid_pdf(bytes: &[u8], limit: usize) -> bool {
    bytes.len() <= limit
        && bytes.starts_with(b"%PDF-")
        && bytes
            .iter()
            .rposition(|b| !b.is_ascii_whitespace())
            .is_some_and(|end| bytes[..=end].ends_with(b"%%EOF"))
}

fn valid_id(id: &str) -> bool {
    id.len() <= 31
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.bytes().all(|b| {
            b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn signed_body(reply: &Value, limit: usize) -> Result<Vec<u8>, &'static str> {
    if reply["status"] != 200 {
        return Err(UNAVAILABLE);
    }
    let max_reply = (limit.div_ceil(3) * 4 + 4096).div_ceil(3) * 4;
    let encoded = reply["bodyBase64"]
        .as_str()
        .filter(|s| s.len() <= max_reply)
        .ok_or(UNAVAILABLE)?;
    STANDARD.decode(encoded).map_err(|_| UNAVAILABLE)
}

fn verified_bytes(
    data: &str,
    size: usize,
    sha256: &str,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    if size > limit || data.len() != size.div_ceil(3) * 4 {
        return Err(UNAVAILABLE);
    }
    let bytes = STANDARD.decode(data).map_err(|_| UNAVAILABLE)?;
    if bytes.len() != size
        || !valid_pdf(&bytes, limit)
        || format!("{:x}", Sha256::digest(&bytes)) != sha256
    {
        return Err(UNAVAILABLE);
    }
    Ok(bytes)
}

impl Save {
    fn parse(params: Value) -> Result<Self, &'static str> {
        let save: Self = serde_json::from_value(params).map_err(|_| INVALID)?;
        if !valid_id(&save.procedure_id)
            || !positive_version(&save.revision)
            || !positive_version(&save.expected_state.version)
            || !positive_version(&save.expected_state.current)
            || !valid_copy(&save.copy_id)
            || !valid_digest(&save.sha256)
        {
            return Err(INVALID);
        }
        Ok(save)
    }

    fn read(&self) -> Value {
        let body = json!({"expected_context":self.expected_context,"procedure_id":self.procedure_id,
            "revision":self.revision,"copy_id":self.copy_id});
        json!({"method":"POST","path":"/lean/sop-copy","contract":"companion-v1","commandId":"",
            "cursor":"","contentType":"application/json","body":body.to_string()})
    }

    fn verified(&self, reply: &Value) -> Result<Vec<u8>, &'static str> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct CopyReply<'a> {
            contract: &'a str,
            context: ServiceContext,
            state: CopyState,
            procedure_id: &'a str,
            revision: &'a str,
            copy_id: &'a str,
            sha256: &'a str,
            size: usize,
            data: &'a str,
        }
        let body = signed_body(reply, MAX_BYTES)?;
        let copy: CopyReply<'_> = serde_json::from_slice(&body).map_err(|_| UNAVAILABLE)?;
        if copy.contract != "companion-v1"
            || copy.context != self.expected_context
            || copy.procedure_id != self.procedure_id
            || copy.revision != self.revision
            || copy.copy_id != self.copy_id
            || copy.sha256 != self.sha256
        {
            return Err(UNAVAILABLE);
        }
        if copy.state != self.expected_state {
            return Err(COPY_CHANGED);
        }
        verified_bytes(copy.data, copy.size, &self.sha256, MAX_BYTES)
    }
}

enum SavedPdf {
    Placed(Save),
    Approval(approval::Save),
}

impl SavedPdf {
    fn parse(mut params: Value) -> Result<(Self, Option<protected::Password>), &'static str> {
        let password = protected::Password::take(&mut params)?;
        let save = if params.get("approval").is_some() {
            Self::Approval(approval::Save::parse(params)?)
        } else {
            Self::Placed(Save::parse(params)?)
        };
        Ok((save, password))
    }

    fn source(&self) -> protected::Source<'_> {
        match self {
            Self::Placed(copy) => protected::Source {
                expected_context: &copy.expected_context,
                expected_state: json!(copy.expected_state),
                procedure_id: &copy.procedure_id,
                revision: &copy.revision,
                original_sha256: &copy.sha256,
                copy_id: Some(&copy.copy_id),
                file: None,
                pages: None,
            },
            Self::Approval(record) => record.source(),
        }
    }

    fn context(&self) -> &ServiceContext {
        match self {
            Self::Placed(copy) => &copy.expected_context,
            Self::Approval(record) => &record.expected_context,
        }
    }

    fn label(&self) -> String {
        match self {
            Self::Placed(copy) => copy.copy_id.clone(),
            Self::Approval(record) => record.label(),
        }
    }

    fn read(&self) -> Value {
        match self {
            Self::Placed(copy) => copy.read(),
            Self::Approval(record) => record.read(true),
        }
    }

    fn verified(&self, reply: &Value) -> Result<Vec<u8>, &'static str> {
        match self {
            Self::Placed(copy) => copy.verified(reply),
            Self::Approval(record) => record.verified(reply, true),
        }
    }
}

fn allowed(mode: Mode, owner: &str) -> bool {
    owner == "main" && matches!(mode, Mode::Practice | Mode::Service)
}

impl RemoteState {
    async fn procedure_author(&self, context: &ServiceContext) -> Result<(), String> {
        timeout(WAIT, self.check_local_grant(context, Grant::Author))
            .await
            .map_err(|_| DENIED)?
    }

    pub(super) async fn procedure_pdf(
        &self,
        method: &str,
        params: Value,
        owner: &str,
        app: &AppHandle,
        window: &Window,
    ) -> Result<Value, String> {
        if !allowed(self.mode, owner) {
            return Err(DENIED.into());
        }
        // Share the native file lane with the other main-window print operations.
        // A dismissed IPC future cannot start another dialog while the first is open.
        let permit = Arc::new(
            self.files
                .clone()
                .try_acquire_owned()
                .map_err(|_| "Finish the current file operation first.")?,
        );
        match method {
            RENDER => {
                let Render { expected_context } =
                    serde_json::from_value(params).map_err(|_| INVALID)?;
                self.procedure_author(&expected_context).await?;
                let view = app.get_webview_window("main").ok_or(RENDER_FAILED)?;
                let bytes = timeout(WAIT, render(&view))
                    .await
                    .map_err(|_| RENDER_FAILED)??;
                self.procedure_author(&expected_context).await?;
                let mut result = json!({});
                result["data"] = Value::String(STANDARD.encode(bytes));
                Ok(result)
            }
            SAVE => {
                let (save, password) = SavedPdf::parse(params)?;
                self.procedure_author(save.context()).await?;
                if let SavedPdf::Approval(record) = &save {
                    // Check the site and the selected approval before revealing a save dialog.
                    let listing = timeout(WAIT, self.local_read(record.read(false)))
                        .await
                        .map_err(|_| UNAVAILABLE)??;
                    if let Err(problem) = record.verified(&listing, false) {
                        if problem == COPY_CHANGED {
                            return Ok(json!({"saved":false,"changed":true}));
                        }
                        return Err(problem.into());
                    }
                }
                let protected = password.is_some();
                let mut label = save.label();
                if protected {
                    label.push_str(" protected");
                }
                let Some(path) = choose(app, window, &label, permit.clone()).await? else {
                    return Ok(json!({"saved": false}));
                };
                // Cancellation sends no password to the service. Never retry a failed
                // protected download through the original-file route.
                let request = match password {
                    Some(password) => {
                        self.procedure_author(save.context()).await?;
                        password.request(&save.source(), &path)?
                    }
                    None => save.read(),
                };
                let reply = timeout(WAIT, self.local_read(request))
                    .await
                    .map_err(|_| UNAVAILABLE)??;
                self.procedure_author(save.context()).await?;
                tauri::async_runtime::spawn_blocking(move || {
                    let _permit = permit;
                    let result = if protected {
                        protected::verified(&save.source(), &reply)
                    } else {
                        save.verified(&reply)
                    };
                    let bytes = match result {
                        Err(COPY_CHANGED) => return Ok(json!({"saved":false,"changed":true})),
                        result => result?,
                    };
                    crate::procedure_archive::publish_pdf(&bytes, &path)?;
                    Ok(if protected {
                        json!({"saved":true,"protected":true})
                    } else {
                        json!({"saved":true})
                    })
                })
                .await
                .map_err(|_| UNAVAILABLE)?
            }
            _ => Err(INVALID.into()),
        }
    }
}

async fn choose(
    app: &AppHandle,
    window: &Window,
    copy: &str,
    permit: Arc<OwnedSemaphorePermit>,
) -> Result<Option<PathBuf>, &'static str> {
    let (send, receive) = oneshot::channel();
    app.dialog()
        .file()
        .set_parent(window)
        .set_title("Save the reviewed procedure as a new PDF")
        .add_filter("PDF document", &["pdf"])
        .set_file_name(format!("Procedure {copy}.pdf"))
        .save_file(move |path| {
            let _permit = permit;
            let _ = send.send(path.map(|p| p.into_path().map_err(|_| INVALID)).transpose());
        });
    // The dialog never owns bytes or performs a write. A late selection is discarded.
    timeout(Duration::from_secs(300), receive)
        .await
        .map_err(|_| "The PDF save dialog expired. Choose Save again.")?
        .map_err(|_| INVALID)?
}

// The only script executed is this constant. The page returns two labels, never
// markup, file names, user-entered instructions or image content.
const CURRENT_SHEET: &str = r#"(() => {
  const papers = document.querySelectorAll('body > .lean-paper');
  if (papers.length !== 1 || papers[0].childElementCount !== 1) return null;
  const sheet = papers[0].firstElementChild;
  if (!sheet.matches('.sop-sheet[data-copy-id][data-orientation]') ||
      document.fonts.status !== 'loaded' ||
      [...sheet.querySelectorAll('img')].some(img => !img.complete || !img.naturalWidth)) return null;
  return [sheet.dataset.copyId, sheet.dataset.orientation];
})()"#;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Orientation {
    Portrait,
    Landscape,
}

#[derive(Deserialize, PartialEq, Eq)]
struct Sheet(String, Orientation);

async fn current_sheet(view: &WebviewWindow) -> Result<Sheet, &'static str> {
    let (send, receive) = oneshot::channel();
    view.with_webview(move |platform| {
        if send.is_closed() {
            return;
        }
        let callback = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
            if result.is_ok() {
                let _ = send.send(serde_json::from_str::<Sheet>(&json).ok());
            }
            Ok(())
        }));
        // SAFETY: the controller and script live through dispatch on the UI thread.
        // An immediate COM failure drops the callback and closes the channel.
        let _ = unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.ExecuteScript(&HSTRING::from(CURRENT_SHEET), &callback))
        };
    })
    .map_err(|_| RENDER_FAILED)?;
    receive
        .await
        .map_err(|_| RENDER_FAILED)?
        .filter(|sheet| valid_copy(&sheet.0))
        .ok_or(INVALID)
}

async fn render(view: &WebviewWindow) -> Result<Vec<u8>, &'static str> {
    let sheet = current_sheet(view).await?;
    let landscape = sheet.1 == Orientation::Landscape;
    let (send, receive) = oneshot::channel();
    view.with_webview(move |platform| {
        if send.is_closed() {
            return;
        }
        let callback = PrintToPdfStreamCompletedHandler::create(Box::new(move |status, stream| {
            if status.is_ok() && !send.is_closed() {
                let _ = send.send(stream.as_ref().ok_or(RENDER_FAILED).and_then(read_pdf));
            }
            Ok(())
        }));
        // SAFETY: all WebView2 calls, including reading the completed stream,
        // stay on the main STA. Only the bounded byte vector crosses threads.
        let _ = unsafe {
            platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_16>())
                .and_then(|core| {
                    let settings = platform
                        .environment()
                        .cast::<ICoreWebView2Environment6>()?
                        .CreatePrintSettings()?;
                    // Match the two letter-size @page rules in lean.css and procedures.css.
                    if landscape {
                        settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE)?;
                    }
                    settings.SetMarginTop(0.4)?;
                    settings.SetMarginRight(0.4)?;
                    settings.SetMarginBottom(0.4)?;
                    settings.SetMarginLeft(0.4)?;
                    settings.SetShouldPrintBackgrounds(true)?;
                    settings.SetShouldPrintHeaderAndFooter(false)?;
                    core.PrintToPdfStream(&settings, &callback)
                })
        };
    })
    .map_err(|_| RENDER_FAILED)?;
    let bytes = receive.await.map_err(|_| RENDER_FAILED)??;
    if current_sheet(view).await? != sheet {
        return Err(INVALID);
    }
    Ok(bytes)
}

fn read_pdf(stream: &IStream) -> Result<Vec<u8>, &'static str> {
    bounded_pdf(|buffer| {
        let mut count = 0_u32;
        // SAFETY: both output buffers are valid for this synchronous IStream::Read.
        // A final S_FALSE can still include the last partial block.
        let status = unsafe {
            stream.Read(
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                Some(&mut count),
            )
        };
        status.ok().map_err(|_| RENDER_FAILED)?;
        Ok(count as usize)
    })
}

fn bounded_pdf(
    mut read: impl FnMut(&mut [u8]) -> Result<usize, &'static str>,
) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let want = buffer.len().min(MAX_BYTES - bytes.len() + 1);
        let count = read(&mut buffer[..want])?;
        if count > want {
            return Err(RENDER_FAILED);
        }
        if bytes.len() + count > MAX_BYTES {
            return Err(TOO_LARGE);
        }
        bytes.extend_from_slice(&buffer[..count]);
        if count < want {
            break;
        }
    }
    if !valid_pdf(&bytes, MAX_BYTES) {
        return Err(RENDER_FAILED);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "P0123456789ABCDEF00000000";
    const PDF: &[u8] = b"%PDF-1.7\nfixture\n%%EOF\n";

    fn request() -> Value {
        json!({
            "expected_context":{"instance_id":"48bcde33-59d9-4829-8d7a-34d95d3801c6","actor_sid":"S-1-5-21-1-2-3-8"},
            "procedure_id":"INS-1","revision":"37","copy_id":ID,"sha256":format!("{:x}", Sha256::digest(PDF)),
            "expected_state":{"version":"1","status":"issued","current":"37","held":false,"replace":false}
        })
    }

    fn reply(body: &Value) -> Value {
        json!({"status":200,"bodyBase64":STANDARD.encode(body.to_string())})
    }

    #[test]
    fn only_the_main_companion_author_can_handle_copies() {
        for mode in [Mode::Practice, Mode::Service] {
            assert!(allowed(mode, "main"));
            assert!(!allowed(mode, "preview"));
        }
        for mode in [Mode::Pilot, Mode::Production] {
            assert!(!allowed(mode, "main"));
        }
        let save = Save::parse(request()).unwrap();
        let mut access = json!({"contract":"companion-v1","context":save.expected_context,
            "systems":{"enabled":["procedures"],"supervised":["procedures"]}});
        let authorized =
            |v: &Value| crate::library::permits(&reply(v), &save.expected_context, Grant::Author);
        assert!(authorized(&access));
        access["systems"]["supervised"] = json!([]);
        assert!(!authorized(&access));
        access["systems"]["supervised"] = json!(["procedures"]);
        access["context"]["actor_sid"] = json!("S-1-5-21-1-2-3-9");
        assert!(!authorized(&access));
    }

    #[test]
    fn ipc_accepts_only_the_reviewed_identifiers_and_no_paths_or_bytes() {
        let mut render = json!({"expected_context":request()["expected_context"]});
        assert!(serde_json::from_value::<Render>(render.clone()).is_ok());
        render["html"] = json!("<article/>");
        assert!(serde_json::from_value::<Render>(render).is_err());

        for (field, value) in [
            ("path", "elsewhere.pdf"),
            ("data", "JVBERg=="),
            ("copy_id", "P0123456789abcdef00000000"),
            ("copy_id", "P1234"),
            ("copy_id", "X0123456789ABCDEF00000000"),
            ("copy_id", "P0123456789ABCDEF0000000G"),
            ("procedure_id", "../LOST"),
            ("procedure_id", "lower"),
            ("procedure_id", ""),
            ("revision", "0"),
            ("revision", "01"),
            ("revision", "9223372036854775808"),
            ("sha256", "deadbeef"),
            ("sha256", &"A".repeat(64)),
        ] {
            let mut value_request = request();
            value_request[field] = json!(value);
            assert!(Save::parse(value_request).is_err(), "{field}");
        }
        let read: pcmrp_pilot_client::Request =
            serde_json::from_value(Save::parse(request()).unwrap().read()).unwrap();
        assert_eq!(read.method, "POST");
        assert_eq!(read.path, "/lean/sop-copy");
        assert!(read.command_id.is_empty());
        let mut expected = request();
        expected.as_object_mut().unwrap().remove("sha256");
        expected.as_object_mut().unwrap().remove("expected_state");
        assert_eq!(serde_json::from_str::<Value>(&read.body).unwrap(), expected);
        let mut malformed = request();
        malformed["expected_state"]["version"] = json!("01");
        assert!(Save::parse(malformed).is_err());
        let mut missing = request();
        missing.as_object_mut().unwrap().remove("expected_state");
        assert!(Save::parse(missing).is_err());
    }

    #[test]
    fn signed_read_must_match_the_reviewed_copy_and_recomputed_digest() {
        let save = Save::parse(request()).unwrap();
        let body = json!({"contract":"companion-v1","context":save.expected_context,
            "procedure_id":save.procedure_id, "revision":save.revision, "copy_id":save.copy_id,
            "sha256":save.sha256,"size":PDF.len(),"data":STANDARD.encode(PDF),
            "state":request()["expected_state"]});
        assert_eq!(save.verified(&reply(&body)).unwrap(), PDF);
        for (field, value) in [
            ("version", json!("2")),
            ("status", json!("withdrawn")),
            ("held", json!(true)),
            ("current", json!("38")),
            ("replace", json!(true)),
        ] {
            let mut changed = body.clone();
            changed["state"][field] = value;
            assert_eq!(
                save.verified(&reply(&changed)),
                Err(COPY_CHANGED),
                "{field}"
            );
        }
        let mut archived = body.clone();
        archived["state"]["held"] = json!(true);
        let mut confirmed = request();
        confirmed["expected_state"] = archived["state"].clone();
        assert_eq!(
            Save::parse(confirmed)
                .unwrap()
                .verified(&reply(&archived))
                .unwrap(),
            PDF
        );
        archived.as_object_mut().unwrap().remove("state");
        assert!(save.verified(&reply(&archived)).is_err());
        let mut denied = reply(&body);
        denied["status"] = json!(403);
        assert!(save.verified(&denied).is_err());
        for (field, value) in [
            ("contract", json!("pilot-v2")),
            ("procedure_id", json!("INS-2")),
            ("revision", json!("38")),
            ("copy_id", json!("P0123456789ABCDEF00000001")),
            ("size", json!(MAX_BYTES + 1)),
            ("size", json!(PDF.len() - 1)),
            ("data", json!("!!")),
            ("sha256", json!("0".repeat(64))),
            (
                "data",
                json!(STANDARD.encode(b"%PDF-1.7\nchanged\n%%EOF\n")),
            ),
        ] {
            let mut changed = body.clone();
            changed[field] = value;
            assert!(save.verified(&reply(&changed)).is_err(), "{field}");
        }
        let mut replaced = body;
        replaced["context"]["instance_id"] = json!("58737f3d-cbae-4d21-824b-8396187d2f39");
        assert!(save.verified(&reply(&replaced)).is_err());
    }

    #[test]
    fn stream_keeps_the_last_short_block_and_stops_at_the_first_excess_byte() {
        use std::io::Read;
        let read = |mut input: &[u8]| bounded_pdf(|out| input.read(out).map_err(|_| RENDER_FAILED));
        assert_eq!(read(PDF).unwrap(), PDF);
        assert!(read(b"%PDF-1.7\npartial").is_err());
        assert!(read(b"other\n%%EOF").is_err());
        assert!(bounded_pdf(|_| Err(RENDER_FAILED)).is_err());
        let mut full = vec![b' '; MAX_BYTES];
        full[..5].copy_from_slice(b"%PDF-");
        full[MAX_BYTES - 5..].copy_from_slice(b"%%EOF");
        assert_eq!(read(&full).unwrap().len(), MAX_BYTES);
        full.push(b'\n');
        assert_eq!(read(&full), Err(TOO_LARGE));
    }

    #[test]
    fn save_publishes_exact_bytes_once_without_leaving_scratch_files() {
        use crate::procedure_archive::publish_pdf;
        use std::fs;
        let root =
            std::env::temp_dir().join(format!("procedure-pdf-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let path = root.join("copy.pdf");
        for name in ["copy.txt", "AUX.pdf", "copy.pdf:other.pdf"] {
            assert!(publish_pdf(PDF, &root.join(name)).is_err());
        }
        publish_pdf(PDF, &path).unwrap();
        assert!(publish_pdf(b"replacement", &path).is_err());
        assert_eq!(fs::read(&path).unwrap(), PDF);
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
