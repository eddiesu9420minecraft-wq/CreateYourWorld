# 附屬資產（companion assets）

有些軟體除了主程式之外，還需要很大、或很少變動的檔案：資產包、AI 模型、資料庫、字型包……這些檔案不適合塞進執行檔。
CYW 的**附屬資產**機制讓產品在 catalog 宣告這些檔案；CYW 安裝或更新產品時會一起下載、驗證，放到產品找得到的地方。

機制是通用的：Pikara Science Studio 的資產包是第一個使用者，RunLlama、RunX IDE 和其他 Pikara 軟體用同一套設定即可，不需要改 CYW 的程式。

實作：`crates/cyw-core/src/companion.rs`（宣告、驗證、儲存區、放置、空間檢查）與 `downloads.rs`（下載、續傳、重試、安裝流程）。

## 1. catalog 格式

在 `crates/cyw-core/catalog/products.json` 的產品項目加上 `companions` 陣列（最多 16 項）：

```json
"companions": [
  {
    "id": "pikara-assets",
    "pattern": "^pikara-assets(?:_(?P<sha256>[0-9a-f]{16}))?\\.pak$",
    "platforms": [],
    "place": { "base": "launch-dir", "path": "pikara-assets.pak" },
    "env": "PIKARA_ASSET_PACK",
    "required": true,
    "since": "v0.4.0-alpha",
    "maxSize": 4294967296
  }
]
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `id` | 是 | 附屬檔的穩定識別名稱（`[A-Za-z0-9._-]`，最多 64 字元，產品內不重複，不分大小寫）。和主程式版本無關。 |
| `pattern` | 是 | 比對 release 檔名的正規表示式，**必須以 `^` 開頭、`$` 結尾**。一個 release 只能有**一個**檔案符合，多個符合會拒絕安裝（不猜）。`.sig` 檔不算。可用的具名群組見下方。 |
| `platforms` | 否 | 適用的平台：`windows`、`macos`、`linux`，或 `{os}-{arch}`（`windows-x86_64`、`macos-aarch64`、`linux-aarch64`…）。**空陣列或省略 = 全平台共用同一個檔案。** |
| `place` | 二選一 | 放在已安裝版本資料夾裡的位置。`base`：`launch-dir`（預設，主程式所在資料夾；macOS `.app` 則是放 `.app` 的那個資料夾，CYW 不會寫進已簽章的 bundle）或 `install-dir`（版本資料夾本身）。`path`：相對路徑，以 `/` 分隔，不可有 `..`、絕對路徑、`\`、`:`、`.app`。 |
| `env` | 二選一 | CYW 啟動產品時設定的環境變數，值是檔案的絕對路徑。名稱須為大寫英數與底線；不可用 `PATH`、`HOME`、`TEMP`、`LD_*`、`DYLD_*`、`PIKARA_CYW_*`、`PIKARA_SHARED_*` 等，也不可和產品的 `data.env` 相同。 |
| `required` | 否 | 預設 `true`：release 缺少這個檔案就**不能安裝**（避免裝出一個缺資產的版本）。`false`：沒有就略過。 |
| `since` | 否 | 比這個版本舊的 release 沒有這個附屬檔（例如舊版 Studio 不需要資產包）。 |
| `maxSize` | 否 | 檔案大小上限（位元組）；超過就拒絕。 |

`place` 和 `env` 至少要有一個，兩個都設最保險。宣告格式不正確時，CYW 會拒絕安裝，不會猜測意圖（`companion::validate`；`every_bundled_declaration_is_valid` 測試會檢查內建 catalog）。

### 檔名中的具名群組

- `(?P<version>…)`：附屬檔自己的版本標籤，只用來顯示。
- `(?P<sha256>…)`：檔案 SHA-256 的十六進位**前綴**。CYW 會檢查它確實是實際 SHA-256 的開頭，不符就拒絕；沒有 `version` 群組時也拿來當版本標籤。

### 主程式不會誤選附屬檔

任何符合某個 `companions[].pattern` 的檔案，都不會被當成主程式安裝檔（包括沒有明確規則、靠推測選檔的產品）。不需要再把它加進 `ignoreAssets`。

## 2. 發布端要做的事

1. 把附屬檔上傳到同一個 GitHub release（每個 release 都要上傳，即使內容沒變；內容沒變時 SHA 相同，CYW 不會重新下載）。
2. 把它列進 release 的 `SHA256SUMS.txt`（`sha256sum` 格式）。GitHub 也會自動記錄 `digest`。
3. 產品在 catalog 設了 `minisignPublicKey` 時，**附屬檔也必須附上 `<檔名>.sig`**（和主程式同一把金鑰簽）。

CYW 對附屬檔的驗證**不比主程式寬鬆**：

| 檢查 | 規則 |
|---|---|
| GitHub digest | 有就必須相符。 |
| `SHA256SUMS` | 有列出就必須相符；產品設了 `requireChecksumFile` 時必須列出。 |
| 至少一個 SHA-256 依據 | digest 和 SHA256SUMS 至少一個通過；兩者都沒有就**拒絕**（主程式在沒有任何依據時只標示「未驗證」，附屬檔不允許）。 |
| digest 與 SHA256SUMS 一致 | 兩者不同就在下載前拒絕。 |
| 簽章 | 產品有公鑰：`.sig` 必須存在且有效（prehashed minisign，舊式 legacy 簽章也拒絕）。產品沒有公鑰：標示「未設定」，與主程式相同。 |
| 檔名中的內容 ID | `sha256` 群組必須是實際 SHA-256 的前綴。 |

網路安全與主程式完全相同：只接受 GitHub 主機白名單上的 HTTPS 網址（DoH、TLS、`pikara-secure` 的檢查都不變）；附屬檔與其 `.sig` 的網址在排入工作時就檢查。CE（社群）軟體目前不能宣告附屬檔（CE 索引沒有這個欄位）。

## 3. CYW 怎麼處理

順序（`downloads::process`）：

1. **空間檢查**：排入工作時和開始時各檢查一次。按磁碟（volume）加總：主程式下載量、安裝量（單一執行檔 1 倍、壓縮檔／安裝程式估 3 倍）、尚未在儲存區的附屬檔（扣掉已下載的 `.part`），再保留 32 MiB。不足時明確報錯（「磁碟空間不足：… 需要 X，目前只有 Y 可用……已安裝的版本沒有變動」），不下載任何東西。
2. 下載並驗證主程式（不變）。
3. **附屬檔**，逐一：
   - 由 digest／SHA256SUMS 得知預期的 SHA-256。儲存區已有這個內容（大小相符）時，**重新計算 SHA-256 並重跑全部驗證**（包含簽章），通過就直接使用，狀態 `reused`，不下載。重新驗證失敗（檔案在磁碟上被改過）就丟掉，重新下載。
   - 否則下載到 `<data>/downloads/companion-<id>-<sha256>.part`：支援 HTTP Range **斷點續傳**；失敗時自動**重試**（共 4 次，間隔 1、2、4 秒），每次都從 `.part` 繼續。暫存檔以內容命名，所以中斷後下一次執行（甚至是下一個版本的更新，只要內容相同）都會接著下載。
   - 驗證失敗：刪除檔案，整個工作失敗，**什麼都不安裝**。
   - 通過：移入內容定址的儲存區 `<data>/companions/blobs/<sha256>`。
4. 安裝主程式（暫存資料夾 → 原子改名，不變）。
5. **放置**：在新版本資料夾的宣告位置建立指向儲存區的 **hard link**（無法建立時才複製，並先檢查空間）。若安裝套件本身已經有同名檔案，拒絕覆蓋。
6. 寫入安裝紀錄（每個版本記下它的附屬檔：id、版本、SHA-256、大小、位置、驗證結果）。

步驟 4–6 任何一步失敗：新版本資料夾會被刪除、不寫紀錄，**所有已安裝的版本（含預設版本）維持原狀**。已驗證的附屬檔留在儲存區當快取（24 小時內不清除），重試時不必再下載。

### 儲存區與共用

- `<data>/companions/refs.json` 記錄每個內容被哪些版本（`產品@版本`）使用。多個版本、甚至多個產品使用同一內容時只存一份。
- 解除安裝或保留政策刪除某個版本時，移除它的參照；沒有人使用的內容立即刪除。沒被任何版本使用過的快取（例如安裝失敗留下的）24 小時後在下一次清理時刪除。
- 注意：hard link 共用同一份資料。產品**不應修改**放在安裝資料夾裡的附屬檔；如果被改了，CYW 下次重用前的重新驗證會發現並重新下載。

### 啟動

`cyw run` 與 GUI 的「開啟」會：

- 拒絕啟動附屬檔驗證紀錄有失敗項目的版本；
- 放置的檔案不見時，從儲存區還原（先確認 SHA-256）；儲存區也沒有時拒絕啟動，提示重新安裝該版本；
- 設定宣告的環境變數（不經過 shell）。

## 4. Pikara Science Studio 的設定

| 項目 | 設定 |
|---|---|
| 檔名 | `pikara-assets.pak`，或 `pikara-assets_<pack id>.pak` |
| **pack id** | **`.pak` 檔案 SHA-256 的前 16 個十六進位小寫字元**。CYW 會檢查它和實際 SHA-256 相符。不帶 pack id 也可以。同一個 release 只能有其中一種。 |
| 平台 | 全平台共用同一個檔案 |
| 放置 | 主程式旁邊（`launch-dir/pikara-assets.pak`）：Windows 可攜版 → `PikaraScienceStudio.exe` 旁；NSIS → `Pikara Science Studio.exe` 旁；Linux → `PikaraScienceStudio/PikaraScienceStudio` 旁；macOS → `.app` 旁（不寫進 bundle） |
| 環境變數 | `PIKARA_ASSET_PACK`（所有平台都設；macOS 靠這個，因為檔案不在 `../Resources/`） |
| `since` | `v0.4.0-alpha`（v0.3.x 沒有資產包） |
| `required` | 是：v0.4.0 以後的 release 少了資產包就不能安裝 |
| `maxSize` | 4 GiB |
| 驗證 | 目前 Studio 在 catalog 沒有簽章公鑰 → digest + SHA256SUMS（至少一個必須通過）。之後加上公鑰時，`pikara-assets*.pak.sig` 就變成必要。 |

Studio 自己找資產包的順序裡，`PIKARA_ASSET_PACK` 和「執行檔旁的 `pikara-assets.pak`」這兩個位置，CYW 都會提供，所以不需要改 Studio 的程式。

## 5. 其他產品的範例

各平台不同的模型執行環境，加上全平台共用、可選的模型：

```json
"companions": [
  {
    "id": "llama-runtime",
    "pattern": "^llama-runtime-win-x64\\.zip$",
    "platforms": ["windows-x86_64"],
    "place": { "base": "install-dir", "path": "runtime/llama-runtime.zip" },
    "env": "RUNLLAMA_RUNTIME_ARCHIVE"
  },
  {
    "id": "llama-runtime",
    "pattern": "^llama-runtime-linux-x64\\.tar\\.gz$",
    "platforms": ["linux-x86_64"],
    "env": "RUNLLAMA_RUNTIME_ARCHIVE"
  },
  {
    "id": "starter-model",
    "pattern": "^starter-(?P<version>[0-9.]+)\\.gguf$",
    "env": "RUNLLAMA_STARTER_MODEL",
    "required": false,
    "maxSize": 8589934592
  }
]
```

（`id` 在產品內不可重複，所以上例實際使用時要命名成 `llama-runtime-win`、`llama-runtime-linux`；同一個環境變數也只能宣告一次。這兩條限制都由 `validate` 檢查。）

附屬檔的格式（zip、pak、gguf…）由產品自己處理；CYW 只負責把驗證過的檔案原樣交給它，不解壓縮。

## 6. 測試

- 單元測試：`cargo test --lib companion`、`downloads::transfer_tests`（在 `crates/cyw-core`）。
- 端對端（實際的 `cyw` 命令列，test-feed 建置，不開視窗）：

  ```
  cargo build --release --features test-feed   # 在 crates/cyw-cli
  node tools/test/companion/companion-e2e.mjs crates/cyw-cli/target/release/cyw.exe <空的工作資料夾>
  ```

  全部在獨立的 `PIKARA_CYW_DATA_DIR`、`PIKARA_CYW_TEST_FEED` 中執行；簽章情境使用執行時產生、只存在記憶體中的一次性金鑰。`PIKARA_CYW_TEST_FEED_CUT=<位元組>` 只存在於 test-feed／debug 建置，讓測試來源每次傳到該大小就中斷，以測試續傳與重試。
