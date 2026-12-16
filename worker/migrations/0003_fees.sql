-- Monnify receives only fees for BondCircle services. Receipts never enter this ledger.
CREATE TABLE fee_attempts (
  payment_reference TEXT PRIMARY KEY,
  transaction_reference TEXT UNIQUE,
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK (mode IN ('sandbox', 'live')),
  purpose TEXT NOT NULL CHECK (purpose IN ('publish', 'extension', 'upgrade')),
  version INTEGER NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('10', '30', '100', 'typical', 'large')),
  base_naira INTEGER NOT NULL CHECK (base_naira > 0),
  months INTEGER NOT NULL CHECK (months >= 0),
  amount_naira INTEGER NOT NULL CHECK (amount_naira > 0),
  deadline INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('creating', 'pending', 'failed', 'applying', 'paid', 'review')),
  checkout_url TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  CHECK ((status = 'paid') = (settled_at IS NOT NULL)),
  CHECK (status IN ('creating', 'failed') OR transaction_reference IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX one_open_fee_per_circle ON fee_attempts(circle_id)
  WHERE status IN ('creating', 'pending', 'applying', 'review');
CREATE INDEX fees_by_circle ON fee_attempts(circle_id, created_at DESC);
CREATE INDEX fees_by_creator ON fee_attempts(creator_id, created_at DESC);
