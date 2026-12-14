#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FORBIDDEN_MARKERS = Object.freeze([
  "demotiles.maplibre.org",
  "maps.googleapis.com",
  "maps.gstatic.com",
  "google.com/maps",
  "@googlemaps",
]);
const SCANNED_EXTENSIONS = new Set([".css", ".html", ".js"]);

function extension(path) {
  const index = path.lastIndexOf(".");
  return index < 0 ? "" : path.slice(index);
}

function listBundleFiles(root) {
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) files.push(...listBundleFiles(path));
    else if (SCANNED_EXTENSIONS.has(extension(path))) files.push(path);
  }
  return files.sort();
}

export function validateProductionBundle(root) {
  const bundleRoot = resolve(root);
  const files = listBundleFiles(bundleRoot);
  if (files.length === 0)
    throw new Error(`Production bundle contains no scannable assets: ${bundleRoot}`);

  const violations = [];
  for (const path of files) {
    const content = readFileSync(path, "utf8").toLowerCase();
    for (const marker of FORBIDDEN_MARKERS) {
      if (content.includes(marker)) violations.push(`${relative(bundleRoot, path)}: ${marker}`);
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `Production bundle contains forbidden network dependencies:\n${violations.join("\n")}`,
    );
  }
  return files;
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultBundleRoot = resolve(scriptDirectory, "../apps/web/dist");
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = validateProductionBundle(process.argv[2] ?? defaultBundleRoot);
  process.stdout.write(
    `Verified ${files.length} production assets contain no demo-tile or Google Maps dependencies.\n`,
  );
}
