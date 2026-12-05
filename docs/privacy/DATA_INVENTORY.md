# CYW 資料盤點（Data Inventory）

> 草稿／待人工審核。本文件是隱私權政策（`legal/*/PRIVACY_POLICY.md`）的事實基礎，所有政策內容必須與本文件一致。
> 本文件依據 2026-11-28 分支 `feature/feedback-center` 的程式碼（commit `af6d4a4` 加上當時工作區中其他人尚未提交的修改）逐項查證。
> 無法從程式碼確認的項目標記為「待人工確認」。程式碼變更後必須重新盤點。

狀態用語：

* **已實作**：程式碼已存在並有測試。
* **實作中**：工作區中有未提交的程式碼（其他工作者正在開發），尚未合併。
* **僅契約**：只寫在 `docs/api/ACCOUNT_CE.md` 或 `docs/feedback/API.md`，程式碼尚未實作。
* **未部署**：後端（Cloudflare Worker + D1 + R2）目前只在本機執行（`wrangler dev` / Miniflare）。`wrangler.toml` 的 `database_id` 是全零佔位值，沒有任何 Cloudflare 資源被建立，所以目前沒有任何使用者資料存在任何伺服器上。

---

## 1. CYW 桌面程式（用戶端）連線的網路主機

所有 HTTP 連線都經過 `pikara_secure::net::secure_client`（`crates/pikara-secure/src/net.rs`）：只允許 HTTPS、TLS ≥ 1.2、主機白名單、不允許內嵌帳密與非預設連接埠，重新導向最多 5 次且每一跳都要在白名單內。DNS 只走 DoH（不使用系統解析器）。

| # | 主機 | 狀態 | 用途 | 送出的資料 | 程式位置 |
|---|---|---|---|---|---|
| 1 | `api.github.com` | 已實作 | 讀取各軟體的 Releases 清單（`/repos/{repo}/releases?per_page=50`） | 一般 HTTPS 請求（使用者 IP 由網路層天然可見）、`User-Agent: CreateYourWorld/<版本>`；若環境變數 `GITHUB_TOKEN` 或 `GH_TOKEN` 存在，會以 `Authorization: Bearer` 附在**這個請求上** | `crates/cyw-core/src/github.rs`、`hub.rs` |
| 2 | `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`、`codeload.github.com` | 已實作 | 下載軟體安裝檔、外掛、CYW 自身更新檔（Release 下載會被 GitHub 導向到 objects / release-assets） | 一般 HTTPS 請求、User-Agent；**不附 Token** | `downloads.rs`、`selfupdate.rs`、`plugins.rs` |
| 3 | `raw.githubusercontent.com` | 已實作 | 讀取 CYW 自我更新清單 `update.json`（`eddiesu9420minecraft-wq/CreateYourWorld/main/update.json`）與外掛索引 | 同上 | `selfupdate.rs` `MANIFEST_URL` |
| 4 | `cloudflare-dns.com`（固定 IP 1.1.1.1、1.0.0.1、2606:4700:4700::1111、::1001） | 已實作 | DNS-over-HTTPS 查詢（優先） | 要解析的主機名稱（只有上列 GitHub 主機及已設定的反饋後端主機）與使用者 IP | `crates/pikara-secure/src/doh.rs` |
| 5 | `dns.google`（固定 IP 8.8.8.8、8.8.4.4、2001:4860:4860::8888、::8844） | 已實作 | DoH 備援（Cloudflare 失敗時） | 同上 | 同上 |
| 6 | 反饋／帳號後端主機（例如未來的 `*.workers.dev` 或自訂網域） | 已實作（用戶端）、**未部署** | 反饋中心、CYW 帳號、開發者中心、CE 索引 | 見第 3 節 | `crates/cyw-core/src/feedback/client.rs` |
| 7 | 系統瀏覽器開啟的頁面 | 已實作 | 「開啟 Release 頁面」只允許 `https://github.com/`；GitHub 登入只開啟 `https://github.com/login/device` | 由使用者的瀏覽器連線，不經 CYW | `src-tauri/src/lib.rs` `open_release_page`、`feedback/mod.rs` |

補充：

* 反饋後端主機只在建置時設定 `CYW_FEEDBACK_API`，或執行時設定環境變數 `PIKARA_CYW_FEEDBACK_API` 才會啟用；目前兩者都沒有正式值，所以**正式版 CYW 目前不會連到任何反饋後端**。只允許 `https://主機`（不含路徑、帳密、連接埠）；本機測試允許 `http://127.0.0.1` / `localhost`。白名單只有那一個主機。
* 前端 WebView 的 CSP 為 `connect-src 'self' ipc: http://ipc.localhost`，介面本身不直接連網；字型隨程式打包（`@fontsource/noto-sans-tc`），不連 Google Fonts。
* **沒有遙測（telemetry）、沒有分析 SDK、沒有當機回報上傳。** 程式碼中找不到任何其他對外連線。
* 實作中：CE 模式會從後端讀取簽章過的 CE 索引（`GET /v1/ce/index`），CE 軟體檔案只從 `https://github.com/<repo>/releases/download/...` 下載（`crates/cyw-core/src/ce.rs`）。
* 實作中：「分享匿名下載次數」設定 `ce_download_stats`，**預設關閉**（`settings.rs`）。開啟後每次 CE 下載送 `POST /v1/ce/stats/download {software_id, version}`，不帶帳號或裝置 ID（`ce.rs`）。
* 由 CYW 安裝並啟動的第三方／官方軟體，各自的連線不在本文件範圍。
* 待人工確認：`secure_client` 沒有呼叫 `no_proxy()`，因此 reqwest 預設會使用系統的 `HTTP(S)_PROXY` 環境變數；若使用者設定了代理伺服器，流量會經過該代理。
* 待人工確認：Windows 上 WebView2 執行環境本身（Microsoft Edge WebView2）可能有其自己的網路行為（例如元件更新），這不是 CYW 程式碼控制的。

### 1.1 `GITHUB_TOKEN` / `GH_TOKEN`

* 只在 `GithubClient::new` 讀取一次，只以 `bearer_auth` 附加在 `api.github.com` 的 Releases 請求上（`github.rs` 第 230 行附近）。下載用的 HTTP client 不帶 Token。
* 重新導向只會到白名單主機；reqwest 在跨主機重新導向時會移除 `Authorization` 標頭（待人工確認：依 reqwest 版本行為）。
* 不寫入任何檔案、不傳給反饋後端。

## 2. 用戶端寫入的本機檔案

資料夾：`data` = 作業系統的 Local App Data 下的 `com.pikara.cyw`（Windows：`%LOCALAPPDATA%\com.pikara.cyw`）；`cache` = 作業系統快取資料夾下的 `com.pikara.cyw`（Windows 上與 data 相同時改用 `data\cache`）。測試可用 `PIKARA_CYW_DATA_DIR` 改到隔離資料夾。所有檔案都只存在使用者自己的電腦上，CYW 不會上傳它們（使用者在反饋中心勾選「附上診斷資訊」時除外，見 3.3）。

| 檔案 | 內容 | 是否含個人資料 | 保存 | 程式位置 |
|---|---|---|---|---|
| `data/settings.json` | 下載並行數、保留舊版數、頻道、更新模式、動畫、（實作中）`mode`、`ce_download_stats` | 否 | 直到使用者刪除 | `settings.rs`、`paths.rs` |
| `data/installed.json` | 已安裝軟體 ID、版本、安裝路徑 | 安裝路徑可能含 Windows 使用者名稱 | 同上 | `paths.rs`、`install.rs` |
| `data/downloads.json` | 下載工作紀錄（產品、版本、狀態、錯誤訊息） | 錯誤訊息可能含路徑 | 同上 | `downloads.rs` |
| `data/cli-jobs/<pid>.json` | CLI 執行中的工作狀態 | 否 | 暫時 | `hub.rs` |
| `data/plugins.json`、`data/plugins/<軟體>/enabled.json` | 外掛資料庫與啟用清單 | 否 | 直到刪除 | `plugins.rs` |
| `cache/github/<owner>__<repo>.json` | GitHub Releases API 回應快取 | 否（公開資料） | 直到「清除快取」或刪除 | `github.rs` |
| `data/update-state.json` | 自我更新狀態 | 否 | 直到刪除 | `selfupdate.rs` |
| `data/self-update/<版本>/…`、`apply-plan.json`、`cyw-update-helper-*.exe` | 暫存的更新檔與套用計畫 | 路徑 | 更新流程使用 | `selfupdate.rs` |
| `data/self-update/helper.log` | 更新輔助程式日誌（時間戳 + 訊息） | 可能含路徑 | 只附加，不自動清除（待人工確認是否需要輪替） | `selfupdate.rs` |
| `data/feedback/session.bin` | 反饋後端的 session（後端網址、session token、到期時間、使用者 login/role/avatar） | 是（登入憑證） | 到期（30 天）或登出時刪除 | `feedback/store.rs` |
| `data/.state.lock`、`data/locks/*.lock` | 檔案鎖 | 否 | 暫時 | `lock.rs` |
| `data/bin/`（PATH 安裝選項） | CLI 啟動器 | 否 | 直到移除 | `cli_path.rs` |
| `data/downloads/`、`data/apps/`、`data/runtimes/` | 下載的檔案、已安裝的軟體 | 否 | 依「保留舊版數」設定 | `paths.rs` |
| （實作中）`data/ce/index.json`、`data/ce/state.json` | 已驗證的 CE 索引與序號（防回滾） | 否 | 直到刪除 | `ce.rs` |

`session.bin` 保護方式：Windows 用 DPAPI（`CryptProtectData`，綁定目前 Windows 使用者）加密；macOS / Linux **不加密**，只以權限 0600 寫入（僅擁有者可讀）。GitHub 的使用者 Token 從不進入用戶端。

其他系統變更：

* PATH 安裝選項（使用者選擇才會做）：Windows 寫入 `HKCU\Environment\Path`（僅目前使用者）；macOS / Linux 在 `~/.local/bin` 建立符號連結（`cli_path.rs`）。
* 待人工確認：Tauri / WebView2 會在 data 資料夾下建立自己的瀏覽器資料（例如 `EBWebView`），內容由 WebView2 管理。
* `*.log` 與 `.tmp/` 是開發者本機測試產物，已列入 `.gitignore`。

## 3. 後端（Cloudflare Worker + D1 + R2，未部署）

### 3.1 目前已實作的資料表（`services/feedback/migrations/0001_init.sql`）

目前的實作以 **GitHub 登入**（OAuth device flow）識別使用者。`ACCOUNT_CE.md` 的 Email 帳號系統**尚未實作**（見 3.2）。

| 資料表 | 欄位（個人資料以粗體標示） | 用途 | 保存（依程式碼） |
|---|---|---|---|
| `users` | id、**github_id**、**login**、login_lc、**avatar_url**、**github_created_at**、created_at、updated_at | 識別反饋作者；帳號年齡用於防濫用（新帳號每日 1 則） | 程式碼中沒有刪除流程：**無限期**（待人工確認：需實作刪除） |
| `sessions` | token_hash（SHA-256）、user_id、created_at、expires_at | 登入狀態 | 30 天到期；過期列只在該使用者下次登入時刪除（`auth.ts`），否則殘留 |
| `service_tokens` | id、name、role、token_hash、created_by、created_at、revoked_at | AI agent / CYWS 服務憑證 | 撤銷後保留列 |
| `roles` | **login_lc**、role、granted_by、granted_at | 權限 | 無限期 |
| `bans` | **login_lc**、**reason**、banned_by、created_at | 停權 | 解除時刪除 |
| `feedback` | id、number、product、category、title、**body**（雙重遮蔽後）、body_hash、**environment**（僅同意時：產品版本、CYW 版本、OS、OS 版本、架構）、consent（JSON：content、environment、preview_sha256）、author_id、status、resolution、votes、comments、assignee_id、labels、duplicate_of、fixed_in、github_repo/number/url、時間 | 反饋本體 | 無限期（沒有刪除 API） |
| `comments` | feedback_id、author_id、**body**、official、source、**github_author**、github_comment_id、hidden、created_at | 留言（含從 GitHub Issue 同步的留言） | 無限期；維護者可隱藏（軟刪除） |
| `votes` | feedback_id、user_id、created_at | 投票 | 取消投票時刪除 |
| `attachments` | feedback_id、uploader_id、**filename**、content_type、size、r2_key、created_at；檔案本體在 **R2** | 截圖與日誌 | 無限期（沒有刪除 API） |
| `events` | feedback_id、kind、actor_id、from/to、note | 狀態變更紀錄 | 無限期 |
| `subscriptions` | feedback_id、user_id | 通知訂閱 | 取消訂閱時刪除 |
| `notifications` | user_id、feedback_id、kind、title、body、created_at、read_at | 站內通知 | 無限期（列表只回傳最新 200 則） |
| `tasks`、`task_analysis`、`task_prs` | 由反饋轉成的開發工作、分析摘要、PR 連結 | CYWS / 開發流程 | 無限期 |
| `rate_limits` | key（`<bucket>:<window>:<主體>`）、window_start、count | 限流；另有 `spam:user:<id>` 垃圾訊息計數 | **列不會被刪除**：同一 key 在下一個時間窗被覆寫重用，但不會清除；`spam:` 計數永久累加 |
| `webhook_deliveries` | id（X-GitHub-Delivery）、event、received_at | 防重複處理 | 無限期 |

**IP 處理（已實作版本）**：Worker 讀取 `CF-Connecting-IP`，計算 `SHA-256("cyw-feedback-ip:" + IP)` 取前 32 個十六進位字元，作為匿名讀取與登入端點的限流主體（`services/feedback/src/index.ts`）。原始 IP **不寫入資料庫**。但這個雜湊**沒有密鑰、不會每日輪替**，因此 IPv4 位址可被暴力還原；而且限流列不會刪除。這**不符合** `ACCOUNT_CE.md` 的設計（每日輪替的 HMAC、≤ 48 小時刪除）。→ 待人工確認：上線前必須改成契約版本，隱私權政策以契約版本撰寫並註明「上線前提」。

**日誌**：Worker 只在錯誤時 `console.error` 錯誤類別或訊息，不記錄請求內容或 IP（`index.ts`、`model.ts`、`handlers/feedback.ts`）。待人工確認：Cloudflare 平台本身的請求日誌（Workers Logs / Logpush、Analytics）是否開啟及保存期間，取決於部署時的帳號設定。

**公開範圍**：反饋的標題、內文、分類、狀態、作者 login 與頭像、留言，**任何人（含未登入）都可讀取**。環境資訊與附件只有作者及 developer 以上角色可讀。

**同步到 GitHub**：developer 以上角色可把反饋建立為產品 repo 的 **公開 GitHub Issue**（標題、遮蔽後內文、使用者同意提供的環境資訊；不含附件）；之後的 CYW 留言會以 `**<login>** (CYW): …` 鏡像到該 Issue（`services/feedback/src/github.ts`、`handlers/github.ts`）。GitHub Issue 上的留言也會同步回 CYW（含 GitHub 使用者名稱）。

**後端對外連線**：`github.com/login/device/code`、`github.com/login/oauth/access_token`、`api.github.com/user`（登入，GitHub 使用者 Token 只用一次即丟棄、不儲存）、`api.github.com`（Issue 同步，使用伺服器端 secret `GITHUB_TOKEN`）。

### 3.2 契約中但尚未實作（`docs/api/ACCOUNT_CE.md`）

政策草稿以這些為「規劃中」描述，實作後必須重新查證：

* **CYW 帳號**：user_id（ULID）、**email**（正規化、唯一）、email_verified、**Argon2id 密碼雜湊**（m=19 MiB, t=2, p=1）、**暱稱**、bio、avatar_url、homepage、2FA（TOTP secret、recovery codes）、roles、badges、created_at。
* **devices**：每個 refresh-token 家族一列：裝置名稱、平台、建立時間、最後使用時間；**不存 IP**。access token 15 分鐘、refresh token 30 天、皆只存 SHA-256。
* **同意紀錄（consents）**：doc、version、sha256、scope、language、時間。伺服器拒絕不在 manifest 中的版本。
* **限流**：主體為 user_id、`ip_h` = HMAC-SHA256(IP, `IP_HASH_SECRET` + UTC 日期)（每日輪替，原始 IP 不存不記錄）、device_id、動作；限流列在時間窗後刪除（≤ 48 小時，排程清理）。各 bucket 見 ACCOUNT_CE.md 第 3 節。
* **人機驗證**：Cloudflare Turnstile，只存 `passed=true`（不存 token），10 分鐘到期、單次使用。Turnstile 頁面由使用者的系統瀏覽器開啟。
* **稽核日誌（audit_log）**：每個管理動作，雜湊鏈（`hash = SHA-256(prev_hash || canonical_json(entry))`）。保存期間：待人工確認。
* **Email**：寄送服務 **Resend**（已選定，尚未設定帳號）；寄送內容：驗證信、重設密碼、「有人嘗試用你的信箱註冊」通知。Resend 收到收件地址與信件內容。資料所在地區：待人工確認。
* **開發者中心**：namespace、顯示名稱、公鑰、軟體資料、成員、提交與審核紀錄；GitHub repo 所有權驗證（使用一次性 GitHub Token 呼叫 `GET /repos/:repo`）。
* **匿名下載統計**：每日計數；去重鍵 `HMAC(ip_h, software, day)` 保存 ≤ 48 小時。
* **匯出／刪除**：`GET /v1/account/export`（JSON）、`POST /v1/account/delete`（刪除個資，作者內容保留為「已刪除的使用者」；唯一擁有者需先移交 CE 軟體）。
* **GitHub**：只作為原始碼託管、公開發佈與選用的登入／所有權證明；**帳號資料不存放在 GitHub**。

## 4. 保存期限總表

| 資料 | 契約／目標 | 目前程式碼 |
|---|---|---|
| 限流列（含 IP 雜湊） | ≤ 48 小時後刪除 | 不刪除（待修正） |
| IP 雜湊 | 每日輪替 HMAC | 固定、無密鑰 SHA-256（待修正） |
| 下載統計去重鍵 | ≤ 48 小時 | 未實作 |
| access / refresh token | 15 分鐘 / 30 天 | session 30 天（過期列殘留至下次登入） |
| 人機驗證結果 | 10 分鐘 | 未實作 |
| 帳號、反饋、留言、附件、通知、稽核日誌 | 待人工確認（Owner 決定） | 無限期，無刪除流程 |
| 資料庫備份 | 待人工確認（見 `BACKUP_AND_ENVIRONMENTS.md`） | 未建立 |
| 本機檔案 | 使用者自行刪除 | 同左 |

## 5. 接收者與跨境傳輸

| 接收者 | 何時 | 收到什麼 | 地點 |
|---|---|---|---|
| GitHub, Inc.（美國；Microsoft 子公司） | 每次瀏覽目錄、下載、更新；選用 GitHub 登入；反饋同步為 Issue | IP、User-Agent、請求的 repo；選用 Token；同步的反饋內容（公開） | 美國及 GitHub 的全球節點（待人工確認） |
| Cloudflare, Inc.（美國） | DoH 查詢（目前已實作）；後端託管（規劃中，未部署）；Turnstile（規劃中） | DoH：查詢的主機名與 IP；託管：後端所有資料 | 全球邊緣網路；D1/R2 地區待部署時選定（待人工確認） |
| Google LLC（美國） | DoH 備援 | 查詢的主機名與 IP | 全球（待人工確認） |
| Resend（美國，待人工確認） | 寄送帳號 Email（規劃中） | Email 地址、信件內容 | 待人工確認 |
| Pikara 官方維護者 / developer 角色 | 處理反饋 | 反饋、環境資訊、附件 | — |
| CE 軟體的擁有者／維護者 | 使用者回報 CE 軟體問題（規劃中） | 該軟體看板的反饋；安全回報只給該軟體擁有者／維護者 | 依其所在地 |
| 所有人（公開） | 反饋與留言預設公開 | 標題、內文、作者暱稱或 GitHub login、頭像 | 網際網路 |
| AI agent / CYWS 服務憑證 | 由反饋轉成的任務 | 反饋標題、內文、同意的環境資訊（標記為不可信任資料） | 待人工確認（取決於 agent 執行位置） |

## 6. 無法確認的項目（待人工確認）

1. 營運主體（個人或公司）名稱、地址、聯絡方式、隱私權聯絡窗口。
2. 正式部署地區（D1 / R2 location hint、jurisdiction）、Cloudflare 帳號的日誌與 Analytics 設定、保存期。
3. Resend 帳號地區、資料保存期與 DPA。
4. 帳號、反饋、附件、稽核日誌、備份的保存期限。
5. 目前實作的 IP 雜湊與限流列刪除是否會在上線前改為契約版本（必須改）。
6. reqwest 系統代理行為、跨主機重新導向移除 Authorization 的版本行為。
7. WebView2 本身的網路與本機資料行為。
8. `helper.log` 是否需要大小限制或輪替。
9. macOS / Linux 的 `session.bin` 未加密（僅 0600），是否改用系統鑰匙圈。
10. 是否有未成年使用者及其年齡門檻（台灣民法、GDPR 第 8 條、COPPA 等，由 Owner 評估）。
