import { type FormEvent, useEffect, useState } from "react";
import { useLocation } from "react-router";
import { sendVerificationEmail, verificationSession } from "../api/account";
import { AccountPage } from "../components/AccountPage";

export default function VerifyEmail() {
  const { search } = useLocation();
  const hasError = new URLSearchParams(search).has("error");
  const [verified, setVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    verificationSession()
      .then((session) => {
        if (active) {
          setVerified(session?.user.emailVerified === true);
          setEmail(session?.user.email ?? "");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await sendVerificationEmail(email.trim());
      setSent(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccountPage title="Email verification">
      {loading ? (
        <p role="status">Checking your account…</p>
      ) : verified ? (
        <>
          <p role="status" className="notice">
            Your account email is verified.
          </p>
          <p className="signin__intro">To accept an invitation, reopen its original email link.</p>
          <a className="button" href="/app">
            Continue to Studio
          </a>
        </>
      ) : (
        <>
          {hasError && (
            <p role="alert" className="notice notice--error">
              This verification link is invalid or expired. Request a new link below.
            </p>
          )}
          <p className="signin__intro">
            If you followed a verification email, sign in to check your account. For an invitation,
            reopen its original link after verification.
          </p>
          {sent ? (
            <p role="status" className="notice">
              Verification link requested. If this account needs verification, check your inbox. If
              no email arrives, contact your administrator.
            </p>
          ) : (
            <form onSubmit={submit}>
              <label className="field">
                <span>Email</span>
                <input
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              {error && (
                <p role="alert" className="notice notice--error">
                  The request could not be completed. Try again later.
                </p>
              )}
              <button className="button" type="submit" disabled={busy}>
                {busy ? "Requesting link…" : "Send verification link"}
              </button>
            </form>
          )}
        </>
      )}
      <p className="account-page__actions">
        <a href="/sign-in">Sign in</a>
      </p>
    </AccountPage>
  );
}
