/**
 * Record-level scenario comparison with explicit identity semantics.
 *
 * A materialized clone re-mints every entity ID, so record identity across two scenarios has to be
 * derived, never assumed. This module derives it in a fixed order — clone lineage first, then a
 * natural key — and reports every record it cannot resolve to exactly one counterpart as
 * `ambiguous` instead of picking a winner. Duplicate keys are collected in multimaps precisely so
 * that a second record with the same key can never overwrite the first: an engineer comparing two
 * design alternatives must be told "these two records are indistinguishable", never shown a diff
 * that quietly dropped one of them.
 *
 * Count-level facts stay in {@link compareScenarioSummaries}; this module compares stored inputs,
 * never ranks scenarios and never recomputes engineering results.
 */

import type {
  Device,
  EntityType,
  JsonValue,
  NetworkInterface,
  ProjectState,
  RfLink,
  Site,
} from "./domain.js";
import { type ScenarioFieldChange, scenarioFieldChanges } from "./scenario-fields.js";
import { scenarioCloneEntityId, scenarioLineage } from "./scenarios.js";

export type ScenarioRecordType = "site" | "device" | "rfLink";
export type ScenarioRecordDisposition = "matched" | "added" | "removed" | "ambiguous";
/** How the identity behind a comparison entry was established. */
export type ScenarioRecordIdentitySource = "lineage" | "natural-key" | "unresolved";

export interface ComparedScenarioRecord {
  recordType: ScenarioRecordType;
  disposition: ScenarioRecordDisposition;
  identitySource: ScenarioRecordIdentitySource;
  /** Human-readable identity of the record, taken from the left side when both are present. */
  label: string;
  /** Every left-side record that resolved to this identity. Never truncated or overwritten. */
  leftIds: string[];
  rightIds: string[];
  /** Present only when identity could not be resolved to at most one record per side. */
  ambiguityReason?: string;
  /** Stored content changes; excludes identity and provenance. Empty for ambiguous records. */
  fields: ScenarioFieldChange[];
}

export interface ScenarioRecordComparison {
  leftScenarioId: string;
  rightScenarioId: string;
  /** Bounded by the comparison limits. `counts` always covers every record. */
  records: ComparedScenarioRecord[];
  counts: Record<ScenarioRecordDisposition, number>;
  /** Total entries before the response bounds were applied. */
  totalRecordCount: number;
  truncated: boolean;
  limitation: string;
}

export interface ScenarioRecordComparisonOptions {
  /** Maximum entries returned. Counts and dispositions are still computed over every record. */
  maxRecords?: number;
  maxSerializedBytes?: number;
}

const RECORD_TYPE_ORDER: Record<ScenarioRecordType, number> = { site: 0, device: 1, rfLink: 2 };

type IdentityRecordType = ScenarioRecordType | "interface";

const CLONE_ENTITY_TYPE: Record<IdentityRecordType, EntityType> = {
  site: "site",
  device: "device",
  rfLink: "rfLink",
  interface: "interface",
};

const FORK_MANIFEST_COLLECTION: Record<
  IdentityRecordType,
  "sites" | "devices" | "rfLinks" | "interfaces"
> = {
  site: "sites",
  device: "devices",
  rfLink: "rfLinks",
  interface: "interfaces",
};

const LIMITATION =
  "Record identity is resolved from clone lineage, then from a natural key. Records that cannot be resolved to at most one counterpart per side are reported as ambiguous rather than matched. Stored fields of sites, devices and RF links are compared, excluding record IDs, scenario ownership and provenance. Proven counterparts normalize site, device and interface references. Interface contents, equipment-binding contents and engineering evidence are not compared; equipment reference changes remain visible.";

const TRUNCATION_LIMITATION =
  " The entry list was bounded by the comparison limits and holds the first entries in the deterministic order above; counts cover every record.";

/** Entry-count default, matching the revision diff's `maxChanges`. */
const DEFAULT_MAX_COMPARED_RECORDS = 10_000;
/** Half the MCP response limit, so the bounded entry list can never crowd out the summary. */
const DEFAULT_MAX_COMPARED_BYTES = 5 * 1024 * 1024;

// The accepted ranges mirror the revision diff bounds so the two comparison APIs behave alike.
function boundedLimit(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > 100_000)
    throw new RangeError(`${label} must be a positive safe integer no greater than 100000`);
  return result;
}

function boundedSerializedBytes(value: number | undefined): number {
  const result = value ?? DEFAULT_MAX_COMPARED_BYTES;
  if (!Number.isSafeInteger(result) || result < 1_024 || result > 50 * 1024 * 1024)
    throw new RangeError("maxSerializedBytes must be between 1024 bytes and 50 MiB");
  return result;
}

/** Case- and width-insensitive comparison key for an operator-entered name. */
function nameKey(value: string): string {
  return value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

/**
 * Composes a lookup key from several parts without letting the parts bleed into each other.
 *
 * Names and record IDs are operator-supplied and may contain any separator character, so joining
 * them with a delimiter is not injective: site "alpha" with device "beta|gamma" would compose to
 * the same key as site "alpha|beta" with device "gamma", and the comparison would report two
 * unrelated records as one matched pair. JSON array encoding escapes its own delimiters, so
 * distinct part tuples always produce distinct keys.
 */
function compositeKey(...parts: readonly (string | readonly string[])[]): string {
  return JSON.stringify(parts);
}

interface RecordSource {
  scenarioId: string;
  recordId: string;
}

/**
 * Resolves each record of one scenario to the record it was cloned from, one generation up.
 *
 * Two sources are possible and mutually exclusive by construction: a persisted fork manifest (the
 * source scenario is gone) or forward recomputation of the deterministic clone IDs over the base
 * scenario's own records (the ordinary case). Neither is an inheritance relationship — the clone
 * owns its records outright.
 */
function parentSources(
  state: ProjectState,
  scenarioId: string,
  recordType: IdentityRecordType,
): Map<string, RecordSource> {
  const sources = new Map<string, RecordSource>();
  const scenario = state.scenarios.find(({ id }) => id === scenarioId);
  if (!scenario) return sources;
  if (scenario.forkManifest) {
    const mapping = scenario.forkManifest[FORK_MANIFEST_COLLECTION[recordType]];
    for (const [cloneId, sourceId] of Object.entries(mapping))
      sources.set(cloneId, {
        scenarioId: scenario.forkManifest.sourceScenarioId,
        recordId: sourceId,
      });
    return sources;
  }
  if (!scenario.baseScenarioId) return sources;
  const baseScenarioId = scenario.baseScenarioId;
  for (const record of ownedRecords(state, baseScenarioId, recordType)) {
    sources.set(scenarioCloneEntityId(scenarioId, CLONE_ENTITY_TYPE[recordType], record.id), {
      scenarioId: baseScenarioId,
      recordId: record.id,
    });
  }
  return sources;
}

function ownedRecords(
  state: ProjectState,
  scenarioId: string,
  recordType: IdentityRecordType,
): Array<Site | Device | RfLink | NetworkInterface> {
  if (recordType === "site") return state.sites.filter((site) => site.scenarioId === scenarioId);
  if (recordType === "device")
    return state.devices.filter((device) => device.scenarioId === scenarioId);
  if (recordType === "interface") {
    const devices = new Set(
      state.devices.filter((device) => device.scenarioId === scenarioId).map(({ id }) => id),
    );
    return state.interfaces.filter((record) => devices.has(record.deviceId));
  }
  return state.rfLinks.filter((link) => link.scenarioId === scenarioId);
}

/**
 * Walks a record to its oldest reachable ancestor ID. Two records that resolve to the same
 * ancestor are the same record in two scenarios, whether they are parent and child, siblings, or
 * separated by several clone generations.
 */
function lineageRootId(
  state: ProjectState,
  sourceCache: Map<string, Map<string, RecordSource>>,
  scenarioId: string,
  recordType: IdentityRecordType,
  recordId: string,
): string {
  let current: RecordSource = { scenarioId, recordId };
  const visited = new Set<string>();
  while (!visited.has(compositeKey(current.scenarioId, current.recordId))) {
    visited.add(compositeKey(current.scenarioId, current.recordId));
    const cacheKey = compositeKey(current.scenarioId, recordType);
    let sources = sourceCache.get(cacheKey);
    if (!sources) {
      sources = parentSources(state, current.scenarioId, recordType);
      sourceCache.set(cacheKey, sources);
    }
    const parent = sources.get(current.recordId);
    if (!parent) return current.recordId;
    current = parent;
  }
  return current.recordId;
}

interface KeyedRecord {
  id: string;
  key: string;
  label: string;
}

interface KeyGrouping {
  matched: Array<{ left: KeyedRecord; right: KeyedRecord }>;
  ambiguous: Array<{ left: KeyedRecord[]; right: KeyedRecord[] }>;
  leftOnly: KeyedRecord[];
  rightOnly: KeyedRecord[];
}

function multimap(records: readonly KeyedRecord[]): Map<string, KeyedRecord[]> {
  const grouped = new Map<string, KeyedRecord[]>();
  for (const record of records) {
    // Append, never overwrite: a duplicate key is evidence to report, not a record to discard.
    const existing = grouped.get(record.key);
    if (existing) existing.push(record);
    else grouped.set(record.key, [record]);
  }
  return grouped;
}

/** Pairs records by key. A key that holds more than one record on a matching side is ambiguous. */
function groupByKey(left: readonly KeyedRecord[], right: readonly KeyedRecord[]): KeyGrouping {
  const leftByKey = multimap(left);
  const rightByKey = multimap(right);
  const grouping: KeyGrouping = { matched: [], ambiguous: [], leftOnly: [], rightOnly: [] };
  for (const [key, leftRecords] of leftByKey) {
    const rightRecords = rightByKey.get(key) ?? [];
    if (rightRecords.length === 0) {
      grouping.leftOnly.push(...leftRecords);
      continue;
    }
    const [firstLeft] = leftRecords;
    const [firstRight] = rightRecords;
    if (leftRecords.length === 1 && rightRecords.length === 1 && firstLeft && firstRight)
      grouping.matched.push({ left: firstLeft, right: firstRight });
    else grouping.ambiguous.push({ left: leftRecords, right: rightRecords });
  }
  for (const [key, rightRecords] of rightByKey) {
    if (!leftByKey.has(key)) grouping.rightOnly.push(...rightRecords);
  }
  return grouping;
}

type SiteIdentity = { key: string; ambiguous: boolean };

interface TypeResult {
  records: ComparedScenarioRecord[];
  /** Identity assigned to each matched or ambiguous record, keyed by record ID on either side. */
  identity: Map<string, SiteIdentity>;
}

function comparedRecord(
  recordType: ScenarioRecordType,
  disposition: ScenarioRecordDisposition,
  identitySource: ScenarioRecordIdentitySource,
  label: string,
  leftIds: string[],
  rightIds: string[],
  ambiguityReason?: string,
): ComparedScenarioRecord {
  return {
    recordType,
    disposition,
    identitySource,
    label,
    leftIds,
    rightIds,
    ...(ambiguityReason === undefined ? {} : { ambiguityReason }),
    fields: [],
  };
}

/**
 * Resolves one record type in two passes: exact clone lineage, then the natural key over whatever
 * the first pass left unmatched.
 *
 * The natural-key pass deliberately also covers records that *do* have lineage but found no
 * counterpart, because a lineage root the other scenario never saw carries no identity information
 * for this comparison — an imported scenario and a cloned scenario must still be comparable.
 */
function compareRecordType(
  recordType: ScenarioRecordType,
  lineage: { left: KeyedRecord[]; right: KeyedRecord[] },
  naturalKeyOf: (record: KeyedRecord) => { key: string; ambiguous: boolean },
): TypeResult {
  const records: ComparedScenarioRecord[] = [];
  const identity = new Map<string, SiteIdentity>();
  const lineageGrouping = groupByKey(lineage.left, lineage.right);
  for (const { left, right } of lineageGrouping.matched) {
    records.push(
      comparedRecord(recordType, "matched", "lineage", left.label, [left.id], [right.id]),
    );
    const shared = { key: compositeKey("lineage", left.key), ambiguous: false };
    identity.set(left.id, shared);
    identity.set(right.id, shared);
  }
  for (const collision of lineageGrouping.ambiguous) {
    const label = collision.left[0]?.label ?? collision.right[0]?.label ?? "";
    records.push(
      comparedRecord(
        recordType,
        "ambiguous",
        "lineage",
        label,
        collision.left.map(({ id }) => id),
        collision.right.map(({ id }) => id),
        "Several records share one clone-lineage ancestor; identity cannot be resolved to a single pair.",
      ),
    );
    for (const record of [...collision.left, ...collision.right])
      identity.set(record.id, {
        key: compositeKey("ambiguous-lineage", record.key),
        ambiguous: true,
      });
  }

  const unresolved: ComparedScenarioRecord[] = [];
  const keyed = (leftovers: KeyedRecord[], side: "left" | "right"): KeyedRecord[] => {
    const result: KeyedRecord[] = [];
    for (const record of leftovers) {
      const natural = naturalKeyOf(record);
      if (natural.ambiguous) {
        // The record's own key is fine, but the record it hangs off could not be identified.
        unresolved.push(
          comparedRecord(
            recordType,
            "ambiguous",
            "unresolved",
            record.label,
            side === "left" ? [record.id] : [],
            side === "left" ? [] : [record.id],
            "The site this record belongs to is itself ambiguous, so the record cannot be identified across scenarios.",
          ),
        );
        identity.set(record.id, { key: compositeKey("unresolved", record.id), ambiguous: true });
        continue;
      }
      result.push({ ...record, key: natural.key });
    }
    return result;
  };
  const naturalGrouping = groupByKey(
    keyed(lineageGrouping.leftOnly, "left"),
    keyed(lineageGrouping.rightOnly, "right"),
  );
  for (const { left, right } of naturalGrouping.matched) {
    records.push(
      comparedRecord(recordType, "matched", "natural-key", left.label, [left.id], [right.id]),
    );
    const shared = { key: compositeKey("natural", left.key), ambiguous: false };
    identity.set(left.id, shared);
    identity.set(right.id, shared);
  }
  for (const collision of naturalGrouping.ambiguous) {
    const label = collision.left[0]?.label ?? collision.right[0]?.label ?? "";
    records.push(
      comparedRecord(
        recordType,
        "ambiguous",
        "natural-key",
        label,
        collision.left.map(({ id }) => id),
        collision.right.map(({ id }) => id),
        "Several records share one natural key, so no single counterpart can be chosen.",
      ),
    );
    for (const record of [...collision.left, ...collision.right])
      identity.set(record.id, {
        key: compositeKey("ambiguous-natural", record.key),
        ambiguous: true,
      });
  }
  for (const record of naturalGrouping.leftOnly) {
    records.push(
      comparedRecord(recordType, "removed", "natural-key", record.label, [record.id], []),
    );
    identity.set(record.id, { key: compositeKey("left-only", record.id), ambiguous: false });
  }
  for (const record of naturalGrouping.rightOnly) {
    records.push(comparedRecord(recordType, "added", "natural-key", record.label, [], [record.id]));
    identity.set(record.id, { key: compositeKey("right-only", record.id), ambiguous: false });
  }
  return { records: [...records, ...unresolved], identity };
}

/**
 * Bounds the returned entry list by count and serialized size.
 *
 * Mirrors the revision-diff bounds: an oversized comparison must still answer, so the caller gets a
 * deterministic prefix plus complete counts rather than a failed request.
 */
function boundedRecords(
  records: readonly ComparedScenarioRecord[],
  options: ScenarioRecordComparisonOptions,
): ComparedScenarioRecord[] {
  const maxRecords = boundedLimit(options.maxRecords, DEFAULT_MAX_COMPARED_RECORDS, "maxRecords");
  const maxBytes = boundedSerializedBytes(options.maxSerializedBytes);
  const bounded: ComparedScenarioRecord[] = [];
  let bytes = 0;
  for (const record of records) {
    if (bounded.length >= maxRecords) break;
    bytes += new TextEncoder().encode(JSON.stringify(record)).byteLength + 1;
    if (bytes > maxBytes) break;
    bounded.push(record);
  }
  return bounded;
}

function requireScenario(state: ProjectState, scenarioId: string): void {
  // Resolving the lineage also rejects missing scenarios and cyclic baseScenarioId chains.
  scenarioLineage(state, scenarioId);
}

/**
 * Compares the durable records of two scenarios in one project state.
 *
 * Returns one entry per resolved identity; every record on both sides appears in exactly one entry,
 * so nothing is silently dropped. A very large pair of scenarios yields a bounded entry list rather
 * than an oversized response — `counts` still covers every record, and `truncated` says so.
 */
export function compareScenarioRecords(
  state: ProjectState,
  leftScenarioId: string,
  rightScenarioId: string,
  options: ScenarioRecordComparisonOptions = {},
): ScenarioRecordComparison {
  if (leftScenarioId === rightScenarioId)
    throw new Error("Scenario comparison requires two different scenarios");
  requireScenario(state, leftScenarioId);
  requireScenario(state, rightScenarioId);

  const sourceCache = new Map<string, Map<string, RecordSource>>();
  const siteName = new Map(state.sites.map((site) => [site.id, site.name]));
  const root = (scenarioId: string, recordType: IdentityRecordType, recordId: string) =>
    lineageRootId(state, sourceCache, scenarioId, recordType, recordId);

  const sites = compareRecordType(
    "site",
    {
      left: ownedRecords(state, leftScenarioId, "site").map((site) => ({
        id: site.id,
        key: root(leftScenarioId, "site", site.id),
        label: site.name,
      })),
      right: ownedRecords(state, rightScenarioId, "site").map((site) => ({
        id: site.id,
        key: root(rightScenarioId, "site", site.id),
        label: site.name,
      })),
    },
    (record) => ({ key: nameKey(record.label), ambiguous: false }),
  );

  const siteIdentity = (siteId: string): SiteIdentity =>
    sites.identity.get(siteId) ?? { key: compositeKey("unknown-site", siteId), ambiguous: false };

  const deviceRecords = (scenarioId: string): KeyedRecord[] =>
    (ownedRecords(state, scenarioId, "device") as Device[]).map((device) => ({
      id: device.id,
      key: root(scenarioId, "device", device.id),
      label: `${device.name} @ ${siteName.get(device.siteId) ?? device.siteId}`,
    }));
  const deviceById = new Map(state.devices.map((device) => [device.id, device]));
  const devices = compareRecordType(
    "device",
    { left: deviceRecords(leftScenarioId), right: deviceRecords(rightScenarioId) },
    (record) => {
      const device = deviceById.get(record.id);
      if (!device) return { key: compositeKey("unknown-device", record.id), ambiguous: false };
      const site = siteIdentity(device.siteId);
      return {
        key: compositeKey("device", site.key, nameKey(device.name)),
        ambiguous: site.ambiguous,
      };
    },
  );

  const linkById = new Map(state.rfLinks.map((link) => [link.id, link]));
  const linkRecords = (scenarioId: string): KeyedRecord[] =>
    (ownedRecords(state, scenarioId, "rfLink") as RfLink[]).map((link) => ({
      id: link.id,
      key: root(scenarioId, "rfLink", link.id),
      label: `${link.name} (${siteName.get(link.endpointA.siteId) ?? link.endpointA.siteId} ↔ ${
        siteName.get(link.endpointB.siteId) ?? link.endpointB.siteId
      })`,
    }));
  const rfLinks = compareRecordType(
    "rfLink",
    { left: linkRecords(leftScenarioId), right: linkRecords(rightScenarioId) },
    (record) => {
      const link = linkById.get(record.id);
      if (!link) return { key: compositeKey("unknown-link", record.id), ambiguous: false };
      const endpoints = [siteIdentity(link.endpointA.siteId), siteIdentity(link.endpointB.siteId)];
      // The endpoint pair is the link's natural identity; the name keeps parallel links on the
      // same pair distinct instead of collapsing them onto one another.
      const pair = endpoints.map(({ key }) => key).sort((left, right) => left.localeCompare(right));
      return {
        key: compositeKey("rfLink", pair, nameKey(link.name)),
        ambiguous: endpoints.some(({ ambiguous }) => ambiguous),
      };
    },
  );

  // Reference equality must follow the same proven identity as the displayed records.
  // Names alone are insufficient: two devices or interfaces can share a label.
  const references = new Map<string, string>();
  for (const record of [...sites.records, ...devices.records]) {
    if (record.disposition !== "matched") continue;
    const [leftId] = record.leftIds;
    const [rightId] = record.rightIds;
    if (leftId && rightId) {
      references.set(compositeKey(record.recordType, leftId), leftId);
      references.set(compositeKey(record.recordType, rightId), leftId);
    }
  }
  const interfaces = (scenarioId: string): KeyedRecord[] =>
    ownedRecords(state, scenarioId, "interface").map((record) => ({
      id: record.id,
      key: root(scenarioId, "interface", record.id),
      label: record.name,
    }));
  const interfaceLineage = groupByKey(interfaces(leftScenarioId), interfaces(rightScenarioId));
  const interfaceById = new Map(state.interfaces.map((record) => [record.id, record]));
  const naturalInterfaces = (records: KeyedRecord[]) =>
    records.map((record) => {
      const networkInterface = interfaceById.get(record.id);
      const deviceId = networkInterface?.deviceId;
      return {
        ...record,
        key: compositeKey(
          references.get(compositeKey("device", deviceId ?? "")) ?? deviceId ?? record.id,
          nameKey(record.label),
          networkInterface?.kind ?? record.id,
        ),
      };
    });
  const interfaceNatural = groupByKey(
    naturalInterfaces(interfaceLineage.leftOnly),
    naturalInterfaces(interfaceLineage.rightOnly),
  );
  for (const { left, right } of [...interfaceLineage.matched, ...interfaceNatural.matched]) {
    references.set(compositeKey("interface", left.id), left.id);
    references.set(compositeKey("interface", right.id), left.id);
  }
  const contentById = new Map<string, Record<string, JsonValue>>();
  for (const recordType of ["site", "device", "rfLink"] as const) {
    for (const scenarioId of [leftScenarioId, rightScenarioId]) {
      for (const entity of ownedRecords(state, scenarioId, recordType)) {
        const { id, provenance: _provenance, ...content } = entity;
        const { scenarioId: _scenario, ...fields } = content as unknown as Record<
          string,
          JsonValue
        >;
        contentById.set(compositeKey(recordType, id), fields);
      }
    }
  }
  const referencePaths = new Map<string, IdentityRecordType>([
    ["siteId", "site"],
    ["endpointA.siteId", "site"],
    ["endpointB.siteId", "site"],
    ["endpointA.deviceId", "device"],
    ["endpointB.deviceId", "device"],
    ["endpointA.interfaceId", "interface"],
    ["endpointB.interfaceId", "interface"],
  ]);
  for (const record of [...sites.records, ...devices.records, ...rfLinks.records]) {
    if (record.disposition === "ambiguous") continue;
    record.fields = scenarioFieldChanges(
      contentById.get(compositeKey(record.recordType, record.leftIds[0] ?? "")),
      contentById.get(compositeKey(record.recordType, record.rightIds[0] ?? "")),
      (path, value) =>
        referencePaths.has(path) && typeof value === "string"
          ? (references.get(compositeKey(referencePaths.get(path) ?? "", value)) ?? value)
          : value,
    );
  }

  const records = [...sites.records, ...devices.records, ...rfLinks.records].sort(
    (left, right) =>
      RECORD_TYPE_ORDER[left.recordType] - RECORD_TYPE_ORDER[right.recordType] ||
      left.label.localeCompare(right.label) ||
      (left.leftIds[0] ?? "").localeCompare(right.leftIds[0] ?? "") ||
      (left.rightIds[0] ?? "").localeCompare(right.rightIds[0] ?? ""),
  );
  const counts: Record<ScenarioRecordDisposition, number> = {
    matched: 0,
    added: 0,
    removed: 0,
    ambiguous: 0,
  };
  for (const record of records) counts[record.disposition] += 1;
  const bounded = boundedRecords(records, options);
  return {
    leftScenarioId,
    rightScenarioId,
    records: bounded,
    counts,
    totalRecordCount: records.length,
    truncated: bounded.length !== records.length,
    limitation:
      bounded.length === records.length ? LIMITATION : `${LIMITATION}${TRUNCATION_LIMITATION}`,
  };
}
