/**
 * Scenario comparison (item 13) — the pure, DOM-free diff behind the compare workbench.
 *
 * Record identity across two scenarios comes from {@link compareScenarioRecords} in the domain,
 * which resolves clone lineage first (including a persisted fork manifest, so a scenario restored
 * from a named revision still lines up with its siblings after the source scenario is gone) and
 * then a natural key, and which reports every record it cannot resolve to exactly one counterpart
 * as `ambiguous` with all candidates. This module previously derived identity itself from maps
 * keyed by endpoint codes, which silently *overwrote* duplicate keys: two indistinguishable
 * records were shown as one, and the second disappeared from the diff (issue #165).
 *
 * What stays here is what the domain deliberately does not provide: the factual link geometry and
 * the recorded durable calculations for each side, and the presentation of stored field changes
 * supplied by the domain. It NEVER fabricates an engineering figure: a link with no
 * recorded free-space baseline reads "Not recorded", never an inferred number, preserving the
 * audited-calculation principle the product is built on.
 *
 * All link geometry (distance, frequency) is produced by {@link createProjectView} — the
 * exact same view the rest of the app renders — so a compared distance can never disagree
 * with the distance shown elsewhere.
 */

import {
  type ComparedScenarioRecord,
  compareScenarioRecords,
  currentState,
  type JsonValue,
  type ProjectLedger,
  projectScenario,
  type RfCalculationRecord,
  type RfDesignRecord,
  type ScenarioRecordDisposition,
  type ScenarioRecordType,
} from "@ayrical-rf/project-core";
import type { Device, PlannedLink, Scenario, Site } from "../types";
import { latestRfCalculation } from "./linkConfidence";
import { createProjectView } from "./projectView";

export type LinkPresence = "both" | "left-only" | "right-only";

/**
 * A recorded durable calculation reduced to what the compare table shows. A record can
 * exist without a numeric output (e.g. a blocked or failed calculation): `valueDb` is then
 * null, but the record is NOT absent — the cell must show its audited status, not "Not
 * recorded", so a blocked calculation is never mistaken for one that was never run.
 */
export interface RecordedCalculation {
  readonly valueDb: number | null;
  /**
   * Display status. Mirrors the ProfileTray: a recorded status of `complete` is downgraded
   * to `stale` when the calculation's design snapshot no longer matches the live link.
   */
  readonly status: RfCalculationRecord["status"];
}

export interface ComparedLinkFacts {
  readonly linkId: string;
  readonly name: string;
  readonly distanceMeters: number;
  readonly frequencyGhz: number;
  readonly channelMhz: number;
  /** Latest recorded free-space path loss, or null when nothing is recorded. */
  readonly freeSpace: RecordedCalculation | null;
}

export interface ComparedLinkDeltas {
  readonly distanceMeters: number | null;
  readonly frequencyGhz: number | null;
  readonly freeSpacePathLossDb: number | null;
}

export interface ComparedLinkRow {
  /** Endpoint-pair + link-name match key — the natural identity across scenarios. */
  readonly key: string;
  readonly endpointLabel: string;
  /** The link's own name, disambiguating parallel links on the same endpoint pair. */
  readonly linkName: string;
  readonly presence: LinkPresence;
  readonly left: ComparedLinkFacts | null;
  readonly right: ComparedLinkFacts | null;
  /** Right − left. Present only where both sides recorded the quantity. */
  readonly deltas: ComparedLinkDeltas;
}

export interface TopologyDiffLists {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly modified: readonly string[];
}

export interface ScenarioSideMeta {
  readonly id: string;
  readonly name: string;
  readonly state: Scenario["state"];
}

/**
 * A record the domain could not resolve to one counterpart per side. Every candidate is listed:
 * an engineer must be told "these are indistinguishable", never shown a diff that dropped one.
 */
export interface AmbiguousScenarioRecord {
  readonly recordType: ScenarioRecordType;
  readonly label: string;
  readonly reason: string;
  readonly leftIds: readonly string[];
  readonly rightIds: readonly string[];
}

export interface ScenarioComparison {
  readonly left: ScenarioSideMeta;
  readonly right: ScenarioSideMeta;
  readonly linkRows: readonly ComparedLinkRow[];
  /** Stored field differences for every unambiguous changed record in the bounded comparison. */
  readonly fieldChanges: readonly ComparedScenarioRecord[];
  readonly topologyDiff: {
    readonly sites: TopologyDiffLists;
    readonly links: TopologyDiffLists;
    readonly devices: TopologyDiffLists;
  };
  readonly ambiguous: readonly AmbiguousScenarioRecord[];
  /** Domain record counts over every record, even when the entry list was bounded. */
  readonly recordCounts: Readonly<Record<ScenarioRecordDisposition, number>>;
  readonly truncated: boolean;
  /** The domain's own statement of how identity was resolved and what was bounded. */
  readonly limitation: string;
}

function nestedNumber(value: JsonValue | undefined, ...path: string[]): number | undefined {
  let current = value;
  for (const segment of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = current[segment];
  }
  return typeof current === "number" && Number.isFinite(current) ? current : undefined;
}

/**
 * The latest calculation of one model for a link, using the same worst-tie ordering the
 * ProfileTray applies: time, then design revision, then commit order, then id. Keeping the
 * two selectors in lockstep means the compare table and the inspector never disagree on
 * which recorded calculation is current.
 */
/**
 * Scope calculations to one link/model pair, then defer to the single shared
 * selection rule in {@link latestRfCalculation}.
 *
 * This deliberately does NOT carry its own ordering. Comparison and the inspector's
 * confidence checklist must never disagree about which calculation is current: a
 * client-supplied timestamp can precede the ledger commit that superseded it, so an
 * independent timestamp-first sort here would show one calculation in the workbench
 * and a different one in the inspector for the same link.
 */
function latestCalculation(
  calculations: readonly RfCalculationRecord[],
  linkId: string,
  modelId: string,
  commitOrder: ReadonlyMap<string, number>,
): RfCalculationRecord | undefined {
  return latestRfCalculation(
    calculations.filter(
      (calculation) => calculation.rfLinkId === linkId && calculation.model.id === modelId,
    ),
    commitOrder,
  );
}

/**
 * True when the recorded calculation's design no longer matches the live link (frequency,
 * channel width, or distance). This is the SAME fail-closed divergence check the ProfileTray
 * uses to downgrade a `complete` record to `stale`, so the two surfaces never disagree about
 * whether a recorded free-space figure is still current.
 */
function designDivergedFromLink(design: RfDesignRecord | undefined, link: PlannedLink): boolean {
  if (!design) return false;
  return (
    design.path.frequencyMHz === undefined ||
    Math.abs(design.path.frequencyMHz - link.frequencyGhz * 1_000) > 0.000_001 ||
    design.path.channelWidthMHz === undefined ||
    Math.abs(design.path.channelWidthMHz - link.channelMhz) > 0.000_001 ||
    design.path.distanceKm === undefined ||
    Math.abs(design.path.distanceKm * 1_000 - link.distanceMeters) > 0.01
  );
}

function freeSpaceRecord(
  link: PlannedLink,
  calculations: readonly RfCalculationRecord[],
  designs: readonly RfDesignRecord[],
  commitOrder: ReadonlyMap<string, number>,
): RecordedCalculation | null {
  const record = latestCalculation(calculations, link.id, "free-space-path-loss", commitOrder);
  if (!record) return null;
  const valueDb =
    nestedNumber(record.outputs, "pathLossDb") ??
    nestedNumber(record.outputs, "freeSpacePathLoss", "pathLossDb");
  // A record with no numeric output is still a recorded calculation (e.g. blocked/failed):
  // surface its audited status with a null value rather than hiding it as "Not recorded".
  const design = designs.find(({ id }) => id === record.designId);
  const status =
    record.status === "complete" && designDivergedFromLink(design, link) ? "stale" : record.status;
  return { valueDb: valueDb ?? null, status };
}

function siteLabel(sites: readonly Site[], siteId: string): string {
  const site = sites.find((candidate) => candidate.id === siteId);
  return site ? (site.code ?? site.name) : "Unknown site";
}

/** The sorted endpoint-label pair, read from the link's own side because a clone re-mints ids. */
function endpointLabel(link: PlannedLink, sites: readonly Site[]): string {
  const labels = [
    siteLabel(sites, link.endpointIds[0]),
    siteLabel(sites, link.endpointIds[1]),
  ].sort((left, right) => left.localeCompare(right));
  return `${labels[0]} ↔ ${labels[1]}`;
}

function linkFacts(
  link: PlannedLink,
  calculations: readonly RfCalculationRecord[],
  designs: readonly RfDesignRecord[],
  commitOrder: ReadonlyMap<string, number>,
): ComparedLinkFacts {
  return {
    linkId: link.id,
    name: link.name,
    distanceMeters: link.distanceMeters,
    frequencyGhz: link.frequencyGhz,
    channelMhz: link.channelMhz,
    freeSpace: freeSpaceRecord(link, calculations, designs, commitOrder),
  };
}

interface ScenarioSide {
  readonly meta: ScenarioSideMeta;
  readonly sites: readonly Site[];
  readonly links: readonly PlannedLink[];
  readonly calculations: readonly RfCalculationRecord[];
  readonly designs: readonly RfDesignRecord[];
}

function loadSide(ledger: ProjectLedger, scenarioId: string): ScenarioSide {
  const view = createProjectView(ledger, scenarioId);
  const complete = currentState(ledger);
  const scenario = view.scenarios.find(({ id }) => id === scenarioId);
  const scoped = projectScenario(complete, scenarioId).state;
  return {
    meta: {
      id: scenarioId,
      name: scenario?.name ?? scenarioId,
      state: scenario?.state ?? "draft",
    },
    sites: view.sites,
    links: view.links,
    calculations: scoped.rfCalculations,
    designs: scoped.rfDesigns,
  };
}

interface SideIndex {
  readonly sites: ReadonlyMap<string, Site>;
  readonly links: ReadonlyMap<string, PlannedLink>;
  readonly devices: ReadonlyMap<string, { site: Site; device: Device }>;
}

/** Domain records carry IDs; the workbench renders view objects. This is the only join. */
function indexSide(side: ScenarioSide): SideIndex {
  return {
    sites: new Map(side.sites.map((site) => [site.id, site])),
    links: new Map(side.links.map((link) => [link.id, link])),
    devices: new Map(
      side.sites.flatMap((site) =>
        site.devices.map((device) => [device.id, { site, device }] as const),
      ),
    ),
  };
}

const byLocale = (left: string, right: string) => left.localeCompare(right);

/**
 * Turns the domain's dispositions into the three lists the workbench shows, using its complete
 * stored field differences rather than a selection of view fields. Identity is never re-derived
 * here, so two indistinguishable
 * records can no longer overwrite one another on the way to the screen.
 */
function diffLists<T>(
  records: readonly ComparedScenarioRecord[],
  recordType: ScenarioRecordType,
  leftOf: (id: string) => T | undefined,
  rightOf: (id: string) => T | undefined,
  labelOf: (value: T) => string,
): TopologyDiffLists {
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  for (const record of records) {
    if (record.recordType !== recordType || record.disposition === "ambiguous") continue;
    const leftId = record.leftIds[0];
    const rightId = record.rightIds[0];
    const left = leftId === undefined ? undefined : leftOf(leftId);
    const right = rightId === undefined ? undefined : rightOf(rightId);
    const label = left ? labelOf(left) : right ? labelOf(right) : record.label;
    if (record.disposition === "added") added.push(label);
    else if (record.disposition === "removed") removed.push(label);
    else if (left && right && record.fields.length > 0) modified.push(label);
  }
  return {
    added: added.sort(byLocale),
    removed: removed.sort(byLocale),
    modified: modified.sort(byLocale),
  };
}

/** Builds the full side-by-side comparison for two scenarios in the same project ledger. */
export function buildScenarioComparison(
  ledger: ProjectLedger,
  leftScenarioId: string,
  rightScenarioId: string,
  rfCalculationCommitOrder: ReadonlyMap<string, number> = new Map(),
): ScenarioComparison {
  const left = loadSide(ledger, leftScenarioId);
  const right = loadSide(ledger, rightScenarioId);
  const leftIndex = indexSide(left);
  const rightIndex = indexSide(right);
  const comparison = compareScenarioRecords(currentState(ledger), leftScenarioId, rightScenarioId);

  const linkRows: ComparedLinkRow[] = comparison.records
    .filter((record) => record.recordType === "rfLink" && record.disposition !== "ambiguous")
    .map((record) => {
      const leftId = record.leftIds[0];
      const rightId = record.rightIds[0];
      const leftLink = leftId === undefined ? undefined : leftIndex.links.get(leftId);
      const rightLink = rightId === undefined ? undefined : rightIndex.links.get(rightId);
      const leftFacts = leftLink
        ? linkFacts(leftLink, left.calculations, left.designs, rfCalculationCommitOrder)
        : null;
      const rightFacts = rightLink
        ? linkFacts(rightLink, right.calculations, right.designs, rfCalculationCommitOrder)
        : null;
      const leftLoss = leftFacts?.freeSpace?.valueDb ?? null;
      const rightLoss = rightFacts?.freeSpace?.valueDb ?? null;
      const deltas: ComparedLinkDeltas = {
        distanceMeters:
          leftFacts && rightFacts ? rightFacts.distanceMeters - leftFacts.distanceMeters : null,
        frequencyGhz:
          leftFacts && rightFacts ? rightFacts.frequencyGhz - leftFacts.frequencyGhz : null,
        // Only a delta when BOTH sides recorded a numeric value — a blocked/absent record
        // (null value) yields no fabricated difference.
        freeSpacePathLossDb: leftLoss !== null && rightLoss !== null ? rightLoss - leftLoss : null,
      };
      const presence: LinkPresence =
        record.disposition === "added"
          ? "right-only"
          : record.disposition === "removed"
            ? "left-only"
            : "both";
      return {
        key: leftId ?? rightId ?? record.label,
        endpointLabel: leftLink
          ? endpointLabel(leftLink, left.sites)
          : rightLink
            ? endpointLabel(rightLink, right.sites)
            : record.label,
        linkName: leftFacts?.name ?? rightFacts?.name ?? record.label,
        // Presence is the domain's disposition, never inferred from which facts happen to
        // resolve: a record the domain matched is present on both sides even if this surface
        // cannot render one of them.
        presence,
        left: leftFacts,
        right: rightFacts,
        deltas,
      };
    })
    .sort(
      (a, b) =>
        a.endpointLabel.localeCompare(b.endpointLabel) || a.linkName.localeCompare(b.linkName),
    );

  const sitesDiff = diffLists(
    comparison.records,
    "site",
    (id) => leftIndex.sites.get(id),
    (id) => rightIndex.sites.get(id),
    (site) => site.name,
  );
  const linksDiff = diffLists(
    comparison.records,
    "rfLink",
    (id) => leftIndex.links.get(id),
    (id) => rightIndex.links.get(id),
    (link) => link.name,
  );
  const devicesDiff = diffLists(
    comparison.records,
    "device",
    (id) => leftIndex.devices.get(id),
    (id) => rightIndex.devices.get(id),
    ({ site, device }) => `${device.name} @ ${site.code ?? site.name}`,
  );

  const ambiguous: AmbiguousScenarioRecord[] = comparison.records
    .filter((record) => record.disposition === "ambiguous")
    .map((record) => ({
      recordType: record.recordType,
      label: record.label,
      reason:
        record.ambiguityReason ??
        "Identity could not be resolved to a single counterpart on each side.",
      leftIds: record.leftIds,
      rightIds: record.rightIds,
    }));

  return {
    left: left.meta,
    right: right.meta,
    linkRows,
    fieldChanges: comparison.records.filter(
      (record) => record.disposition !== "ambiguous" && record.fields.length > 0,
    ),
    topologyDiff: { sites: sitesDiff, links: linksDiff, devices: devicesDiff },
    ambiguous,
    recordCounts: comparison.counts,
    truncated: comparison.truncated,
    limitation: comparison.limitation,
  };
}
