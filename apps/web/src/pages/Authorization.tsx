import { type FormEvent, useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { type AuthorizationContext, browserAuth } from "../api/browserAuth";
import { AuthorizationDetails } from "../components/AuthorizationDetails";
import { SiteHeader } from "../components/SiteHeader";
import { useSession } from "../session";

type Review =
  | { status: "loading" }
  | { status: "ready"; context: AuthorizationContext; query: string }
  | { status: "error"; message: string }
  | { status: "done"; accepted: boolean };

export default function Authorization({ kind }: { kind: "consent" | "device" }) {
  const { state } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(location.search);
  const userCode = query.get("user_code") ?? "";
  const oauthQuery = location.search.slice(1);
  const [code, setCode] = useState(userCode);
  const [review, setReview] = useState<Review>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (state.status !== "signed-in" || (kind === "device" && !userCode)) return;
    let active = true;
    setReview({ status: "loading" });
    browserAuth<AuthorizationContext>(
      `/api/browser-auth/${kind}-context`,
      kind === "device" ? { userCode } : { oauth_query: oauthQuery },
    )
      .then((context) => {
        if (active) setReview({ status: "ready", context, query: oauthQuery });
      })
      .catch((error: unknown) => {
        if (active)
          setReview({
            status: "error",
            message: error instanceof Error ? error.message : "Unable to review this request",
          });
      });
    return () => {
      active = false;
    };
  }, [kind, userCode, oauthQuery, state.status]);

  if (state.status === "loading") return <p className="loading">Checking your session…</p>;
  if (state.status === "signed-out")
    return (
      <Navigate
        replace
        to={
          kind === "consent"
            ? `/sign-in${location.search}`
            : `/sign-in?return_to=${encodeURIComponent(`/device${location.search}`)}`
        }
      />
    );

  function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    navigate(`/device?user_code=${encodeURIComponent(code.trim())}`);
  }
  async function decide(accept: boolean) {
    if (review.status !== "ready" || review.query !== oauthQuery || busy) return;
    setBusy(true);
    try {
      if (kind === "device") {
        await browserAuth(`/api/auth/device/${accept ? "approve" : "deny"}`, {
          userCode: review.context.userCode,
        });
        setReview({ status: "done", accepted: accept });
      } else {
        const response = await browserAuth<{ url: string; redirect: boolean }>(
          "/api/auth/oauth2/consent",
          { accept, oauth_query: oauthQuery },
        );
        if (!response.redirect || !response.url)
          throw new Error("Authorization did not return a redirect");
        window.location.assign(response.url);
      }
    } catch (error) {
      setReview({
        status: "error",
        message: error instanceof Error ? error.message : "Authorization failed",
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SiteHeader>
        <span />
      </SiteHeader>
      <main className="signin">
        <p>Signed in as {state.me.user.email}</p>
        <h1>{kind === "device" ? "Connect a device" : "Authorize access"}</h1>
        {kind === "device" && !userCode ? (
          <form onSubmit={lookup}>
            <label className="field">
              Device code
              <input
                name="user_code"
                required
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="off"
              />
            </label>
            <button className="button" type="submit">
              Review request
            </button>
          </form>
        ) : (
          <>
            {(review.status === "loading" ||
              (review.status === "ready" && review.query !== oauthQuery)) && (
              <p>Checking the authorization request…</p>
            )}
            {review.status === "error" && (
              <p className="notice notice--error" role="alert">
                {review.message}
              </p>
            )}
            {review.status === "done" && (
              <p role="status">
                {review.accepted
                  ? "Device approved. Return to your CLI or application."
                  : "Access denied. No access was granted to the device."}
              </p>
            )}
            {review.status === "ready" && review.query === oauthQuery && (
              <>
                <AuthorizationDetails context={review.context} />
                <p>Approve only if you started this request and trust this application.</p>
                <button
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() => void decide(true)}
                >
                  Approve access
                </button>{" "}
                <button
                  className="button button--quiet"
                  type="button"
                  disabled={busy}
                  onClick={() => void decide(false)}
                >
                  Deny access
                </button>
              </>
            )}
          </>
        )}
      </main>
    </>
  );
}
