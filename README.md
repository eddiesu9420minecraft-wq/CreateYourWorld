# Create Your World.（CYW）

**Create Your World. · Free Forever. — by pikara™**

Pikara 全家桶的官方軟體管理中心。永遠免費、無訂閱、無付費解鎖、無強制廣告。

技術：Rust + Tauri 2、React + TypeScript、Vite。架構分成三層：`crates/cyw-core`（下載、驗證、安裝、更新、PATH、外掛；不依賴視窗）、命令列 `cyw`（`crates/cyw-cli`）與 Tauri 視窗（`src-tauri` + `src`）。視窗與命令列共用同一個核心、資料庫與安裝資料夾；路徑依作業系統決定，沒有硬編碼的 Windows 路徑。

## 官方軟體

| 產品 | 說明 | 平台 | 簽章 |
|---|---|---|---|
| Pikara Science Studio | AI 科學影片製作工作台 | Windows x64、macOS、Linux（CLI） | SHA-256 |
| runX | 原創程式語言與 AOT 原生編譯器（開發工具） | Windows x64、macOS、Linux x64 | Pikara minisign + SHA-256 |
| **RunLlama** | 本機 AI 模型管理器（GGUF／llama.cpp）；永久免費、MIT | **只有 Windows x64**（其他平台顯示「此平台尚無版本」，不提供安裝） | Pikara minisign + SHA256SUMS（必須）+ GitHub digest |

### RunLlama

- 來源：[GitHub Releases](https://github.com/eddiesu9420minecraft-wq/RunLlama/releases)，安裝檔 `RunLlama_<版本>_x64-setup.exe`（Tauri NSIS）。預設頻道 Alpha，也可選 Beta、Stable。
- 驗證：GitHub digest、`SHA256SUMS.txt`（**必須**，缺少就拒絕安裝）、`<安裝檔>.sig`（Pikara 發布金鑰 `13216449EEB947A5`）。任何一項失敗就刪除下載檔，不會安裝。
- 安裝：每個版本以靜默模式安裝到 CYW 自己的版本資料夾（`apps/RunLlama/<tag>`），不覆蓋其他版本。安裝成功後立即刪除下載暫存檔。
- 更新與清理：新版本安裝後先**不刪任何舊版**；由 CYW 啟動新版本，且新版本在 8 秒後仍正常執行，才算「驗收通過」。通過後依 `keepPreviousVersions` 清理過期版本，但**至少保留上一個可用（已驗收）的版本**供 `cyw rollback RunLlama` 回復。新版本若啟動失敗，舊版本全部保留。
- `ssd://` 與資料：RunLlama 的模型、聊天紀錄、設定與 AutoTune 結果都在它自己的 `ssd://` 儲存位置（預設 `%APPDATA%\RunLlama`，可在 RunLlama 內搬到其他磁碟）。CYW 不複製、不搬移、也不重複下載任何 GGUF；預設所有頻道共用同一份資料，所以更新、回復與解除安裝都不會影響資料。只有使用者自己要求時（`cyw run RunLlama@<版本> --data isolated`），CYW 才會用 `RUNLLAMA_STORAGE_BASE` 給該版本一個獨立的儲存位置；在那個位置裡 `ssd://` 一樣可以搬移。
- 資料保護：不同資料格式（0.x 的每個 minor）之間，較舊的版本不會開啟較新版本已遷移的資料。
- 解除安裝：`cyw remove RunLlama` 移除 CYW 安裝的所有版本，**保留**所有 RunLlama 資料。
- Windows 限制：「應用程式與功能」與開始功能表捷徑每個產品只有一份，會指向最後安裝的版本。CYW 只對這一份登錄所指向的版本執行解除安裝程式；其他版本只刪除資料夾，避免誤刪新版本的登錄與捷徑。如果這台電腦另外自行安裝過 RunLlama，透過 CYW 安裝後，那份登錄與捷徑會改指向 CYW 安裝的版本。

## 命令列（cyw）

```powershell
cyw list software
cyw download runX
cyw /run PikaraScienceStudio
cyw run runX -- main.rux -o main.exe
cyw update --all
cyw -m runX download runX-Tutorial -- install
cyw doctor
```

- 不需要視窗、WebView 或 Node.js；可在 SSH、無桌面環境與 CI 使用（`--json`、`--yes`、結束碼、沒有終端機時不顯示進度動畫）。
- 套件名稱是完整產品名稱（`PikaraScienceStudio`、`runX`），不分大小寫，沒有 `studio` 之類的別名。
- 安全機制與視窗完全相同：DoH、只走 HTTPS、SHA-256、GitHub digest、Pikara 數位簽章、防降級、失敗自動還原。
- 使用手冊：[docs/cli.md](docs/cli.md)；外掛規範：[docs/plugin-sdk.md](docs/plugin-sdk.md)；SSH 與遠端架構：[docs/remote.md](docs/remote.md)。

## 授權

MIT License，見 [LICENSE](LICENSE)。

## 開發

```powershell
npm install
npm run tauri dev
```

```powershell
npm run tauri build
```

`cargo test --manifest-path src-tauri/Cargo.toml` 執行 Rust 單元測試（版本頻道、資產選擇、校驗檔解析、安全解壓縮、安裝失敗回復）。

> 測試時可設定 `PIKARA_CYW_DATA_DIR` 指向空的資料夾，CYW 就完全不會讀寫真實的應用程式資料。GUI 測試請透過 `tools/test/hidden-desktop/launch-hidden.ps1` 在看不見的桌面上執行。

> 若專案放在很深的路徑下，MSVC 連結器可能因超過 260 字元失敗（LNK1104）。設定較短的 `CARGO_TARGET_DIR` 即可。

## 架構

| 模組 | 說明 |
|---|---|
| `src-tauri/catalog/products.json` | 產品清單：GitHub repo、各平台的資產比對規則、可選的 minisign 公鑰 |
| `github.rs` | Releases API、ETag 條件請求、10 分鐘快取、速率限制（`x-ratelimit-*` / `retry-after`）處理；失敗時退回快取並顯示警告 |
| `platform.rs` | OS / CPU 偵測（含 macOS Rosetta），依清單規則或推測法挑選正確的檔案 |
| `downloads.rs` | 下載佇列、並行數、`Range` 斷點續傳（重開程式後仍可續傳）、暫停 / 取消 / 重試 |
| `verify.rs` | SHA-256：比對 GitHub `digest` 與 `SHA256SUMS`；minisign / Tauri `.sig` 簽章驗證 |
| `archive.rs` | 安全解壓縮：拒絕絕對路徑、`..`、指向外部的符號連結、硬連結；大小與項目數上限 |
| `install.rs` | 每個版本獨立目錄；先在 staging 完成再原子性換入，失敗時舊版本完全不受影響 |
| `hub.rs` | 產品檢視、更新判斷、回復、解除安裝、啟動 |
| `runtime.rs` | CUDA / AMD / Metal / CPU 後端偵測 |
| `crates/pikara-secure` | **Pikara Secure Network**，所有 Pikara 軟體共用：DoH 解析、HTTPS 限定的用戶端、已簽章 update.json 的驗證、串流計算 SHA-256 與 minisign 驗證、內建的信任公鑰 |
| `src/motion/` + `src/styles/motion.css` | UI 動畫系統：統一的動畫參數（時長、曲線、無彈跳的 spring）、可重用元件（頁面切換、Modal、Toast、卡片依序出場、側邊欄指示器）；只對 transform/opacity 做動畫，支援減少動態效果，設定中可關閉 |
| `selfupdate.rs` | CYW 自身更新：已簽章的 update.json → 透過下載佇列下載 → 驗證 → 由輔助程序先備份、安裝、檢查新版本號，失敗時自動還原 |
| `crates/pikara-splash` | **Pikara 統一啟動畫面**（Tauri 外掛＋不依賴框架的前端），所有 Pikara 軟體共用的單一來源；其他 repo 以 `sync.mjs` vendored。見該資料夾 README |

### 更新頻道

- **Stable**：非 prerelease 的正式版
- **Beta**：另含 `beta` / `rc` 預先發布版
- **Alpha**：所有預先發布版

### 發布簽章

產品清單可設定 `minisignPublicKey`（minisign 或 Tauri updater 格式）。設定後，該產品的每個安裝檔都**必須**附 `<檔名>.sig` 且驗證通過，否則拒絕安裝。未設定時，介面如實顯示「尚未設定發布簽章公鑰」。目前 Pikara Science Studio 的發布版本沒有附簽章，只做 SHA-256 驗證（GitHub digest 與 SHA256SUMS 兩者都會比對）。

### 新增產品

在 `products.json` 加一筆即可。`repo` 為 `null`，或 repo 還沒有任何 release 時，顯示「開發中」，不會產生任何下載連結。已有 release 但沒有目前平台的檔案時，顯示「此平台尚無版本」。

## 開發階段

| 階段 | 狀態 |
|---|---|
| P0 跨平台專案、品牌 UI、Splash、GitHub 版本查詢 | ✅ 完成（已在 Windows x64 實測） |
| P1 真實下載、安裝、啟動、更新、解除安裝 | ✅ 完成（已在 Windows x64 實測，見下） |
| P2 共用 Runtime、下載管理、版本回復 | 🟡 下載管理與版本回復已完成；硬體後端偵測完成；Runtime 安裝尚未實作（介面標示「開發中」） |
| P3 Windows EXE、macOS APP/DMG、GitHub Actions | 🟡 `.github/workflows/build.yml` 已撰寫，尚未在 GitHub 上執行；Windows 安裝檔已在本機建置 |

### 實測紀錄

見 [docs/TESTING.md](docs/TESTING.md)。

### macOS

本機的 WSL 沒有可用的 macOS SDK 與交叉編譯工具鏈，無法可靠打包 macOS，因此 macOS（ARM64 與 Intel）一律由 GitHub Actions 的 `macos-14` runner 原生建置。macOS 專屬程式碼（DMG 掛載、`.app` 啟動、Metal 偵測、Rosetta 偵測）尚未在實機上測試，可用 Mac mini M2 驗證。
