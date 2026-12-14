import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  collectStyleViolations,
  scanStylesheet,
  TYPE_FLOOR_PX,
  validateStyleTokens,
} from "./check-style-tokens.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const studioSource = resolve(scriptDirectory, "../apps/web/src/studio");

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "rfstudio-style-tokens-"));
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

// --- The live gate: the shipped stylesheets must satisfy the contract. This is
//     what makes CI enforcement real rather than aspirational. ---
test("Studio stylesheets satisfy the token contract", () => {
  assert.doesNotThrow(() => validateStyleTokens(studioSource));
});

// --- Type floor: safety-critical text can never regress below 11px. ---
test(`font-size below ${TYPE_FLOOR_PX}px is rejected`, () => {
  const { fontSize } = scanStylesheet(".css", ".alert { font-size: 7px; }", false);
  assert.equal(fontSize.length, 1);
  assert.match(fontSize[0], /below the 11px floor/);
});

test("half-pixel and off-scale sizes are rejected even above the floor", () => {
  const { fontSize } = scanStylesheet(
    ".css",
    ".x { font-size: 14px; } .y { font-size: 12.5px; }",
    false,
  );
  assert.equal(fontSize.length, 2);
  for (const message of fontSize) assert.match(message, /off the type scale/);
});

test("on-scale sizes and token references pass", () => {
  const { fontSize } = scanStylesheet(
    ".css",
    ".a { font-size: 11px; } .b { font-size: var(--text-sm); } .c { font-size: 20px; }",
    false,
  );
  assert.equal(fontSize.length, 0);
});

test("font-size is rem-aware (0.5rem = 8px fails, 0.6875rem = 11px passes)", () => {
  assert.equal(scanStylesheet(".css", ".a { font-size: 0.5rem; }", false).fontSize.length, 1);
  assert.equal(scanStylesheet(".css", ".a { font-size: 0.6875rem; }", false).fontSize.length, 0);
});

test("font-size: 0 (icon-only affordance) is permitted", () => {
  assert.equal(scanStylesheet(".css", ".icon-only { font-size: 0; }", false).fontSize.length, 0);
});

test("sizes inside the font shorthand are also checked", () => {
  const { fontSize } = scanStylesheet(".css", ".a { font: 9px/1.4 sans-serif; }", false);
  assert.equal(fontSize.length, 1);
  assert.match(fontSize[0], /below the 11px floor/);
});

// --- Colour literals: only token files may hold raw colours. ---
test("hex and rgba literals are rejected outside token files", () => {
  const { colour } = scanStylesheet(
    "styles.css",
    ".a { color: #e5a69e; background: rgba(99, 230, 181, 0.12); }",
    false,
  );
  assert.equal(colour.length, 2);
});

test("token references are not colour literals", () => {
  const { colour } = scanStylesheet(
    "styles.css",
    ".a { color: var(--text); border-color: var(--status-danger-border); }",
    false,
  );
  assert.equal(colour.length, 0);
});

test("SVG url references (#id) are not mistaken for hex colours", () => {
  const { colour } = scanStylesheet(".css", ".a { fill: url(#gradientId); }", false);
  assert.equal(colour.length, 0);
});

test("allowlisted token file may hold raw colours", () => {
  const { colour } = scanStylesheet("styles/tokens.css", ":root { --x: #07100d; }", true);
  assert.equal(colour.length, 0);
});

// --- End-to-end over a fixture tree. ---
test("collectStyleViolations walks the tree and honours the allowlist", () => {
  const root = fixture({
    "styles/tokens.css": ":root { --bg: #07100d; --text-xs: 11px; }",
    "styles.css": ".ok { color: var(--bg); font-size: var(--text-xs); }",
    "components/Bad.css": ".bad { color: #123456; font-size: 8px; }",
  });
  const { colour, fontSize } = collectStyleViolations(root);
  assert.equal(colour.length, 1);
  assert.match(colour[0], /components\/Bad\.css/);
  assert.equal(fontSize.length, 1);
  assert.match(fontSize[0], /components\/Bad\.css/);
});
