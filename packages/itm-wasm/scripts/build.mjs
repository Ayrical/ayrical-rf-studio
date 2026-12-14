import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const compiler = spawnSync("emcc", ["--version"], { encoding: "utf8" });
if (compiler.status !== 0 || !compiler.stdout.includes("4.0.23")) {
  throw new Error("Activate pinned Emscripten 4.0.23 before building (see README.md)");
}
const native = fileURLToPath(new URL("../../itm-native/", import.meta.url));
const metadata = spawnSync(
  "cargo",
  [
    "+1.97.0",
    "metadata",
    "--locked",
    "--no-deps",
    "--format-version",
    "1",
    "--manifest-path",
    `${native}Cargo.toml`,
  ],
  { encoding: "utf8" },
);
if (metadata.status !== 0) throw metadata.error ?? new Error(metadata.stderr);
const targetDirectory = JSON.parse(metadata.stdout).target_directory;
const dist = new URL("../dist/", import.meta.url);
const flags = [
  "-C",
  "link-arg=-sMODULARIZE=1",
  "-C",
  "link-arg=-sEXPORT_ES6=1",
  "-C",
  "link-arg=-sENVIRONMENT=web,worker",
  "-C",
  "link-arg=-sALLOW_MEMORY_GROWTH=1",
  "-C",
  "link-arg=-sMAXIMUM_MEMORY=134217728",
  "-C",
  "link-arg=-sFILESYSTEM=0",
  "-C",
  "link-arg=-sEXPORTED_FUNCTIONS=_rfstudio_itm_calculate,_rfstudio_itm_free_response,_malloc,_free",
  "-C",
  "link-arg=-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8",
];
const result = spawnSync(
  "cargo",
  [
    "+1.97.0",
    "rustc",
    "--locked",
    "--release",
    "--manifest-path",
    `${native}Cargo.toml`,
    "--target",
    "wasm32-unknown-emscripten",
    "--features",
    "wasm",
    "--bin",
    "rfstudio-itm-wasm",
    "--",
    ...flags,
  ],
  { stdio: "inherit" },
);
if (result.status !== 0) process.exit(result.status ?? 1);
mkdirSync(dist, { recursive: true });
for (const [source, target] of [
  ["rfstudio-itm-wasm.js", "itm.mjs"],
  ["rfstudio_itm_wasm.wasm", "rfstudio_itm_wasm.wasm"],
]) {
  copyFileSync(
    join(targetDirectory, "wasm32-unknown-emscripten", "release", source),
    new URL(target, dist),
  );
}

copyFileSync(`${native}third_party/ntia-itm/LICENSE.md`, new URL("NTIA-LICENSE.md", dist));
