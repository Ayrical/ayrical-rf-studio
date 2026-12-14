import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type AccountResponse,
  ApiError,
  type BootstrapRequest,
  type InvitationSignUpRequest,
  type Organization,
  type OrgRole,
  type User,
} from "@ayrical-rf/cloud-api";
import type { CloudAuth } from "./auth.js";
import type { Db } from "./db.js";

/** Better Auth's issuer for email/password accounts (`createLocalAccountIssuer("credential")`). */
const CREDENTIAL_ISSUER = "local:credential";

function newId(): string {
  return randomBytes(16).toString("hex");
}

/** Better Auth stores Drizzle `timestamp` columns as Unix seconds. */
function unixSeconds(date = new Date()): number {
  return Math.floor(date.getTime() / 1000);
}

export function bootstrapTokenMatches(actual: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const left = Buffer.from(actual, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function isBootstrapped(db: Db): boolean {
  return db.prepare("SELECT 1 FROM bootstrap_state WHERE key='owner'").get() !== undefined;
}

/**
 * Insert a user with an email/password credential, as Better Auth's own sign-up would, inside
 * the caller's SQLite transaction. Only the password hash is computed outside it.
 */
function insertCredentialUser(
  db: Db,
  user: { id: string; email: string; name: string; role: "admin" | "user"; emailVerified: boolean },
  passwordHash: string,
  now: number,
): void {
  db.prepare(
    "INSERT INTO user (id, name, email, email_verified, created_at, updated_at, role) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(user.id, user.name, user.email, user.emailVerified ? 1 : 0, now, now, user.role);
  db.prepare(
    "INSERT INTO account (id, issuer, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, ?, 'credential', ?, ?, ?, ?)",
  ).run(newId(), CREDENTIAL_ISSUER, user.id, user.id, passwordHash, now, now);
}

function insertMember(db: Db, organizationId: string, userId: string, role: OrgRole, now: number) {
  db.prepare(
    "INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(newId(), organizationId, userId, role, now);
}

async function hashPassword(auth: CloudAuth, password: string): Promise<string> {
  return (await auth.$context).password.hash(password);
}

/**
 * Create the instance owner (Better Auth `admin` role) and the first organization in one SQLite
 * transaction, guarded by the operator's one-time token. The claim row commits with the user,
 * credential, organization and owner membership or not at all, so a failure can never leave an
 * orphaned user that locks bootstrap out (#432). Once it commits, the token is refused.
 */
export async function bootstrapOwner(
  db: Db,
  auth: CloudAuth,
  expectedToken: string | undefined,
  input: BootstrapRequest,
): Promise<AccountResponse> {
  if (!bootstrapTokenMatches(input.token, expectedToken))
    throw new ApiError("forbidden", "Bootstrap token is invalid");
  if (isBootstrapped(db))
    throw new ApiError("conflict", "This server has already been bootstrapped");
  const passwordHash = await hashPassword(auth, input.password);
  const now = unixSeconds();
  const user: User = { id: newId(), email: input.email.toLowerCase(), name: input.name };
  const organization: Organization = {
    id: newId(),
    name: input.organization.name,
    slug: input.organization.slug,
  };
  db.transaction(() => {
    const claim = db
      .prepare(
        "INSERT OR IGNORE INTO bootstrap_state (key, used_at, user_id) VALUES ('owner', ?, ?)",
      )
      .run(new Date().toISOString(), user.id);
    if (claim.changes !== 1)
      throw new ApiError("conflict", "This server has already been bootstrapped");
    insertCredentialUser(db, { ...user, role: "admin", emailVerified: true }, passwordHash, now);
    db.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run(
      organization.id,
      organization.name,
      organization.slug,
      now,
    );
    insertMember(db, organization.id, user.id, "owner", now);
  }).immediate();
  return { user, organization };
}

interface InvitationRow {
  id: string;
  organization_id: string;
  email: string;
  role: OrgRole;
  status: string;
  expires_at: number;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Create (or, on a resend, replace) the one-time secret for an invitation link. Only its SHA-256
 * is stored; the secret itself goes to the invitee once, by email or through the inviting
 * administrator, and is never shown again.
 */
export function issueInvitationSecret(db: Db, invitationId: string): string {
  const secret = randomBytes(32).toString("base64url");
  db.prepare(
    "INSERT OR REPLACE INTO invitation_secret (invitation_id, secret_sha256, created_at) VALUES (?, ?, ?)",
  ).run(invitationId, sha256Hex(secret), new Date().toISOString());
  return secret;
}

function invalidInvitation(): ApiError {
  return new ApiError("not_found", "This invitation link is invalid, expired, or already used");
}

/**
 * The pending, unexpired invitation whose link secret matches, compared in constant time. Every
 * failure looks the same, so the link route reveals nothing about invitations or accounts to a
 * caller without the secret.
 */
function invitationForSecret(db: Db, invitationId: string, secret: string): InvitationRow {
  const row = db
    .prepare<[string, number], InvitationRow & { secret_sha256: string }>(
      "SELECT i.*, s.secret_sha256 FROM invitation i JOIN invitation_secret s ON s.invitation_id = i.id WHERE i.id=? AND i.status='pending' AND i.expires_at>?",
    )
    .get(invitationId, unixSeconds());
  const expected = Buffer.from(row?.secret_sha256 ?? "0".repeat(64), "hex");
  const actual = Buffer.from(sha256Hex(secret), "hex");
  if (!row || expected.byteLength !== 32 || !timingSafeEqual(actual, expected))
    throw invalidInvitation();
  return row;
}

/** Join the organization and spend the invitation and its secret. Runs inside a transaction. */
function consumeInvitation(db: Db, invitation: InvitationRow, userId: string, now: number) {
  insertMember(db, invitation.organization_id, userId, invitation.role, now);
  db.prepare("UPDATE invitation SET status='accepted' WHERE id=? AND status='pending'").run(
    invitation.id,
  );
  db.prepare("DELETE FROM invitation_secret WHERE invitation_id=?").run(invitation.id);
}

function invitationOrganization(db: Db, invitation: InvitationRow): Organization {
  const organization = db
    .prepare<[string], Organization>("SELECT id, name, slug FROM organization WHERE id=?")
    .get(invitation.organization_id);
  if (!organization) throw invalidInvitation();
  return organization;
}

/**
 * Accept an invitation by creating the invited account, with the secret from the invitation link.
 * The account, its membership and the spent invitation commit together, and the account can join
 * nothing else this way: every other invitation needs its own link.
 *
 * `emailVerified` is true only when the link was delivered by email, which proves the invitee
 * controls the address. A link an administrator handed out proves nothing about the mailbox, so
 * that account stays unverified and cannot accept invitations by email if email is enabled later.
 */
export async function signUpWithInvitation(
  db: Db,
  auth: CloudAuth,
  invitationId: string,
  input: InvitationSignUpRequest,
  options: { emailVerified: boolean },
): Promise<AccountResponse> {
  const preview = invitationForSecret(db, invitationId, input.token);
  const existing = (email: string) =>
    db.prepare("SELECT 1 FROM user WHERE lower(email)=lower(?)").get(email) !== undefined;
  const accountExists = () =>
    new ApiError(
      "conflict",
      "An account already exists for this email. Sign in, then open the invitation link again.",
    );
  if (existing(preview.email)) throw accountExists();
  const passwordHash = await hashPassword(auth, input.password);
  const now = unixSeconds();
  return db
    .transaction(() => {
      // Re-checked under the write lock: the secret may have been spent while hashing.
      const invitation = invitationForSecret(db, invitationId, input.token);
      if (existing(invitation.email)) throw accountExists();
      const organization = invitationOrganization(db, invitation);
      const user: User = { id: newId(), email: invitation.email.toLowerCase(), name: input.name };
      insertCredentialUser(
        db,
        { ...user, role: "user", emailVerified: options.emailVerified },
        passwordHash,
        now,
      );
      consumeInvitation(db, invitation, user.id, now);
      return { user, organization };
    })
    .immediate();
}

/** A signed-in account accepts an invitation for its own email with the link's secret. */
export function acceptInvitationWithSecret(
  db: Db,
  invitationId: string,
  token: string,
  account: User,
): AccountResponse {
  return db
    .transaction(() => {
      const invitation = invitationForSecret(db, invitationId, token);
      if (invitation.email.toLowerCase() !== account.email.toLowerCase())
        throw new ApiError(
          "forbidden",
          "This invitation is for a different email address. Sign in with the invited account.",
        );
      const organization = invitationOrganization(db, invitation);
      const member = db
        .prepare("SELECT 1 FROM member WHERE organization_id=? AND user_id=?")
        .get(organization.id, account.id);
      if (member !== undefined)
        throw new ApiError("conflict", "You are already a member of this organization");
      consumeInvitation(db, invitation, account.id, unixSeconds());
      return { user: account, organization };
    })
    .immediate();
}
