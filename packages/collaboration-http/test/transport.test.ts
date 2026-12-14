import { CollaborationTransportError } from "@ayrical-rf/collaboration-core";
import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  type Site,
} from "@ayrical-rf/project-core";
import { describe, expect, it, vi } from "vitest";
import {
  type HostedAuthTokenCapability,
  type HostedAuthTokens,
  HostedOAuthError,
  HttpCollaborationTransport,
} from "../src/index.js";

const tokens: HostedAuthTokens = {
  accessToken: "access-1",
  refreshToken: "refresh-1",
  expiresAt: "2030-01-01T00:00:00.000Z",
  clientId: "test-client",
};

function auth(overrides: Partial<HostedAuthTokenCapability> = {}): HostedAuthTokenCapability {
  return {
    store: vi.fn(async () => undefined),
    load: vi.fn(async () => tokens),
    clear: vi.fn(async () => undefined),
    refresh: vi.fn(async () => ({ ...tokens, accessToken: "access-2" })),
    ...overrides,
  };
}

function response(value: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const state = createEmptyProject({
  projectId: "project-1",
  name: "Project",
  actorId: "actor-1",
  createdAt: "2026-01-01T00:00:00.000Z",
});
const sha = "a".repeat(64);

function changeFixture() {
  const ledger = createProjectLedger(state);
  const site: Site = {
    id: "site-1",
    scenarioId: "baseline",
    name: "Site",
    location: { latitude: 40, longitude: -105 },
    tags: [],
    provenance: { method: "manual", actorId: "actor-1", recordedAt: "2026-01-01T00:00:01.000Z" },
  };
  const commands = [{ type: "put-entity" as const, entityType: "site" as const, entity: site }];
  const changed = commitTransaction(ledger, commands, {
    transactionId: "transaction-1",
    actorId: "actor-1",
    actorType: "human",
    occurredAt: "2026-01-01T00:00:01.000Z",
    expectedRevision: 0,
  });
  const transaction = changed.transactions[0];
  if (!transaction) throw new Error("missing transaction fixture");
  const resultingState = currentState(changed);
  return {
    originalTransactionId: "local-1",
    transactionId: transaction.id,
    baseRevision: 0,
    commands,
    transaction,
    resultingState,
    snapshotChecksum: checksum(resultingState),
  };
}

describe("HttpCollaborationTransport", () => {
  it("pulls with contract pagination and bearer authentication", async () => {
    const fetch = vi.fn(async () => response({ commits: [], headRevision: 7 }));
    const transport = new HttpCollaborationTransport("https://cloud.example/", auth(), {
      fetch,
      pullLimit: 25,
    });
    await expect(transport.pull("project/1", 7)).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledWith(
      "https://cloud.example/api/v1/projects/project%2F1/transactions?after=7&limit=25",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ authorization: "Bearer access-1" }),
      }),
    );
  });

  it("retries an idempotent GET after a 503 with injected backoff", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      );
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
      now: () => 0,
      requestTimeoutMs: 10_000,
    });

    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("retries a rejected idempotent request", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      );
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
    });

    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it.each([
    ["delay seconds", "3"],
    ["HTTP date", new Date(3_000).toUTCString()],
  ])("honors Retry-After as %s", async (_label, retryAfter) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": retryAfter } }),
      )
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      );
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
      now: () => 0,
      requestTimeoutMs: 10_000,
    });

    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    expect(sleep).toHaveBeenCalledWith(3_000);
  });

  it("caps Retry-After at the current request timeout budget", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "30" } }))
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      );
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
      now: () => 0,
      requestTimeoutMs: 1_000,
    });

    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    expect(sleep).toHaveBeenCalledWith(1_000);
  });

  it("does not retry a definitive 400", async () => {
    const fetch = vi.fn(async () =>
      response({ error: { code: "validation_failed", message: "bad request" } }, 400),
    );
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
    });

    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries commit POSTs because transactionId makes duplicate delivery idempotent", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(response({ committedRevision: 1, wasDuplicate: true }));
    const sleep = vi.fn(async () => undefined);
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      sleep,
    });

    await expect(transport.push("project-1", changeFixture())).resolves.toEqual({
      committedRevision: 1,
      wasDuplicate: true,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refreshes, persists, and retries exactly once after a 401", async () => {
    const capability = auth();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response({ error: { code: "unauthorized", message: "expired" } }, 401))
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      );
    const transport = new HttpCollaborationTransport("https://cloud.example", capability, {
      fetch,
      requestTimeoutMs: 1_000,
    });
    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    expect(capability.refresh).toHaveBeenCalledOnce();
    expect(capability.store).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    const firstSignal = (fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal;
    const secondSignal = (fetch.mock.calls[1]?.[1] as RequestInit | undefined)?.signal;
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal).not.toBe(firstSignal);
  });

  it.each([
    new HostedOAuthError("refresh_failed", "service unavailable", { status: 503 }),
    new DOMException("request timed out", "TimeoutError"),
  ])("preserves non-auth refresh failure %# for the CLI boundary", async (cause) => {
    const capability = auth({
      refresh: vi.fn(async () => {
        throw cause;
      }),
    });
    const transport = new HttpCollaborationTransport("https://cloud.example", capability, {
      fetch: vi.fn(async () =>
        response({ error: { code: "unauthorized", message: "expired" } }, 401),
      ),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toBe(cause);
  });

  it("preserves filesystem persistence failures for the CLI I/O boundary", async () => {
    const cause = Object.assign(new Error("disk full"), { code: "ENOSPC" });
    const capability = auth({
      store: vi.fn(async () => {
        throw cause;
      }),
    });
    const transport = new HttpCollaborationTransport("https://cloud.example", capability, {
      fetch: vi.fn(async () =>
        response({ error: { code: "unauthorized", message: "expired" } }, 401),
      ),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toBe(cause);
  });

  it("types missing hosted authentication so the CLI can return its authorization exit", async () => {
    const transport = new HttpCollaborationTransport(
      "https://cloud.example",
      auth({ load: vi.fn(async () => null) }),
    );
    const failure = transport.loadProjectHead("project-1");
    await expect(failure).rejects.toBeInstanceOf(CollaborationTransportError);
    await expect(failure).rejects.toMatchObject({
      code: "unauthorized",
      message: "Hosted authentication is required",
    });
  });

  it("preserves forbidden envelopes for the CLI authorization boundary", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch: vi.fn(async () =>
        response(
          {
            error: {
              code: "forbidden",
              message: "Project editing requires the editor role",
              details: { requiredRole: "editor" },
            },
          },
          403,
        ),
      ),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      name: "CollaborationTransportError",
      code: "forbidden",
      message: "Project editing requires the editor role",
    });
  });

  it("types an unstructured 5xx for the CLI network boundary", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch: vi.fn(async () => new Response("bad gateway", { status: 502 })),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      name: "CollaborationTransportError",
      code: "http_502",
      message: "HTTP request failed with status 502",
    });
  });

  it("keeps a structured 5xx message while exposing its HTTP failure class", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch: vi.fn(async () =>
        response({ error: { code: "internal", message: "Worker unavailable" } }, 502),
      ),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      name: "CollaborationTransportError",
      code: "http_502",
      message: "Worker unavailable",
    });
  });

  it("aborts a stalled request at its per-request deadline", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      requestTimeoutMs: 1,
      fetch: vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      ),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("surfaces definitive refresh rejection as unauthorized", async () => {
    const fetch = vi.fn(async () =>
      response({ error: { code: "unauthorized", message: "expired" } }, 401),
    );
    const transport = new HttpCollaborationTransport(
      "https://cloud.example",
      auth({
        refresh: vi.fn(async () => {
          throw new HostedOAuthError("refresh_failed", "no refresh", { status: 400 });
        }),
      }),
      { fetch },
    );
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      code: "unauthorized",
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("maps revision conflicts to the orchestrator transport code", async () => {
    const fetch = vi.fn(async () =>
      response(
        { error: { code: "revision_conflict", message: "moved", details: { currentRevision: 9 } } },
        409,
      ),
    );
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), { fetch });
    await expect(transport.push("project-1", changeFixture())).rejects.toMatchObject({
      code: "40001",
      details: { currentRevision: 9 },
    });
  });

  it("rejects response schema violations", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch: vi.fn(async () => response({ revision: "zero" })),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("rejects a successful non-JSON response as invalid_response", async () => {
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch: vi.fn(async () => new Response("not JSON")),
    });
    await expect(transport.loadProjectHead("project-1")).rejects.toMatchObject({
      code: "invalid_response",
      message: "Cloud response was not valid JSON",
    });
  });

  it("accepts only timer-safe request deadlines", () => {
    expect(
      () =>
        new HttpCollaborationTransport("https://cloud.example", auth(), {
          requestTimeoutMs: 2_147_483_647,
        }),
    ).not.toThrow();
    expect(
      () =>
        new HttpCollaborationTransport("https://cloud.example", auth(), {
          requestTimeoutMs: 2_147_483_648,
        }),
    ).toThrow("requestTimeoutMs must be between 1 and 2147483647");
  });

  it("updates cursors and pushes audit records", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response({ wasDuplicate: true }));
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), {
      fetch,
      clientName: "CLI",
      platform: "linux",
    });
    await expect(
      transport.updateCursor("project-1", "client-1", 3, undefined),
    ).resolves.toBeUndefined();
    const record = {
      type: "conflict.resolved" as const,
      resolutionId: "resolution-1",
      strategy: "choose-remote" as const,
      pendingChange: {
        localTransactionId: "local-1",
        cloudBaseRevision: 0,
        commands: [],
        metadata: {
          actorId: "actor-1",
          actorType: "human" as const,
          occurredAt: "2026-01-01T00:00:00.000Z",
        },
      },
      conflict: {
        pendingTransactionId: "local-1",
        reason: "revision-conflict" as const,
        objectKeys: [],
        remoteTransactionIds: [],
        message: "moved",
      },
      actorId: "actor-1",
      actorType: "human" as const,
      occurredAt: "2026-01-01T00:00:00.000Z",
      projectRevisionBefore: 0,
      projectRevisionAfter: 0,
    };
    await expect(transport.pushConflictResolutionAudit("project-1", record)).resolves.toEqual({
      wasDuplicate: true,
    });
  });

  it("fails closed if an older server ignores the requested checkpoint bound", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response({
        revision: 100,
        state,
        snapshotChecksum: checksum(state),
        stateSha256: sha,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), { fetch });
    await expect(transport.loadCheckpoint("project-1", 0)).rejects.toMatchObject({
      code: "checkpoint_out_of_range",
    });
  });

  it("loads heads and bounded checkpoints", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        response({ revision: 0, state, snapshotChecksum: checksum(state), stateSha256: sha }),
      )
      .mockResolvedValueOnce(
        response({
          revision: 0,
          state,
          snapshotChecksum: checksum(state),
          stateSha256: sha,
          createdAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    const transport = new HttpCollaborationTransport("https://cloud.example", auth(), { fetch });
    await expect(transport.loadProjectHead("project-1")).resolves.toMatchObject({ revision: 0 });
    await expect(transport.loadCheckpoint("project-1", 0)).resolves.toMatchObject({ revision: 0 });
    expect(String(fetch.mock.calls[1]?.[0])).toBe(
      "https://cloud.example/api/v1/projects/project-1/checkpoints/latest?atOrBeforeRevision=0",
    );
  });
});
