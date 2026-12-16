ALTER TABLE uploads ADD COLUMN donation_digest TEXT;
CREATE UNIQUE INDEX donation_upload ON uploads(donation_digest) WHERE donation_digest IS NOT NULL;
CREATE TRIGGER record_donation AFTER INSERT ON donors
BEGIN
 SELECT RAISE(ABORT,'donation_closed') WHERE NOT EXISTS(
 SELECT 1 FROM circles c JOIN donation_links l ON l.circle_id=c.id WHERE c.id=NEW.circle_id AND c.type='SUPPORT' AND c.status='ACTIVE' AND c.deletion_at IS NULL AND c.donations_enabled=1 AND c.deadline>unixepoch('subsec')*1000);
END;
