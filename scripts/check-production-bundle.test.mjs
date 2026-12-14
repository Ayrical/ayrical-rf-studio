import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateProductionBundle } from "./check-production-bundle.mjs";

function bundleFixture(files) {
  const root = mkdtempSync(join(tmpdir(), "rfstudio-release-bundle-"));
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

test("accepts a network-free production bundle", () => {
  const root = bundleFixture({
    "index.html": '<script type="module" src="/assets/app.js"></script>',
    "assets/app.js": "const style={version:8,sources:{},layers:[]};",
  });
  assert.equal(validateProductionBundle(root).length, 2);
});

for (const marker of [
  "https://demotiles.maplibre.org/style.json",
  "https://maps.googleapis.com/maps/api/js",
  "https://maps.gstatic.com/mapfiles/example.png",
  "https://google.com/maps?q=0,0",
  "@googlemaps/js-api-loader",
]) {
  test(`rejects production marker ${marker}`, () => {
    const root = bundleFixture({ "assets/app.js": `const dependency=${JSON.stringify(marker)};` });
    assert.throws(() => validateProductionBundle(root), /forbidden network dependencies/);
  });
}
