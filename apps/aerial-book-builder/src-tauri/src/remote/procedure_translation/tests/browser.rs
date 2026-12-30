//! One-shot adapter for the opt-in synthetic browser rehearsal.
//! The only inputs are the browser's command on stdin and a locally built
//! engine with a separately supplied manifest pin. No service, login,
//! downloads, saved profile, media file selection, or broadcast listener.
use super::*;

fn sample(root: &Path, pin: &str, command: Command) -> Result<Value, &'static str> {
    let example = |id| Job {
        id,
        stop: Arc::new(AtomicBool::new(false)),
    };
    let available = |model: Model<'_>| Ok(json!({"available":bundle::available(root, pin, model)}));
    match command {
        Command::Availability { source, target } if source == "en" && target == "es" => {
            available(Model::Text(&Pair { source, target }))
        }
        Command::WriterStatus { language, .. } => available(Model::Writing(&language)),
        Command::SpeechStatus { language } => available(Model::Speech(&language)),
        Command::Draft { id, request } => request.run(root, pin, &example(id)),
        Command::Transcribe { id, language, pcm } => {
            voice::transcribe(root, pin, &language, pcm, &example(id))
        }
        Command::Translate {
            id,
            source,
            target,
            texts,
        } if source == "en" && target == "es" => {
            translate(root, pin, &Pair { source, target }, &texts, &example(id))
        }
        _ => Err("Unexpected rehearsal command"),
    }
}

#[test]
#[ignore = "requires an isolated browser driving the separately verified model package"]
fn one_offline_example() {
    const LIMIT: u64 = 2 * 1024 * 1024;
    let root = std::env::var_os("COMPANION_TEST_MODEL_BUILD").expect("isolated model build");
    let pin = std::env::var("COMPANION_TEST_MODEL_PIN").expect("independent manifest hash");
    let mut request = Vec::new();
    std::io::stdin()
        .lock()
        .take(LIMIT + 1)
        .read_to_end(&mut request)
        .unwrap();
    assert!(!request.is_empty() && request.len() as u64 <= LIMIT);
    let command = serde_json::from_slice(&request).expect("one valid test command");
    let reply = sample(Path::new(&root), &pin, command).expect("approved offline example");
    println!("COMPANION_SAMPLE {reply}");
}
