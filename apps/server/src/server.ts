import { join } from "node:path";
import { createApp } from "./app.js";
import { type Assets, createStaticAssets } from "./assets.js";
import { CLIENT_IP_HEADER, createAuth } from "./auth.js";
import {
  createAuthEmail,
  createSmtpTransport,
  type MailTransport,
  validSender,
} from "./auth-email.js";
import { clientAddress } from "./client-address.js";
import { ConfigError, type ServerConfig } from "./config.js";
import { type Db, migrate, openDatabase } from "./db.js";
import { FileStore } from "./files.js";
import { LedgerStore } from "./ledger.js";

export interface RfStudioServer {
  app: ReturnType<typeof createApp>;
  db: Db;
  ledger: LedgerStore;
  files: FileStore;
  auth: ReturnType<typeof createAuth>;
  /** Rewrites the request onto the configured public origin, then serves it. */
  fetch(request: Request, bindings?: unknown): Promise<Response>;
  close(): void;
}

/**
 * Requests reach Node with whatever Host and scheme the proxy forwarded. The server answers as
 * its configured public origin only, so OAuth issuers, cookie scope and Origin checks never
 * depend on forwarded headers. The client address header is always the server's own
 * (client-address.ts); an inbound copy is dropped.
 */
export function onPublicOrigin(request: Request, publicUrl: string, clientIp?: string): Request {
  const incoming = new URL(request.url);
  const target = new URL(`${incoming.pathname}${incoming.search}`, publicUrl);
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (clientIp !== undefined) headers.set(CLIENT_IP_HEADER, clientIp);
  const hasBody = request.body !== null && !["GET", "HEAD"].includes(request.method);
  return new Request(target, {
    method: request.method,
    headers,
    signal: request.signal,
    ...(hasBody ? { body: request.body, duplex: "half" } : {}),
  } as RequestInit);
}

/** What @hono/node-server passes as the second fetch argument. */
type NodeBindings = { incoming?: { socket?: { remoteAddress?: string } } } | undefined;

export async function createServer(
  config: ServerConfig,
  overrides: { mailTransport?: MailTransport; assets?: Assets } = {},
): Promise<RfStudioServer> {
  const db = openDatabase(join(config.dataDir, "rfstudio.sqlite"));
  migrate(db);
  const files = new FileStore(config.dataDir);
  const swept = files.sweepTemporaryFiles();
  if (swept > 0) console.log(`Removed ${swept} incomplete temporary file(s) from an earlier crash`);
  const ledger = new LedgerStore(db, files);
  let mail: { from: string; transport: MailTransport } | undefined;
  if (config.smtp) {
    if (!validSender(config.smtp.from))
      throw new ConfigError("RF_STUDIO_EMAIL_FROM must be an address or 'Name <address>'");
    mail = {
      from: config.smtp.from,
      transport: overrides.mailTransport ?? (await createSmtpTransport(config.smtp.url)),
    };
  }
  const email = createAuthEmail({ publicUrl: config.publicUrl, ...(mail ? { mail } : {}) });
  const auth = createAuth({
    publicUrl: config.publicUrl,
    authSecret: config.authSecret,
    db,
    email,
  });
  // Better Auth finishes its startup writes (OAuth resource seeding) asynchronously. Wait, so
  // failures surface before the server listens and close() never races them.
  await auth.$context;
  const assets =
    overrides.assets ??
    (config.webDir === undefined ? undefined : createStaticAssets(config.webDir));
  const app = createApp({
    publicUrl: config.publicUrl,
    ...(config.bootstrapToken === undefined ? {} : { bootstrapToken: config.bootstrapToken }),
    orgStorageQuotaBytes: config.orgStorageQuotaBytes,
    db,
    files,
    ledger,
    auth,
    email,
    ...(assets === undefined ? {} : { assets }),
  });
  return {
    app,
    db,
    ledger,
    files,
    auth,
    fetch: async (request, bindings) => {
      const peer = (bindings as NodeBindings)?.incoming?.socket?.remoteAddress;
      const ip = clientAddress(peer, request.headers.get("x-forwarded-for"), config.trustedProxies);
      return app.fetch(onPublicOrigin(request, config.publicUrl, ip));
    },
    close: () => db.close(),
  };
}
