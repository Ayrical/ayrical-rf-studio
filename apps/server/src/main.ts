import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { SERVER_VERSION } from "./app.js";
import { backupDataDir } from "./backup.js";
import { ConfigError, loadConfig } from "./config.js";
import { MigrationError } from "./db.js";
import { createServer } from "./server.js";

const USAGE = `Usage:
  node server.js                 Start the server (configuration from RF_STUDIO_* environment variables)
  node server.js backup <dir>    Copy the live data directory (RF_STUDIO_DATA_DIR) to <dir>`;

async function main(): Promise<void> {
  // Everything the server creates (database, WAL, blobs, checkpoints, secrets, backups) is
  // readable by the server user only.
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  if (command === "backup") {
    if (args.length !== 1) throw new ConfigError(USAGE);
    const dataDir = resolve(process.env.RF_STUDIO_DATA_DIR || "./data");
    const copied = await backupDataDir(dataDir, args[0] as string);
    console.log(`Backed up ${copied.join(", ")} from ${dataDir} to ${resolve(args[0] as string)}`);
    return;
  }
  if (command !== undefined) throw new ConfigError(USAGE);
  const config = loadConfig();
  const server = await createServer(config);
  const http = serve({ fetch: server.fetch, hostname: config.host, port: config.port }, (info) => {
    console.log(
      `Ayrical RF Studio server ${SERVER_VERSION} listening on ${info.address}:${info.port} as ${config.publicUrl} (data: ${config.dataDir})`,
    );
    if (config.smtp === undefined)
      console.log("Email is not configured: hand out invitation links from the API response.");
  });
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`${signal} received; finishing in-flight requests`);
    http.close(() => {
      server.close();
      process.exit(0);
    });
    // Do not hang on idle keep-alive clients; SQLite commits are synchronous and already durable.
    setTimeout(() => {
      server.close();
      process.exit(0);
    }, 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError || error instanceof MigrationError) {
    console.error(`Ayrical RF Studio server cannot start: ${error.message}`);
    process.exit(78);
  }
  console.error(error);
  process.exit(1);
});
