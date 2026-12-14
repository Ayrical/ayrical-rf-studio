import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";

// The server is loaded at run time, not imported: a static import would pull apps/server and the
// packages it builds on into the CLI's typecheck, and the CLI build must not depend on the server.
// This is the slice of `createServer` the harness uses; if it drifts, the e2e run fails.
interface RfStudioServer {
  fetch(request: Request): Promise<Response>;
  close(): void;
}
type CreateServer = (config: {
  publicUrl: string;
  dataDir: string;
  host: string;
  port: number;
  authSecret: string;
  bootstrapToken: string;
  orgStorageQuotaBytes: number;
}) => Promise<RfStudioServer>;
const SERVER_MODULE = new URL("../../server/src/server.ts", import.meta.url).href;

export const CLOUD_E2E_OWNER_EMAIL = "cloud-e2e-owner@example.test";
export const CLOUD_E2E_OWNER_PASSWORD = "cloud-e2e-password";
export const CLOUD_E2E_BOOTSTRAP_TOKEN = "cloud-e2e-bootstrap-token";

export interface CloudE2eServer {
  origin: string;
  stop(): Promise<void>;
}

// SQLite can hold its files briefly after close, so removal retries and then
// degrades to a warning — a leftover temp directory must not fail a suite
// whose tests passed (seen as ENOTEMPTY on the Windows CLI CI job).
export async function removeBestEffort(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.warn(`cloud e2e: could not remove ${directory}: ${String(error)}`);
  }
}

/**
 * The real Ayrical RF Studio server, in process, over a temporary data directory and served over real
 * HTTP on an ephemeral loopback port, so the CLI reaches it through the network stack exactly as
 * it reaches a deployed server.
 */
export async function startCloudE2eServer(): Promise<CloudE2eServer> {
  const directory = await mkdtemp(join(tmpdir(), "rfstudio-cloud-e2e-server-"));
  let server: RfStudioServer | undefined;
  // The public origin carries the port, so listen first and attach the app once it exists.
  const http = serve({
    fetch: (request) =>
      server ? server.fetch(request) : new Response("Starting", { status: 503 }),
    hostname: "127.0.0.1",
    port: 0,
  });
  const closeHttp = () =>
    new Promise<void>((resolve) => {
      http.close(() => resolve());
      if ("closeAllConnections" in http) http.closeAllConnections();
    });
  try {
    await new Promise<void>((resolve, reject) => {
      http.once("listening", resolve);
      http.once("error", reject);
    });
    const { port } = http.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const { createServer } = (await import(SERVER_MODULE)) as { createServer: CreateServer };
    server = await createServer({
      publicUrl: origin,
      dataDir: directory,
      host: "127.0.0.1",
      port,
      authSecret: "cloud-e2e-auth-secret-at-least-32-characters",
      bootstrapToken: CLOUD_E2E_BOOTSTRAP_TOKEN,
      orgStorageQuotaBytes: 1024 * 1024 * 1024,
    });
    return {
      origin,
      async stop() {
        await closeHttp();
        server?.close();
        await removeBestEffort(directory);
      },
    };
  } catch (error) {
    await closeHttp();
    server?.close();
    await removeBestEffort(directory);
    throw error;
  }
}

export function cloudE2eUnavailableReason(error: unknown): string | undefined {
  const messages: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const message = messages.join("\n");
  if (/(?:listen|bind).*(?:EACCES|EPERM)|(?:EACCES|EPERM).*(?:listen|bind)/iu.test(message))
    return `the sandbox forbids local server sockets: ${messages[0] ?? "unknown socket error"}`;
  return undefined;
}
