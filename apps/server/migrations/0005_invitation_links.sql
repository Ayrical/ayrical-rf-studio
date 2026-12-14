-- The one-time secret carried by an invitation link (`#token=...`). An invitation ID is not a
-- credential: Better Auth shows IDs to organization administrators and to the invited address.
-- Only the SHA-256 of the 32-byte secret is stored. It is single-use (the invitation leaves
-- 'pending' when accepted) and expires with the invitation.
CREATE TABLE invitation_secret (
  invitation_id TEXT PRIMARY KEY NOT NULL REFERENCES invitation(id) ON DELETE CASCADE,
  secret_sha256 TEXT NOT NULL CHECK(length(secret_sha256) = 64),
  created_at TEXT NOT NULL
);
