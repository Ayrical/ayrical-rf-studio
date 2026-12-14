import { readFile } from "node:fs/promises";
import { sha256Hex } from "@ayrical-rf/import-core";
import { describe, expect, it } from "vitest";
import { BoundedCogPool } from "../src/cog-decoder.js";
import { openCog } from "../src/cog-reader.js";
import type { ProjectCogSource } from "../src/cog-types.js";

async function reader(name: string, mutate?: (bytes: Uint8Array) => void) {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/${name}.tif`, import.meta.url)));
  mutate?.(bytes);
  const source: ProjectCogSource = {
    kind: "project-cog-v1",
    projectId: "project",
    name,
    sha256: sha256Hex(bytes),
    byteSize: bytes.length,
    retrievedAt: "2026-09-21T00:00:00.000Z",
    surface: "terrain",
    release: "fixture",
    vertical: { crs: 5703, units: "metre", basis: "tiff" },
  };
  return openCog(source, async (offset, length) => bytes.slice(offset, offset + length), {
    decodedBytes: 0,
  });
}

describe("bounded TIFF decoding", () => {
  it.each([
    "deflate-predictor2",
    "deflate-predictor3",
  ])("preserves exact elevations through %s and both source tiles", async (name) => {
    const cog = await reader(name);
    try {
      expect((await cog.sample(-96.9995, 34.9995)).elevationMeters).toBe(1500);
      expect((await cog.sample(-96.9795, 34.9995)).elevationMeters).toBe(1520);
      expect((await cog.sample(-96.9795, 34.9875)).elevationMeters).toBe(2720);
    } finally {
      await cog.close();
    }
  });
  it("stops compressed expansion at the declared tile capacity", async () => {
    const cog = await reader("deflate-bomb");
    try {
      await expect(cog.sample(-96.9995, 34.9995)).rejects.toThrow(
        "Deflate output exceeds declared tile size",
      );
    } finally {
      await cog.close();
    }
  });
  it("refuses sparse blocks instead of geotiff's implicit zero elevations", async () => {
    const cog = await reader("browser-cog", (bytes) => {
      const view = new DataView(bytes.buffer);
      for (let i = 0; i < view.getUint16(8, true); i++) {
        const entry = 10 + 12 * i;
        if (view.getUint16(entry, true) === 325)
          view.setUint32(view.getUint32(entry + 8, true), 0, true);
      }
    });
    try {
      await expect(cog.sample(-96.9995, 34.9995)).rejects.toThrow("sparse or missing tile");
    } finally {
      await cog.close();
    }
  });
  it("refuses decoder methods whose expansion is not bounded", () => {
    const pool = new BoundedCogPool(1024);
    expect(() =>
      pool.bindParameters(5, {
        tileWidth: 16,
        tileHeight: 16,
        predictor: 1,
        bitsPerSample: 32,
        planarConfiguration: 1,
      }),
    ).toThrow("no bounded decoder");
  });
});
