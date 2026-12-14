import { readFileSync } from "node:fs";
import seekBzip from "seek-bzip";
import { describe, expect, it, vi } from "vitest";
import {
  isLppSource,
  LPP_PARSER_VERSION,
  lppLinksImportPreview,
  lppSitesImportPreview,
  previewLppMigration,
} from "../src/index.js";
import type { ImportDiagnostic } from "../src/types.js";

function fixture(name: string): Uint8Array {
  return readFileSync(new URL(`./fixtures/lpp/${name}`, import.meta.url));
}

function sourceContentNotImported(
  diagnostics: readonly ImportDiagnostic[],
): readonly ImportDiagnostic[] {
  return diagnostics.filter(({ code }) => code === "SOURCE_CONTENT_NOT_IMPORTED");
}

describe("native LINKPlanner LPP migration", () => {
  it("preserves the dependency's default Node Buffer output API", () => {
    const decoded = seekBzip.decode(fixture("linkplanner-6.4.2-synthetic.lpp"));
    expect(Buffer.isBuffer(decoded)).toBe(true);
    expect(new TextDecoder().decode(decoded?.subarray(0, 16))).toBe("SQLite format 3\0");
  });
  it("decodes browser Uint8Array input without a Node Buffer global and retains expansion limits", async () => {
    const bytes = new Uint8Array(fixture("linkplanner-6.4.2-synthetic.lpp"));
    const bomb = new Uint8Array(fixture("decompression-bomb.lpp"));
    vi.stubGlobal("Buffer", undefined);
    try {
      expect(isLppSource({ bytes })).toBe(true);
      const refused = await previewLppMigration({ bytes: bomb });
      expect(refused.accepted).toBe(false);
      expect(refused.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "INVALID_LPP_BZIP2",
          message: expect.stringContaining("expanded limit"),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("retains synthetic LINKPlanner 6.4.2 sites, links, endpoints, and opaque RF provenance", async () => {
    const source = {
      bytes: fixture("linkplanner-6.4.2-synthetic.lpp"),
      fileName: "linkplanner-6.4.2-synthetic.lpp",
    };
    const migration = await previewLppMigration(source);
    expect(migration).toMatchObject({
      accepted: true,
      parserVersion: LPP_PARSER_VERSION,
      metadata: { appVersion: "6.4.2", fileVersion: "3.1" },
    });
    expect(migration.places).toHaveLength(2);
    expect(migration.subscriberPlaces).toHaveLength(2);
    expect(migration.links).toHaveLength(7);
    expect(migration.links.flatMap(({ ends }) => ends)).toHaveLength(14);
    expect(migration.places).toContainEqual(
      expect.objectContaining({ name: "APX-CLEAR-1KM-A", latitude: 0, longitude: 0 }),
    );
    expect(migration.places).toContainEqual(
      expect.objectContaining({ name: "APX-CLEAR-1KM-B", latitude: 0, longitude: 0.00899 }),
    );
    const firstEnd = migration.links[0]?.ends[0];
    expect(firstEnd?.equipmentJson).toMatch(/^\{.*"product".*\}$/u);
    expect(firstEnd?.antennaGuid).toEqual(expect.any(String));
    expect(migration.links[0]?.endpointExternalKeys).toEqual([
      expect.stringMatching(/^lpp:place:/u),
      expect.stringMatching(/^lpp:place:/u),
    ]);

    const preview = lppSitesImportPreview(migration);
    expect(preview).toMatchObject({
      accepted: true,
      format: "lpp",
      statistics: { acceptedRecords: 2 },
    });
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ code: "LPP_LINKS_REQUIRE_RF_MAPPING" }),
    );
    expect(migration.preservationNotice).toMatch(/nothing is invented to fill the gap/u);
  });

  it("imports subscriber_places only through its explicit site mapping", async () => {
    const migration = await previewLppMigration({
      bytes: fixture("linkplanner-6.4.2-synthetic.lpp"),
      fileName: "subscriber-sites.lpp",
    });
    const defaultPreview = lppSitesImportPreview(migration);
    expect(
      defaultPreview.records.map((record) => (record.kind === "site" ? record.name : undefined)),
    ).toEqual(["APX-CLEAR-1KM-A", "APX-CLEAR-1KM-B"]);

    const preview = lppSitesImportPreview(migration, {
      kind: "site",
      name: "subscriber_places.attrs.name",
    });
    expect(preview).toMatchObject({
      accepted: true,
      mapping: { kind: "site", name: "subscriber_places.attrs.name" },
      statistics: { candidateRecords: 2, acceptedRecords: 2, rejectedRecords: 0 },
    });
    expect(preview.records).toEqual([
      expect.objectContaining({
        externalKey: "lpp:place:34700000000000000000000000000001",
        externalKeyOrigin: "source",
        sourceExternalKey: "34700000000000000000000000000001",
        name: "SUBSCRIBER-ALPHA",
        latitudeDegrees: 40.123,
        longitudeDegrees: -105.456,
        description: expect.stringContaining('"maximumHeight":"12.5"'),
      }),
      expect.objectContaining({
        externalKey: "lpp:place:34700000000000000000000000000002",
        sourceExternalKey: "34700000000000000000000000000002",
        name: "SUBSCRIBER-BRAVO",
        latitudeDegrees: 40.124,
        longitudeDegrees: -105.457,
        description: expect.stringContaining('"heightAsl":"1780.0"'),
      }),
    ]);
    const firstRecord = preview.records[0];
    expect(firstRecord?.kind === "site" ? firstRecord.description : undefined).toContain(
      '"sourceFileName":"subscriber-sites.lpp"',
    );
    expect(preview.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "LPP_LINKS_REQUIRE_RF_MAPPING" }),
    );
  });

  it("rejects one malformed subscriber_places attrs row without affecting places", async () => {
    const migration = await previewLppMigration({
      bytes: fixture("malformed-subscriber-place-json.lpp"),
    });
    expect(migration.subscriberPlaces).toHaveLength(2);
    expect(migration.diagnostics).toContainEqual(
      expect.objectContaining({ code: "MALFORMED_LPP_SUBSCRIBER_PLACE", recordIndex: 2 }),
    );
    const subscriberPreview = lppSitesImportPreview(migration, {
      kind: "site",
      name: "subscriber_places.attrs.name",
    });
    expect(subscriberPreview.statistics).toMatchObject({
      candidateRecords: 2,
      acceptedRecords: 2,
      rejectedRecords: 1,
    });
    expect(lppSitesImportPreview(migration).diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "MALFORMED_LPP_SUBSCRIBER_PLACE" }),
    );
  });

  it("does not treat hubs as sites because hub rows carry no site coordinates", async () => {
    const migration = await previewLppMigration({
      bytes: fixture("linkplanner-6.4.2-synthetic.lpp"),
    });
    const preview = lppSitesImportPreview(migration, {
      kind: "site",
      name: "hubs.attrs.name",
    });
    expect(preview.accepted).toBe(false);
    expect(preview.records).toEqual([]);
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ code: "UNSUPPORTED_LPP_SITE_MAPPING" }),
    );
  });

  it("is deterministic for digests and stable external identities", async () => {
    const bytes = fixture("linkplanner-6.4.2-synthetic.lpp");
    const first = await previewLppMigration({ bytes, fileName: "first.lpp" });
    const second = await previewLppMigration({ bytes, fileName: "renamed.lpp" });
    expect(first.source.sha256).toBe(second.source.sha256);
    expect(first.places.map(({ externalKey }) => externalKey)).toEqual(
      second.places.map(({ externalKey }) => externalKey),
    );
    expect(first.links.map(({ externalKey }) => externalKey)).toEqual(
      second.links.map(({ externalKey }) => externalKey),
    );
  });

  it("warns when known deferred source rows would otherwise be silently omitted", async () => {
    const migration = await previewLppMigration({
      bytes: fixture("subscriber-places.lpp"),
      fileName: "subscriber-places.lpp",
    });
    const expectedDiagnostic = {
      severity: "warning",
      code: "SOURCE_CONTENT_NOT_IMPORTED",
      field: "subscriber_places",
      message: expect.stringMatching(/subscriber_places: 3 rows/u),
    };

    expect(sourceContentNotImported(migration.diagnostics)).toEqual([expectedDiagnostic]);
    expect(sourceContentNotImported(lppSitesImportPreview(migration).diagnostics)).toEqual([
      expectedDiagnostic,
    ]);
    expect(sourceContentNotImported(migration.diagnostics)[0]).not.toHaveProperty("recordIndex");
    expect(sourceContentNotImported(migration.diagnostics)[0]).not.toHaveProperty("sourceLine");
  });

  it("names the subscriber_places site mapping as the way to import the omitted rows", async () => {
    const migration = await previewLppMigration({ bytes: fixture("subscriber-places.lpp") });
    expect(sourceContentNotImported(migration.diagnostics)[0]?.message).toContain(
      '{"kind":"site","name":"subscriber_places.attrs.name"}',
    );
  });

  it("does not warn about subscriber_places when the mapping imports that table", async () => {
    const migration = await previewLppMigration({
      bytes: fixture("linkplanner-6.4.2-synthetic.lpp"),
    });
    const preview = lppSitesImportPreview(migration, {
      kind: "site",
      name: "subscriber_places.attrs.name",
    });

    const fields = sourceContentNotImported(preview.diagnostics).map(({ field }) => field);
    expect(fields).not.toContain("subscriber_places");
    expect(preview.statistics.acceptedRecords).toBeGreaterThan(0);
  });

  it("does not warn about deferred content when the source contains places only", async () => {
    const migration = await previewLppMigration({ bytes: fixture("malformed-place-json.lpp") });
    expect(sourceContentNotImported(migration.diagnostics)).toEqual([]);
    expect(sourceContentNotImported(lppSitesImportPreview(migration).diagnostics)).toEqual([]);
  });

  it.each([
    ["truncated.lpp", "INVALID_LPP_BZIP2"],
    ["decompression-bomb.lpp", "INVALID_LPP_BZIP2"],
    ["non-sqlite.lpp", "INVALID_LPP_SQLITE"],
    ["missing-places.lpp", "LPP_REQUIRED_TABLE_MISSING"],
    ["unknown-version.lpp", "UNSUPPORTED_LPP_FILE_VERSION"],
    ["oversized-places.lpp", "UNSAFE_LPP_SOURCE"],
  ])("rejects adversarial fixture %s with %s", async (name, code) => {
    const migration = await previewLppMigration({ bytes: fixture(name) });
    expect(migration.accepted).toBe(false);
    expect(migration.diagnostics).toContainEqual(expect.objectContaining({ code }));
  });

  it("rejects only a malformed attrs record while retaining the rest", async () => {
    const migration = await previewLppMigration({ bytes: fixture("malformed-place-json.lpp") });
    expect(migration.accepted).toBe(true);
    expect(migration.places).toHaveLength(1);
    expect(migration.places[0]?.name).toBe("Good");
    expect(migration.diagnostics).toContainEqual(
      expect.objectContaining({ code: "MALFORMED_LPP_PLACE", recordIndex: 1 }),
    );
  });

  it("treats prototype-shaped attrs keys as inert data without pollution", async () => {
    const before = (Object.prototype as Record<string, unknown>).polluted;
    const migration = await previewLppMigration({ bytes: fixture("pollution-keys.lpp") });
    expect(migration.accepted).toBe(true);
    expect(migration.places).toHaveLength(1);
    expect((Object.prototype as Record<string, unknown>).polluted).toBe(before);
  });
  it("refuses a link preview outright when the project has no links to import", async () => {
    const migration = await previewLppMigration({ bytes: fixture("malformed-place-json.lpp") });
    const preview = lppLinksImportPreview(migration);
    // Applying nothing and reporting success would read as "the links imported"; an empty link
    // import says so as an error the caller has to acknowledge.
    expect(preview.accepted).toBe(false);
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({ code: "NO_LPP_LINKS" }));
    expect(preview.records).toEqual([]);
  });
});
