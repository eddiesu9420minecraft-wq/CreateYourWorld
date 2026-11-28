# 金鑰與信任根（Create Your World）

狀態：設計與工具已完成並經過測試；**正式金鑰都尚未由 Owner 產生**。正式 CE 根金鑰也未設定（`CE_ROOT_PUBKEY = None`），因此目前任何 CE 軟體都無法安裝。

## 三把（類）金鑰

| 金鑰 | 存放位置 | 可以簽署 | 絕不可以 |
|---|---|---|---|
| **Pikara 官方根（發布金鑰）** `13216449EEB947A5` | **只在 Owner 的離線環境**（加密的 Tauri／minisign 金鑰檔，需要密碼）。 | CYW 安裝包、`update.json`、官方法律文件清單。 | 放進 GitHub Actions、Worker 或任何雲端服務；簽署任何 CE 內容。 |
| **CE 根（離線）** | **只在 Owner 的離線環境**。 | 「CE 簽署金鑰憑證」與「撤銷清單」。 | 直接簽署索引或條款（客戶端會拒絕）；放上任何伺服器；與 Pikara 金鑰相同（客戶端會拒絕）。 |
| **CE 簽署金鑰（短期）** | Worker Secret `CE_SIGNING_KEY`。 | CE 軟體索引（`ce-index`）、CE 條款清單（`ce-legal`），範圍以憑證授權的用途為限。 | 有效期超過 90 天；被撤銷後繼續使用；等於根金鑰或 Pikara 金鑰。 |

作者金鑰：每位 CE 作者各自的 minisign 金鑰，經平台審核後列入已簽章的索引，用來簽署該作者的發布檔。

## 客戶端驗證（`pikara_secure::chain`、`cyw_core::ce`、`cyw_core::legal`）
每次載入 CE 索引都會依序驗證以下各點；從磁碟快取讀回時也一樣：
1. 撤銷清單由 **CE 根**簽署，序號不低於曾見過的最大值（防回滾，序號存放在 `data/ce/state.json`）。
2. 憑證由 **CE 根**簽署，類型與版本正確，具備所需用途，`not_before ≤ now ≤ not_after`（容許 5 分鐘誤差），有效期 ≤ 90 天。
3. 憑證的 serial 與 key id 都不在撤銷清單中。
4. 簽署金鑰不是 CE 根，也不是 Pikara 金鑰。
5. 索引（或條款清單）由該簽署金鑰簽署，且必須是 prehashed 簽章（legacy `Ed` 格式一律拒絕）。
6. 索引序號不倒退。

官方條款清單只接受 **Pikara 金鑰**的簽章。伺服器只是原封不動地提供 Owner 離線簽好的位元組，本身不持有任何根金鑰。
條款全文的 SHA-256 必須與已簽章清單中的值相符，否則拒絕。

## 離線作業流程（Owner）

工具：`tools/keys/cyw-keys.mjs`（Node，不需網路；不會在儲存庫內寫入私鑰，也不會印出私鑰）。

```powershell
# 1) 一次性：產生 CE 根（存放在加密的離線媒體）
node tools/keys/cyw-keys.mjs keygen --out E:\offline\cyw-ce-root --label "CYW-CE root"
#    把 E:\offline\cyw-ce-root.pub 的公鑰填入 crates/pikara-secure/src/keys.rs 的 CE_ROOT_PUBKEY（需要一次 CYW 版本更新）

# 2) 每次輪替（建議每 30 天，最長 90 天）：新的簽署金鑰＋憑證
node tools/keys/cyw-keys.mjs keygen --out E:\offline\ce-signing-2026-12 --label "CE signing 2026-12"
node tools/keys/cyw-keys.mjs issue-cert --root E:\offline\cyw-ce-root.key --signing-pub E:\offline\ce-signing-2026-12.pub --serial 12 --days 30
#    輸出 → Worker 變數 CE_SIGNING_CERT；簽署私鑰 → `wrangler secret put CE_SIGNING_KEY`（部署需經你批准）

# 3) 撤銷（金鑰外洩或提前輪替）：序號必須遞增
node tools/keys/cyw-keys.mjs revoke --root E:\offline\cyw-ce-root.key --sequence 4 --from revocations-3.json --serial 11 --reason compromised
#    輸出 → Worker 變數 CE_REVOCATIONS。客戶端下次取得索引時，就會拒絕被撤銷的金鑰及其快取

# 4) 官方條款清單（Pikara 金鑰離線簽署）
node tools/keys/cyw-keys.mjs official-manifest --out E:\offline\legal
npx tauri signer sign -f E:\offline\pikara.key E:\offline\legal\legal-manifest-official.json
node tools/keys/cyw-keys.mjs combine-official --manifest E:\offline\legal\legal-manifest-official.json --sig E:\offline\legal\legal-manifest-official.json.sig
#    輸出 → Worker 變數 LEGAL_MANIFEST_OFFICIAL_SIGNED
```

## 發布（Pikara 金鑰不進 CI）
1. 推送 tag：CI 只建置**未簽章**的安裝包，並上傳到 Draft release（`.github/workflows/release.yml`；如果 CI 產生了 `.sig`，工作會直接失敗）。
2. 在離線環境執行：`node tools/release/sign-offline.mjs vX.Y.Z --key <pikara.key> [--upload]`。
   - 逐一簽署並用 CYW 內建的公鑰驗證，再產生 SHA256SUMS 與 `update.json` 並簽署。
   - 加上 `--upload` 才會上傳簽章。
   - 只要用錯金鑰，就會在驗證階段中止，不會上傳任何東西（已用一次性的金鑰實測）。
3. 經你審核後，手動執行 release workflow（workflow_dispatch）：重新驗證所有簽章後，才會公開並更新 `update.json`。
   - 這個工作使用 `environment: release`。建議在 repo 設定中把這個環境加上「需要審核者」；這屬於 repo 設定變更，需要你本人操作。

**你需要做的事**：從 GitHub Actions secrets 移除 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。新的流程已經不再使用它們，留在雲端只會徒增風險。如果懷疑金鑰曾經外洩，請改為換發新的 Pikara 金鑰，這需要發布一個帶新公鑰的版本。
