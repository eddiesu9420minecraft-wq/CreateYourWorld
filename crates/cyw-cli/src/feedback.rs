//! `cyw feedback <ProductId>`: report a problem with an official product.
//!
//! * With a desktop and an installed CYW window next to `cyw`: opens it (`--open-feedback <id>`; a running CYW is
//!   focused instead of starting twice).
//! * Otherwise (`--terminal`, SSH, headless): the same preview-and-consent flow as the app, in the terminal.
//!   Consent to upload is a typed `SEND` on an interactive terminal; `--yes` never gives it. Without the online
//!   service or a signed-in account nothing is sent, and the official link (if the product has one) is printed.
//! The product id is resolved against compiled-in official products only; it is never used as a URL or command.

use crate::{code, Out};
use cyw_core::account::{Account, LoginResult};
use cyw_core::feedback::{self, Draft, Feedback};
use cyw_core::hub::SharedCore;
use serde_json::{json, Value};
use std::io::{BufRead, IsTerminal, Write};
use std::sync::Arc;

const CATEGORIES: &[(&str, &str)] = &[("bug", "Bug 回報"), ("feature", "功能建議"), ("performance", "效能問題"), ("compatibility", "相容性問題"), ("general", "一般反饋")];

fn gui_path() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let p = dir.join(format!("create-your-world{}", std::env::consts::EXE_SUFFIX));
    p.is_file().then_some(p)
}

fn has_desktop() -> bool {
    if cfg!(target_os = "linux") {
        std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some()
    } else {
        std::env::var_os("SSH_CONNECTION").is_none()
    }
}

fn not_sent(out: &Out, core: &SharedCore, id: &str, why: &str) -> anyhow::Result<(i32, Value)> {
    out.warn(&format!("{why}：沒有送出任何資料。"));
    let link = feedback::official_link(core, id);
    match &link {
        Some(l) => out.print(&format!("可改用官方回報頁面：{l}")),
        None => out.print("此產品目前沒有公開的回報頁面；請在 Create Your World 視窗中回報。"),
    }
    Ok((code::OK, json!({"product": id, "sent": false, "reason": why, "link": link})))
}

fn ask(prompt: &str) -> anyhow::Result<String> {
    eprint!("{prompt}");
    std::io::stderr().flush()?;
    let mut s = String::new();
    std::io::stdin().lock().read_line(&mut s)?;
    Ok(s.trim_end_matches(['\r', '\n']).to_string())
}

fn ask_multiline(prompt: &str) -> anyhow::Result<String> {
    eprintln!("{prompt}（單獨一行輸入 . 結束）");
    let mut lines = vec![];
    for l in std::io::stdin().lock().lines() {
        let l = l?;
        if l.trim() == "." {
            break;
        }
        lines.push(l);
    }
    Ok(lines.join("\n"))
}

fn yes(prompt: &str) -> anyhow::Result<bool> {
    Ok(matches!(ask(&format!("{prompt} [y/N] "))?.trim().to_ascii_lowercase().as_str(), "y" | "yes"))
}

pub async fn run(core: &SharedCore, out: &Out, product: &str, terminal: bool) -> anyhow::Result<(i32, Value)> {
    let Some((id, name)) = feedback::official_feedback_product(core, product) else {
        out.error(&format!("「{product}」不是官方產品 ID（例如 CreateYourWorld、PikaraScienceStudio、runX）"));
        return Ok((code::NOT_FOUND, json!({"error": "unknown_product"})));
    };

    if !terminal && has_desktop() {
        if let Some(gui) = gui_path() {
            std::process::Command::new(&gui).args(["--open-feedback", &id]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn()?;
            out.ok(&format!("已在 Create Your World 開啟 {name} 的反饋頁面（上傳前會先預覽並確認）"));
            return Ok((code::OK, json!({"product": id, "opened": "gui"})));
        }
    }

    // ---- terminal flow ----
    if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
        out.error("上傳反饋需要在互動式終端機中確認（無法以 --yes 或管線代替）");
        let (_, v) = not_sent(out, core, &id, "不是互動式終端機")?;
        return Ok((code::USAGE, v));
    }
    let acct = Arc::new(Account::new(feedback::client::configured_base(), core.resolver.clone()));
    if !acct.status().configured {
        return not_sent(out, core, &id, "CYW 線上服務尚未設定");
    }
    if !acct.signed_in() {
        out.print("回報需要 CYW 帳號（只用於線上服務；安裝與執行軟體不需要帳號）。");
        if !yes("現在以 Email 登入？")? {
            return not_sent(out, core, &id, "未登入");
        }
        let email = ask("Email：")?;
        let pw = rpassword_fallback("密碼（不會顯示在畫面上，也不會儲存）：")?;
        match acct.login(&email, &pw, None).await? {
            LoginResult::SignedIn { .. } => {}
            LoginResult::MfaRequired => {
                let c = ask("雙因素驗證碼：")?;
                acct.login_2fa(Some(c.trim()), None).await?;
            }
        }
    }
    let fb = Feedback::new(acct.clone());
    let recipient = match fb.recipient(&id).await? {
        Ok(r) => r,
        Err(x) => {
            out.print(&format!("{name} 不使用 CYW 反饋中心：{}", x.url.clone().unwrap_or_else(|| "（未提供網址）".into())));
            return Ok((code::OK, json!({"product": id, "sent": false, "external": x.url})));
        }
    };

    eprintln!("\n回報 {name}，收件者：{}（{}）", recipient.label, recipient.visibility_note);
    for (i, (_, label)) in CATEGORIES.iter().enumerate() {
        eprintln!("  {}. {label}", i + 1);
    }
    let cat = ask("類別 [1]：")?.trim().parse::<usize>().ok().filter(|n| (1..=CATEGORIES.len()).contains(n)).unwrap_or(1);
    let security = cat == 1 && yes("這是安全漏洞嗎？（只有你與官方維護者看得到）")?;
    let title = ask("標題：")?;
    let body = ask_multiline("內容")?;
    let include_environment = yes("附上軟體版本、作業系統與 CPU 架構？")?;
    let include_diagnostics = yes("附上 CYW 診斷日誌（最近的下載／安裝錯誤，自動遮蔽）？")?;
    let draft = Draft {
        product: id.clone(),
        category: CATEGORIES[cat - 1].0.into(),
        title,
        body,
        include_environment,
        include_diagnostics,
        attachments: vec![],
        visibility: Some(if security { "security" } else { "public" }.into()),
    };
    let env = feedback::environment(core, &id);
    let diag = include_diagnostics.then(|| feedback::diagnostics(core));
    let preview = fb.prepare(&draft, &feedback::products(core), env, diag, Some(recipient.clone()))?;

    // the exact upload, before any consent
    eprintln!("\n──────── 將上傳的內容（已自動遮蔽）────────");
    eprintln!("目的地：{}", preview.endpoint);
    eprintln!("收件者：{}　成員：{}　{}", recipient.label, recipient.members.join("、"), recipient.visibility_note);
    if !preview.redactions.is_empty() {
        eprintln!("已遮蔽：{}", preview.redactions.iter().map(|(k, n)| format!("{k}×{n}")).collect::<Vec<_>>().join("、"));
    }
    eprintln!("{}", serde_json::to_string_pretty(&preview.payload)?);
    for a in &preview.attachments {
        eprintln!("\n附件 {}（{}，{} bytes）：\n{}", a.filename, a.content_type, a.size, a.text.as_deref().unwrap_or("(binary)"));
    }
    for w in &preview.warnings {
        eprintln!("注意：{w}");
    }
    eprintln!("────────────────────────────────────────");
    let confirm = ask(&format!("確認上傳並交給「{}」？請輸入 SEND（其他任何輸入都會取消）：", recipient.label))?;
    if confirm.trim() != "SEND" {
        fb.discard(&preview.id);
        out.warn("已取消，沒有送出任何資料。");
        return Ok((code::OK, json!({"product": id, "sent": false, "reason": "cancelled"})));
    }
    let r = fb.submit(&preview.id, &preview.sha256).await?;
    out.ok(&format!("已送出反饋 #{} 給 {}", r.feedback["number"], recipient.label));
    for e in &r.attachment_errors {
        out.warn(&format!("附件未上傳：{e}"));
    }
    Ok((code::OK, json!({"product": id, "sent": true, "feedback": r.feedback, "attachmentErrors": r.attachment_errors})))
}

/// Read a password without echo where the platform allows it; otherwise refuse rather than echo it.
fn rpassword_fallback(prompt: &str) -> anyhow::Result<String> {
    eprint!("{prompt}");
    std::io::stderr().flush()?;
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::{GetConsoleMode, GetStdHandle, SetConsoleMode, ENABLE_ECHO_INPUT, STD_INPUT_HANDLE};
        // SAFETY: plain console mode calls on this process's stdin handle; the mode is restored below.
        unsafe {
            let h = GetStdHandle(STD_INPUT_HANDLE);
            let mut mode = 0u32;
            if GetConsoleMode(h, &mut mode) == 0 {
                anyhow::bail!("無法關閉輸入回顯，為了避免密碼顯示在畫面上，已取消");
            }
            SetConsoleMode(h, mode & !ENABLE_ECHO_INPUT);
            let mut s = String::new();
            let r = std::io::stdin().lock().read_line(&mut s);
            SetConsoleMode(h, mode);
            eprintln!();
            r?;
            Ok(s.trim_end_matches(['\r', '\n']).to_string())
        }
    }
    #[cfg(unix)]
    {
        let status = std::process::Command::new("stty").arg("-echo").stdin(std::process::Stdio::inherit()).status();
        if !status.is_ok_and(|s| s.success()) {
            anyhow::bail!("無法關閉輸入回顯，為了避免密碼顯示在畫面上，已取消");
        }
        let mut s = String::new();
        let r = std::io::stdin().lock().read_line(&mut s);
        let _ = std::process::Command::new("stty").arg("echo").stdin(std::process::Stdio::inherit()).status();
        eprintln!();
        r?;
        Ok(s.trim_end_matches(['\r', '\n']).to_string())
    }
}
