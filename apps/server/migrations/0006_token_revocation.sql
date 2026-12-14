-- Delegated access (CLI device tokens, MCP OAuth tokens) ends when an account is secured.
-- Access tokens are signed JWTs verified without a database read, so the server also records
-- when each user's delegated access was last revoked and refuses bearers issued at or before it.
CREATE TABLE user_token_revocation (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- Unix seconds, comparable with a JWT `iat`.
  revoked_at INTEGER NOT NULL
);

-- Recording a revocation removes everything that could mint or carry new access: refresh tokens
-- (so the refresh grant fails), stored access tokens, consents, and pending device codes.
CREATE TRIGGER user_token_revocation_insert AFTER INSERT ON user_token_revocation
BEGIN
  DELETE FROM oauth_access_token WHERE user_id = NEW.user_id;
  DELETE FROM oauth_refresh_token WHERE user_id = NEW.user_id;
  DELETE FROM oauth_consent WHERE user_id = NEW.user_id;
  DELETE FROM device_code WHERE user_id = NEW.user_id;
END;

-- A changed password (self-service reset, change, or an administrator's set-password) and a ban
-- revoke delegated access in the same statement, whichever code path made the change.
CREATE TRIGGER account_password_revokes_tokens AFTER UPDATE OF password ON account
WHEN NEW.password IS NOT OLD.password
BEGIN
  INSERT OR REPLACE INTO user_token_revocation (user_id, revoked_at)
  VALUES (NEW.user_id, CAST(strftime('%s', 'now') AS INTEGER));
END;

-- Better Auth's set-user-password and reset-password create the credential row when the user
-- has none yet (an account that never had a password); that is a password change too. A user
-- being created has no sessions or tokens yet, so creation itself revokes nothing.
CREATE TRIGGER account_password_insert_revokes_tokens AFTER INSERT ON account
WHEN NEW.provider_id = 'credential' AND NEW.password IS NOT NULL AND (
  EXISTS (SELECT 1 FROM session WHERE user_id = NEW.user_id)
  OR EXISTS (SELECT 1 FROM oauth_refresh_token WHERE user_id = NEW.user_id)
  OR EXISTS (SELECT 1 FROM oauth_access_token WHERE user_id = NEW.user_id)
  OR EXISTS (SELECT 1 FROM oauth_consent WHERE user_id = NEW.user_id)
  OR EXISTS (SELECT 1 FROM device_code WHERE user_id = NEW.user_id)
)
BEGIN
  INSERT OR REPLACE INTO user_token_revocation (user_id, revoked_at)
  VALUES (NEW.user_id, CAST(strftime('%s', 'now') AS INTEGER));
END;

CREATE TRIGGER user_ban_revokes_tokens AFTER UPDATE OF banned ON user
WHEN NEW.banned = 1 AND OLD.banned IS NOT 1
BEGIN
  INSERT OR REPLACE INTO user_token_revocation (user_id, revoked_at)
  VALUES (NEW.id, CAST(strftime('%s', 'now') AS INTEGER));
END;
