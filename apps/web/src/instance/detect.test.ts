import { paths } from "@ayrical-rf/cloud-api";
import { describe, expect, it, vi } from "vitest";
import { detectInstanceMode } from "./detect";

function respond(body: string, init: ResponseInit = {}) {
  return vi.fn(async (_input: string, _init: RequestInit) => new Response(body, init));
}

const SPA_FALLBACK = `<!doctype html><html><head><title>Ayrical RF Studio</title></head><body><div id="root"></div></body></html>`;

describe("server or local mode", () => {
  it("is server mode only for the exact Ayrical RF Studio identity, asking only the serving origin", async () => {
    const fetch = respond(
      JSON.stringify({ kind: "rfstudio-server", apiVersion: "v1", serverVersion: "1.0.0" }),
      { headers: { "content-type": "application/json" } },
    );
    await expect(detectInstanceMode({ fetch })).resolves.toEqual({
      kind: "server",
      instance: { kind: "rfstudio-server", apiVersion: "v1", serverVersion: "1.0.0" },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, init] = fetch.mock.calls[0] ?? [];
    expect(path).toBe(paths.instance);
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin", redirect: "error" });
  });

  it("is local mode on a static host's 404", async () => {
    await expect(
      detectInstanceMode({ fetch: respond("Not Found", { status: 404 }) }),
    ).resolves.toEqual({ kind: "local", reason: "not-found" });
  });

  it("is local mode when a static host answers with its SPA fallback page", async () => {
    await expect(
      detectInstanceMode({
        fetch: respond(SPA_FALLBACK, { status: 200, headers: { "content-type": "text/html" } }),
      }),
    ).resolves.toEqual({ kind: "local", reason: "not-rfstudio" });
  });

  it("is local mode for JSON that is not the identity, and for server errors", async () => {
    for (const body of [
      { kind: "rfstudio-server", apiVersion: "v2" },
      { kind: "something-else", apiVersion: "v1" },
      { error: { code: "not_found", message: "Route was not found" } },
      [],
    ])
      await expect(
        detectInstanceMode({ fetch: respond(JSON.stringify(body)) }),
        JSON.stringify(body),
      ).resolves.toEqual({ kind: "local", reason: "not-rfstudio" });
    await expect(
      detectInstanceMode({ fetch: respond("upstream down", { status: 502 }) }),
    ).resolves.toEqual({ kind: "local", reason: "not-rfstudio" });
  });

  it("is local mode on a network error (offline, or a file:// copy)", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(detectInstanceMode({ fetch })).resolves.toEqual({
      kind: "local",
      reason: "network-error",
    });
  });

  it("is local mode when the origin does not answer within the timeout", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        (_input: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
          ),
      );
      const detected = detectInstanceMode({ fetch });
      await vi.advanceTimersByTimeAsync(2_999);
      expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(detected).resolves.toEqual({ kind: "local", reason: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the timeout to a response body that never finishes", async () => {
    const fetch = vi.fn(async (_input: string, init: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      });
      return new Response(body, { headers: { "content-type": "application/json" } });
    });
    await expect(detectInstanceMode({ fetch, timeoutMs: 20 })).resolves.toEqual({
      kind: "local",
      reason: "timeout",
    });
  });
});
