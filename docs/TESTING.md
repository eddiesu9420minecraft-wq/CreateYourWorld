# 測試紀錄

只記錄實際執行過的測試與實際結果。未測試的項目另列。

## 2026-11-27 · Windows 11 x64（開發機）

測試方式：以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port` 啟動 CYW，透過 Chrome DevTools Protocol 呼叫實際的 Tauri 指令、讀取畫面並截圖（腳本在 `tools/test/`）。

### 自動化測試
- `cargo test`：10 項通過（版本頻道分類、SemVer 排序、資產選擇、SHA256SUMS 解析、路徑穿越防護、符號連結檢查、安裝失敗回復）。
- `tsc --noEmit` 與 `vite build`：通過。

### GitHub 版本查詢
- 取得 Pikara Science Studio 的真實 release：v0.3.1、v0.3.0（stable），以及 v0.2.1-alpha 等預先發布版。
- Windows x64 選中 `PikaraScienceStudio.exe`（portable）。macOS 沒有對應檔案，顯示「此平台尚無版本」。

### 下載、斷點續傳、驗證
- 安裝 v0.3.0：下載到 5,617,024 bytes 時暫停，續傳時伺服器以 `Range` 從 5,698,944 bytes 繼續，最終 20,468,224 / 20,468,224 bytes。
- SHA-256 `7c2208a1ad79c5c30d0290d0b0984066e933110ef065532e988d8ad0582e98ff`：與 GitHub digest、SHA256SUMS 都相符。
- 發布簽章：Studio 的 release 沒有附 `.sig`，顯示「尚未設定發布簽章公鑰」。

### 更新、回復、切換、解除安裝
- 更新到 v0.3.1 後保留 v0.3.0；回復至 v0.3.0；再「更新」至 v0.3.1 時直接切換到已保留的版本（`jobId: null, switchedTo: v0.3.1`），不重新下載。
- 解除安裝後 `apps/` 為空，`downloads/` 沒有殘留的 `.part` 檔。

### 啟動畫面
- 發現並修正兩個問題：
  - 後端先完成時，ready 訊號遺失：`watch::send` 在沒有接收者時會丟棄值，改用 `send_replace`。
  - 隱藏視窗中 `setTimeout` 被節流，改用 `useLayoutEffect`。
- 修正後實測（從程序啟動起算）：debug 版後端完成 435 ms、主視窗就緒 582 ms；release 版 533 ms / 662 ms。轉場立即開始，splash 會自行關閉。

### 啟動 Studio
- 第一次：CYW 成功啟動 Studio，但 Studio 因既有的 `studio.db` 損毀而結束。
- 資料庫修復後（另行處理，保留所有原始檔案）：透過 CYW 安裝 v0.3.1 並啟動，Studio 持續執行超過 15 秒，自行完成資料庫 v2 → v3 升級，`quick_check` 為 ok。

### 安裝檔
- `tauri build` 產生 NSIS `Create Your World_0.1.0_x64-setup.exe`（17.34 MiB）與 MSI（18.20 MiB）。

## 2026-11-27（下午）· Pikara Secure Network 與更新安全

### pikara-secure：離線攻擊測試（`cargo test`，12 項全數通過）
測試資料由 `tools/gen-secure-fixtures.sh` 以一次性的測試金鑰產生；這些測試金鑰的私鑰在產生後即刪除。
- 偽造的 update.json（用攻擊者金鑰簽章）→ 拒絕
- 竄改已簽章的 update.json（改掉 SHA-256 或版本號的一個字元）→ 拒絕
- 空白或格式錯誤的簽章 → 拒絕；內建的正式公鑰不接受測試金鑰的簽章
- 惡意降級（0.0.9 → 拒絕）；重放較舊的 manifest（版本或發布時間倒退 → 拒絕）
- 更新包網址綁定版本：其他版本的 tag、`http://`、仿冒的網域 → 拒絕；其他產品的 manifest → 拒絕
- 安裝包翻轉 1 個位元 → SHA-256 不符，拒絕；攻擊者連同 SHA-256 一起改掉 → 簽章不符，拒絕；用錯誤金鑰簽章 → 拒絕

### pikara-secure：連網測試（7 項全數通過）
- DoH：`api.github.com` 經 Cloudflare 解析，第二次查詢命中快取
- 第一個 DoH 服務故障（bootstrap 指向不可路由的 192.0.2.1）→ 自動切換到 Google
- 所有 DoH 服務都故障 → 回報錯誤，不退回系統 DNS；不存在的網域 → 回報錯誤
- 無效的 TLS 憑證（badssl.com）：過期、自簽、主機名稱不符、不受信任的根憑證 → 全部拒絕；有效憑證的對照組可正常連線
- `http://` → 拒絕；重新導向到不在允許清單的主機（codeload.github.com）→ 拒絕

### 已簽章的正式安裝包（本機建置，使用真正的 Pikara 發布金鑰）
- `Create Your World_0.1.0-alpha_x64-setup.exe` 的 `.sig` 以程式內建的公鑰驗證通過。
- `create-your-world.exe --pikara-version` 輸出 `0.1.0-alpha`。

### 重要發現：Claude 桌面 App 的檔案虛擬化
- Claude 桌面 App 是封裝的 Windows App。由它啟動的程序（包括 WSL interop）寫入 AppData 時，部分寫入會被重新導向到 `AppData\Local\Packages\Claude_…\LocalCache`，只有在該容器內才看得到。
- 後果：前一次修復時移出的原始 WAL / SHM / 舊 db、恢復資料夾，以及當時在容器內啟動的 Studio 所寫入的 WAL，都只存在於容器內。
- 已處理：恢復資料夾已複製到真實磁碟的 `%APPDATA%\PikaraScienceStudio-recovery`（195 個檔案，雜湊相符）；容器內殘留的 Studio WAL/SHM 先備份再移除，以免日後被套用到已變動的資料庫上。
- 推測（尚未證實）：Studio 原本的資料庫損壞，可能也是同一種情況造成的——同一份資料庫曾分別在容器內（Claude 工作階段）與容器外執行，導致主檔與 WAL 不一致。

### 在容器外的真實環境測試（透過 Explorer 啟動，確認寫入真實磁碟）
- 以 `/S` 靜默安裝 CYW 0.1.0-alpha 到 `%LOCALAPPDATA%\Create Your World`。
- 啟動後：splash → 主視窗 1,241 ms（首次啟動，快取是空的）；自身更新狀態為「可自動更新的安裝版」；查詢 update.json 得到 HTTP 404（尚未發布，如實回報為網路錯誤，不是安全警示）；DoH 經 Cloudflare 解析。
- 由 CYW 安裝 Studio v0.3.1（SHA-256 與 GitHub digest、SHA256SUMS 都相符）並啟動：Studio 持續執行，在真實位置完成資料庫備份與 v2 → v3 升級，`integrity_check` 為 ok，8 個製作、141 個工作完整保留。

## 尚未測試
- macOS 實機（DMG 掛載、`.app` 啟動與自身更新、Metal 與 Rosetta 偵測）、Linux、GitHub Actions（等待 `workflow` 權限）、跨版本自動更新（需要先發布 v0.1.0-alpha 與下一個版本）、DNS 遭竄改測試（在 CI 執行）。

## 2026-11-27（晚上）· 發布與真實跨版本更新

### CI（GitHub Actions，全部實際執行）
- `ci`：Windows、macOS ARM64（`macos-15`）、macOS Intel（`macos-15-intel`）、Linux 共 8 個 job 全部通過，包含 pikara-secure 的連網安全測試。
- `dns-tamper`：在 4 個平台上把 hosts 檔中的 GitHub 網域指向 `10.255.255.1`。系統 DNS 確實被竄改（例如 `api.github.com → 10.255.255.1`），使用系統 DNS 的用戶端連線失敗；Pikara Secure Network 經 Cloudflare DoH 取得真實 IP，HTTPS 驗證通過。
- macOS 的 `macos-14` runner 已停用（job 一直沒被分配到 runner），已改用 `macos-15` 與 `macos-15-intel`。

### 發布
- v0.1.0-alpha、v0.1.1-alpha、v0.1.2-alpha 都由 `release.yml` 發布。每個版本都有 Windows NSIS、macOS ARM64 / x64 的 `.app.tar.gz`（附 `.sig`）與 DMG，以及 `SHA256SUMS.txt`；`update.json` 在所有檔案上傳完成並發布後才提交。
- 冒煙測試：3 個平台的正式 binary 都在 GitHub 的對應 runner 上實際執行 `--pikara-version` 並輸出正確版本。**這是 GitHub 的虛擬 Mac，不是 Mac 實機。**
- 第一次發布時，macOS 因 `APPLE_CERTIFICATE` 是空值而簽章失敗；已修正為未設定時不傳入。
- 另以本機獨立驗證已發布的 v0.1.0-alpha：raw `update.json` 以內建公鑰驗證通過（3 個平台），`SHA256SUMS.txt` 相符，Windows 安裝包簽章有效。

### 真實跨版本更新（Windows 11，容器外的真實安裝，看不見的桌面）
- 測試程序改在看不見的 Windows 桌面上執行（`tools/test/hidden-desktop/`）：不顯示視窗、不搶焦點（每一步都檢查前景視窗，都還是使用者原本的視窗）；安裝程式一律使用 `/S` 靜默模式。
- 已安裝的 CI 版 v0.1.0-alpha 啟動後，自動經 DoH 取得並驗證 `update.json`，發現 0.1.1-alpha；防重放狀態寫在真實磁碟上。
- **竄改測試**：下載到 10.5/18.2 MB 時暫停，經 WSL 在真實磁碟上改掉 `.part` 檔中的 8 個位元組，再續傳（從 10,564,207 bytes 繼續）→ SHA-256 不符，拒絕安裝、刪除檔案、標示安全警示；已安裝的版本仍是 0.1.0-alpha。
- **正常更新 0.1.0-alpha → 0.1.1-alpha**：SHA-256 與發布簽章皆通過 → 輔助程序備份 → 靜默安裝（exit 0）→ 新 binary 回報 0.1.1-alpha → 移除備份。`installed.json` 的雜湊在更新前後完全相同（使用者資料保留）。
- **正常更新 0.1.1-alpha → 0.1.2-alpha**：同樣成功。
- **發現的問題**：兩次更新後，舊版輔助程序都沒有成功重新啟動 CYW（沒有當機紀錄）。v0.1.2-alpha 的輔助程序改為確認新程序持續執行，否則重試並記錄。以 v0.1.2 的輔助程序實際重新安裝 v0.1.2 並重新啟動：`relaunched (attempt 1), pid 9992 is running`，重新啟動後狀態為 0.1.2-alpha「已是最新版本」。這次測試沒有重現「舊版程序尚未完全結束」的情況，所以要等下一次真實更新（0.1.2 → 0.1.3）才能完整確認問題已解決。
- 測試結束後已關閉所有 CYW 測試程序；使用者正在使用的 Studio（PID 21324）從頭到尾都沒有被動到。

### 尚未測試
- macOS 實機（DMG、`.app` 自身更新、Metal 與 Rosetta 偵測）。
- 下一次真實更新時的重新啟動（0.1.2 → 0.1.3）。
- P4 共用運行環境（尚未實作）。

## 2026-11-27（夜間）· UI 動畫系統

實作：`src/motion/`（統一的動畫參數與可重用元件，使用 Motion 搭配 LazyMotion；動畫功能另外拆成非同步 chunk）、`src/styles/motion.css`（Hover、點擊回饋、進度條、減少動態效果）。設定新增「介面動畫」：跟隨系統／開啟／關閉。

測試方式：`tools/test/ui-motion.mjs`，透過 CDP 對看不見桌面上的測試程序（`launch-hidden.ps1`）量測。WebView2 使用獨立的資料夾（`WEBVIEW2_USER_DATA_FOLDER`）；隔離回歸測試另外設定 `PIKARA_CYW_DATA_DIR`。看不見的桌面上 rAF 不會被節流（實測 16.7 ms/幀），所以 FPS 數據是有效的。

- 26/26 項檢查全部通過（在全新的測試程序上連續執行 2 次），原始數據在 `docs/ui-motion-report.json`：
  - 7 個頁面都能正常顯示，側邊欄指示器跟著選取的項目移動。
  - 頁面切換與 Modal 只對 `transform`/`opacity`（以及 Hover 顏色）做動畫。
  - Modal 先播完退出動畫再移除；Toast 依類型停留 4 秒或 8 秒，退出後移除。
  - 進度條以 `transform: scaleX` 驅動，不再對 width 做動畫。
  - 「關閉動畫」時，沒有任何超過 1 ms 的動畫；設定可以正確還原。
  - 沒有 JS 錯誤或 console 錯誤。
- 頁面切換：7 個頁面平均都是 16.7 ms/幀，最差 16.9 ms（60 FPS）。第一版建置的第一次切換曾出現一個 266 ms 的幀，但改版後連續 2 次都沒有重現。
- 閒置 10 秒：執行中的動畫為 0，主執行緒工作只有 15.7–18.8 ms（約 0.2%）。
- Bundle：主程式 JS 從 178 KB 增加到 227 KB（gzip 58 → 75.6 KB），Motion 的功能另外放在 84 KB 的非同步 chunk；啟動畫面頁面不包含 Motion。
- 功能回歸（隔離的資料目錄 `PIKARA_CYW_DATA_DIR`）：安裝 Studio v0.3.1 時 GitHub digest 與 SHA256SUMS 都通過、進度條 `scaleX(0 → 0.85)`、清除快取成功、解除安裝成功。Rust 測試 10/10 通過。
- 發現：測試程序若在 Claude 容器內執行且沒有設定 `PIKARA_CYW_DATA_DIR`，仍然會讀到（而且可能寫入）使用者真實的 `installed.json`；在容器內清除快取也會遇到「重新分析點」錯誤，這是容器虛擬化造成的，在 D: 槽的隔離目錄中正常。因此測試一律使用隔離的資料目錄。確認過使用者真實的 settings.json 沒有被測試改動。
- 尚未測試：macOS（Apple Silicon、Intel）實機上的動畫表現；Windows 上可見視窗的主觀流暢度（依使用者要求，本次沒有開啟可見視窗）。

## 2026-11-28 runX 整合（開發工具分類、PATH）

變更：
- 產品目錄新增 `category`（`app` / `devtool`）、`cli`（命令列工具的執行檔名稱）、`defaultChannel`。
- 新增 runX（`eddiesu9420minecraft-wq/runX`），預設 Alpha 頻道，**必須**有 Pikara 發布金鑰簽章。
- 新增「加入 PATH」：
  - 目前版本的 `runxc.exe` 會複製到 `<資料夾>\bin`，並把這個資料夾加入 `HKCU\Environment\Path`（只寫使用者層級，不需要系統管理員權限），然後廣播 `WM_SETTINGCHANGE`。
  - 每次 `installed.json` 變更（安裝、更新、切換、回復、解除安裝）以及 CYW 啟動時都會同步；沒有工具需要時，會移除 PATH 項目。
- 命令列工具不提供「開啟」，按了會說明用法。
- 「所有應用程式」新增「全部／應用程式／開發工具」分頁。

測試：
- Rust 單元測試 12/12 通過。`cli_path::sync_cycle_uses_a_test_registry_key` 驗證以下流程，全程只寫入測試用登錄機碼，測試後刪除：加入 PATH → 更新後副本跟著換 → 移除後副本與 PATH 項目都清掉。
- 隔離的 CYW 在隱藏桌面執行，搭配 `PIKARA_CYW_DATA_DIR` 與 `PIKARA_CYW_ENV_KEY`，結果 **18/18 通過**。報告：`D:\t\cyw-runx\report.json`；runX 倉庫 `docs/test-report-v0.1.0-alpha.md` 有逐項說明。
  - 第一次執行時，測試腳本在 Claude 容器內讀取 HKCU，看不到 CYW（在容器外）寫入的值，造成誤判 PATH 沒有寫入。改從容器外執行整個測試腳本後才是真實結果，這不是 CYW 的問題。
- 清理：測試登錄機碼已刪除。使用者真實的 `HKCU\Environment\Path` 中沒有任何 CYW 項目。使用者正在執行的 CYW 與 Studio v0.3.4 沒有被關閉。
- 未測試：
  - 使用者真實 PATH 的寫入：程式碼路徑相同，只是換了機碼名稱。
  - macOS／Linux 的 `~/.local/bin` 符號連結。
  - 本次沒有發布新版 CYW：使用者目前的 CYW v0.1.2-alpha 不含這些功能。

## 2026-11-28 cyw 命令列、共用核心、外掛管理

架構：
- 原本在 `src-tauri` 的核心模組移到 `crates/cyw-core`，不依賴 Tauri。視窗透過 `Host` trait（事件與工作排程）使用核心。
- 新增 `crates/cyw-cli`（`cyw`）。
- 套件名稱改為完整產品名稱，並以 legacyIds 遷移舊紀錄。
- 新增跨程序鎖。

自動測試（本機 Windows x64）：
- cyw-core 22 項通過：
  - 跨程序鎖競爭、舊 ID 遷移（不搬資料夾）、名稱唯一、啟動器拒絕腳本、PATH 循環；
  - 外掛：相依解析、相容、衝突、循環、防止降級破壞相依、惡意索引；
  - 已發布 runX 外掛索引的簽章：有效、改 1 byte 被拒、軟體名稱不符被拒、空白或亂碼簽章被拒；
  - 既有的安裝、更新失敗保留舊版與解壓安全測試。
- cyw-cli 16 項通過：6 項單元（簡寫轉換、語系、結束碼分類、clap 定義）＋ 10 項整合（真實 `cyw` 執行檔＋隔離資料夾），含網路測試：
  - 下載 runX（簽章 passed）；
  - `run`／`/run` 傳參數，結束碼原樣傳回（runxc 的 2）；字串不經 Shell，不會被注入；
  - 外掛先裝相依，且拒絕破壞相依的降級；
  - `remove` 在非 TTY 沒有 `--yes` 時回傳 2，有 `--yes` 才移除。
- GUI：`ui-motion.mjs` 26/26 通過；Rust 版本一致測試通過。

實際指令（隔離資料夾 `D:\t\cyw-cli-test`，PATH 寫入測試用登錄機碼）：
- `cyw -V`、`-h`、`-m list software`（GitHub 真實資料，DoH）、`list installed`、`--json`。
- `download runx`：約 2 秒，SHA-256、GitHub digest、簽章都通過。`RUNX` 不分大小寫；`studio`、`pikarastudio` 被拒絕，結束碼 3。
- `download PikaraScienceStudio`：21.2 MB，9–13 MB/s。
  - Studio 在產品目錄沒有設定簽章公鑰，所以只有 SHA-256＋GitHub digest＋SHA256SUMS，簽章顯示 not-configured。這是既有狀況。
- `/run`、`-r`、`run`：
  - runX 參數與結束碼都正確；
  - `/run PikaraScienceStudio -- --cli build-info` 等待並輸出 Studio 的 JSON；
  - `run … --detach` 0.1 秒返回 PID；
  - 未安裝時提示 `cyw download PikaraScienceStudio`，結束碼 3。
- `update --all`、`rollback`（沒有舊版時正確報錯）、`path add/remove`、`remove`（沒有 `--yes` 回傳 2）、`doctor`（11 項通過，含 DoH：api.github.com 經 Cloudflare 解析）。
- `-m list V`、`-m update` 與 `-m update v3.0.1`：開發版本正確回報「不是安裝版」；安裝版的實際自我更新見「未完成」。
- 補全：PowerShell 43 KB、Bash 39 KB、Zsh 34 KB。
- 兩個 `cyw` 同時安裝 runX：一個成功，另一個因產品鎖得到結束碼 6。
  - 第一次測試時第二個程序是因為共用的 CLI 下載紀錄被擋下，不是產品鎖，而且當機的程序會留下永久擋住的紀錄。已改為每個程序各自的暫存紀錄，修正後確認是由產品鎖擋下。
- 外掛（runX 的真實簽章索引）：
  - `list plugins`、`--dry-run`、安裝（先裝 runX-Examples 再裝 runX-Tutorial）、`enabled.json`；
  - 移除被相依的外掛被拒；指定 1.0.0；不帶 `-m` 自動判斷所屬軟體；
  - `rollback`、`disable`／`enable`、`update --all`、`remove`。
  - 發現並修正：原本可以把 runX-Examples 降到 1.0.0，或回復到 1.0.0，而已啟用的 runX-Tutorial 需要 ^1.1。現在會拒絕。
  - 發現並修正：索引驗證的暫存檔在同一程序並行時會互相覆寫（安全測試並行時失敗），改為每次呼叫使用唯一名稱。
- 視窗與 CLI 共用：
  - 用舊格式資料（`pikara-science-studio`）啟動新版視窗：installed.json 與頻道設定都遷移成 `PikaraScienceStudio`，安裝資料夾不變，沒有重新下載；視窗顯示已安裝 v0.3.4、沒有誤報更新。
  - 視窗執行中用 `cyw` 安裝 runX，視窗立刻看到；視窗解除安裝後 `cyw list installed` 也看不到；installed.json 保持有效。
- 安裝程式：
  - NSIS 腳本把 `cyw.exe` 裝在 `$INSTDIR`、解除安裝時刪除，PATH 掛鉤都已編入。
  - 掛鉤指令 `--pikara-path-self add/remove` 在容器外對測試機碼執行：新增、重複新增（冪等）、移除都正確。
  - **沒有實際執行安裝程式**：會覆寫使用者真實 CYW 的解除安裝項目與捷徑。

效能（本機，中位數）：`cyw -V` 49 ms、`list installed` 50 ms、`-m list software`（快取）111 ms；`cyw.exe` 9.7 MB。

未完成／未驗證：
- 安裝版的 `cyw -m update` 實際跨版本更新：要等下一個含 cyw 的版本發布後，才有更新的版本可以測試。更新使用的 helper 與 0.1.0→0.1.2 實測的是同一套。
- 實際 SSH 登入、斷線重連與 Worker：需要可以登入的 SSH 主機。
- CYW 視窗的外掛頁面。
- macOS／Linux 的 PATH（安裝程式掛鉤只在 Windows）。
- 核心的錯誤訊息只有繁體中文。

## 2026-11-28 · 反饋中心（Feedback Center，分支 `feature/feedback-center`）· Windows 11 x64

架構：Cloudflare Worker＋D1＋R2，**只在本機執行**（wrangler 4.124 `dev --local`／workerd）。沒有建立任何 Cloudflare 資源，也沒有設定任何 Secret。合約見 `docs/feedback/API.md`。

### 單元／API／安全測試（實際執行結果）
- `services/feedback`：`npm run typecheck` 通過；`vitest`（真實 workerd，搭配本機 D1／R2）**11 個檔案、160 項全數通過**。
  - unit：遮蔽規則（每一類，加上版本號、時間、中文等不應遮蔽的反例）、輸入驗證、狀態轉換表、圖片中繼資料檢查。
  - api：完整流程（登入 → 建立 → 搜尋／篩選／排序 → 投票 → 留言 → 開發者回覆 → 狀態 → GitHub 同步（模擬）→ Webhook 回寫 → 任務／指派／分析／PR → 發布紀錄 → 通知）；GitHub 裝置登入（pending／slow_down／成功）。
  - security：
    - 每個特權端點的角色分離（匿名、user、developer、agent、cyws）；
    - 環境資訊與附件的存取權限；正式環境的 `/v1/auth/dev` 回傳 404；
    - 缺少同意、honeypot、連結過多、重複內容、速率限制（429＋Retry-After）、附件大小／類型／中繼資料／總量；
    - Webhook 簽章錯誤回傳 401、防止同步迴圈；非維護者的 release webhook 被忽略；
    - Agent 不能完成、關閉或發布；PR 網址不能指向其他 repo；
    - prompt injection 內容只會以 `source.untrusted` 的資料形式出現；封鎖使用者；伺服器會再次遮蔽、超大 JSON 回傳 413。
  - 突變測試（mutation check）：暫時停用 Webhook 簽章檢查 → 2 項失敗；暫時停用伺服器端遮蔽 → 1 項失敗；之後已還原。
- `cargo test`（cyw-core）：53＋4 項通過，其中反饋相關 30 項：
  - 遮蔽：私鑰、Token、Authorization、`key=value`、網址帳密、Email、IPv4／IPv6（不誤判版本號、時間與 `std::fs`）、MAC；Windows／macOS／Linux 的家目錄與敏感路徑；本機使用者與電腦名稱；冪等性。
  - PNG／JPEG／WebP 中繼資料移除、截斷或損毀的檔案、依內容判斷類型（改名的 exe 被拒）。
  - 網址與路徑規則（只允許 HTTPS，http 僅限 loopback，不能內嵌帳密、不能用非標準連接埠、不能路徑穿越）。
  - 工作階段檔：Windows 以 DPAPI 加密，不含明文 Token。
  - 對 127.0.0.1 的模擬後端：預覽不會連線；確認雜湊不符或未登入時不上傳；上傳的 JSON 與預覽逐位元組相同；附件已去除中繼資料；檔名不含資料夾；一般 API 橋接無法建立反饋、上傳或登入；工作階段只送往發出它的後端，收到 401 時清除。
- 其他：`cargo test` pikara-secure 15 項（離線）、src-tauri 1 項、cyw-cli 16 項（不連網）通過；`tsc --noEmit` 與 `vite build` 通過。

### GUI 端到端（真實視窗＋真實本機後端）
- 方式：
  - 執行 `tools/test/feedback-e2e.mjs`。
  - debug 版 CYW（前端已嵌入）在看不見的桌面上執行，資料夾為 `PIKARA_CYW_DATA_DIR=D:\t\cyw-fb-e2e\data`，WebView2 使用獨立資料夾。
  - `PIKARA_CYW_FEEDBACK_API=http://127.0.0.1:8787`。
- 結果：**43／43 通過，沒有主控台錯誤**（`docs/feedback/e2e-report.json`；截圖在 `docs/screenshots/feedback/`）。
  - 透過 UI 本機登入。撰寫一則 Bug：選擇軟體與類別，用檔案選擇器附上帶 tEXt 區塊的 PNG，以及含 Token、密碼、IP、Email、私鑰的日誌。
  - 預覽前後端沒有任何資料。預覽畫面不含任何秘密，列出遮蔽統計、環境資訊、「已移除 1 個中繼資料區塊」，以及截圖的人工確認警示。
  - 勾選同意前，「確認並上傳」為停用狀態。
  - 後端儲存的內容：內文與日誌都已遮蔽；PNG 不含 tEXt；環境資訊在同意後才儲存。
  - 留言會遮蔽 IP。搜尋與類別篩選正確，投票正確。一般使用者看不到管理面板，透過 API 改狀態會得到 403。
  - 維護者：已確認 → 開發者回覆 → 轉換為 CYWS 任務（任務畫面顯示不可信任內容標示）→ 處理中 → 已修復。
  - 記錄發布：未勾選人工確認時按鈕停用；記錄後反饋變為 `released`、`fixed_in = v0.3.9`。
  - 回報者收到 reply、status、released 三種通知。
- 測試過程中發現並修正：
  - 讀取附件檔失敗時，原本會產生未處理的 Promise 錯誤，現在改為顯示提示。
  - 預覽中作業系統重複顯示（「Windows Windows 11 Home」）。這個修正晚於截圖，截圖仍是舊畫面。
  - 另外修正了測試腳本本身的時序問題：按鈕在載入完成前被點擊、產品選單選項尚未載入。
- 動畫：
  - `ui-motion.mjs` 26／26 通過，沒有回歸。
  - 切換到反饋頁只動畫 `opacity`／`color`，平均 16.7 ms／幀、最大間隔 17 ms，靜止後沒有持續執行的動畫。

### 跨平台
- Windows 11 x64：以上全部實測。
- macOS（arm64／x64）與 Linux：本機沒有這些平台。
  - 遮蔽測試已包含三種平台的路徑格式；Unix 的 0600 權限測試只會在 Unix 上編譯執行。
  - CI 4 個平台的矩陣會執行 cyw-core（含反饋）與 `services/feedback` 的完整測試（已加入 `ci.yml`）。結果以 PR 上的 CI 為準。

### 未完成／未驗證
- 真正的 GitHub 裝置登入，以及對真實 GitHub 的 Issues 雙向同步：需要 OAuth App、GitHub Token 與 Webhook Secret，必須等你批准後才會建立。目前只以模擬的 GitHub 測試。
- 部署到 Cloudflare（Worker、D1、R2）：尚未進行，需要批准。
- CYWS 端的整合：已將任務 API 合約傳給 CYWS 工作階段，尚未收到回覆。

## 2026-11-28（晚）· 官方／CE 雙模式、CYW 帳號、開發者中心、法律與隱私、防濫用 · Windows 11 x64

範圍：同一個 App，同時內建兩套信任系統。軟體來源（official／ce）在建立索引項目、下載工作、安裝紀錄時就固定，並決定信任根；介面模式只決定預設顯示的內容。後端（Cloudflare Worker＋D1＋R2）只在本機執行，沒有建立任何雲端資源。

### 自動化測試（實際執行結果）
- `services/feedback`：**18 個檔案、228 項全數通過**（workerd，本機 D1／R2）。`typecheck` 通過。
  - 帳號生命週期：Argon2id、TOTP（RFC 6238）、refresh 輪替；重複使用舊 refresh 會撤銷該裝置。
  - 安全驗證（step-up）。只有伺服器能設定徽章。公開資料不含 Email／IP。資料匯出與刪除。
  - 防濫用：
    - 每個 IP 每天最多註冊 3 個帳號，之後回傳 429＋Retry-After；
    - 並行請求只有剛好上限數量成功；
    - 漸進式冷卻，且共用 IP 不會誤鎖其他使用者；
    - 每日輪替的 IP HMAC。
  - CE：
    - 保留名稱；作者金鑰審核，換金鑰須重新審核；
    - 發布前驗證 GitHub 發布檔與 minisign 簽章，未簽章或簽錯金鑰都會被拒絕；
    - 審核者不能審自己的軟體；
    - 已簽章的 CE 索引與序號；
    - 宣告欄位（cyw.declarations/v1）；任務游標與 ETag。
  - 反饋板隔離：作者 A／作者 B／官方板互相隔離；私密安全回報只有收件者看得到。
  - 本次端到端測試發現並修正：命名空間 `pikara-tools` 原本被接受，但客戶端規定以 pikara／createyourworld／runx 開頭的名稱都保留，兩邊不一致。已改為一致並加上測試。另修正：新建軟體回傳的 owner.json 範例缺少 user_id。
- `cargo test`：
  - cyw-core **75 項**通過。新增項目：
    - 來源與 ID 規則、官方軟體清單拒收 CE 項目；
    - CE 索引簽章、竄改與重放、項目規則；
    - 工作綁定來源（官方或 CE 模式都一樣）；
    - 互相簽署的檔案被拒：官方檔案用 CE 金鑰、CE 檔案用官方金鑰、CE 根金鑰簽的更新清單；
    - 帳號：只把 refresh token 存入憑證儲存區、2FA、輪替與撤銷、工作階段不跨後端、step-up；
    - 法律：21 份內嵌草稿雜湊、同意紀錄、遠端條款更新必須使用正確簽章與雜湊。
  - **跨實作驗證**：Worker 簽署的 CE 索引能在 Rust（`minisign-verify`）通過驗證；改一個位元組或換一把根金鑰都會失敗。
  - 依跨實作測試結果修正客戶端：作者能否出現在索引中，取決於「作者金鑰已審核」，「開發者已驗證」徽章只用於顯示。
  - 其他：cyw-cli 6＋12 項（新增 `cyw mode` 持久化、`cyw legal` 不能接受條款），pikara-secure 16 項，src-tauri 1 項。
  - `tsc`、`vite build`、`tools/legal/manifest.mjs --check` 都通過。

### GUI 端到端（真實視窗＋真實本機 API＋真實 `cyw` CLI）
- 方式：
  - 執行 `tools/test/cyw-online-e2e.mjs`。
  - App 在看不見的桌面上執行，使用隔離資料夾 `D:\t\cyw-online\data`。
  - 以 debug 限定的 `PIKARA_CYW_CE_TEST_ROOT` 信任一次性的 CE 根金鑰；release 版會忽略這個變數。
- 結果：**58／58 通過，沒有主控台錯誤**（`docs/feedback/online-e2e-report.json`；截圖在 `docs/screenshots/online/`）。
  - 帳號：refresh token 存於 Windows 認證管理員，登出時移除。
  - 註冊：
    - 缺少隱私權政策或文件雜湊不符都會被拒；
    - 回覆不透露帳號是否已存在；
    - Email 驗證前無法登入，密碼錯誤會被拒；
    - 同意紀錄含版本、雜湊與時間；
    - 公開個人頁不含 Email。
  - 官方反饋：預覽顯示收件者，同意文字寫明收件者，敏感資料已遮蔽。私密安全回報不會出現在公開列表。
  - 權限：一般使用者無法改狀態、讀管理資料或審核 CE；橋接無法略過預覽流程。
  - **下載中切換模式**：
    - 官方 runX 從 GitHub 真實下載途中切到 CE（社群守則預設未勾選），工作仍保持 official 來源；
    - CLI 立刻看到 `ce`；之後 `cyw mode official` 讓視窗即時切回，不需重新啟動；
    - 下載完成並以原本的來源驗證，安裝紀錄標示 official。
  - CE 索引以 CE 根金鑰驗證通過；CE 首頁標示「非 Pikara 官方軟體」。
  - 開發者中心：
    - 開發者協議與發布規範需逐份勾選；
    - 保留的命名空間被拒（修正後）；
    - 換金鑰需要 step-up；
    - 軟體 ID 為 `ce:<ns>/<Name>`，不能使用官方軟體名稱；
    - 未通過驗證的上架申請被拒並列出原因；
    - 非審核者無法開啟審核佇列。
  - 隱私中心：
    - 資料清單已內嵌；資料匯出到「下載」資料夾；
    - 遙測預設關閉；
    - 未用 Pikara 金鑰簽章的官方條款更新被拒。
- 動畫：`ui-motion.mjs` 26／26。

### 未驗證／限制
- 真實的 CE 安裝（下載作者簽章的檔案）：需要在 GitHub 建立公開 repo 與 release，屬於對外動作，未執行。CE 驗證路徑以 Rust 測試與跨實作驗證涵蓋。
- 真實的 Resend 寄信、Turnstile、GitHub OAuth 與 Issues 同步：需要雲端帳號與金鑰，需你批准。目前以本機 dev 信箱、測試金鑰與模擬的 GitHub 測試。
- macOS（Keychain）／Linux（Secret Service）的憑證儲存：本機無此平台，交由 CI 的 4 平台矩陣驗證（CI 已加裝 libdbus）。
- 完整 git 歷史的機密掃描用 Node 掃描器完成：0 個真實憑證，33 個測試用假值都已列入允許清單。gitleaks 沒有安裝（需要下載），CI 中的 gitleaks 會以 release checksum 驗證後執行。

## 2026-11-29 · 離線根金鑰、CE 短期簽署金鑰、條款全文 API、secret-scan、安全測試 · Windows 11 x64 ＋ CI 4 平台

### secret-scan 失敗的真正原因（已修正，沒有停用掃描）
- CI 的 gitleaks 抓到 2 項：
  1. `docs/feedback/online-e2e-report.json`（adacc73）含有一個 **Email 驗證碼**。它來自本機開發資料庫中的虛構帳號，該資料庫已刪除，這個驗證碼無法使用。原因是端到端腳本把測試信件內文寫進了報告。
  2. `redact.rs` 測試中的假值 `authorization: token 0123456789abcdef` 沒有列入精確允許清單。
- 修正方式：
  - 清除報告內的驗證碼；端到端腳本改為一律遮蔽驗證碼、Token 與工作階段值，不再寫入信件內文。
  - 歷史中那一筆以**單一 fingerprint** 列入 `.gitleaksignore` 並寫明原因（沒有萬用規則）。
  - 假值以「檔案 AND 精確值」的方式列入允許清單。
- 結果：f925525 起 secret-scan 通過；其他新的發現仍會讓掃描失敗。

### 金鑰設計（`docs/security/KEYS.md`）
- **Pikara 官方根只放離線環境**：
  - `release.yml` 不再讀取簽章金鑰；CI 只建置未簽章的安裝包，產生 `.sig` 就會直接失敗。
  - 由 Owner 在離線環境執行 `tools/release/sign-offline.mjs` 簽章並驗證。
  - 公開發布是獨立、手動的工作，會重新驗證所有簽章。
  - 以一次性的 Tauri 金鑰模擬「用錯誤或惡意金鑰簽章」：腳本在 `verify_artifact` 回報 `REJECTED`（金鑰 ID 不符）並中止，沒有上傳任何東西。
- **CE**：
  - 離線的根金鑰簽發短期簽署金鑰憑證（最長 90 天，用途為 ce-index／ce-legal），並簽署撤銷清單（序號不可倒退）。
  - Worker 只持有短期簽署金鑰；憑證或撤銷清單不合規時一律回傳 503，不簽任何東西。
- **官方條款清單**由 Pikara 金鑰離線簽署，伺服器原樣提供。條款全文 API 在提供全文前會核對 SHA-256。

### 自動化測試（實際執行）
- `services/feedback`：**19 個檔案、240 項全數通過**。新增簽署鏈測試：
  - 憑證過期或尚未生效、金鑰不符、缺少用途、序號或金鑰 ID 已撤銷 → 503；
  - 獨立的 Node 驗證器驗證根 → 憑證 → 索引；
  - 竄改的官方清單 → 拒絕；條款全文雜湊不符 → 404；路徑穿越 → 400。
  - 突變測試：停用撤銷檢查 → 1 項失敗；停用全文雜湊檢查 → 1 項失敗。
- `tools/keys/cyw-keys.test.mjs`：**5／5**。
  - BLAKE2b 與 node:crypto 及 RFC 參考值一致；
  - 簽發與撤銷規則（> 90 天、用途、序號遞增、竄改的憑證）；
  - 拒絕把私鑰寫進儲存庫。
- `cargo test`：
  - cyw-core **80 項**通過。新增：
    - 簽署鏈規則（過期、尚未生效、> 90 天、用途、依序號或金鑰 ID 撤銷、自簽憑證、根金鑰或 Pikara 金鑰當作簽署金鑰、撤銷清單回滾、竄改的憑證）；
    - 撤銷清單序號會被保存；
    - legacy 簽章在檔案、索引與憑證上都被拒絕；
    - CE 項目無法冒充官方軟體；
    - 條款清單：只用於索引的金鑰不能簽條款，範圍與簽章方式必須一致。
  - **跨實作驗證**：Worker 產生的鏈（根 → 憑證 → 索引），以及離線工具 `cyw-keys.mjs` 產生的鏈，都能在 Rust 中通過驗證；換一把根金鑰就失敗。
  - pikara-secure 16 項、cyw-cli 18 項通過；`tsc` 通過。

### 安全測試對照
| 攻擊類型 | 測試（實際執行） |
|---|---|
| 權限提升 | Worker `test/security/roles`、`accounts`（徽章與角色無法自行設定、step-up）、`ce`（審核者不能自審、作者之間互相隔離）；GUI 端到端：一般使用者無法改狀態、讀管理資料或審核；Rust：橋接無法呼叫憑證與同意相關端點。 |
| 帳號暴力破解 | Worker `security/accounts`：漸進式冷卻（共用 IP 不會誤鎖其他人，受害者也不會被其他 IP 的攻擊者鎖住）、每個 IP 的註冊上限、並行請求只有剛好上限數量成功；GUI 端到端：錯誤密碼被拒。 |
| 簽章偽造 | Rust：legacy 簽章、錯誤金鑰、竄改的索引、憑證或撤銷清單、根金鑰直接簽署；pikara-secure：12 項攻擊測試；Worker：`security/signing`、未簽章或簽錯的 release 被拒。 |
| 惡意更新 | pikara-secure：偽造或竄改的 update.json、降級與重放、檔案與 URL 綁定；`sign-offline.mjs` 用錯誤金鑰會中止；CE：索引回滾、撤銷清單回滾、已撤銷的簽署金鑰。 |
| CE 冒充官方 | Rust：使用官方 ID 或名稱（任何拼法）、保留的命名空間、索引中的 `source` 欄位 → 全部被排除或忽略；來源紀錄不符就拒絕處理；安裝資料夾與鎖檔分開。Worker：保留名稱、`claims_official` → 400。GUI：社群軟體一律標示「非 Pikara 官方軟體」。 |

### GUI 端到端（新簽署鏈）
- `tools/test/cyw-online-e2e.mjs`：**58／58，沒有主控台錯誤**。這次 CE 索引由一次性的離線根經過短期簽署金鑰簽署。
- `legal_check_updates`：CE 範圍經簽署鏈驗證通過；官方範圍尚未有 Pikara 金鑰的簽章，因此被拒（符合設計）。
- `ui-motion` 26／26。

### 跨平台
- CI（adacc73）：`test (windows-latest)`、`test (macos-15)`（ARM64）、`test (macos-15-intel)`、`test (ubuntu-22.04)` **全部通過**，涵蓋 cyw-core（含帳號、keyring、CE 與法律測試）、cyw-cli、pikara-secure 和 Worker 測試。本次提交也會跑同一組矩陣，結果以 PR 上的 CI 為準。
- 官方軟體免登入：安裝、更新與啟動的程式路徑完全不經過帳號模組；CI 的 `cyw` 網路測試在沒有帳號的情況下完成下載與安裝。

### 未驗證／需要你操作
- 實際的離線簽章儀式（你的 Pikara 金鑰、CE 根）以及刪除 Actions secrets，都需要你本人執行。
- 真正的 CE 安裝（公開且已簽章的 GitHub release）、Resend、Turnstile、OAuth：沒有建立任何雲端或付費資源。

## 2026-11-29 · 從官方產品 App 開啟反饋：`--open-feedback`／`cyw feedback` · Windows 11 x64
- 自動化測試：
  - Worker 20 個檔案、241 項通過。新增：沒有公開 repo 的官方產品（VeyraEngine）可以接受反饋，但 GitHub 同步、任務、發布紀錄都回傳 409 `no_repository`。
  - cyw-core 81 項通過（新增官方產品 ID 驗證：只接受內建的官方產品，拒絕 CE ID、網址、路徑與注入字串）。
  - cyw-cli 6＋13 項通過（新增：未知或 CE ID 回傳 3；非互動式終端機即使加上 `--yes` 也回傳 2、不送出，並附上官方連結）。
  - src-tauri 2 項通過；`tsc` 通過。
- GUI 實測（看不見的桌面，debug 版）：
  - 第二次執行 `--open-feedback runX`：程序以結束碼 0 結束，原本的 CYW 進入反饋頁並開啟撰寫視窗，預選 runX；全程只有 1 個程序。
  - 第二次執行 `--open-feedback ce:alice/Evil`：被拒絕，畫面不變。
  - 第一次啟動就帶 `--open-feedback PikaraScienceStudio`：直接開啟撰寫視窗並預選該產品。
    - 測試中發現的錯誤：殼層元件在設定載入期間會重新掛載，導致請求遺失。已改成等設定載入後才取用請求。
  - 已有一則反饋正在撰寫時，又收到另一個產品的請求：保留原本的草稿並提示原因；關閉草稿後再次請求，就會開啟新的產品。

## 2026-11-29 · v0.2.0-alpha 發布候選版準備 · Windows 11 x64
- **CI 失敗的原因**（be6a435，ubuntu-22.04、macos-15）：
  - `account-lifecycle.test.ts` 第 94 行預期 401，實際得到 200。
  - 原因在測試本身：「重放同一個 TOTP 碼」時重新計算了時間步。啟用 2FA 與重放之間如果剛好跨過 30 秒邊界，送出的其實是新的有效碼。
  - 修正：整個流程固定使用同一個時間步。伺服器的防重放邏輯沒有更動。
- **CE 加上停用旗標**（`cyw_core::ce::available()`：需要同時有線上服務網址與 CE 根公鑰；v0.2.0-alpha 正式版兩者都沒有）：
  - 沒有時，介面隱藏「官方／社群 CE」切換按鈕。
  - 如果已經在 CE 模式（例如用 `cyw mode ce` 切換），按鈕仍然顯示，但「社群 CE」停用，使用者可以切回官方。
  - `cyw mode ce` 可以切換，但會警告不會列出或安裝任何社群軟體。
- 自動化測試（實際執行）：
  - Worker 20 個檔案、241 項通過。
  - pikara-secure 16 項；cyw-core 81＋4 項；cyw-cli 6＋13 項；src-tauri 2 項，全部通過。
  - `tsc` 通過。
- 實機（看不見的桌面，debug 版，隔離資料夾）：
  - 沒有線上服務：`ce_status.available=false`，切換按鈕不存在，沒有錯誤提示。
  - 設定本機線上服務網址與一次性 CE 測試根：`available=true`，按鈕顯示且可用。
  - 已在 CE 模式且沒有線上服務：按鈕顯示，「社群 CE」停用。
  - CLI `cyw mode ce` 在沒有線上服務時印出警告。
- 各功能在發布候選版中的狀態（可用、停用、只用模擬服務測過）：見 `docs/feedback/README.md` 的「v0.2.0-alpha 發布候選版的功能狀態」。
- **未驗證**：
  - macOS、Linux 實機 GUI。
  - 真正的 GitHub、Resend、Turnstile、Cloudflare：都沒有建立，也沒有連線。

## 測試來源（test feed）：在不發布的情況下測試未發布的版本

用途：在不建立 GitHub release、不更動公開 `update.json`、不使用 Pikara 金鑰的情況下，端到端測試「CYW 安裝、更新某個產品到它的 RC」或「CYW 自身更新」。

- **只存在於測試用建置**：debug 版本，或加上 `--features test-feed` 建置的版本。正式版（`release.yml`、`rc.yml`）不啟用這個功能，`rc.yml` 也會檢查每個發布的 app 與 `cyw` 執行檔：只要出現 `PIKARA_CYW_TEST_FEED`、`PIKARA_CYW_TEST_RELEASES`、`PIKARA_CYW_TEST_CATALOG` 或 `PIKARA_CYW_SHARE_MIN`，該工作就會失敗。
- 實測：
  - 本機以 `cargo build --release` 建置的 `cyw.exe`，這些字串出現 0 次。
  - 加上 `--features test-feed` 建置的版本則有出現。

### 資料夾格式：`PIKARA_CYW_TEST_FEED=<資料夾>`

| 路徑 | 內容 |
| --- | --- |
| `catalog.json` | 產品清單，格式同 `crates/cyw-core/catalog/products.json`。ID 與內建產品相同時（不分大小寫）會**取代**內建項目，例如給 `PikaraScienceStudio` 一把一次性的 `minisignPublicKey`；其他 ID 則新增。只接受官方產品：`ce:` ID 或 `"source": "ce"` 一律拒絕。 |
| `releases/<owner>__<repo>.json` | 該 repo 的 releases，使用 GitHub API 格式（`tag_name`、`prerelease`、`body`、`assets[]` 的 `name`／`size`／`browser_download_url`／`digest`）。這個 repo 改用此檔案，其他 repo 仍照常連 GitHub。`draft: true` 也會列出。`browser_download_url` 可以寫相對路徑（例如 `assets/v0.4.0-alpha/x.zip`），或資料夾內的 `file:` 網址；資料夾以外的檔案一律拒絕。 |
| `assets/…` | 安裝包、`.sig`、`SHA256SUMS` |
| `update.json`、`update.json.sig`、`pubkey.txt`、`assets/<安裝包>` | CYW 自身更新（只有 `test-feed` 功能支援；由 `tools/test/upgrade/make-feed.mjs` 產生） |

- **驗證流程完全相同**：
  - SHA-256 會和 `digest`、`SHA256SUMS` 比對。
  - 簽章以 `catalog.json` 中該產品的公鑰驗證。
  - 任何一項失敗就不安裝，並回傳結束碼 4。
- **官方／CE 分離不變**：CE 套件只來自已驗證的 CE 索引，test feed 不能提供 CE 套件。公開的 feed 與真正的 Pikara 金鑰都不會被讀取或使用。
- 使用時，`cyw versions` 等指令會顯示「測試來源（PIKARA_CYW_TEST_FEED）」警告。

### 範例：Studio RC（安裝穩定版，再更新到 alpha RC）

```powershell
cargo build --release --features test-feed --manifest-path crates/cyw-cli/Cargo.toml
$env:PIKARA_CYW_DATA_DIR = "D:\t\studio-rc\cyw-data"
$env:PIKARA_CYW_ENV_KEY  = "Software\PikaraCYWTest\StudioRC"
$env:PIKARA_CYW_TEST_FEED = "D:\t\studio-rc\feed"
cyw versions PikaraScienceStudio
cyw download PikaraScienceStudio
cyw install PikaraScienceStudio@v0.4.0-alpha --use
cyw run PikaraScienceStudio -- --cli build-info
```

- 也可以不用 `--use`，改成用 `cyw update` 更新：
  1. 先在 `settings.json` 設定 `"channels": {"PikaraScienceStudio": "alpha"}`；
  2. 再執行 `cyw update PikaraScienceStudio`。
- 自動測試 `test_feed_installs_and_updates_a_bundled_product_to_its_rc`（`crates/cyw-cli/tests/multiversion.rs`）涵蓋了這個流程：
  - 安裝 v0.3.4，三項驗證都通過；
  - 尚未發布（draft）的 v0.4.0-alpha 會被列出，可以安裝並設為預設；
  - 被竄改的 v0.4.1-alpha 會被拒絕（結束碼 4）；
  - alpha 版使用獨立的 `alpha` 資料設定檔；
  - v0.3.4 仍保留。

## 2026-11-29～12-01 · v0.2.0-alpha 發布候選版（RC）

分支 `release/v0.2.0-alpha`，PR CreateYourWorld#3。最終的程式版本是 `b75c268`，之後的 commit 只改文件。

### 自動化測試
- 本機 Windows 11 x64：
  - cyw-core 99＋4 項通過。
  - cyw-cli 6＋14＋6 項通過（另有 1 項 GUI 測試資料準備，預設略過）。
  - src-tauri 2 項通過；前端 `tsc` 與 `vite build` 通過。
  - 開啟網路測試（`CYW_NET_TESTS=1`）時：
    - 真實 GitHub 的 runX 下載、執行與移除通過。
    - Pikara Science Studio v0.3.3／v0.3.4／v0.2.1-alpha 並存安裝、指定版本啟動（`--cli build-info` 回報正確版本）、`use`、`rollback` 通過。
- Mac mini M2 實機（macOS 27，arm64）：
  - cyw-core 94＋4 項通過；cyw-cli 6＋14 項通過（含真實 runX 網路測試）；多版本端到端 4 項通過。
  - 實機找到兩個問題：
    - 產品錯誤（已修正）：封存檔內資料夾與程式同名時，CYW 誤把資料夾當成程式啟動。
    - 測試程式錯誤（已修正）：測試路徑含空白。
- CI（`ci`，b75c268）：Windows、macOS 15 arm64、macOS 15 Intel、Ubuntu 22.04 全部通過。
- GUI（Windows，CDP，隔離資料夾，看不見的桌面）：版本管理頁 28／28 通過。

### RC 安裝包（`rc` 工作流程，run 46541197784）
- 三個平台都建置成功：Windows NSIS、macOS arm64 的 .app.tar.gz 與 .dmg、macOS x64 的 .app.tar.gz 與 .dmg。
- 每個 app 與 `cyw` 執行檔：
  - 都回報 `0.2.0-alpha`；
  - 都不含任何測試掛勾字串；
  - CI 沒有產生任何簽章。
- SHA-256 列在 `docs/release/v0.2.0-alpha.md`。

### 從 v0.1.3-alpha 升級（`upgrade-windows`，CI 的一次性 Windows 虛擬機）：21／21 通過
- **舊版本**：v0.1.3-alpha 原始碼（tag）加上 `tools/test/upgrade/v0.1.3-alpha-test-feed.patch`，以 NSIS 實際安裝到隔離的資料夾。
  - 這個修補只讓它改從本機的更新來源讀取 `update.json`，並改用一次性的測試金鑰。
  - 原因：正式發布的 v0.1.3 只信任公開的更新來源與內建的 Pikara 金鑰，無法指向本機的測試來源。
- **A．失敗時還原**：測試來源提供「0.2.0-alpha」，但安裝包其實是 0.1.3。
  - 0.1.3 在自動模式下偵測到更新並下載；GitHub digest 與簽章都驗證通過。
  - 關閉視窗時，只有一個 helper 執行安裝；它發現新程式回報的版本不對，於是還原舊版。
  - 安裝的版本仍是 0.1.3-alpha，並且能正常啟動。
- **B．實際升級**：測試來源提供 RC，安裝包就是上表的 `0c98e10d…`。
  - 0.1.3 自動偵測、下載，SHA-256 與簽章都驗證通過。
  - 關閉視窗時只有一個 helper 執行，紀錄為 `update applied`，安裝的版本變成 **0.2.0-alpha**。
  - 隨附的 `cyw` 回報 0.2.0-alpha。
  - 0.1.3 留下的 `installed.json` 在原地遷移為 schema 2：資料夾沒有搬動，預設版本與設定都保留。
  - `cyw versions CreateYourWorld` 被拒絕，並提示改用 `cyw self`。
  - 0.2.0 的視窗可以啟動並持續執行。
  - 舊的自身更新紀錄已從產品下載佇列（`downloads.json`）移除。
- **C．回復**：在 0.2.0 上重新安裝 0.1.3-alpha。
  - 版本回到 0.1.3-alpha，程式能啟動。
  - 0.1.3 正確讀取 0.2.0 格式的 `installed.json` 並改寫（刪掉程式已不存在的紀錄，其餘保留）。
  - 已知：0.1.3 改寫後，0.2.0 新增的欄位（固定預設版本、特意安裝的標記）會消失；再次升級後會依版本號重新推算。
- 證據：工作流程的成品 `upgrade-windows-evidence`，內含 report.json、helper 紀錄與各階段的狀態檔。

### 升級測試找到並已修正的問題
- **兩個 helper 同時執行**：
  - 情況：兩個 CYW 程序都暫存了更新時，兩個 helper 會同時把安裝程式安裝到同一個資料夾，造成執行檔損壞。
  - 0.2.0 的修正：helper 會先取得互斥鎖 `.apply.lock`，第二個 helper 不做任何變更就結束；每次啟動 helper 都使用自己的計畫檔。
- **失敗的更新在每次結束時重試**：
  - 情況：還原後重新啟動的 App 在自動模式下，會再次暫存同一個版本，並在每次關閉時重新套用。
  - 0.2.0 的修正：記錄失敗的版本，自動模式不再重試它；仍可手動更新，更新的版本也會照常提供。
- **0.1.3 本身無法修正（已發布）**：同時開兩個 CYW 視窗、或遇到有問題的更新時，可能出現上面兩種情況。0.2.0 之後的更新都由 0.2.0 的 helper 執行，不會再發生。
- **CI 的 macOS 建置偶爾失敗**：DMG 卸載失敗（`hdiutil: Resource busy`），與程式碼無關。`rc.yml` 與 `release.yml` 的建置步驟改為最多重試 3 次。

### 未測試
- macOS 的自身更新（.app.tar.gz 的升級流程）：沒有做端到端測試，只建置了安裝包。
- Linux：不支援自身更新。
- 正式金鑰的簽章流程：需要擁有者的離線金鑰；步驟見 `docs/release/v0.2.0-alpha.md`。
- 正式發布的 v0.1.3 執行檔，透過公開的更新來源升級：只能在正式發布後驗證。
