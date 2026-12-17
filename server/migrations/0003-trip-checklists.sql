-- Test-only. Leave the beta.6 table and all of its operation receipts intact.
CREATE TABLE test_checklist_commits (
  trip TEXT NOT NULL CHECK (trip IN ('jeju', 'japan')),
  sequence INTEGER NOT NULL,
  op_id TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  board TEXT NOT NULL CHECK (json_valid(board) AND json_extract(board, '$.trip') = trip),
  receipt TEXT NOT NULL CHECK (json_valid(receipt)),
  PRIMARY KEY (trip, sequence)
) WITHOUT ROWID;
