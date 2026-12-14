import { type FormEvent, useEffect, useState } from "react";
import { useLocation } from "react-router";
import { signInWithPassword } from "../api/auth";
import { type AuthorizationContext, browserAuth, signInDestination } from "../api/browserAuth";
import { AuthorizationDetails } from "../components/AuthorizationDetails";
import { SiteHeader } from "../components/SiteHeader";
import { useSession } from "../session";

interface SignInLocationState {
  readonly from?: string;
}

export default function SignIn() {
  const { state } = useSession();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const oauthQuery =
    params.has("client_id") || params.has("sig") ? location.search.slice(1) : undefined;
  const destination = signInDestination(
    params.get("return_to") ?? (location.state as SignInLocationState | null)?.from,
  );
  const [reviewedContext, setContext] = useState<{
    query: string;
    value: AuthorizationContext;
  } | null>(null);
  const context = reviewedContext?.query === oauthQuery ? reviewedContext?.value : null;
  const [contextError, setContextError] = useState<string | null>(null);
  useEffect(() => {
    if (!oauthQuery) return;
    let active = true;
    setContext(null);
    setContextError(null);
    browserAuth<AuthorizationContext>("/api/browser-auth/consent-context", {
      oauth_query: oauthQuery,
    })
      .then((value) => {
        if (active) setContext({ query: oauthQuery, value });
      })
      .catch((error: unknown) => {
        if (active)
          setContextError(error instanceof Error ? error.message : "Invalid authorization request");
      });
    return () => {
      active = false;
    };
  }, [oauthQuery]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // A new document leaves the strict authorization-page CSP behind for the product app.
    if (state.status === "signed-in" && !oauthQuery) window.location.replace(destination);
  }, [state.status, oauthQuery, destination]);

  if (state.status === "signed-in" && !oauthQuery)
    return (
      <p className="loading">
        <a href={destination}>Continue to Ayrical RF Studio</a>
      </p>
    );

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || (oauthQuery && !context)) return;
    setBusy(true);
    setError(null);
    try {
      if (await signInWithPassword(email, password, oauthQuery)) return;
      if (oauthQuery)
        throw new Error(
          "The authorization request could not be resumed. Start again from the requesting application.",
        );
      window.location.replace(destination);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign-in could not be completed.");
      setBusy(false);
    }
  }

  return (
    <>
      <SiteHeader>
        <span />
      </SiteHeader>
      <main className="signin">
        <p className="kicker">Ayrical RF Studio server</p>
        <h1>Sign in</h1>
        <p className="signin__intro">
          Use the email and password your administrator issued for this workspace.
        </p>
        {context && <AuthorizationDetails context={context} />}
        {contextError && (
          <p role="alert" className="notice notice--error">
            {contextError}
          </p>
        )}
        {oauthQuery && !context && !contextError && <p>Checking the requesting application…</p>}
        {error !== null && (
          <p className="notice notice--error" role="alert">
            {error}
          </p>
        )}
        <form onSubmit={submit} noValidate>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              name="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <button
            className="button"
            type="submit"
            disabled={busy || Boolean(oauthQuery && !context)}
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="account-page__actions">
          <a href="/forgot-password">Forgot password?</a>
        </p>
        {/* Sign-up is absent by design: Better Auth runs with signups disabled and
            accounts come from bootstrap or an invitation link, so offering a form here
            would only produce a server-side rejection. */}
        <p className="signin__provisioning">
          No account? Ask an administrator of this server for an invitation link.
        </p>
      </main>
    </>
  );
}
