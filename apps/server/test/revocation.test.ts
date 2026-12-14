// Regression tests for the PR #548 adversarial review item 3: a ban, an administrator's
// set-password or revoke-sessions must end CLI and MCP access, including the refresh grant.
import { cloudApiResource, paths } from "@ayrical-rf/cloud-api";
import { beforeEach, describe, expect, it } from "vitest";
import { mcpResourceUrl } from "../src/auth.js";
import { ORIGIN, testServer } from "./harness.js";

type Server = Awaited<ReturnType<typeof testServer>>;
const BOOTSTRAP = "bootstrap-token-0123456789";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

let server: Server;
let admin: string;
let member: string;
let memberId: string;
let clientId: string;

function request(path: string, init?: RequestInit) {
  return server.fetch(new Request(`${ORIGIN}${path}`, init));
}
function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  };
}
function form(body: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  };
}
async function signIn(email: string, password: string): Promise<string> {
  const response = await request("/api/auth/sign-in/email", json({ email, password }));
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}

/** A device-flow login, as `rfstudio login` performs it, for one resource. */
async function deviceLogin(resource: string) {
  const code = await request(
    "/api/auth/device/code",
    form({ client_id: clientId, scope: "openid mcp.hosted offline_access", resource }),
  );
  const device = (await code.json()) as { device_code: string; user_code: string };
  await request(`/api/auth/device?user_code=${device.user_code}`, { headers: { cookie: member } });
  const approved = await request(
    "/api/auth/device/approve",
    json({ userCode: device.user_code }, { cookie: member }),
  );
  expect(approved.status).toBe(200);
  const token = await request(
    "/api/auth/oauth2/token",
    form({
      grant_type: DEVICE_GRANT,
      device_code: device.device_code,
      client_id: clientId,
      resource,
    }),
  );
  expect(token.status).toBe(200);
  const body = (await token.json()) as { access_token: string; refresh_token?: string };
  expect(body.refresh_token).toBeTruthy();
  return { access: body.access_token, refresh: body.refresh_token ?? "", resource };
}

function refresh(login: { refresh: string; resource: string }) {
  return request(
    "/api/auth/oauth2/token",
    form({
      grant_type: "refresh_token",
      refresh_token: login.refresh,
      client_id: clientId,
      resource: login.resource,
    }),
  );
}
function apiMe(access: string) {
  return request(paths.me, { headers: { authorization: `Bearer ${access}` } });
}
function mcpList(access: string) {
  return request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${access}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

beforeEach(async () => {
  server = await testServer({ bootstrapToken: BOOTSTRAP });
  const boot = await request(
    paths.bootstrap,
    json({
      token: BOOTSTRAP,
      email: "admin@example.com",
      name: "Admin",
      password: "admin-password-1",
      organization: { name: "Org", slug: "org" },
    }),
  );
  expect(boot.status).toBe(201);
  admin = await signIn("admin@example.com", "admin-password-1");
  memberId = (
    await server.auth.api.createUser({
      body: { email: "member@example.com", name: "Member", password: "member-password-1" },
    })
  ).user.id;
  member = await signIn("member@example.com", "member-password-1");
  const registration = await request(
    "/api/auth/oauth2/register",
    json({
      client_name: "Revocation test CLI",
      token_endpoint_auth_method: "none",
      grant_types: [DEVICE_GRANT, "refresh_token"],
      application_type: "native",
      scope: "openid mcp.hosted offline_access",
    }),
  );
  clientId = ((await registration.json()) as { client_id: string }).client_id;
});

async function expectDelegatedAccess(allowed: boolean, api: string, mcp: string) {
  expect((await apiMe(api)).status).toBe(allowed ? 200 : 401);
  expect((await mcpList(mcp)).status).toBe(allowed ? 200 : 401);
}

describe("revoking delegated access (review item 3)", () => {
  for (const [action, path, body] of [
    ["a ban", "/api/auth/admin/ban-user", { banReason: "test" }],
    [
      "an administrator's set-password",
      "/api/auth/admin/set-user-password",
      { newPassword: "replaced-password-2" },
    ],
    ["revoking all sessions", "/api/auth/admin/revoke-user-sessions", {}],
  ] as const) {
    it(`${action} ends CLI and MCP bearer access and the refresh grant`, async () => {
      const cli = await deviceLogin(cloudApiResource(ORIGIN));
      const agent = await deviceLogin(mcpResourceUrl(ORIGIN));
      await expectDelegatedAccess(true, cli.access, agent.access);

      const done = await request(path, json({ userId: memberId, ...body }, { cookie: admin }));
      expect(done.status).toBe(200);

      await expectDelegatedAccess(false, cli.access, agent.access);
      for (const login of [cli, agent]) {
        const refreshed = await refresh(login);
        expect(refreshed.status).not.toBe(200);
      }
      const remaining = (table: string) =>
        server.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id=?`).get(memberId);
      expect(remaining("oauth_refresh_token")).toEqual({ n: 0 });
      expect(remaining("oauth_consent")).toEqual({ n: 0 });
    });
  }

  it("refuses bearers of a deleted user", async () => {
    const cli = await deviceLogin(cloudApiResource(ORIGIN));
    const agent = await deviceLogin(mcpResourceUrl(ORIGIN));
    server.db.prepare("DELETE FROM user WHERE id=?").run(memberId);
    await expectDelegatedAccess(false, cli.access, agent.access);
  });

  it("revokes when a password is set on an account that had no credential row", async () => {
    const cli = await deviceLogin(cloudApiResource(ORIGIN));
    const agent = await deviceLogin(mcpResourceUrl(ORIGIN));
    // Better Auth then creates the credential row instead of updating it.
    server.db
      .prepare("DELETE FROM account WHERE user_id=? AND provider_id='credential'")
      .run(memberId);
    const done = await request(
      "/api/auth/admin/set-user-password",
      json({ userId: memberId, newPassword: "first-password-9" }, { cookie: admin }),
    );
    expect(done.status).toBe(200);
    expect(
      server.db
        .prepare("SELECT COUNT(*) AS n FROM account WHERE user_id=? AND provider_id='credential'")
        .get(memberId),
    ).toEqual({ n: 1 });
    await expectDelegatedAccess(false, cli.access, agent.access);
    expect((await refresh(cli)).status).not.toBe(200);
  });

  it("signs a user's other sessions out when they change their own password", async () => {
    const other = await signIn("member@example.com", "member-password-1");
    const session = (cookie: string) => request("/api/auth/get-session", { headers: { cookie } });
    expect(await (await session(other)).json()).not.toBeNull();
    const changed = await request(
      "/api/auth/change-password",
      json(
        {
          currentPassword: "member-password-1",
          newPassword: "changed-password-2",
          revokeOtherSessions: false,
        },
        { cookie: member },
      ),
    );
    expect(changed.status).toBe(200);
    expect(await (await session(other)).json()).toBeNull();
  });

  it("issues working tokens again after a password change", async () => {
    await request(
      "/api/auth/admin/set-user-password",
      json({ userId: memberId, newPassword: "replaced-password-2" }, { cookie: admin }),
    );
    // Revocation has one-second resolution, like a JWT `iat`.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    member = await signIn("member@example.com", "replaced-password-2");
    const cli = await deviceLogin(cloudApiResource(ORIGIN));
    const agent = await deviceLogin(mcpResourceUrl(ORIGIN));
    await expectDelegatedAccess(true, cli.access, agent.access);
    expect((await refresh(cli)).status).toBe(200);
  });
});
