import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  kmlLinksImportPreview,
  kmlSitesImportPreview,
  previewKmlMigration,
  utf8Source,
} from "../src/index.js";

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Paths</name>
<Placemark id="a"><name>Alpha</name><description><![CDATA[plain <b>text</b>]]></description>
<TimeStamp><when>2026-07-23T00:00:00Z</when></TimeStamp>
<ExtendedData><Data name="producer"><value>Radio Mobile export</value></Data></ExtendedData>
<Point><altitudeMode>absolute</altitudeMode><coordinates>-105,39,1800</coordinates></Point></Placemark>
<Placemark id="b"><name>Bravo</name><Point><coordinates>-104,40</coordinates></Point></Placemark>
<Placemark><name>Alpha to Bravo</name><LineString><coordinates>-105,39,1800 -104.5,39.5 -104,40</coordinates></LineString></Placemark>
</Folder></Document></kml>`;

const LINKPLANNER_KML = readFileSync(
  new URL("./fixtures/linkplanner-6.4.2-google-earth.kml", import.meta.url),
);

function renameZipEntries(archive: Uint8Array, from: string, to: string): Uint8Array {
  if (from.length !== to.length) throw new Error("ZIP test entry names must have equal lengths");
  const result = archive.slice();
  const fromBytes = new TextEncoder().encode(from);
  const toBytes = new TextEncoder().encode(to);
  let replacements = 0;
  for (let offset = 0; offset <= result.length - fromBytes.length; offset += 1) {
    if (fromBytes.every((byte, index) => result[offset + index] === byte)) {
      result.set(toBytes, offset);
      replacements += 1;
    }
  }
  if (replacements !== 2)
    throw new Error(`Expected one local and one central ZIP entry, found ${replacements}`);
  return result;
}

describe("safe KML/KMZ migration preview", () => {
  it("inspects a synthetic LINKPlanner 6.4.2 Google Earth export as KML and KMZ", () => {
    const result = previewKmlMigration(
      { bytes: LINKPLANNER_KML, fileName: "linkplanner-6.4.2-google-earth.kml" },
      "kml",
    );
    expect(result).toMatchObject({ accepted: true, format: "kml" });
    expect(result.points).toHaveLength(37);
    expect(result.links).toHaveLength(14);
    expect([...result.points, ...result.links]).toHaveLength(51);
    expect(result.producerHints).toContain("legacy-google-kml-namespace");
    expect(result.points).toContainEqual(
      expect.objectContaining({ name: "APX-CLEAR-1KM-A", longitude: 0, latitude: 0 }),
    );

    const archive = zipSync({ "doc.kml": LINKPLANNER_KML });
    const archived = previewKmlMigration({ bytes: archive, fileName: "linkplanner.kmz" }, "kmz");
    expect(archived).toMatchObject({ accepted: true, format: "kmz" });
    expect(archived.points).toHaveLength(37);
    expect(archived.links).toHaveLength(14);
  });

  it.each([
    "http://www.opengis.net/kml/2.2",
    "http://earth.google.com/kml/2.2",
    "http://earth.google.com/kml/2.1",
    "http://earth.google.com/kml/2.0",
  ])("accepts supported KML root namespace %s", (namespace) => {
    const source = `<kml xmlns="${namespace}"><Placemark id="site"><name>Site</name><Point><coordinates>0,0</coordinates></Point></Placemark></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(1);
    expect(result.producerHints).toEqual(
      namespace === "http://www.opengis.net/kml/2.2" ? [] : ["legacy-google-kml-namespace"],
    );
  });

  it("ignores remote presentation styles without treating them as network behavior", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <StyleMap id="site"><Pair><styleUrl>#site-style</styleUrl></Pair></StyleMap>
      <Style id="site-style"><IconStyle><Icon><href>https://example.invalid/site.png</href></Icon></IconStyle></Style>
      <Placemark id="site"><styleUrl>#site</styleUrl><Point><coordinates>0,0</coordinates></Point></Placemark>
      </Document></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "warning", code: "PRESENTATION_CONTENT_IGNORED" }),
    ]);
  });

  it("scopes altitudeMode to its immediate geometry parent while ignoring LookAt metadata", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark id="site"><name>Site</name><LookAt><altitudeMode>clampToGround</altitudeMode></LookAt>
      <Point><altitudeMode>absolute</altitudeMode><coordinates>0,0,10</coordinates></Point></Placemark>
      </Document></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points[0]).toMatchObject({ altitudeM: 10, altitudeMode: "absolute" });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ severity: "warning", code: "PRESENTATION_CONTENT_IGNORED" }),
    );

    const duplicate = source.replace(
      "<altitudeMode>absolute</altitudeMode>",
      "<altitudeMode>absolute</altitudeMode><altitudeMode>relativeToGround</altitudeMode>",
    );
    const rejected = previewKmlMigration(utf8Source(duplicate), "kml");
    expect(rejected.accepted).toBe(false);
    expect(rejected.diagnostics).toContainEqual(
      expect.objectContaining({ severity: "error", code: "MALFORMED_XML" }),
    );
  });

  it("preserves defensible KML fields and infers only unambiguous link endpoints", () => {
    const result = previewKmlMigration(utf8Source(KML, "radio-mobile.kml"), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(2);
    expect(result.points[0]).toMatchObject({
      name: "Alpha",
      altitudeM: 1800,
      altitudeMode: "absolute",
      timestamp: "2026-07-23T00:00:00Z",
      extendedData: { producer: "Radio Mobile export" },
    });
    expect(result.links[0]?.endpointExternalKeys).toEqual([
      result.points[0]?.externalKey,
      result.points[1]?.externalKey,
    ]);
    expect(result.preservationNotice).toMatch(/cannot be recovered/u);
  });

  it("retains inert mixed description text and SchemaData values", () => {
    const source = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2">
      <Document><Placemark id="mixed"><name>Mixed</name>
      <description>before <b>middle</b> after</description>
      <ExtendedData><SchemaData schemaUrl="#vendor"><SimpleData name="model">Demo 11</SimpleData></SchemaData></ExtendedData>
      <Point><coordinates>-105,39</coordinates></Point></Placemark></Document></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points[0]).toMatchObject({
      description: "before middle after",
      extendedData: { model: "Demo 11" },
    });
  });

  it("reads a bounded KMZ root document and retains the archive digest", () => {
    const archive = zipSync({ "doc.kml": new TextEncoder().encode(KML) });
    const result = previewKmlMigration({ bytes: archive, fileName: "project.kmz" }, "kmz");
    expect(result.accepted).toBe(true);
    expect(result.source.byteLength).toBe(archive.byteLength);
    expect(result.points).toHaveLength(2);
  });

  it("accepts ordinary KMZ directory entries without weakening path validation", () => {
    const archive = zipSync({
      "files/": new Uint8Array(),
      "files/readme.txt": new TextEncoder().encode("inert"),
      "doc.kml": new TextEncoder().encode(KML),
    });
    const result = previewKmlMigration({ bytes: archive, fileName: "project.kmz" }, "kmz");
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(2);
  });

  it("creates an auditable site preview without inventing RF link fields", () => {
    const migration = previewKmlMigration(utf8Source(KML, "radio-mobile.kml"), "kml");
    const preview = kmlSitesImportPreview(migration);
    expect(preview).toMatchObject({
      accepted: true,
      format: "kml",
      mapping: { kind: "site" },
      statistics: { acceptedRecords: 2 },
    });
    expect(preview.records[0]).toMatchObject({
      kind: "site",
      name: "Alpha",
      latitudeDegrees: 39,
      longitudeDegrees: -105,
    });
    const alpha = preview.records[0];
    expect(alpha?.kind).toBe("site");
    if (alpha?.kind !== "site") throw new Error("expected a normalized site");
    expect(alpha.description).toContain('"sourceAltitudeM":1800');
    expect(alpha.description).toContain('"sourceFileName":"radio-mobile.kml"');
    expect(alpha.description).toContain(`"sourceSha256":"${migration.source.sha256}"`);
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ code: "KML_LINKS_REQUIRE_RF_MAPPING" }),
    );
  });

  it("blocks duplicate placemark identifiers before atomic apply", () => {
    const duplicate = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark id="same"><name>A</name><Point><coordinates>-105,39</coordinates></Point></Placemark>
      <Placemark id="same"><name>B</name><Point><coordinates>-104,40</coordinates></Point></Placemark>
      </Document></kml>`;
    const preview = kmlSitesImportPreview(
      previewKmlMigration(utf8Source(duplicate, "duplicate.kml"), "kml"),
    );
    expect(preview.accepted).toBe(false);
    expect(preview.statistics.duplicateRecords).toBe(1);
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ severity: "error", code: "DUPLICATE_KML_EXTERNAL_KEY" }),
    );
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ severity: "error", code: "DUPLICATE_KML_PLACEMARK_ID" }),
    );
  });

  it("accounts for duplicate identifiers across geometry kinds instead of emitting an accepted preview", () => {
    const duplicate = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark id="same"><Point><coordinates>-105,39</coordinates></Point></Placemark>
      <Placemark id="same"><LineString><coordinates>-105,39 -104,40</coordinates></LineString></Placemark>
      </Document></kml>`;
    const result = previewKmlMigration(utf8Source(duplicate), "kml");
    expect(result.accepted).toBe(false);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ severity: "error", code: "DUPLICATE_KML_PLACEMARK_ID" }),
    );
  });

  it("keeps explicit-id keys stable across revisions without using filename metadata", () => {
    const first = previewKmlMigration(
      utf8Source(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark id="site"><name>One</name><Point><coordinates>-105,39</coordinates></Point></Placemark></kml>`,
        "Customer.KML",
      ),
      "kml",
    );
    const second = previewKmlMigration(
      utf8Source(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark id="site"><name>Two</name><Point><coordinates>-104,40</coordinates></Point></Placemark></kml>`,
      ),
      "kml",
    );
    expect(first.source.sha256).not.toBe(second.source.sha256);
    expect(first.points[0]?.externalKey).toBe(second.points[0]?.externalKey);
  });

  it("uses fail-closed explicit-id collisions even when documents and filenames differ", () => {
    const document = (coordinate: string, documentId = "network") =>
      `<kml xmlns="http://www.opengis.net/kml/2.2"><Document id="${documentId}">
        <Placemark id="site"><Point><coordinates>${coordinate}</coordinates></Point></Placemark>
        </Document></kml>`;
    const first = previewKmlMigration(utf8Source(document("-105,39"), "before.kml"), "kml");
    const renamed = previewKmlMigration(utf8Source(document("-104,40"), "after.kml"), "kml");
    const unrelated = previewKmlMigration(
      utf8Source(document("-105,39", "other-network"), "before.kml"),
      "kml",
    );
    expect(first.points[0]?.externalKey).toBe(renamed.points[0]?.externalKey);
    expect(first.points[0]?.externalKey).toBe(unrelated.points[0]?.externalKey);
  });

  it("produces identical identities when filename is renamed or omitted by another adapter", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document id="network">
      <Placemark id="site"><Point><coordinates>-105,39</coordinates></Point></Placemark>
      <Placemark><name>Path</name><LineString><coordinates>-105,39 -104,40</coordinates></LineString></Placemark>
      </Document></kml>`;
    const named = previewKmlMigration(utf8Source(source, "desktop-name.kml"), "kml");
    const renamed = previewKmlMigration(utf8Source(source, "cli-name.kml"), "kml");
    const omitted = previewKmlMigration(utf8Source(source), "kml");
    const archived = previewKmlMigration(
      { bytes: zipSync({ "doc.kml": new TextEncoder().encode(source) }) },
      "kmz",
    );
    expect(named.points[0]?.externalKey).toBe(renamed.points[0]?.externalKey);
    expect(named.points[0]?.externalKey).toBe(omitted.points[0]?.externalKey);
    expect(named.points[0]?.externalKey).toBe(archived.points[0]?.externalKey);
    expect(named.links[0]?.externalKey).toBe(renamed.links[0]?.externalKey);
    expect(named.links[0]?.externalKey).toBe(omitted.links[0]?.externalKey);
    expect(named.links[0]?.externalKey).toBe(archived.links[0]?.externalKey);
  });

  it("uses source-independent folder/name identity when ids are absent and rejects nameless geometry", () => {
    const identified = (coordinate: string) =>
      `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark id="site">
        <Point><coordinates>${coordinate}</coordinates></Point></Placemark></kml>`;
    const first = previewKmlMigration(utf8Source(identified("-105,39")), "kml");
    const revised = previewKmlMigration(utf8Source(identified("-104,40")), "kml");
    expect(first.points[0]?.externalKey).toBe(revised.points[0]?.externalKey);

    const named = (coordinate: string, description: string) =>
      `<kml xmlns="http://www.opengis.net/kml/2.2"><Folder><name>Region</name><Placemark>
        <name>Site</name><description>${description}</description>
        <Point><coordinates>${coordinate}</coordinates></Point></Placemark></Folder></kml>`;
    const namedFirst = previewKmlMigration(utf8Source(named("-105,39", "first"), "one.kml"), "kml");
    const namedRevised = previewKmlMigration(utf8Source(named("-104,40", "second")), "kml");
    expect(namedFirst.points[0]?.externalKey).toBe(namedRevised.points[0]?.externalKey);

    const nameless = previewKmlMigration(
      utf8Source(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark>
          <Point><coordinates>-105,39</coordinates></Point></Placemark></kml>`,
      ),
      "kml",
    );
    expect(nameless.accepted).toBe(false);
    expect(nameless.points).toEqual([]);
    expect(nameless.diagnostics).toContainEqual(
      expect.objectContaining({ code: "UNSTABLE_KML_PLACEMARK_IDENTITY" }),
    );
  });

  it("fails closed when normalized name fallback is ambiguous within one document namespace", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
      <Placemark><name>Same</name><Point><coordinates>-105,39</coordinates></Point></Placemark>
      <Placemark><name>same</name><Point><coordinates>-104,40</coordinates></Point></Placemark>
      </Document></kml>`;
    const result = previewKmlMigration(utf8Source(source, "customer.kml"), "kml");
    expect(result.accepted).toBe(false);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "AMBIGUOUS_KML_PLACEMARK_IDENTITY" }),
    );
  });

  it("does not let an unnamed nested Folder remove its named parent from provenance", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Outer</name>
      <Folder><Placemark id="inside"><Point><coordinates>-105,39</coordinates></Point></Placemark></Folder>
      <Placemark id="sibling"><Point><coordinates>-104,40</coordinates></Point></Placemark>
      </Folder></Document></kml>`;
    const result = previewKmlMigration(utf8Source(source, "folders.kml"), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points.map(({ folderPath }) => folderPath)).toEqual([["Outer"], ["Outer"]]);
  });

  it.each([
    ",39",
    "-105,",
    "0x10,39",
    "-105,0b10",
    "-105,39,",
    "1_05,39",
  ])("rejects ambiguous or non-decimal coordinate token %s instead of coercing it to zero", (coordinate) => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark>
        <Point><coordinates>${coordinate}</coordinates></Point></Placemark></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(false);
    expect(result.points).toEqual([]);
  });

  it("does not treat aggregate document text as one field limit", () => {
    const placemarks = Array.from(
      { length: 1_500 },
      (_, index) =>
        `<Placemark><name>Site ${index}</name><Point><coordinates>-105,39</coordinates></Point></Placemark>`,
    ).join("");
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${placemarks}</Document></kml>`;
    expect(source.length).toBeGreaterThan(64 * 1024);
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(1_500);
  });

  it.each([
    ["DTD/entity", `<!DOCTYPE kml [<!ENTITY x SYSTEM "file:///etc/passwd">]><kml>&x;</kml>`],
    [
      "remote NetworkLink",
      `<kml><NetworkLink><Link><href>https://evil.invalid</href></Link></NetworkLink></kml>`,
    ],
    ["malformed XML", `<kml><Placemark></kml>`],
    ["non-KML XML", `<root><Placemark /></root>`],
    ["wrong KML namespace", `<kml xmlns="urn:not-kml" />`],
  ])("rejects %s", (_label, source) => {
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(false);
    expect(result.points).toEqual([]);
  });

  it.each([
    [
      "prefixed NetworkLink",
      `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:x="urn:hostile"><x:NetworkLink /></kml>`,
    ],
    [
      "foreign-namespace href",
      `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:x="urn:hostile"><Document><x:href>https://evil.invalid</x:href></Document></kml>`,
    ],
    [
      "href attribute",
      `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:atom="http://www.w3.org/2005/Atom"><atom:link href="https://evil.invalid" /></kml>`,
    ],
    [
      "overlay icon content",
      `<kml xmlns="http://www.opengis.net/kml/2.2"><Document><GroundOverlay><Icon><href>https://evil.invalid/a.png</href></Icon></GroundOverlay></Document></kml>`,
    ],
    [
      "prefixed overlay",
      `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:x="urn:hostile"><x:GroundOverlay /></kml>`,
    ],
  ])("rejects %s during namespace-aware parsing", (_label, source) => {
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(false);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "REMOTE_OR_EXECUTABLE_KML" }),
    );
  });

  it("rejects semantic KML elements moved into a foreign namespace", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:x="urn:not-kml">
      <x:Placemark><x:Point><x:coordinates>-105,39</x:coordinates></x:Point></x:Placemark></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(false);
    expect(result.points).toEqual([]);
  });

  it("permits bounded standard extension namespaces when they contain no remote behavior", () => {
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"
      xmlns:atom="http://www.w3.org/2005/Atom" xmlns:gx="http://www.google.com/kml/ext/2.2">
      <Document><atom:author><atom:name>Operator</atom:name></atom:author><gx:balloonVisibility>1</gx:balloonVisibility>
      <Placemark id="site"><Point><coordinates>-105,39</coordinates></Point></Placemark></Document></kml>`;
    const result = previewKmlMigration(utf8Source(source), "kml");
    expect(result.accepted).toBe(true);
    expect(result.points).toHaveLength(1);
  });

  it("rejects traversal and excessive compression before extraction", () => {
    const traversal = zipSync({ "../doc.kml": new TextEncoder().encode(KML) });
    expect(previewKmlMigration({ bytes: traversal }, "kmz").accepted).toBe(false);
    const bomb = zipSync({ "doc.kml": new Uint8Array(2_000_000) }, { level: 9 });
    expect(previewKmlMigration({ bytes: bomb }, "kmz").accepted).toBe(false);
  });

  it("anchors validation on the tail EOCD so a tampered central-directory offset fails closed", () => {
    // The size/entry/ratio limits must be enforced against the same central
    // directory fflate extracts from — the one referenced by the End-Of-Central-
    // Directory record at the archive tail, not a forward scan for the 0x02014b50
    // signature. A directory offset that points past its own bounds must be rejected
    // rather than silently validating a different directory than the one unzipped.
    const archive = zipSync({ "doc.kml": new TextEncoder().encode(KML) });
    expect(previewKmlMigration({ bytes: archive }, "kmz").accepted).toBe(true);

    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    const eocd = archive.byteLength - 22;
    expect(view.getUint32(eocd, true)).toBe(0x06054b50);
    const tampered = archive.slice();
    new DataView(tampered.buffer).setUint32(eocd + 16, archive.byteLength, true);
    expect(previewKmlMigration({ bytes: tampered }, "kmz").accepted).toBe(false);
  });

  it("rejects duplicate and normalization-ambiguous KMZ paths before unzip substitution", () => {
    const exactDuplicate = renameZipEntries(
      zipSync({
        "doc.kml": new TextEncoder().encode(KML),
        "dup.kml": new TextEncoder().encode(KML),
      }),
      "dup.kml",
      "doc.kml",
    );
    const exactResult = previewKmlMigration({ bytes: exactDuplicate }, "kmz");
    expect(exactResult.accepted).toBe(false);
    expect(exactResult.diagnostics[0]?.message).toMatch(/ambiguous/iu);

    const caseAmbiguous = zipSync({
      "doc.kml": new TextEncoder().encode(KML),
      "DOC.KML": new TextEncoder().encode(KML),
    });
    expect(previewKmlMigration({ bytes: caseAmbiguous }, "kmz").accepted).toBe(false);

    const unicodeAmbiguous = zipSync({
      "doc.kml": new TextEncoder().encode(KML),
      "files/café.txt": new Uint8Array(),
      "files/cafe\u0301.txt": new Uint8Array(),
    });
    expect(previewKmlMigration({ bytes: unicodeAmbiguous }, "kmz").accepted).toBe(false);
  });

  it.each([
    [
      "nested Placemark",
      `<Placemark id="outer"><Placemark id="inner"><Point><coordinates>-105,39</coordinates></Point></Placemark></Placemark>`,
    ],
    [
      "multiple Point geometry",
      `<Placemark id="site"><Point><coordinates>-105,39</coordinates></Point><Point><coordinates>-104,40</coordinates></Point></Placemark>`,
    ],
    [
      "nested ExtendedData state",
      `<Placemark id="site"><ExtendedData><Data name="outer"><Data name="inner"><value>x</value></Data></Data></ExtendedData><Point><coordinates>-105,39</coordinates></Point></Placemark>`,
    ],
    [
      "duplicate names",
      `<Placemark id="site"><name>One</name><name>Two</name><Point><coordinates>-105,39</coordinates></Point></Placemark>`,
    ],
  ])("rejects %s instead of overwriting parser state", (_label, content) => {
    const result = previewKmlMigration(
      utf8Source(`<kml xmlns="http://www.opengis.net/kml/2.2">${content}</kml>`, "unsafe.kml"),
      "kml",
    );
    expect(result.accepted).toBe(false);
    expect(result.points).toEqual([]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: "MALFORMED_XML" }));
  });
  it("refuses a link preview outright when the document has no line placemarks", () => {
    const migration = previewKmlMigration(
      utf8Source(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
          <Placemark id="only"><name>Only</name><Point><coordinates>-105,39</coordinates></Point></Placemark>
        </Document></kml>`,
        "points-only.kml",
      ),
      "kml",
    );
    const preview = kmlLinksImportPreview(migration);
    // Reporting success for zero links would read as "the links imported"; the caller is told.
    expect(preview.accepted).toBe(false);
    expect(preview.records).toEqual([]);
    expect(preview.diagnostics).toContainEqual(
      expect.objectContaining({ code: "NO_KML_LINE_LINKS" }),
    );
  });
});
