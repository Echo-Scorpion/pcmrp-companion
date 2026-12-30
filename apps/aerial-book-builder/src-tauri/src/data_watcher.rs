//! Follow the sidecar's active source and refresh after the final file write.

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

pub enum Message {
    Source(PathBuf),
    Event(notify::Result<Event>),
    Shutdown,
}

fn changes_source(event: &Event) -> bool {
    !matches!(event.kind, EventKind::Access(_))
        && (event.need_rescan()
            || event.paths.iter().any(|path| {
                path.extension().is_some_and(|ext| {
                    ["dbf", "fpt", "dbt"]
                        .iter()
                        .any(|expected| ext.eq_ignore_ascii_case(expected))
                })
            }))
}

#[derive(Default)]
struct QuietPeriod(Option<Instant>);

impl QuietPeriod {
    fn changed(&mut self, now: Instant) {
        self.0 = Some(now + Duration::from_secs(2));
    }

    fn wait(&self, now: Instant) -> Duration {
        self.0.map_or(Duration::from_secs(86400), |deadline| {
            deadline.saturating_duration_since(now)
        })
    }
}

pub fn run(rx: &Receiver<Message>, tx: Sender<Message>, emit: impl Fn()) {
    let mut watcher = match RecommendedWatcher::new(
        move |event| {
            let _ = tx.send(Message::Event(event));
        },
        Config::default(),
    ) {
        Ok(watcher) => watcher,
        Err(error) => {
            log::warn!("Cannot create source watcher: {}", error);
            return;
        }
    };
    let mut source: Option<PathBuf> = None;
    let mut quiet = QuietPeriod::default();
    loop {
        match rx.recv_timeout(quiet.wait(Instant::now())) {
            Ok(Message::Source(path)) => {
                if source.as_ref() == Some(&path) {
                    continue;
                }
                let replacing = source.is_some();
                if let Some(previous) = source.take() {
                    let _ = watcher.unwatch(&previous);
                }
                quiet.0 = None;
                match watcher.watch(&path, RecursiveMode::NonRecursive) {
                    Ok(()) => source = Some(path),
                    Err(error) => log::warn!("Cannot watch active PCMRP source: {}", error),
                }
                if replacing {
                    emit();
                }
            }
            Ok(Message::Event(Ok(event))) if source.is_some() && changes_source(&event) => {
                quiet.changed(Instant::now());
            }
            Ok(Message::Event(Err(error))) => log::warn!("Source watcher error: {}", error),
            Ok(Message::Event(_)) => {}
            Err(RecvTimeoutError::Timeout) => {
                if quiet.0.take().is_some() {
                    emit();
                }
            }
            Ok(Message::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_write_restarts_the_quiet_period() {
        let start = Instant::now();
        let mut quiet = QuietPeriod::default();
        quiet.changed(start);
        quiet.changed(start + Duration::from_millis(1900));
        assert_eq!(
            quiet.wait(start + Duration::from_secs(2)),
            Duration::from_millis(1900)
        );
        assert_eq!(
            quiet.wait(start + Duration::from_millis(3900)),
            Duration::ZERO
        );
    }

    #[test]
    fn watches_data_and_memo_writes_without_refreshing_on_reads() {
        for extension in ["DBF", "dbf", "FPT", "dbt"] {
            let event =
                Event::new(EventKind::Any).add_path(PathBuf::from(format!("table.{extension}")));
            assert!(changes_source(&event));
        }
        assert!(!changes_source(
            &Event::new(EventKind::Any).add_path(PathBuf::from("drawing.pdf"))
        ));
        assert!(!changes_source(
            &Event::new(EventKind::Access(notify::event::AccessKind::Any))
                .add_path(PathBuf::from("table.dbf"))
        ));
    }
}
