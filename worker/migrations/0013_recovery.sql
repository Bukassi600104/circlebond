ALTER TABLE users ADD COLUMN legacy_marketing INTEGER CHECK(legacy_marketing IS NULL OR legacy_marketing IN (0,1));
ALTER TABLE memberships ADD COLUMN legacy_fulfilment TEXT;
ALTER TABLE invitations ADD COLUMN legacy_contact_name TEXT;
ALTER TABLE announcements ADD COLUMN source_author_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE TABLE historical_acceptances (
  invitation_id TEXT NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  responded_at INTEGER,
  PRIMARY KEY(invitation_id,user_id)
) STRICT;
ALTER TABLE memberships ADD COLUMN legacy_pledge INTEGER CHECK(legacy_pledge IS NULL OR legacy_pledge>=0);
ALTER TABLE categories ADD COLUMN gift_upload_id TEXT;
ALTER TABLE categories ADD COLUMN legacy_description TEXT;
ALTER TABLE categories ADD COLUMN legacy_delivery TEXT;
ALTER TABLE receipts ADD COLUMN replacement_of TEXT;
ALTER TABLE receipts ADD COLUMN legacy_note TEXT;
-- Legacy settlements stay outside the Monnify transaction path. Never retry them.
CREATE TABLE historical_activations (
  id TEXT PRIMARY KEY NOT NULL,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT,
  provider_reference TEXT,
  status TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  currency TEXT NOT NULL CHECK(currency='NGN'),
  created_at INTEGER NOT NULL,
  settled_at INTEGER
) STRICT;

-- A trigger runs in the same commit as each erasure. No names, addresses or images.
-- Recovery replays a current independently retained copy before enabling reads.
CREATE TABLE recovery_erasures (
  seq INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('circle','account','retention','upload')),
  subject_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  UNIQUE (kind,subject_id)
) STRICT;
CREATE TRIGGER record_circle_erasure AFTER DELETE ON circles
BEGIN
  INSERT OR IGNORE INTO recovery_erasures(kind,subject_id,occurred_at)
  VALUES ('circle',OLD.id,CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
CREATE TRIGGER record_profile_erasure AFTER DELETE ON users
BEGIN
  INSERT OR IGNORE INTO recovery_erasures(kind,subject_id,occurred_at)
  VALUES ('account',OLD.id,CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
CREATE TRIGGER record_file_erasure AFTER DELETE ON uploads
BEGIN
  INSERT OR IGNORE INTO recovery_erasures(kind,subject_id,occurred_at)
  VALUES ('upload',OLD.id,CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
CREATE TRIGGER record_retention_erasure AFTER UPDATE OF purged_at ON circles
WHEN OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO recovery_erasures(kind,subject_id,occurred_at)
  VALUES ('retention',NEW.id,NEW.purged_at);
END;
