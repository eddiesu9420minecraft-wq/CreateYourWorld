//! Client API tests against a local mock backend (real HTTP on 127.0.0.1): consent gating, exact-preview upload,
//! redaction before sending, metadata stripping, recipient routing, external trackers, bridge restrictions.
//! The real backend is tested in `services/feedback`.

use super::*;
use crate::account::{Account, MemoryStore};
use crate::testhttp::{mock, tmpdir, Log, Req};
use std::sync::Arc;

fn tokens(user: &str) -> String {
    json!({"access_token": format!("tok-{user}"), "refresh_token": "r1", "expires_in": 900, "device_id": "d1", "user": {"user_id": "01HXALICE", "nickname": user}}).to_string()
}

fn route(r: &Req) -> (u16, String) {
    let authed = r.header("authorization") == Some("Bearer tok-alice");
    match (r.method.as_str(), r.path.as_str()) {
        ("POST", "/v1/auth/dev") => (200, tokens("alice")),
        ("POST", "/v1/account/logout") => (204, String::new()),
        ("GET", "/v1/boards/official/config") => (200, json!({"mode": "cyw", "url": null}).to_string()),
        ("GET", "/v1/boards/official/recipient") => (200, json!({"label": "Pikara 官方團隊", "members": ["pikara"], "visibility_note": "公開"}).to_string()),
        ("GET", "/v1/boards/ce%3Aalice%2FHello/config") => (200, json!({"mode": "cyw"}).to_string()),
        ("GET", "/v1/boards/ce%3Aalice%2FHello/recipient") => (200, json!({"label": "Hello 的作者", "members": ["Alice"], "visibility_note": "只有作者與維護者"}).to_string()),
        ("GET", "/v1/boards/ce%3Abob%2FTool/config") => (200, json!({"mode": "github", "url": "https://github.com/bob/tool/issues"}).to_string()),
        ("POST", "/v1/feedback") if authed => {
            if r.json()["board"] == "ce:bob/Tool" {
                return (409, json!({"error": {"code": "external_tracker", "message": "external", "url": "https://github.com/bob/tool/issues"}}).to_string());
            }
            (201, json!({"feedback": {"id": "fb1", "number": 1}, "server_redactions": 0}).to_string())
        }
        ("POST", "/v1/feedback/fb1/attachments") if authed => (201, json!({"attachment": {"id": "a1"}}).to_string()),
        ("POST", "/v1/feedback/fb1/comments") if authed => (201, json!({"comment": {"id": "c1"}}).to_string()),
        ("GET", p) if p.starts_with("/v1/feedback?") => (200, json!({"items": [], "total": 0}).to_string()),
        _ if !authed => (401, json!({"error": {"code": "unauthenticated", "message": "請登入"}}).to_string()),
        _ => (404, json!({"error": {"code": "not_found", "message": "找不到"}}).to_string()),
    }
}

async fn setup() -> (Feedback, Log) {
    let (base, log) = mock(Arc::new(route)).await;
    let acct = Account::with_store(Some(base), pikara_secure::doh::DohResolver::default(), Box::new(MemoryStore::default()));
    let r = Redactor::with_identity(&["alice".into()], &["ALICE-PC".into()]);
    (Feedback::with_redactor(Arc::new(acct), r), log)
}

fn env() -> Environment {
    Environment { product_version: Some("v0.3.1".into()), cyw_version: "0.1.3-alpha".into(), os: "windows".into(), os_version: Some("Windows 11 (26200)".into()), arch: "x86_64".into() }
}

fn products() -> Vec<String> {
    vec!["CreateYourWorld".into(), "PikaraScienceStudio".into(), "runX".into(), "ce:alice/Hello".into(), "ce:bob/Tool".into()]
}

fn draft() -> Draft {
    let png = base64::engine::general_purpose::STANDARD.encode(image::tests::png_with_text());
    let log = base64::engine::general_purpose::STANDARD.encode("token=ghp_0123456789abcdefghijABCDEFGHIJ012345\nC:\\Users\\alice\\AppData\\x.log\nfrom 192.168.0.5\n");
    Draft {
        product: "PikaraScienceStudio".into(),
        category: "bug".into(),
        title: "Export crashes on ALICE-PC".into(),
        body: "Steps: open C:\\Users\\alice\\proj.pss and export. My key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz, mail alice@example.com".into(),
        include_environment: true,
        include_diagnostics: false,
        attachments: vec![DraftAttachment { filename: "C:\\Users\\alice\\shot.png".into(), data_base64: png }, DraftAttachment { filename: "studio.log".into(), data_base64: log }],
        visibility: None,
    }
}

#[tokio::test]
async fn preview_redacts_and_sends_nothing() {
    let (f, log) = setup().await;
    let p = f.prepare(&draft(), &products(), env(), Some("diag from 10.1.2.3".into()), None).unwrap();
    let body = p.payload["body"].as_str().unwrap();
    assert!(!body.contains("alice") && !body.contains("sk-ant") && !body.contains("example.com"), "{body}");
    assert_eq!(p.payload["title"], "Export crashes on [REDACTED:host]");
    assert_eq!(p.payload["board"], "official");
    assert_eq!(p.payload["visibility"], "public");
    assert_eq!(p.payload["environment"]["arch"], "x86_64");
    assert_eq!(p.payload["consent"]["preview_sha256"], p.sha256);
    assert_eq!(p.attachments.len(), 3);
    assert_eq!(p.attachments[0].metadata_removed, 2);
    let text = p.attachments[1].text.as_deref().unwrap();
    assert!(!text.contains("ghp_") && !text.contains("alice") && !text.contains("192.168"), "{text}");
    assert_eq!(p.attachments[2].text.as_deref(), Some("diag from [REDACTED:ip]"));
    assert!(log.lock().unwrap().is_empty(), "preview must not contact the backend");
}

#[tokio::test]
async fn recipient_is_shown_and_bound_to_the_confirmation() {
    let (f, _) = setup().await;
    let official = f.recipient("PikaraScienceStudio").await.unwrap().unwrap();
    assert_eq!(official.board, "official");
    let ce = f.recipient("ce:alice/Hello").await.unwrap().unwrap();
    assert_eq!(ce.board, "ce:alice/Hello");
    assert_eq!(ce.members, vec!["Alice".to_string()]);
    let mut d = draft();
    d.product = "ce:alice/Hello".into();
    let a = f.prepare(&d, &products(), env(), None, Some(ce.clone())).unwrap();
    assert_eq!(a.payload["board"], "ce:alice/Hello");
    assert!(a.warnings.iter().any(|w| w.contains("作者")), "third-party routing is stated");
    // the same content to another recipient is a different confirmation
    let b = f.prepare(&d, &products(), env(), None, Some(official)).unwrap();
    assert_ne!(a.sha256, b.sha256);
}

#[tokio::test]
async fn external_trackers_are_never_reported_as_sent() {
    let (f, _) = setup().await;
    let ext = f.recipient("ce:bob/Tool").await.unwrap().unwrap_err();
    assert_eq!(ext.mode, "github");
    assert_eq!(ext.url.as_deref(), Some("https://github.com/bob/tool/issues"));
    // even if the UI tried anyway, the server's 409 becomes an explicit "not sent"
    f.account().dev_sign_in("alice", "user").await.unwrap();
    let mut d = draft();
    d.product = "ce:bob/Tool".into();
    d.attachments.clear();
    let p = f.prepare(&d, &products(), env(), None, None).unwrap();
    let e = f.submit(&p.id, &p.sha256).await.unwrap_err().to_string();
    assert!(e.contains("沒有送出"), "{e}");
}

#[tokio::test]
async fn security_reports_are_private_by_choice() {
    let (f, _) = setup().await;
    let mut d = draft();
    d.visibility = Some("security".into());
    assert_eq!(f.prepare(&d, &products(), env(), None, None).unwrap().payload["visibility"], "security");
    d.visibility = Some("everyone".into());
    assert!(f.prepare(&d, &products(), env(), None, None).is_err());
}

#[tokio::test]
async fn submit_requires_matching_confirmation_and_sign_in() {
    let (f, log) = setup().await;
    let p = f.prepare(&draft(), &products(), env(), None, None).unwrap();
    assert!(f.submit(&p.id, &p.sha256).await.unwrap_err().to_string().contains("登入"));
    f.account().dev_sign_in("alice", "user").await.unwrap();
    let n = log.lock().unwrap().len();
    assert!(f.submit(&p.id, "0000").await.is_err(), "wrong hash");
    assert!(f.submit("nope", &p.sha256).await.is_err());
    assert_eq!(log.lock().unwrap().len(), n, "nothing uploaded without the matching confirmation");
}

#[tokio::test]
async fn submit_uploads_exactly_the_preview() {
    let (f, log) = setup().await;
    f.account().dev_sign_in("alice", "user").await.unwrap();
    let p = f.prepare(&draft(), &products(), env(), None, None).unwrap();
    let r = f.submit(&p.id, &p.sha256).await.unwrap();
    assert_eq!(r.feedback["id"], "fb1");
    assert_eq!(r.attachments.len(), 2);
    let reqs = log.lock().unwrap().clone();
    let create = reqs.iter().find(|r| r.method == "POST" && r.path == "/v1/feedback").unwrap();
    assert_eq!(create.json(), p.payload, "the uploaded JSON is byte-for-byte the previewed payload");
    let uploads: Vec<_> = reqs.iter().filter(|r| r.path.ends_with("/attachments")).collect();
    assert_eq!(uploads[0].header("x-filename"), Some("shot.png"), "local folder names are not sent");
    assert!(!uploads[0].body.windows(5).any(|w| w == b"alice"));
    for r in &reqs {
        assert!(!String::from_utf8_lossy(&r.body).contains("alice@example.com"));
    }
    assert!(f.submit(&p.id, &p.sha256).await.is_err(), "single use");
}

#[tokio::test]
async fn generic_bridge_cannot_bypass_consent_or_credentials() {
    let (f, log) = setup().await;
    f.account().dev_sign_in("alice", "user").await.unwrap();
    let q = BTreeMap::new();
    for (m, p) in [
        ("POST", "/v1/feedback"),
        ("POST", "/v1/feedback/"),
        ("POST", "/v1/feedback/fb1/attachments"),
        ("POST", "/v1/auth/dev"),
        ("POST", "/v1/account/login"),
        ("POST", "/v1/account/reauth"),
        ("POST", "/v1/account/delete"),
        ("POST", "/v1/account/consents"),
        ("POST", "/v1/account/password/change"),
        ("POST", "/v1/human/x/dev-pass"),
        ("GET", "/v1/dev/mailbox"),
        ("TRACE", "/v1/feedback"),
        ("GET", "/v1/../x"),
        ("GET", "/v1/%2e%2e/x"),
    ] {
        assert!(f.api(m, p, &q, Some(json!({"title": "x"})), false).await.is_err(), "{m} {p}");
    }
    assert_eq!(log.lock().unwrap().len(), 1, "only the sign-in reached the backend");
    f.api("POST", "/v1/feedback/fb1/comments", &q, Some(json!({"body": "my ip is 8.8.4.4, user alice"})), false).await.unwrap();
    assert_eq!(log.lock().unwrap().last().unwrap().json()["body"], "my ip is [REDACTED:ip], user [REDACTED:user]");
}

#[tokio::test]
async fn validation_rejects_bad_drafts() {
    let (f, _) = setup().await;
    let mut d = draft();
    d.product = "EvilApp".into();
    assert!(f.prepare(&d, &products(), env(), None, None).is_err());
    let mut d = draft();
    d.category = "rce; drop".into();
    assert!(f.prepare(&d, &products(), env(), None, None).is_err());
    let mut d = draft();
    d.title = "hi".into();
    assert!(f.prepare(&d, &products(), env(), None, None).is_err());
    let mut d = draft();
    d.attachments = vec![DraftAttachment { filename: "x.png".into(), data_base64: base64::engine::general_purpose::STANDARD.encode(b"MZ\x90\x00binary") }];
    assert!(f.prepare(&d, &products(), env(), None, None).is_err(), "executables are refused whatever their name");
    let mut d = draft();
    let one = d.attachments[1].clone();
    d.attachments = vec![one; 6];
    assert!(f.prepare(&d, &products(), env(), None, None).is_err());
    let _ = tmpdir("unused");
}

#[test]
fn unconfigured_backend_still_previews() {
    let acct = Account::with_store(None, pikara_secure::doh::DohResolver::default(), Box::new(MemoryStore::default()));
    let f = Feedback::with_redactor(Arc::new(acct), Redactor::generic());
    assert!(!f.account().status().configured);
    let p = f.prepare(&draft(), &products(), env(), None, None).unwrap();
    assert!(p.endpoint.contains("尚未設定"));
    let bad = Account::with_store(Some("http://10.0.0.5:8787".into()), pikara_secure::doh::DohResolver::default(), Box::new(MemoryStore::default()));
    assert!(!bad.status().configured && bad.status().error.is_some());
}
