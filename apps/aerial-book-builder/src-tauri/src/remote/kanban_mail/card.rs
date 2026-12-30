use super::{Draft, INVALID};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub(super) fn card_id(id: &str) -> bool {
    id.len() <= 31
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b"._-".contains(&b))
}

fn plain(text: &str) -> bool {
    !text.chars().any(|c| {
        c.is_control()
            || matches!(c, '@' | '\u{00ad}' | '\u{061c}' | '\u{200b}'..='\u{200f}' |
        '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    })
}

pub(super) fn safe_note(note: &str) -> bool {
    note.encode_utf16().count() <= 600 && safe_text(note)
}

fn safe_text(note: &str) -> bool {
    note.split('\n').all(|line| {
        plain(line)
            && !line.split_once(':').is_some_and(|(prefix, _)| {
                matches!(
                    prefix.trim().to_ascii_lowercase().as_str(),
                    "to" | "cc" | "bcc" | "from" | "reply-to" | "subject"
                )
            })
    })
}

fn template(value: &Value, max: usize, multiline: bool) -> Result<&str, &'static str> {
    if value.is_null() {
        return Ok("");
    }
    value
        .as_str()
        .filter(|s| {
            !s.trim().is_empty()
                && s.chars().count() <= max
                && (multiline || !s.contains('\n'))
                && safe_text(s)
        })
        .ok_or(INVALID)
}

fn field(value: &Value, limit: usize) -> Result<&str, &'static str> {
    value
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= limit && plain(s))
        .ok_or(INVALID)
}

fn address(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    text.len() <= 160
        && !local.is_empty()
        && local.len() <= 64
        && !local.starts_with('.')
        && !local.ends_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._%+".contains(&b))
        && domain.rsplit_once('.').is_some_and(|(_, suffix)| {
            suffix.len() >= 2 && suffix.bytes().all(|b| b.is_ascii_alphabetic())
        })
        && domain.split('.').all(|s| {
            !s.is_empty()
                && s.len() <= 63
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn copies(value: &Value) -> Result<Vec<String>, &'static str> {
    let entries = value.as_array().filter(|v| v.len() <= 8).ok_or(INVALID)?;
    entries
        .iter()
        .map(|s| {
            s.as_str()
                .filter(|v| address(v))
                .map(str::to_owned)
                .ok_or(INVALID)
        })
        .collect()
}

fn counter(value: &Value) -> Result<&str, &'static str> {
    let text = field(value, 19)?;
    if text.starts_with('0')
        || !text.bytes().all(|b| b.is_ascii_digit())
        || text.parse::<i64>().is_err()
    {
        return Err(INVALID);
    }
    Ok(text)
}

fn thousandths(text: &str) -> Result<u64, &'static str> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    if whole.is_empty()
        || whole.len() > 9
        || (whole.len() > 1 && whole.starts_with('0'))
        || text.ends_with('.')
        || fraction.len() > 3
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err(INVALID);
    }
    format!("{whole}{fraction:0<3}")
        .parse()
        .map_err(|_| INVALID)
}

fn remainder<'a>(card: &'a Value, refill: &'a Value) -> Result<&'a str, &'static str> {
    let requested = field(&card["refill"], 13)?;
    let total = thousandths(requested)?;
    if total == 0 {
        return Err(INVALID);
    }
    if [
        "requested_quantity",
        "placed_total",
        "remaining_quantity",
        "stock_unit",
        "placed_quantity",
    ]
    .iter()
    .all(|k| refill[*k].is_null())
    {
        return Ok(requested);
    }
    let placed = thousandths(field(&refill["placed_total"], 13)?)?;
    let remaining = field(&refill["remaining_quantity"], 13)?;
    if refill["stock_unit"] != card["stock_unit"]
        || thousandths(field(&refill["requested_quantity"], 13)?)? != total
        || placed >= total
        || placed + thousandths(remaining)? != total
    {
        return Err(INVALID);
    }
    if !refill["placed_quantity"].is_null() {
        let last = thousandths(field(&refill["placed_quantity"], 13)?)?;
        if last == 0 || last > placed || refill["supply_updated"] == true {
            return Err(INVALID);
        }
    }
    Ok(remaining)
}

pub(super) fn checked(
    page: &Value,
    id: &str,
    note: &str,
    digest: &str,
) -> Result<Draft, &'static str> {
    // The caller supplies no recipient, template or other mail field. The
    // digest binds exactly one approved choice, even if both have the same To.
    let primary = checked_preset(page, id, note, digest, false);
    if primary.is_err() && page["items"][0]["card"]["supplier"]["second_email"].is_object() {
        checked_preset(page, id, note, digest, true)
    } else {
        primary
    }
}

fn checked_preset(
    page: &Value,
    id: &str,
    note: &str,
    digest: &str,
    second: bool,
) -> Result<Draft, &'static str> {
    if !card_id(id)
        || !safe_note(note)
        || !page["access"]["policy"].is_object()
        || !page["next_offset"].is_null()
        || page["items"].as_array().map(Vec::len) != Some(1)
    {
        return Err(INVALID);
    }
    let row = &page["items"][0];
    let card = &row["card"];
    let refill = &row["refill"];
    let request = counter(&refill["request"])?;
    let event = counter(&refill["event"])?;
    let version = counter(&row["version"])?;
    if card["card_id"] != id
        || card["retired"] != false
        || card["source_kind"] != "buy"
        || refill["state"] != "requested"
        || !refill["line"].is_null()
        || (event.len(), event) < (request.len(), request)
    {
        return Err(INVALID);
    }
    let source = field(&card["source"], 96)?;
    let part = field(&card["part_number"], 48)?;
    let item = match &card["design"]["item_code"] {
        Value::Null => "",
        value => field(value, 36)?,
    };
    let quantity = remainder(card, refill)?;
    let unit = field(&card["stock_unit"], 12)?;
    let terms = &card["supplier"];
    let supplier = if second {
        &terms["second_email"]
    } else {
        terms
    };
    let subject = template(&supplier["subject"], 255, false)?;
    let message = template(&supplier["message"], 1000, true)?;
    let to_more = if supplier["to_more"].is_null() {
        Vec::new()
    } else {
        copies(&supplier["to_more"])?
    };
    if to_more.len() > 7 {
        return Err(INVALID);
    }
    let to = supplier["email"]
        .as_str()
        .filter(|v| address(v))
        .ok_or(INVALID)?;
    let cc = copies(&supplier["cc"])?;
    let bcc = copies(&supplier["bcc"])?;
    let mut seen = HashSet::from([to.to_ascii_lowercase()]);
    if cc
        .iter()
        .chain(&to_more)
        .chain(&bcc)
        .any(|v| !seen.insert(v.to_ascii_lowercase()))
    {
        return Err(INVALID);
    }
    // Exactly the ordered fields in reviewDigest. Only the signed card supplies recipients.
    let all_to = std::iter::once(to)
        .chain(to_more.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(", ");
    let mut agreement = json!([
        id,
        version,
        request,
        event,
        source,
        part,
        item,
        quantity,
        unit,
        all_to,
        cc.join(", "),
        bcc.join(", "),
        note
    ]);
    if !terms["second_email"].is_null()
        || !to_more.is_empty()
        || !subject.is_empty()
        || !message.is_empty()
    {
        agreement.as_array_mut().ok_or(INVALID)?.extend([
            json!(if second { "second" } else { "primary" }),
            json!(subject),
            json!(message),
        ]);
    }
    if format!("{:x}", Sha256::digest(agreement.to_string().as_bytes())) != digest {
        return Err(INVALID);
    }
    let mut lines = vec![
        "Hello,".to_owned(),
        String::new(),
        "Please prepare this reorder and confirm the pack size, price and delivery date."
            .to_owned(),
        format!("Part {part}"),
    ];
    if !item.is_empty() {
        lines.push(format!("Your item {item}"));
    }
    lines.push(format!(
        "Requested quantity · {quantity} {unit} (stock units)"
    ));
    lines.push(format!("Reorder reference {id}/{version}/{request}"));
    if !message.is_empty() {
        lines.push(String::new());
        lines.push(message.to_owned());
    }
    if !note.is_empty() {
        lines.push(String::new());
        lines.push(note.to_owned());
    }
    lines.push(
        "\nPlease wait for an approved purchase order before shipping.\n\nThank you".to_owned(),
    );
    Ok(Draft {
        to: to.to_owned(),
        to_more,
        cc,
        bcc,
        subject: if subject.is_empty() {
            format!("Reorder request for {part}")
        } else {
            subject.to_owned()
        },
        message: lines.join("\n"),
    })
}
