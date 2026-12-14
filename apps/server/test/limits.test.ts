// Regression tests for the PR #548 adversarial review item 4: work one request can make the
// server's single event loop do is bounded by what the route can accept.
import { randomUUID } from "node:crypto";
import { type Principal, paths, projectsResponseSchema } from "@ayrical-rf/cloud-api";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { LedgerStore } from "../src/ledger.js";
import { seed, testApp, testStorage } from "./harness.js";

const NOW = "2026-10-12T00:00:00.000Z";
const MiB = 1024 * 1024;
const editor: Principal = { userId: "editor", kind: "session", scopes: [], actorType: "human" };

function setup() {
  const storage = testStorage();
  seed(storage.db, {
    users: [{ id: "editor" }],
    organizations: [{ id: "org" }],
    members: [{ orgId: "org", userId: "editor", role: "editor" }],
  });
  const app = testApp(storage, { resolver: { resolve: async () => editor } });
  return { storage, app };
}

/** A local ledger with `count` renames; `description` pads each state. */
function history(count: number, description = ""): ProjectLedger {
  let ledger = createProjectLedger(
    createEmptyProject({ projectId: randomUUID(), name: "P", createdAt: NOW, actorId: "editor" }),
  );
  for (let index = 0; index < count; index += 1) {
    const { revision, state } = currentSnapshot(ledger);
    ledger = commitTransaction(
      ledger,
      [
        {
          type: "update-project",
          project: { ...state.project, name: `P${index}`, description: `${description}${index}` },
        },
      ],
      {
        transactionId: randomUUID(),
        actorId: "editor",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: revision,
      },
    );
  }
  return ledger;
}

function post(body: string): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body,
  };
}

describe("request body limits", () => {
  it("reads at most 1 MiB on routes that accept small documents", async () => {
    const { app } = setup();
    const response = await app.request(
      paths.organizationInvitations("org"),
      post(JSON.stringify({ email: "a@example.com", role: "viewer", pad: "x".repeat(MiB) })),
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "payload_too_large" } });
  });

  it("lets a commit carry more than the small-document limit, and no more than its caps", async () => {
    const { app } = setup();
    const created = await app.request(
      paths.organizationProjects("org"),
      post(JSON.stringify({ localProjectId: randomUUID(), name: "P", ledger: history(0) })),
    );
    const { id } = (await created.json()) as { id: string };
    const commit = (bytes: number) =>
      app.request(paths.projectCommits(id), post(JSON.stringify({ pad: "x".repeat(bytes) })));
    // Past the default limit the body is read and validated (400), not refused by size.
    expect((await commit(2 * MiB)).status).toBe(400);
    expect((await commit(62 * MiB)).status).toBe(413);
  });

  it("lets a hosted MCP call carry a maximal import after JSON escaping, and no more", async () => {
    const { app } = setup();
    const mcp = (bytes: number) =>
      app.request("/mcp", post(JSON.stringify({ pad: "x".repeat(bytes) })));
    // Within the limit the request reaches MCP authentication; past it the size is refused.
    expect((await mcp(60 * MiB)).status).toBe(401);
    expect((await mcp(62 * MiB)).status).toBe(413);
  });
});

describe("project listing", () => {
  it("lists projects and scenarios from the registry index without reading head state", async () => {
    const { app, storage } = setup();
    const created = await app.request(
      paths.organizationProjects("org"),
      post(JSON.stringify({ localProjectId: randomUUID(), name: "P", ledger: history(3) })),
    );
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    // Head state that cannot be parsed proves the listing never parses it.
    storage.db.prepare("UPDATE ledger_head SET state='not json' WHERE project_id=?").run(id);
    const listed = await app.request(paths.organizationProjects("org"));
    expect(listed.status).toBe(200);
    const { projects } = projectsResponseSchema.parse(await listed.json());
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id, currentRevision: 3 });
    expect(projects[0]?.scenarios).toEqual([
      { externalId: "baseline", name: "Baseline", state: "draft", headRevision: 3 },
    ]);
    const single = await app.request(paths.project(id));
    expect(single.status).toBe(200);
    const scenarios = await app.request(paths.projectScenarios(id));
    expect(await scenarios.json()).toEqual({ scenarios: projects[0]?.scenarios });
  });
});

describe("pull pages", () => {
  it("end at a byte budget as well as a count, and always carry at least one commit", async () => {
    const { storage } = setup();
    const source = history(6, "d".repeat(4096));
    const ledger = new LedgerStore(storage.db, storage.files, {
      importTransactions: 100,
      importReplayBytes: 1024 * MiB,
      pullBytes: 20_000,
    });
    const { summary } = await ledger.create(
      "org",
      { localProjectId: randomUUID(), name: "P" },
      source,
      { userId: "editor", kind: "session" },
    );
    const sizes = (
      storage.db
        .prepare(
          "SELECT length(transaction_json) AS n FROM ledger_commit WHERE project_id=? ORDER BY revision",
        )
        .all(summary.id) as Array<{ n: number }>
    ).map(({ n }) => n);
    // Commits differ in size (later ones carry the previous description too), so count how many
    // fit the budget in revision order.
    let perPage = 0;
    for (let total = 0; perPage < sizes.length; perPage += 1) {
      total += sizes[perPage] ?? 0;
      if (total > 20_000) break;
    }
    expect(perPage).toBeGreaterThanOrEqual(1);
    expect(perPage).toBeLessThan(6);
    const page = ledger.transactions(summary.id, 0, 200);
    expect(page.commits).toHaveLength(perPage);
    expect(page.headRevision).toBe(6);
    // One commit larger than the whole budget still makes progress.
    const tight = new LedgerStore(storage.db, storage.files, {
      importTransactions: 100,
      importReplayBytes: 1024 * MiB,
      pullBytes: 1,
    });
    expect(
      tight.transactions(summary.id, 2, 200).commits.map((c) => c.transaction.committedRevision),
    ).toEqual([3]);
  });
});

describe("import bounds", () => {
  const owner = { userId: "editor", kind: "session" as const };

  it("refuses a history with too many transactions before replaying it", async () => {
    const { storage } = setup();
    const ledger = new LedgerStore(storage.db, storage.files, {
      importTransactions: 5,
      importReplayBytes: 1024 * MiB,
      pullBytes: MiB,
    });
    await expect(
      ledger.create("org", { localProjectId: randomUUID(), name: "P" }, history(6), owner),
    ).rejects.toMatchObject({ code: "payload_too_large" });
    expect(storage.db.prepare("SELECT COUNT(*) AS n FROM project_registry").get()).toEqual({
      n: 0,
    });
  });

  it("refuses a history whose replay exceeds the state budget", async () => {
    const { storage } = setup();
    const ledger = new LedgerStore(storage.db, storage.files, {
      importTransactions: 100,
      importReplayBytes: 64 * 1024,
      pullBytes: MiB,
    });
    await expect(
      ledger.create(
        "org",
        { localProjectId: randomUUID(), name: "P" },
        history(10, "d".repeat(16 * 1024)),
        owner,
      ),
    ).rejects.toMatchObject({ code: "payload_too_large" });
  });

  it("yields to other work between replayed transactions", async () => {
    const { storage } = setup();
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 0);
    try {
      await storage.ledger.create(
        "org",
        { localProjectId: randomUUID(), name: "P" },
        history(150),
        owner,
      );
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(0);
  });
});
