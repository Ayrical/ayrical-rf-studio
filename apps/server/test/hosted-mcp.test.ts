import { randomUUID } from "node:crypto";
import { type CommitRequest, cloudApiResource } from "@ayrical-rf/cloud-api";
import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RfStudioServer } from "../src/server.js";
import { ORIGIN, seed, testServer } from "./harness.js";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const fixtureTime = "2026-08-28T00:00:00.000Z";

function hostedLedger(actorId: string): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "hosted-local",
      name: "Hosted",
      createdAt: fixtureTime,
      actorId,
    }),
  );
}

/** One project rename on top of `source`, as the commit request a trusted client would send. */
function renameCommit(
  source: ProjectLedger,
  actorId: string,
  transactionId: string,
): { ledger: ProjectLedger; request: CommitRequest } {
  const revision = currentSnapshot(source).revision;
  const next = commitTransaction(
    source,
    [
      {
        type: "update-project",
        project: {
          ...currentSnapshot(source).state.project,
          name: `Hosted r${revision + 1}`,
          updatedAt: fixtureTime,
        },
      },
    ],
    {
      transactionId,
      actorId,
      actorType: "human",
      occurredAt: fixtureTime,
      expectedRevision: revision,
    },
  );
  const transaction = next.transactions.at(-1);
  if (!transaction) throw new Error("Fixture commit produced no transaction");
  const resultingState = currentSnapshot(next).state;
  return {
    ledger: next,
    request: {
      originalTransactionId: transaction.id,
      transactionId: transaction.id,
      baseRevision: revision,
      transaction,
      resultingState,
      snapshotChecksum: checksum(resultingState),
    },
  };
}

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown> };

describe("hosted MCP server session", () => {
  let server: RfStudioServer;
  let request: (path: string, init?: RequestInit) => Promise<Response>;
  let cookie: string;
  let clientId: string;
  let userId: string;
  let orgId: string;
  let projectId: string;

  beforeEach(async () => {
    server = await testServer();
    request = async (path, init) => server.app.request(`${ORIGIN}${path}`, init);
    const created = await server.auth.api.createUser({
      body: { name: "Hosted User", email: "hosted@example.test", password: "password123" },
    });
    userId = created.user.id;
    const signIn = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: created.user.email, password: "password123" }),
    });
    cookie = signIn.headers.get("set-cookie") ?? "";
    const registration = await request("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Hosted MCP test",
        token_endpoint_auth_method: "none",
        grant_types: [deviceGrant],
        application_type: "native",
        scope: "openid mcp.hosted",
      }),
    });
    clientId = ((await registration.json()) as { client_id: string }).client_id;

    orgId = randomUUID();
    seed(server.db, {
      organizations: [{ id: orgId, name: "Hosted Org" }],
      members: [{ orgId, userId, role: "editor" }],
    });
    const { summary } = await server.ledger.create(
      orgId,
      { localProjectId: "hosted-local", name: "Hosted" },
      hostedLedger(userId),
      { userId, kind: "session" },
    );
    projectId = summary.id;
  });

  async function issueToken(resource: string): Promise<string> {
    const code = await request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, scope: "openid mcp.hosted", resource }),
    });
    const device = (await code.json()) as { device_code: string; user_code: string };
    await request(`/api/auth/device?user_code=${device.user_code}`, { headers: { cookie } });
    await request("/api/auth/device/approve", {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ userCode: device.user_code }),
    });
    const token = await request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: deviceGrant,
        device_code: device.device_code,
        client_id: clientId,
        resource,
      }),
    });
    expect(token.status).toBe(200);
    return ((await token.json()) as { access_token: string }).access_token;
  }

  async function rpc(token: string, id: number, method: string, params?: unknown) {
    return request(`/mcp/${projectId}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      }),
    });
  }

  async function toolResult(response: Response): Promise<ToolResult> {
    return ((await response.json()) as { result: ToolResult }).result;
  }

  async function toolNames(token: string, id: number): Promise<string[]> {
    const response = await rpc(token, id, "tools/list");
    expect(response.status).toBe(200);
    return (
      (await response.json()) as { result: { tools: Array<{ name: string }> } }
    ).result.tools.map(({ name }) => name);
  }

  const indexedRevision = () =>
    server.db
      .prepare<[string], { current_revision: number }>(
        "SELECT current_revision FROM project_registry WHERE id=?",
      )
      .get(projectId);

  it("serves the protected-resource metadata named by the authentication challenge", async () => {
    const unauthorized = await request(`/mcp/${projectId}`, { method: "POST" });
    expect(unauthorized.status).toBe(401);
    const header = unauthorized.headers.get("www-authenticate") ?? "";
    const metadataUrl = /resource_metadata="([^"]+)"/u.exec(header)?.[1];
    expect(metadataUrl).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    const metadata = await request(new URL(metadataUrl ?? ORIGIN).pathname);
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("content-type")).toContain("application/json");
    expect(await metadata.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [`${ORIGIN}/api/auth`],
      bearer_methods_supported: ["header"],
    });
  });

  // The project index is written in the commit's own SQLite transaction, so it can never lag
  // the ledger; a real MCP idempotent retry must replay without touching receipts or history.
  it("keeps the project index at the head across a real MCP idempotent retry", async () => {
    const token = await issueToken(`${ORIGIN}/mcp`);
    const input = {
      name: "create_site",
      arguments: {
        expected_revision: 0,
        idempotency_key: "retry-index",
        reason: "Retry an accepted hosted commit",
        site: {
          id: "site:retry",
          name: "Retry site",
          location: { latitude: 40, longitude: -105 },
          tags: [],
        },
      },
    };
    const first = await toolResult(await rpc(token, 1, "tools/call", input));
    expect(first.isError).not.toBe(true);
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 1 });
    expect(indexedRevision()).toEqual({ current_revision: 1 });
    const receipt = server.ledger.submission(projectId, 1);
    const history = JSON.stringify(server.ledger.transactions(projectId, 0, 100));

    const retried = await toolResult(await rpc(token, 2, "tools/call", input));
    expect(retried.isError).not.toBe(true);
    expect(JSON.stringify(retried)).toContain('"idempotent_replay":true');
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 1 });
    expect(indexedRevision()).toEqual({ current_revision: 1 });
    expect(server.ledger.submission(projectId, 1)).toEqual(receipt);
    expect(JSON.stringify(server.ledger.transactions(projectId, 0, 100))).toBe(history);

    const altered = structuredClone(input);
    altered.arguments.site.name = "Altered retry";
    const refused = await toolResult(await rpc(token, 3, "tools/call", altered));
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(server.ledger.transactions(projectId, 0, 100))).toBe(history);
    expect(indexedRevision()).toEqual({ current_revision: 1 });
  });

  // Roles replace seats and entitlements: viewer and reviewer read, editor and above write.
  it.each([
    "reviewer",
    "viewer",
  ])("gives a %s a read-only planner server and refuses its writes", async (role) => {
    const token = await issueToken(`${ORIGIN}/mcp`);
    server.db.prepare("UPDATE member SET role=? WHERE user_id=?").run(role, userId);
    const tools = await toolNames(token, 1);
    expect(tools).toContain("get_project");
    expect(tools).not.toContain("create_site");
    const write = await rpc(token, 2, "tools/call", { name: "create_site", arguments: {} });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ error: { code: "forbidden" } });
    const read = await rpc(token, 3, "tools/call", { name: "get_project", arguments: {} });
    expect(read.status).toBe(200);
    expect((await toolResult(read)).isError).not.toBe(true);
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 0 });
  });

  it("authenticates, reads, writes through the ledger, and denies confused or revoked access", async () => {
    const token = await issueToken(`${ORIGIN}/mcp`);
    const response = await rpc(token, 1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "server-test", version: "1" },
    });
    expect(response.status).toBe(200);

    const tools = await toolNames(token, 2);
    expect(tools).toContain("get_project");
    expect(tools).toContain("create_site");
    expect(tools).not.toContain("analyze_terrain_package");
    expect(tools).not.toContain("list_datasets");
    expect(tools).not.toContain("add_attachment");
    expect(tools).not.toContain("get_attachment");
    expect(tools).toContain("list_attachments");

    const read = await rpc(token, 3, "tools/call", { name: "get_project", arguments: {} });
    expect((await toolResult(read)).isError).not.toBe(true);
    const write = await rpc(token, 4, "tools/call", {
      name: "create_site",
      arguments: {
        expected_revision: 0,
        idempotency_key: "hosted-site-1",
        reason: "Exercise hosted commit",
        site: {
          id: "site:hosted",
          name: "Hosted site",
          location: { latitude: 40, longitude: -105 },
          tags: [],
        },
      },
    });
    expect((await toolResult(write)).isError).not.toBe(true);
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 1 });
    // These access tokens carry client_id but no device_id, so the verified principal is oauth.
    expect(server.ledger.submission(projectId, 1)).toMatchObject({
      status: "attributed",
      operation: "commit",
      submittedBy: { userId, kind: "oauth", clientId },
      submittedAt: expect.any(String),
    });
    expect(server.ledger.transactions(projectId, 0, 10)).toMatchObject({
      commits: [{}],
      headRevision: 1,
    });
    expect(indexedRevision()).toEqual({ current_revision: 1 });

    server.db.prepare("DELETE FROM member WHERE user_id=?").run(userId);
    const revoked = await rpc(token, 5, "tools/list");
    expect(revoked.status).toBe(403);

    const apiToken = await issueToken(cloudApiResource(ORIGIN));
    const confused = await rpc(apiToken, 6, "tools/list");
    expect(confused.status).toBe(401);
    expect(confused.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  // A commit that lands between the tool's load and its save must reach the agent as the
  // structured revision conflict, not an internal error.
  it("maps a ledger revision conflict to the MCP revision_conflict tool error", async () => {
    const token = await issueToken(`${ORIGIN}/mcp`);
    const project = { id: projectId, orgId };
    const stale = server.ledger.loadLedger(project, { checkpoints: true });
    const concurrent = renameCommit(stale, userId, "tx-concurrent");
    await server.ledger.commit(project, concurrent.request, { userId, kind: "session" });
    const load = vi.spyOn(server.ledger, "loadLedger").mockReturnValueOnce(stale);

    const raced = await toolResult(
      await rpc(token, 1, "tools/call", {
        name: "create_site",
        arguments: {
          expected_revision: 0,
          idempotency_key: "raced-site",
          reason: "Lose a race with another writer",
          site: {
            id: "site:raced",
            name: "Raced site",
            location: { latitude: 40, longitude: -105 },
            tags: [],
          },
        },
      }),
    );
    expect(raced.isError).toBe(true);
    expect(raced.structuredContent).toMatchObject({
      code: "revision_conflict",
      retryable: true,
      current_revision: 1,
      // The ledger's refusal at save time, not the tool's pre-write revision check.
      message: expect.stringContaining("Project revision has changed"),
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 1 });
    expect(indexedRevision()).toEqual({ current_revision: 1 });
    load.mockRestore();
  });

  // Regression for the #420 review blocker: a checkpoint-based synthetic ledger base violated
  // project-core's head-integrity invariants, so every hosted request against a project at
  // revision >= PROJECT_CHECKPOINT_INTERVAL (100) hard-failed while every sub-100 fixture
  // passed. This fixture crosses the boundary; reads and writes must keep working through the
  // checkpoint-seeded loader (#443).
  it("serves reads and writes for a project beyond the checkpoint interval", {
    timeout: 60_000,
  }, async () => {
    const token = await issueToken(`${ORIGIN}/mcp`);
    const project = { id: projectId, orgId };
    let source = hostedLedger(userId);
    for (let revision = 0; revision < 105; revision += 1) {
      const next = renameCommit(source, userId, `tx-deep-${revision + 1}`);
      source = next.ledger;
      expect(
        await server.ledger.commit(project, next.request, { userId, kind: "session" }),
      ).toEqual({ committedRevision: revision + 1, wasDuplicate: false });
    }
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 105 });

    const read = await rpc(token, 20, "tools/call", { name: "get_project", arguments: {} });
    expect(read.status).toBe(200);
    expect((await toolResult(read)).isError).not.toBe(true);
    const write = await rpc(token, 21, "tools/call", {
      name: "create_site",
      arguments: {
        expected_revision: 105,
        idempotency_key: "hosted-deep-site",
        reason: "Write beyond the checkpoint interval",
        site: {
          id: "site:deep",
          name: "Deep history site",
          location: { latitude: 41, longitude: -104 },
          tags: [],
        },
      },
    });
    expect(write.status).toBe(200);
    expect((await toolResult(write)).isError).not.toBe(true);
    expect(server.ledger.head(projectId)).toMatchObject({ revision: 106 });
    expect(indexedRevision()).toEqual({ current_revision: 106 });
  });
});
