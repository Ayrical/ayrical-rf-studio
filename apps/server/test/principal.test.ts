import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  type CloudVariables,
  type PrincipalResolver,
  principalMiddleware,
} from "../src/principal.js";

function appWith(resolver: PrincipalResolver) {
  const app = new Hono<{ Variables: CloudVariables }>();
  app.onError((error, c) => c.json({ message: error.message }, 401));
  app.use("*", principalMiddleware(resolver));
  app.get("/", (c) => c.json(c.var.principal));
  return app;
}

describe("principal middleware", () => {
  it("accepts a session cookie principal", async () => {
    const app = appWith({
      resolve: async (request) =>
        request.headers.has("cookie")
          ? { userId: "user-1", kind: "session", scopes: [], actorType: "human" }
          : null,
    });
    const response = await app.request("http://test/", {
      headers: { cookie: "better-auth.session_token=valid" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ userId: "user-1", kind: "session" });
  });
  it("accepts a bearer OAuth principal", async () => {
    const app = appWith({
      resolve: async (request) =>
        request.headers.get("authorization") === "Bearer valid"
          ? {
              userId: "user-2",
              kind: "oauth",
              clientId: "cli",
              scopes: ["openid"],
              actorType: "human",
            }
          : null,
    });
    const response = await app.request("http://test/", {
      headers: { authorization: "Bearer valid" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      userId: "user-2",
      kind: "oauth",
      clientId: "cli",
    });
  });
  it("rejects an invalid credential", async () => {
    const response = await appWith({ resolve: async () => null }).request("http://test/");
    expect(response.status).toBe(401);
  });
});
