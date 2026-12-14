import type { Db } from "./db.js";

/**
 * End a user's delegated access (CLI device tokens, MCP OAuth tokens). The insert fires the
 * `user_token_revocation_insert` trigger, which deletes the user's refresh tokens, stored access
 * tokens, consents and pending device codes; bearers issued until now are refused by
 * `bearerUserAllowed`. Password changes and bans do the same through database triggers
 * (migrations/0006_token_revocation.sql).
 */
export function revokeDelegatedAccess(db: Db, userId: string): void {
  db.prepare(
    "INSERT OR REPLACE INTO user_token_revocation (user_id, revoked_at) VALUES (?, CAST(strftime('%s', 'now') AS INTEGER))",
  ).run(userId);
}

/**
 * Whether a verified bearer token may still act for its user: the user exists, is not banned,
 * and the token was issued after the user's delegated access was last revoked. Signature checks
 * alone cannot see any of this, and a token lives until it expires.
 */
export function bearerUserAllowed(db: Db, userId: unknown, issuedAt: unknown): boolean {
  if (typeof userId !== "string") return false;
  const row = db
    .prepare<
      [string],
      { banned: number | null; ban_expires: number | null; revoked_at: number | null }
    >(
      "SELECT u.banned, u.ban_expires, r.revoked_at FROM user u LEFT JOIN user_token_revocation r ON r.user_id = u.id WHERE u.id = ?",
    )
    .get(userId);
  if (!row) return false;
  const now = Math.floor(Date.now() / 1000);
  if (row.banned === 1 && (row.ban_expires === null || row.ban_expires > now)) return false;
  if (row.revoked_at !== null && (typeof issuedAt !== "number" || issuedAt <= row.revoked_at))
    return false;
  return true;
}
