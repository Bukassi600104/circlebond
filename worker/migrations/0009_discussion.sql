ALTER TABLE comments ADD COLUMN parent_id TEXT REFERENCES comments(id) ON DELETE SET NULL;
ALTER TABLE comments ADD COLUMN moderation_reason TEXT;
CREATE TRIGGER announcement_posted AFTER INSERT ON announcements
BEGIN
 INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),m.user_id,NEW.circle_id,'announcement',NEW.title||': '||substr(NEW.body,1,240),'announcement:'||NEW.id,NEW.created_at
 FROM memberships m WHERE m.circle_id=NEW.circle_id AND m.status='joined';
END;
CREATE TRIGGER announcement_removed AFTER DELETE ON announcements
BEGIN
 DELETE FROM notifications WHERE circle_id=OLD.circle_id AND event_key='announcement:'||OLD.id;
END;
