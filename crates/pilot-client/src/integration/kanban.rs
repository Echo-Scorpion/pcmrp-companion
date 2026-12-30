//! Authorized, typed Kanban catalog. The ordinary floor list remains unchanged.
use super::changes::{date, key, revision};
use super::kanban_values::brief;
use super::{json, CardAccess, CardSetup, Error, Integration, Systems};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardOrder {
    CardId,
    Name,
    CompanyPartNumber,
    SupplierPartNumber,
    CreatedAt,
    UpdatedAt,
    CreatedBy,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardDirection {
    Asc,
    Desc,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CardFilter {
    pub archived: bool,
    pub part_description: Option<String>,
    pub created_by: Option<String>,
    pub created_from: Option<String>,
    pub created_to: Option<String>,
    pub updated_from: Option<String>,
    pub updated_to: Option<String>,
    pub sort: Option<CardOrder>,
    pub direction: Option<CardDirection>,
    pub per_page: Option<u8>,
}

impl CardFilter {
    fn valid(&self) -> bool {
        self.per_page.is_none_or(|n| (1..=100).contains(&n))
            && self.part_description.as_ref().is_none_or(|s| brief(s, 50))
            && self.created_by.as_ref().is_none_or(|s| brief(s, 96))
            && [
                (&self.created_from, &self.created_to),
                (&self.updated_from, &self.updated_to),
            ]
            .iter()
            .all(|(start, end)| {
                start.as_deref().is_none_or(date)
                    && end.as_deref().is_none_or(date)
                    && !matches!((start.as_deref(),end.as_deref()), (Some(a),Some(b)) if a>b)
            })
    }
}

#[derive(Deserialize)]
pub struct CardOrigin {
    pub created_by: Option<String>,
    pub created_at: String,
}

#[derive(Deserialize)]
pub struct CardSignal {
    pub state: String,
}

#[derive(Deserialize)]
pub struct CardConfiguration {
    pub card: CardSetup,
    pub version: String,
    pub origin: CardOrigin,
    pub changed_at: String,
    pub has_supplier: bool,
    pub needs_label: bool,
    pub print_status: Option<String>,
    pub first_bin_status: Option<String>,
    pub second_bin_status: Option<String>,
    pub pending: bool,
    // Require a declared state, including an explicit null for an unused bin.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub refill: Option<CardSignal>,
}

#[derive(Deserialize)]
pub struct CardCatalog {
    pub access: CardAccess,
    pub items: Vec<CardConfiguration>,
    pub total: u32,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub next_offset: Option<u32>,
}

impl CardConfiguration {
    fn valid(&self, access: &Systems, summary: bool) -> bool {
        let redacted = self.has_supplier && !access.purchasing;
        revision(&self.version)
            && (self.has_supplier && access.purchasing) == self.card.supplier.is_some()
            && (!summary || self.card.photo.is_none())
            && self.card.valid(redacted)
            && chrono::DateTime::parse_from_rfc3339(&self.origin.created_at).is_ok()
            && chrono::DateTime::parse_from_rfc3339(&self.changed_at).is_ok()
            && self
                .origin
                .created_by
                .as_ref()
                .is_none_or(|s| !s.to_ascii_uppercase().starts_with("S-1-"))
            && matches!(
                self.refill.as_ref().map(|s| s.state.as_str()),
                None | Some("requested" | "reordered" | "refilled" | "cancelled")
            )
    }
}

impl Integration {
    /// Supervisor-only release search. Omitted buyer terms stay redacted by the
    /// service. Use total and next_offset from this same filtered result.
    pub fn find_cards(&self, filter: &CardFilter, offset: u32) -> Result<CardCatalog, Error> {
        if !filter.valid() || offset > i32::MAX as u32 {
            return Err(Error::InvalidInput);
        }
        let access = self.scoped_access(true)?;
        access.require("kanban", true)?;
        let mut options = json!(filter);
        options
            .as_object_mut()
            .ok_or(Error::InvalidInput)?
            .retain(|field, value| field != "archived" && !value.is_null());
        let page: CardCatalog = self.send(
            "/lean/cards",
            json!({"offset":offset,"summary_only":true,
            "show":if filter.archived {"retired"} else {"active"}, "catalog":options}),
            None,
        )?;
        let limit = u32::from(filter.per_page.unwrap_or(20));
        let remaining = page.total.saturating_sub(offset);
        let next = (remaining > limit).then_some(offset + limit);
        let mut keys = HashSet::new();
        if page.access.policy.is_none()
            || (page.access.revision != "0" && !revision(&page.access.revision))
            || page.items.len() != remaining.min(limit) as usize
            || page.next_offset != next
            || next.is_some_and(|n| n > i32::MAX as u32)
            || page.items.iter().any(|row| {
                row.card.retired != filter.archived
                    || !keys.insert(&row.card.card_id)
                    || !row.valid(&access, true)
            })
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }

    /// Exact active release. Use the archived list and a separate reviewed
    /// restoration to bring a retired card back.
    pub fn card_configuration(&self, card_id: &str) -> Result<CardConfiguration, Error> {
        if !key(card_id) {
            return Err(Error::InvalidInput);
        }
        let access = self.scoped_access(true)?;
        access.require("kanban", true)?;
        self.card_source(card_id, &access, false)?
            .items
            .pop()
            .ok_or(Error::Conflict)
    }

    pub(super) fn card_source(
        &self,
        card_id: &str,
        access: &Systems,
        include_retired: bool,
    ) -> Result<CardCatalog, Error> {
        let page: CardCatalog = self.send(
            "/lean/cards",
            json!({"card_ids":[card_id],
            "summary_only":false,"show":if include_retired {"all"} else {"active"},"catalog":{}}),
            None,
        )?;
        if page.access.policy.is_none()
            || (page.access.revision != "0" && !revision(&page.access.revision))
            || page.next_offset.is_some()
            || page.total > 1
            || page.total as usize != page.items.len()
            || page.items.iter().any(|row| {
                row.card.card_id != card_id
                    || (!include_retired && row.card.retired)
                    || !row.valid(access, false)
            })
        {
            return Err(Error::InvalidReply);
        }
        Ok(page)
    }
}
