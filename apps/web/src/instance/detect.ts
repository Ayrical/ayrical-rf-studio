import {
  INSTANCE_PATH,
  type InstanceResponse,
  instanceResponseSchema,
} from "@ayrical-rf/cloud-api/instance";

/**
 * Why the client runs local-only. Every reason is the same decision; it is kept for diagnostics
 * and tests, never shown as an error, because a static host is a supported deployment.
 */
export type LocalModeReason = "not-found" | "not-rfstudio" | "network-error" | "timeout";

export type InstanceMode =
  | { readonly kind: "server"; readonly instance: InstanceResponse }
  | { readonly kind: "local"; readonly reason: LocalModeReason };

export const INSTANCE_PROBE_TIMEOUT_MS = 3_000;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Decides server or local mode from one request to the serving origin (ADR 0008 §3).
 *
 * Only the exact JSON identity means server mode. A 404, any other status, a static host's SPA
 * fallback page, malformed JSON, a redirect, a network error or a timeout mean local mode. The
 * timeout covers the response body as well as the headers. The request goes only to the
 * serving origin and carries no project data.
 */
export async function detectInstanceMode(
  options: { readonly fetch?: FetchLike; readonly timeoutMs?: number } = {},
): Promise<InstanceMode> {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Instance identification timed out", "TimeoutError"));
  }, options.timeoutMs ?? INSTANCE_PROBE_TIMEOUT_MS);
  const local = (reason: LocalModeReason): InstanceMode => ({ kind: "local", reason });
  try {
    const response = await fetchImpl(INSTANCE_PATH, {
      method: "GET",
      headers: { accept: "application/json" },
      // Same-origin cookies let the probe pass an authenticating proxy in front of a server.
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return local(response.status === 404 ? "not-found" : "not-rfstudio");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return local(timedOut ? "timeout" : "not-rfstudio");
    }
    const identity = instanceResponseSchema.safeParse(body);
    return identity.success ? { kind: "server", instance: identity.data } : local("not-rfstudio");
  } catch {
    return local(timedOut ? "timeout" : "network-error");
  } finally {
    clearTimeout(timer);
  }
}
