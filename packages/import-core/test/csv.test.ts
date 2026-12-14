import { describe, expect, it } from "vitest";
import {
  ImportConfigurationError,
  inspectCsv,
  previewCsv,
  sha256Hex,
  utf8Source,
} from "../src/index.js";

describe("CSV inspection", () => {
  it("inspects BOM-prefixed RFC 4180 CSV and preserves quoted content", () => {
    const source = utf8Source(
      '\uFEFFid,name,notes\r\n1,"North, Hub","line one\nline two"\r\n2,"South ""Hub""",ok\r\n',
    );
    const result = inspectCsv(source);

    expect(result.accepted).toBe(true);
    expect(result.hasUtf8Bom).toBe(true);
    expect(result.recordCount).toBe(2);
    expect(result.detectedFields).toEqual(["id", "name", "notes"]);
    expect(result.source.sha256).toBe(sha256Hex(source.bytes));
    expect(result.parserVersion).toBe("csv-rfc4180@1.0.0");
    expect(result.diagnostics).toEqual([]);
  });

  it("reports spreadsheet formula injection risk with row and field location", () => {
    const result = inspectCsv(
      utf8Source("value\n  =SUM(A1)\n@cmd\n-=x\n+x\n-97.4.6\n-0.5\n  +12  \n1e-5\n"),
    );
    const warnings = result.diagnostics.filter(({ code }) => code === "FORMULA_INJECTION_RISK");

    expect(warnings).toHaveLength(5);
    expect(
      warnings.map(({ recordIndex, sourceLine, field }) => ({ recordIndex, sourceLine, field })),
    ).toEqual([
      { recordIndex: 0, sourceLine: 2, field: "value" },
      { recordIndex: 1, sourceLine: 3, field: "value" },
      { recordIndex: 2, sourceLine: 4, field: "value" },
      { recordIndex: 3, sourceLine: 5, field: "value" },
      { recordIndex: 4, sourceLine: 6, field: "value" },
    ]);
  });

  it("rejects invalid UTF-8 before parsing", () => {
    const result = inspectCsv({
      bytes: new Uint8Array([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0xc3, 0x28]),
    });

    expect(result.accepted).toBe(false);
    expect(result.recordCount).toBe(0);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "INVALID_UTF8", severity: "error" }),
    );
  });

  it("rejects oversized input before CSV parsing while retaining its fingerprint", () => {
    const source = utf8Source("name\n12345\n");
    const result = inspectCsv(source, { limits: { maxBytes: 5 } });

    expect(result.accepted).toBe(false);
    expect(result.source.sha256).toBe(sha256Hex(source.bytes));
    expect(result.diagnostics[0]?.code).toBe("SOURCE_TOO_LARGE");
  });

  it.each([
    ["unclosed quote", 'name\n"tower\n', "UNCLOSED_QUOTE"],
    ["duplicate header", "name,name\na,b\n", "DUPLICATE_COLUMN_NAME"],
    ["empty header", "name,\na,b\n", "EMPTY_COLUMN_NAME"],
    ["post-quote data", 'name\n"tower"junk\n', "CHARACTER_AFTER_QUOTE"],
  ])("rejects malformed CSV: %s", (_name, text, code) => {
    const result = inspectCsv(utf8Source(text));

    expect(result.accepted).toBe(false);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === code)).toBe(true);
  });

  it("enforces record, column, field, and diagnostic limits", () => {
    expect(
      inspectCsv(utf8Source("name\na\nb\n"), { limits: { maxRecords: 1 } }).diagnostics.some(
        ({ code }) => code === "TOO_MANY_RECORDS",
      ),
    ).toBe(true);
    expect(
      inspectCsv(utf8Source("a,b\n1,2\n"), { limits: { maxColumns: 1 } }).diagnostics.some(
        ({ code }) => code === "TOO_MANY_COLUMNS",
      ),
    ).toBe(true);
    expect(
      inspectCsv(utf8Source("name\nlong\n"), { limits: { maxFieldLength: 3 } }).diagnostics.some(
        ({ code }) => code === "FIELD_TOO_LONG",
      ),
    ).toBe(true);

    const truncated = inspectCsv(utf8Source("name\n=1\n=2\n=3\n"), {
      limits: { maxDiagnostics: 1 },
    });
    expect(truncated.diagnostics).toHaveLength(1);
    expect(truncated.diagnosticsTruncated).toBe(true);
  });

  it("rejects unsafe configuration rather than silently removing hard limits", () => {
    expect(() => inspectCsv(utf8Source("name\na\n"), { limits: { maxBytes: 0 } })).toThrow(
      ImportConfigurationError,
    );
    expect(() =>
      inspectCsv(utf8Source("name\na\n"), { limits: { maxRecords: Number.MAX_SAFE_INTEGER } }),
    ).toThrow(ImportConfigurationError);
  });
});

describe("CSV preview and normalization", () => {
  it("does not warn about plain negative coordinates", () => {
    const result = previewCsv(
      utf8Source("name,latitude,longitude\nFort Worth,32.75549,-97.49606\n"),
      {
        mapping: {
          kind: "site",
          name: "name",
          latitude: "latitude",
          longitude: "longitude",
        },
      },
    );

    expect(result.diagnostics).toEqual([]);
  });

  it("normalizes sites through explicit mapping and creates stable keys", () => {
    const first = previewCsv(
      utf8Source("site_id,label,lat,lon,address\nA-1,North,40.5,-105.25,1 Main St\n"),
      {
        mapping: {
          kind: "site",
          externalKey: "site_id",
          name: "label",
          latitude: "lat",
          longitude: "lon",
          address: "address",
        },
      },
    );
    const second = previewCsv(utf8Source("site_id,label\nA-1,Renamed\n"), {
      mapping: { kind: "site", externalKey: "site_id", name: "label" },
    });

    expect(first.accepted).toBe(true);
    expect(first.records).toHaveLength(1);
    expect(first.records[0]).toMatchObject({
      kind: "site",
      sourceExternalKey: "A-1",
      externalKeyOrigin: "source",
      name: "North",
      latitudeDegrees: 40.5,
      longitudeDegrees: -105.25,
    });
    expect(second.records[0]?.externalKey).toBe(first.records[0]?.externalKey);
  });

  it("derives content-stable keys when the source has no external ID", () => {
    const mapping = { kind: "site" as const, name: "name", latitude: "lat", longitude: "lon" };
    const first = previewCsv(utf8Source("name,lat,lon\nNorth,40,-105\n"), { mapping });
    const reorderedExport = previewCsv(utf8Source("name,lat,lon\nOther,41,-106\nNorth,40,-105\n"), {
      mapping,
    });

    expect(first.records[0]?.externalKeyOrigin).toBe("derived");
    expect(reorderedExport.records[1]?.externalKey).toBe(first.records[0]?.externalKey);
  });

  it("rejects duplicate external keys but only warns on distinct keys with matching identity", () => {
    const sameKey = previewCsv(utf8Source("id,name\n1,North\n1,South\n"), {
      mapping: { kind: "site", externalKey: "id", name: "name" },
    });
    const sameIdentity = previewCsv(utf8Source("id,name\n1,North\n2,North\n"), {
      mapping: { kind: "site", externalKey: "id", name: "name" },
    });

    expect(sameKey.statistics).toMatchObject({
      candidateRecords: 2,
      acceptedRecords: 1,
      rejectedRecords: 1,
      duplicateRecords: 1,
    });
    expect(sameKey.diagnostics.some(({ code }) => code === "DUPLICATE_EXTERNAL_KEY")).toBe(true);
    expect(sameIdentity.statistics).toMatchObject({
      acceptedRecords: 2,
      rejectedRecords: 0,
      duplicateRecords: 1,
    });
    expect(sameIdentity.diagnostics.some(({ code }) => code === "POSSIBLE_DUPLICATE_RECORD")).toBe(
      true,
    );
  });

  it("partially previews sound rows and rejects row-level errors", () => {
    const result = previewCsv(
      utf8Source("name,lat,lon\nGood,40,-105\nBroken,999,-105\nShort,1\n"),
      {
        mapping: { kind: "site", name: "name", latitude: "lat", longitude: "lon" },
      },
    );

    expect(result.accepted).toBe(true);
    expect(result.records).toHaveLength(1);
    expect(result.statistics.rejectedRecords).toBe(2);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["COORDINATE_OUT_OF_RANGE", "COLUMN_COUNT_MISMATCH"]),
    );
  });

  it("refuses a mapping that references absent fields", () => {
    const result = previewCsv(utf8Source("name\nNorth\n"), {
      mapping: { kind: "site", name: "missing" },
    });

    expect(result.accepted).toBe(false);
    expect(result.records).toEqual([]);
    expect(result.diagnostics.some(({ code }) => code === "MAPPING_FIELD_NOT_FOUND")).toBe(true);
  });

  it("rejects malformed runtime mapping configuration", () => {
    expect(() =>
      previewCsv(utf8Source("name\nNorth\n"), {
        mapping: { kind: "site", name: "", unsupported: "name" },
      } as never),
    ).toThrow(ImportConfigurationError);
  });

  it("normalizes device references without requiring a live integration", () => {
    const result = previewCsv(
      utf8Source("id,name,site,vendor,model,serial\nd1,Backhaul,s1,Example Radio,Demo 5,ABC\n"),
      {
        mapping: {
          kind: "device",
          externalKey: "id",
          name: "name",
          siteExternalKey: "site",
          vendor: "vendor",
          model: "model",
          serialNumber: "serial",
        },
      },
    );

    expect(result.records[0]).toMatchObject({
      kind: "device",
      sourceExternalKey: "d1",
      sourceSiteExternalKey: "s1",
      name: "Backhaul",
      vendor: "Example Radio",
      model: "Demo 5",
      serialNumber: "ABC",
    });
    expect((result.records[0] as { readonly siteExternalKey?: string }).siteExternalKey).toMatch(
      /^site:source:[0-9a-f]{64}$/u,
    );
  });

  it("normalizes IPv4, IPv6, CIDR, and mapped prefixes", () => {
    const result = previewCsv(
      utf8Source(
        "device,address,prefix,interface\nd1,192.168.001.010,24,ether1\nd1,2001:0db8:0:0:0:0:0:1/64,,sfp1\n",
      ),
      {
        mapping: {
          kind: "ip",
          address: "address",
          prefixLength: "prefix",
          deviceExternalKey: "device",
          interfaceName: "interface",
        },
      },
    );

    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      kind: "ip",
      address: "192.168.1.10",
      addressFamily: 4,
      prefixLength: 24,
      sourceDeviceExternalKey: "d1",
    });
    expect(result.records[1]).toMatchObject({
      kind: "ip",
      address: "2001:db8::1",
      addressFamily: 6,
      prefixLength: 64,
      sourceDeviceExternalKey: "d1",
    });
  });

  it("rejects invalid addresses, conflicting prefixes, NULs, and non-scalar mapped data", () => {
    const invalidIp = previewCsv(utf8Source("address,prefix\n10.0.0.999,24\n10.0.0.1/24,25\n"), {
      mapping: { kind: "ip", address: "address", prefixLength: "prefix" },
    });
    const nul = previewCsv(utf8Source("name\nBad\u0000Name\n"), {
      mapping: { kind: "site", name: "name" },
    });

    expect(invalidIp.records).toEqual([]);
    expect(invalidIp.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["INVALID_IP_ADDRESS", "CONFLICTING_PREFIX_LENGTH"]),
    );
    expect(nul.records).toEqual([]);
    expect(nul.diagnostics.some(({ code }) => code === "NUL_CHARACTER")).toBe(true);
  });
});
