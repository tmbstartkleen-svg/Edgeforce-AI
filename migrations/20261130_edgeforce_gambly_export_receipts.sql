-- Manual isolated staging migration only. No runtime migration or activation.
CREATE TABLE IF NOT EXISTS edgeforce_gambly_export_receipts (
  sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 1000),
  previous_hash TEXT NOT NULL CHECK (previous_hash ~ '^[a-f0-9]{64}$'),
  receipt_hash TEXT NOT NULL UNIQUE CHECK (receipt_hash ~ '^[a-f0-9]{64}$'),
  captured_at TIMESTAMPTZ NOT NULL,
  payload TEXT NOT NULL CHECK (octet_length(payload) <= 8192),
  stored_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE edgeforce_gambly_export_receipts IS
  'Research-only caller-declared export digest and aggregate status receipts. Not forecast admission or verified synchronization.';
