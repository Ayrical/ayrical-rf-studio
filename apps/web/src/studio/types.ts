import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import type { DataProvenance } from "@ayrical-rf/rf-core";

export type EntityKind =
  | "project"
  | "site"
  | "link"
  | "device"
  | "interface"
  | "ipPrefix"
  | "ipAddress";

export interface Site {
  id: string;
  name: string;
  /** Optional short display code derived from a site tag; never an entity id. */
  code?: string;
  coordinates: [number, number];
  coordinateSource?: "Manual" | "Imported" | "Agent-provided" | "Vendor-provided" | "Derived";
  // Canonical SI (item 05). Display conversion happens only at the render boundary
  // via domain/units.ts — never stored, so the terrain/ITM path reads exact metres
  // instead of a lossy metre→rounded-feet→metre round-trip.
  elevationMeters: number | null;
  structureHeightMeters: number;
  status: "online" | "planned";
  devices: Device[];
}

export interface Device {
  id: string;
  name: string;
  model: string;
  managementIp: string;
  status: "online" | "planned";
  notes?: string;
}

/**
 * An RF link that cannot be shown as an engineering view because it records unresolved inputs —
 * typically a link imported from a vendor file that supplied no RF values. It is kept separate
 * from PlannedLink so no view path can read a default in place of a value nobody has chosen.
 */
export interface UnresolvedPlannedLink {
  id: string;
  name: string;
  endpointIds: [string, string];
  unresolvedInputs: Array<{ path: string; reason: string; sourceValue?: string }>;
}

export interface PlannedLink {
  id: string;
  name: string;
  endpointIds: [string, string];
  /**
   * Canonical RF antenna mounting heights above local ground.
   *
   * Older/ad-hoc view fixtures may omit this tuple, but engineering paths must
   * reject that state rather than substituting either site's support-structure
   * height.
   */
  antennaHeightsMetersAgl?: [number, number];
  frequencyGhz: number;
  channelMhz: number;
  distanceMeters: number;
  initialBearingDegrees: number | null;
  pathLossDb: number | null;
  txPowerDbm?: number | null;
  targetAvailabilityPercent?: number | null;
  capacityMbps: number | null;
  /** Modeled availability result, distinct from the design target. */
  availability: number | null;
  receiveLevelDbm: number | null;
  fadeMarginDb: number | null;
  /** Exact current A-to-B scalar evidence; no availability or capacity inference. */
  scalarBudgetEvidence?: RfCalculationRecord;
  status: "healthy" | "warning" | "draft";
  analysisStatus: "preliminary" | "complete";
  radioModel?: string;
  polarization?: string;
  geodesicEvidence: {
    calculationId: string;
    calculationVersion: string;
    implementation: string;
    assumptions: readonly string[];
    warnings: readonly string[];
    provenance: readonly DataProvenance[];
  };
}

export interface Selection {
  kind: EntityKind;
  id: string;
}

export interface Scenario {
  id: string;
  name: string;
  state: "draft" | "in-review" | "approved" | "archived";
  baseScenarioId?: string;
  siteCount: number;
  deviceCount: number;
  linkCount: number;
  calculationCount: number;
}
