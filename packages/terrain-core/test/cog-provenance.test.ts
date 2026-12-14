import { readFile } from "node:fs/promises";
import { sha256Hex } from "@ayrical-rf/import-core";
import { describe, expect, it } from "vitest";
import {
  assertCogSource,
  COPERNICUS_HANDBOOK,
  openCog,
  type ProjectCogSource,
} from "../src/index.js";

async function sourceWithoutVerticalKeys() {
  const bytes = new Uint8Array(
    await readFile(new URL("./fixtures/geographic-area.tif", import.meta.url)),
  );
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint16(8, true); i++) {
    const entry = 10 + i * 12;
    if (view.getUint16(entry, true) === 34735) {
      const offset = view.getUint32(entry + 8, true);
      view.setUint16(offset + 6, 4, true);
      view.setUint32(entry + 4, 20, true);
    }
  }
  const source: ProjectCogSource = {
    kind: "project-cog-v1",
    projectId: "project",
    sha256: sha256Hex(bytes),
    byteSize: bytes.length,
    name: "declared DEM",
    surface: "unknown",
    retrievedAt: "2026-09-21T00:00:00.000Z",
    vertical: { crs: 5703, units: "metre", basis: "tiff" },
  };
  return { bytes, source };
}
describe("truthful COG datum provenance", () => {
  it("does not pretend omitted TIFF vertical keys are embedded declarations", async () => {
    const { bytes, source } = await sourceWithoutVerticalKeys();
    await expect(
      openCog(source, async (offset, length) => bytes.slice(offset, offset + length), {
        decodedBytes: 0,
      }),
    ).rejects.toThrow("absent");
    const declared = {
      ...source,
      vertical: { ...source.vertical, basis: "user-declared" as const, declaredBy: "user:alice" },
    };
    assertCogSource(declared);
    const reader = await openCog(
      declared,
      async (offset, length) => bytes.slice(offset, offset + length),
      { decodedBytes: 0 },
    );
    expect((await reader.sample(-96.9995, 34.9995)).elevationMeters).toBe(0);
    await reader.close();
  });
  it("requires actor provenance for user datum declarations and DSM/EGM2008 for Copernicus", async () => {
    const { source } = await sourceWithoutVerticalKeys();
    expect(() =>
      assertCogSource({ ...source, vertical: { ...source.vertical, basis: "user-declared" } }),
    ).toThrow("actor");
    expect(() =>
      assertCogSource({
        ...source,
        release: "GLO-30",
        vertical: {
          crs: 3855,
          units: "metre",
          basis: "copernicus-handbook",
          sourceUri: COPERNICUS_HANDBOOK,
        },
      }),
    ).toThrow("DSM");
    expect(() =>
      assertCogSource({
        ...source,
        surface: "surface",
        release: "GLO-30",
        vertical: {
          crs: 3855,
          units: "metre",
          basis: "copernicus-handbook",
          sourceUri: COPERNICUS_HANDBOOK,
        },
      }),
    ).not.toThrow();
  });
});
