# CYW Account, Official/CE dual mode, Developer Center, Legal consent, Anti-abuse — contract v1

Extends `docs/feedback/API.md` (same error format, same backend: Cloudflare Worker + D1 + R2, **local-only until the user
approves deployment**). Decisions recorded 2026-11-28:
- Accounts are needed **only for online services**: feedback, comments, votes, Developer Center, CE publishing, CYWS publishing.
  Browsing / installing / updating / launching official software and launching installed CE software never need an account
  and work offline.
- Email provider: **Resend** (HTTPS API). Locally: built-in dev mailbox (`GET /v1/dev/mailbox`, `ENVIRONMENT=development` only).
- One app, one installer, one data dir. Official vs CE is a **source** carried by every catalog entry, job and installed record;
  the UI mode only picks defaults. Trust is never chosen by the mode.
- Nothing about accounts is stored on GitHub. GitHub = source hosting, public distribution, optional login/ownership proof.

## 1. Accounts

Identifiers: `user_id` = ULID, immutable. Email normalized (`trim`, lowercase; no provider-specific dot/plus stripping) with a
UNIQUE index. Nickname public, changeable, not unique, never used for ownership. Email, IP and last-login data are never
returned by public endpoints.

Passwords: Argon2id (m = 19 MiB, t = 2, p = 1, 16-byte random salt, encoded PHC string). Length 10–256, checked against a
small built-in common-password list. Never logged.

Tokens: access token 15 min (opaque, SHA-256 stored); refresh token 30 days, **rotated on every use**; reuse of an old refresh
token revokes that device. One `devices` row per refresh-token family (name, created, last_used, platform; no IP stored).
Header `Authorization: Bearer <access>`.

| endpoint | body → result |
|---|---|
| `POST /v1/account/register` | `{email, password, nickname, human_id, consents:[{doc, version, sha256, language}]}` → **202** `{status:"check_email"}` always (no enumeration; an existing address gets a "someone tried to register" mail). Requires consents for `terms` + `privacy` current versions. |
| `POST /v1/account/verify-email` | `{token}` → `{verified:true}` |
| `POST /v1/account/resend-verification` | `{email}` → 202 |
| `POST /v1/account/login` | `{email, password, device_name, platform, human_id?}` → `{access_token, refresh_token, expires_in, device_id, user}` or `{mfa_required:true, mfa_token}`. Unverified email → 403 `email_unverified`. |
| `POST /v1/account/login/2fa` | `{mfa_token, code? , recovery_code?}` → tokens |
| `POST /v1/account/refresh` | `{refresh_token}` → new pair |
| `POST /v1/account/logout` | revokes current device |
| `GET /v1/account/devices` / `DELETE /v1/account/devices/:id` | device list / remote logout |
| `POST /v1/account/password/forgot` | `{email, human_id}` → 202 |
| `POST /v1/account/password/reset` | `{token, password}` → revokes all devices |
| `POST /v1/account/password/change` | step-up; `{password}` |
| `POST /v1/account/2fa/setup` → `{secret, otpauth_uri}`; `POST /v1/account/2fa/enable {code}` → `{recovery_codes[10]}`; `POST /v1/account/2fa/disable` (step-up) |
| `POST /v1/account/reauth` | `{password, code?}` → `{step_up_token, expires_in:600}`; send as `X-Step-Up` for: publish/submit, review decisions, key changes, role/permission changes, password/2FA changes, account deletion |
| `GET /v1/account/me` | `{user:{user_id, nickname, email, email_verified, twofa, roles[], developer|null, github|null, created_at}}` (private) |
| `PATCH /v1/account/profile` | `{nickname?, bio?, avatar_url? (https only), homepage? (https only)}` |
| `GET /v1/users/:user_id` | public profile `{user_id, nickname, avatar_url, bio, homepage, badges[], developer:{namespace, verified}|null}` |
| `GET /v1/account/export` | all personal data as JSON (profile, consents, devices, feedback, comments, votes, developer records) |
| `POST /v1/account/delete` | step-up → `{deleted:true}`; 409 `owns_software` if sole owner of a listed CE software. PII removed, authored content kept as "已刪除的使用者". |
| `POST /v1/account/device-login/start` | `{}` → `{device_code, user_code, interval, expires_in}` (for `cyw` CLI / headless) |
| `POST /v1/account/device-login/approve` | (signed in, step-up) `{user_code}` → `{approved:true}` |
| `POST /v1/account/device-login/token` | `{device_code}` → tokens / 202 pending |
| GitHub (optional) | `POST /v1/account/github/start` → device flow; `POST /v1/account/github/poll` → links `{github_id, login}` to the signed-in account; `POST /v1/auth/github/start|poll` → sign in with a linked GitHub account. GitHub user tokens are used once and discarded. |

Badges (`official`, `ce_reviewer`, `verified_developer`) and roles (`official_staff`, `official_maintainer`, `ce_reviewer`,
`ce_admin`) are set **server-side only** (bootstrap env `OFFICIAL_MAINTAINER_USER_IDS`, then admin API with step-up). Any
client-sent badge/role field is ignored.

## 2. Human verification (Cloudflare Turnstile) — app CSP stays closed

`POST /v1/human/start {purpose:"register"|"login"|"forgot"}` → `{human_id, url}`; the app opens `url` (backend page with the
Turnstile widget) in the system browser; the page posts the token to `POST /v1/human/:id/complete`; the server calls
`siteverify`, stores only `passed=true` (never the token), 10-min expiry, single use. `GET /v1/human/:id` → `{passed}`.
Local: Cloudflare test keys; `ENVIRONMENT=development` also allows `POST /v1/human/:id/dev-pass`.

## 3. Anti-abuse (server-enforced; atomic D1 `INSERT … ON CONFLICT … DO UPDATE … RETURNING`)

Keys are multi-dimensional: `user_id`, `ip_h` (HMAC-SHA256 of IP with `IP_HASH_SECRET` + UTC date → rotates daily; raw IP
never stored or logged), `device_id`, action. Limiter rows expire after their window (≤ 48 h), deleted by a scheduled cleanup.

| bucket | default |
|---|---|
| `signup.ip` | 3 / 24 h per ip_h (→ 429 `signup_limit`; slows, never bans) |
| `signup.email` | unique index (one account per normalized email) |
| `login.fail` | per (account, ip_h): progressive cooldown 0,0,0,0,30 s,1 m,2 m,5 m,15 m (cap); per account across IPs ≥ 20 / h → Turnstile required, never a hard lock |
| `mail.send` | 3 / h and 10 / day per address; 20 / h per ip_h |
| `verify.attempt` (email/reset/2FA codes) | 10 / 15 min per subject |
| `password.reset` | 3 / h per account |
| feedback / comment / vote / attachment / listing.submit | as in API.md; listing.submit 10 / day per developer |
Response `429 {error:{code:"rate_limited"|…}}` + `Retry-After`. Admin (step-up): `GET /v1/admin/abuse` (recent limiter hits,
aggregated, no raw IPs), `PUT /v1/admin/limits/:bucket {limit, window_s}`, `DELETE /v1/admin/limits/:bucket/:key` (unblock).
Every admin action is written to `audit_log` (hash chain: `hash = SHA-256(prev_hash || canonical_json(entry))`).

## 4. Legal documents and consent

`GET /v1/legal/manifest` → `{manifest, signature}`: `manifest` is a JSON string
`{version:1, scope:"official"|"ce", docs:[{doc, version, language, sha256, status:"draft"|"effective", effective_at|null}]}`
signed with minisign (official → Pikara key, ce → CE root key). Docs: `terms`, `privacy`, `community` (CE), `developer`,
`publishing`. `status:"effective"` is only ever set by the Owner (never by code or AI).
`POST /v1/account/consents {doc, version, sha256, scope, language}` → stored with time; `GET /v1/account/consents`.
Server refuses consents whose `(doc, version, sha256)` is not in its manifest.
Acceptance never comes from `--yes` or an agent: the GUI requires an unticked → ticked checkbox per document; the CLI only
displays documents and says to accept in the app.

## 5. Official vs CE

Package IDs: official = catalog names (`PikaraScienceStudio`, `runX`, …). CE = `ce:<namespace>/<Name>` where `namespace` is
the developer's immutable handle (`[a-z0-9-]{3,32}`, chosen once). Reserved (case-insensitive, also after removing
non-alphanumerics): every official product id/name, `pikara`, `cyw`, `cyws`, `createyourworld*`, `official`, `runx*`.

### CE index (what the client installs from)
`GET /v1/ce/index` → `{index, signature}`; `index` is a JSON string signed (minisign, prehashed) with the **CE root key**:
```json
{"version":1,"sequence":42,"generated_at":1764300000,
 "authors":{"<namespace>":{"user_id":"…","nickname":"…","key_id":"<16 hex>","public_key":"RW…","verified":true}},
 "software":[{"id":"ce:alice/Hello","name":"Hello","kind":"app","namespace":"alice","repo":"alice/hello",
   "license":"MIT","homepage":"https://…","tagline":"…","description":"…",
   "maintainers":["<user_id>"],"feedback":{"mode":"cyw"|"github"|"external","url":"https://…"|null},
   "versions":[{"version":"1.2.0","tag":"v1.2.0","published_at":1764300000,
     "assets":[{"platform":"windows-x86_64","name":"Hello.exe","sha256":"…","kind":"portable","launch":null,
                "signature":"Hello.exe.minisig"}]}]}]}
```
`sequence` only grows (client rejects a lower one: rollback protection). Only approved software/versions are included.
Assets are downloaded from `https://github.com/<repo>/releases/download/<tag>/<name>`; the client verifies SHA-256, the GitHub
digest when present, and **requires** a minisign signature by the author key listed in the signed index.

### Developer Center (all writes need a verified email; publishing actions need step-up)
- `POST /v1/developer/apply {namespace, display_name, accept:[developer, publishing consents]}` → developer profile.
- `PUT /v1/developer/key {public_key}` (step-up) → key `pending_review`; reviewers approve it; a change re-enters review and
  is not usable until approved.
- `POST /v1/developer/software {name, kind, repo, license (SPDX allow-list), homepage?, tagline, description, feedback:{mode,url?},
   categories?:[{id,label}], templates?:{bug?,feature?}, security:{private_reports:true, contact_url?}}` → draft (`ce:<ns>/<Name>`).
- Ownership: `POST /v1/developer/software/:id/verify/github` (GitHub account linked; server checks `GET /repos/:repo` with the
  user's GitHub token from a fresh device flow: `permissions.admin` or `maintain`) or `/verify/file` (repo contains
  `.cyw-ce/owner.json` `{"user_id":"…","nonce":"…"}` on the default branch). Ownership ≠ account verification ≠ artifact signature:
  three separate records.
- Members: `PUT /v1/developer/software/:id/members/:user_id {role:"owner"|"maintainer"|"triager"}` (owner, step-up).
- Submissions: `POST /v1/developer/software/:id/submissions {kind:"listing"|"update", version, tag, assets:[{platform,name,sha256,kind,launch?,signature}]}`
  (step-up) → server fetches the GitHub release, checks every asset exists, the GitHub digest equals `sha256`, and the
  `.minisig` verifies with the author's **approved** key → `pending_review` (else 400 with reasons).
- Review (`ce_reviewer`, step-up): `GET /v1/review/queue`, `POST /v1/review/submissions/:id {decision:"approve"|"reject", notes}`,
  `POST /v1/review/keys/:developer_id {decision}`. Reviewers can't review their own software.
- Downloads: `POST /v1/ce/stats/download {software_id, version}` — anonymous, sent **only** when the user turned on
  "分享匿名下載次數" (default off); daily counter only; dedupe key `HMAC(ip_h, software, day)` kept ≤ 48 h.
  `GET /v1/ce/software/:id` → public detail incl. `downloads_total`, maintainers (public profiles), verification states.

### Feedback boards
Every feedback has `board`: `official` (Pikara software; official staff) or `ce:<software id>` (that software's members).
`GET /v1/boards/:board/config` → `{mode, url, categories, templates, security}`. If `mode` is `github`/`external`, `POST /v1/feedback`
returns **409 `external_tracker` `{url}`** and the client shows "此軟體使用外部回報管道" + the official link — never "已送出".
`visibility: "public" | "security"` — security reports are visible only to the reporter, that board's owners/maintainers
and (official) official maintainers / (ce) `ce_admin`. Authors can never read other boards' private feedback, keys or admin.
Recipient shown to the user before upload: `GET /v1/boards/:board/recipient` → `{label, members:[nickname…], visibility_note}`.

## 6. Agreed additions (implemented in `services/feedback`)

### Task polling (CYWS)
`GET /v1/tasks?status=&assignee=<user_id>&product=&cursor=<updated_at>:<task_id>&updated_since=&limit=1..200 (100)`
→ `{items: Task[], next_cursor}`. Items are ordered by `(updated_at, id)` ascending and carry `updated_at`; `cursor` is
exclusive, so two updates in the same second are never missed. `next_cursor` is the last item's `"<updated_at>:<id>"`
(or the request cursor when nothing is new). `updated_since=T` stays as an alias for `updated_at >= T`. The response has an
`ETag`; `If-None-Match` with the same value → `304` (empty body). `Task.repo` is exactly `owner/name`.

### Submission declarations (`cyw.declarations/v1`)
`POST /v1/developer/software/:id/submissions` accepts an optional `declarations` object (developer account session +
step-up; service tokens → `403 agent_forbidden`):
`{schema:"cyw.declarations/v1", project:{name,version,repo,commit}, license:{expression,license_file_sha256,changed_from?},
third_party:[{name,version,license,source}] (≤ 1000), permissions:[network | filesystem.user | filesystem.any | process.spawn |
camera | microphone | location | clipboard | notifications | background] (unique), data_collection:{collects, data_types[],
purposes[], shared_with_third_parties, privacy_policy?:{url? (https), file?, sha256}}, endorsement:{claims_official,
flagged_phrases[]}, artifacts:[{file,target,sha256}], author_review:{state, approved_by?, approved_at?, record_hash}}`
(≤ 48 KiB; strings bounded; invalid → `400 invalid_declarations`). Rules:
`endorsement.claims_official: true` → `400 claims_official`; `license.expression` ≠ the software's license → `400 license_mismatch`;
an artifact whose `file`/`sha256` doesn't match a submitted asset → `400 artifact_mismatch`; non-empty `flagged_phrases` or an
official product name in the software's name/tagline/description → the submission is stored with `needs_human_review: true`
and `flags: ["flagged_phrases" | "official_product_name"]`. Declarations are shown in `GET /v1/review/queue` as
`declarations: {untrusted: true, handling, data}`. Nothing in a submission (declarations, `author_review`, extra `status`
fields) can approve it: only `POST /v1/review/submissions/:id` by a `ce_reviewer` with step-up.

### Asset validation (so a malformed entry can never reach the signed index)
`assets[].platform` ∈ `windows-x86_64, windows-aarch64, macos-x86_64, macos-aarch64, linux-x86_64, linux-aarch64`;
`kind` ∈ `portable | nsis | dmg | app-tar | app-image | archive`; `name` and `signature` match `^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$`
(no `..`; `signature` must also end in `.minisig`); `sha256` 64 hex; `launch` null or a relative path ≤ 200 chars. Else `400 invalid_body`.
Index assets also carry `size` (bytes, from the verified download).

### Endpoints used by the UI
* `DELETE /v1/account/github` (step-up) → `{github: null}` (404 if none linked).
* `GET /v1/developer/software` → `{items: [software (private view) + role]}` for every software where I'm a member.
* `GET /v1/developer/software/:id/submissions` (members only) → `{items: [{id, kind, version, tag, status, key_id, assets,
  reasons: string[], needs_human_review, flags, review_notes, reviewed_at, created_at}]}`, newest first. Submissions that
  failed automatic verification are kept as `status: "rejected"` with their `reasons`.
* `DELETE /v1/account/consents/:doc?scope=` → `{doc, withdrawn: true}`; rows are kept as history with `withdrawn_at`
  (`GET /v1/account/consents` items carry `withdrawn`/`withdrawn_at`).
* `POST /v1/account/reauth` accepts `recovery_code` instead of `code`.
* Error objects may carry detail fields: `error.reasons: string[]` (+ `error.reason_details: [{asset, code, message}]`,
  `error.submission_id`) for `submission_invalid`, `error.expected: {user_id, nonce}` for `owner_file_mismatch`,
  `error.software: [ids]` for `owns_software`, `error.url` for `external_tracker`.

## 7. Server implementation notes and deviations (v1, `services/feedback`)

* **Argon2id** uses `@noble/hashes` (audited, pure JS), pinned 2.4.0, with exactly the parameters above (~155 ms per hash
  in workerd). hash-wasm was evaluated but cannot run in workerd: runtime WebAssembly compilation is refused
  ("Wasm code generation disallowed by embedder").
* **`verify.attempt` counts failed attempts only** (subject = ip_h for email/reset tokens, account for 2FA / step-up /
  device-login codes); 10 failures / 15 min → 429. Successful codes don't consume the budget.
* **No enumeration**: `register`, `resend-verification` and `password/forgot` always answer 202; the per-address
  `mail.send` limits and `password.reset` (3/h per account) are applied silently (no mail). Only the per-ip_h mail limit
  (20/h) answers 429. Unknown addresses at login cost the same Argon2 work and share the same cooldown logic.
* **Login**: per (account, ip_h) cooldown as specified (429 `login_cooldown` + Retry-After, checked before the password);
  ≥ 20 failures/h for one account across IPs → `403 human_required` until a passed `human_id` (purpose `login`) is sent.
  Success clears that (account, ip_h) row. Unverified email → 403 `email_unverified` only after a correct password.
* **Tokens**: access token 15 min, refresh 30 days rotated on every use; presenting a rotated refresh token →
  `401 refresh_reused` and that device is revoked. Step-up tokens are reusable by the same account for 10 min.
  `2fa/setup` also requires step-up ("2FA changes"). Recovery codes: 10 × `xxxxx-xxxxx`, single use, stored hashed.
  TOTP secrets are stored AES-GCM-encrypted (secret `TOTP_ENCRYPTION_KEY`); codes are single-use (no replay of a time step).
* **Identifiers in phase-1 endpoints** (docs/feedback/API.md) are now account ids: `assignee` = `user_id` (official staff
  for the official board, members for CE boards); `PUT /v1/admin/roles/:user_id` (legacy roles user/developer/maintainer
  map to none/official_staff/official_maintainer); `POST|DELETE /v1/admin/bans/:user_id`. The `user` object is
  `{user_id, login (= nickname), nickname, role, avatar_url}`. `POST /v1/auth/device|token` are aliases of
  `/v1/auth/github/start|poll` (sign-in only for an already linked GitHub account, else `404 github_not_linked`);
  `/v1/auth/logout` and `GET /v1/me` remain as aliases.
* **Roles/badges admin**: `PUT /v1/admin/users/:user_id/roles {roles:[…]}` (official maintainers; `ce_admin` may only toggle
  `ce_reviewer`) and `PUT /v1/admin/users/:user_id/badges {badges:[…]}`. Badges `official`/`ce_reviewer` are also implied by
  the matching roles. `developer.verified` and the index's `authors.*.verified` = badge `verified_developer`. Every admin
  write needs step-up and is audit-logged; `GET /v1/admin/audit` (step-up) returns the entries plus `chain_valid`.
  Bootstrap: `OFFICIAL_MAINTAINER_USER_IDS` (replaces phase-1 `MAINTAINER_LOGINS`).
* **Unblock** keys: `DELETE /v1/admin/limits/:bucket/:key` where `key` is the dimension part (`ip:<ip_h>`, `user:<id>`,
  `account:<id>`, `email:<hash>`); bucket `login.fail` clears login cooldowns (`account:<id>` or `ip:<ip_h>`).
  `PUT /v1/admin/limits/:bucket` accepts `window_s` ≤ 172800 (rows must expire within 48 h). Bucket names:
  `signup.ip, login.account, mail.send.address.hour, mail.send.address.day, mail.send.ip, verify.attempt, password.reset,
  human.start, device_login, listing.submit, stats.download, auth, auth.poll, feedback.create.hour, feedback.create.day,
  comment, vote, attachment, write, read`.
* **Human check**: `GET /v1/human/:id/page` is the backend-hosted Turnstile page (the only HTML response; strict CSP with a
  nonce, only challenges.cloudflare.com allowed). `POST /v1/human/:id/complete` takes `{token}` JSON or the widget's form
  field `cf-turnstile-response`; failure → `400 {passed:false}`.
* **Legal**: `GET /v1/legal/manifest?scope=official|ce` (default official). Config entries: `{doc, version, language?, sha256,
  status, effective_at?}`. Signing keys are **unencrypted** minisign secret keys (`minisign -G -W` format); encrypted keys are
  not supported. With `ENVIRONMENT=development` and no config, a built-in draft manifest is served (`version: "dev"`,
  `sha256 = SHA-256("dev:<doc>")`). Consents are validated against the manifest of their `scope`; developer apply uses the
  `ce` manifest. Unknown `(doc, version, sha256)` → `400 unknown_document`.
* **Boards**: a CE board id *is* the software id (`ce:<namespace>/<Name>`), sent as one percent-encoded path segment.
  `GET /v1/feedback?board=` filters, plus `visibility=`. Official staff have no rights on CE boards; CE board staff =
  members (all roles triage; owners/maintainers and `ce_admin` also read security reports). CE feedback categories are the
  software's category ids. Draft/unlisted software has no board (404). GitHub issue sync and CYWS tasks exist only for the
  official board (`400 not_supported`); security reports are never mirrored to GitHub.
* **Namespaces** additionally reject leading/trailing `-` and `--`; uniqueness is also checked on the namespace with
  non-alphanumerics removed (look-alikes such as `al-ice` vs `alice`).
* **Author keys**: `key_id` is printed like minisign (8 bytes as little-endian u64, 16 upper-case hex). While a changed key
  waits for review the previously approved key stays active; approving the new key supersedes the old one and auto-rejects
  pending submissions signed with it. The index lists only authors with an approved key and omits software whose author has
  none.
* **Ownership via GitHub**: `POST /v1/developer/software/:id/verify/github {device_code}` takes the device code of a fresh
  `POST /v1/account/github/start`; `202 {pending}` while waiting; the GitHub user must be the linked one
  (`403 github_mismatch`); needs `permissions.admin` or `maintain` (`403 not_repo_admin`). The owner-file nonce is in the
  draft's `ownership.file.content`.
* **Release verification** downloads each asset (≤ 512 MiB, only from github.com → *.githubusercontent.com redirects) to
  check the bytes' SHA-256 and the minisign signature over BLAKE2b-512.
* **Deletion** also removes the user's attachments and environment blocks, consents, notifications, subscriptions, 2FA
  data, devices and roles; feedback/comments stay and show 已刪除的使用者. The address can register again.
* **Stats**: `POST /v1/ce/stats/download` → `202 {counted}`; 120/h per ip_h.
* **CE detail** of a draft is visible to its members, reviewers and `ce_admin` only.
* **Cleanup** runs from the cron trigger `17 * * * *` (`scheduled` handler).
* **Dev shortcuts** (`ENVIRONMENT=development` only, 404 otherwise): `POST /v1/auth/dev {login, role?|roles?[], email?,
  password?, user_id?, github_login?, github_id?, github_created_at?, unverified?}` → the login body plus `session`
  (= access token) and `step_up_token`; `GET /v1/dev/mailbox?to=`; `POST /v1/human/:id/dev-pass`.
