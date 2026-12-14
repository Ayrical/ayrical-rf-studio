import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The browser and core tests share one independently generated TIFF fixture.
const generator = fileURLToPath(
  new URL("../../../packages/terrain-core/test/fixtures/generate-browser-cog.py", import.meta.url),
);
const result = spawnSync("python3", [generator], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
