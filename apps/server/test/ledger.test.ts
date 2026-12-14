import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  ApiError,
  type CommitRequest,
  MAX_EVENTS_BYTES,
  MAX_STATE_BYTES,
  type Principal,
  paths,
} from "@ayrical-rf/cloud-api";
import {
  assertProjectLedgerIntegrity,
  canonicalStringify,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { beforeEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../src/db.js";
import { FileStore } from "../src/files.js";
import { LedgerStore } from "../src/ledger.js";
import { ORIGIN, seed, type TestStorage, testApp, testStorage } from "./harness.js";

/**
 * ADR 0006 ledger guarantees on the in-process commit path that replaced the Durable Object:
 * expected-revision check, event replay through project-core, portable checksum and SHA-256
 * verification, schema-version pinning, size caps, exactly-once transaction IDs, and events per
 * revision with full state at the head and every 100th revision.
 */
const now = "2026-10-12T00:00:00.000Z";
const submitter = { userId: "editor-a", kind: "session" as const };
const principal: Principal = { ...submitter, scopes: [], actorType: "human" };
let storage: TestStorage;

function genesis(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({ projectId: randomUUID(), name: "Ledger", createdAt: now, actorId: "a" }),
  );
}

function next(
  source: ProjectLedger,
  id: string,
): { ledger: ProjectLedger; request: CommitRequest } {
  const base = currentSnapshot(source);
  const ledger = commitTransaction(
    source,
    [{ type: "update-project", project: { ...base.state.project, name: `Name ${id}` } }],
    {
      transactionId: id,
      actorId: "editor-a",
      actorType: "human",
      occurredAt: now,
      expectedRevision: base.revision,
    },
  );
  const transaction = ledger.transactions.at(-1);
  if (!transaction) throw new Error("Fixture commit did not create a transaction");
  const resultingState = currentSnapshot(ledger).state;
  return {
    ledger,
    request: {
      originalTransactionId: id,
      transactionId: id,
      baseRevision: base.revision,
      transaction,
      resultingState,
      snapshotChecksum: checksum(resultingState),
    },
  };
}

function history(length: number, prefix = "tx"): ProjectLedger {
  let ledger = genesis();
  for (let index = 1; index <= length; index++) ledger = next(ledger, `${prefix}-${index}`).ledger;
  return ledger;
}

async function create(source: ProjectLedger) {
  const { summary } = await storage.ledger.create(
    "org-a",
    { localProjectId: randomUUID(), name: "Ledger" },
    source,
    submitter,
  );
  return { id: summary.id, orgId: summary.orgId };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

beforeEach(() => {
  storage = testStorage();
  seed(storage.db, {
    users: [{ id: "editor-a" }],
    organizations: [{ id: "org-a" }],
    members: [{ orgId: "org-a", userId: "editor-a", role: "editor" }],
  });
});

describe("expected-revision check and per-project serialization", () => {
  it("accepts exactly one of many concurrent commits against the same head", async () => {
    const source = genesis();
    const project = await create(source);
    const app = testApp(storage, { resolver: { resolve: async () => principal } });
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        app.request(paths.projectCommits(project.id), {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify(next(source, `racer-${index}`).request),
        }),
      ),
    );
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([200, ...Array(11).fill(409)]);
    for (const response of responses.filter(({ status }) => status === 409))
      expect(await response.json()).toMatchObject({
        error: { code: "revision_conflict", details: { currentRevision: 1 } },
      });
    expect(storage.ledger.head(project.id).revision).toBe(1);
    expect(storage.ledger.transactions(project.id, 0, 100).commits).toHaveLength(1);
  });

  it("treats concurrent retries of one transaction as one commit and duplicates", async () => {
    const source = genesis();
    const project = await create(source);
    const { request } = next(source, "retried");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => storage.ledger.commit(project, request, submitter)),
    );
    expect(results.filter(({ wasDuplicate }) => !wasDuplicate)).toEqual([
      { committedRevision: 1, wasDuplicate: false },
    ]);
    expect(results.every(({ committedRevision }) => committedRevision === 1)).toBe(true);
  });

  it("serializes work per project but not across projects", async () => {
    const order: string[] = [];
    const slow = (key: string, label: string, delay: number) =>
      storage.ledger.withProjectLock(key, async () => {
        order.push(`${label}:start`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        order.push(`${label}:end`);
      });
    await Promise.all([slow("p1", "a", 30), slow("p1", "b", 1), slow("p2", "c", 1)]);
    expect(order.indexOf("a:end")).toBeLessThan(order.indexOf("b:start"));
    expect(order.indexOf("c:end")).toBeLessThan(order.indexOf("a:end"));
  });

  it("releases the project lock when a commit fails", async () => {
    const source = genesis();
    const project = await create(source);
    const stale = next(next(source, "elsewhere").ledger, "stale").request;
    expect((await rejection(storage.ledger.commit(project, stale, submitter))).code).toBe(
      "revision_conflict",
    );
    await expect(
      storage.ledger.commit(project, next(source, "after-failure").request, submitter),
    ).resolves.toEqual({ committedRevision: 1, wasDuplicate: false });
  });
});

describe("validation", () => {
  it("replays events and verifies the resulting state and portable checksum", async () => {
    const source = genesis();
    const project = await create(source);
    const { request } = next(source, "verified");
    const wrongState = structuredClone(request);
    wrongState.resultingState.project.name = "Not what the events produce";
    wrongState.snapshotChecksum = checksum(wrongState.resultingState);
    expect((await rejection(storage.ledger.commit(project, wrongState, submitter))).message).toBe(
      "Resulting state does not match event replay",
    );
    const wrongChecksum = { ...request, snapshotChecksum: "fnv1a64:0000000000000000" };
    expect(
      (await rejection(storage.ledger.commit(project, wrongChecksum, submitter))).message,
    ).toBe("Snapshot checksum does not match replayed state");
    expect(storage.ledger.head(project.id).revision).toBe(0);
    await expect(storage.ledger.commit(project, request, submitter)).resolves.toMatchObject({
      committedRevision: 1,
    });
    const head = storage.ledger.head(project.id);
    expect(head.snapshotChecksum).toBe(request.snapshotChecksum);
    expect(head.stateSha256).toBe(sha256(canonicalStringify(request.resultingState)));
  });

  it("pins supported schema versions", async () => {
    const source = genesis();
    const project = await create(source);
    const { request } = next(source, "future");
    const future = structuredClone(request);
    (future.resultingState as { schemaVersion: number }).schemaVersion = 999;
    expect((await rejection(storage.ledger.commit(project, future, submitter))).code).toBe(
      "unsupported_schema_version",
    );
    const unsupported = genesis();
    (unsupported.snapshots[0]?.state as { schemaVersion: number }).schemaVersion = 999;
    expect((await rejection(create(unsupported))).code).toBe("unsupported_schema_version");
  });

  it("caps transaction events and project state", async () => {
    const source = genesis();
    const project = await create(source);
    const { request } = next(source, "oversized");
    const events = structuredClone(request);
    events.transaction.events = [
      { type: "project.updated", padding: "x".repeat(MAX_EVENTS_BYTES) } as never,
    ];
    expect((await rejection(storage.ledger.commit(project, events, submitter))).code).toBe(
      "payload_too_large",
    );
    const state = structuredClone(request);
    state.resultingState.project.description = "x".repeat(MAX_STATE_BYTES);
    expect((await rejection(storage.ledger.commit(project, state, submitter))).code).toBe(
      "payload_too_large",
    );
    expect(storage.ledger.head(project.id).revision).toBe(0);
  });

  it("validates an uploaded history by full replay and stores nothing when it fails", async () => {
    const tampered = history(3);
    const middle = tampered.transactions[1];
    if (!middle) throw new Error("Fixture history is too short");
    middle.events = [];
    expect((await rejection(create(tampered))).message).toBe("Project ledger event replay failed");
    const mismatched = history(2);
    const head = mismatched.snapshots.at(-1);
    if (!head) throw new Error("Fixture history has no head");
    head.state.project.name = "edited after the fact";
    expect((await rejection(create(mismatched))).code).toBe("validation_failed");
    expect(storage.db.prepare("SELECT COUNT(*) AS n FROM project_registry").get()).toEqual({
      n: 0,
    });
    expect(existsSync(join(storage.dataDir, "checkpoints", "org-a"))).toBe(false);
  });
});

describe("storage layout", () => {
  it("keeps events per revision and full state only at the head and every 100th revision", async () => {
    const source = history(205);
    const project = await create(source);
    const columns = storage.db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('ledger_commit')")
      .all()
      .map(({ name }) => name);
    expect(columns).not.toContain("state");
    const checkpoints = storage.db
      .prepare<[string], { revision: number; state_sha256: string; snapshot_checksum: string }>(
        "SELECT revision, state_sha256, snapshot_checksum FROM ledger_checkpoint WHERE project_id=? ORDER BY revision",
      )
      .all(project.id);
    expect(checkpoints.map(({ revision }) => revision)).toEqual([0, 100, 200]);
    for (const checkpoint of checkpoints) {
      const file = storage.files.checkpointPath("org-a", project.id, checkpoint.state_sha256);
      const json = readFileSync(file, "utf8");
      expect(sha256(json)).toBe(checkpoint.state_sha256);
      expect(checksum(JSON.parse(json))).toBe(checkpoint.snapshot_checksum);
    }
    expect(readdirSync(join(storage.dataDir, "checkpoints", "org-a", project.id))).toHaveLength(3);
    expect(storage.ledger.head(project.id)).toMatchObject({
      revision: 205,
      snapshotChecksum: currentSnapshot(source).checksum,
    });
    const page = storage.ledger.transactions(project.id, 199, 2);
    expect(page.headRevision).toBe(205);
    expect(page.commits).toHaveLength(2);
    for (const commit of page.commits) expect(commit).not.toHaveProperty("resultingState");
  });

  it("writes a checkpoint when a live commit reaches a 100-revision boundary", async () => {
    const source = history(99);
    const project = await create(source);
    const { request } = next(source, "tx-100");
    await storage.ledger.commit(project, request, submitter);
    expect(storage.ledger.checkpoint(project)).toMatchObject({
      revision: 100,
      transactionId: "tx-100",
      snapshotChecksum: request.snapshotChecksum,
      state: request.resultingState,
    });
  });

  it("leaves no checkpoint row and keeps the head if the boundary commit cannot be recorded", async () => {
    const source = history(99);
    const project = await create(source);
    storage.db.exec(
      "CREATE TRIGGER reject_checkpoint BEFORE INSERT ON ledger_checkpoint WHEN NEW.revision=100 BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const { request } = next(source, "tx-100");
    await expect(storage.ledger.commit(project, request, submitter)).rejects.toThrow("disk full");
    expect(storage.ledger.head(project.id).revision).toBe(99);
    expect(storage.ledger.checkpoint(project).revision).toBe(0);
    storage.db.exec("DROP TRIGGER reject_checkpoint");
    await expect(storage.ledger.commit(project, request, submitter)).resolves.toEqual({
      committedRevision: 100,
      wasDuplicate: false,
    });
  });

  it("fails closed when a checkpoint file is missing or altered", async () => {
    const source = genesis();
    const project = await create(source);
    const checkpoint = storage.ledger.checkpoint(project);
    const file = storage.files.checkpointPath("org-a", project.id, checkpoint.stateSha256);
    rmSync(file);
    expect(
      (() => {
        try {
          storage.ledger.checkpoint(project);
        } catch (error) {
          return (error as ApiError).code;
        }
      })(),
    ).toBe("internal");
    expect(
      (await rejection(storage.ledger.commit(project, next(source, "x").request, submitter))).code,
    ).toBe("internal");
    storage.files.writeCheckpointSync("org-a", project.id, checkpoint.stateSha256, "{}");
    expect(() => storage.ledger.checkpoint(project)).toThrow(/does not match its SHA-256/);
  });
});

describe("checkpoint-seeded loading (#437, #443)", () => {
  it("loads a portable ledger equal to the client's own without replaying from genesis", async () => {
    const source = history(230);
    const project = await create(source);
    const loaded = storage.ledger.loadLedger(project, { checkpoints: true });
    assertProjectLedgerIntegrity(loaded);
    expect(canonicalStringify(loaded)).toBe(canonicalStringify(source));
    const validation = storage.ledger.loadLedger(project);
    expect(validation.snapshots.map(({ revision }) => revision)).toEqual([0, 230]);
  });

  it("keeps committing past checkpoint boundaries after a restart", async () => {
    let source = history(150);
    const project = await create(source);
    storage.db.close();
    const db = openDatabase(join(storage.dataDir, "rfstudio.sqlite"));
    migrate(db);
    const reopened = new LedgerStore(db, new FileStore(storage.dataDir));
    try {
      for (let index = 151; index <= 201; index++) {
        const change = next(source, `tx-${index}`);
        await expect(reopened.commit(project, change.request, submitter)).resolves.toEqual({
          committedRevision: index,
          wasDuplicate: false,
        });
        source = change.ledger;
      }
      expect(canonicalStringify(reopened.loadLedger(project, { checkpoints: true }))).toBe(
        canonicalStringify(source),
      );
      expect(reopened.checkpoint(project).revision).toBe(200);
    } finally {
      db.close();
    }
  });
});

it("refuses to rewrite recorded history", async () => {
  const project = await create(history(1));
  expect(() =>
    storage.db
      .prepare("UPDATE ledger_commit SET transaction_json='{}' WHERE project_id=?")
      .run(project.id),
  ).toThrow(/rfstudio_ledger_is_append_only/);
  expect(() =>
    storage.db
      .prepare("UPDATE ledger_submission SET user_id='other' WHERE project_id=?")
      .run(project.id),
  ).toThrow(/rfstudio_ledger_is_append_only/);
});
