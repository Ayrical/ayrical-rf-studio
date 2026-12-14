import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  apiErrorEnvelopeSchema,
  type CommitRequest,
  type Principal,
  paths,
  projectSummarySchema,
} from "@ayrical-rf/cloud-api";
import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { beforeEach, describe, expect, it } from "vitest";
import { seed, type TestStorage, testApp, testStorage } from "./harness.js";

const now = "2026-08-27T00:00:00.000Z";
let activeUser = "editor-a";
let storage: TestStorage;
let quotaBytes = 1024 * 1024 * 1024;
const app = () =>
  testApp(storage, {
    orgStorageQuotaBytes: quotaBytes,
    resolver: {
      resolve: async () =>
        ({
          userId: activeUser,
          kind: "session",
          scopes: [],
          actorType: "human",
        }) satisfies Principal,
    },
  });

function ledger(id = randomUUID()): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: id,
      name: "Local project",
      createdAt: now,
      actorId: "editor-a",
    }),
  );
}

function nextCommit(
  source: ProjectLedger,
  suffix: string,
): { ledger: ProjectLedger; request: CommitRequest } {
  const baseRevision = currentSnapshot(source).revision;
  const next = commitTransaction(
    source,
    [
      {
        type: "update-project",
        project: {
          ...currentSnapshot(source).state.project,
          name: `Name ${suffix}`,
          updatedAt: now,
        },
      },
    ],
    {
      transactionId: `tx-${suffix}`,
      actorId: "editor-a",
      actorType: "human",
      occurredAt: now,
      expectedRevision: baseRevision,
    },
  );
  const transaction = next.transactions.at(-1);
  if (!transaction) throw new Error("Fixture commit did not create a transaction");
  const resultingState = currentSnapshot(next).state;
  return {
    ledger: next,
    request: {
      originalTransactionId: transaction.id,
      transactionId: transaction.id,
      baseRevision,
      transaction,
      resultingState,
      snapshotChecksum: checksum(resultingState),
    },
  };
}

async function createRemote(source = ledger(), orgId = "org-a") {
  const response = await app().request(paths.organizationProjects(orgId), {
    method: "POST",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({
      localProjectId: randomUUID(),
      name: "Cloud project",
      ledger: source,
    }),
  });
  return { response, body: (await response.clone().json()) as { id: string } };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

beforeEach(() => {
  activeUser = "editor-a";
  quotaBytes = 1024 * 1024 * 1024;
  storage = testStorage();
  seed(storage.db, {
    users: [
      { id: "editor-a", email: "a@example.com" },
      { id: "viewer-a", email: "viewer@example.com" },
      { id: "editor-b", email: "b@example.com" },
    ],
    organizations: [{ id: "org-a" }, { id: "org-b" }],
    members: [
      { id: "ma", orgId: "org-a", userId: "editor-a", role: "editor" },
      { id: "mav", orgId: "org-a", userId: "viewer-a", role: "viewer" },
      { id: "mb", orgId: "org-b", userId: "editor-b", role: "editor" },
    ],
  });
});

describe("project ledger API", () => {
  it("creates a project by replaying its ledger and exposes its verified head", async () => {
    const source = nextCommit(ledger(), "initial").ledger;
    const created = await createRemote(source);
    expect(created.response.status).toBe(201);
    // The contract schema is strict; clients parse this response with it, so an
    // internal field leaking here breaks every strict client.
    expect(projectSummarySchema.safeParse(created.body).success).toBe(true);
    const head = await app().request(paths.projectHead(created.body.id));
    expect(head.status).toBe(200);
    const body = (await head.json()) as {
      revision: number;
      snapshotChecksum: string;
      stateSha256: string;
    };
    expect(body).toMatchObject({ revision: 1, snapshotChecksum: currentSnapshot(source).checksum });
    expect(body.stateSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects tampered checksums and unsupported schemas during creation", async () => {
    const tampered = ledger();
    const genesis = tampered.snapshots[0];
    if (!genesis) throw new Error("Fixture ledger did not contain genesis");
    genesis.checksum = "fnv1a64:tampered";
    let result = await createRemote(tampered);
    expect(result.response.status).toBe(400);
    expect(apiErrorEnvelopeSchema.parse(await result.response.json()).error.code).toBe(
      "validation_failed",
    );

    const unsupported = ledger() as unknown as {
      snapshots: Array<{ state: { schemaVersion: number } }>;
    };
    const unsupportedGenesis = unsupported.snapshots[0];
    if (!unsupportedGenesis) throw new Error("Fixture ledger did not contain genesis");
    unsupportedGenesis.state.schemaVersion = 999;
    result = await createRemote(unsupported as unknown as ProjectLedger);
    expect(result.response.status).toBe(400);
    expect(apiErrorEnvelopeSchema.parse(await result.response.json()).error.code).toBe(
      "unsupported_schema_version",
    );
  });

  it("commits once, reports stale revisions, and treats transaction retries as duplicates", async () => {
    const source = ledger();
    const created = await createRemote(source);
    const change = nextCommit(source, "one");
    const send = (body: CommitRequest) =>
      app().request(paths.projectCommits(created.body.id), {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    let response = await send(change.request);
    expect(await response.json()).toEqual({ committedRevision: 1, wasDuplicate: false });
    response = await send(change.request);
    expect(await response.json()).toEqual({ committedRevision: 1, wasDuplicate: true });
    const stale = nextCommit(source, "stale").request;
    response = await send(stale);
    expect(response.status).toBe(409);
    expect(apiErrorEnvelopeSchema.parse(await response.json()).error).toMatchObject({
      code: "revision_conflict",
      details: { currentRevision: 1 },
    });
  });

  it("paginates pulls and persists the revision-100 checkpoint", async () => {
    let source = ledger();
    for (let index = 1; index <= 100; index++) source = nextCommit(source, String(index)).ledger;
    const created = await createRemote(source);
    const pulled = await app().request(
      `${paths.projectTransactions(created.body.id)}?after=97&limit=2`,
      {},
    );
    expect((await pulled.json()) as object).toMatchObject({ headRevision: 100, commits: [{}, {}] });
    const checkpoint = await app().request(paths.projectLatestCheckpoint(created.body.id), {});
    expect(await checkpoint.json()).toMatchObject({ revision: 100, transactionId: "tx-100" });
    for (const [bound, expectedRevision] of [
      [0, 0],
      [99, 0],
      [100, 100],
      [101, 100],
      [Number.MAX_SAFE_INTEGER, 100],
    ]) {
      const bounded = await app().request(
        `${paths.projectLatestCheckpoint(created.body.id)}?atOrBeforeRevision=${bound}`,
        {},
      );
      expect(bounded.status).toBe(200);
      expect(await bounded.json()).toMatchObject({ revision: expectedRevision });
    }
  });

  it("rejects malformed checkpoint bounds", async () => {
    const created = await createRemote();
    for (const bound of [
      "",
      " ",
      "-1",
      "1.5",
      "NaN",
      "Infinity",
      "1e2",
      "0x64",
      "9007199254740992",
    ]) {
      const query = `?${new URLSearchParams({ atOrBeforeRevision: bound })}`;
      const response = await app().request(
        `${paths.projectLatestCheckpoint(created.body.id)}${query}`,
      );
      expect(response.status, `Invalid bound ${JSON.stringify(bound)}`).toBe(400);
      expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe(
        "validation_failed",
      );
    }
    const response = await app().request(
      `${paths.projectLatestCheckpoint(created.body.id)}?atOrBeforeRevision=0&atOrBeforeRevision=100`,
    );
    expect(response.status).toBe(400);
    expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe(
      "validation_failed",
    );
  });

  it("gates writes by organization role, not by seats or entitlements", async () => {
    activeUser = "viewer-a";
    let result = await createRemote();
    expect(result.response.status).toBe(403);
    expect(apiErrorEnvelopeSchema.parse(await result.response.json()).error.code).toBe("forbidden");
    activeUser = "editor-a";
    result = await createRemote();
    expect(result.response.status).toBe(201);
    // Any number of editors may write; there is no seat capacity to exhaust.
    for (const id of ["editor-2", "editor-3"]) {
      seed(storage.db, {
        users: [{ id }],
        members: [{ orgId: "org-a", userId: id, role: "editor" }],
      });
      activeUser = id;
      expect((await createRemote()).response.status).toBe(201);
    }
  });

  it("verifies blob digests, accounts quota, and serves stored bytes", async () => {
    const created = await createRemote();
    const bytes = new TextEncoder().encode("attachment");
    const digest = sha256(bytes);
    let response = await app().request(paths.projectBlob(created.body.id, "0".repeat(64)), {
      method: "PUT",
      headers: { origin: "http://localhost" },
      body: bytes,
    });
    expect(response.status).toBe(400);
    response = await app().request(paths.projectBlob(created.body.id, digest), {
      method: "PUT",
      headers: { origin: "http://localhost", "content-type": "text/plain" },
      body: bytes,
    });
    expect(response.status).toBe(201);
    response = await app().request(paths.projectBlob(created.body.id, digest));
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    quotaBytes = bytes.byteLength + 2;
    const other = new TextEncoder().encode("other");
    response = await app().request(paths.projectBlob(created.body.id, sha256(other)), {
      method: "PUT",
      headers: { origin: "http://localhost" },
      body: other,
    });
    expect(response.status).toBe(413);
    expect(apiErrorEnvelopeSchema.parse(await response.json()).error).toMatchObject({
      code: "quota_exceeded",
      details: { limitBytes: bytes.byteLength + 2, usedBytes: bytes.byteLength },
    });
    // A refused upload leaves no file and no listing behind.
    expect(existsSync(storage.files.blobPath("org-a", created.body.id, sha256(other)))).toBe(false);
    const listed = await app().request(paths.projectBlobs(created.body.id));
    expect(((await listed.json()) as { blobs: unknown[] }).blobs).toHaveLength(1);
  });

  it("downloads editor-controlled HTML without executing it in the signed-in app origin", async () => {
    const created = await createRemote();
    const bytes = new TextEncoder().encode("<script>fetch('/api/v1/me')</script>");
    const path = paths.projectBlob(created.body.id, sha256(bytes));
    expect(
      (
        await app().request(path, {
          method: "PUT",
          headers: { origin: "http://localhost", "content-type": "text/html" },
          body: bytes,
        })
      ).status,
    ).toBe(201);
    activeUser = "viewer-a";
    for (const method of ["GET", "HEAD"]) {
      const response = await app().request(path, { method });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe("attachment");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      if (method === "GET") expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
  });

  it("accepts schema-3 project history and commits without relabeling or rehashing it", async () => {
    const state = createEmptyProject({
      projectId: crypto.randomUUID(),
      name: "Historical",
      createdAt: now,
      actorId: "editor-a",
    });
    state.schemaVersion = 3;
    delete state.attachments;
    const source = createProjectLedger(state);
    const created = await createRemote(source);
    expect(created.response.status).toBe(201);
    const change = nextCommit(source, "historical");
    const response = await app().request(paths.projectCommits(created.body.id), {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify(change.request),
    });
    expect(response.status).toBe(200);
    const head = await app().request(paths.projectHead(created.body.id));
    expect(await head.json()).toMatchObject({
      state: { schemaVersion: 3 },
      snapshotChecksum: checksum(currentSnapshot(change.ledger).state),
    });
  });

  it("denies cross-organization project and blob access", async () => {
    const created = await createRemote();
    activeUser = "editor-b";
    expect((await app().request(paths.project(created.body.id))).status).toBe(403);
    expect((await app().request(paths.projectHead(created.body.id))).status).toBe(403);
    expect((await app().request(paths.projectBlobs(created.body.id))).status).toBe(403);
    expect(
      (
        await app().request(paths.projectBlob(created.body.id, "0".repeat(64)), {
          method: "PUT",
          headers: { origin: "http://localhost" },
          body: new Uint8Array(),
        })
      ).status,
    ).toBe(403);
  });

  it("rejects poison commits that client-side replay cannot consume", async () => {
    // The DO must enforce the exact appendRecordedTransaction invariants clients apply when
    // replaying pulled history; a weaker gate lets an authorized editor persist a commit that
    // permanently breaks sync and recovery for every other collaborator.
    const source = ledger();
    const created = await createRemote(source);
    expect(created.response.status).toBe(201);
    const head = currentSnapshot(source);
    const post = (request: CommitRequest) =>
      app().request(paths.projectCommits(created.body.id), {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify(request),
      });

    const emptyEvents = await post({
      originalTransactionId: "tx-empty",
      transactionId: "tx-empty",
      baseRevision: head.revision,
      transaction: {
        id: "tx-empty",
        commandChecksum: "poison",
        chainChecksum: "poison",
        actorId: "editor-a",
        actorType: "human",
        occurredAt: now,
        expectedRevision: head.revision,
        baseRevision: head.revision,
        committedRevision: head.revision + 1,
        events: [],
      },
      resultingState: head.state,
      snapshotChecksum: checksum(head.state),
    });
    expect(emptyEvents.status).toBe(400);

    const next = nextCommit(source, "poison-reverts");
    const danglingRevert = await post({
      ...next.request,
      transaction: { ...next.request.transaction, revertsTransactionId: "does-not-exist" },
    });
    expect(danglingRevert.status).toBe(400);

    const valid = await post(next.request);
    expect(await valid.json()).toEqual({ committedRevision: 1, wasDuplicate: false });
  });
});

it("lets reviewers and viewers read but never write", async () => {
  const created = await createRemote();
  expect(created.response.status).toBe(201);
  seed(storage.db, {
    users: [{ id: "reviewer-a" }],
    members: [{ orgId: "org-a", userId: "reviewer-a", role: "reviewer" }],
  });
  for (const user of ["viewer-a", "reviewer-a"]) {
    activeUser = user;
    const attempts = [
      [paths.organizationProjects("org-a"), "POST", {}],
      [paths.projectCommits(created.body.id), "POST", nextCommit(ledger(), "no-role").request],
      [paths.projectConflictResolutions(created.body.id), "POST", {}],
      [paths.projectBlob(created.body.id, "a".repeat(64)), "PUT", "data"],
    ] as const;
    for (const [path, method, body] of attempts) {
      const response = await app().request(path, {
        method,
        headers: { "content-type": "application/json", origin: "http://localhost" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
    }
    expect((await app().request(paths.projectHead(created.body.id))).status).toBe(200);
  }
});

it("keeps scoped browser operations on the original account after another tab signs in", async () => {
  const created = await createRemote();
  activeUser = "viewer-a";
  const headers = {
    "x-rfstudio-expected-user": "editor-a",
    origin: "http://localhost",
    "content-type": "application/json",
  };
  for (const [path, init] of [
    [paths.projectHead(created.body.id), { headers }],
    [
      paths.projectCommits(created.body.id),
      {
        headers,
        method: "POST",
        body: JSON.stringify(nextCommit(ledger(), "changed-account").request),
      },
    ],
  ] as const) {
    const response = await app().request(path, init);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "forbidden", message: expect.stringContaining("account changed") },
    });
  }
  const matched = await app().request(paths.projectHead(created.body.id), {
    headers: { "x-rfstudio-expected-user": "viewer-a" },
  });
  expect(matched.status).toBe(200);
});

it("serves only verified single ranges with immutable identity and the same project authorization", async () => {
  const created = await createRemote();
  const bytes = new TextEncoder().encode("0123456789");
  const digest = sha256(bytes);
  const path = paths.projectBlob(created.body.id, digest);
  expect(
    (
      await app().request(path, {
        method: "PUT",
        headers: { origin: "http://localhost" },
        body: bytes,
      })
    ).status,
  ).toBe(201);
  activeUser = "viewer-a";
  const etag = `"${digest}"`;
  for (const [range, expected, contentRange] of [
    ["bytes=2-5", "2345", "bytes 2-5/10"],
    ["Bytes=2-5", "2345", "bytes 2-5/10"],
    ["bytes=8-", "89", "bytes 8-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=8-999", "89", "bytes 8-9/10"],
  ]) {
    const response = await app().request(path, {
      headers: { range: range as string, "if-match": etag },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(contentRange);
    expect(response.headers.get("content-length")).toBe(String(expected?.length));
    expect(response.headers.get("etag")).toBe(etag);
    expect(response.headers.get("cache-control")).toContain("no-transform");
    expect(await response.text()).toBe(expected);
  }
  for (const range of [
    "bytes=10-20",
    "bytes=2-1",
    "bytes=-0",
    "bytes=0-1,4-5",
    "bytes=9007199254740992-",
    "bytes=-",
  ]) {
    const response = await app().request(path, { headers: { range } });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */10");
  }
  for (const method of ["GET", "HEAD"]) {
    expect(
      (
        await app().request(path, {
          method,
          headers: { range: "bytes=0-2", "if-match": '"different"' },
        })
      ).status,
    ).toBe(412);
    expect(
      (await app().request(path, { method, headers: { "if-match": `W/${etag}` } })).status,
    ).toBe(412);
  }
  const head = await app().request(path, {
    method: "HEAD",
    headers: { range: "bytes=2-3", "if-match": etag },
  });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe("10");
  expect(await head.text()).toBe("");
  const unknownUnit = await app().request(path, { headers: { range: "other=0-1" } });
  expect(unknownUnit.status).toBe(200);
  expect(await unknownUnit.text()).toBe("0123456789");
  const staleIfRange = await app().request(path, {
    headers: { range: "bytes=0-1", "if-range": '"different"' },
  });
  expect(staleIfRange.status).toBe(200);
  expect(await staleIfRange.text()).toBe("0123456789");
  activeUser = "editor-b";
  expect(
    (await app().request(path, { headers: { range: "bytes=0-1", "if-match": etag } })).status,
  ).toBe(403);
});
