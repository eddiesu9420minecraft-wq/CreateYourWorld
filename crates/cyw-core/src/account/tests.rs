//! Account client tests against a mock backend: token rotation, revocation, scoping, step-up, nothing secret on disk.

use super::*;
use crate::testhttp::{mock, Req};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

/// Shared store a test can inspect (what would be in the OS credential store).
#[derive(Default, Clone)]
struct Spy(Arc<Mutex<Option<Stored>>>);

impl TokenStore for Spy {
    fn load(&self) -> Option<Stored> {
        self.0.lock().unwrap().clone()
    }
    fn save(&self, s: &Stored) -> Result<()> {
        *self.0.lock().unwrap() = Some(s.clone());
        Ok(())
    }
    fn clear(&self) {
        *self.0.lock().unwrap() = None;
    }
    fn kind(&self) -> &'static str {
        "memory"
    }
}

fn backend() -> impl Fn(&Req) -> (u16, String) + Send + Sync + 'static {
    let n = Arc::new(AtomicU32::new(0));
    move |r: &Req| {
        let ok = |v: serde_json::Value| (200u16, v.to_string());
        match (r.method.as_str(), r.path.as_str()) {
            ("POST", "/v1/account/login") => {
                let b = r.json();
                if b["password"] != "correct horse battery" {
                    return (401, json!({"error": {"code": "invalid_credentials", "message": "帳號或密碼錯誤"}}).to_string());
                }
                if b["email"] == "mfa@example.test" {
                    return ok(json!({"mfa_required": true, "mfa_token": "m1"}));
                }
                ok(json!({"access_token": "a1", "refresh_token": "r1", "expires_in": 30, "device_id": "d1", "user": {"user_id": "01U", "nickname": "n"}}))
            }
            ("POST", "/v1/account/login/2fa") => {
                if r.json()["code"] == "123456" && r.json()["mfa_token"] == "m1" { ok(json!({"access_token": "a1", "refresh_token": "r1", "expires_in": 900, "device_id": "d1", "user": {}})) } else { (401, "{}".into()) }
            }
            ("POST", "/v1/account/refresh") => {
                let rt = r.json()["refresh_token"].as_str().unwrap_or_default().to_string();
                if rt == "revoked" {
                    return (401, json!({"error": {"code": "revoked", "message": "revoked"}}).to_string());
                }
                let i = n.fetch_add(1, Ordering::SeqCst) + 2;
                ok(json!({"access_token": format!("a{i}"), "refresh_token": format!("r{i}"), "expires_in": 900, "device_id": "d1", "user": {"user_id": "01U"}}))
            }
            ("POST", "/v1/account/reauth") => {
                if r.json()["password"] == "correct horse battery" { ok(json!({"step_up_token": "s1", "expires_in": 600})) } else { (401, "{}".into()) }
            }
            ("POST", "/v1/human/start") => ok(json!({"human_id": "h1", "url": "http://evil.example/turnstile"})),
            ("GET", "/v1/echo") => ok(json!({"auth": r.header("authorization"), "step": r.header("x-step-up")})),
            _ => (404, "{}".into()),
        }
    }
}

async fn account(store: Spy) -> (Account, crate::testhttp::Log, String) {
    let (base, log) = mock(Arc::new(backend())).await;
    (Account::with_store(Some(base.clone()), pikara_secure::doh::DohResolver::default(), Box::new(store)), log, base)
}

#[tokio::test]
async fn login_stores_only_the_refresh_token_and_never_the_password() {
    let spy = Spy::default();
    let (a, _, base) = account(spy.clone()).await;
    assert!(matches!(a.login("u@example.test", "wrong", None).await, Err(_)));
    assert!(!a.signed_in());
    let r = a.login("u@example.test", "correct horse battery", None).await.unwrap();
    assert!(matches!(r, LoginResult::SignedIn { .. }));
    let stored = spy.load().unwrap();
    assert_eq!(stored.base, base);
    assert_eq!(stored.refresh_token, "r1");
    let raw = serde_json::to_string(&stored).unwrap();
    assert!(!raw.contains("correct horse") && !raw.contains("a1"), "no password or access token persisted: {raw}");
}

#[tokio::test]
async fn two_factor_login() {
    let (a, _, _) = account(Spy::default()).await;
    assert!(matches!(a.login("mfa@example.test", "correct horse battery", None).await.unwrap(), LoginResult::MfaRequired));
    assert!(!a.signed_in());
    assert!(a.login_2fa(Some("000000"), None).await.is_err());
    a.login_2fa(Some("123456"), None).await.unwrap();
    assert!(a.signed_in());
}

#[tokio::test]
async fn refresh_rotates_and_revocation_signs_out() {
    let spy = Spy::default();
    let (a, _, _) = account(spy.clone()).await;
    a.login("u@example.test", "correct horse battery", None).await.unwrap();
    // expires_in 30 → minus the safety margin it is already stale: next call refreshes
    let t = a.access_token().await.unwrap().unwrap();
    assert_eq!(t, "a2");
    assert_eq!(spy.load().unwrap().refresh_token, "r2", "rotated refresh token replaces the old one");
    // server revoked the device (remote logout / reuse detection) → local session cleared
    spy.save(&Stored { refresh_token: "revoked".into(), ..spy.load().unwrap() }).unwrap();
    let (b, _, _) = (Account::with_store(Some(a.client().unwrap().base()), pikara_secure::doh::DohResolver::default(), Box::new(spy.clone())), (), ());
    assert!(b.signed_in());
    assert_eq!(b.access_token().await.unwrap(), None);
    assert!(!b.signed_in());
    assert!(spy.load().is_none());
}

#[tokio::test]
async fn sessions_never_go_to_another_backend() {
    let spy = Spy::default();
    let (a, _, _) = account(spy.clone()).await;
    a.login("u@example.test", "correct horse battery", None).await.unwrap();
    let (other_base, other_log) = mock(Arc::new(backend())).await;
    let b = Account::with_store(Some(other_base), pikara_secure::doh::DohResolver::default(), Box::new(spy.clone()));
    assert!(!b.signed_in(), "a stored session for backend A is ignored by backend B");
    let _ = b.call(reqwest::Method::GET, "/v1/echo", &[], None, false).await;
    assert!(other_log.lock().unwrap().iter().all(|r| r.header("authorization").is_none()));
}

#[tokio::test]
async fn step_up_is_attached_only_when_asked_and_valid() {
    let (a, _, _) = account(Spy::default()).await;
    a.login("u@example.test", "correct horse battery", None).await.unwrap();
    let v = a.call(reqwest::Method::GET, "/v1/echo", &[], None, true).await.unwrap();
    assert!(v["step"].is_null(), "no step-up yet");
    assert!(a.reauth("wrong", None, None).await.is_err());
    a.reauth("correct horse battery", None, None).await.unwrap();
    assert!(a.step_up_valid());
    assert_eq!(a.call(reqwest::Method::GET, "/v1/echo", &[], None, true).await.unwrap()["step"], "s1");
    assert!(a.call(reqwest::Method::GET, "/v1/echo", &[], None, false).await.unwrap()["step"].is_null());
}

#[tokio::test]
async fn human_verification_page_must_be_on_the_backend() {
    let (a, _, _) = account(Spy::default()).await;
    assert!(a.human_start("register").await.unwrap_err().to_string().contains("拒絕"));
}

#[test]
fn memory_store_is_process_only() {
    let m = MemoryStore::default();
    assert_eq!(m.kind(), "memory");
    assert!(m.load().is_none());
}
