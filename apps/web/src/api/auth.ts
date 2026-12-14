import { createAuthClient } from "better-auth/client";

/**
 * Same-origin Better Auth client. `baseURL` is deliberately unset: the server
 * serves this bundle and `/api/auth` from one origin (ADR 0006), so the browser's
 * own origin is the right base in production, in preview, and behind the dev
 * server's `/api` proxy.
 */
export const authClient = createAuthClient({ basePath: "/api/auth" });

/**
 * Open sign-up is intentionally absent. Accounts come from the one-time instance
 * bootstrap or from accepting an organization invitation (Better Auth runs with
 * `disableSignUp`), so the web client offers no path that would fail server-side.
 */
export async function signInWithPassword(
  email: string,
  password: string,
  oauthQuery?: string,
): Promise<boolean> {
  const { data, error } = await authClient.signIn.email({
    email,
    password,
    ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
  });
  if (error)
    throw new Error(
      error.status === 401 || error.status === 403
        ? "That email and password do not match an Ayrical RF Studio account."
        : (error.message ?? "Sign-in could not be completed. Try again."),
    );
  return Boolean(data?.redirect && data.url);
}

export async function signOut(): Promise<void> {
  const { error } = await authClient.signOut();
  if (error) throw new Error("Sign-out could not be completed. Try again.");
}
