//! Prepare a version-bound card proposal. A separate supervisor still approves it.
use super::changes::{key, quantity, revision};
use super::kanban_values::brief;
use super::revisions::existing;
use super::{
    json, CardDesign, CardPhoto, CardSetup, CardSupplier, Error, Integration, Receipt, SourceKind,
    Systems, Value,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigureCard {
    pub card_id: String,
    /// "0" means create only. Every other value must match the visible release.
    pub expected_version: String,
    pub expected_policy: String,
    pub part_number: String,
    pub stock_unit: String,
    pub note: String,
    pub changes: CardChanges,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetCardRetired {
    pub card_id: String,
    pub expected_version: String,
    pub expected_policy: String,
    pub retired: bool,
    pub note: String,
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ClearCardField {
    Description,
    UsedFor,
    SecondBin,
    LeadDays,
    Order,
    ProcedureId,
    SecondProcedureId,
    Photo,
    Supplier,
    ItemCode,
    Barcode,
    Headings,
    #[serde(rename = "custom_field_1")]
    CustomField1,
    #[serde(rename = "custom_field_2")]
    CustomField2,
    PrintLanguage,
    HeaderColor,
    HeaderTextColor,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
pub struct CardChanges {
    pub description: Option<String>,
    pub used_for: Option<String>,
    pub source_kind: Option<SourceKind>,
    pub source: Option<String>,
    pub area: Option<String>,
    pub bin: Option<String>,
    pub second_bin: Option<String>,
    pub trigger: Option<String>,
    pub refill: Option<String>,
    pub order_quantity: Option<String>,
    pub order_unit: Option<String>,
    pub lead_days: Option<u16>,
    pub procedure_id: Option<String>,
    pub second_procedure_id: Option<String>,
    pub photo: Option<CardPhoto>,
    pub design: Option<CardDesign>,
    /// Replaces the entire buyer block. Omitting this field keeps the existing terms.
    pub replace_supplier: Option<CardSupplier>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub clear: Vec<ClearCardField>,
}

pub(super) fn submitted(id: &str, r: &Receipt) -> bool {
    r.outcome == "kanban_submitted" && r.reference == id && revision(&r.revision)
}

fn ready(
    client: &Integration,
    access: &Systems,
    id: &str,
    version: &str,
    policy: &str,
) -> Result<Option<CardSetup>, Error> {
    let mut source = client.card_source(id, access, true)?;
    if !source.access.policy.is_some_and(|p| p.approval_required) {
        return Err(Error::ReviewRequired);
    }
    if source.access.revision != policy {
        return Err(Error::Conflict);
    }
    let Some(row) = source.items.pop() else {
        return if version == "0" {
            Ok(None)
        } else {
            Err(Error::Conflict)
        };
    };
    if row.version != version
        || row.pending
        || row
            .refill
            .is_some_and(|r| !matches!(r.state.as_str(), "cancelled" | "refilled"))
    {
        return Err(Error::Conflict);
    }
    if row.has_supplier && !access.purchasing {
        return Err(Error::Denied);
    }
    Ok(Some(row.card))
}

// These operations begin with a typed service value. Drop only absent optional
// fields, so carrying an existing design through an edit preserves its headings.
fn sparse(value: &mut Value) {
    if let Some(fields) = value.as_object_mut() {
        fields.retain(|_, v| !v.is_null());
        fields.values_mut().for_each(sparse);
    }
}
fn merge(target: &mut Value, patch: Value) {
    if let (Some(dest), Value::Object(fields)) = (target.as_object_mut(), &patch) {
        for (name, value) in fields {
            merge(dest.entry(name).or_insert(Value::Null), value.clone());
        }
    } else {
        *target = patch;
    }
}
fn preview(card: &Value, version: &str) -> Value {
    let mut before = card.clone();
    if let Some(photo) = before.get_mut("photo").and_then(Value::as_object_mut) {
        photo.remove("data");
    }
    before["version"] = json!(version);
    before
}
fn body(policy: &str, version: &str, note: &str, card: Value) -> Value {
    json!({"expected_policy":policy,"note":note,"rows":[{"expected_version":version,"card":card}]})
}

impl CardChanges {
    fn valid(&self) -> bool {
        let mut unique = HashSet::new();
        self.clear.iter().all(|field| unique.insert(field))
            && [
                &self.description,
                &self.used_for,
                &self.source,
                &self.area,
                &self.bin,
                &self.second_bin,
            ]
            .into_iter()
            .flatten()
            .all(|s| brief(s, 96))
            && self.trigger.as_ref().is_none_or(|s| quantity(s, false))
            && self.refill.as_ref().is_none_or(|s| quantity(s, true))
            && self.order_quantity.is_some() == self.order_unit.is_some()
            && self
                .order_quantity
                .as_ref()
                .is_none_or(|s| quantity(s, true))
            && self.order_unit.as_ref().is_none_or(|s| brief(s, 12))
            && self.lead_days.is_none_or(|n| n <= 3650)
            && self.procedure_id.as_deref().is_none_or(key)
            && self.second_procedure_id.as_deref().is_none_or(key)
            && self.photo.as_ref().is_none_or(CardPhoto::valid)
            && self.design.as_ref().is_none_or(CardDesign::valid)
            && self
                .replace_supplier
                .as_ref()
                .is_none_or(CardSupplier::valid)
    }

    fn apply(&self, card: &mut Value) -> Result<(), Error> {
        let mut patch = json!(self);
        sparse(&mut patch);
        let fields = patch.as_object_mut().ok_or(Error::InvalidInput)?;
        fields.remove("clear");
        if fields.is_empty() && self.clear.is_empty() {
            return Err(Error::InvalidInput);
        }
        for field in &self.clear {
            let name = json!(field);
            let name = name.as_str().ok_or(Error::InvalidInput)?;
            let (target, conflict) = match field {
                ClearCardField::Order => {
                    if self.order_quantity.is_some() {
                        return Err(Error::InvalidInput);
                    }
                    let available = card.as_object_mut().ok_or(Error::InvalidReply)?;
                    available.remove("order_unit");
                    available.remove("order_quantity");
                    continue;
                }
                ClearCardField::Barcode => {
                    if self.design.as_ref().is_some_and(|d| {
                        d.barcode.is_some()
                            || d.code128.is_some()
                            || d.barcode_on_bins == Some(true)
                    }) {
                        return Err(Error::InvalidInput);
                    }
                    if let Some(group) = card.get_mut("design").and_then(Value::as_object_mut) {
                        for key in ["barcode", "code128", "barcode_on_bins"] {
                            group.remove(key);
                        }
                    }
                    continue;
                }
                ClearCardField::ItemCode
                | ClearCardField::Headings
                | ClearCardField::CustomField1
                | ClearCardField::CustomField2
                | ClearCardField::PrintLanguage
                | ClearCardField::HeaderColor
                | ClearCardField::HeaderTextColor => (
                    &mut card["design"],
                    fields.get("design").and_then(|d| d.get(name)).is_some(),
                ),
                ClearCardField::Supplier => (&mut *card, self.replace_supplier.is_some()),
                _ => (&mut *card, fields.contains_key(name)),
            };
            if conflict {
                return Err(Error::InvalidInput);
            }
            if let Some(group) = target.as_object_mut() {
                group.remove(name);
            }
        }
        if let Some(terms) = fields.remove("replace_supplier") {
            card["supplier"] = terms;
        }
        if let (Some(edit), Some(group)) = (
            &self.design,
            card.get_mut("design").and_then(Value::as_object_mut),
        ) {
            if edit.code128.is_some() {
                group.remove("barcode");
            }
            if edit.barcode.is_some() {
                group.remove("code128");
            }
        }
        merge(card, patch);
        Ok(())
    }
}

impl ConfigureCard {
    pub(super) fn valid(&self) -> bool {
        let creating = self.expected_version == "0";
        key(&self.card_id)
            && revision(&self.expected_policy)
            && (creating || existing(&self.expected_version))
            && brief(&self.note, 96)
            && brief(&self.part_number, 48)
            && self.part_number.to_uppercase() == self.part_number
            && brief(&self.stock_unit, 12)
            && self.changes.valid()
            && (!creating || (self.changes.clear.is_empty() && self.new_card().is_ok()))
    }

    fn new_card(&self) -> Result<Value, Error> {
        let mut value = json!({"card_id":self.card_id,"part_number":self.part_number,
            "stock_unit":self.stock_unit,"retired":false});
        self.changes.apply(&mut value)?;
        validated(value)
    }

    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        procedure: &mut bool,
        buyer: &mut bool,
    ) -> Result<(Value, Value), Error> {
        if self.changes.replace_supplier.is_some()
            || self.changes.clear.contains(&ClearCardField::Supplier)
        {
            if !access.purchasing {
                return Err(Error::Denied);
            }
            *buyer = true;
        }
        let prior = ready(
            client,
            access,
            &self.card_id,
            &self.expected_version,
            &self.expected_policy,
        )?;
        let (before, updated) = if let Some(setup) = prior {
            if setup.retired
                || setup.part_number != self.part_number
                || setup.stock_unit != self.stock_unit
            {
                return Err(Error::Conflict);
            }
            *buyer |= setup.supplier.is_some();
            let mut value = json!(setup);
            sparse(&mut value);
            let before = preview(&value, &self.expected_version);
            let original = value.clone();
            self.changes.apply(&mut value)?;
            let updated = validated(value)?;
            if original == updated {
                return Err(Error::InvalidInput);
            }
            if original["source_kind"] != updated["source_kind"] && self.changes.source.is_none() {
                return Err(Error::InvalidInput);
            }
            if original["source"] != updated["source"]
                || original["source_kind"] != updated["source_kind"]
            {
                // Carrying a prior vendor's pricing or item code onto a different
                // source needs an explicit decision for both values.
                if (!updated["supplier"].is_null() && self.changes.replace_supplier.is_none())
                    || (!updated["design"]["item_code"].is_null()
                        && self
                            .changes
                            .design
                            .as_ref()
                            .is_none_or(|d| d.item_code.is_none()))
                {
                    return Err(Error::InvalidInput);
                }
            }
            (before, updated)
        } else {
            (
                json!({"card_id":self.card_id,"version":"0"}),
                self.new_card()?,
            )
        };
        *procedure = [
            ("procedure_id", "procedure"),
            ("second_procedure_id", "procedure2"),
        ]
        .into_iter()
        .any(|(field, action)| {
            !updated[field].is_null()
                && (before[field] != updated[field]
                    || (updated["design"]["qr_target"] == action
                        && before["design"]["qr_target"] != action))
        });
        if *procedure {
            access.require("procedures", false)?;
        }
        Ok((
            before,
            body(
                &self.expected_policy,
                &self.expected_version,
                &self.note,
                updated,
            ),
        ))
    }
}

fn validated(mut value: Value) -> Result<Value, Error> {
    sparse(&mut value);
    let card: CardSetup = serde_json::from_value(value.clone()).map_err(|_| Error::InvalidInput)?;
    if !card.valid(false) {
        return Err(Error::InvalidInput);
    }
    Ok(value)
}

impl SetCardRetired {
    pub(super) fn valid(&self) -> bool {
        key(&self.card_id)
            && existing(&self.expected_version)
            && revision(&self.expected_policy)
            && brief(&self.note, 96)
    }
    pub(super) fn read(
        &self,
        client: &Integration,
        access: &Systems,
        procedure: &mut bool,
        buyer: &mut bool,
    ) -> Result<(Value, Value), Error> {
        let current = ready(
            client,
            access,
            &self.card_id,
            &self.expected_version,
            &self.expected_policy,
        )?
        .ok_or(Error::Conflict)?;
        if current.retired == self.retired {
            return Err(Error::InvalidInput);
        }
        *buyer = current.supplier.is_some();
        *procedure = !self.retired && current.procedure_id.is_some();
        if *procedure {
            access.require("procedures", false)?;
        }
        let mut card = json!(current);
        sparse(&mut card);
        let before = preview(&card, &self.expected_version);
        card["retired"] = json!(self.retired);
        Ok((
            before,
            body(
                &self.expected_policy,
                &self.expected_version,
                &self.note,
                card,
            ),
        ))
    }
}
