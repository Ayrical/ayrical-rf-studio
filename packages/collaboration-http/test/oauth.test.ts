import { describe, expect, it, vi } from "vitest";
import type { HostedAuthTokenCapability, HostedAuthTokens } from "../src/index";
import { HostedOAuthError, refreshHostedTokens, runHostedDeviceAuthorization } from "../src/index";

const existing: HostedAuthTokens = {
  clientId: "client:1",
  accessToken: "old",
  refreshToken: "refresh",
  expiresAt: "2026-01-01T00:00:00.000Z",
};

describe("hosted OAuth flow", () => {
  it("refreshes with an origin-scoped RFC 8707 resource", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ access_token: "access", refresh_token: "next", expires_in: 60 }),
          { status: 200 },
        ),
      );
    await refreshHostedTokens("https://studio.example.com/path", existing, {
      fetch,
      now: () => 0,
      requestTimeoutMs: 1_000,
    });
    expect(fetch.mock.calls[0]?.[0]).toBe("https://studio.example.com/api/auth/oauth2/token");
    const request = fetch.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(String(request?.body)).toContain("resource=https%3A%2F%2Fstudio.example.com%2Fapi");
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it("types a rejected refresh so the CLI can request login instead of reporting a crash", async () => {
    const failure = refreshHostedTokens("https://studio.example.com", existing, {
      fetch: vi.fn(async () => new Response(null, { status: 400 })),
    });
    await expect(failure).rejects.toBeInstanceOf(HostedOAuthError);
    await expect(failure).rejects.toMatchObject({
      code: "refresh_failed",
      status: 400,
      message: "Token refresh failed with status 400",
    });
  });

  it("types a malformed successful refresh response as invalid_response", async () => {
    await expect(
      refreshHostedTokens("https://studio.example.com", existing, {
        fetch: vi.fn(async () => Response.json({ access_token: "missing-fields" })),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "invalid_response",
      status: 200,
    });
  });

  it("types registration rejection separately from user denial", async () => {
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    const failure = runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
      clientName: "Test",
      fetch: vi.fn(async () => new Response(null, { status: 400 })),
    });
    await expect(failure).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "registration_failed",
      status: 400,
    });
  });

  it("types a malformed successful registration response as invalid_response", async () => {
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn(async () => Response.json({ client_id: "" })),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "invalid_response",
      status: 200,
    });
  });

  it("registers, announces, polls pending authorization, and stores tokens", async () => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(
        JSON.stringify({
          device_code: "device",
          user_code: "ABCD",
          verification_uri: "https://verify.example",
          expires_in: 600,
          interval: 1,
        }),
      ),
      new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 }),
      new Response(
        JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_in: 60 }),
      ),
    ];
    const fetch = vi.fn().mockImplementation(async () => responses.shift());
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    const announce = vi.fn();
    const result = await runHostedDeviceAuthorization(
      "https://studio.example.com",
      auth,
      announce,
      {
        clientName: "Test",
        fetch,
        sleep: async () => undefined,
        now: () => 0,
        requestTimeoutMs: 1_000,
      },
    );
    expect(announce).toHaveBeenCalledWith({
      verificationUri: "https://verify.example",
      userCode: "ABCD",
    });
    expect(auth.store).toHaveBeenCalledWith(result);
    const requestSignals = fetch.mock.calls.map(
      (call) => (call[1] as RequestInit | undefined)?.signal,
    );
    expect(requestSignals.every((signal) => signal instanceof AbortSignal)).toBe(true);
    expect(new Set(requestSignals).size).toBe(requestSignals.length);
  });

  it("clears a stale stored client and restarts when polling returns invalid_client", async () => {
    const responses = [
      Response.json({
        device_code: "stale-device",
        user_code: "OLD-CODE",
        verification_uri: "https://verify.example",
        expires_in: 600,
        interval: 1,
      }),
      Response.json({ error: "invalid_client" }, { status: 400 }),
      Response.json({ client_id: "client:2" }),
      Response.json({
        device_code: "new-device",
        user_code: "NEW-CODE",
        verification_uri: "https://verify.example",
        expires_in: 600,
        interval: 1,
      }),
      Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 60 }),
    ];
    const fetch = vi.fn().mockImplementation(async () => responses.shift());
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(existing),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    const announce = vi.fn();

    const result = await runHostedDeviceAuthorization(
      "https://studio.example.com",
      auth,
      announce,
      {
        clientName: "Test",
        fetch,
        sleep: async () => undefined,
        now: () => 0,
      },
    );

    expect(result.clientId).toBe("client:2");
    expect(auth.clear).toHaveBeenCalledOnce();
    expect(announce.mock.calls).toEqual([
      [{ verificationUri: "https://verify.example", userCode: "OLD-CODE" }],
      [{ verificationUri: "https://verify.example", userCode: "NEW-CODE" }],
    ]);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("keeps polling through a rejected poll request while the grant is alive", async () => {
    // A timed-out or refused poll request is transient — the user may be
    // mid-approval on a slow network or a cold server; one blip must not
    // abort the whole login (seen live: CI cold-start killed device login).
    const steps: Array<() => Promise<Response>> = [
      async () => new Response(JSON.stringify({ client_id: "client:1" })),
      async () =>
        new Response(
          JSON.stringify({
            device_code: "device",
            user_code: "ABCD",
            verification_uri: "https://verify.example",
            expires_in: 600,
            interval: 1,
          }),
        ),
      async () => {
        throw new TypeError("fetch failed");
      },
      async () =>
        new Response(
          JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_in: 60 }),
        ),
    ];
    const fetch = vi.fn().mockImplementation(async () => {
      const step = steps.shift();
      if (!step) throw new Error("unexpected extra request");
      return step();
    });
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    const result = await runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
      clientName: "Test",
      fetch,
      sleep: async () => undefined,
      now: () => 0,
      requestTimeoutMs: 1_000,
    });
    expect(auth.store).toHaveBeenCalledWith(result);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("types device-code endpoint rejection before polling starts", async () => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(null, { status: 400 }),
    ];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "device_authorization_failed",
      status: 400,
    });
  });

  it("types a malformed successful device-code response as invalid_response", async () => {
    const responses = [Response.json({ client_id: "client:1" }), Response.json({})];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "invalid_response",
      status: 200,
    });
  });

  it("types a successful non-JSON token poll response as invalid_response", async () => {
    const responses = [
      Response.json({ client_id: "client:1" }),
      Response.json({
        device_code: "device",
        user_code: "ABCD",
        verification_uri: "https://verify.example",
        expires_in: 600,
        interval: 1,
      }),
      new Response("not JSON"),
    ];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
        sleep: async () => undefined,
        now: () => 0,
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "invalid_response",
      status: 200,
    });
  });

  it.each([
    ["access_denied", "access_denied", "was denied"],
    ["expired_token", "expired_token", "expired"],
  ])("keeps the OAuth %s terminal code so automation can distinguish denial from expiry", async (responseCode, expectedCode, message) => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(
        JSON.stringify({
          device_code: "device",
          user_code: "ABCD",
          verification_uri: "https://verify.example",
          expires_in: 600,
          interval: 1,
        }),
      ),
      new Response(JSON.stringify({ error: responseCode }), { status: 400 }),
    ];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
        sleep: async () => undefined,
        now: () => 0,
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: expectedCode,
      message: expect.stringContaining(message),
    });
  });

  it("reports the last polling 5xx if the device flow expires without recovering", async () => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(
        JSON.stringify({
          device_code: "device",
          user_code: "ABCD",
          verification_uri: "https://verify.example",
          expires_in: 2,
          interval: 1,
        }),
      ),
      new Response("bad gateway", { status: 502 }),
    ];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
        sleep: async () => undefined,
        now: vi
          .fn()
          .mockReturnValueOnce(0)
          .mockReturnValueOnce(0)
          .mockReturnValueOnce(1_000)
          .mockReturnValue(2_000),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "device_authorization_failed",
      status: 502,
    });
  });

  it("does not poll after a sleep passes the device grant deadline", async () => {
    const responses = [
      Response.json({ client_id: "client:1" }),
      Response.json({
        device_code: "device",
        user_code: "ABCD",
        verification_uri: "https://verify.example",
        expires_in: 1,
        interval: 5,
      }),
    ];
    const fetch = vi.fn().mockImplementation(async () => responses.shift());
    let currentTime = 0;
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };
    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch,
        sleep: async (milliseconds) => {
          currentTime += milliseconds;
        },
        now: () => currentTime,
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "expired_token",
      message: "Device authorization expired",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,unsafe",
    "http://verify.example",
  ])("types an unsafe device verification URI as an invalid response: %s", async (verificationUri) => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(
        JSON.stringify({
          device_code: "device",
          user_code: "ABCD",
          verification_uri: verificationUri,
          expires_in: 600,
          interval: 1,
        }),
      ),
    ];
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };

    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, vi.fn(), {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "invalid_response",
      status: 200,
    });
  });

  it.each([
    "http://localhost:8787/verify",
    "http://127.0.0.1:8787/verify",
  ])("allows a loopback HTTP verification URI: %s", async (verificationUri) => {
    const responses = [
      new Response(JSON.stringify({ client_id: "client:1" })),
      new Response(
        JSON.stringify({
          device_code: "device",
          user_code: "ABCD",
          verification_uri: verificationUri,
          expires_in: 1,
          interval: 1,
        }),
      ),
    ];
    const announce = vi.fn();
    const auth: HostedAuthTokenCapability = {
      load: vi.fn().mockResolvedValue(null),
      store: vi.fn(),
      clear: vi.fn(),
      refresh: vi.fn(),
    };

    await expect(
      runHostedDeviceAuthorization("https://studio.example.com", auth, announce, {
        clientName: "Test",
        fetch: vi.fn().mockImplementation(async () => responses.shift()),
        sleep: async () => undefined,
        now: (() => {
          let value = 0;
          return () => (value += 1_000);
        })(),
      }),
    ).rejects.toMatchObject({
      name: "HostedOAuthError",
      code: "expired_token",
      message: "Device authorization expired",
    });
    expect(announce).toHaveBeenCalledWith({ verificationUri, userCode: "ABCD" });
  });
});
