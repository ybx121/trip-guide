-- Test-only, one fixed synthetic checklist. No migration of existing device data.
CREATE TABLE demo_checklist_commits (
  sequence INTEGER PRIMARY KEY,
  op_id TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  board TEXT NOT NULL CHECK(json_valid(board)),
  receipt TEXT NOT NULL CHECK(json_valid(receipt))
);
