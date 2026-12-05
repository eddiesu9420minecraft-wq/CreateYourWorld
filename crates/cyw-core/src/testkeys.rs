//! Test-only minisign signer (prehashed `ED` format, as `minisign -S` produces). Throwaway keys from fixed seeds;
//! none of these keys is trusted by any build.

use base64::Engine;
use blake2::{Blake2b512, Digest};
use ed25519_dalek::{Signer, SigningKey};

pub struct TestKey {
    sk: SigningKey,
    pub id: [u8; 8],
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

impl TestKey {
    pub fn new(seed: u8) -> Self {
        Self { sk: SigningKey::from_bytes(&[seed; 32]), id: [seed, 1, 2, 3, 4, 5, 6, 7] }
    }

    /// The bare base64 public-key line (`RW…`).
    pub fn public(&self) -> String {
        let mut b = b"Ed".to_vec();
        b.extend_from_slice(&self.id);
        b.extend_from_slice(self.sk.verifying_key().as_bytes());
        b64(&b)
    }

    /// Legacy (non-prehashed, `Ed`) signature: valid Ed25519 over the raw bytes. CYW must reject it.
    pub fn sign_legacy(&self, data: &[u8]) -> String {
        let sig = self.sk.sign(data).to_bytes();
        let mut bin = b"Ed".to_vec();
        bin.extend_from_slice(&self.id);
        bin.extend_from_slice(&sig);
        let tc = "timestamp:0	file:legacy";
        let mut g = sig.to_vec();
        g.extend_from_slice(tc.as_bytes());
        let gsig = self.sk.sign(&g).to_bytes();
        format!("untrusted comment: legacy
{}
trusted comment: {tc}
{}
", b64(&bin), b64(&gsig))
    }

    pub fn sign(&self, data: &[u8]) -> String {
        let h = Blake2b512::digest(data);
        let sig = self.sk.sign(&h).to_bytes();
        let mut bin = b"ED".to_vec();
        bin.extend_from_slice(&self.id);
        bin.extend_from_slice(&sig);
        let tc = "timestamp:0\tfile:test";
        let mut g = sig.to_vec();
        g.extend_from_slice(tc.as_bytes());
        let gsig = self.sk.sign(&g).to_bytes();
        format!("untrusted comment: signature from test key\n{}\ntrusted comment: {tc}\n{}\n", b64(&bin), b64(&gsig))
    }
}

/// The fixed throwaway CE root used by tests (installed through the debug-only env override).
pub const CE_ROOT_SEED: u8 = 0xCE;

pub fn install_test_ce_root() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // SAFETY: set once, before any test reads it; every test uses the same value.
        unsafe { std::env::set_var(pikara_secure::keys::CE_TEST_ROOT_ENV, TestKey::new(CE_ROOT_SEED).public()) };
    });
}

/// A short-lived CE signing key certified by the test CE root (offline-root delegation, `pikara_secure::chain`).
pub struct Chain {
    pub signer: TestKey,
    pub cert: pikara_secure::chain::CertBlob,
    pub revocations: pikara_secure::chain::RevocationBlob,
}

pub const SIGNER_SEED: u8 = 0x51;

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

/// Certificate JSON signed by `root`.
pub fn cert(root: &TestKey, signer: &TestKey, serial: u64, not_before: u64, not_after: u64, purposes: &[&str]) -> pikara_secure::chain::CertBlob {
    let doc = serde_json::json!({
        "version": 1, "type": "cyw-ce-signing-key", "serial": serial, "key_id": format!("{:02X}01020304050607", signer.id[0]),
        "public_key": signer.public(), "not_before": not_before, "not_after": not_after, "purposes": purposes,
    })
    .to_string();
    pikara_secure::chain::CertBlob { signature: root.sign(doc.as_bytes()), cert: doc }
}

/// Revocation list signed by `root`.
pub fn revocations(root: &TestKey, sequence: u64, revoked: &[(u64, &str)]) -> pikara_secure::chain::RevocationBlob {
    let list = serde_json::json!({
        "version": 1, "type": "cyw-ce-revocations", "sequence": sequence, "issued_at": now(),
        "revoked": revoked.iter().map(|(s, k)| serde_json::json!({"serial": s, "key_id": k, "reason": "test"})).collect::<Vec<_>>(),
    })
    .to_string();
    pikara_secure::chain::RevocationBlob { signature: root.sign(list.as_bytes()), list }
}

/// A valid chain: the test CE root certifies SIGNER_SEED for 30 days, empty revocation list (sequence 1).
pub fn chain() -> Chain {
    let root = TestKey::new(CE_ROOT_SEED);
    let signer = TestKey::new(SIGNER_SEED);
    let t = now();
    Chain { cert: cert(&root, &signer, 7, t - 60, t + 30 * 86400, &["ce-index", "ce-legal"]), revocations: revocations(&root, 1, &[]), signer }
}
