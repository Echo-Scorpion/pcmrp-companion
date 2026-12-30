//! Laptop trial: authorize the exact part before opening this operator's supplier catalog.
use crate::{device_files, Client, Request, ServiceContext};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::SystemTime;

const INVALID: &str = "The supplier catalog is invalid. Refresh the trial catalog.";
const ACCESS: &str = "Supplier lookup access changed";
const READ_FAILED: &str =
    "Could not verify this part with the shared Purchasing service. Try again.";
const UNAVAILABLE: &str = "The supplier catalog is unavailable on this workstation.";
const CATALOG_LIMIT: u64 = 32 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SupplierSelection {
    context: ServiceContext,
    role: String,
    partno: String,
}

#[derive(Deserialize)]
struct Catalog<'a> {
    schema_version: u32,
    service_instance: &'a str,
    actor_sid: &'a str,
    captured_at: &'a str,
    #[serde(borrow)]
    parts: HashMap<String, &'a RawValue>,
}

#[derive(Deserialize, Serialize)]
struct PriceBreak {
    minimum_stock: Option<String>,
    minimum_purchase: String,
    price_per_stock_unit: String,
}

#[derive(Deserialize, Serialize)]
struct SupplierOption {
    supplier_id: String,
    name: String,
    vendor_part_number: Option<String>,
    selectable: bool,
    review_reason: Option<String>,
    source_status: Option<String>,
    payment_terms: Option<String>,
    currency: Option<String>,
    price_breaks: Vec<PriceBreak>,
    lead_time_days: Option<String>,
    price_date: Option<String>,
    ship_to_address: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Terms {
    status: String,
    stock_unit: Option<String>,
    purchase_unit: Option<String>,
    stock_per_purchase_unit: Option<String>,
    pack_size_stock: Option<String>,
    options: Vec<SupplierOption>,
}

fn authorize(
    reply: &crate::Reply,
    selected: &SupplierSelection,
) -> Result<Option<Value>, &'static str> {
    if matches!(reply.status, 401 | 403 | 426) {
        return Err(ACCESS);
    }
    if reply.status != 200 {
        return Err(READ_FAILED);
    }
    let bytes = STANDARD
        .decode(&reply.body_base64)
        .map_err(|_| READ_FAILED)?;
    let page: Value = serde_json::from_slice(&bytes).map_err(|_| READ_FAILED)?;
    if page["contract"] != "companion-v1"
        || page["context"] != json!(selected.context)
        || page["role"] != selected.role
    {
        return Err(ACCESS);
    }
    let result = &page["result"];
    let items = result["items"].as_array().ok_or(READ_FAILED)?;
    match (result["total"].as_u64(), items.as_slice()) {
        (Some(0), []) => Ok(None),
        (Some(1), [row]) if row["partno"] == selected.partno => Ok(Some(page)),
        _ => Err(READ_FAILED),
    }
}

fn annotated(
    mut detail: Value,
    selected: &SupplierSelection,
    captured_at: &str,
    now: SystemTime,
) -> Result<Value, &'static str> {
    let captured = DateTime::parse_from_rfc3339(captured_at).map_err(|_| INVALID)?;
    let age = chrono::DateTime::<chrono::Utc>::from(now).signed_duration_since(captured);
    if age < -chrono::Duration::minutes(5) {
        return Err(INVALID);
    }
    detail["captured_at"] = json!(captured_at);
    detail["partno"] = json!(selected.partno);
    detail["stale"] = json!(age > chrono::Duration::hours(48));
    Ok(detail)
}

fn shared_terms(
    page: &Value,
    selected: &SupplierSelection,
    now: SystemTime,
) -> Result<Option<Value>, &'static str> {
    let terms = &page["supplier_terms"];
    if terms["status"] == "not_captured" {
        // Previous generations may have an enrolled, actor-bound trial catalog.
        return Ok(None);
    }
    let value: Terms = serde_json::from_value(terms.clone()).map_err(|_| INVALID)?;
    if !matches!(value.status.as_str(), "available" | "no_match") {
        return Err(INVALID);
    }
    let captured = page["freshness"]["last_load"].as_str().ok_or(INVALID)?;
    annotated(json!(value), selected, captured, now).map(Some)
}

fn part_terms(
    bytes: &[u8],
    selected: &SupplierSelection,
    now: SystemTime,
) -> Result<Value, &'static str> {
    let catalog: Catalog = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if catalog.schema_version != 2 {
        return Err(INVALID);
    }
    if catalog.service_instance != selected.context.instance_id
        || catalog.actor_sid != selected.context.actor_sid
    {
        return Err("This supplier catalog belongs to a different enrollment or account. Refresh the trial catalog.");
    }
    let detail = if let Some(raw) = catalog.parts.get(&selected.partno) {
        let terms: Terms = serde_json::from_str(raw.get()).map_err(|_| INVALID)?;
        if !matches!(terms.status.as_str(), "available" | "no_match") {
            return Err(INVALID);
        }
        json!(terms)
    } else {
        json!({"status":"no_match","stock_unit":null,"purchase_unit":null,
             "stock_per_purchase_unit":null,"pack_size_stock":null,"options":[]})
    };
    annotated(detail, selected, catalog.captured_at, now)
}

impl Client {
    pub fn purchasing_suppliers(
        &self,
        selected: &SupplierSelection,
    ) -> Result<Value, &'static str> {
        if !selected.context.valid_for(self.instance_id())
            || !matches!(selected.role.as_str(), "Operator" | "Administrator")
            || selected.partno.trim().is_empty()
            || selected.partno != selected.partno.trim()
            || selected.partno.chars().count() > 256
            || selected.partno.chars().any(char::is_control)
        {
            return Err("Invalid supplier lookup");
        }
        let reply = self.http(Request {
            method: "POST".into(), path: "/inventory/query".into(), contract: "companion-v1".into(),
            command_id: String::new(), cursor: String::new(), content_type: "application/json".into(),
            body: json!({"column_filters":{"partno":{"type":"set","values":[selected.partno]}},"limit":1,"require_purchasing":true}).to_string(),
        })?;
        let Some(page) = authorize(&reply, selected)? else {
            return Ok(Value::Null);
        };
        if let Some(terms) = shared_terms(&page, selected, SystemTime::now())? {
            return Ok(terms);
        }
        let base = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(UNAVAILABLE)?)
            .join("PCMRPCompanion");
        let _base = device_files::directory(&base).map_err(|_| UNAVAILABLE)?;
        let directory = base.join("PurchasingTrial");
        let _directory = device_files::directory(&directory).map_err(|_| UNAVAILABLE)?;
        let (_, bytes) = device_files::read(&directory.join("suppliers.json"), CATALOG_LIMIT)
            .map_err(|_| UNAVAILABLE)?;
        part_terms(&bytes, selected, SystemTime::now())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn selection() -> SupplierSelection {
        SupplierSelection {
            context: ServiceContext {
                instance_id: "26c7151a-aaaa-4139-bffe-76e98ceb3694".into(),
                actor_sid: "S-1-5-21-123-456-789-1001".into(),
            },
            role: "Operator".into(),
            partno: "BOLT".into(),
        }
    }

    fn reply(status: u16, body: &Value) -> crate::Reply {
        crate::Reply {
            status,
            headers: Default::default(),
            body_base64: STANDARD.encode(serde_json::to_vec(body).unwrap()),
        }
    }

    #[test]
    fn inventory_must_return_the_same_actor_role_and_exact_part() {
        let selected = selection();
        let mut page = json!({"context":selected.context, "role":selected.role,
            "contract":"companion-v1", "result":{"total":1, "items":[{"partno":"BOLT"}]}});
        assert_eq!(
            authorize(&reply(200, &page), &selected),
            Ok(Some(page.clone()))
        );
        assert_eq!(authorize(&reply(403, &page), &selected), Err(ACCESS));
        assert_eq!(authorize(&reply(503, &page), &selected), Err(READ_FAILED));
        page["result"]["items"][0]["partno"] = json!("BOLT-2");
        assert_eq!(authorize(&reply(200, &page), &selected), Err(READ_FAILED));
        page["result"] = json!({"total":0, "items":[]});
        assert_eq!(authorize(&reply(200, &page), &selected), Ok(None));
        page["role"] = json!("Administrator");
        assert_eq!(authorize(&reply(200, &page), &selected), Err(ACCESS));
        page["role"] = json!("Operator");
        page["context"]["actor_sid"] = json!("S-1-5-21-123-456-789-1002");
        assert_eq!(authorize(&reply(200, &page), &selected), Err(ACCESS));
    }

    #[test]
    fn choose_the_verified_shared_capture_and_only_fall_back_when_not_captured() {
        let selected = selection();
        let mut data = json!({"freshness":{"last_load":"1970-01-02T00:00:00Z"},
            "supplier_terms":{"status":"available","stock_unit":"EA","options":[],"private":"never returned"}});
        let now = UNIX_EPOCH + Duration::from_secs(2 * 86_400);
        let detail = shared_terms(&data, &selected, now).unwrap().unwrap();
        assert_eq!(detail["partno"], "BOLT");
        assert_eq!(detail["stock_unit"], "EA");
        assert!(detail.get("private").is_none());
        data["supplier_terms"]["status"] = json!("invalid");
        assert_eq!(shared_terms(&data, &selected, now), Err(INVALID));
        data["supplier_terms"]["status"] = json!("not_captured");
        assert_eq!(shared_terms(&data, &selected, now), Ok(None));
    }

    #[test]
    fn catalog_matches_enrollment_and_returns_only_the_requested_row_with_its_age() {
        let selected = selection();
        let mut catalog = json!({
            "schema_version": 2, "captured_at": "1970-01-02T00:00:00Z",
            "service_instance": selected.context.instance_id, "actor_sid": selected.context.actor_sid,
            "parts": {"BOLT":{"status":"available","stock_unit":"EA","purchase_unit":"BOX","stock_per_purchase_unit":"10","pack_size_stock":"10","options":[{"supplier_id":"S1","name":"Supplier","selectable":true,"price_breaks":[{"minimum_stock":"20","minimum_purchase":"2","price_per_stock_unit":"1.125"}]}]},
                      "OTHER":{"secret":"should never be returned"}}
        });
        let read = |value: &Value, days: u64, sel: &SupplierSelection| {
            part_terms(
                &serde_json::to_vec(value).unwrap(),
                sel,
                UNIX_EPOCH + Duration::from_secs(days * 86_400),
            )
        };
        let result = read(&catalog, 2, &selected).unwrap();
        assert_eq!(
            result["options"][0]["price_breaks"][0]["price_per_stock_unit"],
            "1.125"
        );
        assert_eq!(result["stale"], false);
        assert!(!result.to_string().contains("OTHER"));
        assert_eq!(read(&catalog, 4, &selected).unwrap()["stale"], true);
        assert!(read(&catalog, 0, &selected).is_err());
        let absent = SupplierSelection {
            partno: "UNLISTED".into(),
            ..selection()
        };
        assert_eq!(read(&catalog, 2, &absent).unwrap()["status"], "no_match");
        catalog["actor_sid"] = json!("another user");
        assert!(read(&catalog, 2, &selected).is_err());
        catalog["actor_sid"] = json!(selected.context.actor_sid);
        catalog["service_instance"] = json!("a different enrollment");
        assert!(read(&catalog, 2, &selected).is_err());
    }
}
