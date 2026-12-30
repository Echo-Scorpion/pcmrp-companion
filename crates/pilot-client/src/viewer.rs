//! A held, verified local path handed to the existing desktop user's Shell.
use std::os::windows::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf, Prefix};
use windows_shell::{
    core::{Interface, BSTR},
    Win32::{
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
                CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            Variant::VARIANT,
        },
        UI::Shell::{
            IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellWindows,
            SID_STopLevelBrowser, ShellWindows, SVGIO_BACKGROUND, SWC_DESKTOP, SWFO_NEEDDISPATCH,
        },
    },
};
use winreg::{
    enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY},
    RegKey,
};

fn shell_path(path: &Path) -> Result<Vec<u16>, &'static str> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if !path.is_absolute() || wide.contains(&0) {
        return Err("Verified local viewer path is invalid");
    }
    Ok(wide)
}

fn office_application(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "docx" => Some("WINWORD.EXE"),
        "xlsx" => Some("EXCEL.EXE"),
        "pptx" => Some("POWERPNT.EXE"),
        _ => None,
    }
}

fn registered_path(name: &str, value: &str) -> Option<PathBuf> {
    let value = value.trim();
    let value = value
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(value);
    let path = Path::new(value);
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_)))
        || components.next() != Some(Component::RootDir)
        || !components.all(|component| {
            matches!(component,Component::Normal(part)
            if part.to_str().is_some_and(|text|!text.contains(['"',':','\0'])))
        })
        || !path.file_name()?.to_str()?.eq_ignore_ascii_case(name)
    {
        return None;
    }
    Some(path.to_path_buf())
}

// Only machine registrations for these three installed products qualify.
// Never resolve an executable in the linked folder, the working directory or PATH.
fn office_path(name: &str) -> Option<PathBuf> {
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let registration = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}");
    [KEY_WOW64_64KEY, KEY_WOW64_32KEY]
        .into_iter()
        .find_map(|view| {
            let key = machine
                .open_subkey_with_flags(&registration, KEY_READ | view)
                .ok()?;
            let path = registered_path(name, &key.get_value::<String, _>("").ok()?)?;
            path.is_file().then_some(path)
        })
}

fn document_argument(path: &Path) -> Result<Vec<u16>, &'static str> {
    let mut argument = shell_path(path)?;
    if argument.contains(&34) || argument.contains(&10) || argument.contains(&13) {
        return Err("Invalid Office document path");
    }
    argument.insert(0, 34);
    argument.push(34);
    Ok(argument)
}

pub(crate) fn open_document(path: &Path) -> Result<(), &'static str> {
    if let Some(editor) = office_application(path).and_then(office_path) {
        return handoff(shell_path(&editor)?, Some(document_argument(path)?));
    }
    open(path)
}

pub(crate) fn open(path: &Path) -> Result<(), &'static str> {
    handoff(shell_path(path)?, None)
}

fn handoff(path: Vec<u16>, argument: Option<Vec<u16>>) -> Result<(), &'static str> {
    // A fresh STA leaves Tauri's worker apartment unchanged. The caller retains
    // its permit and verified handles through the synchronous desktop handoff.
    std::thread::Builder::new()
        .name("companion-file-viewer".into())
        .spawn(move || {
            let path = BSTR::from_wide(&path);
            // SAFETY: this new thread has no existing COM apartment.
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                    .ok()
                    .map_err(|_| "Could not initialize the local viewer")?;
            }
            let result = desktop_open(&path, argument.as_deref());
            // SAFETY: every interface in desktop_open has been released; this
            // balances successful initialization on this same thread.
            unsafe { CoUninitialize() };
            result.map_err(|_| "Windows desktop could not open the verified local copy")
        })
        .map_err(|_| "Could not start the local viewer handoff")?
        .join()
        .map_err(|_| "Local viewer handoff stopped")?
}

fn desktop_open(path: &BSTR, argument: Option<&[u16]>) -> windows_shell::core::Result<()> {
    // Obtain the desktop-hosted object, rather than creating Shell.Application
    // in our network-logon context. Direct ShellExecute inherits that context
    // and can prevent a registered viewer from using its normal desktop login.
    // No fallback launches another viewer under the failing caller context.
    // SAFETY: called only within handoff's initialized STA. Interface wrappers own
    // and release their COM references before that apartment is uninitialized;
    // VARIANT/BSTR values remain live throughout each synchronous COM call.
    unsafe {
        let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let empty = VARIANT::default();
        let mut window = 0;
        let desktop =
            shell.FindWindowSW(&empty, &empty, SWC_DESKTOP, &mut window, SWFO_NEEDDISPATCH)?;
        let provider: IServiceProvider = desktop.cast()?;
        let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
        let view = browser.QueryActiveShellView()?;
        let dispatch: IDispatch = view.GetItemObject(SVGIO_BACKGROUND)?;
        let folder: IShellFolderViewDual = dispatch.cast()?;
        let application: IShellDispatch2 = folder.Application()?.cast()?;
        let args = argument
            .map(|arg| VARIANT::from(BSTR::from_wide(arg)))
            .unwrap_or_default();
        application.ShellExecute(
            path,
            &args,
            &empty,
            &VARIANT::from("open"),
            &VARIANT::from(1i32),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};

    #[test]
    fn shell_paths_preserve_windows_unicode_without_lossy_conversion() {
        let mut wide: Vec<u16> = r"C:\verified\drawing-".encode_utf16().collect();
        wide.extend([0xD800, 0x96EA]);
        wide.extend(".pdf".encode_utf16());
        let path = PathBuf::from(OsString::from_wide(&wide));
        assert_eq!(&*BSTR::from_wide(&shell_path(&path).unwrap()), wide);
    }

    #[test]
    fn office_editor_uses_the_installed_application_and_one_quoted_original() {
        for (extension, app) in [
            ("docx", "WINWORD.EXE"),
            ("XlSx", "EXCEL.EXE"),
            ("pptx", "POWERPNT.EXE"),
        ] {
            let path = PathBuf::from(format!(r"C:\synced\R&D\Bracket 003 % = Δ.{extension}"));
            assert_eq!(office_application(&path), Some(app));
            let argument = document_argument(&path).unwrap();
            assert_eq!(
                String::from_utf16(&argument).unwrap(),
                format!("\"{}\"", path.display())
            );
        }
        assert_eq!(office_application(Path::new(r"C:\synced\report.pdf")), None);
        assert_eq!(
            office_application(Path::new(r"C:\synced\legacy.docm")),
            None
        );
        assert!(document_argument(Path::new(r#"C:\synced\A" /bad.xlsx"#)).is_err());
        assert!(document_argument(Path::new("relative.docx")).is_err());
    }

    #[test]
    fn registered_editor_requires_a_local_application_and_no_command_switches() {
        let app = "WINWORD.EXE";
        assert!(registered_path(app, r#""C:\Program Files\Office\Winword.exe""#).is_some());
        for path in [
            r"\\files\Office\WINWORD.EXE",
            r"X.exe",
            r"C:\BIN\editor.exe",
            r"C:\Word\WINWORD.EXE /q",
            r"C:\..\WINWORD.EXE",
        ] {
            assert!(registered_path(app, path).is_none(), "{path}");
        }
    }

    #[test]
    fn registered_editors_receive_one_lossless_argument_for_each_office_suffix() {
        for (ext, app) in [
            ("docx", "WINWORD.EXE"),
            ("xlsx", "EXCEL.EXE"),
            ("pptx", "POWERPNT.EXE"),
        ] {
            for mask in 0..16 {
                let mixed: String = ext
                    .chars()
                    .enumerate()
                    .map(|(i, c)| {
                        if mask & (1 << i) == 0 {
                            c
                        } else {
                            c.to_ascii_uppercase()
                        }
                    })
                    .collect();
                for stem in [
                    "A",
                    "001.02 Rev B",
                    "R&D 7% = 9",
                    "測定 📎",
                    "Bracket (a).pdf",
                ] {
                    let text = format!(r"C:\Team work\{stem}.{mixed}");
                    let path = Path::new(&text);
                    assert_eq!(office_application(path), Some(app));
                    let arg = document_argument(path).unwrap();
                    assert_eq!(arg.iter().filter(|&&u| u == 34).count(), 2);
                    assert_eq!(arg.first(), Some(&34));
                    assert_eq!(arg.last(), Some(&34));
                    assert_eq!(
                        &arg[1..arg.len() - 1],
                        text.encode_utf16().collect::<Vec<_>>()
                    );
                    for suffix in [".tmp", ".lnk", ".xlsm", ".exe"] {
                        assert_eq!(
                            office_application(Path::new(&format!("{text}{suffix}"))),
                            None
                        );
                    }
                }
            }
            let registered = format!(r"C:\Program Files\Office\{app}");
            for good in [registered.clone(), format!("\"{registered}\"")] {
                assert_eq!(
                    registered_path(app, &good),
                    Some(PathBuf::from(&registered))
                );
                for malformed in [
                    format!("{good} /q"),
                    format!("{good}:other"),
                    format!("{good}.old"),
                    format!("\"{good}"),
                    format!("{good}\0"),
                ] {
                    assert!(registered_path(app, &malformed).is_none());
                }
            }
        }
        for separator in ['\0', '\n', '\r', '"'] {
            let path = format!("C:\\Team work\\Sheet{separator}one.xlsx");
            assert!(document_argument(Path::new(&path)).is_err());
        }
    }

    #[test]
    fn invalid_paths_fail_before_starting_a_viewer_thread() {
        for value in ["relative.pdf", "C:\\verified\\draw\0ing.pdf"] {
            assert_eq!(
                open(Path::new(value)),
                Err("Verified local viewer path is invalid")
            );
        }
    }
}
