//! Read the current editable edition, retaining private storage references only
//! in the prepared command. A reviewer sees the instructions and media labels.
use super::changes::revision;
use super::procedure_edits::{display_label, has_marks};
use super::{json, DraftProcedure, Error, Integration, Value};

pub(super) struct Source {
    pub content: Value,
    pub before: Value,
    pub approvers: Vec<String>,
    pub handoff: Option<Value>,
}

fn identities(people: &Value, maximum: usize) -> Result<Vec<String>, Error> {
    let mut sids = Vec::new();
    if !people.is_null() {
        for person in people.as_array().ok_or(Error::InvalidReply)? {
            let sid = person["sid"]
                .as_str()
                .filter(|v| display_label(v))
                .ok_or(Error::InvalidReply)?;
            if sids.len() == maximum || sids.iter().any(|s| s == sid) {
                return Err(Error::InvalidReply);
            }
            sids.push(sid.to_owned());
        }
    }
    Ok(sids)
}

fn label(media: &Value) -> Value {
    json!({"mime":media["mime"],"role":media["role"],"alt":media["alt"],
        "duration_ms":media["duration_ms"],"size":media["size"]})
}

fn comparison(content: &Value) -> Value {
    let mut result = json!({});
    for field in [
        "title",
        "language",
        "station",
        "part_number",
        "operation",
        "occurrence",
        "signoffs",
        "folder",
        "tags",
        "review_on",
        "translations",
    ] {
        result[field] = content[field].clone();
    }
    let paper = &content["paper"];
    for field in [
        "orientation",
        "steps_per_page",
        "cover",
        "colour",
        "watermark",
        "full_images",
        "border_colour",
        "header_colour",
        "header_text",
        "footer_colour",
        "footer_text",
        "cards",
    ] {
        if let Some(value) = paper.get(field) {
            result["paper"][field] = value.clone();
        }
    }
    let mut steps = Vec::new();
    for source in content["steps"].as_array().into_iter().flatten() {
        let mut step = json!({});
        for field in [
            "title",
            "instruction",
            "expected",
            "warning",
            "fields",
            "instruction_marks",
            "expected_marks",
            "check",
            "critical",
            "require_photo",
            "planned_seconds",
            "seconds_per_part",
            "link",
            "photo_role",
        ] {
            if let Some(value) = source.get(field) {
                step[field] = value.clone();
            }
        }
        if !source["photo"].is_null() {
            step["photo"] = label(&source["photo"]);
        }
        if let Some(items) = source["media"].as_array() {
            step["media"] = json!(items.iter().map(label).collect::<Vec<_>>());
        }
        steps.push(step);
    }
    result["steps"] = Value::Array(steps);
    result
}

impl Source {
    pub(super) fn load(api: &Integration, edit: &DraftProcedure) -> Result<Self, Error> {
        let key = &edit.procedure_id;
        let expected = &edit.expected_revision;
        if expected == "0" {
            return Ok(Self {
                before: json!({"procedure_id":key,"revision":"0"}),
                content: json!({"procedure_id":key,"language":edit.language,"steps":[],"signoffs":1}),
                approvers: Vec::new(),
                handoff: None,
            });
        }
        let mut doc: Value = api.send(
            "/lean/procedure",
            json!({"procedure_id":key,"revision":expected,"check_library_holds":true}),
            None,
        )?;
        if doc.get("reader_print").is_some_and(|v| v != true) {
            return Err(Error::Denied);
        }
        let status = edit.expected_status.as_deref().ok_or(Error::InvalidInput)?;
        let current = &doc["current"];
        if doc["held"] != false
            || doc["source_review_required"] == true
            || doc["link_review_required"] == true
            || has_marks(&doc["links_changed"])
            || ["selected", "latest"].iter().any(|name| {
                doc[*name]["procedure_id"] != key.as_str()
                    || doc[*name]["revision"] != expected.as_str()
                    || doc[*name]["status"] != status
            })
            || (status == "approved" && current["revision"] != expected.as_str())
            || (!current.is_null()
                && (current["procedure_id"] != key.as_str()
                    || current["status"] != "approved"
                    || !current["revision"].as_str().is_some_and(|s| {
                        revision(s)
                            && (status == "approved"
                                || s.parse::<i64>().ok() < expected.parse::<i64>().ok())
                    })))
        {
            return Err(Error::Conflict);
        }
        let current_revision = current["revision"].clone();
        let content = doc["content"].take();
        let steps = content["steps"].as_array().ok_or(Error::InvalidReply)?;
        let signoffs = content["signoffs"]
            .as_u64()
            .filter(|n| (1..=2).contains(n))
            .ok_or(Error::InvalidReply)?;
        if content["procedure_id"] != key.as_str()
            || content["title"] != doc["selected"]["title"]
            || content["station"] != doc["selected"]["station"]
            || !content["title"].is_string()
            || !content["station"].is_string()
            || !content["language"].is_string()
            || !(1..=40).contains(&steps.len())
            || !steps.iter().all(Value::is_object)
        {
            return Err(Error::InvalidReply);
        }
        if doc["review_pool"] == true
            || ["manual", "source_status", "source_snapshot"]
                .iter()
                .any(|name| has_marks(&doc[*name]))
            || steps.iter().any(|s| !s["document_source"].is_null())
            || (!content["paper"]["cover_notes"].is_null()
                && (!edit.steps.is_empty()
                    || edit.paper.as_ref().is_some_and(|p| p.cover == Some(false))))
        {
            return Err(Error::ReviewRequired);
        }
        let approvers = identities(&doc["approvers"], 2)?;
        if !approvers.is_empty() && approvers.len() != signoffs as usize {
            return Err(Error::ReviewRequired);
        }
        let mut before = comparison(&content);
        before["procedure_id"] = json!(key);
        before["revision"] = json!(expected);
        before["status"] = json!(status);
        before["approved_revision"] = current_revision;
        before["approver_names"] = json!(doc["approvers"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| &p["name"])
            .collect::<Vec<_>>());
        let team = &doc["handoff"];
        let contributors = identities(&team["contributors"], 8)?;
        if status != "approved"
            && doc["author"] != api.context.actor_sid
            && !contributors.contains(&api.context.actor_sid)
        {
            return Err(Error::Denied);
        }
        let handoff = if team.is_null() {
            None
        } else {
            let ordered = team["ordered"].as_bool().ok_or(Error::InvalidReply)?;
            if (ordered && approvers.len() != 2) || has_marks(&team["unavailable"]) {
                return Err(Error::ReviewRequired);
            }
            before["contributor_names"] = json!(team["contributors"]
                .as_array()
                .ok_or(Error::InvalidReply)?
                .iter()
                .map(|p| &p["name"])
                .collect::<Vec<_>>());
            before["ordered"] = json!(ordered);
            Some(json!({"contributors":contributors,"note":team["note"],"ordered":ordered}))
        };
        if status != "approved" && !doc["tracking"].is_null() {
            let schedule = &doc["tracking"];
            before["tracking"] = json!({
                "workers":schedule["workers"].as_array().ok_or(Error::InvalidReply)?.iter().map(|p| &p["name"]).collect::<Vec<_>>(),
                "schedule":schedule["schedule"],"instruction":schedule["instruction"],
                "checks_per_worker":schedule["checks_per_worker"]
            });
        }
        Ok(Self {
            content,
            before,
            approvers,
            handoff,
        })
    }
}
