-- Better Auth uses ISO dates for SQLite. Application timestamps are epoch milliseconds.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0 CHECK(emailVerified IN (0,1)),
  image TEXT,
  createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  phone TEXT,
  photo_id TEXT,
  country TEXT,
  currency TEXT NOT NULL DEFAULT 'NGN',
  terms_at INTEGER,
  privacy_at INTEGER,
  marketing INTEGER NOT NULL DEFAULT 0 CHECK(marketing IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active',
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0,1))
);

CREATE TABLE session (
  id TEXT PRIMARY KEY,
  expiresAt TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX session_user ON session(userId);
CREATE INDEX session_expiry ON session(expiresAt);

CREATE TABLE account (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt TEXT,
  refreshTokenExpiresAt TEXT,
  scope TEXT,
  password TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  UNIQUE (providerId, accountId)
);
CREATE INDEX account_user ON account(userId);

CREATE TABLE verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX verification_identifier ON verification(identifier);
CREATE INDEX verification_expiry ON verification(expiresAt);

CREATE TABLE devices (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK(platform IN ('android','ios','web')),
  provider TEXT NOT NULL CHECK(provider IN ('expo','fcm')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX devices_user ON devices(user_id);

CREATE TABLE preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_notifications INTEGER NOT NULL DEFAULT 1,
  browser_push_notifications INTEGER NOT NULL DEFAULT 0,
  comment_notifications INTEGER NOT NULL DEFAULT 1,
  contribution_reminders INTEGER NOT NULL DEFAULT 1,
  circle_update_notifications INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE consent_events (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK(purpose IN ('terms','privacy','marketing')),
  granted INTEGER NOT NULL CHECK(granted IN (0,1)),
  version TEXT NOT NULL DEFAULT 'launch-v1',
  created_at INTEGER NOT NULL
);

CREATE TABLE otp_challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','sign-in','recovery')),
  display_name TEXT,
  marketing INTEGER NOT NULL DEFAULT 0,
  accepted_at INTEGER,
  proof TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX otp_expiry ON otp_challenges(expires_at);

CREATE TABLE auth_exchanges (
  digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signed_session TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX exchanges_expiry ON auth_exchanges(expires_at);

CREATE TABLE auth_budgets (
  digest TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX budgets_expiry ON auth_budgets(expires_at);

CREATE TABLE google_nonces (
  digest TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX google_expiry ON google_nonces(expires_at);

CREATE TRIGGER consent_on_signup AFTER INSERT ON users
WHEN NEW.terms_at IS NOT NULL AND NEW.privacy_at IS NOT NULL
BEGIN
  INSERT INTO consent_events(user_id,purpose,granted,created_at) VALUES
    (NEW.id,'terms',1,NEW.terms_at),
    (NEW.id,'privacy',1,NEW.privacy_at),
    (NEW.id,'marketing',NEW.marketing,NEW.terms_at);
END;

CREATE TRIGGER consent_on_accept AFTER UPDATE OF terms_at,privacy_at ON users
WHEN NEW.terms_at IS NOT NULL AND NEW.privacy_at IS NOT NULL
BEGIN
  INSERT INTO consent_events(user_id,purpose,granted,created_at) VALUES
    (NEW.id,'terms',1,NEW.terms_at),
    (NEW.id,'privacy',1,NEW.privacy_at);
END;

CREATE TRIGGER consent_on_change AFTER UPDATE OF marketing ON users
WHEN NEW.marketing <> OLD.marketing
BEGIN
  INSERT INTO consent_events(user_id,purpose,granted,created_at)
  VALUES(NEW.id,'marketing',NEW.marketing,CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
