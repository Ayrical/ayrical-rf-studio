import { unzipSync } from "fflate";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { centralDirectory, normalizedArchivePath, safeArchivePath } from "./archive.js";
import { sha256Hex } from "./sha256.js";
import type {
  ImportDiagnostic,
  ImportPreview,
  ImportSource,
  NormalizedLinkRecord,
  NormalizedSiteRecord,
  NormalizedUnresolvedInput,
  SourceFingerprint,
} from "./types.js";

export const KML_PARSER_VERSION = "kml-2.2-migration@1.4.0";
export const KMZ_MAX_COMPRESSED_BYTES = 10 * 1024 * 1024;
export const KMZ_MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
export const KMZ_MAX_ENTRIES = 64;
export const KML_MAX_PLACEMARKS = 100_000;
export const KML_MAX_XML_DEPTH = 128;
const KML_22_NAMESPACE = "http://www.opengis.net/kml/2.2";
const KML_GOOGLE_NAMESPACES = new Set([
  "http://earth.google.com/kml/2.2",
  "http://earth.google.com/kml/2.1",
  "http://earth.google.com/kml/2.0",
]);
const KML_ROOT_NAMESPACES = new Set([KML_22_NAMESPACE, ...KML_GOOGLE_NAMESPACES]);
const KML_MAX_TEXT_CHARACTERS = 64 * 1024;
const KML_MAX_COORDINATE_CHARACTERS = 8 * 1024 * 1024;
const KML_MAX_CAPTURE_CHUNKS = 100_000;
const KML_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u;
const KML_ALLOWED_NAMESPACES = new Set([
  ...KML_ROOT_NAMESPACES,
  "http://www.google.com/kml/ext/2.2",
  "http://www.w3.org/2005/Atom",
  "urn:oasis:names:tc:ciq:xsdschema:xAL:2.0",
]);
const KML_PRESENTATION_ELEMENTS = new Set(["LookAt", "Style", "StyleMap", "styleUrl"]);
const KML_UNSAFE_ELEMENTS = new Set([
  "Create",
  "Delete",
  "GroundOverlay",
  "Icon",
  "NetworkLink",
  "NetworkLinkControl",
  "PhotoOverlay",
  "ScreenOverlay",
  "Script",
  "Update",
  "href",
]);

class UnsafeKmlConstructError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeKmlConstructError";
  }
}

export interface KmlPointMigration {
  readonly externalKey: string;
  readonly name: string;
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeM?: number;
  readonly altitudeMode?: string;
  readonly description?: string;
  readonly timestamp?: string;
  readonly folderPath: readonly string[];
  readonly extendedData: Readonly<Record<string, string>>;
}

export interface KmlLinkMigration {
  readonly externalKey: string;
  readonly name: string;
  readonly endpointExternalKeys?: readonly [string, string];
  readonly coordinates: readonly [number, number, number?][];
  readonly description?: string;
  readonly folderPath: readonly string[];
  readonly extendedData: Readonly<Record<string, string>>;
}

export interface KmlMigrationPreview {
  readonly format: "kml" | "kmz";
  readonly parserVersion: typeof KML_PARSER_VERSION;
  readonly source: SourceFingerprint & { readonly fileName?: string };
  readonly accepted: boolean;
  readonly producerHints: readonly string[];
  readonly points: readonly KmlPointMigration[];
  readonly links: readonly KmlLinkMigration[];
  readonly diagnostics: readonly ImportDiagnostic[];
  readonly preservationNotice: string;
}

function extractKmlFromKmz(bytes: Uint8Array): { bytes: Uint8Array; path: string } {
  if (bytes.byteLength > KMZ_MAX_COMPRESSED_BYTES)
    throw new Error(`KMZ exceeds the ${KMZ_MAX_COMPRESSED_BYTES}-byte compressed limit`);
  const entries = centralDirectory(bytes, "KMZ");
  if (entries.length > KMZ_MAX_ENTRIES)
    throw new Error(`KMZ contains ${entries.length} entries; the limit is ${KMZ_MAX_ENTRIES}`);
  let total = 0;
  const archivePaths = new Map<string, string>();
  for (const entry of entries) {
    if (!safeArchivePath(entry.path)) throw new Error(`KMZ entry path is unsafe: ${entry.path}`);
    const normalizedPath = normalizedArchivePath(entry.path);
    const existingPath = archivePaths.get(normalizedPath);
    if (existingPath !== undefined)
      throw new Error(
        `KMZ entry paths are ambiguous after Unicode and case normalization: ${existingPath}, ${entry.path}`,
      );
    archivePaths.set(normalizedPath, entry.path);
    if (entry.encrypted) throw new Error(`KMZ entry is encrypted: ${entry.path}`);
    if ((entry.unixMode & 0o170000) === 0o120000)
      throw new Error(`KMZ symlink entries are not accepted: ${entry.path}`);
    total += entry.uncompressedBytes;
    if (total > KMZ_MAX_UNCOMPRESSED_BYTES)
      throw new Error(`KMZ exceeds the ${KMZ_MAX_UNCOMPRESSED_BYTES}-byte expanded limit`);
    if (entry.compressedBytes > 0 && entry.uncompressedBytes / entry.compressedBytes > 100)
      throw new Error(`KMZ entry has an unsafe compression ratio: ${entry.path}`);
  }
  const kmlEntries = entries.filter(({ path }) => path.toLowerCase().endsWith(".kml"));
  const selected =
    kmlEntries.find(({ path }) => path.toLowerCase() === "doc.kml") ??
    (kmlEntries.length === 1 ? kmlEntries[0] : undefined);
  if (!selected) throw new Error("KMZ must contain one root KML document (preferably doc.kml)");
  const expanded = unzipSync(bytes, { filter: (file) => file.name === selected.path });
  const document = expanded[selected.path];
  if (!document || document.byteLength !== selected.uncompressedBytes)
    throw new Error("KMZ root KML size does not match its central-directory declaration");
  return { bytes: document, path: selected.path };
}

function inertText(value: string, maximum = 64 * 1024): string {
  const normalized = value.normalize("NFC").trim();
  if (normalized.length > maximum) throw new Error(`KML text exceeds ${maximum} characters`);
  if (normalized.includes("\0")) throw new Error("KML text contains a NUL character");
  return normalized;
}

interface BoundedTextBuffer {
  readonly chunks: string[];
  length: number;
}

function appendBoundedText(buffer: BoundedTextBuffer, value: string, maximum: number): void {
  if (buffer.length + value.length > maximum)
    throw new Error(`KML text exceeds ${maximum} characters`);
  if (value.includes("\0")) throw new Error("KML text contains a NUL character");
  if (buffer.chunks.length >= KML_MAX_CAPTURE_CHUNKS)
    throw new Error(`KML text exceeds ${KML_MAX_CAPTURE_CHUNKS} parser chunks`);
  buffer.chunks.push(value);
  buffer.length += value.length;
}

function capturedText(buffer: BoundedTextBuffer | undefined): string {
  return buffer ? buffer.chunks.join("") : "";
}

function coordinates(value: string): readonly [number, number, number?][] {
  const tuples = value.trim().split(/\s+/u).filter(Boolean);
  if (tuples.length > 100_000) throw new Error("KML geometry exceeds 100000 coordinates");
  return tuples.map((tuple) => {
    const parts = tuple.split(",");
    if (parts.length < 2 || parts.length > 3) throw new Error("KML coordinate tuple is malformed");
    const longitudeToken = parts[0] ?? "";
    const latitudeToken = parts[1] ?? "";
    const altitudeToken = parts[2];
    if (
      !KML_NUMBER.test(longitudeToken) ||
      !KML_NUMBER.test(latitudeToken) ||
      (altitudeToken !== undefined && !KML_NUMBER.test(altitudeToken))
    )
      throw new Error("KML coordinate tuple must contain explicit decimal WGS84 numbers");
    const longitude = Number(longitudeToken);
    const latitude = Number(latitudeToken);
    const altitude = altitudeToken === undefined ? undefined : Number(altitudeToken);
    if (
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      (altitude !== undefined && !Number.isFinite(altitude))
    )
      throw new Error("KML coordinate is non-finite or out of WGS84 bounds");
    return altitude === undefined
      ? ([longitude, latitude] as [number, number])
      : ([longitude, latitude, altitude] as [number, number, number]);
  });
}

interface PlacemarkBuilder {
  id?: string;
  documentId?: string;
  name?: string;
  description?: string;
  timestamp?: string;
  altitudeMode?: string;
  point?: readonly [number, number, number?][];
  line?: readonly [number, number, number?][];
  folderPath: string[];
  extendedData: Record<string, string>;
}

interface KmlElementFrame {
  readonly local: string;
  readonly uri: string;
  readonly insideDescription: boolean;
  readonly inertPresentation: boolean;
  readonly documentId?: string;
  altitudeMode?: string;
  folderName?: string;
  text?: BoundedTextBuffer;
}

function parseKmlDocument(
  bytes: Uint8Array,
  format: "kml" | "kmz",
  source: KmlMigrationPreview["source"],
): KmlMigrationPreview {
  const diagnostics: ImportDiagnostic[] = [];
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return {
      format,
      parserVersion: KML_PARSER_VERSION,
      source,
      accepted: false,
      producerHints: [],
      points: [],
      links: [],
      diagnostics: [
        { severity: "error", code: "INVALID_UTF8", message: "KML is not valid UTF-8." },
      ],
      preservationNotice: "This file was rejected, so nothing was read from it.",
    };
  }
  if (/<!DOCTYPE|<!ENTITY/iu.test(text))
    diagnostics.push({
      severity: "error",
      code: "UNSAFE_XML_DECLARATION",
      message: "DTD and entity declarations are not accepted.",
    });
  if (diagnostics.some(({ severity }) => severity === "error"))
    return {
      format,
      parserVersion: KML_PARSER_VERSION,
      source,
      accepted: false,
      producerHints: [],
      points: [],
      links: [],
      diagnostics,
      preservationNotice:
        "Unsafe XML or KML constructs were rejected, so nothing was read from this file.",
    };

  const stack: KmlElementFrame[] = [];
  const folders: string[] = [];
  const placemarks: PlacemarkBuilder[] = [];
  const documentIds: string[] = [];
  let placemark: PlacemarkBuilder | undefined;
  let descriptionText: BoundedTextBuffer | undefined;
  let dataName: string | undefined;
  let parseFailure: Error | undefined;
  let rootValidated = false;
  let kmlNamespace: string | undefined;
  const presentationWarnings = new Set<"style" | "view">();
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", (error) => {
    parseFailure = error;
  });
  parser.on("opentag", (tag: SaxesTagNS) => {
    const local = tag.local;
    const inheritedPresentation = stack.at(-1)?.inertPresentation === true;
    const presentationClass =
      !inheritedPresentation && KML_PRESENTATION_ELEMENTS.has(local)
        ? local === "LookAt"
          ? "view"
          : "style"
        : undefined;
    const inertPresentation = inheritedPresentation || presentationClass !== undefined;
    if (
      KML_UNSAFE_ELEMENTS.has(local) &&
      !(inertPresentation && (local === "Icon" || local === "href"))
    )
      throw new UnsafeKmlConstructError(
        `KML element ${tag.name} can load or modify external content and is not accepted`,
      );
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.local === "href" && !inertPresentation)
        throw new UnsafeKmlConstructError(
          `KML attribute ${attribute.name} can load external content and is not accepted`,
        );
    }
    if (stack.length === 0) {
      if (local !== "kml" || !KML_ROOT_NAMESPACES.has(tag.uri))
        throw new Error(
          `Expected a KML root in a supported namespace (${[...KML_ROOT_NAMESPACES].join(", ")})`,
        );
      kmlNamespace = tag.uri;
      rootValidated = true;
    }
    if (!KML_ALLOWED_NAMESPACES.has(tag.uri))
      throw new Error(`KML element ${tag.name} uses an unsupported namespace ${tag.uri}`);
    if (stack.length >= KML_MAX_XML_DEPTH)
      throw new Error(`KML XML nesting exceeds ${KML_MAX_XML_DEPTH} elements`);
    if (
      presentationClass &&
      tag.uri === kmlNamespace &&
      !presentationWarnings.has(presentationClass)
    ) {
      presentationWarnings.add(presentationClass);
      diagnostics.push({
        severity: "warning",
        code: "PRESENTATION_CONTENT_IGNORED",
        message:
          presentationClass === "view"
            ? "KML LookAt view metadata was ignored as inert presentation content."
            : "KML styles and style references were ignored as inert presentation content.",
      });
    }
    const insideDescription = descriptionText !== undefined;
    if (tag.uri === kmlNamespace && local === "Placemark" && placemark && !inertPresentation)
      throw new Error("Nested KML Placemark elements are not accepted");
    if (
      tag.uri === KML_22_NAMESPACE &&
      (local === "Data" || local === "SimpleData") &&
      !insideDescription &&
      stack.some(
        (frame) =>
          !frame.insideDescription &&
          frame.uri === kmlNamespace &&
          (frame.local === "Data" || frame.local === "SimpleData"),
      )
    )
      throw new Error("Nested KML Data elements are not accepted");
    const sourceId = tag.attributes.id?.value;
    const elementId = typeof sourceId === "string" ? inertText(sourceId, 256) : undefined;
    if (sourceId !== undefined && !elementId) throw new Error(`KML ${local} id must not be empty`);
    const inheritedDocumentId = [...stack]
      .reverse()
      .find(({ documentId }) => documentId !== undefined)?.documentId;
    const documentId =
      tag.uri === kmlNamespace && local === "Document" && !insideDescription && !inertPresentation
        ? elementId
        : inheritedDocumentId;
    if (
      tag.uri === kmlNamespace &&
      local === "Document" &&
      elementId &&
      !insideDescription &&
      !inertPresentation
    )
      documentIds.push(elementId);
    const captureText =
      tag.uri === kmlNamespace &&
      !inertPresentation &&
      ["SimpleData", "altitudeMode", "coordinates", "name", "value", "when"].includes(local);
    stack.push({
      local,
      uri: tag.uri,
      insideDescription,
      inertPresentation,
      ...(documentId ? { documentId } : {}),
      ...(captureText && !insideDescription ? { text: { chunks: [], length: 0 } } : {}),
    });
    if (tag.uri === kmlNamespace && local === "description" && placemark && !inertPresentation) {
      if (descriptionText !== undefined)
        throw new Error("Nested KML description elements are not accepted");
      if (placemark.description !== undefined)
        throw new Error("Duplicate KML Placemark description elements are not accepted");
      descriptionText = { chunks: [], length: 0 };
    }
    if (
      tag.uri === kmlNamespace &&
      local === "Placemark" &&
      !insideDescription &&
      !inertPresentation
    ) {
      if (placemarks.length >= KML_MAX_PLACEMARKS)
        throw new Error(`KML exceeds ${KML_MAX_PLACEMARKS} placemarks`);
      placemark = {
        ...(elementId ? { id: elementId } : {}),
        ...(inheritedDocumentId ? { documentId: inheritedDocumentId } : {}),
        folderPath: [...folders],
        extendedData: {},
      };
    }
    if (
      tag.uri === kmlNamespace &&
      (local === "Data" || local === "SimpleData") &&
      placemark &&
      !insideDescription &&
      !inertPresentation
    ) {
      const name = tag.attributes.name?.value;
      dataName = typeof name === "string" ? inertText(name, 256) : undefined;
    }
  });
  parser.on("text", (value) => {
    if (descriptionText !== undefined)
      appendBoundedText(descriptionText, value, KML_MAX_TEXT_CHARACTERS);
    const frame = stack.at(-1);
    if (frame?.text !== undefined)
      appendBoundedText(
        frame.text,
        value,
        frame.local === "coordinates" ? KML_MAX_COORDINATE_CHARACTERS : KML_MAX_TEXT_CHARACTERS,
      );
  });
  parser.on("cdata", (value) => {
    if (descriptionText !== undefined)
      appendBoundedText(descriptionText, value, KML_MAX_TEXT_CHARACTERS);
    const frame = stack.at(-1);
    if (frame?.text !== undefined)
      appendBoundedText(
        frame.text,
        value,
        frame.local === "coordinates" ? KML_MAX_COORDINATE_CHARACTERS : KML_MAX_TEXT_CHARACTERS,
      );
  });
  parser.on("closetag", (tag) => {
    const local = tag.local;
    const frame = stack.at(-1);
    const isKmlElement =
      frame?.uri === kmlNamespace &&
      frame?.insideDescription === false &&
      frame?.inertPresentation === false;
    const value = inertText(capturedText(frame?.text));
    const parent = stack.at(-2);
    if (isKmlElement && local === "name" && parent?.local === "Folder") {
      if (parent.folderName !== undefined)
        throw new Error("Duplicate KML Folder name elements are not accepted");
      parent.folderName = value;
      if (value) folders.push(value);
    }
    if (isKmlElement && local === "Folder" && frame?.folderName) folders.pop();
    if (isKmlElement && local === "name" && parent?.local === "Placemark" && placemark) {
      if (placemark.name !== undefined)
        throw new Error("Duplicate KML Placemark name elements are not accepted");
      placemark.name = value;
    }
    if (isKmlElement && local === "description" && placemark) {
      placemark.description = inertText(capturedText(descriptionText));
      descriptionText = undefined;
    }
    if (isKmlElement && local === "when" && placemark) {
      if (placemark.timestamp !== undefined)
        throw new Error("Duplicate KML Placemark timestamps are not accepted");
      placemark.timestamp = value;
    }
    if (isKmlElement && local === "altitudeMode" && placemark) {
      if (parent?.altitudeMode !== undefined)
        throw new Error("Duplicate KML altitudeMode elements are not accepted");
      if (parent) parent.altitudeMode = value;
      placemark.altitudeMode = value;
    }
    if (isKmlElement && local === "coordinates" && placemark) {
      const parsed = coordinates(capturedText(frame?.text));
      const insidePoint = stack.some(
        ({ insideDescription: inert, local: ancestor, uri }) =>
          !inert && uri === kmlNamespace && ancestor === "Point",
      );
      const insideLine = stack.some(
        ({ insideDescription: inert, local: ancestor, uri }) =>
          !inert && uri === kmlNamespace && ancestor === "LineString",
      );
      if (insidePoint && insideLine)
        throw new Error("Nested KML Point and LineString geometry is not accepted");
      if (insidePoint) {
        if (placemark.point !== undefined)
          throw new Error("Multiple KML Point geometries in one Placemark are not accepted");
        placemark.point = parsed;
      }
      if (insideLine) {
        if (placemark.line !== undefined)
          throw new Error("Multiple KML LineString geometries in one Placemark are not accepted");
        placemark.line = parsed;
      }
    }
    if (isKmlElement && (local === "value" || local === "SimpleData") && placemark && dataName) {
      if (Object.hasOwn(placemark.extendedData, dataName))
        throw new Error(`Duplicate KML ExtendedData field is not accepted: ${dataName}`);
      placemark.extendedData[dataName] = value;
    }
    if (isKmlElement && (local === "Data" || local === "SimpleData")) dataName = undefined;
    if (isKmlElement && local === "Placemark" && placemark) {
      placemarks.push(placemark);
      placemark = undefined;
    }
    stack.pop();
  });
  try {
    parser.write(text).close();
  } catch (error) {
    parseFailure = error instanceof Error ? error : new Error(String(error));
  }
  if (!parseFailure && !rootValidated)
    parseFailure = new Error("KML document has no supported KML root element");
  if (parseFailure)
    return {
      format,
      parserVersion: KML_PARSER_VERSION,
      source,
      accepted: false,
      producerHints: [],
      points: [],
      links: [],
      diagnostics: [
        ...diagnostics,
        {
          severity: "error",
          code:
            parseFailure instanceof UnsafeKmlConstructError
              ? "REMOTE_OR_EXECUTABLE_KML"
              : "MALFORMED_XML",
          message: parseFailure.message,
        },
      ],
      preservationNotice: "This file could not be read as XML, so nothing was taken from it.",
    };

  const identityByPlacemark = new Map<PlacemarkBuilder, string>();
  const fallbackIdentityCounts = new Map<string, number>();
  let unstablePlacemarkIdentities = 0;
  for (const candidate of placemarks) {
    if (!candidate.point && !candidate.line) continue;
    let identity: readonly unknown[] | undefined;
    if (candidate.id) {
      identity = [["placemark-id", candidate.id]];
    } else if (candidate.name) {
      const fallbackIdentity = JSON.stringify([
        candidate.documentId ? ["document-id", candidate.documentId] : ["unscoped-kml-document"],
        [
          "folder-and-name",
          candidate.folderPath.map((folder) => folder.toLocaleLowerCase("en-US")),
          candidate.name.toLocaleLowerCase("en-US"),
        ],
      ]);
      fallbackIdentityCounts.set(
        fallbackIdentity,
        (fallbackIdentityCounts.get(fallbackIdentity) ?? 0) + 1,
      );
      identityByPlacemark.set(candidate, fallbackIdentity);
    }
    if (identity) identityByPlacemark.set(candidate, JSON.stringify(identity));
    else if (!identityByPlacemark.has(candidate)) unstablePlacemarkIdentities += 1;
  }
  const ambiguousFallbackIdentities = [...fallbackIdentityCounts.values()].reduce(
    (count, occurrences) => count + Math.max(0, occurrences - 1),
    0,
  );
  if (unstablePlacemarkIdentities > 0)
    diagnostics.push({
      severity: "error",
      code: "UNSTABLE_KML_PLACEMARK_IDENTITY",
      message: `${unstablePlacemarkIdentities} KML ${unstablePlacemarkIdentities === 1 ? "placemark has" : "placemarks have"} geometry but no stable identity. Provide a Placemark id or a unique bounded name/folder path.`,
    });
  if (ambiguousFallbackIdentities > 0)
    diagnostics.push({
      severity: "error",
      code: "AMBIGUOUS_KML_PLACEMARK_IDENTITY",
      message: `${ambiguousFallbackIdentities} KML ${ambiguousFallbackIdentities === 1 ? "placemark reuses" : "placemarks reuse"} the same normalized folder and name without explicit ids. Add unique Placemark ids before import.`,
    });

  const points: KmlPointMigration[] = [];
  const pointByCoordinate = new Map<string, string[]>();
  const keyFor = (placemarkValue: PlacemarkBuilder, kind: string): string | undefined => {
    const identity = identityByPlacemark.get(placemarkValue);
    return identity ? `${kind}:kml:${sha256Hex(new TextEncoder().encode(identity))}` : undefined;
  };
  placemarks.forEach((candidate, index) => {
    if (!candidate.point) return;
    if (candidate.point.length !== 1) {
      diagnostics.push({
        severity: "warning",
        code: "UNMAPPED_POINT_GEOMETRY",
        message: `Placemark ${index + 1} contains an ambiguous Point geometry.`,
      });
      return;
    }
    const point = candidate.point[0];
    if (!point) return;
    const [longitude, latitude, altitudeM] = point;
    const externalKey = keyFor(candidate, "site");
    if (!externalKey) return;
    points.push({
      externalKey,
      name: candidate.name || `Imported point ${index + 1}`,
      longitude,
      latitude,
      ...(altitudeM === undefined ? {} : { altitudeM }),
      ...(candidate.altitudeMode ? { altitudeMode: candidate.altitudeMode } : {}),
      ...(candidate.description ? { description: candidate.description } : {}),
      ...(candidate.timestamp ? { timestamp: candidate.timestamp } : {}),
      folderPath: candidate.folderPath,
      extendedData: candidate.extendedData,
    });
    const coordinateKey = `${longitude.toFixed(9)},${latitude.toFixed(9)}`;
    pointByCoordinate.set(coordinateKey, [
      ...(pointByCoordinate.get(coordinateKey) ?? []),
      externalKey,
    ]);
  });

  const links: KmlLinkMigration[] = [];
  placemarks.forEach((candidate, index) => {
    if (!candidate.line) return;
    if (candidate.line.length < 2) {
      diagnostics.push({
        severity: "warning",
        code: "UNMAPPED_LINE_GEOMETRY",
        message: `Placemark ${index + 1} has fewer than two line coordinates.`,
      });
      return;
    }
    const first = candidate.line[0];
    const last = candidate.line.at(-1);
    if (!first || !last) return;
    const externalKey = keyFor(candidate, "link");
    if (!externalKey) return;
    const firstMatches =
      pointByCoordinate.get(`${first[0].toFixed(9)},${first[1].toFixed(9)}`) ?? [];
    const lastMatches = pointByCoordinate.get(`${last[0].toFixed(9)},${last[1].toFixed(9)}`) ?? [];
    const firstMatch = firstMatches[0];
    const lastMatch = lastMatches[0];
    const endpointExternalKeys =
      firstMatches.length === 1 &&
      lastMatches.length === 1 &&
      firstMatch !== undefined &&
      lastMatch !== undefined &&
      firstMatch !== lastMatch
        ? ([firstMatch, lastMatch] as const)
        : undefined;
    if (!endpointExternalKeys)
      diagnostics.push({
        severity: "warning",
        code: "LINK_ENDPOINTS_REQUIRE_MAPPING",
        message: `Line placemark ${index + 1} was retained but its endpoint identity is not unambiguous.`,
      });
    links.push({
      externalKey,
      name: candidate.name || `Imported line ${index + 1}`,
      ...(endpointExternalKeys ? { endpointExternalKeys } : {}),
      coordinates: candidate.line,
      ...(candidate.description ? { description: candidate.description } : {}),
      folderPath: candidate.folderPath,
      extendedData: candidate.extendedData,
    });
  });
  const producerHints = [
    ...(kmlNamespace && KML_GOOGLE_NAMESPACES.has(kmlNamespace)
      ? ["legacy-google-kml-namespace"]
      : []),
    ...new Set(
      placemarks.flatMap(({ extendedData }) =>
        Object.entries(extendedData)
          .filter(([key, value]) =>
            /producer|software|generator|linkplanner|radio.?mobile/iu.test(`${key} ${value}`),
          )
          .map(([key, value]) => `${key}=${value}`),
      ),
    ),
  ].slice(0, 20);
  const placemarkIdCounts = new Map<string, number>();
  for (const { id } of placemarks) {
    if (id) placemarkIdCounts.set(id, (placemarkIdCounts.get(id) ?? 0) + 1);
  }
  const duplicatePlacemarkIds = [...placemarkIdCounts.values()].reduce(
    (count, occurrences) => count + Math.max(0, occurrences - 1),
    0,
  );
  if (duplicatePlacemarkIds > 0)
    diagnostics.push({
      severity: "error",
      code: "DUPLICATE_KML_PLACEMARK_ID",
      message: `${duplicatePlacemarkIds} KML ${duplicatePlacemarkIds === 1 ? "placemark reuses" : "placemarks reuse"} an identifier. KML identifiers must be unique within one source.`,
    });
  const documentIdCounts = new Map<string, number>();
  for (const id of documentIds) documentIdCounts.set(id, (documentIdCounts.get(id) ?? 0) + 1);
  const duplicateDocumentIds = [...documentIdCounts.values()].reduce(
    (count, occurrences) => count + Math.max(0, occurrences - 1),
    0,
  );
  if (duplicateDocumentIds > 0)
    diagnostics.push({
      severity: "error",
      code: "DUPLICATE_KML_DOCUMENT_ID",
      message: `${duplicateDocumentIds} KML ${duplicateDocumentIds === 1 ? "Document reuses" : "Documents reuse"} an identifier. Document identifiers used as import namespaces must be unique.`,
    });
  return {
    format,
    parserVersion: KML_PARSER_VERSION,
    source,
    accepted:
      duplicatePlacemarkIds === 0 &&
      duplicateDocumentIds === 0 &&
      unstablePlacemarkIdentities === 0 &&
      ambiguousFallbackIdentities === 0,
    producerHints,
    points,
    links,
    diagnostics,
    preservationNotice:
      "This preview keeps what the file actually carries: the shapes you can see, its text (never treated as instructions), timestamps, altitude details, and any ExtendedData. Any of the vendor's own RF settings, equipment, terrain, and calculation results that the export left out cannot be recovered here, and nothing is invented to fill the gap.",
  };
}

export function previewKmlMigration(
  source: ImportSource,
  format: "kml" | "kmz",
): KmlMigrationPreview {
  const fingerprint = {
    sha256: sha256Hex(source.bytes),
    byteLength: source.bytes.byteLength,
    ...(source.fileName ? { fileName: source.fileName } : {}),
  };
  try {
    const document = format === "kmz" ? extractKmlFromKmz(source.bytes).bytes : source.bytes;
    if (document.byteLength > KMZ_MAX_UNCOMPRESSED_BYTES)
      throw new Error(`KML exceeds the ${KMZ_MAX_UNCOMPRESSED_BYTES}-byte limit`);
    return parseKmlDocument(document, format, fingerprint);
  } catch (error) {
    return {
      format,
      parserVersion: KML_PARSER_VERSION,
      source: fingerprint,
      accepted: false,
      producerHints: [],
      points: [],
      links: [],
      diagnostics: [
        {
          severity: "error",
          code: "UNSAFE_KML_SOURCE",
          message: error instanceof Error ? error.message : "KML/KMZ source was rejected.",
        },
      ],
      preservationNotice: "This file did not pass the safety checks, so nothing was read from it.",
    };
  }
}

function migrationEvidence(
  migration: KmlMigrationPreview,
  point: KmlPointMigration,
): string | undefined {
  const evidence = {
    sourceSha256: migration.source.sha256,
    ...(migration.source.fileName ? { sourceFileName: migration.source.fileName } : {}),
    ...(migration.producerHints.length > 0 ? { producerHints: migration.producerHints } : {}),
    ...(point.description ? { description: point.description } : {}),
    ...(point.altitudeM === undefined ? {} : { sourceAltitudeM: point.altitudeM }),
    ...(point.altitudeMode ? { altitudeMode: point.altitudeMode } : {}),
    ...(point.timestamp ? { timestamp: point.timestamp } : {}),
    ...(point.folderPath.length > 0 ? { folderPath: point.folderPath } : {}),
    ...(Object.keys(point.extendedData).length > 0 ? { extendedData: point.extendedData } : {}),
  };
  return Object.keys(evidence).length > 0
    ? `KML migration evidence: ${JSON.stringify(evidence)}`
    : undefined;
}

/**
 * Converts only the site records that the project model can represent without inventing RF data.
 * Line evidence remains on KmlMigrationPreview for explicit endpoint/RF mapping by the caller.
 */
export function kmlSitesImportPreview(migration: KmlMigrationPreview): ImportPreview {
  const records: NormalizedSiteRecord[] = migration.points.map((point, index) => {
    const evidence = migrationEvidence(migration, point);
    return {
      kind: "site",
      externalKey: point.externalKey,
      externalKeyOrigin: "source",
      sourceExternalKey: point.externalKey,
      name: point.name,
      latitudeDegrees: point.latitude,
      longitudeDegrees: point.longitude,
      ...(evidence === undefined ? {} : { description: evidence }),
      sourceRecordIndex: index,
    };
  });
  const keyCounts = new Map<string, number>();
  for (const record of records)
    keyCounts.set(record.externalKey, (keyCounts.get(record.externalKey) ?? 0) + 1);
  const duplicateRecords = [...keyCounts.values()].reduce(
    (count, occurrences) => count + Math.max(0, occurrences - 1),
    0,
  );
  const diagnostics = [
    ...migration.diagnostics,
    ...(duplicateRecords > 0
      ? [
          {
            severity: "error" as const,
            code: "DUPLICATE_KML_EXTERNAL_KEY",
            message: `${duplicateRecords} KML point ${duplicateRecords === 1 ? "record reuses" : "records reuse"} a placemark identifier. Duplicate identifiers must be resolved in the source before import.`,
          },
        ]
      : []),
    ...(migration.links.length > 0
      ? [
          {
            severity: "warning" as const,
            code: "KML_LINKS_REQUIRE_RF_MAPPING",
            message: `${migration.links.length} line ${migration.links.length === 1 ? "placemark is" : "placemarks are"} available in this preview but a site mapping persists sites only. Apply the sites first, then preview the same file with a link mapping; RF engineering values absent from KML are recorded as unresolved and never inferred.`,
          },
        ]
      : []),
  ];
  const accepted = migration.accepted && records.length > 0 && duplicateRecords === 0;
  return {
    format: migration.format,
    parserVersion: migration.parserVersion,
    normalizationVersion: "kml-site-migration@1.0.0",
    source: migration.source,
    mapping: { kind: "site", name: "KML Placemark/name" },
    accepted,
    records,
    diagnostics:
      migration.accepted && records.length === 0
        ? [
            ...diagnostics,
            {
              severity: "error",
              code: "NO_KML_POINT_SITES",
              message: "The KML/KMZ contains no Point placemarks that can be imported as sites.",
            },
          ]
        : diagnostics,
    diagnosticsTruncated: false,
    statistics: {
      candidateRecords: migration.points.length,
      acceptedRecords: records.length,
      rejectedRecords: migration.accepted ? 0 : migration.points.length,
      duplicateRecords,
    },
  };
}

export const KML_LINK_NORMALIZATION_VERSION = "kml-link-migration@1.0.0";

/**
 * KML line geometry states where a path runs and nothing else: no frequency, no channel width,
 * no antenna height, and no equipment reference of any kind. The required engineering inputs are
 * therefore enumerated as unresolved, while equipment inputs stay genuinely absent rather than
 * being reported as failed lookups the source never attempted.
 */
const KML_LINK_UNRESOLVED_INPUTS: readonly NormalizedUnresolvedInput[] = [
  {
    path: "frequencyMHz",
    reason: "KML line geometry states no operating frequency.",
  },
  {
    path: "channelWidthMHz",
    reason: "KML line geometry states no channel width.",
  },
  {
    path: "endpointA.antennaHeightM",
    reason: "KML line geometry states no antenna centreline height for this end.",
  },
  {
    path: "endpointB.antennaHeightM",
    reason: "KML line geometry states no antenna centreline height for this end.",
  },
];

function kmlLinkEvidence(migration: KmlMigrationPreview, link: KmlLinkMigration): string {
  return `KML link migration evidence: ${JSON.stringify({
    sourceSha256: migration.source.sha256,
    ...(migration.source.fileName ? { sourceFileName: migration.source.fileName } : {}),
    ...(migration.producerHints.length > 0 ? { producerHints: migration.producerHints } : {}),
    ...(link.description ? { description: link.description } : {}),
    ...(link.folderPath.length > 0 ? { folderPath: link.folderPath } : {}),
    ...(Object.keys(link.extendedData).length > 0 ? { extendedData: link.extendedData } : {}),
    coordinateCount: link.coordinates.length,
  })}`;
}

/**
 * Converts KML/KMZ line placemarks into RF link records carrying only endpoint identity and the
 * link's own name. Ambiguous endpoint identity is fatal rather than guessed, because a link drawn
 * between the wrong sites is worse than a refused import.
 */
export function kmlLinksImportPreview(migration: KmlMigrationPreview): ImportPreview {
  const records: NormalizedLinkRecord[] = [];
  const diagnostics: ImportDiagnostic[] = [...migration.diagnostics];
  migration.links.forEach((link, sourceRecordIndex) => {
    const endpoints = link.endpointExternalKeys;
    if (!endpoints) {
      diagnostics.push({
        severity: "error",
        code: "KML_LINK_ENDPOINTS_UNRESOLVED",
        recordIndex: sourceRecordIndex,
        message: `KML line placemark ${JSON.stringify(link.name)} does not start and end at exactly one Point placemark each, so its endpoint identity cannot be established. Resolve the geometry in the source; endpoints are never guessed.`,
      });
      return;
    }
    records.push({
      kind: "link",
      externalKey: link.externalKey,
      externalKeyOrigin: "source",
      sourceExternalKey: link.externalKey,
      name: link.name,
      endpointA: { siteExternalKey: endpoints[0] },
      endpointB: { siteExternalKey: endpoints[1] },
      unresolvedInputs: KML_LINK_UNRESOLVED_INPUTS,
      description: kmlLinkEvidence(migration, link),
      sourceRecordIndex,
    });
  });
  const keyCounts = new Map<string, number>();
  for (const record of records)
    keyCounts.set(record.externalKey, (keyCounts.get(record.externalKey) ?? 0) + 1);
  const duplicateRecords = [...keyCounts.values()].reduce(
    (count, occurrences) => count + Math.max(0, occurrences - 1),
    0,
  );
  if (duplicateRecords > 0)
    diagnostics.push({
      severity: "error",
      code: "DUPLICATE_KML_EXTERNAL_KEY",
      message: `${duplicateRecords} KML line ${duplicateRecords === 1 ? "record reuses" : "records reuse"} a placemark identifier. Duplicate identifiers must be resolved in the source before import.`,
    });
  if (migration.accepted && migration.links.length === 0)
    diagnostics.push({
      severity: "error",
      code: "NO_KML_LINE_LINKS",
      message: "The KML/KMZ contains no LineString placemarks that can be imported as RF links.",
    });
  return {
    format: migration.format,
    parserVersion: migration.parserVersion,
    normalizationVersion: KML_LINK_NORMALIZATION_VERSION,
    source: migration.source,
    mapping: { kind: "link", name: "KML Placemark/name" },
    accepted: migration.accepted && records.length > 0 && duplicateRecords === 0,
    records,
    diagnostics,
    diagnosticsTruncated: false,
    statistics: {
      candidateRecords: migration.links.length,
      acceptedRecords: records.length,
      rejectedRecords: migration.links.length - records.length,
      duplicateRecords,
    },
  };
}
