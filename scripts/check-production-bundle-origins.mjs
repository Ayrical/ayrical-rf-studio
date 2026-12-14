#!/usr/bin/env node

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const APPROVED_OPERATIONAL_ORIGINS = Object.freeze([
  "https://basemap.nationalmap.gov",
  "https://epqs.nationalmap.gov",
  "https://elevation-tiles-prod.s3.amazonaws.com",
  "https://tnmaccess.nationalmap.gov",
]);

const EXECUTABLE_TEXT_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".mjs"]);
const URL_PATTERN = /(?:https?|wss?):\/\/[^\s"'`()<>\\]+/gi;
const SCHEMA_REFERENCE =
  /^https?:\/\/(?:json-schema\.org|schema\.tauri\.app|www\.w3\.org|www\.opengis\.net)(?:\/|$)/i;
const EXACT_SCHEMA_REFERENCES = new Set([
  "http://earth.google.com/kml/2.0",
  "http://earth.google.com/kml/2.1",
  "http://earth.google.com/kml/2.2",
  "http://www.google.com/kml/ext/2.2",
]);
const EXACT_DIAGNOSTIC_REFERENCES = new Set([
  "https://wiki.openstreetmap.org/wiki/This_map_requires_WebGL",
]);
const LICENSE_REFERENCE = /\/(?:licen[cs]e|copying)(?:[./#?-]|$)/i;
const FORBIDDEN_OPERATIONAL_ORIGINS = new Set(["https://demotiles.maplibre.org"]);
// Citation origins only. These appear as catalog provenance — the document a specification
// value was read from — and are never fetched by the application. Adding one here does NOT
// permit a network call: operational origins are the separate, much tighter list above, and
// runtime network permissions are independent of this static inventory.
const APPROVED_INFORMATIONAL_ORIGINS = new Set([
  "https://docs.overturemaps.org",
  "https://gis.apfo.usda.gov",
  "https://github.com",
  "https://overturemaps.org",
  "https://www.fpacbc.usda.gov",
  "https://www.itu.int",
  "https://www.law.cornell.edu",
  "https://www.mrlc.gov",
  "https://www.ncei.noaa.gov",
  "https://www.noaa.gov",
  "https://www.usa.gov",
  "https://www.usda.gov",
  "https://www.usgs.gov",
]);
const APPROVED_INFORMATIONAL_REFERENCES = new Set([
  "https://github.com/NTIA/itm",
  // Datum provenance only; browser raster bytes come from authenticated project blobs.
  "https://dataspace.copernicus.eu/sites/default/files/media/files/2024-06/geo1988-copernicusdem-spe-002_producthandbook_i5.0.pdf",
]);
const APPROVED_USER_NAVIGATION = new Set([
  "https://maplibre.org/",
  "https://github.com/Ayrical/ayrical-rf-studio",
  "https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/agent-guide.md",
  "https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/first-link.md",
  "https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/user-guide.md",
  "https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/splat.md",
]);
const INERT_CLASSIFICATIONS = new Set([
  "diagnostic-reference",
  "informational-metadata",
  "license-comment",
  "schema-identifier",
  "parser-base",
  "user-navigation",
]);

function inertClassification(content, index, reference) {
  if (SCHEMA_REFERENCE.test(reference) || EXACT_SCHEMA_REFERENCES.has(reference))
    return "schema-identifier";
  if (EXACT_DIAGNOSTIC_REFERENCES.has(reference)) return "diagnostic-reference";
  if (APPROVED_INFORMATIONAL_REFERENCES.has(reference)) return "informational-metadata";
  const prefix = content.slice(Math.max(0, index - 200), index);
  const suffix = content.slice(index + reference.length, index + reference.length + 500);
  // apps/web/src/api/browserAuth.ts signInDestination uses this reserved parser base/comparison.
  if (
    reference === "https://studio.invalid" &&
    (/new URL\([^,;]+,\s*["']$/.test(prefix) || /\.origin\s*===\s*["']$/.test(prefix))
  )
    return "parser-base";
  // React Router createURL's no-window fallback is overwritten from window.location in the browser.
  // Keep this contextual: a fetch to localhost must still fail the operational-origin policy.
  if (
    reference === "http://localhost" &&
    /\blet \w+=["']$/.test(prefix) &&
    suffix.includes("No window.location.(origin|href) available to create URL") &&
    /new URL\(\w+,\w+\)/.test(suffix)
  )
    return "parser-base";
  if (
    reference === "https://github.com/geotiffjs/geotiff.js/issues" &&
    prefix.endsWith("Please report if you get this message to ")
  )
    return "diagnostic-reference";
  const inBlockComment = prefix.lastIndexOf("/*") > prefix.lastIndexOf("*/");
  const linePrefix = prefix.slice(prefix.lastIndexOf("\n") + 1);
  if (
    (LICENSE_REFERENCE.test(reference) ||
      prefix.includes("@license") ||
      (reference === "https://github.com/nodeca/pako" &&
        /\/\*! pako [0-9.]+ $/.test(prefix) &&
        /^ @license \(MIT AND Zlib\) \*\//.test(suffix))) &&
    (inBlockComment || linePrefix.includes("//"))
  )
    return "license-comment";
  if (
    APPROVED_INFORMATIONAL_ORIGINS.has(new globalThis.URL(reference).origin) &&
    // Both `uri: "https://…"` and the JSON-quoted `"uri":"https://…"` that survives a
    // bundled catalog import. The field name still has to be a recognised metadata key,
    // so a bare URL sitting in executable position is never reclassified as inert.
    /\b(?:url|website|termsUrl|landingPage|sourceUri|metadataEndpoint|downloadEndpoint|uri)["']?:\s*["']?$/.test(
      prefix,
    )
  )
    return "informational-metadata";
  if (APPROVED_USER_NAVIGATION.has(reference) && /(?:href[=:]|\.href=)\s*["']?$/.test(prefix))
    return "user-navigation";
  if (
    reference.startsWith("https://react.dev/errors/") ||
    /(?:See |documentation[^"']*)["']?$/.test(prefix)
  )
    return "diagnostic-reference";
  return undefined;
}

// Every regular file ships inside the browser distribution, so every regular file
// belongs in the integrity inventory: a swapped font or image can misrepresent
// engineering values just as effectively as a swapped script. URL/origin
// scanning stays restricted to the executable text assets.
function filesUnder(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`Production bundle contains symlink ${path}.`);
    if (entry.isDirectory()) files.push(...filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function productionBundleInventoryDigest(assets) {
  const canonical = assets
    .map((asset) => `${asset.path}\0${asset.bytes}\0${asset.sha256}\n`)
    .join("");
  return createHash("sha256")
    .update("rfstudio-web-bundle-inventory-v2\n")
    .update(canonical)
    .digest("hex");
}

function normalizedLiteralSource(content) {
  let normalized = content
    .replace(/\\u002f/gi, "/")
    .replace(/\\x2f/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/\$\{\s*(["'])([^"'\\]+)\1\s*\}/g, "$2");
  for (let pass = 0; pass < 4; pass += 1) {
    const joined = normalized.replace(/["'`]\s*\+\s*["'`]/g, "");
    if (joined === normalized) break;
    normalized = joined;
  }
  return normalized;
}

export function scanProductionBundle(bundleDirectory) {
  const root = resolve(bundleDirectory);
  const files = filesUnder(root).sort((left, right) => left.localeCompare(right));
  if (!files.some((path) => EXECUTABLE_TEXT_EXTENSIONS.has(extname(path))))
    throw new Error("Production web bundle contains no executable text assets.");
  const operationalOrigins = new Set();
  const inertReferences = new Map();
  const violations = [];
  const assets = files.map((path) => {
    if (!EXECUTABLE_TEXT_EXTENSIONS.has(extname(path))) {
      return {
        path: relative(root, path).split(sep).join("/"),
        bytes: statSync(path).size,
        sha256: sha256(path),
      };
    }
    const content = readFileSync(path, "utf8");
    const literalSource = normalizedLiteralSource(content);
    for (const match of literalSource.matchAll(URL_PATTERN)) {
      const reference = match[0].replace(/[),.;]+$/, "");
      // zod v4's IPv6/hostname validators build local URL-parse probes whose entire
      // bracketed host is a single template placeholder (`http://[${value}]`). They are
      // parse probes, never fetched, and name no concrete origin; the placeholder spelling
      // is minifier-assigned, so match the shape rather than exact strings. Any template
      // reference with concrete origin characters around the placeholder still fails.
      if (/^https?:\/\/\[\$\{[^}]{1,60}\}\]$/.test(reference)) continue;
      let origin;
      try {
        origin = new globalThis.URL(reference).origin;
      } catch {
        violations.push(`${relative(root, path)}: malformed URL ${reference}`);
        continue;
      }
      const classification = inertClassification(literalSource, match.index, reference);
      if (APPROVED_OPERATIONAL_ORIGINS.includes(origin)) operationalOrigins.add(origin);
      else if (classification && !FORBIDDEN_OPERATIONAL_ORIGINS.has(origin))
        inertReferences.set(`${classification}\0${reference}`, { reference, classification });
      else violations.push(`${relative(root, path)}: unapproved operational origin ${origin}`);
    }
    return {
      path: relative(root, path).split(sep).join("/"),
      bytes: statSync(path).size,
      sha256: sha256(path),
    };
  });
  if (violations.length > 0) {
    throw new Error(
      `Production bundle origin policy failed:\n${[...new Set(violations)].join("\n")}`,
    );
  }
  return {
    schemaVersion: 3,
    policyVersion: 3,
    approvedOperationalOrigins: [...operationalOrigins].sort(),
    inertReferences: [...inertReferences.values()].sort((left, right) =>
      `${left.classification}:${left.reference}`.localeCompare(
        `${right.classification}:${right.reference}`,
      ),
    ),
    assets,
    inventorySha256: productionBundleInventoryDigest(assets),
  };
}

export function validateProductionBundleOriginEvidence(evidence, bundleDirectory) {
  const keys = Object.keys(evidence ?? {}).sort();
  const expected = [
    "approvedOperationalOrigins",
    "assets",
    "inventorySha256",
    "inertReferences",
    "policyVersion",
    "schemaVersion",
  ].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expected))
    throw new Error("Production bundle origin evidence has unexpected or missing fields.");
  if (evidence.schemaVersion !== 3 || evidence.policyVersion !== 3)
    throw new Error("Production bundle origin evidence schema or policy is unsupported.");
  if (
    !Array.isArray(evidence.approvedOperationalOrigins) ||
    evidence.approvedOperationalOrigins.some(
      (origin) => !APPROVED_OPERATIONAL_ORIGINS.includes(origin),
    )
  )
    throw new Error("Production bundle evidence contains an unapproved operational origin.");
  if (!Array.isArray(evidence.inertReferences))
    throw new Error("Production bundle inert-reference evidence must be an array.");
  for (const inert of evidence.inertReferences) {
    if (
      JSON.stringify(Object.keys(inert ?? {}).sort()) !==
        JSON.stringify(["classification", "reference"]) ||
      !INERT_CLASSIFICATIONS.has(inert.classification)
    )
      throw new Error("Production bundle evidence misclassifies a URL as inert.");
    let origin;
    try {
      origin = new globalThis.URL(inert.reference).origin;
    } catch {
      throw new Error("Production bundle inert-reference URL is invalid.");
    }
    if (FORBIDDEN_OPERATIONAL_ORIGINS.has(origin))
      throw new Error("Production bundle evidence labels a forbidden operational origin as inert.");
  }
  if (!Array.isArray(evidence.assets) || evidence.assets.length === 0)
    throw new Error("Production bundle evidence contains no scanned assets.");
  const paths = new Set();
  for (const asset of evidence.assets) {
    const assetKeys = Object.keys(asset ?? {}).sort();
    if (JSON.stringify(assetKeys) !== JSON.stringify(["bytes", "path", "sha256"]))
      throw new Error("Production bundle asset evidence is malformed.");
    if (
      typeof asset.path !== "string" ||
      !asset.path ||
      asset.path.includes("\\") ||
      asset.path.split("/").some((segment) => !segment || segment === "." || segment === "..")
    )
      throw new Error("Production bundle asset path is unsafe.");
    if (paths.has(asset.path)) throw new Error(`Duplicate production bundle asset ${asset.path}.`);
    paths.add(asset.path);
    if (
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 0 ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)
    )
      throw new Error(`Production bundle asset metadata is invalid for ${asset.path}.`);
  }
  if (
    !/^[a-f0-9]{64}$/.test(evidence.inventorySha256) ||
    evidence.inventorySha256 !== productionBundleInventoryDigest(evidence.assets)
  )
    throw new Error("Production bundle inventory digest is invalid.");
  if (bundleDirectory) {
    const actual = scanProductionBundle(bundleDirectory);
    if (JSON.stringify(actual) !== JSON.stringify(evidence)) {
      throw new Error(
        "Production bundle origin evidence does not match the supplied executable assets.",
      );
    }
  }
  return evidence;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.slice(2).some((argument) => argument === "--help" || argument === "-h")) {
    process.stdout.write(
      "Usage: check-production-bundle-origins.mjs [web-bundle-directory] [output-json]\n",
    );
    process.exit(0);
  }
  const bundleDirectory = process.argv[2] ?? "apps/web/dist";
  const evidence = scanProductionBundle(bundleDirectory);
  validateProductionBundleOriginEvidence(evidence);
  const outputPath = process.argv[3];
  if (outputPath) writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(
    `Verified ${evidence.assets.length} production asset(s) contain no unapproved operational network origins.\n`,
  );
}
