import { FolderKanban, HardDrive } from "lucide-react";
import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { BrandMark, Wordmark } from "../components/Brand";
import { LOCAL_LOCATION_NOTE } from "./localWorkspace";
import "../studio/styles/tokens.css";
import "../studio/styles/primitives.css";
import "../studio/styles/chrome.css";

/** The quiet statement of where local-mode data lives. */
export function LocalIndicator() {
  return (
    <span
      className="local-indicator"
      title="Projects are kept in this browser and in the files you save. No account, and nothing is sent to a server."
    >
      <HardDrive size={14} aria-hidden="true" />
      {LOCAL_LOCATION_NOTE}
    </span>
  );
}

/** Local-mode page frame: the signed-in top bar without an account. */
export function LocalShell({ children }: { readonly children: ReactNode }) {
  return (
    <div className="app-frame">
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
        </nav>
        <LocalIndicator />
      </header>
      {children}
    </div>
  );
}
