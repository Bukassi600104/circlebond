CREATE TABLE uploads (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('profile','cover','gift','fabric','receipt')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready')),
  bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes BETWEEN 0 AND 8388608),
  sha256 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  expires_at INTEGER NOT NULL DEFAULT 0,
  staged_cleaned INTEGER NOT NULL DEFAULT 0 CHECK (staged_cleaned IN (0,1)),
  CHECK ((circle_id IS NULL) = (purpose = 'profile')),
  CHECK (status = 'ready' OR (bytes > 0 AND length(sha256) = 64 AND expires_at > created_at))
);

CREATE INDEX upload_user_quota ON uploads(user_id,created_at,bytes);
CREATE INDEX upload_global_quota ON uploads(created_at,bytes);
CREATE INDEX upload_by_circle ON uploads(circle_id);
CREATE INDEX upload_expiry ON uploads(staged_cleaned,expires_at);

-- Opaque tombstones survive foreign key cascades and failed R2 deletes.
CREATE TABLE upload_deletions (
  id TEXT PRIMARY KEY NOT NULL,
  delete_after INTEGER NOT NULL
);
CREATE INDEX upload_deletion_time ON upload_deletions(delete_after);

CREATE TRIGGER queue_upload_deletion AFTER DELETE ON uploads
BEGIN
  INSERT OR IGNORE INTO upload_deletions(id,delete_after) VALUES (OLD.id,OLD.expires_at + 60000);
END;
