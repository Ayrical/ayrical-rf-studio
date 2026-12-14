import { z } from "zod";

/** Cookie-only account flows; callbacks are fixed to this document's origin. */
export class AccountError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super("The account request could not be completed.");
  }
}

async function accountRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok)
    throw new AccountError(result.code ?? result.error?.code ?? "UNKNOWN", response.status);
  return result as T;
}

export function requestPasswordReset(email: string): Promise<unknown> {
  return accountRequest("/request-password-reset", {
    email,
    redirectTo: `${window.location.origin}/reset-password`,
  });
}
export function resetPassword(token: string, newPassword: string): Promise<unknown> {
  return accountRequest("/reset-password", { token, newPassword });
}
export function sendVerificationEmail(email: string): Promise<unknown> {
  return accountRequest("/send-verification-email", {
    email,
    callbackURL: `${window.location.origin}/verify-email`,
  });
}
const verificationSessionSchema = z
  .object({ user: z.object({ email: z.email(), emailVerified: z.boolean() }) })
  .nullable();
export async function verificationSession() {
  return verificationSessionSchema.parse(await accountRequest("/get-session"));
}
const invitationSchema = z.object({
  id: z.string(),
  email: z.email(),
  role: z.string(),
  organizationName: z.string(),
  inviterEmail: z.email(),
  status: z.string(),
  expiresAt: z.string(),
});
export type Invitation = z.infer<typeof invitationSchema>;
export async function getInvitation(id: string): Promise<Invitation> {
  return invitationSchema.parse(
    await accountRequest(`/organization/get-invitation?id=${encodeURIComponent(id)}`),
  );
}
/**
 * Accept with the invitation link's one-time secret when the link carried one (always, on a server
 * without email), otherwise by the verified account address through Better Auth.
 */
export async function acceptInvitation(invitationId: string, token?: string): Promise<unknown> {
  if (token === undefined)
    return accountRequest("/organization/accept-invitation", { invitationId });
  const response = await fetch(`/api/v1/invitations/${encodeURIComponent(invitationId)}/accept`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const result = await response.json();
  if (!response.ok) throw new AccountError(result.error?.code ?? "UNKNOWN", response.status);
  return result;
}

/**
 * The secret from an invitation link's fragment (`#token=...`). Fragments never reach a server.
 * It is kept in this tab's session storage so it survives the sign-in round trip after the page
 * drops the fragment from the address bar.
 */
export function invitationLinkSecret(
  invitationId: string | null,
  hash: string,
): string | undefined {
  if (!invitationId) return undefined;
  const key = `rfstudio.invitation.${invitationId}`;
  const fragment = new URLSearchParams(hash.replace(/^#/u, "")).get("token");
  if (fragment) sessionStorage.setItem(key, fragment);
  return sessionStorage.getItem(key) ?? undefined;
}

/** Refuse missing, repeated, oversized or control-bearing bearer values. */
export function accountQueryValue(search: string, name: string): string | null {
  const values = new URLSearchParams(search).getAll(name);
  const value = values[0];
  return values.length === 1 &&
    value &&
    value.length <= 1024 &&
    !Array.from(value).some(
      (character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
    )
    ? value
    : null;
}
