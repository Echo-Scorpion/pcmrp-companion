//! Driven only by the opt-in editor rehearsal. The browser may request the
//! synthetic warning, never a path or URL. Replace only the network source
//! with four existing pinned files and the profile folder with a new scratch.
mod inflight;

use super::super::{
    bundle, cancel, extra_pair, translate_using, Command, Job, Model, Pair, Request, ServiceContext,
};
use super::*;
use serde_json::{json, Value};
use std::{
    io::BufRead,
    thread,
    time::{Duration, Instant},
};

struct Editor {
    worker: PathBuf,
    pin: String,
    source: PathBuf,
    base: tests::Scratch,
}

fn send(sequence: u64, result: Result<Value>) {
    let response = match result {
        Ok(value) => json!({"sequence":sequence,"value":value}),
        Err(error) => json!({"sequence":sequence,"error":error}),
    };
    println!("COMPANION_LANGUAGE {response}");
    std::io::stdout().flush().unwrap();
}

fn employee() -> ServiceContext {
    ServiceContext {
        instance_id: "11111111-1111-4111-8111-111111111111".into(),
        actor_sid: "S-1-5-21-1-2-3-1001".into(),
    }
}

impl Editor {
    fn available(&self) -> bool {
        checked(&self.base.0.join(PACK), &PINS, None).is_ok()
    }

    fn copy(&self, job: Job, attempt: usize) -> Result<Value> {
        let stop = &job.stop;
        let base = &self.base.0;
        // Hold all source handles read-only. The staging writer checks every
        // target length and digest before it can be used, including on retry.
        let _source = checked(&self.source, &PINS, None)?;
        let mut fetched = Vec::new();
        let mut buffer = vec![0u8; CHUNK];
        let result = install_to(base, &PINS, stop, &PROGRESS, |file, emit| {
            fetched.push(file.name);
            let mut input = disk::read(&self.source.join(file.name))?;
            loop {
                running(stop)?;
                let n = input.read(&mut buffer).map_err(|_| STORAGE)?;
                if n == 0 {
                    return Ok(());
                }
                emit(&buffer[..n])?;
                if attempt == 1 && file.name == "model.bin" {
                    // Deterministic chance to click Cancel on fast local disks.
                    let start = Instant::now();
                    while !stop.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(45)
                    {
                        thread::sleep(Duration::from_millis(25));
                    }
                    return Err(FAILED);
                }
            }
        });
        assert!(!disk::present(&base.join(PART))?);
        if attempt == 1 {
            assert!(stop.load(Ordering::Acquire), "expected editor cancellation");
            assert_eq!(result, Err(FAILED));
            assert_eq!(fetched, PINS.each_ref().map(|p| p.name));
            assert!(!self.available());
            verified(&base.join(PACK), &PINS[..3], &AtomicBool::new(false))?;
            return Err(FAILED);
        }
        result?;
        assert_eq!(fetched, ["model.bin"]);
        assert_eq!(progress(), BYTES);
        assert!(self.available());
        Ok(json!({"available":true}))
    }

    fn reply(&self, command: Command) -> Result<Value> {
        let offline = || bundle::available(&self.worker, &self.pin, Model::ExtraText);
        match command {
            Command::LanguageStatus {} => Ok(json!({
                "supported":offline(), "available":offline() && self.available(),
                "bytes":BYTES, "completed":progress(),
            })),
            Command::Availability { source, target } => {
                let pair = Pair { source, target };
                let available = if extra_pair(&pair) {
                    offline() && self.available()
                } else {
                    bundle::available(&self.worker, &self.pin, Model::Text(&pair))
                };
                Ok(json!({"available":available}))
            }
            Command::Cancel { id } => {
                cancel(id, &employee());
                Ok(Value::Null)
            }
            _ => Err(FAILED),
        }
    }
}

#[test]
#[ignore = "requires isolated translation assets and the Playwright procedure editor"]
fn offline_language_onboarding() {
    const LIMIT: u64 = 8192;
    let env = |name| PathBuf::from(std::env::var_os(name).expect("explicit private fixture"));
    let editor = Editor {
        worker: env("COMPANION_TEST_MODEL_BUILD"),
        pin: std::env::var("COMPANION_TEST_MODEL_PIN").expect("independent manifest pin"),
        source: env("COMPANION_TEST_LANGUAGE_DATA"),
        base: tests::Scratch::new(),
    };
    assert!(!editor.available());
    let mut attempts = 0;
    thread::scope(|scope| {
        // The reader is dropped inside the scope, before the worker joins.
        let mut reader = inflight::InFlight::default();
        let mut input = std::io::stdin().lock();
        for _ in 0..512 {
            let mut line = Vec::new();
            if input
                .by_ref()
                .take(LIMIT)
                .read_until(b'\n', &mut line)
                .unwrap()
                == 0
            {
                break;
            }
            assert!(line.len() < LIMIT as usize);
            let (sequence, request): (u64, Request) = serde_json::from_slice(&line).unwrap();
            assert_eq!(request.expected_context, employee());
            match request.command {
                Command::GetLanguages { id, consent } => {
                    let job = Job::download(id, &request.expected_context, consent).unwrap();
                    assert!(bundle::available(
                        &editor.worker,
                        &editor.pin,
                        Model::ExtraText
                    ));
                    attempts += 1;
                    assert!(attempts <= 2);
                    let attempt = attempts;
                    let editor = &editor;
                    reader.launch(scope, job.stop.clone(), move || {
                        send(sequence, editor.copy(job, attempt));
                    });
                }
                Command::Translate {
                    id,
                    source,
                    target,
                    texts,
                } if source == "en"
                    && matches!(target.as_str(), "es" | "fr")
                    && texts == ["Wear gloves."] =>
                {
                    // Reserve before dispatch so an immediate Cancel cannot race the worker.
                    let job = match Job::reserve(id, &request.expected_context) {
                        Ok(job) => job,
                        Err(error) => {
                            send(sequence, Err(error));
                            continue;
                        }
                    };
                    let editor = &editor;
                    reader.launch(scope, job.stop.clone(), move || {
                        let result = translate_using(
                            &editor.worker,
                            &editor.pin,
                            &Pair { source, target },
                            &texts,
                            &job,
                            |stop| verified(&editor.base.0.join(PACK), &PINS, stop),
                        );
                        drop(job);
                        send(sequence, result);
                    });
                }
                command => send(sequence, editor.reply(command)),
            }
        }
    });
    assert_eq!(attempts, 2);
    assert!(editor.available());
}
