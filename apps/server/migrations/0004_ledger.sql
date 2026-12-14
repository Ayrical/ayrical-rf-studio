-- The project ledger. One Durable Object per project held these rows before ADR 0008; the
-- server now serializes commits per project in-process and writes each commit in one SQLite
-- transaction (src/ledger.ts).
--
-- Each revision keeps its recorded transaction (events), never full state. Full state is kept
-- at the head (ledger_head.state) and, for revision 0 and every 100th revision, as a
-- content-addressed checkpoint file <data>/checkpoints/<org>/<project>/<state_sha256>.json.
CREATE TABLE ledger_head (
  project_id TEXT PRIMARY KEY NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  state TEXT NOT NULL,
  snapshot_checksum TEXT NOT NULL,
  state_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  transaction_id TEXT
);

CREATE TABLE ledger_commit (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  transaction_id TEXT NOT NULL,
  -- The client's pre-rebase transaction id. NULL for imported history, which has none.
  original_transaction_id TEXT,
  transaction_json TEXT NOT NULL,
  snapshot_checksum TEXT NOT NULL,
  state_sha256 TEXT NOT NULL,
  PRIMARY KEY(project_id, revision),
  UNIQUE(project_id, transaction_id)
);

CREATE TABLE ledger_checkpoint (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  -- Which revisions are checkpoints is project-core's PROJECT_CHECKPOINT_INTERVAL (src/ledger.ts).
  revision INTEGER NOT NULL CHECK(revision >= 0),
  transaction_id TEXT,
  created_at TEXT NOT NULL,
  snapshot_checksum TEXT NOT NULL,
  state_sha256 TEXT NOT NULL,
  PRIMARY KEY(project_id, revision)
);

-- Who submitted each revision, from the verified principal, never from the request body.
CREATE TABLE ledger_submission (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  transaction_id TEXT,
  user_id TEXT NOT NULL,
  principal_kind TEXT NOT NULL,
  client_id TEXT,
  submitted_at TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('import','commit')),
  PRIMARY KEY(project_id, revision),
  UNIQUE(project_id, transaction_id)
);

-- Recorded history is immutable. Rows leave only with their project (ON DELETE CASCADE).
CREATE TRIGGER ledger_commit_immutable BEFORE UPDATE ON ledger_commit
BEGIN SELECT RAISE(ABORT, 'rfstudio_ledger_is_append_only'); END;
CREATE TRIGGER ledger_checkpoint_immutable BEFORE UPDATE ON ledger_checkpoint
BEGIN SELECT RAISE(ABORT, 'rfstudio_ledger_is_append_only'); END;
CREATE TRIGGER ledger_submission_immutable BEFORE UPDATE ON ledger_submission
BEGIN SELECT RAISE(ABORT, 'rfstudio_ledger_is_append_only'); END;

CREATE TABLE project_sync_client (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, client_id)
);

CREATE TABLE project_conflict_resolution (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  resolution_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_id, resolution_id)
);
