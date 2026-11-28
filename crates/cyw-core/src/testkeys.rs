//! Test-only minisign signer (prehashed `ED` format, as `minisign -S` produces). Throwaway keys from fixed seeds;
//! none of these keys is trusted by any build.

use base64::Engine;
use blake2::{Blake2b512, Digest};
use ed25519_dalek::{Signer, SigningKey};

pub struct TestKey {
    sk: SigningKey,
    id: [u8; 8],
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
