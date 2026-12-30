//! The real worker permits one reserved job at a time. The test reader
//! owns only that job's cancellation flag, never a process-wide stop.
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::Scope,
};

#[derive(Default)]
pub(crate) struct InFlight(Option<Arc<AtomicBool>>);

impl InFlight {
    pub(crate) fn launch<'scope, 'env>(
        &mut self,
        scope: &'scope Scope<'scope, 'env>,
        stop: Arc<AtomicBool>,
        work: impl FnOnce() + Send + 'scope,
    ) {
        self.0 = Some(stop);
        scope.spawn(work);
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some(stop) = self.0.take() {
            stop.store(true, Ordering::Release);
        }
    }
}

#[test]
fn disconnect_stops_only_the_current_rehearsal_before_joining() {
    use std::{sync::mpsc, thread, time::Duration};

    let earlier = Arc::new(AtomicBool::new(false));
    let active = Arc::new(AtomicBool::new(false));
    thread::scope(|scope| {
        let mut reader = InFlight::default();
        let (completed, first) = mpsc::channel();
        reader.launch(scope, earlier.clone(), move || completed.send(()).unwrap());
        first.recv_timeout(Duration::from_secs(5)).unwrap();

        // A pending worker must not prevent the reader from observing EOF.
        let (finished, eof) = mpsc::channel();
        let token = active.clone();
        reader.launch(scope, token.clone(), move || {
            eof.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(token.load(Ordering::Acquire));
        });
        assert!(!active.load(Ordering::Acquire));
        drop(reader);
        finished.send(()).unwrap();
    });
    assert!(!earlier.load(Ordering::Acquire));
}
