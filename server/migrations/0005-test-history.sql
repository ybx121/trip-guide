-- A single fixed two-device rehearsal. Each row IS the operation and its receipt.
-- No ledger contents, user-provided member IDs or credentials.
CREATE TABLE test_history_imports (
  sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 32),
  op_id TEXT NOT NULL UNIQUE CHECK (length(op_id) = 36),
  actor TEXT NOT NULL CHECK (length(actor) = 43),
  source TEXT NOT NULL CHECK (source IN ('pc','pad')),
  basis INTEGER NOT NULL CHECK (basis IN (0,1,2)),
  result TEXT NOT NULL CHECK (length(result) = 64),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 43),
  revision INTEGER NOT NULL CHECK (revision IN (1,2)),
  outcome TEXT NOT NULL CHECK (outcome IN ('applied','unchanged')),
  CHECK ((sequence=1 AND source='pc' AND basis=0 AND revision=1 AND outcome='applied')
      OR (sequence=2 AND source='pad' AND basis=1 AND revision=2 AND outcome='applied')
      OR (sequence>2 AND basis=2 AND revision=2 AND outcome='unchanged'))
);
