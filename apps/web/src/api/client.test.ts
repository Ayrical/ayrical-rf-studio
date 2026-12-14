import { paths } from "@ayrical-rf/cloud-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { me } from "../test/fixtures";
import { ApiRequestError, apiGet, fetchMe, isUnauthorized } from "./client";

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("sends the session cookie, because the Worker authenticates by cookie alone", async () => {
    const fetchMock = vi.fn(async () => respond(me()));
    vi.stubGlobal("fetch", fetchMock);

    await fetchMe();

    expect(fetchMock).toHaveBeenCalledWith(
      paths.me,
      expect.objectContaining({ credentials: "include" }),
    );
  });

  /**
   * Every screen keys its "send them to sign in" branch off this, so a 401 has to
   * be distinguishable from every other failure without string matching.
   */
  it("marks a 401 as unauthorized and keeps the server's message", async () => {
    vi.stubGlobal("fetch", async () =>
      respond({ error: { code: "unauthorized", message: "Authentication is required" } }, 401),
    );

    const error = await fetchMe().catch((cause: unknown) => cause);

    expect(isUnauthorized(error)).toBe(true);
    expect((error as ApiRequestError).message).toBe("Authentication is required");
  });

  it("still fails loudly when the error body is not the contract envelope", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>gateway</html>", { status: 502 }));

    const error = await fetchMe().catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).status).toBe(502);
    expect(isUnauthorized(error)).toBe(false);
  });

  /**
   * A response that does not match the contract is a failure, not something to
   * render: rendering it would put `undefined` on screen and blame the data.
   */
  it("rejects a 200 whose body does not match the contract schema", async () => {
    vi.stubGlobal("fetch", async () => respond({ user: { id: "u1" } }));

    await expect(fetchMe()).rejects.toBeInstanceOf(ApiRequestError);
  });

  it("returns the parsed value on success", async () => {
    vi.stubGlobal("fetch", async () => respond({ ok: true }));

    await expect(apiGet("/api/v1/example", z.object({ ok: z.boolean() }))).resolves.toEqual({
      ok: true,
    });
  });
});
