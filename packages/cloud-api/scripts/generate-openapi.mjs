import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { serializeOpenApiDocument } from "../src/openapi.ts";

const outputPath = fileURLToPath(new URL("../openapi.json", import.meta.url));
await writeFile(outputPath, serializeOpenApiDocument(), "utf8");
const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
execFileSync(process.execPath, [biome, "format", "--write", outputPath], { stdio: "inherit" });
