import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { InstanceModeProvider } from "./instance/context";
import Landing from "./pages/Landing";

/**
 * The landing page is the only thing in the entry chunk.
 *
 * Everything behind it — the session, the Better Auth client, the API contract
 * schemas, and `project-core` — is a second chunk fetched on the first navigation
 * into the product. A visitor reading the landing page downloads React, the
 * router, and this page, then a small chunk that asks the origin whether it is an
 * Ayrical RF Studio server (server or local mode, #542).
 */
const ProductRoutes = lazy(() => import("./AppRoutes"));

export default function App() {
  return (
    <InstanceModeProvider>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route
          path="*"
          element={
            <Suspense fallback={<p className="loading">Loading…</p>}>
              <ProductRoutes />
            </Suspense>
          }
        />
      </Routes>
    </InstanceModeProvider>
  );
}
