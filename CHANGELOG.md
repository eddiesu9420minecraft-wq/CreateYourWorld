# Changelog

All notable changes to Create Your World. Versions follow SemVer; `-alpha` builds are pre-releases.

## [Unreleased]

### Added — companion assets (generic, all Pikara software)
- Catalog field `companions`: extra release files (asset packs, models, data) installed with a product, per
  platform or shared by all, with their own id / version (content SHA-256), placement in the version folder and/or
  an environment variable at launch. Format: `docs/companion-assets.md`.
- Verified at least as strictly as the program: GitHub digest + `SHA256SUMS` (one must prove the SHA-256, both must
  agree), a valid `.sig` when the product has `minisignPublicKey`, pack-id-in-name check.
- Content-addressed store `<data>/companions/blobs/<sha256>` shared by versions (hard links); an update whose
  companion did not change downloads nothing (the stored copy is re-verified first). Resumable downloads with
  4 attempts and back-off; free space checked per volume before anything is downloaded; any failure leaves every
  installed version as it was.
- Pikara Science Studio declares `pikara-assets.pak` (or `pikara-assets_<first 16 hex of its SHA-256>.pak`) for
  v0.4.0-alpha and later: placed next to the program and announced as `PIKARA_ASSET_PACK`.
- Test report: `docs/companion-assets-TEST_REPORT.md`; end-to-end script `tools/test/companion/companion-e2e.mjs`.

### Added — RunLlama in the official catalog
- **RunLlama** (local AI model manager, MIT) is an official product: official icon, name, version list and a
  description in Traditional Chinese, Simplified Chinese and English (GUI follows the system language; `cyw info`
  follows `--lang`).
- Installs from GitHub Releases (`RunLlama_<version>_x64-setup.exe`, NSIS, silent, one folder per version) on
  **Windows x64 only**; every other OS / CPU shows "no build for this platform" without offering an install.
  Channels Alpha (default), Beta, Stable.
- Verification: GitHub digest, **required** `SHA256SUMS` (new catalog flag `requireChecksumFile`), and the minisign
  signature with the Pikara release key.
- **Acceptance before cleanup** (new catalog flag `acceptBeforePrune`): an update keeps every older version until
  the new version, started through CYW, is still running after 8 s. Only then are expired versions removed, and at
  least one previous *accepted* version is always kept for rollback (`hub::prune_after_accept`). Recorded as
  `accepted` on the installed version.
- Data: catalog `data.shareWithStableByDefault` — prerelease channels share the product's own storage unless the user
  opts out. RunLlama keeps models, chats, settings and AutoTune results in its own movable `ssd://` root; CYW never
  copies or re-downloads GGUF files. `--data isolated` uses `RUNLLAMA_STORAGE_BASE`. Uninstall keeps all data.
- Catalog `icon` (bundled official icon) and `i18n` (localized texts) fields.

### Fixed — never touch real data from tests; migrations safe for CYW 0.1.x
- **Real-data guard.** Debug builds, `test-feed` builds and runs with `PIKARA_CYW_TEST=1` (the only test variable a
  release build reads; release binaries contain none of the test-feed variable names) refuse to
  start unless `PIKARA_CYW_DATA_DIR` names a separate folder, and refuse a folder that is, contains or is inside the
  real CYW data or cache folder (absolute, case-insensitive on Windows, junctions / symlinks resolved). Such runs also
  never change the real user PATH (`PIKARA_CYW_ENV_KEY` required on Windows). The GUI checks this before anything
  else starts, and an isolated GUI keeps its WebView2 profile inside the isolated folder (before, it went to the
  real `%LOCALAPPDATA%\com.pikara.cyw\EBWebView`).
- **installed.json / settings.json stay readable by CYW 0.1.x.** Records keep the identifiers CYW 0.1.x uses
  (`pikara-science-studio`, `runx`) on disk and are mapped to the current ones in memory; a `nightly` channel
  choice is stored under separate keys that CYW 0.1.x ignores. Earlier, the first start of 0.2 re-keyed the records
  so a downgraded CYW no longer saw its installed apps.
- **Nothing dropped.** App entries this version cannot parse and unknown fields are kept and written back unchanged.
- **Backed-up, transactional migration.** Before the startup migration rewrites a file, the originals are copied to
  `backups/`; the new files are written to flushed temp files and renamed in; any failure restores every file
  byte-identical and CYW does not start. All other writes are flushed before the rename.

### Fixed
- NSIS installs passed `/D=` with forward slashes when CYW's data folder was given that way; Tauri's installer then
  ignored it and installed over the product's *previous install location* (another copy outside CYW). CYW now always
  passes a backslash Windows path, and the error names the folder it expected.
- Removing an older side-by-side NSIS version ran its uninstaller, which deletes the product's single "Apps &
  features" entry even when it belongs to a newer version. The uninstaller now runs only for the version that entry
  points at; other versions are removed as folders.

## [0.2.0-alpha] — release candidate (not yet released)

Everything since v0.1.3-alpha.

### Added — products and versions
- **Product and Version are separate objects.**
  - A product can have any number of installed versions side by side, one of them the *default* launch version.
  - installed.json schema 2 adds per-version channel, release date, changelog, data class, `keep` flag and shared-store refs. The historical `current` field stays the default, so v0.1.x can still read the file.
- **Release channels:** Stable, Beta, Alpha, **Nightly** (nightly tags no longer count as alpha).
- **Install alongside, never overwrite.**
  - Set the default version, pinned or following updates; roll back within the default's channel.
  - Uninstall a single version.
  - Automatic retention (`keepPreviousVersions`) only removes update-installed versions of the same channel, never the default, a deliberately installed version, or a running one.
- **Per-version verification:** SHA-256 (GitHub digest + SHA256SUMS) and the release signature for every version, stored on the version. A version whose record failed cannot start or become the default.
- **Data isolation and data guard:**
  - Beta/alpha/nightly get their own data directory by default, through the product's data env (Pikara Science Studio: `PIKARA_STUDIO_DATA`).
  - Each version has a data class: `cyw-data-schema: N` in its release notes, or else derived from SemVer.
  - A version with an older data class is refused, or started with an isolated profile; it never opens data a newer format already migrated.
- **Shared store:**
  - `PIKARA_SHARED_MODELS_DIR` / `PIKARA_SHARED_RUNTIMES_DIR` for every launch.
  - Large identical installed files are hard-linked to one content-addressed copy, ref-counted, and removed with the last version.
- **GUI:**
  - One card per product (icon, name, short description, install state; Open / Install / Manage versions / Details). The home page shows no release list.
  - New per-product versions page.
- **CLI:** `cyw versions P`, `cyw install P@v [--use]`, `cyw run P@v [--data default|isolated|shared]`, `cyw use P@v [--follow]`, `cyw uninstall P[@v]`. `@v` also works with `download` and `remove`.

### Added — CLI, core and platform
- `crates/cyw-core`: the Tauri-free core shared by the GUI and the CLI. A cross-process state lock serialises installed.json / settings.json writes, and a per-product install lock prevents parallel installs.
- **`cyw` command line:**
  - Commands: list, download, update, run (`/run`, `-r`), remove, rollback, path, info, doctor, `self update|versions`, plugin, completions, mode, legal, feedback.
  - Output modes: `--json`, quiet, verbose, `--yes`, and three languages; exit codes 0–6; TTY-aware progress.
  - Shipped next to the app (sidecar); the installer can add it to the user PATH.
- Package ids are full product names, case-insensitive, with no aliases. Legacy ids are migrated in place.
- **Plugin manager** with a signed plugin index: dependencies, conflicts, compatibility, verified download, safe extraction, rollback.
- Pikara Science Studio cross-platform package rules: macOS `.app.tar.gz` / `.dmg`, and a Linux CLI archive. There is no cross-platform fallback.

### Added — online services (built in, **disabled in this release**)
- Feedback Center:
  - Redaction, metadata stripping, full preview with SHA-256-confirmed upload.
  - `--open-feedback <ProductId>` (single instance) and `cyw feedback`.
- CYW Account: Argon2id, 2FA, rotating refresh tokens in the OS credential store, export and delete.
- Official/CE dual mode with an immutable per-package source, the Developer Center, and the Legal & Privacy Center (draft documents, local consent records).
- Offline trust roots:
  - The Pikara release key never enters CI.
  - The CE root certifies short-lived, revocable signing keys.
- **None of these are active in v0.2.0-alpha.** No online service URL and no CE root key ship, so feedback upload, accounts, the Developer Center and CE mode are disabled; the Official/CE switch is hidden. See `docs/feedback/README.md`.

### Changed
- **CYW's own update is fully separate from product version management.**
  - It has its own job store (`<data>/self-update/jobs.json`), worker, lock and event topic.
  - Product commands, the Downloads page and the versions pages never see it, and `cyw self …` is the only CLI path.
  - A stale self-update job left in a v0.1.x `downloads.json` is not restored into the product queue.
- A CYW started with `PIKARA_CYW_DATA_DIR` (tests) is a separate instance and does not hand off to the user's CYW.
- `release.yml` builds unsigned packages only. Signing happens offline (`tools/release/sign-offline.mjs`), and publishing is a separate manual job that re-verifies every signature.

### Fixed
- Archive installs: a launch name never resolves to a folder of the same name (e.g. `tool/` holding `tool`). Before this fix, the launch failed on macOS and Linux.
- Flaky 2FA replay test; secret-scan findings fixed rather than suppressed.

### Security
- Secret scanning (gitleaks) in CI and an opt-in pre-commit hook.
- Anti-abuse in the (disabled) online backend: atomic counters, IP HMAC, login cooldown, Turnstile, audit log.

### Migration from 0.1.x
- installed.json, settings.json and download history migrate automatically under the cross-process lock. Nothing is downloaded again, no install folder moves, and no project or user data is deleted.

### Known limitations
- macOS builds are not Apple-signed or notarized. Linux has no self-update.
- A release archive that bundles a model is still downloaded once per version; only the installed copies are shared.
- The data guard covers launches through CYW only, not shortcuts that start an executable directly.

## [0.1.3-alpha] — 2026-11-28
See `docs/release-notes/v0.1.3-alpha.md`.
