> **DRAFT — pending human review (version 0.1.0-draft)**
> This document is a draft. **It is not legal advice and it is not in effect.** It takes effect only after the Owner
> approves and publishes it, ideally after review by a lawyer. No AI may declare it effective. Every 【待填寫：…】
> placeholder and every 待人工確認 item must be resolved first.
> Factual basis: `docs/privacy/DATA_INVENTORY.md` (verified against the code). If they disagree, fix the code or this
> policy so they match; never change only the wording.

# Create Your World Privacy Policy

Effective date: 【待填寫：effective date】
Data controller (operator): 【待填寫：operator name】
Privacy contact: 【待填寫：privacy contact address or form】; postal address: 【待填寫：postal address】

This policy is based on Taiwan's Personal Data Protection Act ("PDPA") and explains how Create Your World (CYW), CYW-CE,
CYWS and the related online services handle your personal data. Whether the EU GDPR, California's CCPA/CPRA, mainland
China's PIPL or other regimes apply, and what they would additionally require, is **由 Owner 評估 (to be assessed by the
Owner)**. This policy makes no claim of compliance with them.

## 1. Summary
* **No account needed** to browse, install, update or launch software; we do not get your name or email for that.
* **No telemetry**: CYW has no analytics SDK and uploads no usage data or crash reports.
* **CYW connects only to** GitHub (software and updates), DNS-over-HTTPS resolvers (Cloudflare, Google) and, once live,
  our online-service backend.
* **The online services are not deployed**: no user data is stored on our servers today. The online-service sections
  below describe how data will be handled once they launch.
* **Anonymous download counts are off by default** and are sent only if you turn them on.

## 2. What we collect, why, where it is stored and for how long

### 2.1 Using the desktop app without an account
| Data | Purpose | Where | Retention |
|---|---|---|---|
| Settings, installed-software list (including install paths), download history, plugin data, GitHub response cache, self-update state and its log `helper.log` | Make CYW work | **Only on your computer** (`%LOCALAPPDATA%\com.pikara.cyw` or the OS equivalent) | Until you delete it; we cannot access it |
| Your IP address, `User-Agent: CreateYourWorld/<version>`, the software requested | Download software and updates from GitHub | Received by GitHub under GitHub's privacy statement | Per GitHub |
| Host names being resolved and your IP | DNS-over-HTTPS (protects against DNS tampering) | Received by Cloudflare (1.1.1.1); by Google (8.8.8.8) only if Cloudflare fails | Per provider |
| `GITHUB_TOKEN` / `GH_TOKEN` environment variable (only if you set one) | Higher GitHub API rate limit | Attached only to requests to `api.github.com`; never written to disk or sent to us | Not stored |

### 2.2 CYW Account (once live)
| Data | Purpose | Retention |
|---|---|---|
| Email (normalized, unique), verification status | Sign-in, recovery, security notices | Until account deletion; see backups |
| **Argon2id hash** of your password (never the password) | Authentication | Same |
| Nickname, bio, avatar URL, homepage (**public**) | Public profile, author display | Same |
| Two-factor settings and recovery codes (hashed) | Account security | Until disabled or account deletion |
| Devices: name, platform, created and last-used time (**no IP**) | Let you review and sign out devices | Refresh tokens 30 days, rotated on every use; device rows: 【待填寫】 |
| SHA-256 of access / refresh tokens | Keep you signed in | 15 minutes / 30 days |
| Consent records: document, version, content hash, language, time | Show which version of which terms you accepted | While the account exists and afterwards for 【待填寫：retention】 |
| Optional: linked GitHub account id and login | GitHub sign-in, repository ownership proof | Until unlinked or account deletion. GitHub user tokens are used once and discarded, **never stored** |
| Human-verification result (Cloudflare Turnstile) | Stop bot sign-ups | Only "passed" is stored, 10 minutes, single use; the Turnstile token is not stored |

### 2.3 Feedback Center
| Data | Purpose | Visibility | Retention |
|---|---|---|---|
| Title, body, category, product, comments, votes | Report problems and ideas | **Public** (anyone, including signed-out visitors; with the author's nickname or GitHub login and avatar) | 【待填寫：retention】 (the current code has no deletion feature; 待人工確認) |
| Environment (product version, CYW version, OS and version, CPU architecture), **only if you tick consent** | Reproduce the problem | You and developers only | Same |
| Attachments (PNG / JPEG / WebP screenshots, text logs, optional "diagnostics": CYW version, platform, installed software and versions, recent download errors) | Reproduce the problem | You and developers only | Same; files are stored in Cloudflare R2 |
| Consent record (content consent, environment consent, hash of the previewed payload) | Prove that what was sent is what you previewed and accepted | Not public | Same as the feedback |
| Notifications, subscriptions | Tell you about replies and fixes | You only | 【待填寫】 |
| Security reports (`security` visibility) | Handle vulnerabilities privately | You and that board's owners/maintainers only | 【待填寫】 |

Before anything is sent, CYW **redacts on your computer** common passwords, tokens, private keys, email addresses, IP
and MAC addresses, your local user name and home-folder paths, strips EXIF and other image metadata, and shows you
**exactly what will be uploaded**. The server redacts again. Automatic redaction is not perfect and **text inside
images cannot be redacted automatically**, so check before sending.

Developers can turn a feedback into a **public GitHub issue** in the product's repository (redacted title and body plus
the environment you consented to; never attachments). Later comments are synchronised both ways.

Development tasks created from feedback may be analysed by AI agents or CYWS. They receive the feedback text marked as
untrusted data (待人工確認: where agents run and which providers they use).

### 2.4 Developer Center and CE publishing (once live)
Namespace (public), display name (public), signing public key (public), software details (public), members and roles,
submissions and review records, repository-ownership records. Purpose: listing, review and the CE trust chain.
Retention: 【待填寫】.

### 2.5 Anonymous download counts (**off by default**)
Only if you turn on "Share anonymous download counts" in Settings, each CE download sends `{software id, version}` —
**no account, no device id**. The server keeps only a daily counter. The de-duplication key
`HMAC(daily-rotating IP hash, software, day)` is kept for at most 48 hours. You can turn it off at any time.

## 3. Rate limiting (anti-abuse) and its retention
To stop spam, brute force and abuse, the online services limit how often you can sign up, sign in, trigger emails,
enter codes, post feedback, comment, vote and upload (for example, at most 3 sign-ups per network per 24 hours;
failed sign-ins add a growing cool-down, never a permanent lock).

* **Data used**: account id, device id, action, and a **hash of your IP address**:
  `HMAC-SHA256(IP, server secret + UTC date)`. The secret exists only on the server and the hash **changes every day**,
  so it cannot be linked across days.
* **Raw IP addresses are never written to the database or to application logs.** (待人工確認: Cloudflare
  platform-level request-log settings.)
* **Retention**: rate-limit records are deleted after their window ends, **at most 48 hours**, by a scheduled clean-up.
* **Administrators** see only aggregated rate-limit statistics, never raw IPs.
* When limited, you get "try again later" with a wait time. Rate limits slow things down; they are not used as a
  permanent ban.
* **Launch prerequisite (待人工確認)**: the current local implementation uses a fixed, unkeyed IP hash and never deletes
  rate-limit records. This section can take effect only after the code is changed to match
  `docs/api/ACCOUNT_CE.md` and re-verified.

## 4. Third parties that may receive data
| Recipient | Role | Data | Notes |
|---|---|---|---|
| GitHub, Inc. (USA) | Source hosting, software distribution, optional sign-in, public issue sync | IP, User-Agent; GitHub account info if you use GitHub sign-in; synchronised feedback | **No CYW account data is stored on GitHub** |
| Cloudflare, Inc. (USA) | DNS-over-HTTPS (in use today); hosting of the online services (Workers, D1 database, R2 storage — **planned, not deployed**); Turnstile (planned) | DoH: host names and IP; hosting: the data in sections 2.2–2.5 | Data location: 【待填寫：region chosen at deployment】 |
| Google LLC (USA) | DNS-over-HTTPS fallback | Host names and IP | Only if Cloudflare DoH fails |
| Resend (chosen, **not yet set up**) | Account email delivery | Your email address and message content (verification, password reset, security notices) | Location and retention: 待人工確認 |
| CE software developers | Handle feedback on their software | Feedback on that software's board, plus the environment and attachments you consented to | Each developer is responsible for their own handling |
| Authorities | Legal requirements | What the law requires | Under due process |

We **do not sell** your personal data and do not use it for advertising.

## 5. Cross-border transfers
These providers are mainly in the United States and use global networks, so your data may be processed and stored
outside Taiwan. We will choose data locations at deployment (待人工確認) and bind providers by contract (待人工確認: each
provider's data processing agreement). We will follow any restriction issued under PDPA Article 21. Additional transfer
rules under the GDPR, PIPL and others are 由 Owner 評估.

## 6. Your rights: access, correction, export, deletion
Under PDPA Article 3 you may:
1. **Access / review**: view your data on the account page in the app.
2. **Get a copy / export**: `Account → Export data` downloads your profile, consents, devices, feedback, comments, votes
   and developer records as JSON.
3. **Supplement or correct**: edit your nickname, bio, etc.; email change: 待人工確認.
4. **Stop collection, processing or use**: see section 7.
5. **Delete**: `Account → Delete account` (re-authentication required). We remove your email, password hash, devices,
   GitHub link and other personal data. Public content you posted remains, shown as "deleted user" (待人工確認: whether
   to offer deleting content too). Copies in backups disappear as backups rotate within 【待填寫：backup retention】.

If something cannot be done in the app, contact the privacy contact. After verifying your identity we will respond
within 【待填寫：days; PDPA Article 13 sets 15 / 30 days】 and explain any refusal. Local files are under your control:
use "Open data folder" in CYW or delete the `com.pikara.cyw` folder.

## 7. How to stop non-essential collection
* Anonymous download counts: switch off "Share anonymous download counts" (off by default).
* Feedback environment and diagnostics: leave the boxes unticked.
* GitHub link: unlink it.
* No account: every local feature works without one.
* GitHub token: remove `GITHUB_TOKEN` / `GH_TOKEN`.
* Notifications: unsubscribe.
Essential processing (sign-in security, rate limiting, legally required consent records) cannot be switched off on
its own, but you can delete your account.

## 8. Security
* HTTPS only (TLS 1.2+), with a host allow-list; DNS over HTTPS.
* Passwords hashed with Argon2id; tokens stored only as SHA-256; IPs used only as a daily-rotating HMAC for rate limits.
* On Windows the feedback session is encrypted with DPAPI; on macOS / Linux it is a file readable only by you (0600),
  **not otherwise encrypted** (待人工確認: whether to move it to the OS keychain).
* Database backups are encrypted and kept in private storage; production and test environments are separate and tests
  use only fictional data.
* No system is perfectly secure.

## 9. Security incidents
If personal data is stolen, leaked, altered or otherwise compromised, we will contain the damage, investigate and,
under PDPA Article 12, notify you by appropriate means (e.g. email, in-app notice) once the facts are established, with
what happened, what we did and how to reach us. The procedure is in the repository's root `SECURITY.md`.

## 10. Children
People under 【待填寫：minimum age】 may not register. Minors need a parent's or guardian's consent to use online
services, and the guardian may exercise the rights in section 6. We do not knowingly collect children's data and delete
it if we find we have. (Age thresholds and regional rules: 由 Owner 評估.)

## 11. Cookies and tracking
The CYW desktop app uses no advertising or tracking cookies. The human-verification page opens in your system browser,
where Cloudflare Turnstile may use the technology it needs (待人工確認).

## 12. Changes
New versions are published with a version number and content hash (`legal/manifest.json`); for material changes we will
ask you to accept again in the app.

## 13. Contact
Privacy contact: 【待填寫：privacy contact address or form】
If you believe we have broken the PDPA you may also complain to the competent authority (待人工確認: authority name).
