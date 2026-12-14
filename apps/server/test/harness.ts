import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { type AppServices, createApp } from "../src/app.js";
import type { CloudAuth } from "../src/auth.js";
import { createAuthEmail, type MailTransport } from "../src/auth-email.js";
import type { ServerConfig } from "../src/config.js";
import { type Db, migrate, openDatabase } from "../src/db.js";
import { FileStore } from "../src/files.js";
import { LedgerStore } from "../src/ledger.js";
import { createServer, type RfStudioServer } from "../src/server.js";

/** Hono's `app.request(path)` resolves paths against this origin. */
export const ORIGIN = "http://localhost";
export const TEST_AUTH_SECRET = "test-auth-secret-that-is-at-least-32-characters";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A fresh data directory removed after the current test. */
export function tempDataDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "rfstudio-server-test-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export interface TestStorage {
  dataDir: string;
  db: Db;
  files: FileStore;
  ledger: LedgerStore;
}

/** A migrated database and file store in a temporary data directory. */
export function testStorage(): TestStorage {
  const dataDir = tempDataDir();
  const db = openDatabase(join(dataDir, "rfstudio.sqlite"));
  cleanups.push(() => db.close());
  migrate(db);
  const files = new FileStore(dataDir);
  return { dataDir, db, files, ledger: new LedgerStore(db, files) };
}

/** Auth is never consulted when a test supplies its own principal resolver. */
export const fakeAuth = { handler: () => new Response() } as unknown as CloudAuth;

/** The app over test storage, with a fake auth service unless the test supplies one. */
export function testApp(storage: TestStorage, overrides: Partial<AppServices> = {}) {
  return createApp({
    publicUrl: ORIGIN,
    orgStorageQuotaBytes: 1024 * 1024 * 1024,
    email: createAuthEmail({ publicUrl: ORIGIN }),
    auth: fakeAuth,
    ...storage,
    ...overrides,
  });
}

/** The fully wired server (real Better Auth) over a temporary data directory. */
export async function testServer(
  options: Partial<Pick<ServerConfig, "bootstrapToken" | "orgStorageQuotaBytes" | "publicUrl">> & {
    mail?: { from: string; transport: MailTransport };
    dataDir?: string;
  } = {},
): Promise<RfStudioServer & { dataDir: string }> {
  const dataDir = options.dataDir ?? tempDataDir();
  const server = await createServer(
    {
      publicUrl: options.publicUrl ?? ORIGIN,
      dataDir,
      host: "127.0.0.1",
      port: 0,
      authSecret: TEST_AUTH_SECRET,
      orgStorageQuotaBytes: options.orgStorageQuotaBytes ?? 1024 * 1024 * 1024,
      ...(options.bootstrapToken === undefined ? {} : { bootstrapToken: options.bootstrapToken }),
      ...(options.mail === undefined
        ? {}
        : { smtp: { url: "smtp://unused", from: options.mail.from } }),
    },
    options.mail === undefined ? {} : { mailTransport: options.mail.transport },
  );
  cleanups.push(() => server.close());
  return { ...server, dataDir };
}

/** Insert users, organizations and memberships directly. Timestamps are Unix seconds. */
export function seed(
  db: Db,
  rows: {
    users?: Array<{ id: string; email?: string; name?: string; role?: string }>;
    organizations?: Array<{ id: string; name?: string; slug?: string }>;
    members?: Array<{ id?: string; orgId: string; userId: string; role: string }>;
  },
): void {
  db.transaction(() => {
    for (const user of rows.users ?? [])
      db.prepare(
        "INSERT INTO user (id,name,email,email_verified,created_at,updated_at,role) VALUES (?,?,?,1,1,1,?)",
      ).run(
        user.id,
        user.name ?? user.id,
        user.email ?? `${user.id}@example.com`,
        user.role ?? null,
      );
    for (const org of rows.organizations ?? [])
      db.prepare("INSERT INTO organization (id,name,slug,created_at) VALUES (?,?,?,1)").run(
        org.id,
        org.name ?? org.id,
        org.slug ?? org.id,
      );
    for (const member of rows.members ?? [])
      db.prepare("INSERT INTO member VALUES (?,?,?,?,1)").run(
        member.id ?? `${member.orgId}:${member.userId}`,
        member.orgId,
        member.userId,
        member.role,
      );
  })();
}
