import { type FormEvent, useState } from "react";
import { requestPasswordReset } from "../api/account";
import { AccountPage } from "../components/AccountPage";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccountPage title="Reset your password">
      <p className="signin__intro">Enter the email for your administrator-provisioned account.</p>
      {sent ? (
        <p role="status" className="notice">
          Reset link requested. If an account is eligible, check your inbox and spam folder. If no
          email arrives, contact your administrator.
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
            {busy ? "Requesting link…" : "Send reset link"}
          </button>
        </form>
      )}
      <p className="account-page__actions">
        <a href="/sign-in">Back to sign in</a>
      </p>
    </AccountPage>
  );
}
