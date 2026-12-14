import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  AccountError,
  acceptInvitation,
  accountQueryValue,
  getInvitation,
  type Invitation,
  invitationLinkSecret,
  sendVerificationEmail,
} from "../api/account";
import { signOut } from "../api/auth";
import { AccountPage } from "../components/AccountPage";
import { useSession } from "../session";

type Review = {
  key: string;
  invitation?: Invitation;
  error?: "wrong-account" | "verification" | "unavailable";
};
function invitationError(error: unknown): NonNullable<Review["error"]> {
  if (error instanceof AccountError) {
    if (error.code === "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION") return "wrong-account";
    if (
      error.code === "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION" ||
      error.code === "EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION"
    )
      return "verification";
  }
  return "unavailable";
}

export default function AcceptInvitation() {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const invitationId = accountQueryValue(search, "invitationId");
  const linkSecret = useMemo(() => invitationLinkSecret(invitationId, hash), [invitationId, hash]);
  // Keep the link secret out of the address bar and history once it is stored for this tab.
  useEffect(() => {
    if (hash) navigate({ search }, { replace: true });
  }, [hash, navigate, search]);
  const { state, refresh, forgetSession } = useSession();
  const user = state.status === "signed-in" ? state.me.user : null;
  const userId = user?.id;
  const userEmail = user?.email;
  const key = JSON.stringify([invitationId, userId, userEmail]);
  const [review, setReview] = useState<Review | null>(null);
  const current = review?.key === key ? review : null;
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const returnPath = invitationId
    ? `/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`
    : "/app";
  const signInPath = `/sign-in?return_to=${encodeURIComponent(returnPath)}`;
  useEffect(() => {
    if (!userEmail || !invitationId) return;
    let active = true;
    setReview(null);
    setActionError(null);
    setSent(false);
    getInvitation(invitationId)
      .then((invitation) => {
        if (!active) return;
        if (
          invitation.id !== invitationId ||
          invitation.status !== "pending" ||
          !Number.isFinite(Date.parse(invitation.expiresAt)) ||
          Date.parse(invitation.expiresAt) <= Date.now()
        )
          setReview({ key, error: "unavailable" });
        else if (invitation.email.toLowerCase() !== userEmail.toLowerCase())
          setReview({ key, error: "wrong-account" });
        else setReview({ key, invitation });
      })
      .catch((error) => {
        if (active) setReview({ key, error: invitationError(error) });
      });
    return () => {
      active = false;
    };
  }, [invitationId, key, userEmail]);

  async function accept() {
    if (busy || !invitationId || !current?.invitation) return;
    setBusy(true);
    setActionError(null);
    try {
      await acceptInvitation(invitationId, linkSecret);
      setAccepted(key);
      await refresh();
    } catch (error) {
      setReview({ key, error: invitationError(error) });
    } finally {
      setBusy(false);
    }
  }
  async function switchAccount() {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await signOut();
      forgetSession();
      window.location.replace(signInPath);
    } catch {
      setActionError("Sign-out could not be completed. Try again.");
      setBusy(false);
    }
  }
  async function verify() {
    if (busy || !user) return;
    setBusy(true);
    setActionError(null);
    try {
      await sendVerificationEmail(user.email);
      setSent(true);
    } catch {
      setActionError("The verification request could not be completed. Try again later.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AccountPage title="Organization invitation">
      {!invitationId ? (
        <p role="alert" className="notice notice--error">
          This invitation link is invalid. Ask your administrator for a new invitation.
        </p>
      ) : state.status === "loading" ? (
        <p role="status">Checking your account…</p>
      ) : !user ? (
        <>
          <p className="signin__intro">
            Sign in with the existing account that received this invitation. Accounts are
            provisioned by an administrator.
          </p>
          <a className="button" href={signInPath}>
            Sign in to review invitation
          </a>
        </>
      ) : accepted === key ? (
        <>
          <p role="status" className="notice">
            Invitation accepted. You can now open the organization in Studio.
          </p>
          <a className="button" href="/app">
            Continue to Studio
          </a>
        </>
      ) : (
        <>
          <p className="signin__intro">Signed in as {user.email}.</p>
          {!current ? (
            <p role="status">Checking the invitation…</p>
          ) : current.invitation ? (
            <>
              <dl className="account-page__details">
                <div>
                  <dt>Organization</dt>
                  <dd>{current.invitation.organizationName}</dd>
                </div>
                <div>
                  <dt>Invited by</dt>
                  <dd>{current.invitation.inviterEmail}</dd>
                </div>
                <div>
                  <dt>Account</dt>
                  <dd>{current.invitation.email}</dd>
                </div>
                <div>
                  <dt>Role</dt>
                  <dd>{current.invitation.role}</dd>
                </div>
              </dl>
              <p>Accepting joins this organization with the role shown above.</p>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void accept()}
              >
                {busy ? "Accepting…" : "Accept invitation"}
              </button>
            </>
          ) : current.error === "wrong-account" ? (
            <p role="alert" className="notice notice--error">
              This invitation belongs to another account. Sign in with the email that received it.
            </p>
          ) : current.error === "verification" ? (
            <>
              <p className="notice">
                Verify your account email before reviewing or accepting this invitation. After
                verification, reopen this invitation link.
              </p>
              {sent ? (
                <p role="status">
                  Verification link requested. If your account needs verification, check your inbox.
                  If no email arrives, contact your administrator.
                </p>
              ) : (
                <button
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() => void verify()}
                >
                  {busy ? "Requesting link…" : "Send verification link"}
                </button>
              )}
            </>
          ) : (
            <p role="alert" className="notice notice--error">
              This invitation is unavailable, expired, or already used. Ask your administrator for a
              new invitation if you still need access.
            </p>
          )}
          {actionError && (
            <p role="alert" className="notice notice--error">
              {actionError}
            </p>
          )}
          <p className="account-page__actions">
            <button
              className="button button--quiet"
              type="button"
              disabled={busy}
              onClick={() => void switchAccount()}
            >
              Use another account
            </button>
          </p>
        </>
      )}
    </AccountPage>
  );
}
