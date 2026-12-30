//! Typed, bounded input and output for the optional on-device writing pack.
//! These commands return suggestions only. They do not issue service writes.
use super::{exchange, valid_text, Grant, Job, Model, FAILED, MAX_REPLY};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Polish,
    Reason,
    Quiz,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Step {
    step: usize,
    title: String,
    instruction: String,
    expected: String,
    warning: String,
}
impl Step {
    fn answers(&self) -> [&str; 4] {
        [
            &self.title,
            &self.instruction,
            &self.expected,
            &self.warning,
        ]
    }
    fn valid(&self, index: usize) -> bool {
        self.step == index
            && line(&self.title, 1200)
            && line(&self.instruction, 1200)
            && self
                .answers()
                .iter()
                .all(|value| value.is_empty() || line(value, 1200))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Draft {
    Polish {
        language: String,
        text: String,
    },
    Reason {
        language: String,
        #[serde(rename = "keyPoints")]
        key_points: String,
        rgb: String,
    },
    Quiz {
        language: String,
        steps: Vec<Step>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Question {
    step: usize,
    prompt: String,
    choices: [String; 3],
    correct: usize,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Quiz {
    questions: [Question; 5],
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    options: [String; 3],
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reason {
    reason: String,
}

fn line(value: &str, limit: usize) -> bool {
    valid_text(value, limit) && !value.contains('\n')
}

fn distinct(values: &[String], max: usize) -> bool {
    let mut seen = HashSet::new();
    values
        .iter()
        .all(|s| line(s, max) && seen.insert(s.trim().to_lowercase()))
}

impl Draft {
    pub(super) fn grant(&self) -> Grant {
        if matches!(self, Self::Quiz { .. }) {
            Grant::Quiz
        } else {
            Grant::Author
        }
    }
    fn language(&self) -> &str {
        match self {
            Self::Polish { language, .. }
            | Self::Reason { language, .. }
            | Self::Quiz { language, .. } => language,
        }
    }
    pub(super) fn payload(&self) -> Result<Vec<u8>, &'static str> {
        let valid = match self {
            Self::Polish { text, .. } => line(text, 1200),
            Self::Reason {
                key_points, rgb, ..
            } => {
                line(key_points, 1200)
                    && rgb.len() == 1_048_576
                    && STANDARD.decode(rgb).is_ok_and(|v| v.len() == 512 * 512 * 3)
            }
            Self::Quiz { steps, .. } => {
                (2..=40).contains(&steps.len())
                    && steps.iter().enumerate().all(|(i, s)| s.valid(i + 1))
                    && serde_json::to_vec(steps).is_ok_and(|v| v.len() <= 48_000)
            }
        };
        if !valid {
            return Err(FAILED);
        }
        serde_json::to_vec(self).map_err(|_| FAILED)
    }

    pub(super) fn result(&self, bytes: &[u8]) -> Result<Value, &'static str> {
        if bytes.len() > MAX_REPLY {
            return Err(FAILED);
        }
        match self {
            Self::Polish { text, .. } => {
                let Options { options } = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
                if !distinct(&options, 1200)
                    || options
                        .iter()
                        .any(|v| v.trim().to_lowercase() == text.trim().to_lowercase())
                {
                    return Err(FAILED);
                }
                Ok(json!({"options":options}))
            }
            Self::Reason { .. } => {
                let Reason { reason } = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
                if !line(&reason, 400) {
                    return Err(FAILED);
                }
                Ok(json!({"reason":reason}))
            }
            Self::Quiz { steps, .. } => {
                let Quiz { questions } = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
                let mut seen = HashSet::new();
                let facts = steps.iter().flat_map(Step::answers).collect::<HashSet<_>>();
                for q in &questions {
                    let source = steps
                        .get(q.step.checked_sub(1).ok_or(FAILED)?)
                        .ok_or(FAILED)?;
                    if q.correct >= 3
                        || !line(&q.prompt, 1200)
                        || !seen.insert(q.prompt.trim().to_lowercase())
                        || !distinct(&q.choices, 96)
                        || q.choices.iter().enumerate().any(|(i, answer)| {
                            !facts.contains(answer.as_str())
                                || source.answers().contains(&answer.as_str()) != (q.correct == i)
                        })
                    {
                        return Err(FAILED);
                    }
                }
                Ok(json!({"questions":questions}))
            }
        }
    }

    pub(super) fn run(self, root: &Path, pin: &str, job: &Job) -> Result<Value, &'static str> {
        let output = exchange(
            root,
            pin,
            Model::Writing(self.language()),
            self.payload()?,
            job,
        )?;
        self.result(&output)
    }
}
