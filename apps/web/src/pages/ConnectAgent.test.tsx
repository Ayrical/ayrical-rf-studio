import { type MeResponse, paths } from "@ayrical-rf/cloud-api";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { me } from "../test/fixtures";

/** Plains is an editor organization; Mountain keeps the fixture's viewer role. */
function mixedAccess(): MeResponse {
  const account = me(2);
  return {
    ...account,
    organizations: account.organizations.map((organization) =>
      organization.id === "org:plains"
        ? { ...organization, role: "editor" as const }
        : organization,
    ),
  };
}

async function renderConnect(account: MeResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      // The fake server identifies itself as an Ayrical RF Studio server (#542), as a real one does.
      if (url.pathname === paths.instance)
        return new Response(JSON.stringify({ kind: "rfstudio-server", apiVersion: "v1" }), {
          headers: { "content-type": "application/json" },
        });
      return url.pathname === paths.me
        ? new Response(JSON.stringify(account), { headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({ error: { code: "not_found", message: "no" } }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
    }),
  );
  render(
    <MemoryRouter initialEntries={["/app/connect"]}>
      <App />
    </MemoryRouter>,
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await screen.findByRole("heading", { name: "Connect an agent", level: 1 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Connect an agent page", () => {
  /** Access follows the organization role alone: editors and above write, the rest read. */
  it("shows hosted MCP access per organization from the account's roles", async () => {
    await renderConnect(mixedAccess());

    const access = screen.getByRole("heading", { name: "Access by organization" })
      .parentElement as HTMLElement;
    const mountain = within(access).getByText("Mountain Wireless").closest("li") as HTMLElement;
    const plains = within(access).getByText("Plains Broadband").closest("li") as HTMLElement;

    expect(within(mountain).getByText("Read only")).toBeInTheDocument();
    expect(
      within(mountain).getByText("Editing needs the editor role or higher."),
    ).toBeInTheDocument();

    expect(within(plains).getByText("Read and edit")).toBeInTheDocument();
    expect(within(plains).getByText("Your agent can read and edit projects.")).toBeInTheDocument();
    expect(within(access).queryByText(/seat/)).toBeNull();
  });

  /** A copied address from another deployment would sign the agent in somewhere else. */
  it("copies addresses and commands built from the serving origin", async () => {
    const user = userEvent.setup();
    await renderConnect(mixedAccess());
    const origin = window.location.origin;

    await user.click(screen.getAllByRole("button", { name: "Copy hosted MCP URL" })[0] as Element);
    await expect(navigator.clipboard.readText()).resolves.toBe(`${origin}/mcp`);

    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("tab", { name: "Codex" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "Copy Codex command" }));
    await expect(navigator.clipboard.readText()).resolves.toBe(
      `codex mcp add rf-studio --url ${origin}/mcp`,
    );

    await user.click(screen.getByRole("tab", { name: "Local CLI" }));
    await user.click(screen.getByRole("button", { name: "Copy CLI build commands" }));
    await expect(navigator.clipboard.readText()).resolves.toBe(
      "pnpm install --frozen-lockfile\npnpm cli:build\nnode apps/cli/dist/cli.js --help",
    );
    await user.click(screen.getByRole("button", { name: "Copy sign-in commands" }));
    await expect(navigator.clipboard.readText()).resolves.toContain(
      `login --server ${origin} --set-default`,
    );
  });

  it("is reachable from the main navigation", async () => {
    await renderConnect(mixedAccess());

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Connect an agent" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/app");
  });
});
