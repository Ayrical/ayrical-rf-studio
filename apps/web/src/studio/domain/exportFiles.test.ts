import type { ExportArtifact } from "@ayrical-rf/export-core";
import { describe, expect, it } from "vitest";
import { validateExportArtifactKind } from "./exportFiles";

const kml: ExportArtifact = {
  content: '<kml xmlns="http://www.opengis.net/kml/2.2"></kml>',
  fileExtension: ".kml",
  mediaType: "application/vnd.google-earth.kml+xml",
  securityProfile: "customer",
  includedSites: 0,
  includedLinks: 0,
  warnings: [],
};

describe("export file kind boundary", () => {
  it("accepts matching KML and rejects artifact/kind confusion", () => {
    expect(() => validateExportArtifactKind(kml, "kml")).not.toThrow();
    expect(() => validateExportArtifactKind(kml, "geojson")).toThrow(/does not match/);
    expect(() =>
      validateExportArtifactKind({ ...kml, mediaType: "application/geo+json" }, "kml"),
    ).toThrow(/does not match/);
  });

  it("accepts a matching binary LPP artifact", () => {
    expect(() =>
      validateExportArtifactKind(
        {
          ...kml,
          content: new Uint8Array([0x42, 0x5a, 0x68]),
          fileExtension: ".lpp",
          mediaType: "application/vnd.linkplanner.project",
        },
        "lpp",
      ),
    ).not.toThrow();
  });
});
