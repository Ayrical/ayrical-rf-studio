import { randomUUID } from "node:crypto";
import type { OrgRole } from "@ayrical-rf/cloud-api";
import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { beforeEach, describe, expect, it } from "vitest";
import type { RfStudioServer } from "../src/server.js";
import { ORIGIN, seed, testServer } from "./harness.js";

// `/mcp` is the product's one-connector agent surface (#527): a single OAuth connection in
// Claude, Cursor, or Codex must reach every project the user can access, with exactly the
// per-project endpoint's authorization applied on every call.

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

interface ToolDefinition {
  name: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
}
interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ text: string }>;
}

describe("account-wide hosted MCP (/mcp)", () => {
  let server: RfStudioServer;
  let request: (path: string, init?: RequestInit) => Promise<Response>;
  let userId: string;
  let cookie: string;
  let clientId: string;
  let token: string;
  // alpha: caller is editor; beta: caller is viewer; gamma: caller is not a member.
  const org = { alpha: "", beta: "", gamma: "" };
  const project = { alpha: "", beta: "", gamma: "" };

  function seedOrganization(name: string, role: OrgRole | null): string {
    const orgId = randomUUID();
    seed(server.db, {
      organizations: [{ id: orgId, name }],
      members: role === null ? [] : [{ orgId, userId, role }],
    });
    return orgId;
  }

  async function seedProject(orgId: string, name: string): Promise<string> {
    const localProjectId = `local-${randomUUID()}`;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: localProjectId,
        name,
        createdAt: "2026-09-23T00:00:00.000Z",
        actorId: userId,
      }),
    );
    const { summary } = await server.ledger.create(orgId, { localProjectId, name }, ledger, {
      userId,
      kind: "session",
    });
    return summary.id;
  }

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
    const issued = await request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: deviceGrant,
        device_code: device.device_code,
        client_id: clientId,
        resource,
      }),
    });
    expect(issued.status).toBe(200);
    return ((await issued.json()) as { access_token: string }).access_token;
  }

  function post(body: unknown, path = "/mcp") {
    return request(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  async function rpc<T>(method: string, params?: unknown): Promise<T> {
    const response = await post({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(params === undefined ? {} : { params }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result?: T; error?: unknown };
    if (body.result === undefined) throw new Error(`JSON-RPC error: ${JSON.stringify(body.error)}`);
    return body.result;
  }

  const call = (name: string, args: Record<string, unknown> = {}) =>
    rpc<ToolResult>("tools/call", { name, arguments: args });

  const siteWrite = (id: string) => ({
    expected_revision: 0,
    idempotency_key: `account-${id}`,
    reason: "Exercise account-wide routing",
    site: { id, name: id, location: { latitude: 40, longitude: -105 }, tags: [] },
  });

  const head = (projectId: string) => server.ledger.head(projectId);

  beforeEach(async () => {
    server = await testServer();
    request = async (path, init) => server.app.request(`${ORIGIN}${path}`, init);
    const created = await server.auth.api.createUser({
      body: { name: "Account User", email: "account@example.test", password: "password123" },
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
        client_name: "Account MCP test",
        token_endpoint_auth_method: "none",
        grant_types: [deviceGrant],
        application_type: "native",
        scope: "openid mcp.hosted",
      }),
    });
    clientId = ((await registration.json()) as { client_id: string }).client_id;
    org.alpha = seedOrganization("Alpha Org", "editor");
    org.beta = seedOrganization("Beta Org", "viewer");
    org.gamma = seedOrganization("Gamma Org", null);
    project.alpha = await seedProject(org.alpha, "Alpha project");
    project.beta = await seedProject(org.beta, "Beta project");
    project.gamma = await seedProject(org.gamma, "Gamma secret project");
    token = await issueToken(`${ORIGIN}/mcp`);
  });

  // One connector is only useful if a client can discover everything without choosing a
  // project first, and learns from the schema itself that project tools need projectId.
  it("initializes and lists account tools plus every project tool with a required projectId", {
    timeout: 30_000,
  }, async () => {
    const initialized = await rpc<{ instructions: string; capabilities: Record<string, unknown> }>(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "account-test", version: "1" },
      },
    );
    expect(initialized.instructions).toContain("Call list_projects first");
    expect(initialized.instructions).toContain("projectId");
    expect(initialized.instructions).not.toContain("configured path");

    const { tools } = await rpc<{ tools: ToolDefinition[] }>("tools/list");
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(tools.filter((tool) => tool.name === "create_project")).toHaveLength(1);
    expect(byName.get("create_project")?.inputSchema.properties).toHaveProperty("orgId");
    expect(byName.get("list_projects")?.inputSchema.properties ?? {}).toEqual({});
    // Write tools are listed even though this caller cannot write everywhere: enforcement is
    // per call, so the advertised contract does not depend on which project is used.
    for (const name of ["get_project", "list_sites", "create_site", "revert_transaction"]) {
      expect(byName.get(name)?.inputSchema.required).toContain("projectId");
    }
    for (const tool of tools) {
      if (tool.name === "list_projects" || tool.name === "create_project") continue;
      expect(tool.inputSchema.required, tool.name).toContain("projectId");
    }
    // Hosted-unsupported tools stay hidden exactly as on /mcp/:projectId.
    expect(byName.has("add_attachment")).toBe(false);
    expect(byName.has("analyze_terrain_package")).toBe(false);

    const resources = await rpc<{ resources: Array<{ uri: string }> }>("resources/list");
    expect(resources.resources.map(({ uri }) => uri)).toContain("rfstudio://guide/agent");
  });

  // The whole point of projectId routing: each call acts on the named project and no other.
  it("routes reads and writes to the project named by projectId", {
    timeout: 30_000,
  }, async () => {
    const alpha = await call("get_project", { projectId: project.alpha });
    expect(alpha.isError).not.toBe(true);
    expect(alpha.content[0]?.text).toContain("Alpha project");
    const beta = await call("get_project", { projectId: project.beta });
    expect(beta.isError).not.toBe(true);
    expect(beta.content[0]?.text).toContain("Beta project");

    const written = await call("create_site", { projectId: project.alpha, ...siteWrite("site:a") });
    expect(written.isError).not.toBe(true);
    expect(head(project.alpha)).toMatchObject({ revision: 1 });
    expect(head(project.beta)).toMatchObject({ revision: 0 });
    const sites = await call("list_sites", { projectId: project.alpha });
    expect(sites.content[0]?.text).toContain("site:a");
  });

  // An agent must never learn that a project exists in an organization the user is not in.
  it("reports another organization's project exactly like a missing one", {
    timeout: 30_000,
  }, async () => {
    const foreign = await call("get_project", { projectId: project.gamma });
    const missing = await call("get_project", { projectId: "no-such-project" });
    expect(foreign.isError).toBe(true);
    expect(foreign.structuredContent).toMatchObject({ code: "not_found" });
    expect(foreign.content[0]?.text.replace(project.gamma, "<id>")).toBe(
      missing.content[0]?.text.replace("no-such-project", "<id>"),
    );
    expect(foreign.content[0]?.text).not.toContain("Gamma");
    const foreignWrite = await call("create_site", {
      projectId: project.gamma,
      ...siteWrite("site:g"),
    });
    expect(foreignWrite.structuredContent).toMatchObject({ code: "not_found" });
    expect(head(project.gamma)).toMatchObject({ revision: 0 });
  });

  it("requires projectId on project tools and points the agent at list_projects", {
    timeout: 30_000,
  }, async () => {
    const result = await call("get_project");
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ code: "validation_failed" });
    expect(result.content[0]?.text).toContain("list_projects");
  });

  // A refused write must say which requirement is missing so the user can fix it, instead of
  // looking like an unknown tool. Roles are the only write gate: viewer and reviewer read.
  it("denies writes below editor and names the editor requirement", {
    timeout: 30_000,
  }, async () => {
    const viewer = await call("create_site", { projectId: project.beta, ...siteWrite("site:b") });
    expect(viewer.structuredContent).toMatchObject({ code: "authorization_denied" });
    expect(viewer.content[0]?.text).toContain("editor role");
    expect(head(project.beta)).toMatchObject({ revision: 0 });
    // Reads need only membership.
    expect((await call("get_project", { projectId: project.beta })).isError).not.toBe(true);

    server.db
      .prepare("UPDATE member SET role='reviewer' WHERE organization_id=? AND user_id=?")
      .run(org.alpha, userId);
    const reviewer = await call("create_site", {
      projectId: project.alpha,
      ...siteWrite("site:r"),
    });
    expect(reviewer.structuredContent).toMatchObject({ code: "authorization_denied" });
    expect(reviewer.content[0]?.text).toContain("editor role");
    expect(head(project.alpha)).toMatchObject({ revision: 0 });
    expect((await call("get_project", { projectId: project.alpha })).isError).not.toBe(true);
  });

  // list_projects is how the agent finds projectIds; it must cover every organization the
  // user is in, carry an honest write flag, and nothing from organizations they are not in.
  it("lists only the caller's organizations and projects, with role and write access", {
    timeout: 30_000,
  }, async () => {
    const listed = await call("list_projects");
    expect(listed.isError).not.toBe(true);
    const content = listed.structuredContent as {
      organizations: Array<{ orgId: string; role: string; writesAllowed: boolean }>;
      projects: Array<{
        projectId: string;
        orgName: string;
        role: string;
        writesAllowed: boolean;
      }>;
    };
    expect(content.organizations.map(({ orgId }) => orgId).sort()).toEqual(
      [org.alpha, org.beta].sort(),
    );
    expect(content.projects.map(({ projectId }) => projectId).sort()).toEqual(
      [project.alpha, project.beta].sort(),
    );
    expect(content.projects.find(({ projectId }) => projectId === project.alpha)).toMatchObject({
      orgName: "Alpha Org",
      role: "editor",
      writesAllowed: true,
    });
    expect(content.organizations.find(({ orgId }) => orgId === org.beta)).toMatchObject({
      role: "viewer",
      writesAllowed: false,
      restriction: expect.stringContaining("editor role"),
    });
    expect(listed.content[0]?.text).not.toContain("Gamma");

    // An editor's organization carries no restriction, and there is no entitlement flag.
    const alpha = content.organizations.find(({ orgId }) => orgId === org.alpha);
    expect(alpha).toMatchObject({ role: "editor", writesAllowed: true });
    expect(alpha).not.toHaveProperty("restriction");
    for (const organization of content.organizations)
      expect(organization).not.toHaveProperty("hostedMcp");
  });

  // create_project must land in an organization the user chose (never a guess) and produce a
  // project the same tools can immediately use.
  it("creates projects, requiring orgId only when the user has several organizations", {
    timeout: 30_000,
  }, async () => {
    const ambiguous = await call("create_project", { name: "Unplaced" });
    expect(ambiguous.structuredContent).toMatchObject({ code: "validation_failed" });
    expect(ambiguous.content[0]?.text).toContain(org.alpha);
    expect(ambiguous.content[0]?.text).toContain(org.beta);

    const viewer = await call("create_project", { name: "Nope", orgId: org.beta });
    expect(viewer.structuredContent).toMatchObject({ code: "authorization_denied" });
    expect(viewer.content[0]?.text).toContain("editor role");
    const foreign = await call("create_project", { name: "Nope", orgId: org.gamma });
    expect(foreign.structuredContent).toMatchObject({ code: "not_found" });
    const registered = () =>
      server.db.prepare("SELECT COUNT(*) AS n FROM project_registry").get() as { n: number };
    expect(registered()).toEqual({ n: 3 });

    const created = await call("create_project", {
      name: "Tower plan",
      description: "Account-created",
      orgId: org.alpha,
    });
    expect(created.isError).not.toBe(true);
    const createdProject = created.structuredContent as { projectId: string; orgId: string };
    expect(createdProject).toMatchObject({ orgId: org.alpha, currentRevision: 0 });
    expect(head(createdProject.projectId)).toMatchObject({ revision: 0 });
    const read = await call("get_project", { projectId: createdProject.projectId });
    expect(read.content[0]?.text).toContain("Tower plan");

    // With a single membership the organization is unambiguous, so orgId may be omitted.
    server.db.prepare("DELETE FROM member WHERE organization_id=?").run(org.beta);
    const single = await call("create_project", { name: "Solo plan" });
    expect(single.isError).not.toBe(true);
    expect(single.structuredContent).toMatchObject({ orgId: org.alpha, name: "Solo plan" });
  });

  // MCP 2025-06-18 removed batching; accepting a batch would make per-call project
  // authorization ambiguous.
  it("rejects JSON-RPC batches", { timeout: 30_000 }, async () => {
    const response = await post([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32600 }, id: null });
  });

  // `/mcp` is the OAuth resource itself, so an unauthenticated client must be challenged
  // toward the same protected-resource metadata as the per-project endpoint.
  it("challenges unauthenticated requests with the /mcp resource metadata", async () => {
    const response = await request("/mcp", { method: "POST" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
    );
  });
});
