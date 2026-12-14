CREATE TABLE project_registry (
  id TEXT PRIMARY KEY NOT NULL,
  org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  local_project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  lifecycle_state TEXT NOT NULL,
  portable_format TEXT NOT NULL,
  portable_format_version INTEGER NOT NULL,
  project_schema_version INTEGER NOT NULL,
  current_revision INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES user(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  -- The head's scenario index (id, name, state, base) as JSON, written with every commit, so
  -- listings never parse full project state.
  scenarios TEXT NOT NULL DEFAULT '[]',
  UNIQUE(org_id, local_project_id)
);
CREATE INDEX project_registry_org ON project_registry(org_id);

CREATE TABLE project_blob (
  project_id TEXT NOT NULL REFERENCES project_registry(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  media_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_id, sha256)
);
CREATE INDEX project_blob_org ON project_blob(org_id);

CREATE TABLE org_storage_quota (
  org_id TEXT PRIMARY KEY NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  limit_bytes INTEGER NOT NULL CHECK(limit_bytes >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes >= 0)
);
