# Changelog

All notable changes to Create Your World. Versions follow SemVer; `-alpha` builds are pre-releases.

## [Unreleased] — storage URIs (`vault://`)

### Added
- **Pikara storage URI spec** (`docs/dev-spec/STORAGE_URIS.md`): `res://` (program resources, replaced on update), `vault://` (persistent data, never deleted or overwritten on update), `cache://` (safe to clear), `temp://`. `vault://` means persistent, **not encrypted**.
- **`crates/pikara-vfs`** (MIT): one shared resolver for every Pikara program. Per-product roots on Windows, macOS and Linux, a user-chosen vault location (`storage.json`; rename or verified copy, with rollback), path traversal / symlink / junction checks, legacy aliases (`ssd://` = `vault://`), migration with backup and rollback, and a `DeleteGuard`.
- Catalog field `vault` (`dir`, `env`, `paths`) for a product's persistent data. If absent, the product id is used.

### Changed
- Every deletion Create Your World makes now goes through the vault guard. A target that is, is inside, or contains a `vault://` root is refused and nothing is deleted. This covers installing over a version folder, removing staging folders and old backups, pruning old versions after an update, uninstalling a version or a product, removing plugins, self-update clean-up and clearing the API cache.
- Uninstall keeps `vault://` data by default. CYW has no option that deletes it.

### Tests
- `cyw-core`: pruning after an update keeps a version folder that holds a vault. Uninstalling that folder is refused. Clearing the cache cannot reach a vault. Vault roots cover every catalog product and the data profiles.
- `cyw-cli` (real binary, isolated `PIKARA_CYW_DATA_DIR`): models, chat history and AutoTune results survive an update and an uninstall, including a vault inside an install folder.
- `pikara-vfs`: 18 tests (old and new names resolve identically, traversal, junction/symlink, move rollback, guard, migration rollback).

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
