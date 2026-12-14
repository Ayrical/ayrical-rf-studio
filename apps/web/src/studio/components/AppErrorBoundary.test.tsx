import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudFixture, rename, USER } from "../test/cloudFixture";
import { AppErrorBoundary } from "./AppErrorBoundary";

function BrokenProjectView(): never {
  throw new Error("Project view construction failed");
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("AppErrorBoundary", () => {
  it("retains verified history and the exact pending draft when a project cannot render", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const server = new CloudFixture();
    const session = server.connect();
    const original = session.getSnapshot().ledger;
    server.mode = "drop-before";
    await expect(session.commit(rename(server.ledger, "Unsaved work"))).rejects.toThrow();
    const draft = session.getSnapshot().pendingDraftSerialized;
    const retry = vi.fn();
    render(
      <AppErrorBoundary userId={USER} cloudProjectId={server.projectId} onRetry={retry}>
        <BrokenProjectView />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Project view construction failed");
    expect(screen.getByRole("button", { name: "Download pending draft" })).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry project view" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(session.getSnapshot().ledger).toEqual(original);
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
    expect(server.posts()).toHaveLength(1);
  });
  it("never exposes another account's pending draft through render recovery", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const server = new CloudFixture();
    const session = server.connect();
    server.mode = "drop-before";
    await expect(session.commit(rename(server.ledger, "Private work"))).rejects.toThrow();
    render(
      <AppErrorBoundary
        userId="different-account"
        cloudProjectId={server.projectId}
        onRetry={vi.fn()}
      >
        <BrokenProjectView />
      </AppErrorBoundary>,
    );
    expect(
      screen.queryByRole("button", { name: "Download pending draft" }),
    ).not.toBeInTheDocument();
    expect(session.getSnapshot().pending).toBe(true);
  });
});
