-- Bounded, synthetic samples only. No business ledger or backup schema.
CREATE TABLE test_ledger_events (
  channel TEXT NOT NULL CHECK (channel IN ('probe','session')),
  trip TEXT NOT NULL CHECK (trip IN ('jeju','japan')),
  sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 64),
  op_id TEXT NOT NULL CHECK (length(op_id) = 36),
  command TEXT NOT NULL CHECK (length(command) <= 512 AND json_valid(command) AND json_extract(command,'$.id') IS op_id),
  PRIMARY KEY (channel,trip,sequence),
  UNIQUE (channel,trip,op_id)
) WITHOUT ROWID;

CREATE TABLE test_ledger_receipts (
  channel TEXT NOT NULL,
  trip TEXT NOT NULL,
  op_id TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 43),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 64),
  outcome TEXT NOT NULL CHECK (outcome IN ('applied','review','unchanged')),
  PRIMARY KEY (channel,trip,op_id),
  FOREIGN KEY (channel,trip,op_id) REFERENCES test_ledger_events(channel,trip,op_id)
) WITHOUT ROWID;
