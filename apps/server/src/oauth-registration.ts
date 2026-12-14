const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_INSPECTED_BYTES = 16 * 1024;

function isHttpLoopback(uri: unknown): boolean {
  if (typeof uri !== "string") return false;
  try {
    const url = new URL(uri);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * RFC 7591 defaults `application_type` to "web", and better-auth then rejects http loopback
 * redirects. MCP clients that receive the OAuth callback on a local port (Claude Code, Cursor,
 * Codex) omit the field, so a registration whose redirects are all http loopback is registered
 * as the native app it is (RFC 8252 §7.3). better-auth still validates every URI (#531).
 */
export async function withNativeLoopbackDefault(request: Request): Promise<Request> {
  // Inspect only small declared-length JSON bodies; anything else reaches better-auth untouched.
  const length = Number(request.headers.get("content-length"));
  const json = request.headers.get("content-type")?.toLowerCase().includes("application/json");
  if (!json || !(length > 0 && length <= MAX_INSPECTED_BYTES)) return request;
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);
  if (typeof body !== "object" || body === null || "application_type" in body) return request;
  const uris = (body as { redirect_uris?: unknown }).redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every(isHttpLoopback)) return request;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request, {
    headers,
    body: JSON.stringify({ ...body, application_type: "native" }),
  });
}
