import { commitRequestSchema, paths } from "@ayrical-rf/cloud-api";
import {
  appendRecordedTransaction,
  commitTransaction,
  currentSnapshot,
  exportProjectJson,
} from "@ayrical-rf/project-core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { CloudProjectSession, lookupPendingCloudDraft } from "./studio/domain/cloudProjectSession";
import {
  me,
  projectCheckpoint,
  projectHead,
  projectLedger,
  projectSummary,
  projectTransactions,
} from "./test/fixtures";

const renderFault = vi.hoisted(() => ({ enabled: false }));
vi.mock("./studio/components/TopologyExplorer", async (importOriginal) => {
  const original = await importOriginal<typeof import("./studio/components/TopologyExplorer")>();
  return {
    ...original,
    TopologyExplorer: (props: Parameters<typeof original.TopologyExplorer>[0]) => {
      if (renderFault.enabled) throw new Error("Injected planner render failure");
      return createElement(original.TopologyExplorer, props);
    },
  };
});

vi.mock("maplibre-gl", () => {
  class FakeMap {
    private canvas = document.createElement("canvas");
    constructor() {
      Object.defineProperty(this.canvas, "getContext", { value: () => ({}) });
    }
    on() {}
    remove() {}
    addControl() {}
    easeTo() {}
    isStyleLoaded() {
      return false;
    }
    getCanvas() {
      return this.canvas;
    }
    getCenter() {
      return { lng: -105, lat: 39 };
    }
    getZoom() {
      return 9;
    }
    getBearing() {
      return 0;
    }
    getPitch() {
      return 0;
    }
    project() {
      return { x: 100, y: 100 };
    }
    getContainer() {
      return this.canvas;
    }
    setStyle() {}
    getSource() {
      return undefined;
    }
    getLayer() {
      return undefined;
    }
    addSource() {}
    addLayer() {}
    jumpTo() {}
    fitBounds() {}
    queryRenderedFeatures() {
      return [];
    }
  }
  class FakeMarker {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  }
  class FakeControl {
    setUnit() {}
  }
  return {
    default: {
      Map: FakeMap,
      Marker: FakeMarker,
      NavigationControl: FakeControl,
      AttributionControl: FakeControl,
      ScaleControl: FakeControl,
    },
    Map: FakeMap,
    Marker: FakeMarker,
    NavigationControl: FakeControl,
    AttributionControl: FakeControl,
    ScaleControl: FakeControl,
    setWorkerUrl: vi.fn(),
  };
});

const PROJECT_ID = "project:denver-backhaul";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubApi(routes: Record<string, (url: URL, init: RequestInit) => Response>): void {
  // The fake server identifies itself as an Ayrical RF Studio server (#542), as a real one does.
  const server: Record<string, (url: URL, init: RequestInit) => Response> = {
    [paths.instance]: () => json({ kind: "rfstudio-server", apiVersion: "v1" }),
    ...routes,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(typeof input === "string" ? input : String(input), "http://localhost");
      const handler = server[url.pathname];
      return (
        handler?.(url, init) ??
        json({ error: { code: "not_found", message: "Route was not found" } }, 404)
      );
    }),
  );
}

const signedIn = {
  [paths.me]: () => json(me()),
  [paths.organizationProjects("org:mountain")]: () => json({ projects: [projectSummary()] }),
  [paths.project(PROJECT_ID)]: () => json(projectSummary()),
  [paths.projectHead(PROJECT_ID)]: () => json(projectHead()),
  [paths.projectLatestCheckpoint(PROJECT_ID)]: (url: URL) => {
    expect(url.searchParams.get("atOrBeforeRevision")).toBe("0");
    return json(projectCheckpoint());
  },
  [paths.projectTransactions(PROJECT_ID)]: (url: URL) =>
    json(projectTransactions(Number(url.searchParams.get("after")))),
};

async function renderAt(path: string) {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  // Flush real lazy imports and React's Suspense retries before querying the route.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  // Session/history effects can start the planner import after the first flush.
  // Bound route initialization separately from the one-second behavior queries.
  await waitFor(
    () =>
      expect(
        screen.queryByText(
          /^(?:Loading…|Checking your session…|Loading and verifying project history…|Loading planner…|Loading projects…)$/,
        ),
      ).toBeNull(),
    { timeout: 10_000 },
  );
  return view;
}

afterEach(() => {
  renderFault.enabled = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("routing and the session gate", () => {
  it("serves the landing page without a session", async () => {
    stubApi({ [paths.me]: () => json({ error: { code: "unauthorized", message: "no" } }, 401) });

    await renderAt("/");

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "RF link planning for remote terrain.",
    );
  });

  /** The gate is the only thing standing between an expired cookie and a blank app. */
  it("sends a signed-out visitor from /app to sign-in", async () => {
    stubApi({ [paths.me]: () => json({ error: { code: "unauthorized", message: "no" } }, 401) });

    await renderAt("/app");

    expect(await screen.findByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/sign-in?return_to=%2Fapp",
    );
  });

  it("offers no sign-up, because the service refuses one", async () => {
    stubApi({ [paths.me]: () => json({ error: { code: "unauthorized", message: "no" } }, 401) });

    await renderAt("/login");

    await screen.findByRole("heading", { name: "Sign in" });
    expect(screen.queryByRole("button", { name: /create|sign up|register/i })).toBeNull();
  });

  it("lists the projects of every organization once signed in", async () => {
    stubApi(signedIn);

    await renderAt("/app");

    expect(await screen.findByRole("link", { name: /Denver backhaul/ })).toHaveAttribute(
      "href",
      `/app/projects/${encodeURIComponent(PROJECT_ID)}`,
    );
    expect(screen.getByText("planner@example.com")).toBeInTheDocument();
  });

  /** Creation lives behind one primary action; an editor gets the form it can submit. */
  it("opens project creation in a dialog rather than inline above the list", async () => {
    const editor = me();
    const [organization] = editor.organizations;
    if (!organization) throw new Error("fixture has no organization");
    stubApi({
      ...signedIn,
      [paths.me]: () =>
        json({
          ...editor,
          organizations: [{ ...organization, role: "editor" }],
        }),
    });
    const user = userEvent.setup();
    await renderAt("/app");
    await screen.findByRole("link", { name: /Denver backhaul/ });
    expect(screen.queryByLabelText("Project name")).toBeNull();

    await user.click(screen.getByRole("button", { name: "New project" }));

    const dialog = screen.getByRole("dialog", { name: "New project" });
    expect(within(dialog).getByLabelText("Project name")).toBeRequired();
    expect(within(dialog).getByRole("button", { name: "Create project" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
  });
});

describe("full-ledger project editor route", () => {
  /** The planner is where people notice they want an agent; the pinned address must match this project. */
  it("offers the project-pinned hosted MCP address from the header", async () => {
    stubApi(signedIn);
    const user = userEvent.setup();
    await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
    await screen.findAllByText("Lookout Mountain");

    await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "Agent" }));

    const popover = screen.getByRole("dialog", { name: "Connect an agent" });
    await user.click(within(popover).getByRole("button", { name: "Copy project MCP URL" }));
    await expect(navigator.clipboard.readText()).resolves.toBe(
      `${window.location.origin}/mcp/${encodeURIComponent(PROJECT_ID)}`,
    );
    expect(
      within(popover).getByRole("link", { name: "Setup steps for each assistant" }),
    ).toHaveAttribute("href", "/app/connect");
  });

  it("renders the verified project and its real named history, with viewer writes disabled", async () => {
    stubApi(signedIn);
    const user = userEvent.setup();
    await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
    expect((await screen.findAllByText("Lookout Mountain")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Green Mountain").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lookout ↔ Capitol").length).toBeGreaterThan(0);
    expect(screen.getByText(/Baseline · r12/)).toBeInTheDocument();
    expect(screen.getByText("Read only")).toBeInTheDocument();
    expect(
      within(screen.getByRole("banner")).getByRole("button", { name: "Import" }),
    ).toBeDisabled();
    await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "History" }));
    expect((await screen.findAllByText("Review baseline")).length).toBeGreaterThan(0);
    expect(screen.getByText("Record project note 1")).toBeInTheDocument();
  });

  it("replaces the rendered network when a scenario is selected in the real workbench", async () => {
    stubApi(signedIn);
    const user = userEvent.setup();
    await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
    await screen.findAllByText("Lookout Mountain");
    await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "Scenarios" }));
    const dialog = screen.getByRole("dialog", { name: "Scenarios" });
    const card = within(dialog).getByRole("heading", { name: "Ridge relay" }).closest("article");
    if (!card) throw new Error("Scenario card missing");
    await user.click(within(card).getByRole("button", { name: "View scenario" }));
    await user.click(screen.getByRole("button", { name: "Close scenarios" }));
    expect((await screen.findAllByText("Ridge Relay")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Lookout Mountain")).toBeNull();
    expect(screen.queryByText("Lookout ↔ Capitol")).toBeNull();
    const unresolved = screen.getByRole("region", { name: "Unresolved engineering inputs" });
    expect(unresolved).toHaveTextContent("Ridge ↔ Capitol");
    expect(unresolved).toHaveTextContent("frequencyMHz");
    expect(unresolved).toHaveTextContent("Source left the band unstated");
  });

  it("reviews scenario changes against the complete ledger without enabling viewer apply", async () => {
    stubApi(signedIn);
    const user = userEvent.setup();
    await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
    await screen.findAllByText("Lookout Mountain");
    await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "Scenarios" }));
    await user.click(screen.getByRole("tab", { name: "Compare changes" }));
    expect(screen.getByLabelText("Apply changes to")).toHaveValue("scenario:baseline");
    await user.selectOptions(screen.getByLabelText("Alternative to review"), "scenario:variant");
    expect(screen.getByRole("region", { name: "Stored field changes" })).toBeInTheDocument();
    expect(screen.getAllByText("Ridge Relay").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /^Apply reviewed/ })).toBeNull();
  });

  it("fails loudly on an incomplete transaction stream instead of opening a synthetic head ledger", async () => {
    stubApi({
      ...signedIn,
      [paths.projectTransactions(PROJECT_ID)]: () => json({ commits: [], headRevision: 12 }),
    });
    await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
    expect(await screen.findByRole("alert")).toHaveTextContent("Recovery stopped");
    expect(screen.queryByText("Saved to cloud")).toBeNull();
    expect(screen.queryByText("Lookout Mountain")).toBeNull();
  });
});

async function retainDraft() {
  stubApi({
    ...signedIn,
    [paths.projectCommits(PROJECT_ID)]: () =>
      json({ error: { code: "internal", message: "Connection interrupted" } }, 503),
  });
  const ledger = projectLedger();
  const snapshot = currentSnapshot(ledger);
  const candidate = commitTransaction(
    ledger,
    [
      {
        type: "update-project",
        project: { ...snapshot.state.project, name: "Retained private draft" },
      },
    ],
    {
      transactionId: `transaction:pending-${crypto.randomUUID()}`,
      actorId: "user:test",
      actorType: "human",
      occurredAt: "2026-09-21T12:00:00.000Z",
      expectedRevision: snapshot.revision,
    },
  );
  const session = new CloudProjectSession({
    initialLedger: ledger,
    cloudProjectId: PROJECT_ID,
    orgId: "org:mountain",
    userId: "user:test",
  });
  await expect(session.commit(candidate)).rejects.toThrow("retained");
  return { session, candidate };
}

describe("pending draft recovery after route loading fails", () => {
  it.each([
    401, 503,
  ])("offers the exact user's real pending bytes when a remote read fails with %s", async (status) => {
    const { session, candidate } = await retainDraft();
    try {
      const OriginalURL = URL;
      let downloaded: Blob | undefined;
      class DownloadURL extends OriginalURL {
        static override createObjectURL(blob: Blob) {
          downloaded = blob;
          return "blob:pending-draft";
        }
        static override revokeObjectURL() {}
      }
      vi.stubGlobal("URL", DownloadURL);
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      stubApi({
        ...signedIn,
        [paths.project(PROJECT_ID)]: () =>
          json(
            {
              error: {
                code: status === 401 ? "unauthorized" : "internal",
                message: "Remote history unavailable",
              },
            },
            status,
          ),
      });
      await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
      const download = await screen.findByRole("button", { name: "Download pending draft" });
      // Drain the download's deferred URL cleanup before restoring the browser URL mock.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      fireEvent.click(download);
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
      expect(click).toHaveBeenCalledOnce();
      expect(screen.getByRole("link", { name: "Sign in in another tab" })).toHaveAttribute(
        "target",
        "_blank",
      );
      expect(screen.queryByText("Saved to cloud")).toBeNull();
      expect(downloaded).toBeInstanceOf(Blob);
      const bytes = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(downloaded as Blob);
      });
      expect(bytes).toBe(exportProjectJson(candidate));
      click.mockRestore();
    } finally {
      stubApi(signedIn);
      await session.discardPending();
    }
  });

  it("never offers another signed-in user's retained draft", async () => {
    const { session } = await retainDraft();
    try {
      stubApi({
        ...signedIn,
        [paths.me]: () => json({ ...me(), user: { ...me().user, id: "user:other" } }),
        [paths.project(PROJECT_ID)]: () =>
          json({ error: { code: "forbidden", message: "Project access unavailable" } }, 403),
      });
      await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
      expect(await screen.findByRole("alert")).toHaveTextContent("Project access unavailable");
      expect(screen.queryByRole("button", { name: "Download pending draft" })).toBeNull();
      expect(screen.queryByText("Retained private draft")).toBeNull();
    } finally {
      stubApi(signedIn);
      await session.discardPending();
    }
  });
});

describe("render-failure recovery", () => {
  it("re-fetches verified history after an accepted edit instead of remounting the initial ledger", async () => {
    let ledger = projectLedger();
    const head = vi.fn(() => json(projectHead(ledger)));
    const identity = me();
    const editor = {
      ...identity,
      organizations: identity.organizations.map((org) => ({ ...org, role: "editor" })),
    };
    stubApi({
      ...signedIn,
      [paths.me]: () => json(editor),
      [paths.projectHead(PROJECT_ID)]: head,
      [paths.projectTransactions(PROJECT_ID)]: (url) =>
        json(projectTransactions(Number(url.searchParams.get("after")), ledger)),
      [paths.projectCommits(PROJECT_ID)]: (_url, init) => {
        const input = commitRequestSchema.parse(JSON.parse(String(init.body)));
        ledger = appendRecordedTransaction(ledger, input.transaction, input.resultingState);
        return json({ committedRevision: currentSnapshot(ledger).revision, wasDuplicate: false });
      },
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
      await screen.findAllByText("Lookout Mountain");
      await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "History" }));
      await user.type(screen.getByLabelText("Revision name"), "Accepted before crash");
      await user.click(screen.getByRole("button", { name: "Name current" }));
      await screen.findByText(/Baseline · r13/);
      expect(lookupPendingCloudDraft("user:test", PROJECT_ID)).toBeUndefined();
      renderFault.enabled = true;
      await user.click(screen.getByRole("button", { name: "Close history" }));
      await screen.findByRole("heading", { name: "This project could not be displayed" });
      const readsBeforeRetry = head.mock.calls.length;
      renderFault.enabled = false;
      await user.click(screen.getByRole("button", { name: "Retry project view" }));
      await screen.findByText(/Baseline · r13/);
      expect(head.mock.calls.length).toBeGreaterThan(readsBeforeRetry);
      await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "History" }));
      expect(await screen.findByText("Accepted before crash")).toBeVisible();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps the exact pending draft available through a render failure and verified retry", async () => {
    const { session, candidate } = await retainDraft();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    let view: Awaited<ReturnType<typeof renderAt>> | undefined;
    try {
      view = await renderAt(`/app/projects/${encodeURIComponent(PROJECT_ID)}`);
      await screen.findByText("Change awaiting confirmation");
      renderFault.enabled = true;
      await user.click(within(screen.getByRole("banner")).getByRole("button", { name: "History" }));
      await screen.findByRole("heading", { name: "This project could not be displayed" });
      expect(screen.getByRole("button", { name: "Download pending draft" })).toBeEnabled();
      expect(lookupPendingCloudDraft("user:test", PROJECT_ID)?.serializedDraft).toBe(
        exportProjectJson(candidate),
      );
      renderFault.enabled = false;
      await user.click(screen.getByRole("button", { name: "Retry project view" }));
      expect(await screen.findByText("Change awaiting confirmation")).toBeVisible();
      expect(lookupPendingCloudDraft("user:test", PROJECT_ID)?.serializedDraft).toBe(
        exportProjectJson(candidate),
      );
      expect(screen.getByRole("button", { name: "Download pending draft" })).toBeEnabled();
    } finally {
      view?.unmount();
      consoleError.mockRestore();
      stubApi(signedIn);
      await session.discardPending();
    }
  });
});
