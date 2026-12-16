CREATE INDEX circle_deletion_due ON circles(deletion_at);
CREATE TRIGGER deletion_notice AFTER UPDATE OF deletion_at ON circles WHEN OLD.deletion_at IS NULL AND NEW.deletion_at IS NOT NULL
BEGIN
 INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),user_id,NEW.id,'deletion','Your circle is due for deletion in 72 hours. Open the circle to agree or object.','deletion:'||NEW.id,NEW.deletion_at-259200000
 FROM memberships WHERE circle_id=NEW.id AND status='joined';
END;
CREATE TRIGGER clear_closed_records AFTER UPDATE OF purged_at ON circles WHEN OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL
BEGIN
 DELETE FROM uploads WHERE circle_id=NEW.id AND purpose='receipt';
 DELETE FROM receipts WHERE circle_id=NEW.id;
 DELETE FROM donors WHERE circle_id=NEW.id;
 DELETE FROM orders WHERE circle_id=NEW.id;
 DELETE FROM invitations WHERE circle_id=NEW.id;
 DELETE FROM donation_links WHERE circle_id=NEW.id;
 UPDATE memberships SET share=0,interested=0,category_id=NULL WHERE circle_id=NEW.id;
 DELETE FROM notifications WHERE circle_id=NEW.id AND kind IN ('receipt_uploaded','receipt_reviewed','reminder','manual_reminder','retention','target_reached');
END;
