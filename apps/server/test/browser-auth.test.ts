import { cloudApiResource, paths } from "@ayrical-rf/cloud-api";
import { beforeEach, describe, expect, it } from "vitest";
import type { Assets } from "../src/assets.js";
import { ORIGIN as origin, seed, testApp, testServer } from "./harness.js";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const maliciousName = '<img src=x onerror="alert(1)"> Friendly client';
const orgId = "org-browser";
let server: Awaited<ReturnType<typeof testServer>>;
let cookie: string;
let userId: string;
let clientId: string;
let request: (path: string, init?: RequestInit) => Promise<Response>;
const json = (body: unknown, authenticated = true): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", origin, ...(authenticated ? { cookie } : {}) },
  body: JSON.stringify(body),
});
const spa: Assets = async () =>
  new Response('<!doctype html><div id="root"></div>', {
    headers: { "content-type": "text/html" },
  });

beforeEach(async () => {
  server = await testServer();
  const app = testApp(server, { auth: server.auth, assets: spa });
  request = async (path, init) => app.request(`${origin}${path}`, init);
  const user = await server.auth.api.createUser({
    body: { name: "Admin", email: "admin@example.org", password: "password123" },
  });
  userId = user.user.id;
  server.db.prepare("UPDATE user SET role='admin' WHERE id=?").run(userId);
  seed(server.db, {
    organizations: [{ id: orgId }],
    members: [{ orgId, userId, role: "owner" }],
  });
  const signIn = await request(
    "/api/auth/sign-in/email",
    json({ email: user.user.email, password: "password123" }, false),
  );
  expect(signIn.status).toBe(200);
  cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
  const registration = await request(
    "/api/auth/oauth2/register",
    json(
      {
        client_name: maliciousName,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", deviceGrant, "refresh_token"],
        response_types: ["code"],
        application_type: "web",
        redirect_uris: ["https://client.example.org/callback"],
        scope: "openid profile mcp.hosted offline_access",
      },
      false,
    ),
  );
  expect(registration.status).toBe(201);
  clientId = ((await registration.json()) as { client_id: string }).client_id;
});

function count(table: string): number {
  return (server.db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number })
    .count;
}

async function authorization(signedIn = true) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: "https://client.example.org/callback",
    response_type: "code",
    scope: "openid profile mcp.hosted",
    resource: cloudApiResource(origin),
    code_challenge: "A".repeat(43),
    code_challenge_method: "S256",
    state: "original-state",
    prompt: "consent",
  });
  const response = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { accept: "application/json", ...(signedIn ? { cookie } : {}) },
  });
  expect(response.status).toBe(200);
  const result = (await response.json()) as { url: string };
  return new URL(result.url, origin).search.slice(1);
}

async function device() {
  const response = await request(
    "/api/auth/device/code",
    json(
      {
        client_id: clientId,
        scope: "openid mcp.hosted offline_access",
        resource: cloudApiResource(origin),
      },
      false,
    ),
  );
  expect(response.status).toBe(200);
  return response.json() as Promise<{ user_code: string; device_code: string }>;
}

async function poll(code: string) {
  return request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: deviceGrant,
      device_code: code,
      resource: cloudApiResource(origin),
    }),
  });
}

describe("verified browser authorization", () => {
  it("renders one SPA auth surface under restrictive non-cacheable security headers", async () => {
    for (const path of [
      "/login",
      "/sign-in",
      "/consent",
      "/device",
      "/forgot-password",
      "/reset-password",
      "/verify-email",
      "/accept-invitation",
    ]) {
      const response = await request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
      expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).not.toContain("device/verify");
      const head = await request(path, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("cache-control")).toBe("no-store, no-transform");
      expect(head.headers.get("content-security-policy")).toBe(
        response.headers.get("content-security-policy"),
      );
      expect(await head.text()).toBe("");
    }
  });
  it("canonicalizes all SPA auth aliases before any document can bypass framing and script policy", async () => {
    for (const [alias, canonical] of [
      ["/SIGN-IN", "/sign-in"],
      ["/login/", "/login"],
      ["/%63onsent", "/consent"],
      ["/DeViCe///", "/device"],
      ["/%73ign-in/", "/sign-in"],
      ["/RESET-PASSWORD/", "/reset-password"],
      ["/%76erify-email/", "/verify-email"],
      ["/Accept-Invitation/", "/accept-invitation"],
      ["/FORGOT-PASSWORD/", "/forgot-password"],
    ]) {
      const response = await request(`${alias}?user_code=KEEP&state=a%2Bb`);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${canonical}?user_code=KEEP&state=a%2Bb`);
      const document = await request(response.headers.get("location") as string);
      expect(document.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(document.headers.get("x-frame-options")).toBe("DENY");
    }
  });
  it("reviews signed server context and resumes the original authorization after login", async () => {
    const oauth_query = await authorization(false);
    const context = await request(
      "/api/browser-auth/consent-context",
      json({ oauth_query }, false),
    );
    expect(context.status).toBe(200);
    expect(context.headers.get("cache-control")).toBe("no-store");
    expect(await context.json()).toEqual({
      clientId,
      clientName: maliciousName,
      scopes: ["openid", "profile", "mcp.hosted"],
      resources: [cloudApiResource(origin)],
      redirectUri: "https://client.example.org/callback",
      redirectOrigin: "https://client.example.org",
    });
    const login = await request(
      "/api/auth/sign-in/email",
      json({ email: "admin@example.org", password: "password123", oauth_query }, false),
    );
    expect(login.status).toBe(200);
    const next = (await login.json()) as { url: string; redirect: boolean };
    expect(next.redirect).toBe(true);
    const nextUrl = new URL(next.url, origin);
    expect(nextUrl.pathname).toBe("/consent");
    expect(nextUrl.searchParams.get("state")).toBe("original-state");
    expect(nextUrl.searchParams.get("code_challenge")).toBe("A".repeat(43));
    expect(nextUrl.searchParams.get("resource")).toBe(cloudApiResource(origin));
  });
  it.each([
    true,
    false,
  ])("requires an explicit decision and preserves redirect/state (accept=%s)", async (accept) => {
    const oauth_query = await authorization();
    const result = await request("/api/auth/oauth2/consent", json({ accept, oauth_query }));
    expect(result.status).toBe(200);
    const redirect = new URL(((await result.json()) as { url: string }).url);
    expect(redirect.origin).toBe("https://client.example.org");
    expect(redirect.searchParams.get("state")).toBe("original-state");
    expect(redirect.searchParams.has("code")).toBe(accept);
    expect(redirect.searchParams.get("error")).toBe(accept ? null : "access_denied");
    const consents = server.db
      .prepare("SELECT COUNT(*) AS count FROM oauth_consent WHERE user_id=?")
      .get(userId) as { count: number };
    expect(consents.count).toBe(accept ? 1 : 0);
  });
  it("rejects forged, expired, duplicated, or modified consent context and cross-origin context requests", async () => {
    const valid = await authorization();
    const altered = new URLSearchParams(valid);
    altered.set("redirect_uri", "https://attacker.example.org/");
    const expired = new URLSearchParams(valid);
    expired.set("exp", "1");
    for (const oauth_query of [
      "client_id=fake",
      altered.toString(),
      expired.toString(),
      `${valid}&sig=duplicate`,
      `${valid}&scope=admin`,
      `${valid}&client_name=Trusted`,
    ]) {
      expect(
        (await request("/api/browser-auth/consent-context", json({ oauth_query }))).status,
      ).toBe(400);
      expect(
        (await request("/api/auth/oauth2/consent", json({ accept: true, oauth_query }))).status,
      ).toBe(400);
    }
    expect(
      (
        await request("/api/browser-auth/consent-context", {
          ...json({ oauth_query: valid }),
          headers: {
            cookie,
            origin: "https://attacker.example.org",
            "content-type": "application/json",
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("/api/auth/oauth2/consent", {
          ...json({ oauth_query: valid, accept: true }),
          headers: { cookie, origin: "null", "content-type": "application/json" },
        })
      ).status,
    ).toBe(403);
  });
  it("reviews a real device, approves it, issues a delegated token, and denies that admin subject administrative power", async () => {
    const code = await device();
    const reviewed = await request(
      "/api/browser-auth/device-context",
      json({ userCode: code.user_code }),
    );
    expect(reviewed.status).toBe(200);
    expect(await reviewed.json()).toMatchObject({
      clientId,
      clientName: maliciousName,
      userCode: code.user_code,
      scopes: ["openid", "mcp.hosted", "offline_access"],
      resources: [cloudApiResource(origin)],
    });
    expect(
      (await request("/api/auth/device/approve", json({ userCode: code.user_code }))).status,
    ).toBe(200);
    const tokenResponse = await poll(code.device_code);
    expect(tokenResponse.status).toBe(200);
    const { access_token } = (await tokenResponse.json()) as { access_token: string };
    expect(
      (await request(paths.me, { headers: { authorization: `Bearer ${access_token}` } })).status,
    ).toBe(200);
    // The delegated token never acts as the browser session: inviting members needs the session.
    const invitation = { email: "invitee@example.org", role: "viewer" };
    for (const requestCookie of [undefined, cookie]) {
      const response = await request(paths.organizationInvitations(orgId), {
        method: "POST",
        headers: {
          authorization: `Bearer ${access_token}`,
          "content-type": "application/json",
          ...(requestCookie ? { cookie: requestCookie, origin } : {}),
        },
        body: JSON.stringify(invitation),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { message: "Inviting members requires a signed-in browser session" },
      });
    }
    expect(
      (
        await request(paths.organizationInvitations(orgId), {
          method: "POST",
          headers: {
            authorization: `bearer ${access_token}`,
            cookie,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify(invitation),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(paths.organizationInvitations(orgId), {
          method: "POST",
          headers: {
            authorization: "Basic garbage",
            cookie,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify(invitation),
        })
      ).status,
    ).toBe(401);
    // Better Auth's instance-admin endpoints accept only the session, never the delegated bearer.
    expect(
      (
        await request("/api/auth/admin/set-user-password", {
          method: "POST",
          headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ userId, newPassword: "bearer-chosen-password" }),
        })
      ).status,
    ).toBe(401);
    // Bearer requests reach organization authorization without browser Origin.
    expect(
      (
        await request(paths.organizationProjects("missing"), {
          method: "POST",
          headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(403);
    expect(count("invitation")).toBe(0);
    expect((await request(paths.organizationInvitations(orgId), json(invitation))).status).toBe(
      201,
    );
  });
  it("denies devices explicitly and refuses expired, unknown, or processed codes", async () => {
    const code = await device();
    await request("/api/browser-auth/device-context", json({ userCode: code.user_code }));
    expect(
      (await request("/api/auth/device/deny", json({ userCode: code.user_code }))).status,
    ).toBe(200);
    const denied = await poll(code.device_code);
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ error: "access_denied" });
    expect(
      (await request("/api/browser-auth/device-context", json({ userCode: code.user_code })))
        .status,
    ).toBe(400);
    expect(
      (await request("/api/browser-auth/device-context", json({ userCode: "bogus" }))).status,
    ).toBe(400);
    const expired = await device();
    server.db
      .prepare("UPDATE device_code SET expires_at=1 WHERE user_code=?")
      .run(expired.user_code);
    expect(
      (await request("/api/browser-auth/device-context", json({ userCode: expired.user_code })))
        .status,
    ).toBe(400);
  });
  it("rejects ambient-cookie mutations for missing, null, and foreign Origins on project and invitation routes", async () => {
    for (const path of [
      paths.organizationProjects(orgId),
      paths.organizationProjects("missing"),
      paths.organizationInvitations(orgId),
    ]) {
      for (const badOrigin of [undefined, "null", "https://attacker.example.org"]) {
        const response = await request(path, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            ...(badOrigin ? { origin: badOrigin } : {}),
          },
          body: "{}",
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          error: { message: "A same-origin browser request is required" },
        });
      }
    }
    expect(count("invitation")).toBe(0);
    expect(count("project_registry")).toBe(0);
  });
});
