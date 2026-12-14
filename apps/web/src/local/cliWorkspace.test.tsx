import {
  commitTransaction,
  currentSnapshot,
  exportProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoLedger } from "../studio/test/demoSeed";
import CliProjectEditor from "./CliProjectEditor";
import { connectCliWorkspace } from "./cliWorkspace";
import { LOCAL_ACTOR_ID } from "./localProjectSession";

vi.mock("../studio/components/MapCanvas", () => ({ MapCanvas: () => null }));

const INITIAL = createDemoLedger();

function rename(ledger: ProjectLedger, name: string, actorId: string) {
  const { state, revision } = currentSnapshot(ledger);
  return commitTransaction(
    ledger,
    [{ type: "update-project", project: { ...state.project, name } }],
    {
      actorId,
      actorType: "human",
      reason: "Rename a test project",
      expectedRevision: revision,
      occurredAt: "2026-12-14T00:00:00.000Z",
      transactionId: `transaction:${name}`,
    },
  );
}

function read(ledger = INITIAL, tag = '"r1"', splat = false) {
  return new Response(exportProjectJson(ledger), {
    headers: { ETag: tag, "X-Splat-Available": splat ? "1" : "0" },
  });
}

function fixture() {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("CLI workspace", () => {
  it("keeps the grant out of the URL and runs a study against the displayed project revision", async () => {
    const user = userEvent.setup();
    const request = fixture();
    request
      .mockResolvedValueOnce(read(INITIAL, '"r1"', true))
      .mockImplementation(async (path, init) => {
        if (path === "/workspace/splat")
          return Response.json({
            model: "itwom",
            report: "Synthetic report",
            provenance: { revision: 1, engine: "SPLAT!" },
            warnings: ["Near model limits"],
            pathLossDb: 132.25,
          });
        expect(new Headers(init?.headers).get("If-None-Match")).toBe('"r1"');
        return new Response(null, { status: 304 });
      });
    window.history.replaceState(null, "", "/app/workspace#example");
    const view = render(
      <MemoryRouter>
        <CliProjectEditor />
      </MemoryRouter>,
    );
    const header = within(await screen.findByRole("banner", {}, { timeout: 10000 }));
    expect(window.location.hash).toBe("");
    expect(header.getByRole("status")).toHaveTextContent("CLI connected");
    expect(header.queryByRole("link", { name: "Projects" })).toBeNull();
    await user.click(header.getByRole("button", { name: "SPLAT!" }));
    const dialog = within(screen.getByRole("dialog", { name: "SPLAT! path study" }));
    await user.selectOptions(dialog.getByRole("combobox", { name: "Propagation model" }), "itwom");
    await user.click(dialog.getByRole("button", { name: "Run analysis" }));
    expect(await dialog.findByRole("status")).toHaveTextContent("ITWOM path loss 132.25 dB");
    expect(dialog.getByText("Near model limits")).toBeInTheDocument();
    const study = request.mock.calls.find(([path]) => path === "/workspace/splat")?.[1];
    expect(study?.method).toBe("POST");
    expect(new Headers(study?.headers).get("If-Match")).toBe('"r1"');
    expect(JSON.parse(String(study?.body))).toEqual({
      fromSiteId: "site-lookout",
      toSiteId: "site-north-ridge",
      txHeightM: 24.384,
      rxHeightM: 36.576,
      frequencyMhz: 11175,
      model: "itwom",
      scenarioId: "baseline",
    });
    for (const [, init] of request.mock.calls)
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer example");
    await user.clear(dialog.getByRole("spinbutton", { name: "Frequency (MHz)" }));
    expect(dialog.queryByRole("status")).toBeNull();
    view.unmount();
    request.mockResolvedValueOnce(read());
    render(
      <MemoryRouter>
        <CliProjectEditor />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: "SPLAT!" }));
    expect(screen.getByText(/--splat-terrain/)).toBeInTheDocument();
  });
  it("follows CLI changes after a draft closes and submits one browser edit against that revision", async () => {
    const external = rename(INITIAL, "External", "planner");
    const candidate = rename(external, "Browser", LOCAL_ACTOR_ID);
    const request = fixture();
    request
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(read(external, '"r2"'))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { ETag: '"r3"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 409 }));
    const workspace = await connectCliWorkspace("example", new AbortController().signal);
    if (!("session" in workspace.store)) throw new Error("Missing shared session");
    const { session } = workspace.store;
    const hook = renderHook(
      (editing: boolean) =>
        workspace.useDocument({
          ledger: session.getSnapshot().ledger,
          projectName: "Sample",
          pending: false,
          busy: false,
          editing,
          retryPending: async () => undefined,
        }),
      { initialProps: true },
    );
    expect(request).toHaveBeenCalledTimes(1);
    hook.rerender(false);
    await waitFor(() =>
      expect(currentSnapshot(session.getSnapshot().ledger).state.project.name).toBe("External"),
    );
    hook.rerender(true);
    await session.commit(candidate);
    expect(request.mock.calls[2]?.[1]?.method).toBe("PUT");
    expect(new Headers(request.mock.calls[2]?.[1]?.headers).get("If-Match")).toBe('"r2"');
    expect(request.mock.calls[2]?.[1]?.body).toBe(exportProjectJson(candidate));
    await expect(session.commit(rename(candidate, "Stale", LOCAL_ACTOR_ID))).rejects.toThrow(
      "file changed",
    );
    expect(new Headers(request.mock.calls[3]?.[1]?.headers).get("If-Match")).toBe('"r3"');
    expect(currentSnapshot(session.getSnapshot().ledger).state.project.name).toBe("Browser");
  });
  it("does not replace the displayed ledger with divergent history", async () => {
    const request = fixture();
    request
      .mockResolvedValueOnce(read(rename(INITIAL, "Mine", "user"), '"a"'))
      .mockResolvedValueOnce(read(rename(INITIAL, "Theirs", "agent"), '"b"'));
    const workspace = await connectCliWorkspace("example", new AbortController().signal);
    if (!("session" in workspace.store)) throw new Error("Missing shared session");
    const { session } = workspace.store;
    const hook = renderHook(() =>
      workspace.useDocument({
        ledger: session.getSnapshot().ledger,
        projectName: "Mine",
        pending: false,
        busy: false,
        retryPending: async () => undefined,
      }),
    );
    await waitFor(() => expect(hook.result.current.warning).toContain("file history has changed"));
    expect(currentSnapshot(session.getSnapshot().ledger).state.project.name).toBe("Mine");
  });
});
