#!/usr/bin/env node

/**
 * check-style-tokens — parses the Studio stylesheets and enforces the design-token
 * contract (see apps/web/src/studio/styles/tokens.css). It genuinely tokenizes the CSS
 * (strips comments, walks declarations); it does not grep for a magic marker.
 *
 * Two rules:
 *   1. TYPE FLOOR (no allowlist — this is the safety-critical gate). Every literal
 *      `font-size` must be on the type scale AND at or above the 11px floor.
 *      Safety-critical content (staleness alerts, model limitations, redaction
 *      warnings) rendered at 6.5-9px is exactly what the product refuses to hide;
 *      an engineer who cannot read a stale-calculation alert ships a stale link
 *      budget. `font-size: var(--text-*)` is the sanctioned form; a bare `0`
 *      (icon-only affordance, not text) is permitted.
 *   2. COLOUR LITERALS (shrink-only allowlist). Raw hex / rgb / rgba / hsl colours
 *      may live only in the token files. Every other stylesheet must reference
 *      semantic aliases. The allowlist names files not yet migrated; it may only
 *      get shorter.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The type scale, in px. Mirrors --text-xs..--text-metric in tokens.css.
export const TYPE_SCALE_PX = Object.freeze([11, 12, 13, 15, 18, 20]);
export const TYPE_FLOOR_PX = 11;

// Files permitted to hold raw colour literals: the token source(s) only.
// Shrink-only. Paths are POSIX-relative to the scanned root.
export const COLOUR_LITERAL_ALLOWLIST = Object.freeze(["styles/tokens.css"]);

const COMMENT = /\/\*[\s\S]*?\*\//g;
// A colour literal: #hex (3-8 hex digits) or a functional colour notation.
const HEX = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/g;
const FUNCTIONAL_COLOUR = /\b(?:rgba?|hsla?)\(/g;
// font-size declarations, and sizes embedded in the `font:` shorthand.
const FONT_SIZE = /font-size\s*:\s*([^;}]+)/g;
const FONT_SHORTHAND = /(?:^|[;{])\s*font\s*:\s*([^;}]+)/g;
const LENGTH = /(-?\d*\.?\d+)(px|rem)\b/;

function stripComments(css) {
  return css.replace(COMMENT, "");
}

function toPx(value, unit) {
  return unit === "rem" ? value * 16 : value;
}

/** Extract the numeric px size from a font-size / font value, or null if it is a
 *  token reference (`var(...)`), a keyword, or otherwise not a bare length. */
function literalPx(rawValue) {
  const value = rawValue.trim();
  if (value.includes("var(")) return null; // sanctioned: references a scale token
  if (value === "0") return 0; // icon-only affordance, not text
  const match = value.match(LENGTH);
  if (!match) return null; // keywords (inherit/smaller/…) — not our concern
  return toPx(Number.parseFloat(match[1]), match[2]);
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function listCssFiles(root) {
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) files.push(...listCssFiles(path));
    else if (path.endsWith(".css")) files.push(path);
  }
  return files.sort();
}

/**
 * Scan one stylesheet. `allowColourLiterals` skips the colour rule for token files.
 * Returns { fontSize: string[], colour: string[] } of human-readable violations.
 */
export function scanStylesheet(relativePath, source, allowColourLiterals) {
  const css = stripComments(source);
  const fontSize = [];
  const colour = [];

  const checkSize = (rawValue, index) => {
    const px = literalPx(rawValue);
    if (px === null || px === 0) return;
    const where = `${relativePath}:${lineOf(css, index)}`;
    if (px < TYPE_FLOOR_PX) {
      fontSize.push(`${where}: font-size ${px}px is below the ${TYPE_FLOOR_PX}px floor`);
    } else if (!TYPE_SCALE_PX.includes(px)) {
      fontSize.push(
        `${where}: font-size ${px}px is off the type scale (${TYPE_SCALE_PX.join("/")}px)`,
      );
    }
  };

  for (const match of css.matchAll(FONT_SIZE)) checkSize(match[1], match.index ?? 0);
  for (const match of css.matchAll(FONT_SHORTHAND)) checkSize(match[1], match.index ?? 0);

  if (!allowColourLiterals) {
    for (const match of css.matchAll(HEX)) {
      colour.push(`${relativePath}:${lineOf(css, match.index ?? 0)}: colour literal ${match[0]}`);
    }
    for (const match of css.matchAll(FUNCTIONAL_COLOUR)) {
      const snippet = css.slice(match.index ?? 0, (match.index ?? 0) + 24).split(/[\n;}]/)[0];
      colour.push(
        `${relativePath}:${lineOf(css, match.index ?? 0)}: colour literal ${snippet.trim()}…`,
      );
    }
  }

  return { fontSize, colour };
}

export function collectStyleViolations(root) {
  const scanned = resolve(root);
  const files = listCssFiles(scanned);
  if (files.length === 0) throw new Error(`No stylesheets found under ${scanned}`);
  const allowlist = new Set(COLOUR_LITERAL_ALLOWLIST);
  const violations = { fontSize: [], colour: [] };
  for (const path of files) {
    const rel = relative(scanned, path).split("\\").join("/");
    const result = scanStylesheet(rel, readFileSync(path, "utf8"), allowlist.has(rel));
    violations.fontSize.push(...result.fontSize);
    violations.colour.push(...result.colour);
  }
  return { files, ...violations };
}

export function validateStyleTokens(root) {
  const { files, fontSize, colour } = collectStyleViolations(root);
  const problems = [...fontSize, ...colour];
  if (problems.length > 0) {
    throw new Error(
      `Design-token contract violated (${problems.length}):\n${problems.join("\n")}\n\n` +
        "Fix: reference tokens from apps/web/src/studio/styles/tokens.css. See that file's header.",
    );
  }
  return files;
}

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultRoot = resolve(scriptDirectory, "../apps/web/src/studio");
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = validateStyleTokens(process.argv[2] ?? defaultRoot);
  process.stdout.write(
    `Verified ${files.length} stylesheets: type floor ${TYPE_FLOOR_PX}px and token-only colours.\n`,
  );
}
