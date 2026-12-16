-- Claiming an invite and allocating its share must see exactly the same circle.
CREATE TRIGGER allocate_invite AFTER UPDATE OF status ON invitations
WHEN NEW.status='used' AND OLD.status IN ('open','pending')
BEGIN
  SELECT RAISE(ABORT,'invite_conflict') WHERE NOT EXISTS (
    SELECT 1 FROM circles c JOIN users u ON u.id=NEW.claimed_by
    JOIN uploads a ON a.id=u.photo_id AND a.user_id=u.id AND a.purpose='profile' AND a.status='ready'
    WHERE c.id=NEW.circle_id AND c.status='ACTIVE' AND c.deletion_at IS NULL
    AND c.deadline>unixepoch('subsec')*1000 AND NEW.expires_at>unixepoch('subsec')*1000
    AND (c.type='ASO_EBI' OR c.member_count<c.member_limit)
    AND u.status='active' AND u.emailVerified=1 AND u.terms_at IS NOT NULL AND u.privacy_at IS NOT NULL
    AND (NEW.email IS NULL OR u.email=NEW.email) AND (NEW.phone IS NULL OR u.phone=NEW.phone)
    AND (c.approval=0 OR OLD.status='pending')
    AND NOT EXISTS (SELECT 1 FROM memberships WHERE circle_id=c.id AND user_id=u.id)
  );
  INSERT INTO memberships(circle_id,user_id,role,share,joined_at,invitation_id,category_id)
  SELECT id,NEW.claimed_by,'member',CASE
    WHEN type='ASO_EBI' THEN 0
    WHEN split='custom' THEN coalesce(NEW.share,0)
    ELSE (remaining+slots-1)/slots END,
    CAST(unixepoch('subsec')*1000 AS INTEGER),NEW.id,NEW.category_id
  FROM (SELECT c.*,member_limit-member_count AS slots,
    target-(SELECT coalesce(sum(share),0) FROM memberships WHERE circle_id=c.id AND status='joined') AS remaining
    FROM circles c WHERE id=NEW.circle_id);
  SELECT RAISE(ABORT,'invite_conflict') WHERE EXISTS(
    SELECT 1 FROM circles c WHERE c.id=NEW.circle_id AND c.type<>'ASO_EBI'
    AND ((SELECT sum(share) FROM memberships WHERE circle_id=c.id AND status='joined')>c.target
    OR (c.type='GIFT' AND c.split='custom' AND (NEW.share IS NULL OR
     (c.member_count+1=c.member_limit AND (SELECT sum(share) FROM memberships WHERE circle_id=c.id AND status='joined')<>c.target))))
  );
  UPDATE circles SET member_count=member_count+1 WHERE id=NEW.circle_id;
END;
