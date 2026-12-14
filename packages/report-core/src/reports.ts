import { type BomUnresolved, type CatalogRecordPin, resolveBom } from "@ayrical-rf/catalog-core";
import type {
  Device,
  ProjectEquipmentBinding,
  ProjectState,
  RfEndpoint,
  RfLink,
  Site,
} from "@ayrical-rf/project-core";
import { effectiveRfCalculation } from "@ayrical-rf/project-core";
import {
  type AcceptanceTestItem,
  type AcceptanceTestReport,
  type BomLine,
  type BomReport,
  type CapacityReport,
  type FilingEndpoint,
  type LicensedLinkWorksheet,
  type LicensingWorksheetReport,
  type LinkCapacityInput,
  type ProcurementLine,
  type ProcurementUnresolvedEntry,
  REPORT_SCHEMA_VERSION,
  type ReportContext,
  type ReportOptions,
  type ReportSecurityProfile,
  type ReportWarning,
  type RfCalculationEvidenceRow,
} from "./types.js";

const PLANNING_NOTICE =
  "Planning output only. Verify source data, calculations, regulatory requirements, and field conditions before construction, filing, or service activation.";

function context(
  state: ProjectState,
  generatedAt: string,
  profile: ReportSecurityProfile,
): ReportContext {
  if (!Number.isFinite(Date.parse(generatedAt)))
    throw new Error("generatedAt must be an ISO date-time");
  return {
    projectId: profile === "internal" ? state.project.id : "project-1",
    projectName: state.project.name,
    projectLifecycleState: state.project.lifecycleState,
    projectSchemaVersion: state.schemaVersion,
    generatedAt,
    generator: "rfstudio-report-core@0.1.0",
    notice: PLANNING_NOTICE,
  };
}

interface ReportIdentifiers {
  equipment(id: string): string;
  device(id: string): string;
  site(id: string): string;
  link(id: string): string;
  calculation(id: string): string;
  design(id: string): string;
}

function localIds(values: readonly string[], prefix: string): Map<string, string> {
  return new Map(
    [...new Set(values)].sort(compareText).map((id, index) => [id, `${prefix}-${index + 1}`]),
  );
}

function identifiers(state: ProjectState, profile: ReportSecurityProfile): ReportIdentifiers {
  const equipment = localIds(
    state.equipment.map(({ id }) => id),
    "equipment",
  );
  const devices = localIds(
    state.devices.map(({ id }) => id),
    "device",
  );
  const sites = localIds(
    state.sites.map(({ id }) => id),
    "site",
  );
  const links = localIds(
    state.rfLinks.map(({ id }) => id),
    "link",
  );
  const calculations = localIds(
    state.rfCalculations.map(({ id }) => id),
    "calculation",
  );
  const designs = localIds(
    state.rfDesigns.map(({ id }) => id),
    "design",
  );
  const resolve = (map: Map<string, string>, id: string, fallback: string) =>
    profile === "internal" ? id : (map.get(id) ?? fallback);
  return {
    equipment: (id) => resolve(equipment, id, "equipment-unresolved"),
    device: (id) => resolve(devices, id, "device-unresolved"),
    site: (id) => resolve(sites, id, "site-unresolved"),
    link: (id) => resolve(links, id, "link-unresolved"),
    calculation: (id) => resolve(calculations, id, "calculation-unresolved"),
    design: (id) => resolve(designs, id, "design-unresolved"),
  };
}

function rfEvidence(
  state: ProjectState,
  rfLinkId: string,
  profile: ReportSecurityProfile,
  ids: ReportIdentifiers,
): RfCalculationEvidenceRow[] {
  return state.rfCalculations
    .filter((calculation) => calculation.rfLinkId === rfLinkId)
    .map((record) => effectiveRfCalculation(state, record))
    .map((calculation) => ({
      calculationId: ids.calculation(calculation.id),
      designId: ids.design(calculation.designId),
      status: calculation.status,
      model: calculation.model,
      ...(calculation.calculatedAt === undefined ? {} : { calculatedAt: calculation.calculatedAt }),
      missingInputCount: calculation.missingInputs.length,
      provenanceMethod: calculation.provenance.method,
      ...(profile !== "internal" || calculation.stalenessReason === undefined
        ? {}
        : { stalenessReason: calculation.stalenessReason }),
      ...(calculation.failure === undefined
        ? {}
        : {
            failure: {
              code: calculation.failure.code,
              ...(profile === "internal" ? { message: calculation.failure.message } : {}),
            },
          }),
      ...(profile === "internal" ? { warnings: calculation.warnings } : {}),
      ...(profile === "internal"
        ? {
            provenance: {
              method: calculation.provenance.method,
              actorId: calculation.provenance.actorId,
              recordedAt: calculation.provenance.recordedAt,
            },
          }
        : {}),
    }))
    .sort((a, b) => compareText(a.calculationId, b.calculationId));
}

function warnUnverifiedRfEvidence(
  warnings: ReportWarning[],
  evidence: RfCalculationEvidenceRow[],
  link: RfLink,
  ids: ReportIdentifiers,
) {
  const count = evidence.filter(({ status }) => status !== "complete").length;
  if (count === 0) return;
  warnings.push({
    code: "unverified-rf-evidence",
    entityId: ids.link(link.id),
    message: `${link.name} has ${count} RF calculation record(s) with non-complete status (stale/partial/blocked/failed); treat results as unverified.`,
  });
}

function securityProfile(options: ReportOptions): ReportSecurityProfile {
  return options.securityProfile ?? "customer";
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

function equipmentName(record: ProjectEquipmentBinding | undefined): string | undefined {
  return record?.displayName;
}

function equipmentDetails(record: ProjectEquipmentBinding) {
  const snapshot = record.catalogSnapshot;
  if (snapshot?.recordType === "product")
    return {
      manufacturer: snapshot.manufacturerId,
      model: snapshot.model,
      kind: snapshot.productType,
      lifecycle: snapshot.lifecycle,
    };
  if (snapshot?.recordType === "antenna")
    return {
      manufacturer: snapshot.manufacturerId,
      model: snapshot.model,
      kind: "antenna",
      lifecycle: snapshot.lifecycle,
    };
  return {
    manufacturer: "Unresolved catalog pin",
    model: record.displayName,
    kind: "other",
    lifecycle: "unresolved",
  };
}

interface ProcurementContext {
  deviceIds: readonly string[];
  siteIds: readonly string[];
  linkIds: readonly string[];
}

interface ProcurementAccumulator {
  line: Omit<
    ProcurementLine,
    "quantity" | "reasons" | "deviceIds" | "siteIds" | "linkIds" | "rulePins" | "orderableItemPins"
  >;
  quantity: number;
  reasons: Set<string>;
  deviceIds: Set<string>;
  siteIds: Set<string>;
  linkIds: Set<string>;
  rulePins: Map<string, CatalogRecordPin>;
  orderableItemPins: Map<string, CatalogRecordPin>;
}

interface UnresolvedAccumulator {
  unresolved: BomUnresolved;
  deviceIds: Set<string>;
  siteIds: Set<string>;
  linkIds: Set<string>;
}

function pinKey(pin: CatalogRecordPin): string {
  return `${pin.recordType}\u0000${pin.recordId}\u0000${pin.revision}`;
}

function addContext(
  target: { deviceIds: Set<string>; siteIds: Set<string>; linkIds: Set<string> },
  source: ProcurementContext,
) {
  for (const id of source.deviceIds) target.deviceIds.add(id);
  for (const id of source.siteIds) target.siteIds.add(id);
  for (const id of source.linkIds) target.linkIds.add(id);
}

function unresolvedKey(entry: BomUnresolved): string {
  return [entry.code, pinKey(entry.rulePin), entry.orderableItemId ?? "", entry.field ?? ""].join(
    "\u0000",
  );
}

export function generateBomReport(
  state: ProjectState,
  generatedAt: string,
  options: ReportOptions = {},
): BomReport {
  const profile = securityProfile(options);
  const ids = identifiers(state, profile);
  const records = new Map(state.equipment.map((record) => [record.id, record]));
  const devices = new Map(state.devices.map((device) => [device.id, device]));
  const usages = new Map<
    string,
    { deviceIds: Set<string>; siteIds: Set<string>; quantity: number }
  >();
  const warnings: ReportWarning[] = [];
  const unassignedDevices: BomReport["unassignedDevices"] = [];
  const procurement = new Map<string, ProcurementAccumulator>();
  const procurementUnresolved = new Map<string, UnresolvedAccumulator>();
  const fixedQuantities = new Set<string>();
  const linksByDevice = new Map<string, Set<string>>();

  for (const link of state.rfLinks) {
    for (const endpoint of [link.endpointA, link.endpointB]) {
      if (!endpoint.deviceId) continue;
      const linkIds = linksByDevice.get(endpoint.deviceId) ?? new Set<string>();
      linkIds.add(link.id);
      linksByDevice.set(endpoint.deviceId, linkIds);
    }
  }

  const collectResolution = (
    configuration: NonNullable<ProjectEquipmentBinding["configuration"]>,
    context: ProcurementContext,
    basis: "per-end" | "per-link",
  ) => {
    if (!options.catalogLookup) return;
    const resolution = resolveBom(configuration, options.catalogLookup);
    for (const unresolved of resolution.unresolved) {
      const key = unresolvedKey(unresolved);
      const existing = procurementUnresolved.get(key) ?? {
        unresolved,
        deviceIds: new Set<string>(),
        siteIds: new Set<string>(),
        linkIds: new Set<string>(),
      };
      addContext(existing, context);
      procurementUnresolved.set(key, existing);
    }
    for (const line of resolution.lines) {
      if (line.quantityBasis !== basis && line.quantityBasis !== "fixed") continue;
      const aggregationKey = `${line.partNumber}\u0000${line.necessity}`;
      const existing = procurement.get(aggregationKey) ?? {
        line: {
          partNumber: line.partNumber,
          description: line.description,
          category: line.category,
          necessity: line.necessity,
        },
        quantity: 0,
        reasons: new Set<string>(),
        deviceIds: new Set<string>(),
        siteIds: new Set<string>(),
        linkIds: new Set<string>(),
        rulePins: new Map<string, CatalogRecordPin>(),
        orderableItemPins: new Map<string, CatalogRecordPin>(),
      };
      // The resolver deliberately leaves quantities unmultiplied. Per-end is applied once for
      // every assigned device, per-link once for every RF link, and fixed once project-wide for
      // each exact rule/item pair. Context is still unioned when a fixed item matches again.
      const fixedKey = `${line.rulePin.recordId}\u0000${line.orderableItemPin.recordId}`;
      if (line.quantityBasis !== "fixed" || !fixedQuantities.has(fixedKey)) {
        existing.quantity += line.quantity;
        if (line.quantityBasis === "fixed") fixedQuantities.add(fixedKey);
      }
      existing.reasons.add(line.reason);
      addContext(existing, context);
      existing.rulePins.set(pinKey(line.rulePin), line.rulePin);
      existing.orderableItemPins.set(pinKey(line.orderableItemPin), line.orderableItemPin);
      procurement.set(aggregationKey, existing);
    }
  };

  const addUsage = (equipmentId: string, deviceId: string | undefined, siteId: string) => {
    const existing = usages.get(equipmentId) ?? {
      deviceIds: new Set<string>(),
      siteIds: new Set<string>(),
      quantity: 0,
    };
    existing.quantity += 1;
    if (deviceId) existing.deviceIds.add(deviceId);
    existing.siteIds.add(siteId);
    usages.set(equipmentId, existing);
  };

  for (const device of state.devices) {
    if (!device.equipmentId) {
      unassignedDevices.push({
        deviceId: ids.device(device.id),
        name: device.name,
        siteId: ids.site(device.siteId),
      });
      continue;
    }
    addUsage(device.equipmentId, device.id, device.siteId);
    const configuration = records.get(device.equipmentId)?.configuration;
    if (configuration)
      collectResolution(
        configuration,
        {
          deviceIds: [device.id],
          siteIds: [device.siteId],
          linkIds: [...(linksByDevice.get(device.id) ?? [])],
        },
        "per-end",
      );
  }

  for (const link of state.rfLinks) {
    for (const endpoint of [link.endpointA, link.endpointB]) {
      if (endpoint.antennaEquipmentId) {
        addUsage(endpoint.antennaEquipmentId, undefined, endpoint.siteId);
      }
    }
    if (options.catalogLookup) {
      const configuredEndpoint = [link.endpointA, link.endpointB]
        .map((endpoint) => {
          const device = endpoint.deviceId ? devices.get(endpoint.deviceId) : undefined;
          const configuration = device?.equipmentId
            ? records.get(device.equipmentId)?.configuration
            : undefined;
          return configuration && device ? { device, configuration } : undefined;
        })
        .find((value) => value !== undefined);
      if (!configuredEndpoint) {
        warnings.push({
          code: "unresolved-link-bom-configuration",
          entityId: ids.link(link.id),
          message: `${link.name} has no configured endpoint equipment and cannot contribute per-link orderable parts.`,
        });
      } else {
        collectResolution(
          configuredEndpoint.configuration,
          {
            deviceIds: [configuredEndpoint.device.id],
            siteIds: [link.endpointA.siteId, link.endpointB.siteId],
            linkIds: [link.id],
          },
          "per-link",
        );
      }
    }
  }

  const lines: BomLine[] = [];
  for (const [equipmentId, usage] of usages) {
    const record = records.get(equipmentId);
    if (!record) {
      warnings.push({
        code: "missing-equipment-record",
        entityId: ids.equipment(equipmentId),
        message: `Referenced equipment ${ids.equipment(equipmentId)} is not present in the catalog.`,
      });
      continue;
    }
    const details = equipmentDetails(record);
    if (!record.catalogSnapshot) {
      warnings.push({
        code: "unresolved-catalog-pin",
        entityId: ids.equipment(record.id),
        message: `${record.displayName} cannot be resolved from its pinned catalog revision.`,
      });
    } else if (details.lifecycle !== "published") {
      warnings.push({
        code: "unpublished-equipment",
        entityId: ids.equipment(record.id),
        message: `${record.displayName} is ${details.lifecycle}; verify it before procurement.`,
      });
    }
    if (options.catalogLookup && record.catalogSnapshot && !record.configuration) {
      warnings.push({
        code: "missing-bom-configuration",
        entityId: ids.equipment(record.id),
        message: `${record.displayName} has a catalog snapshot but no BOM configuration and cannot contribute orderable parts.`,
      });
    }
    lines.push({
      equipmentId: ids.equipment(equipmentId),
      manufacturer: details.manufacturer,
      model: details.model,
      kind: details.kind,
      catalogRevision: String(record.catalogPin.revision),
      catalogStatus: details.lifecycle,
      quantity: usage.quantity,
      deviceIds: [...usage.deviceIds].map(ids.device).sort(compareText),
      siteIds: [...usage.siteIds].map(ids.site).sort(compareText),
    });
  }

  if (unassignedDevices.length > 0) {
    warnings.push({
      code: "unassigned-device-equipment",
      message: `${unassignedDevices.length} device(s) have no equipment record and are omitted from BOM quantities.`,
    });
  }

  lines.sort((a, b) =>
    compareText(
      `${a.manufacturer}\u0000${a.model}\u0000${a.equipmentId}`,
      `${b.manufacturer}\u0000${b.model}\u0000${b.equipmentId}`,
    ),
  );
  unassignedDevices.sort((a, b) => compareText(a.deviceId, b.deviceId));
  warnings.sort((a, b) =>
    compareText(`${a.code}:${a.entityId ?? ""}`, `${b.code}:${b.entityId ?? ""}`),
  );
  const procurementLines = [...procurement.values()]
    .map<ProcurementLine>((entry) => ({
      ...entry.line,
      quantity: entry.quantity,
      reasons: [...entry.reasons].sort(compareText),
      deviceIds: [...entry.deviceIds].map(ids.device).sort(compareText),
      siteIds: [...entry.siteIds].map(ids.site).sort(compareText),
      linkIds: [...entry.linkIds].map(ids.link).sort(compareText),
      rulePins: [...entry.rulePins.values()].sort((a, b) => compareText(pinKey(a), pinKey(b))),
      orderableItemPins: [...entry.orderableItemPins.values()].sort((a, b) =>
        compareText(pinKey(a), pinKey(b)),
      ),
    }))
    .sort((a, b) =>
      compareText(
        `${a.partNumber}\u0000${a.necessity}\u0000${a.deviceIds[0] ?? a.linkIds[0] ?? ""}`,
        `${b.partNumber}\u0000${b.necessity}\u0000${b.deviceIds[0] ?? b.linkIds[0] ?? ""}`,
      ),
    );
  const unresolvedEntries = [...procurementUnresolved.values()]
    .map<ProcurementUnresolvedEntry>((entry) => ({
      ...entry.unresolved,
      deviceIds: [...entry.deviceIds].map(ids.device).sort(compareText),
      siteIds: [...entry.siteIds].map(ids.site).sort(compareText),
      linkIds: [...entry.linkIds].map(ids.link).sort(compareText),
    }))
    .sort((a, b) =>
      compareText(
        `${a.code}\u0000${a.ruleId}\u0000${a.deviceIds[0] ?? a.linkIds[0] ?? ""}`,
        `${b.code}\u0000${b.ruleId}\u0000${b.deviceIds[0] ?? b.linkIds[0] ?? ""}`,
      ),
    );
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportType: "bill-of-materials",
    securityProfile: profile,
    context: context(state, generatedAt, profile),
    lines,
    procurementLines,
    procurementUnresolved: unresolvedEntries,
    unassignedDevices,
    warnings,
  };
}

function filingEndpoint(
  endpoint: RfEndpoint,
  sites: Map<string, Site>,
  devices: Map<string, Device>,
  equipment: Map<string, ProjectEquipmentBinding>,
  profile: ReportSecurityProfile,
  ids: ReportIdentifiers,
): FilingEndpoint {
  const site = sites.get(endpoint.siteId);
  const radio = endpoint.deviceId ? devices.get(endpoint.deviceId) : undefined;
  const radioEquipment = equipmentName(
    radio?.equipmentId ? equipment.get(radio.equipmentId) : undefined,
  );
  const antennaEquipment = equipmentName(
    endpoint.antennaEquipmentId ? equipment.get(endpoint.antennaEquipmentId) : undefined,
  );
  return {
    siteId: ids.site(endpoint.siteId),
    ...(endpoint.antennaHeightM === undefined ? {} : { antennaHeightM: endpoint.antennaHeightM }),
    ...(site
      ? {
          siteName: site.name,
          ...(profile === "internal"
            ? { latitude: site.location.latitude, longitude: site.location.longitude }
            : {}),
        }
      : {}),
    ...(profile !== "internal" || site?.groundElevationM === undefined
      ? {}
      : { groundElevationM: site.groundElevationM }),
    ...(radioEquipment ? { radioEquipment } : {}),
    ...(antennaEquipment ? { antennaEquipment } : {}),
  };
}

function missingFilingInputs(link: RfLink, endpointA: FilingEndpoint, endpointB: FilingEndpoint) {
  const missing: string[] = [];
  // A licensing worksheet is engineering output: an unresolved input must be named as missing,
  // never rendered as a blank cell a reader could mistake for a coordinated value.
  if (link.frequencyMHz === undefined) missing.push("frequencyMHz");
  if (link.channelWidthMHz === undefined) missing.push("channelWidthMHz");
  if (endpointA.antennaHeightM === undefined) missing.push("endpointA.antennaHeightM");
  if (endpointB.antennaHeightM === undefined) missing.push("endpointB.antennaHeightM");
  if (endpointA.latitude === undefined || endpointA.longitude === undefined)
    missing.push("endpointA.coordinates");
  if (endpointB.latitude === undefined || endpointB.longitude === undefined)
    missing.push("endpointB.coordinates");
  if (endpointA.groundElevationM === undefined) missing.push("endpointA.groundElevationM");
  if (endpointB.groundElevationM === undefined) missing.push("endpointB.groundElevationM");
  if (!endpointA.radioEquipment) missing.push("endpointA.radioEquipment");
  if (!endpointB.radioEquipment) missing.push("endpointB.radioEquipment");
  if (!endpointA.antennaEquipment) missing.push("endpointA.antennaEquipment");
  if (!endpointB.antennaEquipment) missing.push("endpointB.antennaEquipment");
  if (link.txPowerDbm === undefined) missing.push("txPowerDbm");
  if (!link.polarization) missing.push("polarization");
  missing.push("emissionDesignator", "eirpDbm", "fccRegistrationAndCoordinationData");
  return missing.sort(compareText);
}

function redactFilingEndpoint(endpoint: FilingEndpoint): FilingEndpoint {
  const {
    latitude: _latitude,
    longitude: _longitude,
    groundElevationM: _ground,
    ...customer
  } = endpoint;
  return customer;
}

export function generateLicensingWorksheet(
  state: ProjectState,
  generatedAt: string,
  options: ReportOptions = {},
): LicensingWorksheetReport {
  const profile = securityProfile(options);
  const ids = identifiers(state, profile);
  const sites = new Map(state.sites.map((site) => [site.id, site]));
  const devices = new Map(state.devices.map((device) => [device.id, device]));
  const equipment = new Map(state.equipment.map((record) => [record.id, record]));
  const warnings: ReportWarning[] = [];
  const links: LicensedLinkWorksheet[] = state.rfLinks
    .filter((link) => link.kind === "licensed-microwave")
    .map((link) => {
      const fullEndpointA = filingEndpoint(
        link.endpointA,
        sites,
        devices,
        equipment,
        "internal",
        ids,
      );
      const fullEndpointB = filingEndpoint(
        link.endpointB,
        sites,
        devices,
        equipment,
        "internal",
        ids,
      );
      const missingInputs = missingFilingInputs(link, fullEndpointA, fullEndpointB);
      const endpointA =
        profile === "internal" ? fullEndpointA : redactFilingEndpoint(fullEndpointA);
      const endpointB =
        profile === "internal" ? fullEndpointB : redactFilingEndpoint(fullEndpointB);
      if (missingInputs.length > 0) {
        warnings.push({
          code: "incomplete-filing-inputs",
          entityId: ids.link(link.id),
          message: `${link.name} is missing ${missingInputs.length} filing input(s).`,
        });
      }
      return {
        linkId: ids.link(link.id),
        linkName: link.name,
        state: link.state,
        endpointA,
        endpointB,
        ...(link.frequencyMHz === undefined ? {} : { frequencyMHz: link.frequencyMHz }),
        ...(link.channelWidthMHz === undefined ? {} : { channelWidthMHz: link.channelWidthMHz }),
        ...(link.polarization ? { polarization: link.polarization } : {}),
        ...(profile !== "internal" || link.txPowerDbm === undefined
          ? {}
          : { txPowerDbm: link.txPowerDbm }),
        missingInputs,
      };
    })
    .sort((a, b) => compareText(a.linkId, b.linkId));
  warnings.push({
    code: "regulatory-review-required",
    message:
      "This worksheet is not an FCC filing or frequency-coordination result. A qualified coordinator and current FCC rules remain required.",
  });
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportType: "licensing-worksheet",
    securityProfile: profile,
    context: context(state, generatedAt, profile),
    jurisdiction: "US",
    links,
    warnings,
  };
}

function acceptanceItems(link: RfLink, profile: ReportSecurityProfile): AcceptanceTestItem[] {
  const polarizationTest: AcceptanceTestItem = {
    id: "azimuth",
    label: "Verify antenna azimuth and polarization",
    ...(link.polarization ? { expected: link.polarization } : {}),
    result: "not-tested",
  };
  const transmitPowerTest: AcceptanceTestItem = {
    id: "tx-power",
    label: "Verify conducted transmit power",
    ...(profile !== "internal" || link.txPowerDbm === undefined
      ? {}
      : { expected: `${link.txPowerDbm} dBm` }),
    result: "not-tested",
  };
  return [
    { id: "coordinates", label: "Verify endpoint coordinates and datum", result: "not-tested" },
    { id: "mount-height", label: "Measure antenna centerline heights AGL", result: "not-tested" },
    polarizationTest,
    {
      id: "frequency",
      label: "Verify configured center frequency",
      // An unresolved design value has no expected result to test against; stating one would
      // turn a missing input into an acceptance criterion.
      ...(link.frequencyMHz === undefined ? {} : { expected: `${link.frequencyMHz} MHz` }),
      result: "not-tested",
    },
    {
      id: "bandwidth",
      label: "Verify channel width",
      ...(link.channelWidthMHz === undefined ? {} : { expected: `${link.channelWidthMHz} MHz` }),
      result: "not-tested",
    },
    transmitPowerTest,
    { id: "rsl", label: "Record receive signal level at both ends", result: "not-tested" },
    {
      id: "capacity",
      label: "Run bidirectional throughput and latency test",
      result: "not-tested",
    },
    { id: "failover", label: "Verify protected-path or service failover", result: "not-tested" },
    {
      id: "photos",
      label: "Attach installation, grounding, labeling, and alignment evidence",
      result: "not-tested",
    },
  ];
}

export function generateAcceptanceTestPackage(
  state: ProjectState,
  generatedAt: string,
  options: ReportOptions = {},
): AcceptanceTestReport {
  const profile = securityProfile(options);
  const ids = identifiers(state, profile);
  const sites = new Map(state.sites.map((site) => [site.id, site.name]));
  const warnings: ReportWarning[] = [];
  const links = [...state.rfLinks]
    .sort((a, b) => compareText(a.id, b.id))
    .map((link) => {
      const endpointNames: [string, string] = [
        sites.get(link.endpointA.siteId) ?? link.endpointA.siteId,
        sites.get(link.endpointB.siteId) ?? link.endpointB.siteId,
      ];
      if (link.state !== "installed" && link.state !== "live") {
        warnings.push({
          code: "pre-installation-link",
          entityId: ids.link(link.id),
          message: `${link.name} is ${link.state}; the package is a blank commissioning template.`,
        });
      }
      const evidence = rfEvidence(state, link.id, profile, ids);
      warnUnverifiedRfEvidence(warnings, evidence, link, ids);
      return {
        linkId: ids.link(link.id),
        linkName: link.name,
        endpointNames,
        tests: acceptanceItems(link, profile),
        rfEvidence: evidence,
      };
    });
  warnings.sort((a, b) =>
    compareText(`${a.code}:${a.entityId ?? ""}`, `${b.code}:${b.entityId ?? ""}`),
  );
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportType: "acceptance-test-package",
    securityProfile: profile,
    context: context(state, generatedAt, profile),
    links,
    warnings,
  };
}

export function generateCapacityReport(
  state: ProjectState,
  inputs: LinkCapacityInput[],
  generatedAt: string,
  options: ReportOptions = {},
): CapacityReport {
  const profile = securityProfile(options);
  const ids = identifiers(state, profile);
  const links = new Map(state.rfLinks.map((link) => [link.id, link]));
  const seen = new Set<string>();
  const warnings: ReportWarning[] = [];
  const lines = inputs.map((input) => {
    const link = links.get(input.linkId);
    if (!link) throw new Error(`Capacity input references unknown RF link ${input.linkId}`);
    if (seen.has(input.linkId))
      throw new Error(`Duplicate capacity input for RF link ${input.linkId}`);
    seen.add(input.linkId);
    if (!(input.engineeredCapacityMbps > 0) || !Number.isFinite(input.engineeredCapacityMbps)) {
      throw new Error(`engineeredCapacityMbps must be positive for ${input.linkId}`);
    }
    if (input.requiredCapacityMbps < 0 || !Number.isFinite(input.requiredCapacityMbps)) {
      throw new Error(`requiredCapacityMbps must be non-negative for ${input.linkId}`);
    }
    if (
      input.observedPeakMbps !== undefined &&
      (input.observedPeakMbps < 0 || !Number.isFinite(input.observedPeakMbps))
    ) {
      throw new Error(`observedPeakMbps must be non-negative for ${input.linkId}`);
    }
    if (
      input.confidence !== undefined &&
      (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1)
    ) {
      throw new Error(`confidence must be between 0 and 1 for ${input.linkId}`);
    }
    const demand = Math.max(input.requiredCapacityMbps, input.observedPeakMbps ?? 0);
    const utilizationPercent = (demand / input.engineeredCapacityMbps) * 100;
    const status: "ok" | "warning" | "over-capacity" =
      utilizationPercent > 100 ? "over-capacity" : utilizationPercent >= 80 ? "warning" : "ok";
    if (status !== "ok") {
      warnings.push({
        code: status,
        entityId: ids.link(input.linkId),
        message: `${link.name} is at ${utilizationPercent.toFixed(1)}% of engineered capacity.`,
      });
    }
    const evidence = rfEvidence(state, input.linkId, profile, ids);
    warnUnverifiedRfEvidence(warnings, evidence, link, ids);
    return {
      ...input,
      linkId: ids.link(input.linkId),
      ...(profile === "internal" ? {} : { source: "redacted" }),
      linkName: link.name,
      utilizationPercent: Number(utilizationPercent.toFixed(3)),
      headroomMbps: Number((input.engineeredCapacityMbps - demand).toFixed(3)),
      status,
      rfEvidence: evidence,
    };
  });
  lines.sort((a, b) => compareText(a.linkId, b.linkId));
  const unmodeledLinkIds = [...links.keys()]
    .filter((id) => !seen.has(id))
    .map(ids.link)
    .sort(compareText);
  if (unmodeledLinkIds.length > 0) {
    warnings.push({
      code: "unmodeled-links",
      message: `${unmodeledLinkIds.length} RF link(s) have no capacity input.`,
    });
  }
  warnings.sort((a, b) =>
    compareText(`${a.code}:${a.entityId ?? ""}`, `${b.code}:${b.entityId ?? ""}`),
  );
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportType: "capacity",
    securityProfile: profile,
    context: context(state, generatedAt, profile),
    links: lines,
    unmodeledLinkIds,
    warnings,
  };
}

export { context as createReportContext, identifiers as reportIdentifiers };
