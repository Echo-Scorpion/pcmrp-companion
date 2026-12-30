//! The main window identifies a retained approval. Only the service can supply bytes.
use super::{
    positive_version, protected, signed_body, valid_digest, valid_id, verified_bytes,
    ServiceContext, COPY_CHANGED, INVALID, MAX_BYTES, UNAVAILABLE,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct State {
    current: Option<String>,
    held: bool,
    archived: bool,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Item {
    language: String,
    volume: i32,
    sha256: String,
    source_sha256: String,
    size: usize,
    pages: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    pub(super) expected_context: ServiceContext,
    expected_state: State,
    procedure_id: String,
    revision: String,
    approval: Item,
}

fn language(value: &str) -> bool {
    let (base, region) = value
        .split_once('-')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    (2..=3).contains(&base.len())
        && base.bytes().all(|b| b.is_ascii_lowercase())
        && region.map_or(true, |s| {
            s.len() == 2 && s.bytes().all(|b| b.is_ascii_uppercase())
        })
}

impl Save {
    pub(super) fn parse(params: Value) -> Result<Self, &'static str> {
        let save: Self = serde_json::from_value(params).map_err(|_| INVALID)?;
        let file = &save.approval;
        if !valid_id(&save.procedure_id)
            || !positive_version(&save.revision)
            || !language(&file.language)
            || file.volume <= 0
            || !valid_digest(&file.sha256)
            || !valid_digest(&file.source_sha256)
            || !(1..=MAX_BYTES).contains(&file.size)
            || !(1..=64).contains(&file.pages)
            || save.expected_state.archived != save.expected_state.current.is_none()
            || save
                .expected_state
                .current
                .as_deref()
                .is_some_and(|v| !positive_version(v))
        {
            return Err(INVALID);
        }
        Ok(save)
    }

    pub(super) fn label(&self) -> String {
        format!(
            "{} revision {} {} audit part {}",
            self.procedure_id, self.revision, self.approval.language, self.approval.volume
        )
    }

    pub(super) fn source(&self) -> protected::Source<'_> {
        protected::Source {
            expected_context: &self.expected_context,
            expected_state: json!(self.expected_state),
            procedure_id: &self.procedure_id,
            revision: &self.revision,
            original_sha256: &self.approval.sha256,
            copy_id: None,
            file: Some(protected::Volume {
                language: &self.approval.language,
                volume: self.approval.volume,
            }),
            pages: Some(self.approval.pages),
        }
    }

    pub(super) fn read(&self, include_bytes: bool) -> Value {
        let mut body = json!({"expected_context":self.expected_context,"procedure_id":self.procedure_id,"revision":self.revision});
        if include_bytes {
            body["file"] = json!({"language":self.approval.language,"volume":self.approval.volume});
        }
        json!({"method":"POST","path":"/lean/sop-approval-pdfs","contract":"companion-v1","commandId":"",
            "cursor":"","contentType":"application/json","body":body.to_string()})
    }

    pub(super) fn verified(
        &self,
        reply: &Value,
        include_bytes: bool,
    ) -> Result<Vec<u8>, &'static str> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reply<'a> {
            contract: &'a str,
            context: ServiceContext,
            procedure_id: &'a str,
            revision: &'a str,
            state: State,
            items: Vec<Item>,
            #[serde(borrow)]
            data: Option<&'a str>,
            #[serde(rename = "approved_at")]
            _approved_at: String,
            #[serde(rename = "approved_by")]
            _approved_by: Option<String>,
            #[serde(rename = "previous_revision")]
            _previous_revision: Option<String>,
            #[serde(rename = "next_revision")]
            _next_revision: Option<String>,
        }
        let raw = signed_body(reply, MAX_BYTES)?;
        let response: Reply<'_> = serde_json::from_slice(&raw).map_err(|_| UNAVAILABLE)?;
        if response.contract != "companion-v1"
            || response.context != self.expected_context
            || response.procedure_id != self.procedure_id
            || response.revision != self.revision
            || response.data.is_some() != include_bytes
            || (include_bytes && response.items.len() != 1)
            || !response.items.contains(&self.approval)
        {
            return Err(UNAVAILABLE);
        }
        if response.state != self.expected_state {
            return Err(COPY_CHANGED);
        }
        match response.data {
            None => Ok(Vec::new()),
            Some(data) => {
                verified_bytes(data, self.approval.size, &self.approval.sha256, MAX_BYTES)
            }
        }
    }
}

#[cfg(test)]
#[path = "procedure_approval_tests.rs"]
mod tests;
