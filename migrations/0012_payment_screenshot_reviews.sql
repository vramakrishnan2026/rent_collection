-- Store every UPI screenshot for owner review; never treat an image as proof of payment.
CREATE TABLE IF NOT EXISTS payment_screenshot_reviews (
  id TEXT PRIMARY KEY,
  tenancy_id TEXT REFERENCES tenancies(id) ON DELETE SET NULL,
  drive_file_id TEXT,
  file_name TEXT,
  amount INTEGER,
  paid_on TEXT,
  paid_at TEXT,
  utr TEXT,
  payer TEXT,
  payee TEXT,
  bank_app TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'received', 'not_received')),
  risk_flags TEXT NOT NULL DEFAULT '[]',
  risk_note TEXT,
  uploaded_by TEXT,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_reviews_pending ON payment_screenshot_reviews(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_reviews_utr ON payment_screenshot_reviews(utr);
