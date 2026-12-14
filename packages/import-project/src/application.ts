import {
  type ImportPreview,
  type ImportRowExclusion,
  type NormalizedDeviceRecord,
  type NormalizedIpRecord,
  type NormalizedLinkRecord,
  type NormalizedSiteRecord,
  sha256Text,
} from "@ayrical-rf/import-core";
import {
  checksum,
  type Device,
  type EntityType,
  getEntityCollection,
  type IpAddress,
  type IpPrefix,
  type NetworkInterface,
  type ProjectCommand,
  type ProjectState,
  type RfEndpoint,
  type RfLink,
  type RfUnresolvedInput,
  rfLinkSchema,
  type Site,
  siteSchema,
} from "@ayrical-rf/project-core";

export type ImportCollisionPolicy =
  | { mode: "create-only" }
  | {
      mode: "update";
      /** Canonical FNV checksum returned from project-core for every entity that may be replaced. */
      expectedPriorChecksums: Record<string, string>;
      mergeReason: string;
    };

export interface ImportCollision {
  entityType: EntityType;
  entityId: string;
  actualChecksum: string;
  expectedChecksum?: string;
}

export class ImportCollisionError extends Error {
  readonly collisions: readonly ImportCollision[];

  constructor(message: string, collisions: readonly ImportCollision[]) {
    super(message);
    this.name = "ImportCollisionError";
    this.collisions = collisions;
  }
}

/** Caller-correctable import content or preview state that cannot be applied safely. */
export class ImportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportValidationError";
  }
}

/** An import whose records depend on project entities that do not yet exist. */
export class ImportDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportDependencyError";
  }
}

export type ImportApplication =
  | {
      kind: "site";
      /** Rows consciously omitted from this application, identified by the preceding preview. */
      exclusions?: readonly ImportRowExclusion[];
    }
  | {
      kind: "device";
      role: Device["role"];
      /** Maps normalized external site keys to existing project site IDs. */
      parentIds?: Record<string, string>;
      /** Rows consciously omitted from this application, identified by the preceding preview. */
      exclusions?: readonly ImportRowExclusion[];
    }
  | {
      kind: "ip";
      role: IpAddress["role"];
      /** Maps normalized external device keys to existing project device IDs. */
      parentIds?: Record<string, string>;
      /** Explicit kind used only when a named interface does not exist. */
      createMissingInterfaceAs?: NetworkInterface["kind"];
      /** Rows consciously omitted from this application, identified by the preceding preview. */
      exclusions?: readonly ImportRowExclusion[];
    }
  | {
      kind: "link";
      /** Explicit RF link class. Vendor geometry never implies one. */
      linkKind: RfLink["kind"];
      /** Maps normalized external site keys to existing project site IDs. */
      parentIds?: Record<string, string>;
      /**
       * Maps a verbatim vendor equipment token to an existing project equipment record. This is
       * the only way an imported equipment reference becomes resolved: the caller asserts the
       * match, so nothing is bound by name similarity or by catalog guesswork.
       */
      equipmentIds?: Record<string, string>;
      /** Rows consciously omitted from this application, identified by the preceding preview. */
      exclusions?: readonly ImportRowExclusion[];
    };

function assertCleanPreview(preview: ImportPreview): void {
  if (!preview.accepted)
    throw new ImportValidationError("Import preview was not accepted; resolve fatal diagnostics");
  if (preview.records.length === 0)
    throw new ImportValidationError("Import contains no applicable records");
  if (preview.diagnostics.some((diagnostic) => diagnostic.severity === "error"))
    throw new ImportValidationError(
      "Import contains error diagnostics; resolve them before applying",
    );
  if (preview.statistics.rejectedRecords > 0 || preview.statistics.duplicateRecords > 0)
    throw new ImportValidationError(
      "Import contains rejected or duplicate records; resolve them before applying",
    );
  // Statistics are caller-supplied and a derived preview may under-report, so the
  // atomic gate independently re-derives duplicate evidence from the diagnostics.
  if (preview.diagnostics.some((diagnostic) => diagnostic.code === "POSSIBLE_DUPLICATE_RECORD"))
    throw new ImportValidationError(
      "Import contains possible-duplicate records; exclude or resolve them before applying",
    );
}

export function assertApplicableSitePreview(preview: ImportPreview): void {
  assertCleanPreview(preview);
  for (const record of preview.records) {
    if (record.kind !== "site")
      throw new ImportValidationError("Import contains a non-site record");
    if (record.latitudeDegrees === undefined || record.longitudeDegrees === undefined)
      throw new ImportValidationError(
        `Site record ${record.sourceRecordIndex} has no coordinates; project sites require latitude and longitude`,
      );
  }
}

function provenance(
  preview: ImportPreview,
  actorId: string,
  occurredAt: string,
  recordIndex: number,
) {
  return {
    method: "import" as const,
    actorId,
    recordedAt: occurredAt,
    source: `sha256:${preview.source.sha256}`,
    sourceRevision: `${preview.parserVersion};${preview.normalizationVersion}`,
    notes: `Imported ${preview.format.toUpperCase()} record ${recordIndex}`,
  };
}

export function normalizedSite(
  record: NormalizedSiteRecord,
  scenarioRef: string,
  actorId: string,
  occurredAt: string,
  preview: ImportPreview,
): Site {
  if (record.latitudeDegrees === undefined || record.longitudeDegrees === undefined)
    throw new Error("Internal error: normalized site is missing coordinates");
  return siteSchema.parse({
    id: record.externalKey,
    scenarioId: scenarioRef,
    name: record.name,
    location: { latitude: record.latitudeDegrees, longitude: record.longitudeDegrees },
    ...(record.address === undefined ? {} : { address: record.address }),
    ...(record.description === undefined ? {} : { notes: record.description }),
    // Until lifecycle is modeled separately, a blank tag list is projected as
    // "online" by the desktop. Imported records therefore start explicitly
    // planned; update imports preserve the existing site's tags below.
    tags: ["planned"],
    provenance: provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
  });
}

const MAX_PROVENANCE_NOTES = 9_500;

function importNotes(base: string, evidence: string | undefined): string {
  if (evidence === undefined) return base;
  const combined = `${base}; ${evidence}`;
  return combined.length <= MAX_PROVENANCE_NOTES
    ? combined
    : `${combined.slice(0, MAX_PROVENANCE_NOTES)}…(evidence truncated; the full source is identified by the provenance digest)`;
}

/**
 * Builds one imported RF link. The link asserts exactly what the source supplied — endpoint
 * identity, name, and any engineering value genuinely present — while every other engineering
 * input is persisted as an explicitly unresolved reference. Nothing is defaulted, and an
 * equipment reference binds only when the caller has explicitly mapped its vendor token.
 */
export function normalizedLink(
  record: NormalizedLinkRecord,
  state: ProjectState,
  scenarioRef: string,
  application: Extract<ImportApplication, { kind: "link" }>,
  actorId: string,
  occurredAt: string,
  preview: ImportPreview,
): RfLink {
  if (!record.endpointA || !record.endpointB)
    throw new Error(
      `Link record ${record.sourceRecordIndex} has unresolved endpoint identity; resolve it in the source before importing`,
    );
  const siteIds = [record.endpointA, record.endpointB].map(({ siteExternalKey }) => {
    const siteId = application.parentIds?.[siteExternalKey] ?? siteExternalKey;
    if (application.parentIds && application.parentIds[siteExternalKey] === undefined)
      throw new ImportDependencyError(
        `Site external key '${siteExternalKey}' has not been assigned`,
      );
    if (!state.sites.some((site) => site.id === siteId))
      throw new ImportDependencyError(
        `Link record ${record.sourceRecordIndex} resolves to missing site '${siteId}'; import the sites first`,
      );
    return siteId;
  });
  const [siteIdA, siteIdB] = siteIds;
  if (siteIdA === undefined || siteIdB === undefined) throw new Error("Internal error: endpoints");
  if (siteIdA === siteIdB)
    throw new Error(
      `Link record ${record.sourceRecordIndex} resolves both endpoints to site '${siteIdA}'`,
    );
  const resolvedEquipment = new Map<string, string>();
  const unresolvedInputs: RfUnresolvedInput[] = [];
  for (const input of record.unresolvedInputs) {
    const equipmentId =
      input.sourceValue === undefined ? undefined : application.equipmentIds?.[input.sourceValue];
    if (equipmentId !== undefined && input.path.endsWith(".antennaEquipmentId")) {
      const binding = state.equipment.find(({ id }) => id === equipmentId);
      if (!binding)
        throw new Error(
          `Link record ${record.sourceRecordIndex} maps vendor equipment '${input.sourceValue}' to missing equipment '${equipmentId}'`,
        );
      if (binding.catalogPin.recordType !== "antenna")
        throw new Error(
          `Link record ${record.sourceRecordIndex} maps vendor equipment '${input.sourceValue}' to '${equipmentId}', which is not an antenna record`,
        );
      resolvedEquipment.set(input.path, equipmentId);
      continue;
    }
    unresolvedInputs.push({
      path: input.path as RfUnresolvedInput["path"],
      reason: input.reason,
      ...(input.sourceValue === undefined ? {} : { sourceValue: input.sourceValue }),
    });
  }
  const endpoint = (
    label: "endpointA" | "endpointB",
    siteId: string,
    normalized: { antennaHeightM?: number },
  ): RfEndpoint => {
    const antennaEquipmentId = resolvedEquipment.get(`${label}.antennaEquipmentId`);
    return {
      siteId,
      ...(normalized.antennaHeightM === undefined
        ? {}
        : { antennaHeightM: normalized.antennaHeightM }),
      ...(antennaEquipmentId === undefined ? {} : { antennaEquipmentId }),
    };
  };
  // rfLinkSchema enforces the invariant this import exists to protect: a required engineering
  // value is either present or named in unresolvedInputs, never quietly missing.
  return rfLinkSchema.parse({
    id: record.externalKey,
    scenarioId: scenarioRef,
    name: record.name,
    kind: application.linkKind,
    endpointA: endpoint("endpointA", siteIdA, record.endpointA),
    endpointB: endpoint("endpointB", siteIdB, record.endpointB),
    ...(record.frequencyMHz === undefined ? {} : { frequencyMHz: record.frequencyMHz }),
    ...(record.channelWidthMHz === undefined ? {} : { channelWidthMHz: record.channelWidthMHz }),
    // An imported plan is a proposal until an engineer reviews it; lifecycle is not an RF value.
    state: "proposed",
    ...(unresolvedInputs.length === 0 ? {} : { unresolvedInputs }),
    provenance: {
      ...provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
      notes: importNotes(
        `Imported ${preview.format.toUpperCase()} record ${record.sourceRecordIndex}`,
        record.description,
      ),
    },
  });
}

function resolvedParentId(
  normalizedKey: string | undefined,
  application: Extract<ImportApplication, { kind: "device" | "ip" }>,
  label: string,
): string {
  if (!normalizedKey)
    throw new ImportDependencyError(`${label} relationship is missing from the field mapping`);
  const mapped = application.parentIds?.[normalizedKey];
  if (application.parentIds && !mapped)
    throw new ImportDependencyError(
      `${label} external key '${normalizedKey}' has not been assigned`,
    );
  return mapped ?? normalizedKey;
}

function ipv6Groups(value: string): bigint[] {
  const halves = value.split("::");
  if (halves.length > 2) throw new Error(`Invalid normalized IPv6 address '${value}'`);
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1))
    throw new Error(`Invalid normalized IPv6 address '${value}'`);
  return [
    ...left.map((group) => BigInt(`0x${group}`)),
    ...Array.from({ length: missing }, () => 0n),
    ...right.map((group) => BigInt(`0x${group}`)),
  ];
}

export function networkCidr(record: NormalizedIpRecord): string | undefined {
  if (record.prefixLength === undefined) return undefined;
  const bits = record.addressFamily === 4 ? 32 : 128;
  const hostBits = bits - record.prefixLength;
  const fullMask = (1n << BigInt(bits)) - 1n;
  const hostMask = hostBits === 0 ? 0n : (1n << BigInt(hostBits)) - 1n;
  if (record.addressFamily === 4) {
    const address = record.address
      .split(".")
      .map(BigInt)
      .reduce((value, octet) => (value << 8n) | octet, 0n);
    const network = address & (fullMask ^ hostMask);
    const parts = [24n, 16n, 8n, 0n].map((shift) => Number((network >> shift) & 255n));
    return `${parts.join(".")}/${record.prefixLength}`;
  }
  const address = ipv6Groups(record.address).reduce((value, group) => (value << 16n) | group, 0n);
  const network = address & (fullMask ^ hostMask);
  const groups = Array.from({ length: 8 }, (_, index) =>
    ((network >> BigInt((7 - index) * 16)) & 65_535n).toString(16),
  );
  return `${groups.join(":")}/${record.prefixLength}`;
}

export function importCommands(
  preview: ImportPreview,
  state: ProjectState,
  scenarioRef: string,
  application: ImportApplication | undefined,
  collisionPolicy: ImportCollisionPolicy,
  actorId: string,
  occurredAt: string,
): ProjectCommand[] {
  assertCleanPreview(preview);
  if (!state.scenarios.some((scenario) => scenario.id === scenarioRef))
    throw new Error(`Scenario '${scenarioRef}' was not found`);
  if (application !== undefined && application.kind !== preview.mapping.kind)
    throw new Error(
      `Import application kind '${application.kind}' does not match mapping kind '${preview.mapping.kind}'`,
    );
  const enforceCollisions = (commands: ProjectCommand[]): ProjectCommand[] => {
    const collisions = commands.flatMap((command): ImportCollision[] => {
      if (command.type !== "put-entity") return [];
      const existing = getEntityCollection(state, command.entityType).find(
        ({ id }) => id === command.entity.id,
      );
      if (!existing) return [];
      const expectedChecksum =
        collisionPolicy.mode === "update"
          ? collisionPolicy.expectedPriorChecksums[`${command.entityType}:${command.entity.id}`]
          : undefined;
      return [
        {
          entityType: command.entityType,
          entityId: command.entity.id,
          actualChecksum: checksum(existing),
          ...(expectedChecksum === undefined ? {} : { expectedChecksum }),
        },
      ];
    });
    if (collisions.length === 0) return commands;
    if (collisionPolicy.mode === "create-only")
      throw new ImportCollisionError(
        `Create-only import collides with ${collisions.length} existing project ${collisions.length === 1 ? "entity" : "entities"}`,
        collisions,
      );
    if (!collisionPolicy.mergeReason.trim())
      throw new ImportCollisionError("Update imports require a non-empty merge reason", collisions);
    const mismatches = collisions.filter(
      ({ entityType, entityId, actualChecksum }) =>
        collisionPolicy.expectedPriorChecksums[`${entityType}:${entityId}`] !== actualChecksum,
    );
    if (mismatches.length > 0)
      throw new ImportCollisionError(
        `Update import precondition failed for ${mismatches.length} existing project ${mismatches.length === 1 ? "entity" : "entities"}`,
        mismatches,
      );
    return commands.map((command) => {
      if (
        command.type !== "put-entity" ||
        !collisions.some(
          ({ entityType, entityId }) =>
            entityType === command.entityType && entityId === command.entity.id,
        )
      )
        return command;
      const existing = getEntityCollection(state, command.entityType).find(
        ({ id }) => id === command.entity.id,
      );
      return {
        ...command,
        entity: {
          ...command.entity,
          ...(command.entityType === "site" && existing ? { tags: (existing as Site).tags } : {}),
          provenance: {
            ...command.entity.provenance,
            notes: `${command.entity.provenance.notes ?? ""}${command.entity.provenance.notes ? "; " : ""}Merge reason: ${collisionPolicy.mergeReason.trim()}`,
          },
        },
      } as ProjectCommand;
    });
  };
  if (preview.mapping.kind === "site") {
    assertApplicableSitePreview(preview);
    return enforceCollisions(
      preview.records.map((candidate) => ({
        type: "put-entity" as const,
        entityType: "site" as const,
        entity: normalizedSite(
          candidate as NormalizedSiteRecord,
          scenarioRef,
          actorId,
          occurredAt,
          preview,
        ),
      })),
    );
  }
  if (preview.mapping.kind === "device") {
    if (application?.kind !== "device")
      throw new Error("Device imports require an explicit device application role");
    return enforceCollisions(
      preview.records.map((candidate) => {
        const record = candidate as NormalizedDeviceRecord;
        const siteId = resolvedParentId(record.siteExternalKey, application, "Site");
        if (!state.sites.some((site) => site.id === siteId))
          throw new ImportDependencyError(
            `Device record ${record.sourceRecordIndex} resolves to missing site '${siteId}'`,
          );
        const details = [
          record.vendor ? `vendor=${record.vendor}` : undefined,
          record.model ? `model=${record.model}` : undefined,
        ].filter((value): value is string => value !== undefined);
        const entity: Device = {
          id: record.externalKey,
          scenarioId: scenarioRef,
          siteId,
          name: record.name,
          role: application.role,
          ...(record.serialNumber === undefined ? {} : { serialNumber: record.serialNumber }),
          ...(details.length === 0
            ? {}
            : { notes: `Imported source fields: ${details.join(", ")}` }),
          provenance: provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
        };
        return { type: "put-entity" as const, entityType: "device" as const, entity };
      }),
    );
  }

  if (preview.mapping.kind === "link") {
    if (application?.kind !== "link")
      throw new Error("Link imports require an explicit RF link kind");
    return enforceCollisions(
      preview.records.map((candidate) => ({
        type: "put-entity" as const,
        entityType: "rfLink" as const,
        entity: normalizedLink(
          candidate as NormalizedLinkRecord,
          state,
          scenarioRef,
          application,
          actorId,
          occurredAt,
          preview,
        ),
      })),
    );
  }

  if (application?.kind !== "ip")
    throw new Error("IP imports require an explicit address role and interface policy");
  const commands: ProjectCommand[] = [];
  const interfaces = new Map<string, NetworkInterface>();
  for (const networkInterface of state.interfaces) {
    const key = `${networkInterface.deviceId}\0${networkInterface.name}`;
    if (interfaces.has(key))
      throw new Error(
        `Device '${networkInterface.deviceId}' has ambiguous interface name '${networkInterface.name}'`,
      );
    interfaces.set(key, networkInterface);
  }
  const prefixes = new Map(
    state.ipPrefixes
      .filter((prefix) => prefix.scenarioId === scenarioRef)
      .map((prefix) => [prefix.cidr, prefix] as const),
  );
  for (const candidate of preview.records) {
    const record = candidate as NormalizedIpRecord;
    const deviceId = resolvedParentId(record.deviceExternalKey, application, "Device");
    if (!state.devices.some((device) => device.id === deviceId))
      throw new ImportDependencyError(
        `IP record ${record.sourceRecordIndex} resolves to missing device '${deviceId}'`,
      );
    if (!record.interfaceName)
      throw new Error(`IP record ${record.sourceRecordIndex} has no interface name`);
    const interfaceKey = `${deviceId}\0${record.interfaceName}`;
    let networkInterface = interfaces.get(interfaceKey);
    if (!networkInterface) {
      if (!application.createMissingInterfaceAs)
        throw new Error(
          `Interface '${record.interfaceName}' does not exist on device '${deviceId}'; explicitly choose a kind for missing interfaces`,
        );
      networkInterface = {
        id: `interface:${sha256Text(interfaceKey).slice(0, 32)}`,
        deviceId,
        name: record.interfaceName,
        kind: application.createMissingInterfaceAs,
        vlanIds: [],
        provenance: provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
      };
      interfaces.set(interfaceKey, networkInterface);
      commands.push({ type: "put-entity", entityType: "interface", entity: networkInterface });
    }
    const cidr = networkCidr(record);
    let prefix: IpPrefix | undefined;
    if (cidr !== undefined) {
      prefix = prefixes.get(cidr);
      if (!prefix) {
        prefix = {
          id: `ip-prefix:${sha256Text(`${scenarioRef}\0${cidr}`).slice(0, 32)}`,
          scenarioId: scenarioRef,
          cidr,
          provenance: provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
        };
        prefixes.set(cidr, prefix);
        commands.push({ type: "put-entity", entityType: "ipPrefix", entity: prefix });
      }
    }
    const address: IpAddress = {
      id: record.externalKey,
      address: record.address,
      interfaceId: networkInterface.id,
      ...(prefix === undefined ? {} : { prefixId: prefix.id }),
      role: application.role,
      provenance: provenance(preview, actorId, occurredAt, record.sourceRecordIndex),
    };
    commands.push({ type: "put-entity", entityType: "ipAddress", entity: address });
  }
  return enforceCollisions(commands);
}

export interface ImportLinkResolution {
  readonly externalKey: string;
  readonly name: string;
  /** Present only when the link can be applied at all. */
  readonly endpointSiteIds?: readonly [string, string];
  /** RF link fields the apply will persist with a value from the source or the caller's mapping. */
  readonly resolvedInputs: readonly string[];
  /** RF link fields the apply will persist as explicitly unresolved. */
  readonly unresolvedInputs: readonly RfUnresolvedInput[];
  /** Why this link cannot be applied. A non-empty list blocks the whole all-or-nothing import. */
  readonly issues: readonly string[];
}

/**
 * Reports, before any commit, exactly what an apply would resolve and what it would leave
 * unresolved for each link. It derives the report from the same builder the apply uses, so the
 * preview cannot drift from the entity that is eventually persisted.
 */
export function importLinkResolutions(
  preview: ImportPreview,
  state: ProjectState,
  scenarioRef: string,
  application: ImportApplication | undefined,
): ImportLinkResolution[] {
  if (preview.mapping.kind !== "link") return [];
  return preview.records.map((candidate) => {
    const record = candidate as NormalizedLinkRecord;
    if (application?.kind !== "link")
      return {
        externalKey: record.externalKey,
        name: record.name,
        resolvedInputs: [],
        unresolvedInputs: [],
        issues: ["Link imports require an explicit RF link kind"],
      };
    try {
      const link = normalizedLink(
        record,
        state,
        scenarioRef,
        application,
        "preview",
        state.project.updatedAt,
        preview,
      );
      const resolvedInputs = [
        ...(link.frequencyMHz === undefined ? [] : ["frequencyMHz"]),
        ...(link.channelWidthMHz === undefined ? [] : ["channelWidthMHz"]),
        ...(["endpointA", "endpointB"] as const).flatMap((label) => [
          ...(link[label].antennaHeightM === undefined ? [] : [`${label}.antennaHeightM`]),
          ...(link[label].antennaEquipmentId === undefined ? [] : [`${label}.antennaEquipmentId`]),
        ]),
      ];
      return {
        externalKey: link.id,
        name: link.name,
        endpointSiteIds: [link.endpointA.siteId, link.endpointB.siteId] as const,
        resolvedInputs,
        unresolvedInputs: link.unresolvedInputs ?? [],
        issues: [],
      };
    } catch (error) {
      return {
        externalKey: record.externalKey,
        name: record.name,
        resolvedInputs: [],
        unresolvedInputs: [],
        issues: [error instanceof Error ? error.message : "Link cannot be applied"],
      };
    }
  });
}

export function importApplicationIssues(
  preview: ImportPreview,
  state: ProjectState,
  scenarioRef: string,
  application: ImportApplication | undefined,
  collisionPolicy: ImportCollisionPolicy,
): string[] {
  try {
    importCommands(
      preview,
      state,
      scenarioRef,
      application,
      collisionPolicy,
      "preview",
      state.project.updatedAt,
    );
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : "Import cannot be applied"];
  }
}
