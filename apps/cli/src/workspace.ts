import { createHash, randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FileProjectRepository, MAX_PROJECT_BYTES } from "@ayrical-rf/mcp-server/application";
import {
  appendRecordedTransaction,
  currentSnapshot,
  currentState,
  exportProjectJson,
  HistoryConflictError,
  importProjectJson,
} from "@ayrical-rf/project-core";
import { EXIT } from "./output.js";
import { runSplat, type SplatOptions } from "./splat.js";
import { CliError } from "./types.js";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".md": "text/plain",
};
type WorkspaceOptions = {
  uiDirectory?: string;
  splat?: SplatOptions;
};

function fail(response: ServerResponse, status: number, error: string) {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
}

async function serveAsset(path: string, root: string, response: ServerResponse) {
  const name = path === "/app/workspace" ? "index.html" : path.slice(1);
  const type = contentTypes[extname(name)];
  if (
    !type ||
    !/^(?:assets\/[\w.-]+|index\.html|favicon\.svg|ridge-link\.webp|legal\/NTIA-ITM-LICENSE\.md|font-licenses\.txt)$/u.test(
      name,
    )
  ) {
    return fail(response, 404, "Not found");
  }
  const data = await readFile(join(root, name)).catch(() => undefined);
  if (!data) return fail(response, 404, "Asset unavailable");
  response.writeHead(200, { "Content-Type": type }).end(data);
}

async function body(request: IncomingMessage, limit: number) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > limit) throw new RangeError("Request exceeds the workspace size limit");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function startWorkspace(file: string, options: WorkspaceOptions = {}) {
  const repository = new FileProjectRepository(file);
  const genesis = (await repository.load()).snapshots.find(
    ({ revision }) => revision === 0,
  )?.checksum;
  const root = options.uiDirectory ?? fileURLToPath(new URL("./web/", import.meta.url));
  await access(join(root, "index.html")).catch(() => {
    throw new CliError(
      "io_error",
      "The planner is missing. Run pnpm workspace:build or install a CLI package with the workspace included.",
      EXIT.io,
    );
  });
  const grant = randomBytes(32).toString("base64url");
  let studying = false;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader(
      "Content-Security-Policy",
      "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    );
    const { headers, method } = request;
    if (headers.host !== address || (headers.origin !== undefined && headers.origin !== origin)) {
      return fail(response, 403, "Use the local workspace address");
    }
    const path = request.url?.split("?")[0] ?? "";
    if (path !== "/workspace/project" && path !== "/workspace/splat") {
      if (method !== "GET" && method !== "HEAD") return fail(response, 405, "Method not allowed");
      return serveAsset(path, root, response);
    }
    if (headers.authorization !== `Bearer ${grant}`)
      return fail(response, 401, "Reopen the workspace from the CLI");
    const project = path === "/workspace/project";
    const read = project && method === "GET";
    if (!read && method !== (project ? "PUT" : "POST"))
      return fail(response, 405, "Method not allowed");
    const { ledger, contentSha256 } = await repository.loadForUpdate();
    if (!genesis || ledger.snapshots.find(({ revision }) => revision === 0)?.checksum !== genesis) {
      return fail(response, 409, "The file now holds a different project. Restart the workspace.");
    }
    const tag = `"${contentSha256}"`;
    if (read) {
      response.setHeader("ETag", tag);
      response.setHeader("X-Splat-Available", options.splat ? "1" : "0");
      if (headers["if-none-match"] === tag) return response.writeHead(304).end();
      return response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(exportProjectJson(ledger));
    }
    if (headers.origin !== origin) return fail(response, 403, "A local browser origin is required");
    if (headers["if-match"] !== tag)
      return fail(response, 409, "The project changed. Refresh before continuing.");
    if (!project) {
      if (!options.splat) return fail(response, 400, "Start the workspace with --splat-terrain");
      const input = JSON.parse(await body(request, 16384));
      if (studying) return fail(response, 429, "A SPLAT! study is already running");
      studying = true;
      try {
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const study = await runSplat(ledger, input, {
          ...options.splat,
          signal: controller.signal,
        });
        if ((await repository.loadForUpdate()).contentSha256 !== contentSha256)
          return fail(response, 409, "The project changed during the study. Run it again.");
        return response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(study));
      } finally {
        studying = false;
      }
    }
    const candidate = importProjectJson(await body(request, MAX_PROJECT_BYTES));
    const edit = candidate.transactions.at(-1);
    if (
      edit?.actorId !== "user:local" ||
      edit.actorType !== "human" ||
      candidate.transactions.length !== ledger.transactions.length + 1
    ) {
      return fail(response, 400, "Expected one browser edit from user:local");
    }
    // Replay only the new transaction against the on-disk history. The repository rechecks the digest under lock.
    const next = appendRecordedTransaction(ledger, edit, currentState(candidate));
    const digest = createHash("sha256").update(exportProjectJson(next, true)).digest("hex");
    await repository.save(next, currentSnapshot(ledger).revision, contentSha256);
    response.writeHead(204, { ETag: `"${digest}"` }).end();
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status =
        error instanceof HistoryConflictError ? 409 : error instanceof RangeError ? 413 : 400;
      fail(response, status, error instanceof Error ? error.message : "Workspace operation failed");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const binding = server.address();
  if (!binding || typeof binding === "string") throw new Error("Could not start a local workspace");
  const address = `127.0.0.1:${binding.port}`;
  const origin = `http://${address}`;
  return { server, url: `${origin}/app/workspace#${grant}` };
}
