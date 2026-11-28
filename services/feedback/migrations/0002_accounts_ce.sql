-- CYW accounts, anti-abuse, legal consents, CE developer center, boards (docs/api/ACCOUNT_CE.md).
-- Phase-1 `users` rows become accounts: users.id is the account id (ULID for new accounts).
-- `login` / `login_lc` are kept for compatibility (new accounts store nickname / "id:<user_id>").

ALTER TABLE users ADD COLUMN email_norm TEXT;
ALTER TABLE users ADD COLUMN password_hash TEXT;            -- Argon2id PHC string
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
ALTER TABLE users ADD COLUMN nickname TEXT;
ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE users ADD COLUMN homepage TEXT;
ALTER TABLE users ADD COLUMN github_login TEXT;
ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;          -- AES-GCM encrypted TOTP secret
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN deleted_at INTEGER;
CREATE UNIQUE INDEX idx_users_email ON users(email_norm) WHERE email_norm IS NOT NULL;
UPDATE users SET nickname = login WHERE nickname IS NULL;
UPDATE users SET github_login = login WHERE github_id IS NOT NULL;

-- Phase-1 30-day GitHub sessions are replaced by 15-minute access tokens bound to a device.
DELETE FROM sessions;
ALTER TABLE sessions ADD COLUMN device_id TEXT;
CREATE INDEX idx_sessions_device ON sessions(device_id);

-- Roles / badges / bans keyed by account id (server-side only).
CREATE TABLE account_roles (
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('official_staff', 'official_maintainer', 'ce_reviewer', 'ce_admin')),
  granted_by TEXT,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, role)
);
CREATE TABLE account_badges (
  user_id    TEXT NOT NULL REFERENCES users(id),
  badge      TEXT NOT NULL CHECK (badge IN ('official', 'ce_reviewer', 'verified_developer')),
  granted_by TEXT,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, badge)
);
CREATE TABLE account_bans (
  user_id    TEXT PRIMARY KEY REFERENCES users(id),
  reason     TEXT NOT NULL DEFAULT '',
  banned_by  TEXT,
  created_at INTEGER NOT NULL
);
INSERT INTO account_roles (user_id, role, granted_by, granted_at)
  SELECT u.id, CASE r.role WHEN 'developer' THEN 'official_staff' ELSE 'official_maintainer' END, r.granted_by, r.granted_at
    FROM roles r JOIN users u ON u.login_lc = r.login_lc WHERE r.role IN ('developer', 'maintainer');
INSERT INTO account_bans (user_id, reason, banned_by, created_at)
  SELECT u.id, b.reason, b.banned_by, b.created_at FROM bans b JOIN users u ON u.login_lc = b.login_lc;
DROP TABLE roles;
DROP TABLE bans;

CREATE TABLE devices (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  revoked_at   INTEGER
);
CREATE INDEX idx_devices_user ON devices(user_id);

CREATE TABLE refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  device_id  TEXT NOT NULL REFERENCES devices(id),
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER                          -- set when rotated; presenting it again = reuse
);
CREATE INDEX idx_refresh_device ON refresh_tokens(device_id);

CREATE TABLE step_up_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  device_id  TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE mfa_challenges (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  device_name TEXT NOT NULL,
  platform    TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);

CREATE TABLE recovery_codes (
  user_id   TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  used_at   INTEGER,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id);

CREATE TABLE human_checks (
  id         TEXT PRIMARY KEY,
  purpose    TEXT NOT NULL CHECK (purpose IN ('register', 'login', 'forgot')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  passed     INTEGER NOT NULL DEFAULT 0,      -- the Turnstile token itself is never stored
  used_at    INTEGER
);

CREATE TABLE cli_device_logins (
  device_code_hash TEXT PRIMARY KEY,
  user_code        TEXT NOT NULL UNIQUE,
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  approved_user_id TEXT,
  approved_at      INTEGER,
  consumed_at      INTEGER
);

CREATE TABLE consents (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  scope      TEXT NOT NULL CHECK (scope IN ('official', 'ce')),
  doc        TEXT NOT NULL,
  version    TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  language   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  withdrawn_at INTEGER                        -- withdrawal keeps the row as history
);
CREATE INDEX idx_consents_user ON consents(user_id);

CREATE TABLE dev_mailbox (
  id         TEXT PRIMARY KEY,
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_dev_mailbox_to ON dev_mailbox(to_addr, created_at);

-- ---- anti-abuse -----------------------------------------------------------------------------------
ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE login_failures (
  account_key  TEXT NOT NULL,                 -- user id, or "e:<hash>" for unknown addresses
  ip_h         TEXT NOT NULL,                 -- daily-rotating HMAC of the IP, never the IP
  fails        INTEGER NOT NULL,
  last_fail_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  PRIMARY KEY (account_key, ip_h)
);

CREATE TABLE limit_overrides (
  bucket      TEXT PRIMARY KEY,
  limit_value INTEGER NOT NULL,
  window_s    INTEGER NOT NULL,
  updated_by  TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE limiter_blocks (
  bucket  TEXT NOT NULL,
  hour    INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  PRIMARY KEY (bucket, hour)
);

CREATE TABLE audit_log (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  actor_id  TEXT,
  action    TEXT NOT NULL,
  target    TEXT,
  details   TEXT NOT NULL,                    -- canonical JSON
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL UNIQUE              -- SHA-256(prev_hash || canonical_json(entry))
);

-- ---- CE developer center --------------------------------------------------------------------------
CREATE TABLE developers (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE REFERENCES users(id),
  namespace     TEXT NOT NULL UNIQUE,         -- immutable
  namespace_key TEXT NOT NULL UNIQUE,         -- namespace without non-alphanumerics (look-alike guard)
  display_name  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE developer_keys (
  id           TEXT PRIMARY KEY,
  developer_id TEXT NOT NULL REFERENCES developers(id),
  public_key   TEXT NOT NULL,                 -- minisign public key (base64 line)
  key_id       TEXT NOT NULL,                 -- 16 hex, as minisign prints it
  status       TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected', 'superseded')),
  created_at   INTEGER NOT NULL,
  reviewed_by  TEXT,
  reviewed_at  INTEGER,
  notes        TEXT
);
CREATE INDEX idx_developer_keys_dev ON developer_keys(developer_id, status);

CREATE TABLE ce_software (
  id             TEXT PRIMARY KEY,            -- ce:<namespace>/<Name>
  id_lc          TEXT NOT NULL UNIQUE,
  developer_id   TEXT NOT NULL REFERENCES developers(id),
  namespace      TEXT NOT NULL,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL,
  repo           TEXT NOT NULL,
  license        TEXT NOT NULL,
  homepage       TEXT,
  tagline        TEXT NOT NULL,
  description    TEXT NOT NULL,
  feedback_json  TEXT NOT NULL,
  categories_json TEXT NOT NULL DEFAULT '[]',
  templates_json TEXT NOT NULL DEFAULT '{}',
  security_json  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'listed', 'delisted')),
  owner_nonce    TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE ce_members (
  software_id TEXT NOT NULL REFERENCES ce_software(id),
  user_id     TEXT NOT NULL REFERENCES users(id),
  role        TEXT NOT NULL CHECK (role IN ('owner', 'maintainer', 'triager')),
  added_by    TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (software_id, user_id)
);
CREATE INDEX idx_ce_members_user ON ce_members(user_id);

CREATE TABLE ce_ownership (
  id          TEXT PRIMARY KEY,
  software_id TEXT NOT NULL REFERENCES ce_software(id),
  method      TEXT NOT NULL CHECK (method IN ('github', 'file')),
  verified_by TEXT NOT NULL,
  verified_at INTEGER NOT NULL,
  details     TEXT NOT NULL
);
CREATE INDEX idx_ce_ownership_sw ON ce_ownership(software_id);

CREATE TABLE ce_submissions (
  id           TEXT PRIMARY KEY,
  software_id  TEXT NOT NULL REFERENCES ce_software(id),
  kind         TEXT NOT NULL CHECK (kind IN ('listing', 'update')),
  version      TEXT NOT NULL,
  tag          TEXT NOT NULL,
  assets_json  TEXT NOT NULL,
  key_id       TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected')),
  declarations_json  TEXT,                  -- cyw.declarations/v1 (untrusted author data)
  needs_human_review INTEGER NOT NULL DEFAULT 0,
  flags_json   TEXT NOT NULL DEFAULT '[]',
  reasons_json TEXT NOT NULL DEFAULT '[]',    -- verification failures (status rejected at submit time)
  submitted_by TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  reviewed_by  TEXT,
  reviewed_at  INTEGER,
  notes        TEXT
);
CREATE INDEX idx_ce_submissions_status ON ce_submissions(status, created_at);

CREATE TABLE ce_versions (
  software_id   TEXT NOT NULL REFERENCES ce_software(id),
  version       TEXT NOT NULL,
  tag           TEXT NOT NULL,
  published_at  INTEGER NOT NULL,
  assets_json   TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  PRIMARY KEY (software_id, version)
);

CREATE TABLE ce_index_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  sequence     INTEGER NOT NULL,
  generated_at INTEGER NOT NULL,
  index_json   TEXT NOT NULL,
  signature    TEXT
);

CREATE TABLE ce_download_dedupe (
  key        TEXT PRIMARY KEY,                -- HMAC(ip_h, software, day)
  expires_at INTEGER NOT NULL
);
CREATE TABLE ce_download_daily (
  software_id TEXT NOT NULL,
  day         TEXT NOT NULL,
  count       INTEGER NOT NULL,
  PRIMARY KEY (software_id, day)
);

-- ---- boards -----------------------------------------------------------------------------------------
ALTER TABLE feedback ADD COLUMN board TEXT NOT NULL DEFAULT 'official';
ALTER TABLE feedback ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';
ALTER TABLE feedback ADD COLUMN subcategory TEXT;              -- per-software category id (CE boards)
CREATE INDEX idx_feedback_board ON feedback(board, visibility);
