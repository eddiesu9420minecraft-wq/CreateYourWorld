# Security Policy / 安全政策 / 安全政策

> **草稿／待人工審核 · 草稿／待人工审核 · DRAFT — pending human review (0.1.0-draft)**
> 本文件不是法律意見，尚未生效；僅在 Owner 人工確認後生效，建議先經律師審閱。
> 本文件不是法律意见，尚未生效；仅在 Owner 人工确认后生效，建议先经律师审阅。
> This is not legal advice and is not in effect until the Owner approves it, ideally after review by a lawyer.
>
> This file is the **single canonical security policy** for Create Your World (CYW), CYW-CE, CYWS and their online
> services. `legal/zh-TW/SECURITY.md`, `legal/zh-CN/SECURITY.md` and `legal/en/SECURITY.md` only point here.

---

## 繁體中文

### 1. 適用範圍
CYW 桌面程式（含 CLI `cyw`）、Pikara Secure Network（`crates/pikara-secure`）、反饋中心與 CYW 帳號後端（`services/feedback`，目前**尚未部署**，只在本機執行）、本 repo 的發佈流程與簽章。第三方（CE）軟體的漏洞請回報給該軟體的開發者；若涉及 CYW 本身的信任機制（簽章、索引、下載驗證），也請回報給我們。

### 2. 如何私下回報漏洞
* **請勿**在公開 Issue、反饋中心的公開反饋、Discussions 或社群發表未修補的漏洞細節。
* 請使用 GitHub 的私密漏洞回報：本 repo 的 **Security → Report a vulnerability**。（待人工確認：Owner 需在 repo 設定中啟用 Private vulnerability reporting。）
* 其他私密聯絡管道：【待填寫：安全聯絡信箱或表單】（尚未設立，請勿猜測或寄到其他位址）。
* 反饋中心上線後，可選擇「安全回報」可見範圍：只有回報者與該看板的擁有者／維護者看得到（規劃中，見 `docs/api/ACCOUNT_CE.md`）。
* 請提供：受影響版本、重現步驟、影響評估。**請勿附上真實密碼、Token 或他人的個人資料。**

### 3. 我們的處理方式（目標，非保證）
* 確認收到：【待填寫：天數】內。
* 初步評估與嚴重度：【待填寫：天數】內。
* 修補後發佈新版本並在 Release Notes 註明；回報者同意時列名致謝。
* 目前沒有漏洞獎金計畫。
* 善意的安全研究：只要不存取或破壞他人資料、不影響服務可用性、不進行社交工程、在修補前保密，我們不會對其採取法律行動（待人工確認：Owner 確認此安全港聲明的範圍）。

### 4. 安全事件（含個人資料外洩）處理
1. 隔離：撤銷受影響的憑證（GitHub Actions secrets、Cloudflare API Token、`IP_HASH_SECRET`、Resend API key、簽章金鑰）、停用受影響的端點。
2. 評估：受影響的資料類別、人數、期間。
3. 通知：依台灣《個人資料保護法》第 12 條，在查明後以適當方式通知受影響的當事人；其他地區法律（例如 GDPR 72 小時通報）由 Owner 評估。
4. 修補與事後檢討，並更新 `docs/privacy/DATA_INVENTORY.md`。

### 5. 簽章金鑰與機密
* Pikara minisign 私鑰只存在 `%USERPROFILE%\.pikara\signing\` 與 GitHub Actions secrets，**絕不進入 git**。
* 若私鑰外洩：立即在 GitHub Actions secrets 中更換、輪替金鑰、發佈新版公鑰、撤回受影響的 Release，並公告。

### 6. 機密掃描（Secret scanning）
* CI：`.github/workflows/secret-scan.yml` 在每次 push / PR 以 gitleaks 掃描完整 git 歷史（設定：`.gitleaks.toml`）。
* 提交前（選用）：`node tools/hooks/install.mjs` 安裝 `tools/hooks/pre-commit`，會執行 `gitleaks` 掃描暫存區；未安裝 gitleaks 時會阻擋提交並說明安裝方式（`winget install --id Gitleaks.Gitleaks -e`）。移除：`node tools/hooks/install.mjs --uninstall`。
* 沒有 gitleaks 時的備援掃描（較弱）：`node tools/hooks/scan-history.mjs`（完整歷史）或 `--staged`。
* 禁止提交的內容見 `docs/privacy/BACKUP_AND_ENVIRONMENTS.md`。

## 简体中文

### 1. 适用范围
CYW 桌面程序（含 CLI `cyw`）、Pikara Secure Network（`crates/pikara-secure`）、反馈中心与 CYW 账号后端（`services/feedback`，目前**尚未部署**，只在本机运行）、本 repo 的发布流程与签名。第三方（CE）软件的漏洞请报告给该软件的开发者；若涉及 CYW 本身的信任机制（签名、索引、下载验证），也请报告给我们。

### 2. 如何私下报告漏洞
* **请勿**在公开 Issue、反馈中心的公开反馈、Discussions 或社区发布未修补的漏洞细节。
* 请使用 GitHub 的私密漏洞报告：本 repo 的 **Security → Report a vulnerability**。（待人工确认：Owner 需在 repo 设置中启用 Private vulnerability reporting。）
* 其他私密联系渠道：【待填写：安全联系邮箱或表单】（尚未设立，请勿猜测或发送到其他地址）。
* 反馈中心上线后，可选择“安全报告”可见范围：只有报告者与该看板的所有者／维护者可见（规划中，见 `docs/api/ACCOUNT_CE.md`）。
* 请提供：受影响版本、复现步骤、影响评估。**请勿附上真实密码、Token 或他人的个人信息。**

### 3. 我们的处理方式（目标，非保证）
* 确认收到：【待填写：天数】内。
* 初步评估与严重程度：【待填写：天数】内。
* 修补后发布新版本并在 Release Notes 注明；经报告者同意后列名致谢。
* 目前没有漏洞奖金计划。
* 善意的安全研究：只要不访问或破坏他人数据、不影响服务可用性、不进行社会工程、在修补前保密，我们不会对其采取法律行动（待人工确认：Owner 确认此安全港声明的范围）。

### 4. 安全事件（含个人信息泄露）处理
1. 隔离：撤销受影响的凭证（GitHub Actions secrets、Cloudflare API Token、`IP_HASH_SECRET`、Resend API key、签名密钥）、停用受影响的端点。
2. 评估：受影响的数据类别、人数、期间。
3. 通知：依台湾《个人资料保护法》第 12 条，在查明后以适当方式通知受影响的当事人；其他地区法律（例如 GDPR 72 小时通报、中国大陆《个人信息保护法》第 57 条）由 Owner 评估。
4. 修补与事后复盘，并更新 `docs/privacy/DATA_INVENTORY.md`。

### 5. 签名密钥与机密
* Pikara minisign 私钥只存在 `%USERPROFILE%\.pikara\signing\` 与 GitHub Actions secrets，**绝不进入 git**。
* 若私钥泄露：立即在 GitHub Actions secrets 中更换、轮换密钥、发布新版公钥、撤回受影响的 Release，并公告。

### 6. 机密扫描（Secret scanning）
* CI：`.github/workflows/secret-scan.yml` 在每次 push / PR 用 gitleaks 扫描完整 git 历史（配置：`.gitleaks.toml`）。
* 提交前（可选）：`node tools/hooks/install.mjs` 安装 `tools/hooks/pre-commit`，会运行 `gitleaks` 扫描暂存区；未安装 gitleaks 时会阻止提交并说明安装方法。移除：`node tools/hooks/install.mjs --uninstall`。
* 没有 gitleaks 时的备用扫描（较弱）：`node tools/hooks/scan-history.mjs`（完整历史）或 `--staged`。
* 禁止提交的内容见 `docs/privacy/BACKUP_AND_ENVIRONMENTS.md`。

## English

### 1. Scope
The CYW desktop app (including the `cyw` CLI), Pikara Secure Network (`crates/pikara-secure`), the Feedback Center and
CYW Account backend (`services/feedback`, currently **not deployed**, local only), and this repository's release and
signing pipeline. Vulnerabilities in third-party (CE) software should go to that software's developer; anything that
affects CYW's own trust chain (signatures, the CE index, download verification) should also come to us.

### 2. How to report privately
* **Do not** disclose unpatched vulnerabilities in public issues, public Feedback Center posts, Discussions or social media.
* Use GitHub private vulnerability reporting: **Security → Report a vulnerability** on this repository.
  (待人工確認: the Owner must enable Private vulnerability reporting in the repository settings.)
* Other private channel: 【待填寫：security contact address or form】 (not set up yet; do not guess an address).
* Once the Feedback Center is live, a report can use the "security" visibility: only the reporter and that board's
  owners/maintainers can read it (planned, see `docs/api/ACCOUNT_CE.md`).
* Include affected versions, reproduction steps and impact. **Never include real passwords, tokens or other people's personal data.**

### 3. How we handle reports (targets, not guarantees)
* Acknowledgement within 【待填寫：days】.
* Initial assessment and severity within 【待填寫：days】.
* Fixed in a new release, noted in the release notes; reporters are credited if they wish.
* There is no bug bounty.
* Good-faith research: if you do not access or damage other people's data, do not degrade the service, do not use
  social engineering and keep the issue confidential until fixed, we will not pursue legal action
  (待人工確認: the Owner confirms the scope of this safe-harbour statement).

### 4. Security incidents (including personal-data breaches)
1. Contain: revoke affected credentials (GitHub Actions secrets, Cloudflare API tokens, `IP_HASH_SECRET`, the Resend
   API key, signing keys) and disable affected endpoints.
2. Assess: data categories, number of people and time span affected.
3. Notify: under Article 12 of Taiwan's Personal Data Protection Act, notify affected people by appropriate means once
   the facts are established. Other regimes (e.g. the GDPR 72-hour notification) are 由 Owner 評估.
4. Fix, run a post-incident review and update `docs/privacy/DATA_INVENTORY.md`.

### 5. Signing keys and secrets
* The Pikara minisign private key lives only in `%USERPROFILE%\.pikara\signing\` and in GitHub Actions secrets. It is
  **never committed**.
* If it leaks: replace it in GitHub Actions secrets, rotate the key, publish the new public key in a release, withdraw
  affected releases and announce it.

### 6. Secret scanning
* CI: `.github/workflows/secret-scan.yml` runs gitleaks over the full git history on every push and pull request
  (config: `.gitleaks.toml`).
* Pre-commit (opt-in): `node tools/hooks/install.mjs` installs `tools/hooks/pre-commit`, which runs gitleaks on the
  staged changes. Without gitleaks the commit is blocked with install instructions
  (`winget install --id Gitleaks.Gitleaks -e`, `brew install gitleaks`). Remove it with
  `node tools/hooks/install.mjs --uninstall`.
* Weaker fallback without gitleaks: `node tools/hooks/scan-history.mjs` (full history) or `--staged`.
* What must never be committed: `docs/privacy/BACKUP_AND_ENVIRONMENTS.md`.
