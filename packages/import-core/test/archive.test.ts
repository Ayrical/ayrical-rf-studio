import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  centralDirectory,
  locateCentralDirectory,
  normalizedArchivePath,
  safeArchivePath,
} from "../src/index.js";

describe("shared archive hardening", () => {
  it("preserves the KMZ path semantics while making them reusable by bundle readers", () => {
    const archive = zipSync({ "doc.kml": new Uint8Array([1, 2, 3]) });
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    expect(locateCentralDirectory(view, archive.byteLength)).toEqual(
      expect.objectContaining({ count: 1 }),
    );
    expect(centralDirectory(archive, "KMZ")[0]).toEqual(
      expect.objectContaining({ path: "doc.kml", uncompressedBytes: 3 }),
    );
    expect(safeArchivePath("../doc.kml")).toBe(false);
    expect(normalizedArchivePath("Files/CAFE\u0301.TXT")).toBe("files/café.txt");
  });
});
