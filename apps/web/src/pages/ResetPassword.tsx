import { type FormEvent, useState } from "react";
import { useLocation } from "react-router";
import { AccountError, accountQueryValue, resetPassword } from "../api/account";
import { AccountPage } from "../components/AccountPage";

export default function ResetPassword() {
  const { search } = useLocation();
  const token = accountQueryValue(search, "token");
  const invalid = !token || new URLSearchParams(search).has("error");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !token || invalid || expired) return;
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await resetPassword(token, password);
      setPassword("");
      setConfirmation("");
      setDone(true);
      window.history.replaceState(null, "", "/reset-password");
    } catch (cause) {
      if (cause instanceof AccountError && cause.code === "INVALID_TOKEN") setExpired(true);
      else setError("The password could not be reset. Use 8–128 characters and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccountPage title="Choose a new password">
      {done ? (
        <p role="status" className="notice">
          Your password has been reset. Sign in with your new password.
        </p>
      ) : invalid || expired ? (
        <p role="alert" className="notice notice--error">
          This reset link is invalid, expired, or already used. Request a new link.
        </p>
      ) : (
        <form onSubmit={submit}>
          <label className="field">
            <span>New password</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Confirm new password</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="notice notice--error">
              {error}
            </p>
          )}
          <button type="submit" className="button" disabled={busy}>
            {busy ? "Resetting password…" : "Reset password"}
          </button>
        </form>
      )}
      <p className="account-page__actions">
        <a href={done ? "/sign-in" : "/forgot-password"}>
          {done ? "Sign in" : "Request a new reset link"}
        </a>
      </p>
    </AccountPage>
  );
}
