# legal/

> 草稿／待人工審核 · DRAFT — pending human review. Nothing in this folder is legal advice or in effect.

* `zh-TW/`, `zh-CN/`, `en/`: terms (`TERMS_OF_SERVICE.md`), privacy (`PRIVACY_POLICY.md`), community
  (`COMMUNITY_GUIDELINES.md`), developer (`DEVELOPER_AGREEMENT.md`), publishing (`PUBLISHING_POLICY.md`), notices
  (`THIRD_PARTY_NOTICES.md`) and security (`SECURITY.md`, a pointer to the root `SECURITY.md`).
* Facts come from `docs/privacy/DATA_INVENTORY.md`. Change the code and the inventory first, then the policy.
* `manifest.json`: every document × language with `version`, the SHA-256 of the exact file bytes, `status` and
  `scope` (`ce` for community, developer, publishing; `official` for the rest, which CE also uses).
  The CYW client embeds it at build time.

## Updating

```sh
node tools/legal/notices.mjs          # only when lockfiles changed: regenerates the dependency tables
node tools/legal/manifest.mjs         # rewrites the hashes
node tools/legal/manifest.mjs --check # CI: fails if any hash is stale
```

## Making a document effective (Owner only)

AI, scripts and CI never do this. The Owner, after review (ideally by a lawyer):

1. Resolves every 【待填寫：…】 and 待人工確認 item in all three languages.
2. Sets the document's `version` (e.g. `1.0.0`) in the file banner and removes the draft banner, then runs
   `node tools/legal/manifest.mjs`.
3. Edits `legal/manifest.json` by hand for those entries: `"status": "effective"`, `"version": "1.0.0"`,
   `"effective_at": <unix seconds>`. (The script keeps an Owner-set `effective` only while the file's hash is unchanged.)
4. Signs the manifest **on the Owner's own machine** with the right key — official scope with the Pikara key, CE scope
   with the CE root key (`docs/api/ACCOUNT_CE.md` §4):
   ```sh
   minisign -S -s "%USERPROFILE%\.pikara\signing\<key file>" -m legal/manifest.json -t "CYW legal manifest <date>"
   ```
   This writes `legal/manifest.json.minisig`. Verify with `minisign -V -p <public key> -m legal/manifest.json`.
   The private key never leaves `%USERPROFILE%\.pikara\signing\` (or GitHub Actions secrets) and is never committed.
5. Commits the documents, `manifest.json` and `manifest.json.minisig` together and announces the change.
