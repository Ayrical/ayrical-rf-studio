import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { me } from "../test/fixtures";
import Authorization from "./Authorization";

vi.mock("../session", () => ({ useSession: () => ({ state: { status: "signed-in", me: me() } }) }));
afterEach(() => vi.unstubAllGlobals());
const clientName = '<img src=x onerror="alert(1)">';
const context = {
  clientId: "real-client",
  clientName,
  scopes: ["openid", "mcp.hosted"],
  resources: ["https://studio.example/api/v1"],
  userCode: "ABCD-EFGH",
};

describe("explicit device review", () => {
  it("shows verified metadata as escaped text and does not approve until the user chooses", async () => {
    const fetch = vi.fn(
      async (path: string) =>
        new Response(
          JSON.stringify(path.endsWith("device-context") ? context : { success: true }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const { container } = render(
      <MemoryRouter initialEntries={["/device?user_code=ABCD-EFGH&client_name=Forged"]}>
        <Authorization kind="device" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(clientName)).toBeInTheDocument();
    expect(screen.getByText("real-client")).toBeInTheDocument();
    expect(screen.getByText("mcp.hosted")).toBeInTheDocument();
    expect(screen.getByText("https://studio.example/api/v1")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Forged")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Deny access" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Access denied");
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/auth/device/deny",
      expect.objectContaining({ body: JSON.stringify({ userCode: "ABCD-EFGH" }) }),
    );
  });
  it("cannot approve a code that the server refuses to review", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: "Code expired" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    render(
      <MemoryRouter initialEntries={["/device?user_code=expired"]}>
        <Authorization kind="device" />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Code expired");
    expect(screen.queryByRole("button", { name: "Approve access" })).toBeNull();
  });
});
