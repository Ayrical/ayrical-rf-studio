import { Navigate, Route, Routes } from "react-router";
import { NotFound } from "../components/NotFound";
import CliProjectEditor from "./CliProjectEditor";
import LocalProjectEditor from "./LocalProjectEditor";
import LocalProjects from "./LocalProjects";
import { LocalShell } from "./LocalShell";

/** Account, agent-connection and cloud-project pages exist only on an Ayrical RF Studio server. */
const SERVER_ONLY_PATHS = [
  "login",
  "sign-in",
  "forgot-password",
  "reset-password",
  "verify-email",
  "accept-invitation",
  "consent",
  "device",
  "app/connect",
  "app/projects/*",
];

/**
 * Local mode (#542): no account, no server. Server-only pages redirect to the project list.
 */
export default function LocalRoutes() {
  return (
    <Routes>
      <Route
        path="app"
        element={
          <LocalShell>
            <LocalProjects />
          </LocalShell>
        }
      />
      <Route path="app/workspace" element={<CliProjectEditor />} />
      <Route path="app/local/:workingCopyId" element={<LocalProjectEditor />} />
      {SERVER_ONLY_PATHS.map((path) => (
        <Route key={path} path={path} element={<Navigate to="/app" replace />} />
      ))}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
