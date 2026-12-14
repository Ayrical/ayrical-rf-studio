import {
  currentSnapshot,
  currentState,
  type ProjectEquipmentBinding,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
  projectScenario,
  type RfLink,
  summarizeScenario,
  unresolvedRfLinkInputs,
} from "@ayrical-rf/project-core";
import {
  calculateFreeSpacePathLoss,
  calculateGeodesic,
  type DataProvenance,
  type ProvenanceSourceType,
} from "@ayrical-rf/rf-core";
import type { Device, PlannedLink, Scenario, Site, UnresolvedPlannedLink } from "../types";
import { calculationCommitOrder } from "./linkConfidence";
import { recordedLinkBudget } from "./recordedLinkBudget";
import { siteCodeFromTags } from "./siteCode";

const WEB_CALCULATION_IMPLEMENTATION = "@ayrical-rf/web projectView via @ayrical-rf/rf-core";

const coordinateSourceLabels: Record<
  Provenance["method"],
  NonNullable<Site["coordinateSource"]>
> = {
  manual: "Manual",
  import: "Imported",
  agent: "Agent-provided",
  vendor: "Vendor-provided",
  derived: "Derived",
};

const provenanceSourceTypes: Record<Provenance["method"], ProvenanceSourceType> = {
  manual: "manual",
  import: "import",
  agent: "manual",
  vendor: "catalog",
  derived: "derived",
};

function coordinateProvenance(site: { readonly provenance: Provenance }): Provenance {
  if (site.provenance.source?.startsWith("https://epqs.nationalmap.gov/")) {
    return {
      method: "manual",
      actorId: site.provenance.actorId,
      recordedAt: site.provenance.recordedAt,
    };
  }
  return site.provenance;
}

function inputProvenance(
  entity: { readonly id: string; readonly name: string; readonly provenance: Provenance },
  entityType: "RF link" | "site",
  projectRevision: number,
  provenance = entity.provenance,
): DataProvenance {
  return {
    sourceId: entity.id,
    sourceType: provenanceSourceTypes[provenance.method],
    name: `${entityType} ${entity.name}`,
    version: `project-ledger-revision:${projectRevision}`,
    retrievedAt: provenance.recordedAt,
    ...(provenance.source === undefined ? {} : { uri: provenance.source }),
    ...(provenance.notes === undefined ? {} : { notes: provenance.notes }),
  };
}

function equipmentModel(
  equipmentId: string | undefined,
  records: ProjectEquipmentBinding[],
): string {
  const record = records.find((candidate) => candidate.id === equipmentId);
  return record?.displayName ?? "Unassigned equipment";
}

export interface ProjectView {
  ledger: ProjectLedger;
  activeScenarioId: string;
  sites: Site[];
  links: PlannedLink[];
  /** Links held back from every engineering view because they record unresolved inputs. */
  unresolvedLinks: UnresolvedPlannedLink[];
  /** @deprecated Prefer links and select the active link by id. */
  link: PlannedLink | null;
  scenarios: Scenario[];
}

function projectLinkView(
  selectedRfLink: RfLink,
  state: ProjectState,
  projectRevision: number,
  commitOrder: ReadonlyMap<string, number>,
): PlannedLink {
  const endpointA = state.sites.find((site) => site.id === selectedRfLink.endpointA.siteId);
  const endpointB = state.sites.find((site) => site.id === selectedRfLink.endpointB.siteId);
  if (!endpointA || !endpointB)
    throw new Error(`RF link '${selectedRfLink.id}' endpoints are missing`);
  const provenance = [
    inputProvenance(endpointA, "site", projectRevision, coordinateProvenance(endpointA)),
    inputProvenance(endpointB, "site", projectRevision, coordinateProvenance(endpointB)),
    inputProvenance(selectedRfLink, "RF link", projectRevision),
  ];
  const geodesic = calculateGeodesic({
    from: {
      latitudeDegrees: endpointA.location.latitude,
      longitudeDegrees: endpointA.location.longitude,
    },
    to: {
      latitudeDegrees: endpointB.location.latitude,
      longitudeDegrees: endpointB.location.longitude,
    },
    provenance,
  });
  const { frequencyMHz, channelWidthMHz } = selectedRfLink;
  const antennaHeightsMetersAgl: [number, number] | undefined =
    selectedRfLink.endpointA.antennaHeightM === undefined ||
    selectedRfLink.endpointB.antennaHeightM === undefined
      ? undefined
      : [selectedRfLink.endpointA.antennaHeightM, selectedRfLink.endpointB.antennaHeightM];
  // createProjectView never routes an unresolved link here; this is the fail-closed backstop for
  // any other caller, because an engineering view has no honest value to show in its place.
  if (frequencyMHz === undefined || channelWidthMHz === undefined)
    throw new Error(`RF link '${selectedRfLink.id}' records unresolved link inputs`);
  const freeSpace =
    geodesic.value.distanceMeters > 0
      ? calculateFreeSpacePathLoss({
          distanceMeters: geodesic.value.distanceMeters,
          frequencyHz: frequencyMHz * 1_000_000,
          provenance,
        })
      : undefined;
  const budget = recordedLinkBudget(state, selectedRfLink, commitOrder);
  return {
    id: selectedRfLink.id,
    name: selectedRfLink.name,
    endpointIds: [selectedRfLink.endpointA.siteId, selectedRfLink.endpointB.siteId],
    ...(antennaHeightsMetersAgl === undefined ? {} : { antennaHeightsMetersAgl }),
    frequencyGhz: frequencyMHz / 1_000,
    channelMhz: channelWidthMHz,
    distanceMeters: geodesic.value.distanceMeters,
    initialBearingDegrees: geodesic.value.initialBearingDegrees,
    pathLossDb: freeSpace ? Number(freeSpace.value.pathLossDb.toFixed(1)) : null,
    txPowerDbm: selectedRfLink.txPowerDbm ?? null,
    targetAvailabilityPercent: selectedRfLink.targetAvailabilityPercent ?? null,
    capacityMbps: null,
    availability: null,
    receiveLevelDbm: budget ? (budget.outputs?.receivedPowerDbm as number) : null,
    fadeMarginDb:
      budget &&
      typeof budget.outputs?.fadeMarginDb === "number" &&
      Number.isFinite(budget.outputs.fadeMarginDb)
        ? budget.outputs.fadeMarginDb
        : null,
    ...(budget ? { scalarBudgetEvidence: budget } : {}),
    status: "draft",
    analysisStatus: "preliminary",
    radioModel: equipmentModel(
      state.devices.find((device) => device.id === selectedRfLink.endpointA.deviceId)?.equipmentId,
      state.equipment,
    ),
    ...(selectedRfLink.polarization ? { polarization: selectedRfLink.polarization } : {}),
    geodesicEvidence: {
      calculationId: geodesic.calculation.id,
      calculationVersion: geodesic.calculation.version,
      implementation: WEB_CALCULATION_IMPLEMENTATION,
      assumptions: geodesic.calculation.assumptions,
      warnings: geodesic.warnings.map(({ code, message }) => `${code}: ${message}`),
      provenance: geodesic.provenance,
    },
  };
}

export function createProjectView(
  ledger: ProjectLedger,
  requestedScenarioId?: string,
): ProjectView {
  const snapshot = currentSnapshot(ledger);
  const completeState = currentState(ledger);
  const activeScenario =
    completeState.scenarios.find(({ id }) => id === requestedScenarioId) ??
    completeState.scenarios.find(({ state }) => state !== "archived") ??
    completeState.scenarios[0];
  if (!activeScenario) throw new Error("Project does not contain a scenario");
  const scenarioId = activeScenario.id;
  const state = projectScenario(completeState, scenarioId).state;
  const ipByInterface = new Map(
    state.ipAddresses.map((address) => [address.interfaceId, address.address]),
  );
  const interfacesByDevice = new Map(
    state.interfaces.map((networkInterface) => [networkInterface.deviceId, networkInterface]),
  );
  const devicesBySite = new Map<string, typeof state.devices>();
  for (const device of state.devices) {
    const devices = devicesBySite.get(device.siteId) ?? [];
    devices.push(device);
    devicesBySite.set(device.siteId, devices);
  }
  const viewSites: Site[] = state.sites.map((site) => {
    const code = siteCodeFromTags(site.tags);
    const viewDevices: Device[] = (devicesBySite.get(site.id) ?? []).map((device) => {
      const networkInterface = interfacesByDevice.get(device.id);
      return {
        id: device.id,
        name: device.name,
        model: equipmentModel(device.equipmentId, state.equipment),
        managementIp: networkInterface
          ? (ipByInterface.get(networkInterface.id) ?? "Unassigned")
          : "Unassigned",
        status: site.tags.includes("planned") ? "planned" : "online",
        ...(device.notes === undefined ? {} : { notes: device.notes }),
      };
    });
    return {
      id: site.id,
      name: site.name,
      ...(code === undefined ? {} : { code }),
      coordinates: [site.location.longitude, site.location.latitude],
      coordinateSource: coordinateSourceLabels[coordinateProvenance(site).method],
      elevationMeters: site.groundElevationM ?? site.location.altitudeM ?? null,
      structureHeightMeters: site.structureHeightM ?? 0,
      status: site.tags.includes("planned") ? "planned" : "online",
      devices: viewDevices,
    };
  });

  const commitOrder = calculationCommitOrder(ledger);
  const links: PlannedLink[] = [];
  const unresolvedLinks: UnresolvedPlannedLink[] = [];
  for (const record of state.rfLinks) {
    // A link that records unresolved inputs is real topology with unknown engineering values, so
    // it is surfaced separately instead of being rendered with substituted numbers.
    if (unresolvedRfLinkInputs(record).length > 0) {
      unresolvedLinks.push({
        id: record.id,
        name: record.name,
        endpointIds: [record.endpointA.siteId, record.endpointB.siteId],
        unresolvedInputs: (record.unresolvedInputs ?? []).map(({ path, reason, sourceValue }) => ({
          path,
          reason,
          ...(sourceValue === undefined ? {} : { sourceValue }),
        })),
      });
      continue;
    }
    links.push(projectLinkView(record, state, snapshot.revision, commitOrder));
  }
  const scenarios: Scenario[] = completeState.scenarios.map((scenario) => {
    const summary = summarizeScenario(completeState, scenario.id);
    return {
      id: scenario.id,
      name: scenario.name,
      state: scenario.state,
      ...(scenario.baseScenarioId ? { baseScenarioId: scenario.baseScenarioId } : {}),
      siteCount: summary.entityCounts.sites,
      deviceCount: summary.entityCounts.devices,
      linkCount: summary.entityCounts.rfLinks,
      calculationCount: summary.entityCounts.rfCalculations,
    };
  });

  return {
    ledger,
    activeScenarioId: scenarioId,
    sites: viewSites,
    links,
    unresolvedLinks,
    link: links[0] ?? null,
    scenarios,
  };
}
