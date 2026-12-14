import { lazy, Suspense, useEffect } from "react";
import { Outlet, Route, Routes, useLocation } from "react-router";
import AppShell from "./components/AppShell";
import { NotFound } from "./components/NotFound";
import { useInstanceMode } from "./instance/context";
import AcceptInvitation from "./pages/AcceptInvitation";
import Authorization from "./pages/Authorization";
import ConnectAgent from "./pages/ConnectAgent";
import ForgotPassword from "./pages/ForgotPassword";
import ProjectEditor from "./pages/ProjectEditor";
import Projects from "./pages/Projects";
import ResetPassword from "./pages/ResetPassword";
import SignIn from "./pages/SignIn";
import VerifyEmail from "./pages/VerifyEmail";
import { SessionProvider, useSession } from "./session";

/** Local mode never loads the account pages or the session client. */
const LocalRoutes = lazy(() => import("./local/LocalRoutes"));

function RequireSession() {
  const { state } = useSession();
  const location = useLocation();
  const target = `/sign-in?return_to=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
  useEffect(() => {
    if (state.status === "signed-out") window.location.replace(target);
  }, [state.status, target]);
  if (state.status === "loading") return <p className="loading">Checking your session…</p>;
  if (state.status === "signed-out")
    return (
      <p className="loading">
        <a href={target}>Sign in</a> to continue.
      </p>
    );
  return <Outlet />;
}

/** Served by an Ayrical RF Studio server: accounts, organizations and cloud projects. */
function ServerRoutes() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="login" element={<SignIn />} />
        <Route path="sign-in" element={<SignIn />} />
        <Route path="forgot-password" element={<ForgotPassword />} />
        <Route path="reset-password" element={<ResetPassword />} />
        <Route path="verify-email" element={<VerifyEmail />} />
        <Route path="accept-invitation" element={<AcceptInvitation />} />
        <Route path="consent" element={<Authorization kind="consent" />} />
        <Route path="device" element={<Authorization kind="device" />} />
        <Route element={<RequireSession />}>
          <Route element={<AppShell />}>
            <Route path="app" element={<Projects />} />
            <Route path="app/connect" element={<ConnectAgent />} />
          </Route>
          <Route path="app/projects/:projectId" element={<ProjectEditor />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </SessionProvider>
  );
}

/**
 * Paths are relative: this subtree is mounted under the root splat route in App.
 *
 * One build, two modes (ADR 0008): an Ayrical RF Studio server identifies itself at `/api/v1/instance`
 * and gets sign-in and cloud projects; anything else (a static host, a downloaded copy, no
 * network) runs local-only on project files, with no account and no request to the origin.
 */
export default function AppRoutes() {
  const mode = useInstanceMode();
  if (!mode) return <p className="loading">Loading…</p>;
  if (mode.kind === "server") return <ServerRoutes />;
  return (
    <Suspense fallback={<p className="loading">Loading…</p>}>
      <LocalRoutes />
    </Suspense>
  );
}
