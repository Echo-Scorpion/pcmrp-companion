//! One explicitly armed synthetic workload; the actual Tauri windows own SSE.
//! No credential/trust changes, UI control, server fault injection or retries
//! after an unknown transport outcome. Evidence is retained on every exit.
#[cfg(windows)]
#[path = "observe_load/support.rs"]
mod support;

#[cfg(windows)]
fn main() {
    if let Err(error) = support::main() {
        eprintln!("Synthetic workload stopped: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("This proof requires Windows.");
    std::process::exit(1);
}
