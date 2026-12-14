import { randomUUID } from "node:crypto";
import { type CommitRequest, type Principal, paths } from "@ayrical-rf/cloud-api";
import {
  canonicalStringify,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { beforeEach, describe, expect, it } from "vitest";
import { ORIGIN, seed, type TestStorage, testApp, testStorage } from "./harness.js";

const recordedAt = "2020-01-01T00:00:00.000Z";
let identity: Principal;
let storage: TestStorage;
const app = () => testApp(storage, { resolver: { resolve: async () => identity } });
const request = (path: string, body: unknown) =>
  app().request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-rfstudio-submitted-by": "forged-admin",
      origin: ORIGIN,
    },
    body: JSON.stringify(body),
  });

function emptyLedger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: randomUUID(),
      name: "Imported project",
      createdAt: recordedAt,
      actorId: "claimed-author",
    }),
  );
}

function next(source: ProjectLedger, id: string) {
  const changed = commitTransaction(
    source,
    [
      {
        type: "update-project",
        project: { ...currentSnapshot(source).state.project, name: id },
      },
    ],
    {
      transactionId: id,
      actorId: "claimed-admin",
      actorType: "human",
      occurredAt: recordedAt,
      expectedRevision: currentSnapshot(source).revision,
    },
  );
  const transaction = changed.transactions.at(-1);
  if (!transaction) throw new Error("Missing fixture transaction");
  const state = currentSnapshot(changed).state;
  const commit: CommitRequest = {
    originalTransactionId: id,
    transactionId: id,
    baseRevision: transaction.baseRevision,
    transaction,
    resultingState: state,
    snapshotChecksum: checksum(state),
  };
  return { changed, commit };
}

async function create(source: ProjectLedger) {
  const response = await request(paths.organizationProjects("org-a"), {
    localProjectId: source.snapshots[0]?.state.project.id,
    name: "Imported",
    ledger: source,
  });
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return { id };
}

function receipt(id: string, revision: number) {
  return storage.ledger.submission(id, revision) as unknown as Record<string, unknown>;
}

const head = (id: string) => storage.ledger.head(id);
const pulled = (id: string) => storage.ledger.transactions(id, 0, 100);

beforeEach(() => {
  identity = { userId: "submitter-a", kind: "session", scopes: [], actorType: "human" };
  storage = testStorage();
  seed(storage.db, {
    users: ["submitter-a", "retrying-user", "outsider"].map((id) => ({
      id,
      email: `${id}@example.test`,
    })),
    organizations: [{ id: "org-a", name: "A", slug: "a" }],
    members: [
      { id: "member-a", orgId: "org-a", userId: "submitter-a", role: "editor" },
      { id: "member-b", orgId: "org-a", userId: "retrying-user", role: "editor" },
    ],
  });
});

describe("authenticated submission receipts", () => {
  it("records the importer and submitter separately while preserving every portable transaction byte", async () => {
    const imported = next(emptyLedger(), "historical-transaction").changed;
    const original = canonicalStringify(imported);
    const { id } = await create(imported);
    const importedReceipt = receipt(id, 1);
    expect(importedReceipt).toMatchObject({
      status: "attributed",
      operation: "import",
      transactionId: "historical-transaction",
      submittedBy: { userId: "submitter-a", kind: "session" },
    });
    expect(Date.parse(importedReceipt.submittedAt as string)).toBeGreaterThan(
      Date.parse(recordedAt),
    );
    expect(receipt(id, 0)).toMatchObject({
      operation: "import",
      submittedBy: { userId: "submitter-a" },
    });
    const change = next(imported, "new-transaction");
    expect((await request(paths.projectCommits(id), change.commit)).status).toBe(200);
    const acceptedReceipt = receipt(id, 2);
    expect(acceptedReceipt).toMatchObject({
      status: "attributed",
      operation: "commit",
      transactionId: "new-transaction",
      submittedBy: { userId: "submitter-a", kind: "session" },
    });
    const response = await app().request(`${paths.projectTransactions(id)}?after=0&limit=100`);
    const page = (await response.json()) as { commits: Array<{ transaction: unknown }> };
    expect(canonicalStringify(page.commits.map(({ transaction }) => transaction))).toBe(
      canonicalStringify(change.changed.transactions),
    );
    expect(canonicalStringify(imported)).toBe(original);
    identity = { ...identity, userId: "retrying-user" };
    expect(await (await request(paths.projectCommits(id), change.commit)).json()).toEqual({
      committedRevision: 2,
      wasDuplicate: true,
    });
    expect(receipt(id, 2)).toEqual(acceptedReceipt);
    expect(receipt(id, 1)).toEqual(importedReceipt);
  });

  it("rejects forged body attribution and cross-organization writes without leaving receipts", async () => {
    const source = emptyLedger();
    const forged = await request(paths.organizationProjects("org-a"), {
      localProjectId: source.snapshots[0]?.state.project.id,
      name: "Forged",
      ledger: source,
      submittedBy: { userId: "forged-admin", kind: "session" },
    });
    expect(forged.status).toBe(400);
    const { id } = await create(source);
    const change = next(source, "attempt");
    for (const extra of [
      { submittedBy: { userId: "forged-admin", kind: "session" } },
      { submittedAt: recordedAt, operation: "import" },
    ])
      expect((await request(paths.projectCommits(id), { ...change.commit, ...extra })).status).toBe(
        400,
      );
    identity = { ...identity, userId: "outsider" };
    expect((await request(paths.projectCommits(id), change.commit)).status).toBe(403);
    expect(() => receipt(id, 1)).toThrow(/revision was not found/);
    expect(head(id)).toMatchObject({ revision: 0 });
    identity = { ...identity, userId: "submitter-a" };
    // Receipts are an operator lookup; no public route exposes them.
    expect((await app().request(`/api/v1/projects/${id}/submissions/0`)).status).toBe(404);
  });

  it("keeps legacy commits explicitly unattributed on reads and duplicate retries", async () => {
    const change = next(emptyLedger(), "legacy-transaction");
    const { id } = await create(change.changed);
    // Model pre-receipt storage: existing portable commits have no trusted submission rows.
    storage.db.prepare("DELETE FROM ledger_submission WHERE project_id=?").run(id);
    expect(receipt(id, 0)).toEqual({ status: "unattributed", revision: 0 });
    expect(receipt(id, 1)).toEqual({
      status: "unattributed",
      revision: 1,
      transactionId: "legacy-transaction",
    });
    expect(await (await request(paths.projectCommits(id), change.commit)).json()).toEqual({
      committedRevision: 1,
      wasDuplicate: true,
    });
    expect(receipt(id, 1)).toEqual({
      status: "unattributed",
      revision: 1,
      transactionId: "legacy-transaction",
    });
  });

  it("rolls back the commit and head if its receipt cannot be persisted", async () => {
    const source = emptyLedger();
    const { id } = await create(source);
    storage.db.exec(
      "CREATE TRIGGER reject_submission BEFORE INSERT ON ledger_submission WHEN NEW.operation='commit' BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END",
    );
    const change = next(source, "atomic-commit");
    expect((await request(paths.projectCommits(id), change.commit)).status).toBe(500);
    expect(head(id)).toMatchObject({ revision: 0 });
    expect(pulled(id)).toMatchObject({ commits: [], headRevision: 0 });
    expect(() => receipt(id, 1)).toThrow(/revision was not found/);
    expect(
      storage.db.prepare("SELECT current_revision FROM project_registry WHERE id=?").get(id),
    ).toEqual({ current_revision: 0 });
    storage.db.exec("DROP TRIGGER reject_submission");
    expect((await request(paths.projectCommits(id), change.commit)).status).toBe(200);
    expect(receipt(id, 1)).toMatchObject({ status: "attributed", operation: "commit" });
  });

  it("conflicts on altered retries while accepting only recomputed chain checksums", async () => {
    const source = emptyLedger();
    const { id } = await create(source);
    const change = next(source, "retry-content");
    expect((await request(paths.projectCommits(id), change.commit)).status).toBe(200);
    const originalReceipt = receipt(id, 1);
    const mutations: Array<(commit: CommitRequest) => void> = [
      (commit) => {
        commit.originalTransactionId = "other-original";
      },
      (commit) => {
        commit.baseRevision += 1;
      },
      (commit) => {
        commit.transaction.id = "other-transaction";
      },
      (commit) => {
        commit.transaction.actorId = "other-author";
      },
      (commit) => {
        commit.transaction.actorType = "agent";
      },
      (commit) => {
        commit.transaction.occurredAt = "2021-01-01T00:00:00.000Z";
      },
      (commit) => {
        commit.transaction.baseRevision += 1;
      },
      (commit) => {
        commit.transaction.committedRevision += 1;
      },
      (commit) => {
        commit.transaction.expectedRevision = (commit.transaction.expectedRevision ?? 0) + 1;
      },
      (commit) => {
        commit.transaction.reason = "different reason";
      },
      (commit) => {
        commit.transaction.commandChecksum = "different-commands";
      },
      (commit) => {
        commit.transaction.revertsTransactionId = "different-reversal";
      },
      (commit) => {
        commit.transaction.events = [];
      },
      (commit) => {
        commit.resultingState.project.name = "different state";
      },
      (commit) => {
        commit.snapshotChecksum = "different-checksum";
      },
    ];
    for (const mutate of mutations) {
      const altered = structuredClone(change.commit);
      mutate(altered);
      const response = await request(paths.projectCommits(id), altered);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "conflict" } });
    }
    const rehashed = structuredClone(change.commit);
    rehashed.transaction.chainChecksum = "client-chain-will-be-recomputed";
    expect(await (await request(paths.projectCommits(id), rehashed)).json()).toEqual({
      committedRevision: 1,
      wasDuplicate: true,
    });
    expect(receipt(id, 1)).toEqual(originalReceipt);
    expect(pulled(id)).toMatchObject({
      commits: [{ transaction: change.commit.transaction }],
      headRevision: 1,
    });
  });

  it("compares legacy/imported payloads without fabricating unavailable original IDs", async () => {
    const change = next(emptyLedger(), "imported-retry");
    const { id } = await create(change.changed);
    const originalReceipt = receipt(id, 1);
    const retry = { ...change.commit, originalTransactionId: "unavailable-transport-id" };
    expect(await (await request(paths.projectCommits(id), retry)).json()).toEqual({
      committedRevision: 1,
      wasDuplicate: true,
    });
    expect(
      (await request(paths.projectCommits(id), { ...retry, snapshotChecksum: "altered" })).status,
    ).toBe(409);
    expect(receipt(id, 1)).toEqual(originalReceipt);
    expect(
      storage.db
        .prepare("SELECT original_transaction_id FROM ledger_commit WHERE project_id=?")
        .all(id),
    ).toEqual([{ original_transaction_id: null }]);
  });

  it("commits the project index in the same transaction as the ledger", async () => {
    const source = emptyLedger();
    const { id } = await create(source);
    storage.db.exec(
      "CREATE TRIGGER reject_project_index BEFORE UPDATE ON project_registry BEGIN SELECT RAISE(ABORT, 'index unavailable'); END",
    );
    const first = next(source, "first-accepted");
    // The Durable Object committed before a separate index write could fail; now both or neither.
    expect((await request(paths.projectCommits(id), first.commit)).status).toBe(500);
    const index = () =>
      storage.db.prepare("SELECT current_revision,name FROM project_registry WHERE id=?").get(id);
    expect(index()).toEqual({ current_revision: 0, name: "Imported" });
    expect(head(id)).toMatchObject({ revision: 0 });
    expect(() => receipt(id, 1)).toThrow(/revision was not found/);
    storage.db.exec("DROP TRIGGER reject_project_index");
    expect(await (await request(paths.projectCommits(id), first.commit)).json()).toEqual({
      committedRevision: 1,
      wasDuplicate: false,
    });
    const second = next(first.changed, "latest-accepted");
    expect((await request(paths.projectCommits(id), second.commit)).status).toBe(200);
    expect(index()).toEqual({ current_revision: 2, name: "latest-accepted" });
    const originalReceipt = receipt(id, 1);
    expect(await (await request(paths.projectCommits(id), first.commit)).json()).toEqual({
      committedRevision: 1,
      wasDuplicate: true,
    });
    expect(index()).toEqual({ current_revision: 2, name: "latest-accepted" });
    expect(receipt(id, 1)).toEqual(originalReceipt);
    expect(canonicalStringify(pulled(id).commits.map(({ transaction }) => transaction))).toBe(
      canonicalStringify(second.changed.transactions),
    );
  });
});
