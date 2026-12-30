//! Let the active Purchasing screen handle Find before WebView2 opens its page-only Find bar.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::Manager;
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2AcceleratorKeyPressedEventArgs2, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    },
    NavigationStartingEventHandler,
};
use windows::{
    core::Interface,
    Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_F, VK_F3, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    },
};

pub(crate) struct PurchasingFind(Arc<AtomicBool>);

pub(crate) fn set_active(app: &tauri::AppHandle, active: bool) -> Result<(), String> {
    let state = app
        .try_state::<PurchasingFind>()
        .ok_or("The Purchasing Find shortcut is unavailable")?;
    state.0.store(active, Ordering::Relaxed);
    Ok(())
}

fn is_find(key: u32, ctrl: bool, shift: bool, alt: bool, win: bool) -> bool {
    !alt && !win
        && ((key == u32::from(VK_F.0) && ctrl && !shift) || (key == u32::from(VK_F3.0) && !ctrl))
}

pub(crate) fn install(app: &tauri::App) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let active = Arc::new(AtomicBool::new(false));
    app.manage(PurchasingFind(active.clone()));
    window.with_webview(move |webview| {
        let document_active = active.clone();
        let navigation = NavigationStartingEventHandler::create(Box::new(move |_, _| {
            // Reloading the WebView discards the old React tree without running its cleanup.
            document_active.store(false, Ordering::Relaxed);
            Ok(())
        }));
        let controller = webview.controller();
        let mut token = 0;
        if let Err(error) = unsafe {
            controller
                .CoreWebView2()
                .and_then(|core| core.add_NavigationStarting(&navigation, &mut token))
        } {
            log::warn!("Could not reset Purchasing Find on page navigation: {error}");
        }
        let callback = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args.filter(|_| active.load(Ordering::Relaxed)) else {
                return Ok(());
            };
            // WebView2 checks browser accelerators before the page handles keydown.
            // Disable only this key's browser action; leave it unhandled for the page.
            unsafe {
                let mut kind = Default::default();
                args.KeyEventKind(&mut kind)?;
                if !matches!(
                    kind,
                    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                ) {
                    return Ok(());
                }
                let mut key = 0;
                args.VirtualKey(&mut key)?;
                if key == u32::from(VK_F.0) || key == u32::from(VK_F3.0) {
                    let down = |vk: VIRTUAL_KEY| GetKeyState(i32::from(vk.0)) < 0;
                    if is_find(
                        key,
                        down(VK_CONTROL),
                        down(VK_SHIFT),
                        down(VK_MENU),
                        down(VK_LWIN) || down(VK_RWIN),
                    ) {
                        if let Ok(browser_key) =
                            args.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>()
                        {
                            browser_key.SetIsBrowserAcceleratorKeyEnabled(false)?;
                        }
                    }
                }
            }
            Ok(())
        }));
        if let Err(error) = unsafe { controller.add_AcceleratorKeyPressed(&callback, &mut token) } {
            log::warn!("Could not register the Purchasing Find shortcut: {error}");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_find_and_find_next_or_previous_override_browser_accelerators() {
        use windows::Win32::UI::Input::KeyboardAndMouse::VK_P;
        let check = |key: VIRTUAL_KEY, ctrl, shift, alt, win| {
            is_find(u32::from(key.0), ctrl, shift, alt, win)
        };
        assert!(check(VK_F, true, false, false, false)); // Ctrl+F
        assert!(check(VK_F3, false, false, false, false));
        assert!(check(VK_F3, false, true, false, false));
        assert!(!check(VK_F, false, false, false, false)); // typing in an input
        assert!(!check(VK_F, true, false, true, false)); // AltGr+F
        assert!(!check(VK_F, true, true, false, false));
        assert!(!check(VK_F, true, false, false, true));
        assert!(!check(VK_P, true, false, false, false)); // browser Print
        assert!(!check(VK_F3, true, false, false, false));
        assert!(!check(VK_F3, false, true, true, false));
    }
}
