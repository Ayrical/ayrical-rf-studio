import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const nativeRoot = join(root, "packages", "itm-native");
const result = spawnSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    join(nativeRoot, "Cargo.toml"),
    "--bin",
    "rfstudio-itm-helper",
  ],
  {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CARGO_TARGET_DIR: join(nativeRoot, "target") },
  },
);
if (result.status !== 0)
  throw new Error(`Native ITM helper build failed: ${result.stdout ?? ""}${result.stderr ?? ""}`);
const name = process.platform === "win32" ? "rfstudio-itm-helper.exe" : "rfstudio-itm-helper";
for (const app of ["cli", "mcp-server"]) {
  const destination = join(root, "apps", app, "native", `${process.platform}-${process.arch}`);
  mkdirSync(destination, { recursive: true });
  copyFileSync(join(nativeRoot, "target", "release", name), join(destination, name));
  if (process.platform !== "win32") chmodSync(join(destination, name), 0o755);
  copyFileSync(
    join(nativeRoot, "third_party", "ntia-itm", "LICENSE.md"),
    join(destination, "NTIA-ITM-LICENSE.md"),
  );
}
