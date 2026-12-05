//! Feedback Center client: compose → automatic redaction → **preview** → explicit consent → upload.
//!
//! Nothing leaves the machine until the user has seen the exact payload ([`Feedback::prepare`]) and confirmed it
//! ([`Feedback::submit`] with the preview's SHA-256; any difference is refused). The backend contract is
//! `docs/feedback/API.md`; the backend itself is `services/feedback` (Cloudflare Worker + D1, local-first).

pub mod client;
pub mod image;
pub mod redact;

use crate::hub::Core;
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use client::ApiError;
use redact::Redactor;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

pub const CATEGORIES: &[&str] = &["bug", "feature", "performance", "compatibility", "general"];
/// CYW itself can be reported on, besides every catalog product.
pub const SELF_PRODUCT: &str = "CreateYourWorld";
/// Official Pikara products that take feedback before they are listed in the catalog (no public repo yet).
/// Compiled in: an app can't add itself here at run time. (id, display name)
pub const OFFICIAL_UNLISTED: &[(&str, &str)] = &[("VeyraEngine", "Veyra Engine")];

/// Resolve an untrusted product id (from a command line or another app) to a canonical **official** product id
/// that can receive feedback: CYW itself, a catalog product, or a compiled-in unlisted official product.
/// Case-insensitive, no aliases, no CE ids, no paths or URLs — anything else is `None`.
pub fn official_feedback_product(core: &Core, raw: &str) -> Option<(String, String)> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 64 || !raw.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    if raw.eq_ignore_ascii_case(SELF_PRODUCT) {
        return Some((SELF_PRODUCT.into(), "Create Your World".into()));
    }
    if let Some(p) = crate::ids::find(&core.catalog, raw) {
        return Some((p.id.clone(), p.name.clone()));
    }
    OFFICIAL_UNLISTED.iter().find(|(id, _)| id.eq_ignore_ascii_case(raw)).map(|(id, n)| (id.to_string(), n.to_string()))
}

/// Where to report when the online service is unavailable: the product's own public issue tracker, if any.
pub fn official_link(core: &Core, id: &str) -> Option<String> {
    let repo = if id == SELF_PRODUCT { Some("eddiesu9420minecraft-wq/CreateYourWorld".to_string()) } else { core.catalog.iter().find(|p| p.id == id).and_then(|p| p.repo.clone()) };
    repo.map(|r| format!("https://github.com/{r}/issues"))
}
const PREVIEW_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Environment {
    pub product_version: Option<String>,
    pub cyw_version: String,
    pub os: String,
    pub os_version: Option<String>,
    pub arch: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftAttachment {
    pub filename: String,
    /// File contents, base64 (from a file picker or a pasted screenshot).
    pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub product: String,
    pub category: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub include_environment: bool,
    #[serde(default)]
    pub include_diagnostics: bool,
    #[serde(default)]
    pub attachments: Vec<DraftAttachment>,
    /// "public" (default) or "security" (private vulnerability report: reporter + that board's maintainers only).
    #[serde(default)]
    pub visibility: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPreview {
    pub filename: String,
    pub content_type: String,
    pub size: usize,
    pub sha256: String,
    /// Image metadata blocks (EXIF/GPS, XMP, text chunks, comments) removed.
    pub metadata_removed: u32,
    pub redactions: BTreeMap<String, u32>,
    /// Redacted text, exactly as it will be uploaded (logs).
    pub text: Option<String>,
    /// `data:` URL of the cleaned image, exactly as it will be uploaded (screenshots).
    pub data_url: Option<String>,
}

/// What the user reviews before anything is uploaded.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub id: String,
    pub sha256: String,
    pub endpoint: String,
    /// The exact JSON body of `POST /v1/feedback`.
    pub payload: Value,
    pub redactions: BTreeMap<String, u32>,
    pub attachments: Vec<AttachmentPreview>,
    pub warnings: Vec<String>,
    /// Who receives it (fetched before the preview; part of the confirmed hash).
    pub recipient: Option<Recipient>,
}

struct Prepared {
    preview: Preview,
    files: Vec<(String, String, Vec<u8>)>,
    created: SystemTime,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitResult {
    pub feedback: Value,
    pub server_redactions: u64,
    pub attachments: Vec<Value>,
    pub attachment_errors: Vec<String>,
}

/// Where a report goes, shown in the preview before anything is uploaded.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Recipient {
    pub board: String,
    pub label: String,
    pub members: Vec<String>,
    pub visibility_note: String,
}

/// A board that does not take reports in CYW: the official link is shown instead, never "sent".
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTracker {
    pub mode: String,
    pub url: Option<String>,
}

pub struct Feedback {
    account: std::sync::Arc<crate::account::Account>,
    prepared: Mutex<HashMap<String, Prepared>>,
    redactor: Redactor,
}

fn sha_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

/// Strip control characters (except newline/tab) and trim.
fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').collect::<String>().replace("\r\n", "\n").trim().to_string()
}

fn merge(into: &mut BTreeMap<String, u32>, from: &BTreeMap<String, u32>) {
    for (k, v) in from {
        *into.entry(k.clone()).or_default() += v;
    }
}

/// The board of a product: official software → `official`; CE software → `ce:<namespace>/<Name>`.
pub fn board_of(product: &str) -> String {
    if crate::source::looks_ce(product) { product.to_string() } else { "official".to_string() }
}

/// Paths the generic bridge must never reach (they have their own consent / credential handling).
pub fn bridge_forbidden(method: &Method, path: &str) -> bool {
    let p = path.trim_end_matches('/');
    let post = *method == Method::POST;
    p.starts_with("/v1/auth/")
        || p.starts_with("/v1/human/")
        || p.starts_with("/v1/dev/")
        || p.starts_with("/v1/account/password")
        || [
            "/v1/account/register",
            "/v1/account/login",
            "/v1/account/login/2fa",
            "/v1/account/refresh",
            "/v1/account/logout",
            "/v1/account/reauth",
            "/v1/account/delete",
            "/v1/account/device-login/token",
            "/v1/account/consents",
        ]
        .contains(&p)
        || (post && (p == "/v1/feedback" || p.ends_with("/attachments")))
}

/// `ce:alice/Hello` → `ce%3Aalice%2FHello` (one path segment).
fn path_seg(board: &str) -> String {
    board.replace(':', "%3A").replace('/', "%2F")
}

impl Feedback {
    pub fn new(account: std::sync::Arc<crate::account::Account>) -> Self {
        Self::with_redactor(account, Redactor::local())
    }

    pub fn with_redactor(account: std::sync::Arc<crate::account::Account>, redactor: Redactor) -> Self {
        Self { account, prepared: Mutex::new(HashMap::new()), redactor }
    }

    pub fn account(&self) -> &crate::account::Account {
        &self.account
    }

    /// Board configuration and recipient of a product. `Err(ExternalTracker)` = the author takes reports elsewhere.
    pub async fn recipient(&self, product: &str) -> Result<std::result::Result<Recipient, ExternalTracker>> {
        let board = board_of(product);
        let seg = path_seg(&board);
        let cfg = self.account.call(Method::GET, &format!("/v1/boards/{seg}/config"), &[], None, false).await?;
        let mode = cfg["mode"].as_str().unwrap_or("cyw").to_string();
        if mode != "cyw" {
            return Ok(Err(ExternalTracker { mode, url: cfg["url"].as_str().map(str::to_string) }));
        }
        let r = self.account.call(Method::GET, &format!("/v1/boards/{seg}/recipient"), &[], None, false).await?;
        Ok(Ok(Recipient {
            board,
            label: r["label"].as_str().unwrap_or_default().to_string(),
            members: r["members"].as_array().map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect()).unwrap_or_default(),
            visibility_note: r["visibility_note"].as_str().unwrap_or_default().to_string(),
        }))
    }

    // ------------------------------------------------------------- compose ----

    /// Redact, strip metadata and build the exact upload. Nothing is sent.
    pub fn prepare(&self, draft: &Draft, products: &[String], env: Environment, diagnostics: Option<String>, recipient: Option<Recipient>) -> Result<Preview> {
        if !products.iter().any(|p| p == &draft.product) {
            bail!("未知的軟體：{}", draft.product);
        }
        if draft.category.is_empty() || draft.category.len() > 40 || !draft.category.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            bail!("未知的類別：{}", draft.category);
        }
        let visibility = match draft.visibility.as_deref().unwrap_or("public") {
            v @ ("public" | "security") => v.to_string(),
            v => bail!("未知的公開範圍：{v}"),
        };
        let mut redactions = BTreeMap::new();
        let title = self.redactor.redact(&clean(&draft.title));
        let body = self.redactor.redact(&clean(&draft.body));
        merge(&mut redactions, &title.counts);
        merge(&mut redactions, &body.counts);
        let tl = title.text.chars().count();
        let bl = body.text.chars().count();
        if !(5..=120).contains(&tl) {
            bail!("標題需為 5–120 個字（目前 {tl}）");
        }
        if !(10..=8000).contains(&bl) {
            bail!("內容需為 10–8000 個字（目前 {bl}）");
        }

        let mut inputs: Vec<(String, Vec<u8>)> = Vec::new();
        for a in &draft.attachments {
            let bytes = base64::engine::general_purpose::STANDARD.decode(a.data_base64.trim()).map_err(|_| anyhow!("{} 的資料無效", a.filename))?;
            inputs.push((a.filename.clone(), bytes));
        }
        if let Some(d) = diagnostics {
            inputs.push(("cyw-diagnostics.log".into(), d.into_bytes()));
        }
        if inputs.len() > image::MAX_ATTACHMENTS {
            bail!("最多 {} 個附件", image::MAX_ATTACHMENTS);
        }

        let mut attachments = Vec::new();
        let mut files = Vec::new();
        let mut warnings = Vec::new();
        let mut total = 0usize;
        for (name, bytes) in inputs {
            let kind = image::sniff(&bytes).ok_or_else(|| anyhow!("{name}：只支援 PNG、JPEG、WebP 圖片與 UTF-8 文字日誌"))?;
            let (data, removed, counts, text) = if kind.is_image() {
                let (clean, removed) = image::strip_metadata(kind, &bytes).map_err(|e| anyhow!("{name}：{e}"))?;
                (clean, removed, BTreeMap::new(), None)
            } else {
                let r = self.redactor.redact(std::str::from_utf8(&bytes).unwrap_or_default());
                (r.text.clone().into_bytes(), 0, r.counts, Some(r.text))
            };
            image::check_size(kind, data.len()).map_err(|e| anyhow!("{name}：{e}"))?;
            total += data.len();
            if kind.is_image() {
                warnings.push(format!("{name}：圖片中的文字無法自動遮蔽，請確認截圖沒有顯示密碼、Token 或個人資料。"));
            }
            let sha = sha_hex(&data);
            attachments.push(AttachmentPreview {
                filename: name.clone(),
                content_type: kind.mime().into(),
                size: data.len(),
                sha256: sha,
                metadata_removed: removed,
                redactions: counts,
                text,
                data_url: kind.is_image().then(|| format!("data:{};base64,{}", kind.mime(), base64::engine::general_purpose::STANDARD.encode(&data))),
            });
            files.push((name, kind.mime().to_string(), data));
        }
        if total > image::MAX_TOTAL {
            bail!("附件總大小超過 {} MiB", image::MAX_TOTAL / 1024 / 1024);
        }
        if crate::source::looks_ce(&draft.product) {
            warnings.push("這是第三方社群軟體：反饋會送到該軟體的作者與維護者，而不是 Pikara 官方團隊。".into());
        }

        let environment = draft.include_environment.then_some(env);
        let mut payload = json!({
            "product": draft.product,
            "board": board_of(&draft.product),
            "visibility": visibility,
            "category": draft.category,
            "title": title.text,
            "body": body.text,
            "environment": environment,
            "website": "",
        });
        // the hash covers the payload, the recipient and every attachment byte
        let mut h = Sha256::new();
        h.update(serde_json::to_vec(&payload)?);
        h.update(serde_json::to_vec(&recipient)?);
        for a in &attachments {
            h.update(format!("\n{}|{}|{}", a.filename, a.content_type, a.sha256));
        }
        let sha256 = hex::encode(h.finalize());
        payload["consent"] = json!({ "content": true, "environment": draft.include_environment, "preview_sha256": sha256 });

        let id = format!("p{}", &sha_hex(format!("{sha256}{:?}", SystemTime::now()).as_bytes())[..16]);
        let preview = Preview {
            id: id.clone(),
            sha256,
            endpoint: self.account.client().map(|c| format!("{}/v1/feedback", c.base())).unwrap_or_else(|_| "（尚未設定 CYW 線上服務）".into()),
            payload,
            redactions,
            attachments,
            warnings,
            recipient,
        };
        let mut p = self.prepared.lock().unwrap();
        p.retain(|_, v| v.created.elapsed().unwrap_or_default() < PREVIEW_TTL);
        p.insert(id, Prepared { preview: preview.clone(), files, created: SystemTime::now() });
        Ok(preview)
    }

    /// Upload exactly what was previewed. `confirmed_sha256` must equal the preview's hash.
    pub async fn submit(&self, preview_id: &str, confirmed_sha256: &str) -> Result<SubmitResult> {
        if !self.account.signed_in() {
            bail!("請先登入 CYW 帳號");
        }
        let prepared = {
            let mut p = self.prepared.lock().unwrap();
            let Some(entry) = p.get(preview_id) else { bail!("預覽已過期，請重新預覽") };
            if entry.preview.sha256 != confirmed_sha256 {
                bail!("確認的內容與預覽不符，未上傳任何資料");
            }
            if entry.created.elapsed().unwrap_or_default() >= PREVIEW_TTL {
                p.remove(preview_id);
                bail!("預覽已過期，請重新預覽");
            }
            p.remove(preview_id).unwrap()
        };
        let c = self.account.client()?;
        let v = match self.account.call(Method::POST, "/v1/feedback", &[], Some(&prepared.preview.payload), false).await {
            Ok(v) => v,
            Err(e) => {
                if e.downcast_ref::<ApiError>().is_some_and(|a| a.code == "external_tracker") {
                    bail!("此軟體不使用 CYW 反饋中心，反饋沒有送出。請改用作者提供的官方回報管道。");
                }
                return Err(e);
            }
        };
        let id = v["feedback"]["id"].as_str().ok_or_else(|| anyhow!("反饋服務回應缺少 id"))?.to_string();
        let mut attachments = Vec::new();
        let mut attachment_errors = Vec::new();
        for (name, mime, data) in prepared.files {
            let token = self.account.access_token().await?.ok_or_else(|| anyhow!("登入已失效"))?;
            match c.upload(&format!("/v1/feedback/{id}/attachments"), &mime, &name, data, &token).await {
                Ok((_, a)) => attachments.push(a["attachment"].clone()),
                Err(e) => attachment_errors.push(format!("{name}：{e:#}")),
            }
        }
        Ok(SubmitResult { feedback: v["feedback"].clone(), server_redactions: v["server_redactions"].as_u64().unwrap_or(0), attachments, attachment_errors })
    }

    /// Discard a preview the user cancelled.
    pub fn discard(&self, preview_id: &str) {
        self.prepared.lock().unwrap().remove(preview_id);
    }

    // ------------------------------------------------------------------ API ----

    /// Generic call for reading and for actions that carry no personal data (votes, comments, status, developer
    /// center, reviews…). Creating feedback, uploads, credentials and consents have their own paths and are refused.
    /// The server decides every permission; `step_up` only attaches a step-up token the user already obtained.
    pub async fn api(&self, method: &str, path: &str, query: &BTreeMap<String, String>, body: Option<Value>, step_up: bool) -> Result<Value> {
        let m = match method {
            "GET" => Method::GET,
            "POST" => Method::POST,
            "PATCH" => Method::PATCH,
            "PUT" => Method::PUT,
            "DELETE" => Method::DELETE,
            _ => bail!("不允許的方法：{method}"),
        };
        client::check_path(path)?;
        if bridge_forbidden(&m, path) {
            bail!("此操作必須經過專用的確認流程");
        }
        let q: Vec<(String, String)> = query.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        let body = body.map(|mut b| {
            // free text the user types later (comments, notes) is redacted too
            for k in ["body", "note", "summary", "reason", "notes"] {
                if let Some(s) = b.get(k).and_then(Value::as_str) {
                    b[k] = Value::String(self.redactor.redact(&clean(s)).text);
                }
            }
            b
        });
        self.account.call(m, path.trim_end_matches('/'), &q, body.as_ref(), step_up).await
    }

    pub async fn attachment(&self, id: &str) -> Result<(String, Vec<u8>)> {
        let t = self.account.access_token().await?.ok_or_else(|| anyhow!("請先登入"))?;
        self.account.client()?.download(&format!("/v1/attachments/{id}"), &t, image::MAX_IMAGE + 1024).await
    }

    pub fn signed_in(&self) -> bool {
        self.account.signed_in()
    }
}

// ------------------------------------------------------------- environment ----

/// Products that can be reported on: every official catalog product, CYW itself, and verified CE software.
pub fn products(core: &Core) -> Vec<String> {
    let mut v = vec![SELF_PRODUCT.to_string()];
    v.extend(core.catalog.iter().map(|p| p.id.clone()));
    v.extend(OFFICIAL_UNLISTED.iter().map(|(id, _)| id.to_string()));
    if let Some(i) = core.ce.read().unwrap().index.as_ref() {
        v.extend(i.software.iter().map(|s| s.id.clone()));
    }
    v
}

/// Software version (installed version of the product, or CYW's own), OS and CPU architecture.
pub fn environment(core: &Core, product: &str) -> Environment {
    let product_version = if product == SELF_PRODUCT { Some(crate::VERSION.to_string()) } else { core.installed_app(product).map(|a| a.current.clone()) };
    Environment {
        product_version,
        cyw_version: crate::VERSION.to_string(),
        os: core.platform.os.clone(),
        os_version: sysinfo::System::long_os_version(),
        arch: core.platform.arch.clone(),
    }
}

/// Recent CYW problems as a text log (offered as an optional attachment; redacted like everything else).
pub fn diagnostics(core: &Core) -> String {
    let mut s = String::new();
    s.push_str(&format!("Create Your World {}\n", crate::VERSION));
    s.push_str(&format!("platform: {} {} (build {}{})\n", core.platform.os, core.platform.arch, core.platform.build_arch, if core.platform.rosetta { ", Rosetta" } else { "" }));
    if let Some(v) = sysinfo::System::long_os_version() {
        s.push_str(&format!("os: {v}\n"));
    }
    s.push_str("\n[installed]\n");
    for a in core.installed.lock().unwrap().apps.values() {
        s.push_str(&format!("{} {}\n", a.product_id, a.current));
    }
    s.push_str("\n[recent download / install errors]\n");
    let mut jobs = core.jobs.list();
    jobs.sort_by_key(|j| std::cmp::Reverse(j.created_at));
    let mut any = false;
    for j in jobs.iter().filter(|j| j.error.is_some()).take(20) {
        any = true;
        s.push_str(&format!("{} {} {:?}: {}\n", j.product_name, j.tag, j.state, j.error.as_deref().unwrap_or_default()));
    }
    if !any {
        s.push_str("(none)\n");
    }
    let su = core.selfupdate.status();
    if let Some(e) = su.error {
        s.push_str(&format!("\n[self-update]\n{e}\n"));
    }
    let problems = core.cli_problems.lock().unwrap();
    if !problems.is_empty() {
        s.push_str("\n[PATH]\n");
        for (k, v) in problems.iter() {
            s.push_str(&format!("{k}: {v}\n"));
        }
    }
    s
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod product_tests {
    use super::*;

    #[test]
    fn only_official_ids_resolve() {
        let dir = crate::testhttp::tmpdir("offid");
        let core = Core::new(crate::paths::Paths::for_test(&dir)).unwrap();
        assert_eq!(official_feedback_product(&core, "runx").unwrap().0, "runX");
        assert_eq!(official_feedback_product(&core, "createyourworld").unwrap().0, "CreateYourWorld");
        assert_eq!(official_feedback_product(&core, "VEYRAENGINE").unwrap().0, "VeyraEngine");
        for bad in ["", "ce:alice/Hello", "studio", "https://evil.example", "../runX", "runX;calc", "runX --x", "Pikara Science Studio", "VeyraEngine2"] {
            assert!(official_feedback_product(&core, bad).is_none(), "{bad}");
        }
        assert_eq!(official_link(&core, "runX").as_deref(), Some("https://github.com/eddiesu9420minecraft-wq/runX/issues"));
        assert!(official_link(&core, "VeyraEngine").is_none(), "no public repo yet");
        let _ = std::fs::remove_dir_all(dir);
    }
}
