import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Shared by the local browser smokes: a real server process on disposable storage.
const serverDirectory = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(serverDirectory, "../..");

/** Bundle the server and start it serving the built web client (build apps/web first). */
export async function startLocalServer({ port, origin, dataDir, bootstrapToken }) {
  const build = spawnSync("pnpm", ["build"], { cwd: serverDirectory, encoding: "utf8" });
  if (build.status !== 0) throw new Error(build.stderr || build.stdout);
  const child = spawn(process.execPath, [resolve(serverDirectory, "dist/server.js")], {
    env: {
      ...process.env,
      RF_STUDIO_PUBLIC_URL: origin,
      HOST: "127.0.0.1",
      PORT: String(port),
      RF_STUDIO_DATA_DIR: dataDir,
      RF_STUDIO_WEB_DIR: resolve(root, "apps/web/dist"),
      RF_STUDIO_BOOTSTRAP_TOKEN: bootstrapToken,
    },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume();
  child.stderr.resume();
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      if ((await fetch(`${origin}/api/v1/instance`)).ok) return child;
    } catch {}
    if (child.exitCode !== null) throw new Error(`Local server exited with ${child.exitCode}`);
    if (Date.now() > deadline) throw new Error("Local server did not start");
    await new Promise((done) => setTimeout(done, 200));
  }
}

export function stopLocalServer(child) {
  if (!child) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {}
}

/** Create the instance owner and first organization through the one-time bootstrap route. */
export async function bootstrapLocalOwner(origin, token, owner) {
  const response = await fetch(`${origin}/api/v1/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, ...owner }),
  });
  const body = await response.json();
  if (response.status !== 201) throw new Error(`Bootstrap failed: ${JSON.stringify(body)}`);
  return body;
}
