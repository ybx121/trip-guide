-- Test authentication only. No trip, backup or production tables.
CREATE TABLE auth_context (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  environment TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL
);
INSERT INTO auth_context VALUES (1, 'test', 148679092, 'Ov23liJ8yRbTCiWHii0w', 1);

CREATE TABLE auth_starts (
  id TEXT PRIMARY KEY,
  installation TEXT NOT NULL,
  started INTEGER NOT NULL
);
CREATE INDEX auth_starts_time ON auth_starts(started);

CREATE TABLE login_attempts (
  id TEXT PRIMARY KEY,
  installation TEXT NOT NULL,
  label TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('redirect','pair')),
  challenge TEXT NOT NULL,
  state_hash TEXT NOT NULL UNIQUE,
  verifier TEXT,
  stage TEXT NOT NULL CHECK (stage IN ('waiting','exchanging','approved')),
  completion_hash TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);
CREATE INDEX attempts_expire ON login_attempts(expires);
CREATE INDEX attempts_install ON login_attempts(installation);

-- A fresh grant replaces the generation of this installation. Access tokens
-- from other tabs are valid only within that same generation.
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  generation TEXT NOT NULL UNIQUE,
  installation TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1)),
  refresh_hash TEXT NOT NULL UNIQUE
);
CREATE TABLE auth_access (
  hash TEXT PRIMARY KEY,
  generation TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX access_expire ON auth_access(expires);

CREATE TABLE spent_refresh (
  hash TEXT PRIMARY KEY,
  generation TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX spent_expire ON spent_refresh(expires);
