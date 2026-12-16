ALTER TABLE outbox ADD COLUMN skipped_at INTEGER;
CREATE INDEX receipt_owner ON receipts(user_id,circle_id,status);

CREATE TRIGGER receipt_posted AFTER INSERT ON receipts WHEN NEW.status='pending'
BEGIN
 INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),u.id,c.id,'receipt_uploaded',
 'Someone has made a payment. Log in to check.','receipt:'||NEW.id,NEW.created_at
 FROM circles c JOIN users u ON u.id IN (c.creator_id,c.collector_id) WHERE c.id=NEW.circle_id;
END;
CREATE TRIGGER receipt_decided AFTER UPDATE OF status ON receipts
WHEN OLD.status='pending' AND NEW.status IN ('confirmed','rejected')
BEGIN
 INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),NEW.user_id,NEW.circle_id,'receipt_reviewed',
 CASE WHEN NEW.status='confirmed' THEN 'Your payment has been confirmed.' ELSE 'Please check your receipt and upload a new one.' END,
 'review:'||NEW.id,NEW.reviewed_at WHERE NEW.user_id IS NOT NULL;
 UPDATE circles SET status='TARGET_REACHED',updated_at=NEW.reviewed_at,version=version+1
 WHERE id=NEW.circle_id AND NEW.status='confirmed' AND status='ACTIVE' AND target>0 AND type<>'ASO_EBI'
 AND target<=(SELECT coalesce(sum(amount),0) FROM receipts WHERE circle_id=NEW.circle_id AND status='confirmed');
END;
CREATE TRIGGER goal_reached AFTER UPDATE OF status ON circles
WHEN NEW.status='TARGET_REACHED' AND OLD.status='ACTIVE'
BEGIN
 INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),user_id,NEW.id,'target_reached','Your circle has reached its target.',
 'goal:'||NEW.id,NEW.updated_at FROM memberships WHERE circle_id=NEW.id AND status='joined'
 ON CONFLICT(user_id,event_key) DO NOTHING;
END;
