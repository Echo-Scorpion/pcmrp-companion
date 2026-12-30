//! Closed card fields shared by supervisor reads and reviewed revisions.
//! All quantities and prices stay decimal strings in the signed service units.
use super::changes::{key, label, quantity};
use super::{Engine, SourceKind, STANDARD};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardSetup {
    pub card_id: String,
    pub part_number: String,
    pub stock_unit: String,
    pub source_kind: SourceKind,
    pub source: String,
    pub area: String,
    pub bin: String,
    pub second_bin: Option<String>,
    pub trigger: String,
    pub refill: String,
    pub description: Option<String>,
    pub used_for: Option<String>,
    pub order_quantity: Option<String>,
    pub order_unit: Option<String>,
    pub lead_days: Option<u16>,
    pub procedure_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub second_procedure_id: Option<String>,
    pub retired: bool,
    pub photo: Option<CardPhoto>,
    pub design: Option<CardDesign>,
    pub supplier: Option<CardSupplier>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardPhoto {
    pub mime: String,
    pub data: String,
    pub alt: String,
}

#[derive(Serialize, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "snake_case")]
pub enum CardHeading {
    Trigger,
    Refill,
    Source,
    Purchase,
    Part,
    Description,
    Location,
    Lead,
    Item,
    Price,
    Freight,
    Ordered,
    OrderNumber,
    Delivery,
    Requested,
    Job,
    Refilled,
    #[serde(rename = "custom_1")]
    Custom1,
    #[serde(rename = "custom_2")]
    Custom2,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CardDesign {
    pub template: Option<String>,
    pub color: Option<String>,
    pub qr_target: Option<String>,
    pub tags: Option<Vec<String>>,
    pub headings: Option<BTreeMap<CardHeading, String>>,
    pub item_code: Option<String>,
    pub barcode: Option<String>,
    pub code128: Option<String>,
    pub barcode_on_bins: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_field_1: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_field_2: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_text_color: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CardSupplier {
    pub links: Vec<String>,
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub to_more: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub second_email: Option<CardSecondEmail>,
    pub price: Option<String>,
    pub carriage: Option<String>,
    pub currency: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CardSecondEmail {
    pub email: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub to_more: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    pub subject: Option<String>,
    pub message: Option<String>,
}

fn preset_text(text: &str, limit: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= limit && text.split('\n').all(|line| {
        !line.chars().any(|c| c.is_control() || matches!(c,'@'|'\u{00ad}'|'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}')) &&
        !line.split_once(':').is_some_and(|(head,_)|matches!(head.trim().to_ascii_lowercase().as_str(),"to"|"cc"|"bcc"|"from"|"reply-to"|"subject"))
    })
}

fn valid_preset(
    email: Option<&String>,
    more: &[String],
    cc: &[String],
    bcc: &[String],
    subject: Option<&str>,
    message: Option<&str>,
) -> bool {
    let mut emails = email.into_iter().chain(more).chain(cc).chain(bcc);
    more.len() <= 7
        && cc.len() <= 8
        && bcc.len() <= 8
        && (email.is_some()
            || (more.is_empty()
                && cc.is_empty()
                && bcc.is_empty()
                && subject.is_none()
                && message.is_none()))
        && unique(emails.clone())
        && emails.all(|s| address(s))
        && subject.is_none_or(|s| !s.contains('\n') && preset_text(s, 255))
        && message.is_none_or(|s| preset_text(s, 1000))
}

pub(super) fn brief(text: &str, size: usize) -> bool {
    label(text) && text.trim() == text && text.chars().count() <= size
}

fn unique<'a>(items: impl Iterator<Item = &'a String>) -> bool {
    let mut seen = HashSet::new();
    items.map(|s| s.to_lowercase()).all(|s| seen.insert(s))
}

fn address(text: &str) -> bool {
    let Some((local, host)) = text.split_once('@') else {
        return false;
    };
    text.len() <= 160
        && !local.is_empty()
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._%+-".contains(&b))
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && host.rsplit_once('.').is_some_and(|(domain, tld)| {
            !domain.is_empty()
                && (2..=63).contains(&tld.len())
                && tld.bytes().all(|b| b.is_ascii_alphabetic())
        })
}

fn link(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = match authority.rsplit_once(':') {
        Some((host, port)) if port.parse::<u16>().is_ok_and(|n| n > 0) => host,
        None => authority,
        _ => return false,
    };
    !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && text.len() <= 512
        && text.bytes().all(|b| b.is_ascii_graphic() && b != b'\\')
}

impl CardPhoto {
    pub(super) fn valid(&self) -> bool {
        if !brief(&self.alt, 96) || !(4..=160000).contains(&self.data.len()) {
            return false;
        }
        // No URLs, files, or remote downloads. The service decodes the complete
        // picture and enforces the dimensions before it can enter the queue.
        STANDARD
            .decode(&self.data)
            .is_ok_and(|bytes| match self.mime.as_str() {
                "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "image/jpeg" => bytes.starts_with(&[255, 216, 255]),
                _ => false,
            })
    }
}

impl CardSupplier {
    pub(super) fn contact(&self) -> bool {
        self.email.is_some() || !self.links.is_empty()
    }

    pub(super) fn valid(&self) -> bool {
        let quoted = self.price.is_some() || self.carriage.is_some();
        (self.contact() || quoted)
            && quoted == self.currency.is_some()
            && self
                .price
                .iter()
                .chain(&self.carriage)
                .all(|s| quantity(s, false))
            && self
                .currency
                .as_ref()
                .is_none_or(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_uppercase()))
            && self.links.len() <= 2
            && unique(self.links.iter())
            && self.links.iter().all(|s| link(s))
            && valid_preset(
                self.email.as_ref(),
                &self.to_more,
                &self.cc,
                &self.bcc,
                self.subject.as_deref(),
                self.message.as_deref(),
            )
            && self.second_email.as_ref().is_none_or(|second| {
                self.email.is_some()
                    && valid_preset(
                        Some(&second.email),
                        &second.to_more,
                        &second.cc,
                        &second.bcc,
                        second.subject.as_deref(),
                        second.message.as_deref(),
                    )
            })
    }
}

fn readable_header(color: &str, ink: Option<&str>) -> bool {
    let Some(hex) = color
        .strip_prefix('#')
        .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    else {
        return false;
    };
    let Some(ink) = ink else {
        return true;
    };
    let Ok(rgb) = u32::from_str_radix(hex, 16) else {
        return false;
    };
    let channel = |n: u32| {
        let c = f64::from(n & 255) / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    let y = 0.2126 * channel(rgb >> 16) + 0.7152 * channel(rgb >> 8) + 0.0722 * channel(rgb);
    match ink {
        "black" => (y + 0.05) / 0.05 >= 4.5,
        "white" => 1.05 / (y + 0.05) >= 4.5,
        _ => false,
    }
}

impl CardDesign {
    pub(super) fn valid(&self) -> bool {
        matches!(
            self.template.as_deref(),
            None | Some("standard" | "write_on")
        ) && matches!(
            self.color.as_deref(),
            None | Some("auto" | "blue" | "amber" | "green" | "red" | "violet" | "black")
        ) && matches!(
            self.qr_target.as_deref(),
            None | Some("refill" | "procedure" | "procedure2" | "supplier" | "supplier2")
        ) && self.item_code.as_ref().is_none_or(|s| brief(s, 36))
            && self
                .custom_field_1
                .iter()
                .chain(&self.custom_field_2)
                .all(|s| brief(s, 25))
            && self.print_language.as_deref().is_none_or(|s| {
                matches!(
                    s,
                    "en" | "es"
                        | "pt"
                        | "de"
                        | "uk"
                        | "nl"
                        | "it"
                        | "pl"
                        | "vi"
                        | "zh"
                        | "sk"
                        | "ht"
                        | "no"
                        | "fr"
                        | "km"
                        | "ja"
                        | "ar"
                        | "si"
                        | "fil"
                        | "th"
                        | "my"
                )
            })
            && matches!(
                self.header_text_color.as_deref(),
                None | Some("black" | "white")
            )
            && self
                .header_color
                .as_deref()
                .is_none_or(|s| readable_header(s, self.header_text_color.as_deref()))
            && self.code128.as_ref().is_none_or(|s| {
                self.barcode.is_none()
                    && !s.trim().is_empty()
                    && s.len() <= 20
                    && s.bytes().all(|b| (b' '..=b'~').contains(&b))
            })
            && self.barcode.as_ref().is_none_or(|s| {
                (1..=18).contains(&s.len())
                    && s.as_bytes()[0].is_ascii_alphanumeric()
                    && s.bytes().all(|b| {
                        b.is_ascii_uppercase() || b.is_ascii_digit() || b" .$/+%-".contains(&b)
                    })
            })
            && self.tags.as_ref().is_none_or(|v| {
                v.len() <= 8
                    && unique(v.iter())
                    && v.iter().all(|s| brief(s, 28) && !s.contains(','))
            })
            && self.headings.as_ref().is_none_or(|fields| {
                let trigger = fields
                    .get(&CardHeading::Trigger)
                    .map_or("When this many remain", String::as_str);
                let refill = fields
                    .get(&CardHeading::Refill)
                    .map_or("Replenish this many", String::as_str);
                fields.values().all(|s| brief(s, 24))
                    && trigger.to_lowercase() != refill.to_lowercase()
            })
    }
}

impl CardSetup {
    pub(super) fn valid(&self, redacted: bool) -> bool {
        let target = self.design.as_ref().and_then(|d| d.qr_target.as_deref());
        key(&self.card_id)
            && brief(&self.part_number, 48)
            && brief(&self.stock_unit, 12)
            && [&self.source, &self.area, &self.bin]
                .iter()
                .all(|s| brief(s, 96))
            && self
                .description
                .iter()
                .chain(&self.used_for)
                .all(|s| brief(s, 96))
            && self
                .second_bin
                .as_ref()
                .is_none_or(|s| brief(s, 96) && s.to_lowercase() != self.bin.to_lowercase())
            && quantity(&self.trigger, false)
            && quantity(&self.refill, true)
            && self.order_quantity.is_some() == self.order_unit.is_some()
            && self
                .order_quantity
                .as_ref()
                .is_none_or(|s| quantity(s, true))
            && self.order_unit.as_ref().is_none_or(|s| brief(s, 12))
            && self.lead_days.is_none_or(|n| n <= 3650)
            && (matches!(self.source_kind, SourceKind::Buy)
                || (self.order_quantity.is_none() && self.supplier.is_none() && !redacted))
            && self.procedure_id.as_deref().is_none_or(key)
            && self.second_procedure_id.as_deref().is_none_or(|second| {
                key(second)
                    && self
                        .procedure_id
                        .as_deref()
                        .is_some_and(|first| !first.eq_ignore_ascii_case(second))
            })
            && (target != Some("procedure") || self.procedure_id.is_some())
            && (target != Some("procedure2") || self.second_procedure_id.is_some())
            && (target != Some("supplier")
                || redacted
                || self.supplier.as_ref().is_some_and(CardSupplier::contact))
            && (target != Some("supplier2")
                || redacted
                || self
                    .supplier
                    .as_ref()
                    .is_some_and(|terms| terms.second_email.is_some()))
            && self.photo.as_ref().is_none_or(CardPhoto::valid)
            && self.design.as_ref().is_none_or(|d| {
                d.valid()
                    && (d.header_text_color.is_none() || d.header_color.is_some())
                    && (d.barcode_on_bins != Some(true)
                        || d.barcode.is_some()
                        || d.code128.is_some())
            })
            && self.supplier.as_ref().is_none_or(CardSupplier::valid)
    }
}
