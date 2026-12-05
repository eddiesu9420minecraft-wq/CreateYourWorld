# cyw 命令列使用手冊

`cyw` 是 Create Your World 的命令列版本（Windows：`cyw.exe`；macOS／Linux：`cyw`）。它和 CYW 視窗共用同一套 Rust 核心（`crates/cyw-core`）：同一個產品目錄、已安裝軟體資料庫、設定、安裝資料夾、下載驗證（SHA-256、GitHub digest、Pikara 數位簽章）、DoH 安全連線、回復與自我更新。`cyw` 不需要視窗、WebView 或 Node.js，可以在 SSH、無桌面環境與 CI 中使用。

安裝 CYW 時，安裝程式會詢問是否把 `cyw` 加入**使用者** PATH（不需要系統管理員權限；解除安裝時自動移除）。

## 套件名稱

每個軟體只有一個名稱：**完整產品名稱**，不分大小寫，沒有別名。

| 套件 | 類型 |
| --- | --- |
| `PikaraScienceStudio` | 應用程式 |
| `runX` | 開發工具（命令列） |
| `RunXStudio`、`RunXIDE` | 保留給未來的產品 |

`studio`、`pikarastudio`、`pss` 這類通用別名一律不接受（結束碼 3），以免全家桶擴充後撞名。舊版 CYW 使用的識別碼（例如 `pikara-science-studio`）只用來**自動遷移**既有的安裝紀錄、頻道設定與下載紀錄：不會重新下載、不會搬移安裝資料夾、不會刪除任何使用者資料。

## 指令

| 指令 | 說明 |
| --- | --- |
| `cyw -V` / `cyw -h` | 版本 / 說明 |
| `cyw list software`（`cyw -m list software`） | 所有軟體、最新版本、安裝狀態 |
| `cyw list installed` | 已安裝的軟體、預設版本與其他已安裝的版本 |
| `cyw versions <套件> [--channel <頻道>] [--notes]` | 所有版本（四個頻道）：已安裝／預設、大小、發布日期、驗證狀態、資料設定檔；`--notes` 附更新說明 |
| `cyw install <套件>[@<版本>] [--use] [--dry-run]` | 安裝一個版本，與已安裝的版本**並存**；不指定版本＝頻道最新版。只有 `--use`（或這是第一個版本）才會設為預設 |
| `cyw use <套件>@<版本> [--follow]` | 把已安裝的版本設為預設啟動版本（預設會「固定」，更新不會改掉它；`--follow` 讓預設跟隨更新） |
| `cyw uninstall <套件>@<版本>` | 解除安裝一個版本（其他版本與使用者資料保留）；不寫版本＝整個套件 |
| `cyw download <套件>[@<版本>] [--version <版本>] [--dry-run]` | 下載、驗證、安裝並設為目前版本（已有該版本時直接切換，不重新下載） |
| `cyw update <套件>` / `cyw update --all` | 更新（新版本另外安裝，不覆蓋舊版本） |
| `cyw run <套件>[@<版本>] [--data default\|isolated\|shared] [--wait\|--detach] [-- <參數…>]` | 啟動預設版本或指定版本；`cyw /run`、`cyw -r` 相同 |
| `cyw remove <套件>[@<版本>]` | 解除安裝（軟體自己的使用者資料一律保留；沒有終端機時需要 `--yes`）；寫版本時只移除該版本 |
| `cyw rollback <套件>` | 回到預設版本之前的已安裝版本（同頻道優先），並固定為預設 |
| `cyw path add\|remove <套件>` | 把命令列工具加入／移出使用者 PATH |
| `cyw info <套件>` | 詳細資料 |
| `cyw doctor` | 檢查資料夾、跨程序鎖、產品目錄、已安裝檔案、簽章金鑰、DoH、GitHub API、PATH |
| `cyw self update [版本]`（`cyw -m update [版本]`） | 更新 Create Your World 本身 |
| `cyw self versions`（`cyw -m list V`） | 目前、最新與已發布的版本 |
| `cyw completions powershell\|bash\|zsh` | 自動補全腳本 |
| `cyw -m <套件> …` | 外掛管理（見下方） |

### 啟動（run）

- 從本機套件資料庫找出目前版本的執行檔，**不經過 Shell**：程式與每個參數分開傳遞，`--` 之後的內容原封不動交給程式。`.bat`、`.cmd`、`.ps1`、`.sh` 等腳本一律拒絕。
- 命令列工具（例如 runX）以及**帶參數**啟動的程式：繼承 stdin／stdout／stderr，`cyw` 的結束碼就是程式的結束碼。
- 沒有參數的 GUI 軟體：直接在背景啟動，立即返回（終端機或 SSH 不會被卡住）。`--wait` / `--detach` 可以覆寫。
- 未安裝：互動式終端機會詢問是否下載；非互動式（SSH 指令、CI）只提示 `cyw download <套件>` 並以結束碼 3 結束（`--yes` 會直接下載再啟動）。

```powershell
cyw /run PikaraScienceStudio
cyw /run PikaraScienceStudio -- --cli build-info
cyw run runX -- main.rux -o main.exe
```

### 多版本：產品與版本

產品（例如 `PikaraScienceStudio`）和版本（例如 `v0.3.4`）是分開的：一個產品可以同時安裝多個版本，其中一個是**預設版本**（`cyw run <套件>` 與視窗的「開啟」啟動它）。

```powershell
cyw versions PikaraScienceStudio
cyw install PikaraScienceStudio@v0.3.4
cyw run PikaraScienceStudio@v0.4.0-beta
cyw use PikaraScienceStudio@v0.3.4
cyw uninstall PikaraScienceStudio@v0.3.4
```

- **版本寫法**：`<套件>@<版本>`。套件名稱仍是完整產品名稱、不分大小寫、沒有別名；版本可寫 `v0.3.4` 或 `0.3.4`（不分大小寫）；`@latest` 等於不寫版本。
- **頻道**：Stable、Beta、Alpha、Nightly。`cyw versions` 列出所有頻道；產品的「更新頻道」只決定 `install`（不指定版本）與 `update` 用哪個頻道的最新版。
- **並存，不覆蓋**：每個版本在 `<資料夾>/apps/<套件>/<版本>/`。安裝、更新都不會覆蓋或修改其他版本；已安裝的版本不會再次下載（要切換請用 `use`）。
- **保留規則**：用 `install` 特意安裝的版本永遠保留，直到你 `uninstall`。由 `update` 帶來的版本，依設定 `keepPreviousVersions` 只保留同頻道的前幾個舊版；預設版本、其他頻道的版本、執行中的版本都不會被自動移除。
- **預設版本**：`use` 會固定預設版本，之後的更新另外安裝，不改變預設；`use --follow` 或從未手動選過時，更新完成就成為新的預設。`rollback` 也會固定。移除預設版本時，改用同頻道最新的已安裝版本。
- **逐版驗證**：每個版本下載後各自驗證 SHA-256（GitHub 摘要、SHA256SUMS）與發布簽章，結果記在該版本上（`cyw versions` 的 VERIFY 欄：`signed`、`checksum`＝產品尚未設定簽章公鑰、`unverified`＝舊版 CYW 的紀錄、`failed`）。驗證失敗的版本不會安裝；紀錄有失敗項目的版本不能啟動或設為預設。
- **官方與 CE 分開**：每個套件的來源（official／ce）在安裝時固定，信任根只看來源；官方套件的版本不能加入 CE 紀錄，反之亦然。

#### 資料：頻道隔離與資料格式保護

- **頻道隔離（預設開啟）**：Stable 使用軟體原本的資料位置（既有專案不搬動）。Beta、Alpha、Nightly 各自使用 `<資料夾>/profiles/<套件>/<頻道>/`，透過產品的資料環境變數告訴軟體（Pikara Science Studio：`PIKARA_STUDIO_DATA`），所以測試版不會開啟或遷移正式版的資料庫。可在視窗的版本管理中改為共用。
- **資料格式類別**：發布說明可宣告 `cyw-data-schema: N`；沒有宣告時依版本號（0.x 每個次版本、1.0 起每個主版本各為一類）。CYW 記錄每個資料設定檔被開啟過的最新類別（`<資料夾>/data-guard.json`，CYW 自己的資料夾內另有 `.cyw-profile.json`）。
- **不相容時**：較舊類別的版本要開啟已被較新類別使用過的資料時，**拒絕啟動**（結束碼 1），並提示 `--data isolated`；或在視窗中把產品設為「不相容時自動隔離」。
- `cyw run … --data isolated`：使用這個版本資料類別專屬的設定檔（例如 `stable@semver-0.3`）；`--data shared`：預發布版本也使用正式版的資料（仍受格式保護）。
- 不支援資料環境變數的產品無法分開存放資料：所有版本共用軟體自己的資料，CYW 會說明，格式保護仍然有效（只能拒絕，無法隔離）。
- 限制：只保護經由 CYW 啟動（`cyw run`、視窗的「開啟」）的情況；直接執行程式檔的捷徑不經過 CYW。

#### 共用的大型檔案

- 每次啟動都會提供 `PIKARA_SHARED_MODELS_DIR`（`<資料夾>/shared/models`）與 `PIKARA_SHARED_RUNTIMES_DIR`（`<資料夾>/runtimes`）。所有版本、所有資料設定檔看到的是同一個資料夾，軟體把 AI 模型與執行環境放在這裡就只需要下載一次。
- 安裝後，版本內 32 MB 以上的檔案依 SHA-256 放進 `<資料夾>/shared/blobs/` 並以硬連結共用：不同版本中內容相同的大檔只佔一份空間。`shared/refs.json` 記錄哪些版本使用它；最後一個使用的版本被移除時才刪除。無法建立硬連結（不同磁碟、檔案系統不支援）時保留原本的複本。
- 限制：發布檔本身包含模型時，每個版本的發布檔仍會各下載一次（它是單一個簽章檔案）；只有安裝後的檔案共用。

#### 啟動時提供給程式的環境變數

| 變數 | 內容 |
| --- | --- |
| `PIKARA_CYW_PRODUCT`、`PIKARA_CYW_VERSION`、`PIKARA_CYW_CHANNEL` | 啟動的產品、版本、頻道 |
| `PIKARA_CYW_DATA_PROFILE` | 資料設定檔（`stable`、`beta`、`stable@semver-0.3`…） |
| 產品的資料變數（例如 `PIKARA_STUDIO_DATA`） | 只有非 `stable` 設定檔才設定 |
| `PIKARA_SHARED_MODELS_DIR`、`PIKARA_SHARED_RUNTIMES_DIR` | 共用的模型與執行環境資料夾 |

#### 從舊版 CYW 升級

舊的 `installed.json`／`settings.json` 會在第一次讀取時自動遷移（跨程序鎖內、原地進行）：每個版本補上頻道與資料格式類別，原本的「目前版本」成為預設版本。**不會重新下載、不會搬移安裝資料夾、不會刪除任何專案或使用者資料**。檔案中仍保留舊欄位（`current`），所以舊版 CYW 也讀得懂。

### 自我更新

Create Your World 本身**不是**軟體庫中的產品：它的更新與產品的版本管理完全分開（各自的工作紀錄、狀態、畫面與指令）。只能用 `cyw self update`／`cyw self versions`（以及相同意義的 `cyw -m update`、`cyw -m list V`）或視窗「更新管理」中的 CYW 卡片；`cyw versions`、`cyw install`、`cyw use` 等產品指令不接受 `CreateYourWorld`、`create-your-world` 或 `cyw`。

只會安裝簽署過的 `update.json` 所列的最新版本：簽章、SHA-256、防降級、防重送全部檢查，不能指定較舊或未簽署的版本。下載驗證後由暫存的更新程式在 `cyw` 結束後安裝；安裝失敗會自動還原舊版，紀錄在 `<資料夾>/self-update/helper.log`。CYW 視窗正在執行時會拒絕更新（結束碼 6），因為安裝程式需要替換它的檔案。開發版本不會自我更新。

## 外掛

```text
cyw -m <軟體> list plugins
cyw -m <軟體> list installed
cyw -m <軟體> download <外掛> -- install        （`--install` 相同）
cyw download <外掛> --install                    （自動找出所屬軟體；多個軟體有同名外掛時要求用 -m 指定）
cyw -m <軟體> update <外掛>  |  update --all
cyw -m <軟體> remove <外掛>
cyw -m <軟體> enable|disable|rollback <外掛>
```

- 安裝前檢查與已安裝軟體版本的相容性、自動安裝相依外掛（先裝相依）、檢查衝突與循環相依；已啟用的外掛所需要的版本不會被降級或回復掉。
- `--version <版本>` 指定版本；`--dry-run` 只列出計畫。
- 需要 `files:plugin` 以外權限的外掛會先詢問；非互動式要加 `--yes`。
- CYW 不會執行外掛的任何腳本。
- 規格：[plugin-sdk.md](plugin-sdk.md)。

## 全域選項

| 選項 | 說明 |
| --- | --- |
| `--json` | stdout 只輸出一份 JSON（含 `ok`；錯誤時含 `code` 與 `error`），適合腳本與 AI Agent |
| `-q, --quiet` | 只顯示錯誤 |
| `-v, --verbose` | 顯示更多細節 |
| `-y, --yes` | 同意所有確認（非互動式使用必須） |
| `--lang zh-TW\|zh-CN\|en` | 語言；預設依 `CYW_LANG`、系統語系，否則繁體中文（核心的錯誤訊息為繁體中文） |

訊息輸出到 stderr，格式 `[ HH:MM:SSZ ] 等級 訊息`（UTC）。只有 stderr 是終端機時才使用色彩與進度條（`NO_COLOR`、`FORCE_COLOR` 有效）；沒有終端機時（SSH 指令、CI、重新導向到檔案）每 10% 輸出一行純文字，不會有重繪字元。

## 結束碼

| 碼 | 意義 |
| --- | --- |
| 0 | 成功（`run` 時為程式本身的結束碼） |
| 1 | 一般錯誤 |
| 2 | 用法錯誤，或需要 `--yes` 確認 |
| 3 | 找不到套件、外掛，或尚未安裝 |
| 4 | 安全驗證失敗（簽章、SHA-256、降級、索引不受信任） |
| 5 | 網路錯誤 |
| 6 | 忙碌中（另一個 CYW 程序正在安裝同一個套件、軟體正在執行、CYW 視窗正在執行） |

## 與 CYW 視窗同時使用

已安裝資料庫、設定與外掛資料庫的每一次修改都在跨程序檔案鎖（`<資料夾>/.state.lock`）內，從磁碟讀取最新內容、修改、以原子方式取代；同一個套件同時只能有一個程序在安裝（`<資料夾>/locks/`）。視窗會在檔案變更後重新讀取，所以 `cyw` 安裝的軟體會出現在視窗裡，反之亦然。

## 環境變數

| 變數 | 用途 |
| --- | --- |
| `CYW_LANG` | 預設語言 |
| `NO_COLOR` / `FORCE_COLOR` | 色彩 |
| `GITHUB_TOKEN` / `GH_TOKEN` | 提高 GitHub API 速率限制（只送往 GitHub API） |
| `PIKARA_CYW_DATA_DIR` | **測試專用**：使用獨立的資料夾 |
| `PIKARA_CYW_ENV_KEY` | **測試專用**：PATH 改寫到這個 HKCU 機碼，不碰真正的 PATH |
| `PIKARA_CYW_TEST_CATALOG`、`PIKARA_CYW_TEST_RELEASES`、`PIKARA_CYW_SHARE_MIN` | **只在 debug 版本有效**（正式版不包含這段程式）：整合測試用本機資料夾中的簽章測試發布取代 GitHub |

## 自動補全

```powershell
cyw completions powershell | Out-String | Invoke-Expression
```

```bash
cyw completions bash > ~/.local/share/bash-completion/completions/cyw
cyw completions zsh > "${fpath[1]}/_cyw"
```

## 反饋：`cyw feedback <ProductId>`（供官方產品 App 使用）

```
cyw feedback <ProductId> [--terminal]
create-your-world --open-feedback <ProductId>
```

- `<ProductId>`：官方產品 ID，不分大小寫：`CreateYourWorld`、`PikaraScienceStudio`、`runX`，以及尚未上架的官方產品 `VeyraEngine`。只會和程式內建的官方清單比對，不接受 CE ID、網址或路徑；未知的 ID 回傳結束碼 3。
- 有桌面環境且 `cyw` 旁邊有 CYW 視窗程式時：會執行 `create-your-world --open-feedback <ProductId>`，開啟「反饋中心」並預先選好該產品。如果 CYW 已在執行，就把它帶到前景，不會再開第二個（single-instance）。
- `--terminal`、SSH 或沒有桌面時：在終端機中走同樣的「填寫 → 自動遮蔽 → 完整預覽（含收件者）→ 輸入 `SEND` 才上傳」流程。
  - `--yes` **永遠不能**代替上傳同意；不是互動式終端機時回傳結束碼 2。
- 線上服務未設定或未登入時，**不會送出任何資料**，只會印出官方回報頁面（產品有公開 repo 時）；JSON 輸出為 `{"sent": false, "link": …}`。
- 一律不會假裝已送出。
