import { ApiError } from "@ayrical-rf/cloud-api";
import type { Hono } from "hono";
import { z } from "zod";
import type { Assets } from "./assets.js";
import type { CloudAuth } from "./auth.js";
import { parseJson, requireSameOrigin } from "./http.js";
import type { CloudVariables } from "./principal.js";

const clientSchema = z.object({ client_id: z.string(), client_name: z.string().optional() });
const deviceSchema = z.object({
  user_code: z.string(),
  status: z.string(),
  client_id: z.string().optional(),
  scope: z.string().optional(),
  resource: z.union([z.string(), z.array(z.string())]).optional(),
});

/** Better Auth owns query signatures, device ownership, client metadata and all grant decisions. */
export function registerBrowserAuth(
  app: Hono<{ Variables: CloudVariables }>,
  publicUrl: string,
  auth: CloudAuth,
  assets: Assets,
) {
  const origin = new URL(publicUrl).origin;
  const authJson = async (request: Request, path: string, body?: unknown) => {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.delete("authorization"); // Browser review is always tied to its session cookie.
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await auth.handler(
      new Request(`${origin}/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    if (!response.ok)
      throw new ApiError(
        "validation_failed",
        "Authorization request is invalid or expired. Start again from the requesting application.",
      );
    return response.json();
  };
  app.use("/api/browser-auth/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.post("/api/browser-auth/consent-context", async (c) => {
    requireSameOrigin(c.req.raw, origin);
    const { oauth_query } = await parseJson(c.req.raw, (body) =>
      z.strictObject({ oauth_query: z.string().min(1).max(16_384) }).parse(body),
    );
    const query = new URLSearchParams(oauth_query);
    const clientId = query.get("client_id");
    if (!clientId) throw new ApiError("validation_failed", "Missing OAuth client");
    // This public pre-login endpoint verifies the entire signed query and expiry even if a session exists.
    const client = clientSchema.parse(
      await authJson(c.req.raw, "/oauth2/public-client-prelogin", {
        client_id: clientId,
        oauth_query,
      }),
    );
    const redirectUri = query.get("redirect_uri");
    if (!redirectUri) throw new ApiError("validation_failed", "Missing OAuth redirect URI");
    return c.json({
      clientId: client.client_id,
      clientName: client.client_name ?? client.client_id,
      scopes: (query.get("scope") ?? "").split(" ").filter(Boolean),
      resources: query.getAll("resource"),
      redirectUri,
      redirectOrigin: new URL(redirectUri).origin,
    });
  });
  app.post("/api/browser-auth/device-context", async (c) => {
    requireSameOrigin(c.req.raw, origin);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new ApiError("unauthorized", "Sign in before reviewing a device request");
    const { userCode } = await parseJson(c.req.raw, (body) =>
      z.strictObject({ userCode: z.string().min(1).max(128) }).parse(body),
    );
    const device = deviceSchema.parse(
      await authJson(c.req.raw, `/device?user_code=${encodeURIComponent(userCode)}`),
    );
    if (device.status !== "pending" || !device.client_id)
      throw new ApiError(
        "validation_failed",
        "This device code is expired, already processed, or belongs to another account.",
      );
    const client = clientSchema.parse(
      await authJson(
        c.req.raw,
        `/oauth2/public-client?client_id=${encodeURIComponent(device.client_id)}`,
      ),
    );
    return c.json({
      clientId: client.client_id,
      clientName: client.client_name ?? client.client_id,
      scopes: (device.scope ?? "").split(" ").filter(Boolean),
      resources: typeof device.resource === "string" ? [device.resource] : (device.resource ?? []),
      userCode: device.user_code,
    });
  });
  // React Router accepts case, percent-encoded and trailing-slash aliases. Canonicalize
  // before the generic SPA fallback so every equivalent auth document receives this CSP.
  const authPages = [
    "/sign-in",
    "/login",
    "/consent",
    "/device",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
    "/accept-invitation",
  ];
  app.use("*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") {
      const target = new URL(c.req.url);
      let path = target.pathname;
      try {
        path = decodeURIComponent(path).replace(/\/+$/u, "").toLowerCase();
      } catch {
        /* A malformed escape is not an authorization route. */
      }
      if (authPages.includes(path) && path !== target.pathname) {
        target.pathname = path;
        c.header("Cache-Control", "no-store");
        c.header("Referrer-Policy", "no-referrer");
        return c.redirect(`${target.pathname}${target.search}`, 302);
      }
    }
    await next();
  });
  // The SPA owns all browser authentication pages, including the existing /login alias.
  for (const path of authPages) {
    app.get(path, async (c) => {
      const response = await assets(c.req.raw);
      const headers = new Headers(response.headers);
      headers.set(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
      );
      headers.set("Cache-Control", "no-store");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      return new Response(response.body, { status: response.status, headers });
    });
  }
}
