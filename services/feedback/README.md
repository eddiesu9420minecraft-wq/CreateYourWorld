# cyw-feedback — CYW backend (Feedback Center, accounts, CE developer center)

Cloudflare Worker (TypeScript) + D1 (records) + R2 (attachments). Contracts:
[`docs/feedback/API.md`](../../docs/feedback/API.md) (feedback, phase 1) and
[`docs/api/ACCOUNT_CE.md`](../../docs/api/ACCOUNT_CE.md) (accounts, anti-abuse, legal consent, CE, boards — see §6/§7 for
additions and implementation notes).

**Status: local only.** No Cloudflare account, D1 database, R2 bucket, OAuth app, Turnstile widget, Resend key or secret
has been created. `wrangler.toml` holds placeholders. Nothing here deploys anything.

## Layout

| path | what |
|---|---|
| `src/index.ts` | route table, rate-limit wiring, error handling, `scheduled` (cleanup cron) |
| `src/auth.ts`, `src/accounts.ts` | account sessions (15-min access + rotating refresh per device), roles/badges, step-up, guards |
| `src/handlers/account.ts` | register/verify/login/2FA/refresh/devices/password/profile/export/delete/CLI login/GitHub link/consents |
| `src/handlers/human.ts` | Turnstile human check (backend page, siteverify, dev-pass) |
| `src/handlers/developer.ts`, `ce.ts` | Developer Center, review queue, signed CE index, stats, boards, legal manifest |
| `src/handlers/feedback.ts`, `github.ts`, `tasks.ts`, `releases.ts`, `admin.ts`, `auth.ts` | feedback (boards/visibility), GitHub sync, CYWS tasks, releases, admin, dev shortcuts |
| `src/password.ts` | Argon2id (m = 19 MiB, t = 2, p = 1) via `@noble/hashes` |
| `src/totp.ts`, `src/minisign.ts`, `src/ce-release.ts`, `src/ce-index.ts` | TOTP, minisign (prehashed ED), release verification, index signing |
| `src/ratelimit.ts`, `src/iphash.ts`, `src/audit.ts`, `src/scheduled.ts` | atomic D1 limiters, daily-rotating ip_h, hash-chained audit log, cleanup |
| `src/legal.ts`, `src/legal-texts.generated.ts` | pre-signed official manifest, CE manifest, document text API (bundled `legal/` texts) |
| `src/ce-signing.ts` | short-term CE signing key + root-issued cert / revocation checks (fail closed) |
| `scripts/gen-legal-texts.mjs` | bundles `../../legal` into `src/legal-texts.generated.ts` (hash-checked, deterministic) |
| `src/declarations.ts`, `src/reserved.ts`, `src/boards.ts` | `cyw.declarations/v1`, reserved namespaces, board access |
| `src/redact.ts`, `src/attachments-check.ts`, `src/github.ts`, `src/outbound.ts`, `src/mail.ts` | redaction, attachment checks, GitHub API, outbound fetch (mockable), Resend / dev mailbox |
| `migrations/0001_init.sql`, `0002_accounts_ce.sql` | D1 schema |
| `test/unit`, `test/api`, `test/security` | vitest suites in workerd with local D1/R2 |
| `test/global-setup.ts`, `test/tools/minisign.mjs` | throwaway signing keys + independent Node minisign verifier / fixture writer |

## Run locally

Requires Node.js (tested with 26.x). Everything is installed inside this folder (own `package.json` / lockfile).

```sh
cd services/feedback
npm ci
npm test            # vitest in workerd (@cloudflare/vitest-pool-workers), local D1 + R2; writes the CE fixture below
npm run typecheck   # tsc for the Worker/tests (workers types) and for the Node-side config/global setup
npm run dev         # applies D1 migrations locally, then wrangler dev --local on http://127.0.0.1:8787
```

`npm run dev` runs `wrangler d1 migrations apply DB --local && wrangler dev --local --ip 127.0.0.1 --port 8787 --var ENVIRONMENT:development`.

With `ENVIRONMENT=development` (404 otherwise):
* `POST /v1/auth/dev {login, role?: user|developer|maintainer|ce_reviewer|ce_admin, roles?, email?, password?}` creates a
  **verified** account (`<login>@example.test`) and returns the login body plus `step_up_token`;
* `GET /v1/dev/mailbox?to=<address>` shows the mails (verification / reset codes) instead of sending them;
* `POST /v1/human/:id/dev-pass` passes a human check without Turnstile;
* when `LEGAL_MANIFEST_OFFICIAL_SIGNED` / `LEGAL_MANIFEST_CE` are empty, the bundled draft texts of `legal/` are served
  as unsigned manifests (production: 503 `legal_unavailable` for the official manifest).

Optional `.dev.vars` (copy `.dev.vars.example`): dummy GitHub values, Cloudflare's public Turnstile **test** secret,
`IP_HASH_SECRET`, `TOTP_ENCRYPTION_KEY`. With the CE signing values empty and no official manifest configured,
development serves the CE index / manifests **unsigned** and the bundled draft legal texts (clients treat unsigned content
as untrusted). `predev`, `pretest` and `typecheck` regenerate `src/legal-texts.generated.ts` from `../../legal`
(`npm run check:legal` fails if it is stale).

## Keys (no root private key in the Worker)
* **Pikara root key** (official): offline only. The official legal manifest is pre-signed offline and configured as
  `LEGAL_MANIFEST_OFFICIAL_SIGNED`; the Worker serves it byte-for-byte (optional `OFFICIAL_LEGAL_PUBLIC_KEY` to refuse a
  manifest that doesn't verify).
* **CE root key**: separate, offline only; signs a short-term key certificate (`CE_SIGNING_CERT`) and the revocation list
  (`CE_REVOCATIONS`).
* **Short-term CE key** (`CE_SIGNING_KEY`, secret): signs the CE index and CE legal manifest when served. Expired /
  not-yet-valid / wrong-key / wrong-purpose / revoked cert → `503 ce_signing_unavailable`, nothing signed.
* Key ceremony (root keygen, issuing a cert, revoking, pre-signing the official manifest): `docs/api/ACCOUNT_CE.md` §5;
  the Owner's offline tools live in `tools/keys/`.

### CE index fixture for the Rust client
`npm test` (or `npm run fixture:ce`) writes `test/fixtures/ce-index.generated.json` (gitignored):
`{root_public_key, root_key_id, index, signature, cert, revocations, generated_at}` produced through the full chain with a
**throwaway CE root generated at test time** (the root secret stays in the Node test setup and never reaches the Worker).
It is written only after an independent Node verifier accepted root → cert → index. Check it again with
`node test/tools/minisign.mjs verify-fixture`.

## What deployment would need (each step needs the user's explicit approval)

1. A Cloudflare account and `wrangler login`.
2. `wrangler d1 create cyw-feedback` → put the returned `database_id` into `wrangler.toml`.
3. `wrangler r2 bucket create cyw-feedback-attachments`.
4. A GitHub OAuth App with device flow → `GITHUB_OAUTH_CLIENT_ID`; a Turnstile widget → `TURNSTILE_SITE_KEY`;
   `PUBLIC_BASE_URL`, `MAIL_FROM`; after the Owner's account exists, `OFFICIAL_MAINTAINER_USER_IDS`.
5. Offline key ceremony by the Owner: `LEGAL_MANIFEST_OFFICIAL_SIGNED` (pre-signed with the Pikara key),
   `LEGAL_MANIFEST_CE`, `CE_SIGNING_CERT` and `CE_REVOCATIONS` (signed with the CE root); optionally `OFFICIAL_LEGAL_PUBLIC_KEY`.
   Only the Owner sets `status: "effective"`. Root private keys are never uploaded anywhere.
6. Secrets (`wrangler secret put …`): `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`,
   `IP_HASH_SECRET`, `TOTP_ENCRYPTION_KEY`, `CE_SIGNING_KEY` (the short-term key only).
7. Keep `ENVIRONMENT = "production"`. `wrangler d1 migrations apply DB --remote`, then `wrangler deploy` (also enables the cron).
8. In each product repo: a webhook to `https://<worker>/v1/github/webhook` (JSON, the secret from step 6; events: issue
   comments, issues, releases).

The service never publishes releases and never approves CE software by itself: approvals are `ce_reviewer` decisions with step-up.
