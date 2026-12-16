-- All money is whole naira. Dates are UTC milliseconds, with deadlines shown in Lagos.
CREATE TABLE request_limits (
 key TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 PRIMARY KEY(key,bucket)
);
CREATE INDEX limit_expiry ON request_limits(expires_at);

CREATE TABLE circles (
 id TEXT PRIMARY KEY, creator_id TEXT NOT NULL REFERENCES users(id), collector_id TEXT NOT NULL REFERENCES users(id),
 type TEXT NOT NULL CHECK(type IN ('GIFT','SUPPORT','ASO_EBI')),
 status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PUBLISHED','ACTIVE','TARGET_REACHED','FULFILMENT','COMPLETED','CANCELLED','ARCHIVED','PURGED')),
 name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', target INTEGER NOT NULL DEFAULT 0 CHECK(target>=0),
 member_limit INTEGER NOT NULL CHECK(member_limit>0 AND (member_limit<=100 OR type='ASO_EBI')),
 member_count INTEGER NOT NULL DEFAULT 1 CHECK(member_count>=1 AND (type='ASO_EBI' OR member_count<=member_limit)),
 deadline INTEGER, cover_id TEXT, gift_id TEXT, bank_name TEXT, account_name TEXT, account_number TEXT,
 split TEXT NOT NULL DEFAULT 'equal' CHECK(split IN ('equal','custom')), support_type TEXT,
 beneficiary TEXT, private_beneficiary INTEGER NOT NULL DEFAULT 0, show_target INTEGER NOT NULL DEFAULT 1,
 show_total INTEGER NOT NULL DEFAULT 1, hide_amounts INTEGER NOT NULL DEFAULT 0, approval INTEGER NOT NULL DEFAULT 0,
 donations_enabled INTEGER NOT NULL DEFAULT 0, reminders_enabled INTEGER NOT NULL DEFAULT 1,
 reminder_first INTEGER NOT NULL DEFAULT 3, reminder_last INTEGER NOT NULL DEFAULT 0,
 slow_seconds INTEGER NOT NULL DEFAULT 0, comments_enabled INTEGER NOT NULL DEFAULT 1,
 fee_tier TEXT, fee_naira INTEGER, version INTEGER NOT NULL DEFAULT 1, published_at INTEGER,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER, purge_at INTEGER,
 deletion_at INTEGER, purged_at INTEGER
) STRICT;
CREATE INDEX circle_deadlines ON circles(status,deadline);
CREATE INDEX circle_retention ON circles(purge_at);
CREATE INDEX circles_owner ON circles(creator_id);
CREATE TRIGGER fixed_creator BEFORE UPDATE OF creator_id ON circles WHEN OLD.creator_id<>NEW.creator_id
BEGIN
 SELECT RAISE(ABORT,'creator_locked');
END;

CREATE TABLE categories (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 name TEXT NOT NULL,price INTEGER NOT NULL DEFAULT 0,gift TEXT,UNIQUE(circle_id,name)
);
CREATE TABLE fabrics (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 category_id TEXT REFERENCES categories(id) ON DELETE CASCADE,photo_id TEXT NOT NULL,name TEXT
);
CREATE TABLE yard_prices (
 fabric_id TEXT NOT NULL REFERENCES fabrics(id) ON DELETE CASCADE, yards INTEGER NOT NULL CHECK(yards>0),
 price INTEGER NOT NULL CHECK(price>0),PRIMARY KEY(fabric_id,yards)
);
CREATE TABLE invitations (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 digest TEXT NOT NULL UNIQUE,email TEXT COLLATE NOCASE,phone TEXT,invited_by TEXT NOT NULL REFERENCES users(id),
 category_id TEXT REFERENCES categories(id) ON DELETE CASCADE,share INTEGER CHECK(share>=0),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','revoked','declined','used','pending')),
 expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL,claimed_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX circle_invites ON invitations(circle_id,status);
CREATE TABLE memberships (
 circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('creator','member','co_admin')),
 share INTEGER NOT NULL DEFAULT 0 CHECK(share>=0),joined_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'joined' CHECK(status IN ('joined','left')),
 invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL,category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
 muted INTEGER NOT NULL DEFAULT 0,interested INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(circle_id,user_id)
);
CREATE INDEX user_memberships ON memberships(user_id,status);
CREATE UNIQUE INDEX single_creator ON memberships(circle_id) WHERE role='creator';

CREATE TABLE orders (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,category_id TEXT REFERENCES categories(id),
 fabric_id TEXT REFERENCES fabrics(id),yards INTEGER,price INTEGER CHECK(price>0),
 status TEXT NOT NULL DEFAULT 'placed' CHECK(status IN ('placed','cancelled','dispatched','delivered')),
 created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);
CREATE INDEX circle_orders ON orders(circle_id,status);
CREATE TABLE order_contacts (
 order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,name TEXT NOT NULL,
 address TEXT NOT NULL,phone TEXT NOT NULL,email TEXT NOT NULL
);
CREATE TABLE donation_links (
 digest TEXT PRIMARY KEY,circle_id TEXT NOT NULL UNIQUE REFERENCES circles(id) ON DELETE CASCADE,created_at INTEGER NOT NULL
);
CREATE TABLE donors (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 name TEXT NOT NULL,email TEXT NOT NULL,phone TEXT NOT NULL,anonymous INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE receipts (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,donor_id TEXT REFERENCES donors(id) ON DELETE CASCADE,
 upload_id TEXT NOT NULL UNIQUE,amount INTEGER NOT NULL CHECK(amount>0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected')),
 reason TEXT,reviewer_id TEXT REFERENCES users(id) ON DELETE SET NULL,reviewed_at INTEGER,
 created_at INTEGER NOT NULL DEFAULT (unixepoch()*1000),
 CHECK(status<>'rejected' OR length(trim(coalesce(reason,'')))>0)
) STRICT;
CREATE INDEX receipt_balances ON receipts(circle_id,status,user_id);
CREATE TABLE notifications (
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE,kind TEXT NOT NULL,body TEXT NOT NULL,
 event_key TEXT NOT NULL,created_at INTEGER NOT NULL,read_at INTEGER, UNIQUE(user_id,event_key)
);
CREATE INDEX inbox ON notifications(user_id,created_at);
CREATE TABLE outbox (
 notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
 channel TEXT NOT NULL CHECK(channel IN ('email','push')),attempts INTEGER NOT NULL DEFAULT 0,
 next_at INTEGER NOT NULL,sent_at INTEGER,PRIMARY KEY(notification_id,channel)
);
CREATE INDEX undelivered ON outbox(next_at) WHERE sent_at IS NULL;
CREATE TRIGGER enqueue_notice AFTER INSERT ON notifications
BEGIN
 INSERT INTO outbox(notification_id,channel,next_at) VALUES(NEW.id,'push',NEW.created_at);
 INSERT INTO outbox(notification_id,channel,next_at) SELECT NEW.id,'email',NEW.created_at
 WHERE NEW.kind='retention' OR (NEW.kind='reminder' AND NOT EXISTS(SELECT 1 FROM preferences WHERE user_id=NEW.user_id AND email_notifications=0));
END;

CREATE TABLE announcements (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 title TEXT NOT NULL,body TEXT NOT NULL,pinned INTEGER NOT NULL,important INTEGER NOT NULL,
 comments_enabled INTEGER NOT NULL,created_at INTEGER NOT NULL
);
CREATE INDEX circle_announcements ON announcements(circle_id,created_at);
CREATE TABLE comments (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 announcement_id TEXT REFERENCES announcements(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 body TEXT NOT NULL,hidden INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL
);
CREATE INDEX circle_comments ON comments(circle_id,created_at);
CREATE TABLE chat_blocks (
 circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 blocker TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,blocked TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(circle_id,blocker,blocked),CHECK(blocker<>blocked)
);
CREATE TABLE message_reports (
 id TEXT PRIMARY KEY,circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 reporter TEXT REFERENCES users(id) ON DELETE SET NULL,source TEXT NOT NULL CHECK(source IN ('comment','chat')),
 message_id TEXT NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',created_at INTEGER NOT NULL,
 UNIQUE(circle_id,source,message_id,reporter)
);
CREATE TABLE deletion_votes (
 circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 response TEXT NOT NULL CHECK(response IN ('ok','object')),reason TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(circle_id,user_id)
);
CREATE TABLE privacy_requests (
 id TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE SET NULL,email TEXT NOT NULL,
 purpose TEXT NOT NULL,details TEXT,status TEXT NOT NULL DEFAULT 'open',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
);
CREATE INDEX privacy_inbox ON privacy_requests(status,created_at);
CREATE TABLE legal_versions (
 version TEXT PRIMARY KEY,terms_url TEXT NOT NULL,privacy_url TEXT NOT NULL,effective_at INTEGER
);
CREATE TABLE admin_events (
 id TEXT PRIMARY KEY,admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,action TEXT NOT NULL,
 subject_id TEXT,created_at INTEGER NOT NULL
);
CREATE TABLE vendor_waitlist (
 id TEXT PRIMARY KEY,business_name TEXT NOT NULL,contact_name TEXT NOT NULL,phone TEXT NOT NULL,
 email TEXT NOT NULL,products TEXT NOT NULL CHECK(products IN ('fabrics','gifts','both')),city TEXT NOT NULL,
 link TEXT,rc_number TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
);
CREATE TABLE vendor_contacts (
 contact TEXT PRIMARY KEY,vendor_id TEXT NOT NULL REFERENCES vendor_waitlist(id) ON DELETE CASCADE
);
CREATE TABLE vendor_consents (
 id TEXT PRIMARY KEY,vendor_id TEXT NOT NULL REFERENCES vendor_waitlist(id) ON DELETE CASCADE,granted_at INTEGER NOT NULL
);
