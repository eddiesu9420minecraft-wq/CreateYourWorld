//! Delegated signing for CYW-CE: an **offline root** key certifies short-lived **signing keys**, and publishes a
//! signed **revocation list**. Online services hold only a signing key, so losing one never exposes the root.
//!
//! Verification (all of it, every time):
//! 1. the certificate is signed by the root (prehashed minisign only);
//! 2. it is a `cyw-ce-signing-key` v1 cert for the requested purpose, now ∈ [not_before − skew, not_after + skew],
//!    and its lifetime is at most [`MAX_CERT_LIFETIME`];
//! 3. the revocation list is signed by the root, its `sequence` is not lower than the highest one seen before
//!    (rollback protection), and neither the cert's serial nor its key id is revoked;
//! 4. the signing key is not the root and not the Pikara release key (separate trust roots never mix).

use crate::keys::{self, PIKARA_RELEASE_PUBKEY};
use crate::SecureError;
use serde::{Deserialize, Serialize};

/// Longest validity a signing certificate may have.
pub const MAX_CERT_LIFETIME: u64 = 90 * 24 * 3600;
/// Tolerated clock difference.
pub const CLOCK_SKEW: u64 = 5 * 60;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CertBlob {
    /// Exact signed bytes (JSON as a string).
    pub cert: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RevocationBlob {
    pub list: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SigningCert {
    pub version: u32,
    #[serde(rename = "type")]
    pub kind: String,
    pub serial: u64,
    pub key_id: String,
    pub public_key: String,
    pub not_before: u64,
    pub not_after: u64,
    pub purposes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Revoked {
    pub serial: u64,
    #[serde(default)]
    pub key_id: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Revocations {
    pub version: u32,
    #[serde(rename = "type")]
    pub kind: String,
    pub sequence: u64,
    pub issued_at: u64,
    pub revoked: Vec<Revoked>,
}

fn bad(msg: impl Into<String>) -> SecureError {
    SecureError::BadSignature(msg.into())
}

/// Verify root → revocations → certificate. Returns the usable signing certificate and the revocation list.
pub fn verify_chain(root: &str, cert: &CertBlob, revs: &RevocationBlob, purpose: &str, now: u64, min_revocation_sequence: u64) -> Result<(SigningCert, Revocations), SecureError> {
    if keys::same_key(root, PIKARA_RELEASE_PUBKEY) {
        return Err(bad("CE 根金鑰不可與 Pikara 官方金鑰相同"));
    }
    keys::verify_bytes(root, &revs.signature, revs.list.as_bytes()).map_err(|e| bad(format!("撤銷清單簽章無效：{e}")))?;
    let r: Revocations = serde_json::from_str(&revs.list).map_err(|e| bad(format!("撤銷清單格式錯誤：{e}")))?;
    if r.version != 1 || r.kind != "cyw-ce-revocations" {
        return Err(bad("撤銷清單類型錯誤"));
    }
    if r.sequence < min_revocation_sequence {
        return Err(bad(format!("撤銷清單比已見過的舊（{} < {min_revocation_sequence}），已拒絕", r.sequence)));
    }

    keys::verify_bytes(root, &cert.signature, cert.cert.as_bytes()).map_err(|e| bad(format!("簽署金鑰憑證簽章無效：{e}")))?;
    let c: SigningCert = serde_json::from_str(&cert.cert).map_err(|e| bad(format!("簽署金鑰憑證格式錯誤：{e}")))?;
    if c.version != 1 || c.kind != "cyw-ce-signing-key" {
        return Err(bad("簽署金鑰憑證類型錯誤"));
    }
    if !c.purposes.iter().any(|p| p == purpose) {
        return Err(bad(format!("簽署金鑰未被授權用於 {purpose}")));
    }
    if c.not_after <= c.not_before || c.not_after - c.not_before > MAX_CERT_LIFETIME {
        return Err(bad("簽署金鑰憑證的有效期間不合規（最長 90 天）"));
    }
    if now + CLOCK_SKEW < c.not_before {
        return Err(bad("簽署金鑰憑證尚未生效"));
    }
    if now > c.not_after + CLOCK_SKEW {
        return Err(bad("簽署金鑰憑證已過期"));
    }
    if r.revoked.iter().any(|x| x.serial == c.serial || (!x.key_id.is_empty() && x.key_id.eq_ignore_ascii_case(&c.key_id))) {
        return Err(bad(format!("簽署金鑰（序號 {}）已被撤銷", c.serial)));
    }
    if keys::public_key(&c.public_key).is_err() {
        return Err(bad("簽署金鑰格式錯誤"));
    }
    if keys::same_key(&c.public_key, root) || keys::same_key(&c.public_key, PIKARA_RELEASE_PUBKEY) {
        return Err(bad("簽署金鑰不可是根金鑰或 Pikara 官方金鑰"));
    }
    Ok((c, r))
}

/// Verify a document signed by a certified signing key (after [`verify_chain`]).
pub fn verify_signed_by(cert: &SigningCert, signature: &str, data: &[u8]) -> Result<(), SecureError> {
    keys::verify_bytes(&cert.public_key, signature, data)
}
