import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "packages", "dataset-cache-native", "Cargo.toml");
const target = join(root, "packages", "dataset-cache-native", "target");
const executableName =
  process.platform === "win32" ? "rfstudio-dataset-helper.exe" : "rfstudio-dataset-helper";
const destinationDirectory = join(
  root,
  "apps",
  "cli",
  "native",
  `${process.platform}-${process.arch}`,
);
const destination = join(destinationDirectory, executableName);

const result = spawnSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    manifest,
    "--bin",
    "rfstudio-dataset-helper",
  ],
  { cwd: root, encoding: "utf8", env: { ...process.env, CARGO_TARGET_DIR: target } },
);
if (result.status !== 0) {
  throw new Error(
    `Native dataset helper build failed (${String(result.status)})\n${result.stdout ?? ""}${result.stderr ?? ""}`,
  );
}
mkdirSync(destinationDirectory, { recursive: true });
rmSync(destination, { force: true });
copyFileSync(join(target, "release", executableName), destination);
if (process.platform !== "win32") {
  const chmod = spawnSync("chmod", ["755", destination], { encoding: "utf8" });
  if (chmod.status !== 0)
    throw new Error(`Could not mark native dataset helper executable: ${chmod.stderr}`);
}

// The ITM binary ships beside the dataset helper on every CLI release platform.
await import("./build-itm-native-helper.mjs");
