import { paths } from "@ayrical-rf/cloud-api";
import { previewImport, utf8Source } from "@ayrical-rf/import-core";
import {
  appendRecordedTransaction,
  canonicalEqual,
  createNamedRevision,
  currentSnapshot,
  exportProjectJson,
  type ProjectLedger,
  rechainRecordedTransaction,
} from "@ayrical-rf/project-core";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudFixture, initial, NOW, rename, USER } from "../test/cloudFixture";
import { CookieCloudProjectTransport, loadCloudProjectLedger } from "./cloudProject";
import { cloudProjectSession, lookupPendingCloudDraft } from "./cloudProjectSession";
import { useProjectStore } from "./projectStore";

afterEach(() => vi.unstubAllGlobals());

describe("complete cookie-authenticated cloud recovery", () => {
  it("keeps history and named revisions beyond a periodic checkpoint instead of synthesizing a new genesis", async () => {
    const server = new CloudFixture();
    for (let n = 1; n <= 102; n++) server.ledger = rename(server.ledger, `Revision ${n}`);
    server.ledger = createNamedRevision(
      server.ledger,
      { name: "Approved plan", scenarioId: "baseline" },
      {
        transactionId: "transaction:marker",
        actorId: USER,
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 102,
      },
    );
    vi.stubGlobal("fetch", vi.fn(server.fetch));
    const recovered = await loadCloudProjectLedger(server.projectId, undefined, USER);
    expect(recovered.transactions).toEqual(server.ledger.transactions);
    expect(recovered.transactions.at(-1)?.events[0]?.type).toBe("revision.named");
    expect(server.requests.some(({ path }) => path.includes("atOrBeforeRevision=0"))).toBe(true);
    for (const { init } of server.requests) {
      expect(init.credentials).toBe("include");
      expect(new Headers(init.headers).get("X-RFStudio-Expected-User")).toBe(USER);
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    }
  });
  it("fails closed when a server ignores the genesis bound", async () => {
    const transport = new CookieCloudProjectTransport(USER);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ...new CloudFixture().head(0), revision: 100, createdAt: NOW }),
      ),
    );
    await expect(transport.loadCheckpoint("project", 0)).rejects.toThrow("exceeds");
  });

  it("forwards route cancellation to the active recovery request without relying on AbortSignal.any", async () => {
    const route = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_path: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      ),
    );
    const loading = loadCloudProjectLedger("project", route.signal, USER);
    route.abort(new Error("Route changed"));
    await expect(loading).rejects.toThrow("Route changed");
  });
});

describe("cloud commit acknowledgement and recovery", () => {
  it("keeps committed state unchanged until canonical replay and blocks a second mutation synchronously", async () => {
    const server = new CloudFixture();
    let release!: () => void;
    server.postGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = server.connect();
    const write = session.commit(rename(server.ledger, "Saved"));
    expect(session.getSnapshot()).toMatchObject({ pending: true, busy: true });
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(0);
    await expect(session.commit(rename(server.ledger, "Second"))).rejects.toThrow("pending");
    expect(await session.retryPending()).toMatchObject({ ok: false });
    release();
    await write;
    expect(session.getSnapshot()).toMatchObject({
      pending: false,
      busy: false,
      warning: undefined,
    });
    expect(
      canonicalEqual(session.getSnapshot().ledger.transactions, server.ledger.transactions),
    ).toBe(true);
    expect(server.posts()).toHaveLength(1);
  });

  it.each([
    "drop-before",
    "deny",
  ] as const)("retains the exact draft after %s and retries only explicitly with unchanged bytes", async (mode) => {
    const server = new CloudFixture();
    const session = server.connect();
    server.mode = mode;
    const candidate = rename(server.ledger, "Pending");
    await expect(session.commit(candidate)).rejects.toThrow("retained");
    const draft = session.getSnapshot().pendingDraftSerialized;
    expect(draft).toBe(exportProjectJson(candidate));
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(0);
    expect(server.posts()).toHaveLength(1);
    expect(await session.reconcilePending()).toMatchObject({ ok: false });
    expect(server.posts()).toHaveLength(1);
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
    expect(await session.retryPending()).toMatchObject({ ok: true });
    expect(server.posts()).toHaveLength(2);
    expect(server.posts()[0]?.init.body).toBe(server.posts()[1]?.init.body);
    expect(session.getSnapshot().pending).toBe(false);
  });

  it.each([
    "drop-after",
    "bad-ack",
  ] as const)("reconciles a committed %s without duplicating the transaction", async (mode) => {
    const server = new CloudFixture();
    const session = server.connect();
    server.mode = mode;
    await expect(session.commit(rename(server.ledger, "Committed"))).rejects.toThrow();
    expect(session.getSnapshot().pending).toBe(true);
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(0);
    expect(await session.retryPending()).toMatchObject({ ok: true });
    expect(server.posts()).toHaveLength(1);
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(1);
  });

  it("does not claim success for an acknowledgement absent from authoritative history", async () => {
    const server = new CloudFixture();
    const session = server.connect();
    server.mode = "fake-ack";
    await expect(session.commit(rename(server.ledger, "Not recorded"))).rejects.toThrow(
      "could not be verified",
    );
    expect(session.getSnapshot().pending).toBe(true);
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(0);
  });

  it("keeps a conflicting draft and refuses automatic rebasing or stale retries, then verifies cloud before discard", async () => {
    const server = new CloudFixture();
    const session = server.connect();
    const candidate = rename(server.ledger, "Our draft");
    server.ledger = rename(server.ledger, "Other editor", "other-editor");
    await expect(session.commit(candidate)).rejects.toThrow("Another editor");
    expect(await session.retryPending()).toMatchObject({
      ok: false,
      message: expect.stringContaining("advanced"),
    });
    expect(server.posts()).toHaveLength(1);
    const draft = session.getSnapshot().pendingDraftSerialized;
    server.readError = true;
    expect(await session.discardPending()).toMatchObject({ ok: false });
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
    server.readError = false;
    expect(await session.discardPending()).toMatchObject({ ok: true });
    expect(session.getSnapshot().pending).toBe(false);
    expect(currentSnapshot(session.getSnapshot().ledger).state.project.name).toBe("Other editor");
  });

  it("never acknowledges an ID collision with different content", async () => {
    const server = new CloudFixture();
    const session = server.connect();
    const candidate = rename(server.ledger, "Expected");
    server.mode = "drop-before";
    await expect(session.commit(candidate)).rejects.toThrow();
    const collision = rename(server.ledger, "Different");
    const transaction = collision.transactions[0];
    const expected = candidate.transactions[0];
    if (!transaction || !expected) throw new Error("Missing fixture transaction");
    server.ledger = appendRecordedTransaction(
      server.ledger,
      rechainRecordedTransaction(server.ledger, { ...transaction, id: expected.id }),
      currentSnapshot(collision).state,
    );
    expect(await session.reconcilePending()).toMatchObject({
      ok: false,
      message: expect.stringContaining("different content"),
    });
    expect(session.getSnapshot().pending).toBe(true);
    expect(await session.discardPending()).toMatchObject({ ok: true });
  });

  it("rejects a validly rechained rewrite of already verified history without changing local state or the draft", async () => {
    const server = new CloudFixture();
    server.ledger = rename(server.ledger, "Verified history");
    const session = server.connect();
    const previous = exportProjectJson(session.getSnapshot().ledger);
    server.mode = "drop-before";
    await expect(session.commit(rename(server.ledger, "Our pending edit"))).rejects.toThrow();
    const draft = session.getSnapshot().pendingDraftSerialized;
    server.ledger = rename(initial(), "Rewritten history");
    expect(await session.reconcilePending()).toMatchObject({
      ok: false,
      message: expect.stringContaining("history changed"),
    });
    expect(exportProjectJson(session.getSnapshot().ledger)).toBe(previous);
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
    expect(await session.discardPending()).toMatchObject({ ok: false });
  });

  it.each([
    "checksum",
    "truncate",
  ] as const)("does not adopt a damaged %s tail or clear the uncertain draft", async (damage) => {
    const server = new CloudFixture();
    const session = server.connect();
    const previous = exportProjectJson(session.getSnapshot().ledger);
    server.mode = "drop-after";
    await expect(session.commit(rename(server.ledger, "Committed pending edit"))).rejects.toThrow();
    const draft = session.getSnapshot().pendingDraftSerialized;
    server.damageTail = damage;
    expect(await session.reconcilePending()).toMatchObject({ ok: false });
    expect(exportProjectJson(session.getSnapshot().ledger)).toBe(previous);
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
    expect(server.posts()).toHaveLength(1);
  });

  it("rejects genesis timestamp rewrites even when state and checksums are unchanged", async () => {
    const server = new CloudFixture();
    const session = server.connect();
    const previous = exportProjectJson(session.getSnapshot().ledger);
    server.mode = "drop-before";
    await expect(session.commit(rename(server.ledger, "Pending genesis check"))).rejects.toThrow();
    const draft = session.getSnapshot().pendingDraftSerialized;
    server.genesisCreatedAt = "2026-09-22T12:00:00.000Z";
    expect(await session.reconcilePending()).toMatchObject({
      ok: false,
      message: expect.stringContaining("history changed"),
    });
    expect(exportProjectJson(session.getSnapshot().ledger)).toBe(previous);
    expect(session.getSnapshot().pendingDraftSerialized).toBe(draft);
  });

  it("scope-pins a cross-tab cookie change at POST and preserves the draft for the original account", async () => {
    const server = new CloudFixture();
    const input = server.input();
    const session = server.connect();
    server.switchUserAtCommit = true;
    await expect(session.commit(rename(server.ledger, "Scoped"))).rejects.toThrow(
      "Session identity changed",
    );
    expect(cloudProjectSession(input)).toBe(session);
    expect(lookupPendingCloudDraft(USER, server.projectId)).toEqual({
      orgId: server.orgId,
      serializedDraft: session.getSnapshot().pendingDraftSerialized,
    });
    expect(lookupPendingCloudDraft("another-user", server.projectId)).toBeUndefined();
    expect(lookupPendingCloudDraft(USER, "another-project")).toBeUndefined();
    expect(cloudProjectSession({ ...input, userId: "another-user" })).not.toBe(session);
    expect(cloudProjectSession({ ...input, orgId: "another-org" })).not.toBe(session);
    expect(cloudProjectSession({ ...input, cloudProjectId: "another-project" })).not.toBe(session);
    expect(currentSnapshot(session.getSnapshot().ledger).revision).toBe(0);
    expect(await session.discardPending()).toMatchObject({ ok: false });
    expect(session.getSnapshot().pending).toBe(true);
  });
});

describe("web project store domain mutations", () => {
  it("preserves topology, named history, scenario restore and undo/redo while committing authenticated transactions", async () => {
    const server = new CloudFixture();
    vi.stubGlobal("fetch", vi.fn(server.fetch));
    const input = server.input();
    const { result } = renderHook(() => useProjectStore(input));
    await act(async () => {
      expect(
        await result.current.applyTopologyCommands(
          [
            {
              type: "put-entity",
              entityType: "site",
              entity: {
                id: "site:planned",
                name: "Planned tower",
                scenarioId: "baseline",
                structureType: "tower",
                tags: [],
                location: { latitude: 39, longitude: -105 },
                provenance: {
                  method: "manual",
                  actorId: "user:local",
                  recordedAt: NOW,
                  source: "Ayrical RF Studio desktop editor",
                },
              },
            },
          ],
          0,
          "Create tower",
        ),
      ).toMatchObject({ ok: true });
    });
    expect(result.current.projectState.sites[0]?.provenance).toMatchObject({
      actorId: USER,
      source: "Ayrical RF Studio web editor",
    });
    let revisionId = "";
    await act(async () => {
      const response = await result.current.nameCurrentRevision("Approved topology", 1);
      expect(response.ok).toBe(true);
      if (response.ok) revisionId = response.revisionId;
    });
    await act(async () => {
      expect(await result.current.cloneScenario("baseline", "Alternative", 2)).toMatchObject({
        ok: true,
      });
    });
    const request = { revisionId, sourceScenarioId: "baseline", name: "Restored alternative" };
    const postsBeforePlan = server.posts().length;
    expect(result.current.planScenarioRestoreFromRevision(request, 3).ok).toBe(true);
    expect(server.posts()).toHaveLength(postsBeforePlan);
    await act(async () => {
      expect(await result.current.restoreScenarioFromRevision(request, 3)).toMatchObject({
        ok: true,
      });
    });
    expect(
      result.current.projectState.scenarios.some(({ name }) => name === "Restored alternative"),
    ).toBe(true);
    await act(async () => {
      expect(await result.current.undo()).toMatchObject({ ok: true });
    });
    expect(
      result.current.projectState.scenarios.some(({ name }) => name === "Restored alternative"),
    ).toBe(false);
    await act(async () => {
      expect(await result.current.redo()).toMatchObject({ ok: true });
    });
    expect(
      result.current.projectState.scenarios.some(({ name }) => name === "Restored alternative"),
    ).toBe(true);
    expect(result.current.revision).toBe(6);
    expect(server.ledger.transactions.every(({ actorId }) => actorId === USER)).toBe(true);
    expect(result.current.serializedProject).toBe(exportProjectJson(server.ledger));
  });

  it("keeps a denied import draft and returns failure until explicit retry confirms it", async () => {
    const server = new CloudFixture();
    vi.stubGlobal("fetch", vi.fn(server.fetch));
    const input = server.input();
    const { result, unmount } = renderHook(() => useProjectStore(input));
    const preview = previewImport(
      utf8Source("id,name,lat,lon\ns1,Surveyed site,39,-105\n", "sites.csv"),
      "csv",
      {
        mapping: {
          kind: "site",
          externalKey: "id",
          name: "name",
          latitude: "lat",
          longitude: "lon",
        },
      },
    );
    server.mode = "deny";
    await act(async () => {
      expect(await result.current.applyImportPreview(preview, "Import survey", 0)).toMatchObject({
        ok: false,
      });
    });
    expect(result.current.projectState.sites).toHaveLength(0);
    expect(result.current.pending).toBe(true);
    expect(result.current.busy).toBe(false);
    expect(result.current.pendingDraftSerialized).toContain("Surveyed site");
    const draft = result.current.pendingDraftSerialized;
    unmount();
    const remounted = renderHook(() => useProjectStore(input));
    expect(remounted.result.current.pendingDraftSerialized).toBe(draft);
    await act(async () => {
      expect(await remounted.result.current.retryPending()).toMatchObject({ ok: true });
    });
    expect(remounted.result.current.projectState.sites).toHaveLength(1);
    expect(remounted.result.current.projectState.sites[0]?.provenance.actorId).toBe(USER);
    expect(remounted.result.current.pending).toBe(false);
  });
});
