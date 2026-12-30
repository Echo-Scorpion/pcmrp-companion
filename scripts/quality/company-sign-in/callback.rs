//! One receive only, sharing the desktop's actual loopback listener and parser.
//! The parent test exchanges a random state and a synthetic code over private pipes.
use std::io::{self, IsTerminal, Write};
use std::time::{Duration, Instant};

#[path = "../../../crates/pilot-client/src/employee/company/callback.rs"]
mod callback;
const CANCELLED: &str = "Test cancelled";
const FAILED: &str = "Test unavailable";

// The real app also handles cancellation from its window. This harness has no UI.
struct Attempt;
impl Attempt {
    fn active(&self) -> bool {
        true
    }
}

fn main() -> Result<(), &'static str> {
    if io::stdin().is_terminal() || io::stdout().is_terminal() {
        return Err(FAILED);
    }
    let (server, port) = callback::listener()?;
    println!("{port}");
    io::stdout().flush().map_err(|_| FAILED)?;
    let mut state = String::new();
    io::stdin().read_line(&mut state).map_err(|_| FAILED)?;
    let state = state.trim();
    if state.len() != 43
        || !state
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(FAILED);
    }
    let deadline = Instant::now() + Duration::from_secs(21);
    let code = callback::wait_for_callback(server, port, state, &Attempt, deadline)?;
    println!("{code}");
    Ok(())
}
