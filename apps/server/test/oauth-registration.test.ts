import { describe, expect, it } from "vitest";
import { ORIGIN, testServer } from "./harness.js";

async function register(metadata: Record<string, unknown>) {
  const { app } = await testServer();
  const body = JSON.stringify(metadata);
  // Real clients send a Content-Length; the rewrite only inspects small declared-length bodies.
  const headers = { "content-type": "application/json", "content-length": String(body.length) };
  const response = await app.request(`${ORIGIN}/api/auth/oauth2/register`, {
    method: "POST",
    headers,
    body,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

// The metadata MCP clients send: no application_type, callback on a local port (#531).
const loopbackClient = (redirectUri: string) => ({
  client_name: "Claude Code (rfstudio)",
  redirect_uris: [redirectUri],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
});

describe("hosted MCP dynamic client registration", () => {
  it.each([
    "http://localhost:53682/callback",
    "http://127.0.0.1:53682/callback",
    "http://[::1]:53682/callback",
  ])("registers a local-callback agent client without application_type (%s)", async (uri) => {
    const { status, body } = await register(loopbackClient(uri));
    expect(status).toBe(201);
    expect(body.client_id).toEqual(expect.any(String));
    expect(body.redirect_uris).toEqual([uri]);
  });

  it("registers an https web client such as claude.ai unchanged", async () => {
    const { status } = await register(loopbackClient("https://claude.ai/api/mcp/auth_callback"));
    expect(status).toBe(201);
  });

  it("still rejects plain-http redirects to non-loopback hosts", async () => {
    // Only all-loopback registrations become native; a remote http callback would leak the code.
    const mixed = await register({
      ...loopbackClient("http://localhost:53682/callback"),
      redirect_uris: ["http://localhost:53682/callback", "http://attacker.example/callback"],
    });
    expect(mixed.status).toBe(400);
    expect((await register(loopbackClient("http://attacker.example/callback"))).status).toBe(400);
    // WHATWG URL normalizes these to loopback; better-auth's raw-host check must still refuse them.
    expect((await register(loopbackClient("http://127.1:53682/callback"))).status).toBe(400);
    expect((await register(loopbackClient("http://%6cocalhost:53682/callback"))).status).toBe(400);
  });

  it("honours an explicit application_type", async () => {
    const { status } = await register({
      ...loopbackClient("http://localhost:53682/callback"),
      application_type: "web",
    });
    expect(status).toBe(400);
  });
});
