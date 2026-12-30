use serde::Deserialize;
use tauri::{App, Manager, Runtime};
use tauri_plugin_window_state::{StateFlags, WindowExt, DEFAULT_FILENAME};

// Positions saved on another monitor can use a different DPI coordinate system.
pub(crate) const FLAGS: StateFlags = StateFlags::all().difference(StateFlags::POSITION);

#[derive(Deserialize)]
struct MainPlacement {
    main: Dimensions,
}

#[derive(Deserialize)]
struct Dimensions {
    width: u32,
    height: u32,
}

fn restore_flags(bytes: &[u8], scale: f64, min_width: f64, min_height: f64) -> StateFlags {
    if let Ok(saved) = serde_json::from_slice::<MainPlacement>(bytes) {
        if f64::from(saved.main.width) < (min_width * scale).round()
            || f64::from(saved.main.height) < (min_height * scale).round()
        {
            return FLAGS.difference(StateFlags::SIZE);
        }
    }
    FLAGS
}

pub(crate) fn restore_main<R: Runtime>(app: &App<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") else {
        return;
    };
    let saved = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|dir| std::fs::read(dir.join(DEFAULT_FILENAME)).ok())
        .unwrap_or_default();
    // The Windows native minimum guards manual resizing. The state plugin can still
    // programmatically restore a tiny rectangle, so skip only SIZE on that launch.
    let flags = restore_flags(
        &saved,
        window.scale_factor().unwrap_or(1.0),
        config.min_width.unwrap_or_default(),
        config.min_height.unwrap_or_default(),
    );
    if let Err(error) = window.restore_state(flags) {
        log::warn!("Could not restore the Companion window: {error}");
    }
}

// WebView2 does not receive the parent window's minimize/restore messages.
// Do not treat focus loss (including an Autodesk sign-in dialog) as minimize.
#[cfg(windows)]
pub(crate) fn sync_main_surface(window: &tauri::Window) {
    use crate::webview_visibility::MainSurface;
    let Some(surface) = window.try_state::<MainSurface>() else {
        return;
    };
    let Ok(minimized) = window.is_minimized() else {
        return;
    };
    if !surface.needs_update(minimized) {
        return;
    }
    let Some(main) = window.get_webview_window("main") else {
        return;
    };
    let parent = window.clone();
    // Dispatch may be delayed. Check the actual window again inside the UI
    // callback so rapid restores cannot leave a visible window hidden.
    if main
        .with_webview(move |view| {
            let Ok(minimized) = parent.is_minimized() else {
                return;
            };
            let Some(surface) = parent.try_state::<MainSurface>() else {
                return;
            };
            let controller = view.controller();
            let mut visible = Default::default();
            // SAFETY: the controller belongs to this WebView on its UI thread.
            // No COM pointer outlives the callback.
            if unsafe { controller.IsVisible(&mut visible) }.is_err() {
                log::warn!("Could not read the Companion display state");
                return;
            }
            surface.sync(minimized, visible.as_bool(), |show| {
                if unsafe { controller.SetIsVisible(show) }.is_err() {
                    log::warn!("Could not apply the Companion display state");
                    return false;
                }
                true
            });
        })
        .is_err()
    {
        log::warn!("Could not update the Companion display");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_unusable_size_without_discarding_maximized_or_visibility() {
        let flags = restore_flags(
            br#"{"main":{"width":334,"height":90,"maximized":true}}"#,
            1.5,
            480.,
            320.,
        );
        assert!(!flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::MAXIMIZED | StateFlags::VISIBLE));
        assert!(!flags.contains(StateFlags::POSITION));
    }

    #[test]
    fn measures_saved_physical_pixels_against_the_current_logical_minimum() {
        let saved = br#"{"main":{"width":720,"height":480}}"#;
        assert!(restore_flags(saved, 1.5, 480., 320.).contains(StateFlags::SIZE));
        assert!(!restore_flags(saved, 2.0, 480., 320.).contains(StateFlags::SIZE));
        assert!(restore_flags(&[], 1.0, 480., 320.).contains(StateFlags::SIZE));
    }
}
