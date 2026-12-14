import { cloudApiResource, meResponseSchema, paths } from "@ayrical-rf/cloud-api";
import { beforeEach, describe, expect, it } from "vitest";
import { ORIGIN, testServer } from "./harness.js";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

describe("server OAuth resource seam", () => {
  let cookie: string;
  let clientId: string;
  let request: (path: string, init?: RequestInit) => Promise<Response>;

  beforeEach(async () => {
    const server = await testServer();
    request = async (path, init) => server.app.request(`${ORIGIN}${path}`, init);
    const created = await server.auth.api.createUser({
      body: { name: "Device User", email: "device@example.test", password: "password123" },
    });
    const signIn = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: created.user.email, password: "password123" }),
    });
    expect(signIn.status).toBe(200);
    cookie = signIn.headers.get("set-cookie") ?? "";

    const registration = await request("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Seam test client",
        token_endpoint_auth_method: "none",
        grant_types: [deviceGrant, "refresh_token"],
        application_type: "native",
        scope: "openid offline_access",
      }),
    });
    expect(registration.status).toBe(201);
    clientId = ((await registration.json()) as { client_id: string }).client_id;
  });

  async function issueToken(resource?: string): Promise<string> {
    const authorization = await request("/api/auth/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        scope: "openid offline_access",
        ...(resource === undefined ? {} : { resource }),
      }),
    });
    expect(authorization.status).toBe(200);
    const device = (await authorization.json()) as { device_code: string; user_code: string };
    const verify = await request(`/api/auth/device?user_code=${device.user_code}`, {
      headers: { cookie },
    });
    expect(verify.status).toBe(200);
    const approve = await request("/api/auth/device/approve", {
      method: "POST",
      // Better Auth's CSRF guard requires a trusted Origin on session-bound mutations.
      headers: { cookie, "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ userCode: device.user_code }),
    });
    expect(approve.status).toBe(200);
    const token = await request("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: deviceGrant,
        device_code: device.device_code,
        client_id: clientId,
        ...(resource === undefined ? {} : { resource }),
      }),
    });
    expect(token.status).toBe(200);
    return ((await token.json()) as { access_token: string }).access_token;
  }

  it("accepts only a cloud-API audience token on the real /me middleware seam", async () => {
    const acceptedToken = await issueToken(cloudApiResource(ORIGIN));
    expect(acceptedToken.split(".")).toHaveLength(3);
    const accepted = await request(paths.me, {
      headers: { authorization: `Bearer ${acceptedToken}` },
    });
    expect(accepted.status).toBe(200);
    expect(meResponseSchema.parse(await accepted.json()).user.email).toBe("device@example.test");

    const unboundToken = await issueToken();
    expect(unboundToken.split(".")).toHaveLength(1);
    const rejected = await request(paths.me, {
      headers: { authorization: `Bearer ${unboundToken}` },
    });
    expect(rejected.status).toBe(401);

    // A signed token for the MCP resource is the wrong audience for the REST API.
    const mcpToken = await issueToken(`${ORIGIN}/mcp`);
    expect(mcpToken.split(".")).toHaveLength(3);
    const confused = await request(paths.me, {
      headers: { authorization: `Bearer ${mcpToken}` },
    });
    expect(confused.status).toBe(401);
  });
});
