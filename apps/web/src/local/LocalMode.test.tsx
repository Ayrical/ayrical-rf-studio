import "fake-indexeddb/auto";
import { paths } from "@ayrical-rf/cloud-api";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { createLocalProject } from "./localServices";

vi.mock("../studio/components/MapCanvas", () => ({ MapCanvas: () => null }));

/** A static host: every path, `/api/v1/instance` included, answers with the SPA's index.html. */
function staticHost() {
  const fetch = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("<!doctype html><div id=root></div>", {
        headers: { "content-type": "text/html" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("local mode on a static host", () => {
  it("offers Studio without sign-in on the landing page", async () => {
    staticHost();
    await renderAt("/");
    expect(
      await screen.findAllByRole("link", { name: /Open (Ayrical RF )?Studio/ }),
    ).not.toHaveLength(0);
    expect(screen.queryByRole("link", { name: /Sign in/ })).toBeNull();
  });

  it("creates a project with no account and makes no request beyond identifying the origin", async () => {
    const fetch = staticHost();
    const user = userEvent.setup();
    await renderAt("/app");

    await screen.findByRole("heading", { name: "Projects", level: 1 });
    expect(screen.getByText("Local — files stay on this device")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Sign in/ })).toBeNull();

    await user.click(screen.getAllByRole("button", { name: "New project" })[0] as HTMLElement);
    const dialog = screen.getByRole("dialog", { name: "New project" });
    await user.type(within(dialog).getByLabelText("Project name"), "Mesa relay");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const banner = await screen.findByRole("banner", {}, { timeout: 10_000 });
    expect(within(banner).getByText("Mesa relay")).toBeInTheDocument();
    expect(within(banner).getByRole("status")).toHaveTextContent("Not saved to a file");
    expect(within(banner).getByText("Local — files stay on this device")).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "Save project" })).toBeEnabled();
    expect(within(banner).queryByRole("button", { name: "Agent" })).toBeNull();

    expect(fetch.mock.calls.map(([input]) => new URL(String(input), "http://x").pathname)).toEqual([
      paths.instance,
    ]);
  });

  it("lists the projects kept in this browser when the app is opened again", async () => {
    staticHost();
    await createLocalProject("Canyon survey");
    await renderAt("/app");
    const link = await screen.findByRole("link", { name: "Canyon survey" });
    expect(link.getAttribute("href")).toMatch(/^\/app\/local\//);
    expect(link.closest("td")).toHaveTextContent("Not saved to a file");
  });

  it("sends account pages back to the project list", async () => {
    staticHost();
    await renderAt("/sign-in");
    await screen.findByRole("heading", { name: "Projects", level: 1 });
    expect(screen.queryByLabelText("Password")).toBeNull();
  });
});
