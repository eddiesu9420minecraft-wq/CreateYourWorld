# 備份、環境隔離與 GitHub 禁止事項

> 草稿／待人工審核。後端（Cloudflare Worker + D1 + R2）目前**尚未部署**，以下是部署後由 Owner 親自執行的程序，
> 不是已經在運作的機制。所有指令都需要 Owner 自己的 Cloudflare 登入；AI 與 CI 不持有正式環境憑證。
> 標記「待人工確認」的項目必須在上線前由 Owner 決定。

## 1. GitHub 禁止事項（公開及私人倉庫皆適用）

下列內容**不得**提交、上傳、貼在 Issue / PR / Discussion / Actions 日誌或 artifact：

1. 使用者帳號資料庫（D1 匯出、`.wrangler/state/` 內的本機 D1 / R2 資料、任何 `*.sqlite` / `*.db`）。
2. 真實電子郵件清單。
3. 密碼及密碼雜湊（含 Argon2id PHC 字串）。
4. Session Token、access / refresh token、裝置登入碼、2FA secret、recovery codes。
5. API Secret：`GITHUB_TOKEN`、`GITHUB_WEBHOOK_SECRET`、`IP_HASH_SECRET`、Resend API key、Turnstile secret、Cloudflare API Token。
6. 私人金鑰：Pikara minisign 私鑰（只在 `%USERPROFILE%\.pikara\signing\` 與 GitHub Actions secrets）、CE root key、TLS 私鑰、SSH 金鑰。
7. 資料庫備份（不論是否加密，都不放在 GitHub；加密備份放在第 3 節的私人空間）。
8. 私密反饋紀錄（安全回報、附件、環境資訊）。
9. 使用者隱私資料（IP、裝置資訊、日誌、截圖）。
10. 包含真實使用者資料的測試檔案。測試只能使用虛構帳號（例如 `alice`、`*@example.com`、`203.0.113.x` 等文件保留位址）。

**可以開源**：後端原始碼、資料庫 Schema、Migration（`services/feedback/migrations/`）、不含私人資料的測試程式、`*.example` 設定範本（只含假值）。

### 技術防線
* `.gitignore`：`.env*`、`.dev.vars*`（保留 `*.example`）、`*.pem`、`*.key`、minisign 金鑰、`.wrangler/`、`*.sqlite*`、`*.db*`、備份與 dump、`*.har`、`.tmp/`。
* `.gitleaks.toml` + `.github/workflows/secret-scan.yml`：每次 push / PR 掃描完整歷史，並拒絕上述副檔名的檔案。
* 選用的 pre-commit hook：`node tools/hooks/install.mjs`（見根目錄 `SECURITY.md`）。
* 若發現憑證洩漏：**先撤銷／輪替憑證**（光是刪除 commit 不夠，歷史與 fork 仍可能留有副本），再評估是否需要依 `SECURITY.md` 第 4 節通知。

## 2. 正式環境與測試環境完全隔離

| 項目 | production | staging | 本機 development |
|---|---|---|---|
| Cloudflare 帳號 | 正式帳號 | **另一個帳號**（建議）或至少不同的 Worker / D1 / R2 名稱（待人工確認） | 無（Miniflare） |
| Worker 名稱 | 【待填寫】 | 【待填寫】-staging | `wrangler dev --local` |
| D1 資料庫 / R2 bucket | 各自獨立 | 各自獨立，**絕不**匯入正式資料 | `.wrangler/state/`（已 gitignore） |
| `ENVIRONMENT` | `production` | `staging`（待人工確認：程式目前只區分 `development` 與其他值） | `development`（啟用 `/v1/auth/dev`、`/v1/dev/mailbox`） |
| GitHub OAuth App | 正式 App | 另一個 App | 不需要（`/v1/auth/dev`） |
| Secrets（`wrangler secret put`） | 正式值 | 不同的值，不共用 | `.dev.vars`（假值，已 gitignore） |
| `IP_HASH_SECRET` | 正式值 | 不同值 | 假值 |
| Resend | 正式網域 | 測試網域 / 只寄到 Owner 自己的信箱（待人工確認） | 內建 dev mailbox，不寄信 |
| Turnstile | 正式 site key | 測試 key | Cloudflare 官方測試 key |
| 使用者資料 | 真實 | **只有虛構帳號** | **只有虛構帳號** |
| 後端網址（用戶端 `CYW_FEEDBACK_API`） | 正式網址 | staging 網址，只給測試版建置 | `http://127.0.0.1:8787` |

規則：

* 正式資料不得複製到 staging 或本機，也不得用於除錯；需要重現問題時以虛構資料重建。
* `ENVIRONMENT = "development"` 永遠不得部署（`wrangler.toml` 已註明）；部署前檢查 `GET /v1/auth/dev` 回 `404`。
* CI 不持有正式環境憑證；部署由 Owner 手動執行（待人工確認：若日後要自動部署，需使用 GitHub Environments + 必要審核者）。
* 本機的 `.wrangler/` 只會有測試資料，但仍不得提交。

## 3. D1 加密備份（Owner 手動執行）

> 待人工確認：備份頻率、保存份數與保存期限必須由 Owner 決定並寫入隱私權政策；刪除帳號時備份中的資料何時消失也必須說明。

### 3.1 準備（一次）
1. 在離線或可信任的電腦上建立備份加密金鑰，例如 [age](https://age-encryption.org/)：
   `age-keygen -o backup-key.txt`（私鑰保存在密碼管理器或離線媒體，**不得**放在 GitHub、雲端同步資料夾或與備份同一位置）。
   記下輸出的公鑰（`age1…`）。
2. 準備「私人空間」：只有 Owner 可存取、與正式 Cloudflare 帳號分開的儲存位置（例如另一個帳號的私有 bucket、加密外接硬碟）。【待填寫：備份存放位置】。

### 3.2 每次備份
```sh
# 1) 匯出（需要 Owner 的 wrangler 登入；在 services/feedback/ 執行）
npx wrangler d1 export <正式資料庫名稱> --remote --output ./d1-$(date -u +%Y%m%d).sql

# 2) 立即加密，只用公鑰
age -r age1<公鑰> -o d1-$(date -u +%Y%m%d).sql.age d1-$(date -u +%Y%m%d).sql

# 3) 驗證可解密（需要私鑰；可在離線電腦執行），然後刪除明文
age -d -i backup-key.txt d1-YYYYMMDD.sql.age | head -c 200
rm d1-YYYYMMDD.sql            # Windows：del；避免留在資源回收筒

# 4) 把 .sql.age 上傳到私人空間，記錄 SHA-256
sha256sum d1-YYYYMMDD.sql.age
```
* 在 repo 目錄外執行，或確認檔案符合 `.gitignore`（`*.sql.age`、`dump*.sql`、`backups/` 已被忽略）。
* R2 附件備份：待人工確認（工具與方式，例如 `rclone` 搭配加密 remote）。
* Cloudflare D1 本身的 Time Travel（時間點還原）保存天數依方案而定：待人工確認。

### 3.3 還原演練
* 只還原到 **staging 以外的獨立、一次性**資料庫，或本機 Miniflare，驗證後立即刪除；不得把正式資料留在 staging。
* 依政策保存期限刪除過期備份，並記錄刪除日期。

### 3.4 刪除請求與備份
使用者刪除帳號後，備份中仍有其資料直到該備份過期。隱私權政策必須說明這個期間（【待填寫：備份保存期限】）；還原備份時必須重新套用期間內的刪除請求。
