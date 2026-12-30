//! One window of mono PCM at 16 kHz. Filenames, encoded media and arbitrary
//! decoder options never cross the worker boundary.
use super::{exchange, valid_text, Job, Model, FAILED, MAX_REPLY};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Segment {
    start_ms: usize,
    end_ms: usize,
    text: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Transcript {
    segments: Vec<Segment>,
}

fn check_pcm(pcm: &str) -> Result<usize, &'static str> {
    if !(10668..=1280000).contains(&pcm.len()) {
        return Err(FAILED);
    }
    let bytes = STANDARD.decode(pcm).map_err(|_| FAILED)?;
    if bytes.len() % 2 != 0 || !(8000..=960000).contains(&bytes.len()) {
        return Err(FAILED);
    }
    Ok(bytes.len() / 32)
}

fn checked_transcript(bytes: &[u8], duration: usize) -> Result<Value, &'static str> {
    if bytes.len() > MAX_REPLY {
        return Err(FAILED);
    }
    let reply: Transcript = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
    // A silent window between two instructions is fine. The author still
    // needs at least one complete suggestion across the whole recording.
    if reply.segments.len() > 40 {
        return Err(FAILED);
    }
    let mut previous = 0;
    for cue in &reply.segments {
        if cue.start_ms < previous
            || cue.end_ms <= cue.start_ms
            || cue.end_ms > duration
            || !valid_text(&cue.text, 1200)
            || cue.text.encode_utf16().count() > 1200
            || cue.text.contains([
                '\n', '\u{061c}', '\u{200b}', '\u{200e}', '\u{200f}', '\u{feff}',
            ])
            || cue
                .text
                .chars()
                .any(|c| matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        {
            return Err(FAILED);
        }
        previous = cue.end_ms;
    }
    serde_json::to_value(reply).map_err(|_| FAILED)
}

pub(super) fn transcribe(
    root: &Path,
    pin: &str,
    language: &str,
    pcm: String,
    job: &Job,
) -> Result<Value, &'static str> {
    let duration = check_pcm(&pcm)?;
    let model = Model::Speech(language);
    let bytes = serde_json::to_vec(&json!({"pcm":pcm,"language":language})).map_err(|_| FAILED)?;
    if bytes.len() > 1281024 {
        return Err(FAILED);
    }
    checked_transcript(&exchange(root, pin, model, bytes, job)?, duration)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds_encoded_speech_before_running_the_worker() {
        for n in [0, 7998, 8001, 960002] {
            assert!(check_pcm(&STANDARD.encode(vec![0; n])).is_err());
        }
        assert!(check_pcm(&"%".repeat(11000)).is_err());
        assert_eq!(check_pcm(&STANDARD.encode(vec![0; 8000])), Ok(250));
        assert_eq!(check_pcm(&STANDARD.encode(vec![0; 960000])), Ok(30000));
    }
    #[test]
    fn no_late_unsafe_or_partial_reply_reaches_the_editor() {
        let parse = |data: Value| checked_transcript(data.to_string().as_bytes(), 720);
        let first = json!({"startMs":0,"endMs":350,"text":"Abra el plano."});
        let next = json!({"startMs":350,"endMs":720,"text":"Revise la fecha."});
        let ok = json!({"segments":[first,next]});
        assert_eq!(parse(ok.clone()), Ok(ok));
        assert!(parse(json!({"segments":[]})).is_ok());
        for reply in [
            json!({"segments":[first,first]}),
            json!({"segments":[next,first]}),
            json!({"segments":[{"startMs":1,"endMs":721,"text":"Stop."}]}),
            json!({"segments":[{"startMs":0,"endMs":100,"text":"\u{202e}7"}]}),
            json!({"segments":[{"startMs":0,"endMs":100,"text":" " }]}),
            json!({"segments":[{"startMs":0,"endMs":100,"text":"Open.","path":"file"}]}),
            json!({"segments":[first],"notes":"extra"}),
            json!({"segments":(0..41).map(|n| json!({"startMs":n,"endMs":n+1,"text":"Stop."})).collect::<Vec<_>>()}),
        ] {
            assert!(parse(reply).is_err())
        }
    }
}
