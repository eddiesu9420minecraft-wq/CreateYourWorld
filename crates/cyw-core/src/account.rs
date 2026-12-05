//! CYW Account client (contract: `docs/api/ACCOUNT_CE.md` §1–2). Shared by the GUI and the `cyw` CLI.
//!
//! * Only online services need an account; installing, updating and launching software never call this module.
//! * The refresh token is kept **only** in the OS credential store (Windows Credential Manager, macOS Keychain,
//!   Secret Service on Linux). Where no credential store exists (headless Linux, SSH), nothing is written to disk:
//!   the session lasts for the process (`cyw` can use the device-login flow each time).
//! * Access tokens (15 min) and step-up tokens (10 min) live in memory only. Passwords are never stored or logged.
//! * Refresh tokens rotate on every use; the server revokes a device when an old one is replayed.

use crate::feedback::client::{ApiError, Client};
use anyhow::{anyhow, bail, Result};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// What is kept in the credential store (one entry per backend).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Stored {
    pub base: String,
    pub refresh_token: String,
    pub device_id: String,
    pub user: Value,
}

pub trait TokenStore: Send + Sync {
    fn load(&self) -> Option<Stored>;
    fn save(&self, s: &Stored) -> Result<()>;
    fn clear(&self);
    /// "keychain" | "memory"
    fn kind(&self) -> &'static str;
}

/// OS credential store. Service `com.pikara.cyw.account`, user = backend base URL.
pub struct KeyringStore {
    base: String,
}

impl KeyringStore {
    pub fn new(base: &str) -> Self {
        Self { base: base.to_string() }
    }
    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new("com.pikara.cyw.account", &self.base).map_err(|e| anyhow!("無法使用系統憑證儲存區：{e}"))
    }
    /// Is a working credential store available here?
    pub fn available(&self) -> bool {
        self.entry().is_ok_and(|e| !matches!(e.get_password(), Err(keyring::Error::PlatformFailure(_)) | Err(keyring::Error::NoStorageAccess(_))))
    }
}

impl TokenStore for KeyringStore {
    fn load(&self) -> Option<Stored> {
        let s = self.entry().ok()?.get_password().ok()?;
        serde_json::from_str::<Stored>(&s).ok().filter(|s| s.base == self.base)
    }
    fn save(&self, s: &Stored) -> Result<()> {
        self.entry()?.set_password(&serde_json::to_string(s)?).map_err(|e| anyhow!("無法寫入系統憑證儲存區：{e}"))
    }
    fn clear(&self) {
        if let Ok(e) = self.entry() {
            let _ = e.delete_credential();
        }
    }
    fn kind(&self) -> &'static str {
        "keychain"
    }
}

/// Process-lifetime store (no credential store available, and tests).
#[derive(Default)]
pub struct MemoryStore(Mutex<Option<Stored>>);

impl TokenStore for MemoryStore {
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

#[derive(Default)]
struct State {
    access: Option<(String, Instant)>,
    stored: Option<Stored>,
    step_up: Option<(String, Instant)>,
    mfa_token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub configured: bool,
    pub base: Option<String>,
    pub signed_in: bool,
    pub user: Option<Value>,
    /// "keychain" | "memory"
    pub storage: &'static str,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum LoginResult {
    SignedIn { user: Value },
    MfaRequired,
}

pub struct Account {
    client: Option<Client>,
    config_error: Option<String>,
    store: Box<dyn TokenStore>,
    state: Mutex<State>,
    refresh_gate: tokio::sync::Mutex<()>,
}

fn device_name() -> String {
    sysinfo::System::host_name().map(|h| format!("CYW on {h}")).unwrap_or_else(|| "CYW".into())
}

impl Account {
    /// Backend from `configured_base()`; refresh token in the OS credential store when one is available.
    pub fn new(base: Option<String>, resolver: pikara_secure::doh::DohResolver) -> Self {
        let store: Box<dyn TokenStore> = match &base {
            Some(b) if KeyringStore::new(b).available() => Box::new(KeyringStore::new(b)),
            _ => Box::new(MemoryStore::default()),
        };
        Self::with_store(base, resolver, store)
    }

    pub fn with_store(base: Option<String>, resolver: pikara_secure::doh::DohResolver, store: Box<dyn TokenStore>) -> Self {
        let (client, config_error) = match base.as_deref().map(|b| Client::new(b, resolver)) {
            None => (None, None),
            Some(Ok(c)) => (Some(c), None),
            Some(Err(e)) => (None, Some(format!("{e:#}"))),
        };
        let stored = client.as_ref().and_then(|c| store.load().filter(|s| s.base == c.base()));
        Self { client, config_error, store, state: Mutex::new(State { stored, ..Default::default() }), refresh_gate: tokio::sync::Mutex::new(()) }
    }

    pub fn client(&self) -> Result<&Client> {
        self.client.as_ref().ok_or_else(|| anyhow!(self.config_error.clone().unwrap_or_else(|| "CYW 線上服務尚未部署（尚未設定後端網址）".into())))
    }

    pub fn status(&self) -> Status {
        let st = self.state.lock().unwrap();
        Status {
            configured: self.client.is_some(),
            base: self.client.as_ref().map(|c| c.base()),
            signed_in: st.stored.is_some(),
            user: st.stored.as_ref().map(|s| s.user.clone()),
            storage: self.store.kind(),
            error: self.config_error.clone(),
        }
    }

    pub fn signed_in(&self) -> bool {
        self.state.lock().unwrap().stored.is_some()
    }

    fn accept_tokens(&self, v: &Value) -> Result<Value> {
        let access = v["access_token"].as_str().ok_or_else(|| anyhow!("伺服器沒有回傳登入憑證"))?.to_string();
        let refresh = v["refresh_token"].as_str().ok_or_else(|| anyhow!("伺服器沒有回傳登入憑證"))?.to_string();
        let ttl = v["expires_in"].as_u64().unwrap_or(900).clamp(30, 3600);
        let user = v["user"].clone();
        let stored = Stored { base: self.client()?.base(), refresh_token: refresh, device_id: v["device_id"].as_str().unwrap_or_default().to_string(), user: user.clone() };
        // the credential store is the only persistent place; if it fails the session stays in memory
        let _ = self.store.save(&stored);
        let mut st = self.state.lock().unwrap();
        st.access = Some((access, Instant::now() + Duration::from_secs(ttl.saturating_sub(30))));
        st.stored = Some(stored);
        st.mfa_token = None;
        Ok(user)
    }

    fn forget(&self) {
        self.store.clear();
        *self.state.lock().unwrap() = State::default();
    }

    // ------------------------------------------------------------------ sign-up / sign-in ----

    /// Human verification (Turnstile) page, opened in the system browser. The URL must be on the backend.
    pub async fn human_start(&self, purpose: &str) -> Result<(String, String)> {
        let c = self.client()?;
        let (_, v) = c.json(Method::POST, "/v1/human/start", &[], Some(&json!({ "purpose": purpose })), None).await?;
        let id = v["human_id"].as_str().ok_or_else(|| anyhow!("缺少 human_id"))?.to_string();
        let url = v["url"].as_str().unwrap_or_default().to_string();
        let u = reqwest::Url::parse(&url).map_err(|_| anyhow!("人機驗證網址無效"))?;
        let b = reqwest::Url::parse(&c.base())?;
        if u.origin() != b.origin() {
            bail!("人機驗證網址不在 CYW 線上服務上，已拒絕開啟");
        }
        Ok((id, url))
    }

    pub async fn human_passed(&self, id: &str) -> Result<bool> {
        let (_, v) = self.client()?.json(Method::GET, &format!("/v1/human/{id}"), &[], None, None).await?;
        Ok(v["passed"].as_bool().unwrap_or(false))
    }

    /// Register. `consents` are the exact documents the user ticked (doc, version, sha256, language).
    pub async fn register(&self, email: &str, password: &str, nickname: &str, human_id: &str, consents: Value) -> Result<Value> {
        let body = json!({ "email": email.trim(), "password": password, "nickname": nickname.trim(), "human_id": human_id, "consents": consents });
        let (_, v) = self.client()?.json(Method::POST, "/v1/account/register", &[], Some(&body), None).await?;
        Ok(v)
    }

    pub async fn login(&self, email: &str, password: &str, human_id: Option<&str>) -> Result<LoginResult> {
        let body = json!({ "email": email.trim(), "password": password, "device_name": device_name(), "platform": crate::platform::current_os(), "human_id": human_id });
        let (_, v) = self.client()?.json(Method::POST, "/v1/account/login", &[], Some(&body), None).await?;
        if v["mfa_required"].as_bool() == Some(true) {
            self.state.lock().unwrap().mfa_token = v["mfa_token"].as_str().map(str::to_string);
            return Ok(LoginResult::MfaRequired);
        }
        Ok(LoginResult::SignedIn { user: self.accept_tokens(&v)? })
    }

    pub async fn login_2fa(&self, code: Option<&str>, recovery_code: Option<&str>) -> Result<Value> {
        let t = self.state.lock().unwrap().mfa_token.clone().ok_or_else(|| anyhow!("請重新登入"))?;
        let (_, v) = self.client()?.json(Method::POST, "/v1/account/login/2fa", &[], Some(&json!({ "mfa_token": t, "code": code, "recovery_code": recovery_code })), None).await?;
        self.accept_tokens(&v)
    }

    /// Local development backend only (`ENVIRONMENT=development`): verified test account with a role.
    pub async fn dev_sign_in(&self, login: &str, role: &str) -> Result<Value> {
        let (_, v) = self.client()?.json(Method::POST, "/v1/auth/dev", &[], Some(&json!({ "login": login, "role": role })), None).await?;
        self.accept_tokens(&v)
    }

    /// Device login for the CLI / headless machines: approve the code in the CYW app on a signed-in device.
    pub async fn device_login_start(&self) -> Result<Value> {
        let (_, v) = self.client()?.json(Method::POST, "/v1/account/device-login/start", &[], Some(&json!({})), None).await?;
        Ok(v)
    }

    pub async fn device_login_poll(&self, device_code: &str) -> Result<Option<Value>> {
        let (status, v) = self.client()?.json(Method::POST, "/v1/account/device-login/token", &[], Some(&json!({ "device_code": device_code })), None).await?;
        if status == 202 || v["pending"].as_bool() == Some(true) {
            return Ok(None);
        }
        Ok(Some(self.accept_tokens(&v)?))
    }

    pub async fn logout(&self) -> Result<()> {
        if self.signed_in() {
            let _ = self.call(Method::POST, "/v1/account/logout", &[], Some(&json!({})), false).await;
        }
        self.forget();
        Ok(())
    }

    // ------------------------------------------------------------------ tokens ----

    /// A valid access token, refreshing (and rotating the refresh token) when needed.
    pub async fn access_token(&self) -> Result<Option<String>> {
        {
            let st = self.state.lock().unwrap();
            if st.stored.is_none() {
                return Ok(None);
            }
            if let Some((t, exp)) = &st.access {
                if Instant::now() < *exp {
                    return Ok(Some(t.clone()));
                }
            }
        }
        let _g = self.refresh_gate.lock().await; // one refresh at a time (rotation)
        if let Some((t, exp)) = self.state.lock().unwrap().access.clone() {
            if Instant::now() < exp {
                return Ok(Some(t));
            }
        }
        let refresh = match self.state.lock().unwrap().stored.as_ref() {
            Some(s) => s.refresh_token.clone(),
            None => return Ok(None),
        };
        match self.client()?.json(Method::POST, "/v1/account/refresh", &[], Some(&json!({ "refresh_token": refresh })), None).await {
            Ok((_, v)) => {
                self.accept_tokens(&v)?;
                Ok(self.state.lock().unwrap().access.as_ref().map(|a| a.0.clone()))
            }
            Err(e) => {
                if e.downcast_ref::<ApiError>().is_some_and(|a| a.status == 401 || a.status == 403) {
                    self.forget(); // revoked (remote logout, reuse detection, password reset)
                    return Ok(None);
                }
                Err(e)
            }
        }
    }

    /// Step-up re-authentication for publishing and permission changes (token kept in memory for 10 min).
    pub async fn reauth(&self, password: &str, code: Option<&str>, recovery_code: Option<&str>) -> Result<()> {
        let v = self.call(Method::POST, "/v1/account/reauth", &[], Some(&json!({ "password": password, "code": code, "recovery_code": recovery_code })), false).await?;
        let t = v["step_up_token"].as_str().ok_or_else(|| anyhow!("伺服器沒有回傳驗證憑證"))?.to_string();
        let ttl = v["expires_in"].as_u64().unwrap_or(600).min(600);
        self.state.lock().unwrap().step_up = Some((t, Instant::now() + Duration::from_secs(ttl.saturating_sub(10))));
        Ok(())
    }

    pub fn step_up_valid(&self) -> bool {
        self.state.lock().unwrap().step_up.as_ref().is_some_and(|(_, e)| Instant::now() < *e)
    }

    fn step_up(&self) -> Option<String> {
        self.state.lock().unwrap().step_up.as_ref().filter(|(_, e)| Instant::now() < *e).map(|(t, _)| t.clone())
    }

    /// Authenticated call. `step_up` attaches the step-up token (the server decides whether it is required).
    pub async fn call(&self, method: Method, path: &str, query: &[(String, String)], body: Option<&Value>, step_up: bool) -> Result<Value> {
        let c = self.client()?;
        let token = self.access_token().await?;
        let r = c.json_with(method.clone(), path, query, body, token.as_deref(), if step_up { self.step_up() } else { None }.as_deref()).await;
        match r {
            Ok((_, v)) => Ok(v),
            Err(e) if token.is_some() && e.downcast_ref::<ApiError>().is_some_and(|a| a.status == 401) => {
                // access token revoked early: one refresh, one retry
                self.state.lock().unwrap().access = None;
                let token = self.access_token().await?;
                let (_, v) = c.json_with(method, path, query, body, token.as_deref(), if step_up { self.step_up() } else { None }.as_deref()).await?;
                Ok(v)
            }
            Err(e) => Err(e),
        }
    }

    pub async fn refresh_me(&self) -> Result<Value> {
        let v = self.call(Method::GET, "/v1/account/me", &[], None, false).await?;
        let user = v["user"].clone();
        let mut st = self.state.lock().unwrap();
        if let Some(s) = st.stored.as_mut() {
            s.user = user.clone();
            let _ = self.store.save(s);
        }
        Ok(user)
    }

    /// Delete the account (step-up). Local session is cleared afterwards.
    pub async fn delete_account(&self) -> Result<Value> {
        let v = self.call(Method::POST, "/v1/account/delete", &[], Some(&json!({})), true).await?;
        self.forget();
        Ok(v)
    }

    pub fn storage_kind(&self) -> &'static str {
        self.store.kind()
    }
}

#[cfg(test)]
mod tests;
