//! Trusted keys are compiled in. Nothing fetched over the network can add or replace them.

use crate::SecureError;
use base64::Engine;

/// Pikara release signing key (minisign; Tauri-updater base64 form). Key ID 13216449EEB947A5.
/// The matching private key lives only in protected GitHub Actions secrets and an offline copy.
pub const PIKARA_RELEASE_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEzMjE2NDQ5RUVCOTQ3QTUKUldTbFI3bnVTV1FoRTlzOUNDQUd6VU00SDhRNHJaUmpuNEhEbmJuUGV5dkFjd3hnLzhuYkNtNWUK";

/// CYW-CE platform root key: signs the community index (which in turn lists the reviewed author keys).
/// `None` until the Owner generates the CE root key pair (its private half belongs in the backend's secret store,
/// never here). While it is `None`, CE software can't be installed: there is nothing to verify the index with.
/// It is a separate trust root: it never verifies official artifacts, and the Pikara key never verifies CE ones.
pub const CE_ROOT_PUBKEY: Option<&str> = None;

/// Environment variable naming a throwaway CE root for local tests. Honoured **only in debug builds**:
/// a release build can't be pointed at another trust root by configuration.
pub const CE_TEST_ROOT_ENV: &str = "PIKARA_CYW_CE_TEST_ROOT";

/// The CE root key in effect (see [`CE_ROOT_PUBKEY`]). Never equal to the Pikara release key.
pub fn ce_root_pubkey() -> Option<String> {
    let k = if cfg!(debug_assertions) {
        std::env::var(CE_TEST_ROOT_ENV).ok().filter(|s| !s.trim().is_empty()).or_else(|| CE_ROOT_PUBKEY.map(str::to_string))
    } else {
        CE_ROOT_PUBKEY.map(str::to_string)
    };
    k.filter(|k| !same_key(k, PIKARA_RELEASE_PUBKEY))
}

/// Do two encodings name the same minisign public key?
pub fn same_key(a: &str, b: &str) -> bool {
    match (raw_public_key(a), raw_public_key(b)) {
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

/// The 32-byte Ed25519 key of a minisign public key (text, bare base64 line, or base64 of the text).
fn raw_public_key(s: &str) -> Option<[u8; 32]> {
    let text = maybe_b64_text(s);
    let line = if text.starts_with("untrusted comment:") { text.lines().nth(1)?.trim().to_string() } else { text.trim().to_string() };
    let bytes = base64::engine::general_purpose::STANDARD.decode(line).ok()?;
    if bytes.len() != 42 || &bytes[..2] != b"Ed" {
        return None;
    }
    bytes[10..42].try_into().ok()
}

/// Minisign material may be raw text or base64 of the text (Tauri's format).
fn maybe_b64_text(s: &str) -> String {
    let t = s.trim();
    if t.starts_with("untrusted comment:") {
        return t.to_string();
    }
    match base64::engine::general_purpose::STANDARD.decode(t) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) if text.starts_with("untrusted comment:") => text,
            _ => t.to_string(),
        },
        Err(_) => t.to_string(),
    }
}

pub fn public_key(s: &str) -> Result<minisign_verify::PublicKey, SecureError> {
    let text = maybe_b64_text(s);
    let r = if text.starts_with("untrusted comment:") {
        minisign_verify::PublicKey::decode(&text)
    } else {
        minisign_verify::PublicKey::from_base64(&text)
    };
    r.map_err(|e| SecureError::BadSignature(format!("公鑰格式錯誤：{e}")))
}

pub fn signature(s: &str) -> Result<minisign_verify::Signature, SecureError> {
    minisign_verify::Signature::decode(&maybe_b64_text(s)).map_err(|e| SecureError::BadSignature(format!("簽章格式錯誤：{e}")))
}

/// Verify a detached minisign signature over a small in-memory document (e.g. update.json).
pub fn verify_bytes(pubkey: &str, sig: &str, data: &[u8]) -> Result<(), SecureError> {
    let pk = public_key(pubkey)?;
    let sig = signature(sig)?;
    // `allow_legacy = false`: only prehashed (BLAKE2b) Ed25519 signatures are accepted.
    pk.verify(data, &sig, false).map_err(|e| SecureError::BadSignature(e.to_string()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn ce_root_is_never_the_pikara_key() {
        assert!(super::same_key(super::PIKARA_RELEASE_PUBKEY, super::PIKARA_RELEASE_PUBKEY));
        // the production CE root is unset; whatever is configured, it can never equal the Pikara key
        if let Some(k) = super::ce_root_pubkey() {
            assert!(!super::same_key(&k, super::PIKARA_RELEASE_PUBKEY));
        }
        assert!(!super::same_key("garbage", super::PIKARA_RELEASE_PUBKEY));
    }

    #[test]
    fn embedded_key_parses() {
        super::public_key(super::PIKARA_RELEASE_PUBKEY).unwrap();
    }
}
