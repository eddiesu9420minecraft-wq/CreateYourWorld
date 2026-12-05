# Pikara 儲存 URI 規範（res:// vault:// cache:// temp://）

Create Your World 官方開發者規範。適用所有 Pikara 軟體與所有由 Create Your World 管理的軟體：RunLlama、Create Your World、PikaraScienceStudio、PikaraVoiceStudio、CraftServer、XAgent、RunX IDE。

共用實作：`crates/pikara-vfs`（Rust，MIT 授權，永久免費）。每個軟體都用同一個解析器，不再各自寫一套。

## 1. 四種位置

| URI | 意義 | 更新 | 解除安裝 | 清理 |
| --- | --- | --- | --- | --- |
| `res://` | 程式資源，隨程式一起發布 | 可被取代 | 刪除 | — |
| `vault://` | **永久資料**：資料庫、聊天紀錄、設定、模型、使用者作品、測試結果 | **絕不刪除、絕不覆寫** | **預設保留** | **排除** |
| `cache://` | 可重建或可重新下載的快取 | 可清除 | 可刪除 | 可清除 |
| `temp://` | 暫存檔 | 可刪除 | 可刪除 | 可刪除 |

> **`vault://` 代表「永久保存」，不代表「加密」。** vault 裡是一般檔案，放在一般資料夾，能讀這個資料夾的人就能讀這些檔案。這個名稱只保證：更新、解除安裝與清理不會刪掉它們。需要加密時，軟體要自己加密。

## 2. 名稱規則

- 格式：`<scheme>://<相對路徑>`，用 `/` 分隔，例如 `vault://models/org__m/a.gguf`。scheme 不分大小寫。
- 以下名稱一律拒絕：`..`、絕對路徑、磁碟代號（`C:`）、UNC（`\\server`）、任何 `:`、Windows 不能存的字元（`<>"|?*`、控制字元、結尾是 `.` 或空白），以及空路徑。
- 解析時會逐層檢查。路上遇到符號連結（symlink）或 Windows junction 就拒絕，所以根目錄裡被放進去的連結也帶不出根目錄。計算大小、搬移、複製時也都不跟隨連結。
- 能存名稱就存名稱（`vault://…`），不要存絕對路徑。使用者搬移 vault 之後，名稱仍然有效。

## 3. 每個軟體自己的根目錄

每個軟體有自己的一組根目錄（`<dir>` 是軟體的資料夾名稱，預設等於產品 ID）：

| scheme | Windows | macOS | Linux |
| --- | --- | --- | --- |
| `vault` | `%APPDATA%\<dir>` | `~/Library/Application Support/<dir>` | `$XDG_DATA_HOME/<dir>`（`~/.local/share/<dir>`） |
| `cache` | `%LOCALAPPDATA%\Pikara\<dir>\cache` | `~/Library/Caches/Pikara/<dir>` | `$XDG_CACHE_HOME/Pikara/<dir>` |
| `temp` | `%TEMP%\Pikara\<dir>` | `$TMPDIR/Pikara/<dir>` | `$TMPDIR/Pikara/<dir>` |
| `res` | 程式所在資料夾 | `<App>.app/Contents/Resources` | 程式所在資料夾 |

**使用者可以自選 vault 的實體位置**（例如移到更快的 SSD）：

- 預設位置裡的 `storage.json` 記錄新的位置，搬移在下次啟動、還沒有任何檔案被開啟時進行。
- 同一個磁碟上只改名，不複製。如果中途有一項改名失敗，已經搬過去的會全部改回來（rollback）。
- 跨磁碟時先完整複製並逐一核對大小，成功後才刪除舊的那份。複製失敗就刪掉新的那份，舊資料保持原樣。
- 新位置不能是程式資料夾、系統資料夾或磁碟根目錄，不能是連結，必須是空資料夾，也不能和目前的位置互相包含。

## 4. 舊名稱與遷移

- 舊的 scheme 可以註冊成別名，解析結果和新名稱**完全相同**。RunLlama 0.2.0-alpha 以前的 `ssd://` 就是 `vault://` 的別名。
- 儲存的舊名稱在啟動時自動改寫成新名稱，只改 scheme 前綴，後面的路徑一個位元組都不變：
  1. 設定檔先備份（`<檔名>.pre-vault.bak`）再改寫。只要有一個失敗，已經改過的全部從備份還原。
  2. 資料庫先做一份一致的備份（`VACUUM INTO`），再在同一個交易裡改寫。失敗時交易回滾，設定檔也一起還原。
  3. 使用者自己寫的文字（聊天內容、標題）不改。
- 遷移**絕不移動、複製或重新下載**模型或其他資料檔，也絕不刪除使用者資料。
- 遷移失敗時舊名稱照常可用，下次啟動會再試一次。

## 5. Create Your World 怎麼遵守

實作：`crates/cyw-core/src/vault.rs`。CYW 的每一次刪除都經過同一個 `DeleteGuard`。

- **更新程式不刪 `vault://`**：更新是在旁邊安裝新版本；取代版本資料夾、刪除暫存與舊備份、更新後自動移除舊版本，都會先問 guard。
- **解除安裝預設保留 `vault://`**：只刪程式資料夾，CYW 沒有任何會刪 vault 的選項。使用者想刪的話，自己刪那個資料夾。
- **清理排除 `vault://`**：清除 API 快取、外掛暫存、自我更新的備份，都經過 guard。

guard 知道的 vault 根目錄：

1. 產品目錄裡每個產品的 vault：`vault.dir`（預設是產品 ID），依第 3 節解析，加上 `storage.json` 指向的搬移後位置、`vault.env`（如果有設定），以及 `vault.paths` 列出的資料夾。
2. CYW 為各產品建立的分頻道資料（`<CYW 資料>/profiles`）。
3. CYW 保留給自己的 `<CYW 資料>/vault`。

刪除目標**等於、位於或包含**任何一個 vault 根目錄時就拒絕，什麼都不刪，錯誤訊息裡會有 `vault_protected`。比對時同時看寫出來的路徑和實際位置，所以指向 vault 的 junction、symlink 或大小寫不同的寫法都擋得住。刪除途中遇到的連結只刪連結本身，不進入它指向的地方。

### 產品目錄欄位

```json
{
  "id": "RunLlama",
  "vault": {
    "dir": "RunLlama",
    "env": "RUNLLAMA_DATA_DIR",
    "paths": []
  }
}
```

| 欄位 | 規則 |
| --- | --- |
| `vault.dir` | vault 預設資料夾名稱；省略時等於產品 ID |
| `vault.env` | 軟體會讀的環境變數，可直接取代 vault 根目錄（測試、可攜版） |
| `vault.paths` | 其他存放永久資料的絕對路徑（可用 `~/`） |

## 6. 軟體開發者要做的事

1. 使用者資料只放 `vault://`，可以重建的放 `cache://`。
2. 更新程式、解除安裝程式、清理功能都不能刪 `vault://`。刪除一律透過 `pikara_vfs::guard::DeleteGuard`。
3. vault 不能放在程式資料夾裡。
4. 設定頁要顯示 vault 的實際位置，並寫明「永久保存，不是加密」。
5. 從舊名稱遷移時要用 `pikara_vfs::migrate`，必須有備份和 rollback。

## 7. 測試要求

- 舊名稱與新名稱解析到同一個路徑。
- 路徑穿越、symlink 與 junction 都會被拒絕（Windows、macOS、Linux 都要測）。
- 搬移失敗時會 rollback。
- 更新程式與清理功能刪不掉 vault 資料，包括 vault 在程式資料夾裡面這種最糟的情況。
- 測試只用隔離的資料夾（CYW 用 `PIKARA_CYW_DATA_DIR`，RunLlama 用 `RUNLLAMA_DATA_DIR` 和 `RUNLLAMA_STORAGE_BASE`），絕不碰使用者的真實資料。
