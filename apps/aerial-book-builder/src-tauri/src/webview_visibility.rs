//! Keep WebView2's rendering surface paired with the main window's minimize/restore cycle.
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub(crate) struct MainSurface(AtomicBool);

impl MainSurface {
    pub(crate) fn needs_update(&self, minimized: bool) -> bool {
        self.0.load(Ordering::Relaxed) != minimized
    }

    pub(crate) fn sync(
        &self,
        minimized: bool,
        visible: bool,
        set_visible: impl FnOnce(bool) -> bool,
    ) {
        if !self.needs_update(minimized) {
            return;
        }
        // Do not undo a hide performed elsewhere. Record our own transition
        // only on success so a later resize or focus can retry a failed show.
        if minimized && !visible {
            return;
        }
        if visible != minimized || set_visible(!minimized) {
            self.0.store(minimized, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_hide_and_one_restore_even_with_repeated_window_events() {
        let surface = MainSurface::default();
        let mut changes = vec![];
        for (minimized, visible) in [
            (false, true),
            (true, true),
            (true, false),
            (false, false),
            (false, true),
        ] {
            surface.sync(minimized, visible, |show| {
                changes.push(show);
                true
            });
        }
        assert_eq!(changes, [false, true]);
        assert!(!surface.needs_update(false));
    }

    #[test]
    fn does_not_reveal_a_surface_hidden_by_another_owner() {
        let surface = MainSurface::default();
        surface.sync(true, false, |_| panic!("already hidden"));
        surface.sync(false, false, |_| panic!("unrelated show"));
        assert!(!surface.needs_update(false));
    }

    #[test]
    fn restore_retries_after_a_failed_call_without_reloading() {
        let surface = MainSurface::default();
        surface.sync(true, true, |_| false);
        assert!(!surface.needs_update(false));
        surface.sync(true, true, |show| !show);
        surface.sync(false, false, |_| false);
        assert!(surface.needs_update(false));
        surface.sync(false, false, |show| show);
        assert!(!surface.needs_update(false));
        surface.sync(true, true, |show| !show);
        surface.sync(false, true, |_| panic!("already visible"));
        assert!(!surface.needs_update(false));
    }

    #[test]
    fn visibility_changes_pair_only_our_successful_hides_across_all_five_event_traces() {
        // Each octal digit describes one event, left to right. The controller's
        // reported visibility can change independently between events.
        const STEPS: u32 = 5;
        for trace in 0..8_u32.pow(STEPS) {
            let surface = MainSurface::default();
            let mut successful_hides = 0;
            let mut completed_restores = 0;

            for step in 1..=STEPS {
                let event = (trace >> (3 * (STEPS - step))) & 7;
                let minimized = event & 4 != 0;
                let visible = event & 2 != 0;
                let succeeds = event & 1 != 0;

                // Pair a restore with an earlier successful hide. An externally
                // hidden surface alone gives us no right to show it.
                let owns_hide = successful_hides > completed_restores;
                let expected = match (owns_hide, minimized, visible) {
                    (false, true, true) => Some(false),
                    (true, false, false) => Some(true),
                    _ => None,
                };
                let mut requested = None;
                surface.sync(minimized, visible, |show| {
                    requested = Some(show);
                    succeeds
                });
                assert_eq!(requested, expected, "trace {trace:05o}, event {step}");

                // Count visible-to-hidden transitions and completed returns,
                // including a restore already performed by the controller.
                let after = if succeeds {
                    expected.unwrap_or(visible)
                } else {
                    visible
                };
                if visible && !after {
                    successful_hides += 1;
                }
                if owns_hide && !minimized && after {
                    completed_restores += 1;
                }
                let outstanding = successful_hides - completed_restores;
                assert_eq!(
                    (surface.needs_update(false), surface.needs_update(true)),
                    (outstanding == 1, outstanding == 0),
                    "trace {trace:05o}, event {step}"
                );
            }
        }
    }
}
