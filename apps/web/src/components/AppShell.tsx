import { Bot, ChevronDown, FolderKanban, LogOut } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router";
import { signOut } from "../api/auth";
import { useSession, useSignedInSession } from "../session";
import { BrandMark, Wordmark } from "./Brand";
import { usePopover } from "./usePopover";
import "../studio/styles/tokens.css";
import "../studio/styles/primitives.css";
import "../studio/styles/chrome.css";

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}

function AccountMenu() {
  const me = useSignedInSession();
  const { forgetSession } = useSession();
  const navigate = useNavigate();
  const popover = usePopover();
  const [signOutError, setSignOutError] = useState(false);

  async function endSession(): Promise<void> {
    // The cookie is cleared server-side first; the local state follows so a failed
    // sign-out never leaves the UI claiming to be signed out while the session lives.
    try {
      await signOut();
    } catch {
      setSignOutError(true);
      return;
    }
    forgetSession();
    navigate("/", { replace: true });
  }

  return (
    <div className="account-menu">
      <button type="button" className="account-menu__trigger" {...popover.triggerProps}>
        <span className="account-menu__avatar" aria-hidden="true">
          {(me.user.name || me.user.email).slice(0, 1).toUpperCase()}
        </span>
        <span className="account-menu__email">{me.user.email}</span>
        <span className="sr-only">Account</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {popover.open ? (
        <div className="popover account-menu__panel" {...popover.panelProps}>
          <div className="account-menu__who">
            <strong>{me.user.name}</strong>
            <span>{me.user.email}</span>
          </div>
          {me.organizations.length > 0 ? (
            <ul className="account-menu__orgs" aria-label="Your organizations">
              {me.organizations.map((organization) => (
                <li key={organization.id}>
                  <span>{organization.name}</span>
                  <span className="account-menu__role">{roleLabel(organization.role)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {signOutError ? (
            <p role="alert" className="account-menu__error">
              Sign-out could not be confirmed. You are still signed in; try again.
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn--ghost account-menu__signout"
            onClick={() => void endSession()}
          >
            <LogOut size={14} aria-hidden="true" />
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AppTopBar() {
  return (
    <header className="topbar">
      <Link className="topbar__brand" to="/app" aria-label="Ayrical RF Studio">
        <BrandMark />
        <Wordmark />
      </Link>
      <nav className="topbar__nav" aria-label="Main">
        <NavLink to="/app" end className="topbar__link">
          <FolderKanban size={15} aria-hidden="true" />
          Projects
        </NavLink>
        <NavLink to="/app/connect" className="topbar__link">
          <Bot size={15} aria-hidden="true" />
          Connect an agent
        </NavLink>
      </nav>
      <AccountMenu />
    </header>
  );
}

/** A dark signed-in surface without the top bar, for states shown in place of the planner. */
export function AppFrame({ children }: { readonly children: ReactNode }) {
  return <div className="app-frame">{children}</div>;
}

/** Layout route for signed-in pages: one top bar, one token set, shared with the planner. */
export default function AppShell() {
  return (
    <div className="app-frame">
      <AppTopBar />
      <Outlet />
    </div>
  );
}
