import {
  accountResponseSchema,
  apiErrorEnvelopeSchema,
  instanceResponseSchema,
  invitationResponseSchema,
  meResponseSchema,
  type Principal,
  paths,
} from "@ayrical-rf/cloud-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import type { Assets } from "../src/assets.js";
import { ORIGIN, seed, type TestStorage, testApp, testServer, testStorage } from "./harness.js";

const TOKEN = "bootstrap-token-0123456789";
const OWNER_PASSWORD = "owner-password-123";
type Server = Awaited<ReturnType<typeof testServer>>;

/**
 * Better Auth seeds OAuth resources during its asynchronous initialization. Wait for it so a test
 * that never touches auth does not leave a write running after its database is closed.
 */
async function startServer(options?: Parameters<typeof testServer>[0]): Promise<Server> {
  const server = await testServer(options);
  await server.auth.$context;
  return server;
}

const principal: Principal = {
  userId: "admin",
  kind: "session",
  scopes: [],
  actorType: "human",
};
let storage: TestStorage;
const app = (overrides: Parameters<typeof testApp>[1] = {}) =>
  testApp(storage, { resolver: { resolve: async () => principal }, ...overrides });

function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}
function call(server: Server, path: string, init?: RequestInit) {
  return server.fetch(new Request(`${ORIGIN}${path}`, init));
}
function sessionCookie(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}
async function signIn(server: Server, email: string, password: string) {
  const response = await call(
    server,
    "/api/auth/sign-in/email",
    post({ email, password }, { origin: ORIGIN }),
  );
  expect(response.status).toBe(200);
  return sessionCookie(response);
}
function count(server: Server, table: string): number {
  return (server.db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number })
    .count;
}
const bootstrapBody = (overrides: Record<string, unknown> = {}) => ({
  token: TOKEN,
  email: "Owner@Example.com",
  name: "Owner",
  password: OWNER_PASSWORD,
  organization: { name: "First network", slug: "first-network" },
  ...overrides,
});
async function bootstrapped() {
  const server = await startServer({ bootstrapToken: TOKEN });
  const response = await call(server, paths.bootstrap, post(bootstrapBody()));
  expect(response.status).toBe(201);
  const account = accountResponseSchema.parse(await response.json());
  const cookie = await signIn(server, "owner@example.com", OWNER_PASSWORD);
  return { server, account, cookie, orgId: account.organization.id };
}

beforeEach(() => {
  storage = testStorage();
  seed(storage.db, {
    users: [{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }],
  });
});
afterEach(() => vi.restoreAllMocks());

describe("server routes", () => {
  it("returns /me in the shared contract shape", async () => {
    seed(storage.db, {
      organizations: [{ id: "org", name: "Org", slug: "org" }],
      members: [{ orgId: "org", userId: "admin", role: "admin" }],
    });
    const response = await app().request(paths.me);
    expect(response.status).toBe(200);
    // The contract schema is strict: an entitlement or capability field would fail to parse.
    expect(meResponseSchema.parse(await response.json())).toEqual({
      user: { id: "admin", email: "admin@example.com", name: "Admin" },
      organizations: [{ id: "org", name: "Org", slug: "org", role: "admin" }],
    });
  });

  it("returns validation errors in the standard envelope", async () => {
    seed(storage.db, {
      organizations: [{ id: "org" }],
      members: [{ orgId: "org", userId: "admin", role: "owner" }],
    });
    for (const [path, body] of [
      [paths.organizationInvitations("org"), "{}"],
      [paths.organizationInvitations("org"), "not json"],
      [paths.bootstrap, JSON.stringify({ token: TOKEN })],
      [paths.invitationSignUp("missing"), JSON.stringify({ name: "", password: "short" })],
    ] as const) {
      const response = await app().request(path, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(400);
      expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe(
        "validation_failed",
      );
    }
  });

  it("maps unexpected failures to a generic internal error", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingRepository = {
      me: async () => {
        throw new Error("sensitive database detail");
      },
    };
    const response = await app({ repository: failingRepository as never }).request(paths.me);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("sensitive database detail");
    expect(apiErrorEnvelopeSchema.parse(JSON.parse(text)).error).toEqual({
      code: "internal",
      message: "The request could not be completed",
    });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("preserves HTML bytes and cache directives while prohibiting edge beacon injection", async () => {
    for (const [cacheControl, expected] of [
      [undefined, "no-transform"],
      ["public, max-age=60", "public, max-age=60, no-transform"],
      ["private, no-store", "private, no-store, no-transform"],
      ["public, no-transform", "public, no-transform"],
      ["public, NO-TRANSFORM", "public, NO-TRANSFORM"],
    ] as const) {
      const html = "<!doctype html><title>Reviewed bytes</title>";
      const assets: Assets = async (request) =>
        new Response(html, {
          headers: {
            "content-type": new URL(request.url).pathname.endsWith(".js")
              ? "text/javascript"
              : "text/html; charset=utf-8",
            ...(cacheControl ? { "cache-control": cacheControl } : {}),
          },
        });
      const server = app({ assets });
      for (const path of ["/", "/app/projects/project-1"]) {
        const response = await server.request(path, {
          headers: {
            accept: "text/html",
            "accept-encoding": "identity",
            "user-agent": "RfStudio-Qualification/1.0",
          },
        });
        expect(await response.text()).toBe(html);
        expect(response.headers.get("cache-control")).toBe(expected);
        const head = await server.request(path, { method: "HEAD" });
        expect(head.headers.get("cache-control")).toBe(expected);
        expect(await head.text()).toBe("");
      }
      const script = await server.request("/assets/app.js");
      expect(script.headers.get("cache-control")).toBe(cacheControl ?? null);
      const api = await server.request("/api/unknown");
      expect(api.headers.get("cache-control")).toBeNull();
    }
  });

  /**
   * The web client is only reachable through the fallback. The split matters in both directions:
   * a deep link must reach the SPA, and an unknown API path must stay a machine-readable error
   * rather than becoming an HTML page a client would try to parse as JSON (#433).
   */
  it("falls back to the web client for navigations and keeps API 404s machine-readable", async () => {
    const assets = vi.fn<Assets>(
      async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
    );
    const server = app({ assets });

    const deepLink = await server.request("/app/projects/project-1");
    expect(deepLink.status).toBe(200);
    expect(deepLink.headers.get("content-type")).toContain("text/html");
    expect(assets).toHaveBeenCalledTimes(1);

    for (const [path, method] of [
      [`${paths.me}/unknown`, "GET"],
      ["/api/v2/x", "GET"],
      ["/api", "GET"],
      ["/api/v2/x", "HEAD"],
      ["/mcp/unknown/extra", "GET"],
      ["/.well-known/unknown", "GET"],
      ["/.well-known", "GET"],
      ["/app", "POST"],
    ] as const) {
      const response = await server.request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      if (method !== "HEAD")
        expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe("not_found");
    }
    expect(assets).toHaveBeenCalledTimes(1);
  });
});

describe("instance discovery", () => {
  it("identifies the server without authentication", async () => {
    const server = await startServer();
    const response = await call(server, paths.instance);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({
      kind: "rfstudio-server",
      apiVersion: "v1",
      version: packageJson.version,
    });
    expect(instanceResponseSchema.parse(body)).toEqual(body);
  });
});

describe("owner bootstrap", () => {
  it("creates a verified instance admin, credential, organization and ownership that can sign in", async () => {
    const { server, account, cookie } = await bootstrapped();
    expect(account).toMatchObject({
      user: { email: "owner@example.com", name: "Owner" },
      organization: { name: "First network", slug: "first-network" },
    });
    const session = await server.auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user).toMatchObject({
      id: account.user.id,
      email: "owner@example.com",
      emailVerified: true,
      role: "admin",
    });
    const me = await call(server, paths.me, { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(meResponseSchema.parse(await me.json())).toEqual({
      user: account.user,
      organizations: [{ ...account.organization, role: "owner" }],
    });
    expect(server.db.prepare("SELECT key, user_id FROM bootstrap_state").all()).toEqual([
      { key: "owner", user_id: account.user.id },
    ]);
    // The bootstrapped password is the credential; a wrong one is refused.
    const wrong = await call(
      server,
      "/api/auth/sign-in/email",
      post({ email: "owner@example.com", password: "wrong-password-1" }, { origin: ORIGIN }),
    );
    expect(wrong.status).toBe(401);
  });

  it("refuses a wrong token, a server without a token, and a second bootstrap", async () => {
    const unconfigured = await startServer();
    for (const token of [TOKEN, "", "anything-at-all-here"]) {
      const response = await call(unconfigured, paths.bootstrap, post(bootstrapBody({ token })));
      expect(response.status).toBe(token === "" ? 400 : 403);
    }
    expect(count(unconfigured, "user")).toBe(0);

    const server = await startServer({ bootstrapToken: TOKEN });
    for (const token of [`${TOKEN}x`, TOKEN.slice(0, -1), TOKEN.toUpperCase()]) {
      const response = await call(server, paths.bootstrap, post(bootstrapBody({ token })));
      expect(response.status).toBe(403);
      expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe("forbidden");
    }
    expect(count(server, "user")).toBe(0);
    expect((await call(server, paths.bootstrap, post(bootstrapBody()))).status).toBe(201);
    const again = await call(
      server,
      paths.bootstrap,
      post(
        bootstrapBody({
          email: "second@example.com",
          organization: { name: "Second", slug: "second" },
        }),
      ),
    );
    expect(again.status).toBe(409);
    expect(apiErrorEnvelopeSchema.parse(await again.json()).error.code).toBe("conflict");
    expect(
      (await call(server, paths.bootstrap, post(bootstrapBody({ token: "wrong" })))).status,
    ).toBe(403);
    expect(count(server, "user")).toBe(1);
    expect(count(server, "organization")).toBe(1);
  });

  it("rolls back every row, including the claim, when bootstrap fails after claiming (#432)", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = await startServer({ bootstrapToken: TOKEN });
    // The owner membership is the last insert: claim, user, credential and organization precede it.
    server.db.exec(
      "CREATE TRIGGER fail_owner_member BEFORE INSERT ON member BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
    );
    const failed = await call(server, paths.bootstrap, post(bootstrapBody()));
    expect(failed.status).toBe(500);
    const text = await failed.text();
    expect(text).not.toContain("injected failure");
    expect(apiErrorEnvelopeSchema.parse(JSON.parse(text)).error.code).toBe("internal");
    expect(logged).toHaveBeenCalled();
    for (const table of ["bootstrap_state", "user", "account", "organization", "member"])
      expect(count(server, table), table).toBe(0);

    server.db.exec("DROP TRIGGER fail_owner_member");
    const retried = await call(server, paths.bootstrap, post(bootstrapBody()));
    expect(retried.status).toBe(201);
    for (const table of ["bootstrap_state", "user", "account", "organization", "member"])
      expect(count(server, table), table).toBe(1);
    await signIn(server, "owner@example.com", OWNER_PASSWORD);
  });

  it("keeps public sign-up disabled", async () => {
    const server = await startServer({ bootstrapToken: TOKEN });
    const response = await call(
      server,
      "/api/auth/sign-up/email",
      post(
        { email: "public@example.com", name: "Public", password: "password-123" },
        { origin: ORIGIN },
      ),
    );
    expect(response.status).toBe(400);
    expect(count(server, "user")).toBe(0);
  });

  it("lets the instance admin reset a password without email, and nobody else", async () => {
    const { server, cookie } = await bootstrapped();
    const user = (
      await server.auth.api.createUser({
        body: { email: "member@example.com", name: "Member", password: "member-password-1" },
      })
    ).user;
    const memberCookie = await signIn(server, "member@example.com", "member-password-1");
    const reset = (session: string, userId: string, newPassword: string) =>
      call(
        server,
        "/api/auth/admin/set-user-password",
        post({ userId, newPassword }, { origin: ORIGIN, cookie: session }),
      );
    expect((await reset(memberCookie, user.id, "member-chosen-pw-2")).status).toBe(403);
    expect((await reset(cookie, user.id, "admin-chosen-pw-3")).status).toBe(200);
    await signIn(server, "member@example.com", "admin-chosen-pw-3");
    // The platform admin role is narrow: no impersonation, role changes or deletion.
    for (const [path, body] of [
      ["/api/auth/admin/impersonate-user", { userId: user.id }],
      ["/api/auth/admin/set-role", { userId: user.id, role: "admin" }],
      ["/api/auth/admin/remove-user", { userId: user.id }],
    ] as const) {
      const refused = await call(server, path, post(body, { origin: ORIGIN, cookie }));
      expect(refused.status, path).toBe(403);
    }
  });

  it("refuses organization deletion, which would cascade through project ledgers", async () => {
    const { server, cookie, orgId } = await bootstrapped();
    const response = await call(
      server,
      "/api/auth/organization/delete",
      post({ organizationId: orgId }, { origin: ORIGIN, cookie }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "ORGANIZATION_DELETION_DISABLED" });
    const row = server.db.prepare("SELECT id FROM organization WHERE id = ?").get(orgId);
    expect(row).toEqual({ id: orgId });
  });
});

/** The invitation ID and one-time secret from a link (`...?invitationId=<id>#token=<secret>`). */
function linkParts(url: string | undefined): { id: string; token: string } {
  if (url === undefined) throw new Error("The invitation response carried no link");
  const link = new URL(url);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const id = link.searchParams.get("invitationId");
  if (!token || !id) throw new Error(`Malformed invitation link: ${url}`);
  return { id, token };
}

describe("invitations", () => {
  function invite(server: Server, orgId: string, body: unknown, headers: Record<string, string>) {
    return call(server, paths.organizationInvitations(orgId), post(body, headers));
  }

  it("creates an invitation link for organization admins over a same-origin browser session", async () => {
    const { server, cookie, orgId } = await bootstrapped();
    const created = await invite(
      server,
      orgId,
      { email: "Invitee@Example.com", role: "editor" },
      { cookie, origin: ORIGIN },
    );
    expect(created.status).toBe(201);
    const body = invitationResponseSchema.parse(await created.json());
    expect(body).toMatchObject({
      invitation: { organizationId: orgId, email: "invitee@example.com", role: "editor" },
      emailSent: false,
    });
    // The secret rides in the fragment and only its hash is stored.
    const { id, token } = linkParts(body.url);
    expect(id).toBe(body.invitation.id);
    expect(body.url).toBe(`${ORIGIN}/accept-invitation?invitationId=${id}#token=${token}`);
    expect(Buffer.from(token, "base64url").byteLength).toBe(32);
    const stored = server.db
      .prepare("SELECT secret_sha256 FROM invitation_secret WHERE invitation_id=?")
      .get(id) as { secret_sha256: string };
    expect(stored.secret_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      JSON.stringify(server.db.prepare("SELECT * FROM invitation_secret").all()),
    ).not.toContain(token);
    expect(body.invitation.status).toBe("pending");
    expect(Date.parse(body.invitation.expiresAt)).toBeGreaterThan(Date.now());

    // An organization admin (not owner) may invite too.
    const adminUser = (
      await server.auth.api.createUser({
        body: { email: "orgadmin@example.com", name: "Org admin", password: "orgadmin-pass-1" },
      })
    ).user;
    seed(server.db, { members: [{ orgId, userId: adminUser.id, role: "admin" }] });
    const adminCookie = await signIn(server, "orgadmin@example.com", "orgadmin-pass-1");
    expect(
      (
        await invite(
          server,
          orgId,
          { email: "second@example.com", role: "viewer" },
          { cookie: adminCookie, origin: ORIGIN },
        )
      ).status,
    ).toBe(201);
  });

  it("refuses missing sessions, cross-origin requests, non-admin members and other organizations", async () => {
    const { server, cookie, orgId } = await bootstrapped();
    const body = { email: "invitee@example.com", role: "viewer" };
    expect((await invite(server, orgId, body, { origin: ORIGIN })).status).toBe(401);
    for (const origin of [undefined, "null", "https://attacker.example"]) {
      const response = await invite(server, orgId, body, {
        cookie,
        ...(origin === undefined ? {} : { origin }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { message: "A same-origin browser request is required" },
      });
    }
    const editor = (
      await server.auth.api.createUser({
        body: { email: "editor@example.com", name: "Editor", password: "editor-password-1" },
      })
    ).user;
    seed(server.db, { members: [{ orgId, userId: editor.id, role: "editor" }] });
    const editorCookie = await signIn(server, "editor@example.com", "editor-password-1");
    const refused = await invite(server, orgId, body, { cookie: editorCookie, origin: ORIGIN });
    expect(refused.status).toBe(403);
    expect(apiErrorEnvelopeSchema.parse(await refused.json()).error.code).toBe("forbidden");
    seed(server.db, { organizations: [{ id: "other-org" }] });
    expect((await invite(server, "other-org", body, { cookie, origin: ORIGIN })).status).toBe(403);
    expect(count(server, "invitation")).toBe(0);
  });

  it("refuses bearer principals even for organization owners", async () => {
    seed(storage.db, {
      organizations: [{ id: "org" }],
      members: [{ orgId: "org", userId: "admin", role: "owner" }],
    });
    for (const kind of ["oauth", "device"] as const) {
      const response = await app({
        resolver: { resolve: async () => ({ ...principal, kind, clientId: "client" }) },
      }).request(
        paths.organizationInvitations("org"),
        post({ email: "invitee@example.com", role: "viewer" }),
      );
      expect(response.status).toBe(403);
      expect(apiErrorEnvelopeSchema.parse(await response.json()).error.message).toBe(
        "Inviting members requires a signed-in browser session",
      );
    }
  });

  it("creates the invited account with the invited role, once, and lets it sign in", async () => {
    const { server, cookie, orgId } = await bootstrapped();
    const created = invitationResponseSchema.parse(
      await (
        await invite(
          server,
          orgId,
          { email: "invitee@example.com", role: "reviewer" },
          { cookie, origin: ORIGIN },
        )
      ).json(),
    );
    const { id: invitationId, token } = linkParts(created.url);
    expect(invitationId).toBe(created.invitation.id);
    const signUp = (id: string, password = "invitee-password-1", secret = token) =>
      call(server, paths.invitationSignUp(id), post({ token: secret, name: "Invitee", password }));

    expect((await signUp("unknown-invitation")).status).toBe(404);
    expect((await signUp(invitationId, undefined, "x".repeat(43))).status).toBe(404);
    expect(
      (
        await call(
          server,
          paths.invitationSignUp(invitationId),
          post({ name: "I", password: "p".repeat(9) }),
        )
      ).status,
    ).toBe(400);
    const response = await signUp(invitationId);
    expect(response.status).toBe(201);
    const account = accountResponseSchema.parse(await response.json());
    expect(account).toMatchObject({
      user: { email: "invitee@example.com", name: "Invitee" },
      organization: { id: orgId, slug: "first-network" },
    });
    expect(server.db.prepare("SELECT status FROM invitation WHERE id=?").get(invitationId)).toEqual(
      { status: "accepted" },
    );
    const reused = await signUp(invitationId, "another-password-2");
    expect(reused.status).toBe(404);
    expect(apiErrorEnvelopeSchema.parse(await reused.json()).error.code).toBe("not_found");

    const inviteeCookie = await signIn(server, "invitee@example.com", "invitee-password-1");
    const session = await server.auth.api.getSession({
      headers: new Headers({ cookie: inviteeCookie }),
    });
    // An administrator handed the link over; nothing proved the mailbox.
    expect(session?.user).toMatchObject({ emailVerified: false, role: "user" });
    expect(count(server, "invitation_secret")).toBe(0);
    const me = await call(server, paths.me, { headers: { cookie: inviteeCookie } });
    expect(meResponseSchema.parse(await me.json()).organizations).toEqual([
      { ...account.organization, role: "reviewer" },
    ]);
  });

  it("refuses expired invitations and invitations for existing accounts without consuming them", async () => {
    const { server, cookie, orgId } = await bootstrapped();
    const create = async (email: string) =>
      linkParts(
        invitationResponseSchema.parse(
          await (
            await invite(server, orgId, { email, role: "editor" }, { cookie, origin: ORIGIN })
          ).json(),
        ).url,
      );
    const signUp = ({ id, token }: { id: string; token: string }) =>
      call(
        server,
        paths.invitationSignUp(id),
        post({ token, name: "X", password: "some-password-1" }),
      );

    const expired = await create("late@example.com");
    server.db.prepare("UPDATE invitation SET expires_at=1 WHERE id=?").run(expired.id);
    expect((await signUp(expired)).status).toBe(404);

    const existing = (
      await server.auth.api.createUser({
        body: { email: "existing@example.com", name: "Existing", password: "existing-pass-1" },
      })
    ).user;
    const forExisting = await create("existing@example.com");
    const conflict = await signUp(forExisting);
    expect(conflict.status).toBe(409);
    expect(apiErrorEnvelopeSchema.parse(await conflict.json()).error.code).toBe("conflict");
    expect(
      server.db.prepare("SELECT status FROM invitation WHERE id=?").get(forExisting.id),
    ).toEqual({
      status: "pending",
    });
    expect(
      server.db.prepare("SELECT COUNT(*) AS count FROM member WHERE user_id=?").get(existing.id),
    ).toEqual({ count: 0 });
    // The existing account still signs in with its own password.
    await signIn(server, "existing@example.com", "existing-pass-1");
    expect(count(server, "user")).toBe(2);
  });
});

describe("root discovery and reserved prefixes (#433)", () => {
  it("answers OAuth discovery at the root and keeps unknown reserved paths JSON 404s", async () => {
    const server = await startServer();
    const assets = vi.fn<Assets>(
      async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
    );
    const withAssets = testApp(server, { auth: server.auth, assets });
    // The issuer is `${ORIGIN}/api/auth`, so RFC 8414 metadata lives at the path-inserted URL.
    for (const path of [
      "/.well-known/oauth-authorization-server/api/auth",
      "/api/auth/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
    ]) {
      const response = await withAssets.request(`${ORIGIN}${path}`);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toMatchObject({ issuer: `${ORIGIN}/api/auth` });
    }
    const resource = await withAssets.request(`${ORIGIN}/.well-known/oauth-protected-resource`);
    expect(resource.status).toBe(200);
    expect(resource.headers.get("content-type")).toContain("application/json");
    expect(await resource.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [`${ORIGIN}/api/auth`],
    });
    const mcpResource = await withAssets.request(
      `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(mcpResource.status).toBe(200);
    expect(await mcpResource.json()).toMatchObject({ resource: `${ORIGIN}/mcp` });
    // The bare root form names no issuer path; whatever Better Auth answers, it is never the SPA.
    const bare = await withAssets.request(`${ORIGIN}/.well-known/oauth-authorization-server`);
    expect(bare.status).toBe(404);
    expect(bare.headers.get("content-type") ?? "").not.toContain("text/html");

    for (const path of ["/.well-known/unknown", "/mcp/unknown/extra", "/api/v2/x"]) {
      const response = await withAssets.request(`${ORIGIN}${path}`);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(apiErrorEnvelopeSchema.parse(await response.json()).error.code).toBe("not_found");
    }
    expect(assets).not.toHaveBeenCalled();
  });

  it("answers as the configured public origin whatever host the proxy forwarded", async () => {
    const server = await startServer();
    const response = await server.fetch(
      new Request("http://10.0.0.5:8080/.well-known/oauth-authorization-server/api/auth", {
        headers: { host: "10.0.0.5:8080", "x-forwarded-host": "attacker.example" },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ issuer: `${ORIGIN}/api/auth` });
  });
});
