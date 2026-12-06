# 附屬資產（companion assets）測試報告

- 日期：2026-12-06
- 分支：`feat/companion-assets`（從 `origin/main` 48d024e，v0.2.0-alpha）
- 機器：Windows 11 x64（開發機，使用者正在使用：全程只用命令列，沒有開任何視窗）
- 工具：rustc 1.99.1、Node 26.13.1
- 格式說明：[`companion-assets.md`](companion-assets.md)

**沒有使用正式 feed、正式金鑰，也沒有發布任何東西。** 所有 CLI 測試都在獨立的 `PIKARA_CYW_DATA_DIR`、`PIKARA_CYW_TEST_FEED`（`D:\t\cyw-companion-e2e\story*\`）與 `PIKARA_CYW_ENV_KEY` 中執行；簽章情境的金鑰在測試執行時產生，只存在記憶體中。

## 1. 自動化測試（`cargo test`）

| 套件 | 結果 |
|---|---|
| `cyw-core` lib | 130 passed（新增 15 項，見下） |
| `cyw-core` `plugin_index_security` | 4 passed |
| `cyw-cli`（單元、`cli.rs`、`multiversion.rs`） | 6 + 15 + 6 passed，1 ignored（原本就 ignore） |

新增的單元測試：

| 測試 | 驗證什麼 |
|---|---|
| `studio_declares_one_shared_asset_pack_for_every_platform` | Studio 的宣告在 5 種平台都選到同一個 `pikara-assets.pak`；pack id 形式；`.sig` 會被找到；資產包絕不會被當成主程式 |
| `required_since_and_ambiguity` | v0.4.0 缺資產包 → 拒絕；v0.3.4（早於 `since`）不需要；兩個候選 → 拒絕；相似檔名不算 |
| `per_platform_and_optional_companions` | 各平台不同的附屬檔、全平台共用、`required:false`、`maxSize` |
| `malformed_declarations_are_refused` | 未錨定的 pattern、`..`／絕對路徑／`\`／`.app` 位置、`PATH`／`LD_PRELOAD`／`DYLD_*`／`PIKARA_CYW_*`／產品資料變數、重複 id 或變數、未知平台、無效 `since` |
| `every_bundled_declaration_is_valid` | 內建 catalog 的所有宣告都合法 |
| `sha256_proofs_must_exist_agree_and_match` | 沒有任何 SHA-256 依據 → 拒絕；只有 SUMS 或只有 digest → 通過；竄改 → 兩項都失敗；digest 與 SUMS 不一致 → 下載前拒絕；`requireChecksumFile`；SUMS 無法下載 → 失敗 |
| `pack_id_in_the_name_must_prefix_the_sha256` | pack id 與 SHA-256 不符 → 拒絕 |
| `signature_is_mandatory_when_the_product_has_a_key` | 有公鑰：有效簽章通過；別的金鑰、別的內容、legacy 簽章、`.sig` 無法下載、沒有 `.sig`、竄改後的檔案 → 全部失敗 |
| `store_is_content_addressed_and_shared_by_versions` | 兩個版本共用一份；重複加入不重複存；同大小但內容損毀的 blob 會被取代；刪一個版本保留、刪最後一個才刪除 |
| `fresh_orphans_survive_a_release_old_ones_do_not` | 未被參照的快取 24 小時內保留 |
| `placement_bases_and_no_overwrite` | launch-dir（Linux 子資料夾）、macOS `.app` 旁、install-dir 子資料夾、拒絕覆蓋套件內的檔案、拒絕安裝資料夾外的位置 |
| `launch_env_points_at_the_pack_and_repairs_a_deleted_link` | 環境變數；被刪的放置檔從儲存區還原；兩處都沒有 → 拒絕啟動；驗證紀錄失敗 → 拒絕啟動 |
| `space_is_added_up_per_volume` | 依磁碟加總、保留空間、錯誤訊息；實際量測本機磁碟 |
| `interrupted_copy_resumes_from_the_part_file` | 每次 1 MiB 就中斷：4 次分別從 0、1、2、3 MiB 繼續，結果逐位元組相同；過長的 `.part` 被丟棄；取消立即停止 |
| `retry_back_off` | 重試間隔 1、2、4、8 秒 |

## 2. 端對端：實際的 `cyw` 命令列（test-feed 建置）

```
cd crates/cyw-cli && cargo build --release --features test-feed
node tools/test/companion/companion-e2e.mjs crates/cyw-cli/target/release/cyw.exe D:\t\cyw-companion-e2e
```

- 產品：**內建 catalog 的 PikaraScienceStudio 項目**（含本 PR 加的 `companions` 宣告）。情境 1 沒有覆寫 catalog；情境 2 只加上一次性公鑰和 `requireChecksumFile`。（情境 1h 為了宣告 50 TB 的檔案，暫時拿掉 4 GiB 的 `maxSize`。）
- 「主程式」是用 rustc 編譯的小程式，會印出 `PIKARA_ASSET_PACK`、檔案大小、檔頭是否為 `PKPAK1\n`、執行檔旁是否有同一個檔案。
- 資產包：兩個 120 MiB、`PKPAK1` 格式的檔案（內容隨機）。
- 結果：**40／40 通過**。

### 情境 1：Studio 現況（catalog 沒有簽章公鑰）

| # | 情境 | 結果 |
|---|---|---|
| 1a | 安裝 v0.3.4（早於 `since`） | 通過：沒有附屬檔，照常安裝 |
| 1b | **安裝** v0.4.0 + 資產包 | 通過：下載 120 MiB，GitHub digest ✓、SHA256SUMS ✓、簽章「未設定」；放在 exe 旁，是儲存區的 hard link（`fsutil hardlink list` = 2）；啟動時 `PIKARA_ASSET_PACK` 指向它，檔頭正確，與 exe 旁的檔案是同一個 |
| 1c | **主程式更新、資產沒變**（v0.4.1，以 `pikara-assets_<sha前16>.pak` 重新上傳） | 通過：狀態 `reused`，**沒有下載**（沒有 `.part`），重新驗證後直接使用；仍只有一份，多一個 hard link；pack id 檢查通過 |
| 1d | **下載中斷**：資產變更（v0.4.2），測試來源每 20 MiB 斷線 | 通過：自動重試 3 次（間隔 1、2、4 秒），每次分別從 20、40、60 MiB 繼續；4 次後失敗並保留 80 MiB 的 `.part`，結束碼 5；v0.4.1 仍是預設且能啟動 |
| 1e | **續傳**：再執行一次（不再斷線） | 通過：從 80 MiB 繼續（`resumedFrom` = 83886080）完成；`.part` 移入儲存區；v0.4.2 啟動時拿到新資產包 |
| 1f | **重試**：新的資產（v0.4.3），每 50 MiB 斷線 | 通過：同一次指令內 3 次嘗試完成 |
| 1g | **竄改的附屬檔**（digest、SHA256SUMS 都是原檔的） | 通過：**拒絕，結束碼 4**；下載檔已刪除；沒有安裝 v0.4.4；儲存區沒有它 |
| 1h | **空間不足**：資產包宣告 50 TB | 通過：開始下載前報錯「磁碟空間不足：…需要 50.0 TB（另保留 32.0 MB），目前只有 226.0 GB 可用……已安裝的版本沒有變動」；沒有任何下載 |
| 1i | **安裝失敗時保留舊版**：資產包已下載並驗證，之後的安裝程式什麼都沒裝 | 通過：「安裝失敗（原有版本未受影響）」；沒有留下 v0.4.6 資料夾或紀錄；儲存區沒有 v0.4.6 的參照；原預設版本照常啟動、資產包正常 |
| 1j | 解除安裝 | 通過：所有參照移除、已安裝版本用的內容都刪除；只剩 1i 留下的未參照快取（24 小時內保留供重試） |

### 情境 2：簽章必須通過（一次性測試金鑰）

| # | 情境 | 結果 |
|---|---|---|
| 2a | 主程式與資產包都由 catalog 金鑰簽署 | 通過：兩者簽章都 `passed`；啟動找得到資產包 |
| 2b | 資產包沒有 `.sig`（SHA-256 正確） | 通過：**拒絕，結束碼 4**（「產品要求簽章，但附屬檔 … 缺少 .sig 檔」） |
| 2c | 資產包由另一把金鑰簽署 | 通過：**拒絕，結束碼 4**；下載檔已刪除 |
| 2d | `requireChecksumFile` 但 SHA256SUMS 沒列出資產包 | 通過：拒絕 |
| 2e | 新主程式、同一個資產包 | 通過：`reused`，對儲存區的檔案**重新驗證簽章**（passed），沒有下載 |
| 2f | 儲存區的資產包在磁碟上被改了 1 個位元組 | 通過：重新驗證發現不符，重新下載並驗證；v0.4.5 啟動時資產包正確 |

## 3. 需求對照

| 需求 | 實作 | 測試 |
|---|---|---|
| 1. 多個附屬檔、跨平台（各平台不同或全平台共用） | `companions[]`、`platforms` | `per_platform_and_optional_companions`、`studio_declares…` |
| 2. 與主程式版本分開；資產沒變不重下載 | id + 內容（SHA-256）；`version`／`sha256` 群組 | 1c、2e |
| 3. SHA-256 + 簽章；有公鑰時 `.sig` 必要；不弱化 | `companion::evaluate`（比主程式更嚴：至少一個 SHA-256 依據） | `sha256_proofs…`、`signature_is_mandatory…`、1g、2b–2d |
| 4. 斷點續傳、失敗重試 | `downloads::transfer`（HTTP Range）＋4 次重試 | `interrupted_copy…`、1d–1f |
| 5. 已安裝且正確的不重下載（內容定址、多版本共用） | `<data>/companions/blobs/<sha256>`、`refs.json`、重用前重新驗證 | `store_is_content_addressed…`、1c、2e、2f |
| 6. 失敗時保留原版本 | 先下載驗證全部，再安裝；放置或紀錄失敗就移除新版本 | 1d、1g、1h、1i |
| 7. 安裝前檢查空間 | `companion::check_space`（依磁碟加總） | `space_is_added_up_per_volume`、1h |
| 8. 保留既有安全機制 | 附屬檔網址走同一個 GitHub 白名單檢查；HTTP 用同一個 DoH／TLS client；主程式驗證流程沒有改動 | 既有測試全部通過 |

## 4. 沒有測試／限制

- **真正的 HTTPS 續傳**：HTTP Range 的程式碼路徑沿用既有的 `fetch_to`（只重構成 `transfer`，邏輯不變）。這次的續傳／重試是用 test-feed 的本機檔案來源測的（同樣從 `.part` 的長度繼續）。沒有連到 GitHub 實際下載大檔再中斷。
- **macOS、Linux**：只有單元測試涵蓋（放置位置、`.app` 處理、volume 判斷的 Unix 分支未在實機執行）。CI 會在四個平台跑單元測試。
- **真正的 Studio v0.4.0**：沒有用真的 Studio 執行檔驗證它讀得到資產包（RC 尚未完成），只用了印出環境的測試程式。Studio 的搜尋順序裡 `PIKARA_ASSET_PACK` 和「exe 旁」兩個位置都由 CYW 提供。
- **GUI**：安裝流程在共用核心裡，GUI 也會下載附屬檔，但下載畫面還沒有顯示附屬檔的進度（只有 `JobInfo.companions` 資料）。沒有開視窗測試。
- **NSIS 真實安裝程式**：1i 用的是一個什麼都不裝的假安裝程式，只用來製造「安裝失敗」。
- hard link 共用同一份資料：產品若修改安裝資料夾裡的附屬檔，所有共用的版本都會受影響；CYW 在下次重用前會發現並重新下載，但已安裝版本裡的連結仍指向被改過的資料（Studio 自己會逐檔驗證 SHA-256）。
- 執行中的程式開著資產包時，Windows 可能無法刪除儲存區中的舊檔；這種情況下清理會留到下一次。
