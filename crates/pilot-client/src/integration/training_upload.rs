//! Evidence from a reviewed job. No filesystem, network URL or previous upload handle.
//! The service decodes the complete image/document and checks the actor and target.
use super::changes::label;
use super::{json, Error, Integration, Receipt, RecordTraining, Sha256, Uuid, Value, STANDARD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::Digest;

const CHUNK: usize = 180 * 1024;
const MAX_FILE: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrainingPhoto {
    pub mime: String,
    pub data: String,
    pub alt: String,
}

fn image(data: &[u8], mime: &str) -> bool {
    match mime {
        "image/png" => {
            data.starts_with(b"\x89PNG\r\n\x1a\n") && data.ends_with(b"IEND\xaeB\x60\x82")
        }
        "image/jpeg" => data.starts_with(b"\xff\xd8\xff") && data.ends_with(b"\xff\xd9"),
        _ => false,
    }
}

impl TrainingPhoto {
    pub(super) fn valid(&self) -> bool {
        label(&self.alt)
            && (4..=160_000).contains(&self.data.len())
            && STANDARD
                .decode(&self.data)
                .is_ok_and(|bytes| image(&bytes, &self.mime))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrainingCertificate {
    pub media_type: String,
    pub data: String,
}

impl TrainingCertificate {
    pub(super) fn valid(&self) -> bool {
        (4..=MAX_FILE.div_ceil(3) * 4).contains(&self.data.len())
            && matches!(
                self.media_type.as_str(),
                "application/pdf" | "image/png" | "image/jpeg"
            )
    }

    pub(super) fn prepare(
        &self,
        record: &RecordTraining,
        uploads: &mut Vec<Upload>,
    ) -> Result<(Value, Uuid), Error> {
        let bytes = STANDARD
            .decode(&self.data)
            .map_err(|_| Error::InvalidInput)?;
        if bytes.len() > MAX_FILE
            || !(image(&bytes, &self.media_type)
                || (self.media_type == "application/pdf" && bytes.starts_with(b"%PDF-")))
        {
            return Err(Error::InvalidInput);
        }
        let descriptor = json!({
            "byte_length":bytes.len(),
            "media_type":self.media_type,
            "sha256":format!("{:x}", Sha256::digest(&bytes))
        });
        let id = Uuid::new_v4();
        uploads.push(Upload {
            id,
            fields: json!({"employee_id":record.employee_id,"skill_id":record.skill_id,
                "expected_version":record.expected_version,"upload_id":id,"file":descriptor}),
            commands: (0..bytes.len().div_ceil(CHUNK))
                .map(|_| Uuid::new_v4())
                .collect(),
            bytes,
        });
        Ok((descriptor, id))
    }
}

pub(super) struct Upload {
    id: Uuid,
    fields: Value,
    bytes: Vec<u8>,
    commands: Vec<Uuid>,
}

impl Upload {
    pub(super) fn stage(&self, api: &Integration) -> Result<(), Error> {
        for (part, chunk) in self.bytes.chunks(CHUNK).enumerate() {
            let mut fields = self.fields.clone();
            fields["offset"] = json!(part * CHUNK);
            fields["data_base64"] = json!(STANDARD.encode(chunk));
            let receipt: Receipt =
                api.send("/lean/skills-upload", fields, Some(self.commands[part]))?;
            if receipt.outcome != "saved"
                || receipt.reference != self.id.to_string()
                || receipt.revision != (part * CHUNK + chunk.len()).to_string()
            {
                return Err(Error::InvalidReply);
            }
        }
        Ok(())
    }
}
