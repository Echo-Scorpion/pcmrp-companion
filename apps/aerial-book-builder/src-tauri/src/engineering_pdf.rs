//! Print the reviewed BOM using WebView2's print layout, preserving selectable text and pagination.
use std::{path::Path, sync::mpsc};
use tauri::WebviewWindow;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_16, ICoreWebView2_7, COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER,
    },
    PrintToPdfCompletedHandler,
};
use windows::core::{Interface, HSTRING};

pub(crate) fn suggested_name(part: &str, form: &str) -> Result<String, &'static str> {
    let form = match form {
        "single" => "Single-level BOM",
        "exploded" => "Exploded BOM",
        "consolidated" => "Consolidated quantities",
        "comparison" => "BOM comparison",
        _ => return Err("Unknown Engineering report"),
    };
    if part.trim().is_empty() || part.len() > 124 {
        return Err("Invalid report part number");
    }
    let safe: String = part
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    Ok(format!("{form} - {safe}.pdf"))
}

pub(crate) fn show_print_preview(window: &WebviewWindow) -> Result<(), &'static str> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |platform| {
            let opened = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_16>())
                    .and_then(|core| core.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER))
            };
            let _ = tx.send(opened.is_ok());
        })
        .map_err(|_| "The report window is unavailable")?;
    match rx.recv() {
        Ok(true) => Ok(()),
        _ => Err("The Windows print preview could not open"),
    }
}

pub(crate) fn save(window: &WebviewWindow, destination: &Path) -> Result<(), &'static str> {
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err("Choose a file with a .pdf extension");
    }
    // Print to a sibling first. A failed print must preserve an existing report at the destination.
    let staging = destination.with_file_name(format!(".companion-{}.pdf", uuid::Uuid::new_v4()));
    let output = HSTRING::from(staging.as_os_str());
    let (tx, rx) = mpsc::channel();
    // The native file worker waits, leaving the WebView2 dispatcher free to deliver the callback.
    window
        .with_webview(move |platform| {
            let finish = tx.clone();
            let callback = PrintToPdfCompletedHandler::create(Box::new(move |result, printed| {
                let _ = finish.send(result.is_ok() && printed);
                Ok(())
            }));
            let started = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_7>())
                    .and_then(|core| core.PrintToPdf(&output, None, &callback))
            };
            if started.is_err() {
                let _ = tx.send(false);
            }
        })
        .map_err(|_| "The report window is unavailable")?;
    let result = if rx.recv() == Ok(true) {
        std::fs::rename(&staging, destination)
            .map_err(|_| "Could not finish saving the Engineering PDF")
    } else {
        Err("WebView2 could not render the Engineering PDF")
    };
    if result.is_err() {
        let _ = std::fs::remove_file(staging);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_filename_uses_a_known_form_and_safe_part() {
        assert_eq!(
            suggested_name("S/O-01", "exploded"),
            Ok("Exploded BOM - S_O-01.pdf".into())
        );
        assert!(suggested_name("", "exploded").is_err());
        assert!(suggested_name("001", "../other").is_err());
    }
}
