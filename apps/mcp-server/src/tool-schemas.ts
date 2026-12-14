import { MAX_IMPORT_SOURCE_BYTES } from "@ayrical-rf/import-core";
import { z } from "zod/v4";

export const identifier = z.string().trim().min(1).max(256);
export const scenarioCreateSchema = z
  .object({
    id: identifier,
    name: z.string().trim().min(1).max(512),
    description: z.string().max(50_000).optional(),
  })
  .strict();
export const namedRevisionInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2_000).optional(),
    scenarioId: identifier.optional(),
  })
  .strict();
export const scenarioRevisionRestoreInputSchema = z
  .object({
    revision_id: identifier,
    source_scenario_id: identifier.optional(),
    target: scenarioCreateSchema,
  })
  .strict();
export const packageContent = z
  .string()
  .min(1)
  .max(10 * 1024 * 1024)
  .refine((value) => value.trim().length > 0, "package content must not be blank");
export const externalImportContent = z
  .string()
  .min(1)
  .max(14 * 1024 * 1024)
  .describe(
    `Inline import source content. The transport string is limited to 14,680,064 characters; after UTF-8 or base64 decoding, the source must not exceed 10 MiB (${MAX_IMPORT_SOURCE_BYTES} bytes) or validation fails with SOURCE_TOO_LARGE.`,
  );
export const externalImportSource = z.discriminatedUnion("encoding", [
  z
    .object({
      encoding: z.literal("utf8"),
      content: externalImportContent,
      file_name: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      encoding: z.literal("base64"),
      content: externalImportContent,
      file_name: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
]);
export const formatSchema = z.enum(["csv", "geojson", "kml", "kmz", "lpp"]);
export const sourceField = z.string().trim().min(1).max(512);
export const siteMappingSchema = z
  .object({
    kind: z.literal("site"),
    externalKey: sourceField.optional(),
    name: sourceField,
    latitude: sourceField.optional(),
    longitude: sourceField.optional(),
    address: sourceField.optional(),
    description: sourceField.optional(),
  })
  .strict();
export const deviceMappingSchema = z
  .object({
    kind: z.literal("device"),
    externalKey: sourceField.optional(),
    name: sourceField,
    siteExternalKey: sourceField.optional(),
    vendor: sourceField.optional(),
    model: sourceField.optional(),
    serialNumber: sourceField.optional(),
  })
  .strict();
export const ipMappingSchema = z
  .object({
    kind: z.literal("ip"),
    externalKey: sourceField.optional(),
    address: sourceField,
    prefixLength: sourceField.optional(),
    deviceExternalKey: sourceField.optional(),
    interfaceName: sourceField.optional(),
  })
  .strict();
/**
 * Link records come only from KML/KMZ and LPP migration, whose geometry and endpoint identity are
 * structural rather than column-addressable, so the mapping names the source field and nothing
 * more. Column-mapped formats reject this kind.
 */
export const linkMappingSchema = z
  .object({
    kind: z.literal("link"),
    name: sourceField,
  })
  .strict();
export const importMappingSchema = z.discriminatedUnion("kind", [
  siteMappingSchema,
  deviceMappingSchema,
  ipMappingSchema,
  linkMappingSchema,
]);
const relationshipIds = z
  .record(identifier, identifier)
  .refine((value) => Object.keys(value).length <= 10_000, "relationship map exceeds 10000 entries");
export const importExclusionsSchema = z
  .array(
    z
      .object({
        /** Zero-based data-row identity from diagnostics[].recordIndex / records[].sourceRecordIndex. */
        recordIndex: z.number().int().nonnegative(),
      })
      .strict(),
  )
  .max(100_000);
export const importApplicationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("site"), exclusions: importExclusionsSchema.optional() }).strict(),
  z
    .object({
      kind: z.literal("device"),
      role: z.enum(["radio", "router", "switch", "firewall", "server", "power", "other"]),
      parentIds: relationshipIds.optional(),
      exclusions: importExclusionsSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ip"),
      role: z.enum(["primary", "secondary", "management", "loopback", "other"]),
      parentIds: relationshipIds.optional(),
      createMissingInterfaceAs: z
        .enum(["ethernet", "fiber", "wireless", "loopback", "tunnel", "other"])
        .optional(),
      exclusions: importExclusionsSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("link"),
      linkKind: z.enum(["ptp", "pmp", "mesh", "licensed-microwave", "unlicensed"]),
      parentIds: relationshipIds.optional(),
      // Binds a verbatim vendor equipment token to a project equipment record. Without it the
      // reference is persisted as explicitly unresolved; it is never matched by name.
      equipmentIds: relationshipIds.optional(),
      exclusions: importExclusionsSchema.optional(),
    })
    .strict(),
]);
export const writeEnvelope = {
  expected_revision: z.number().int().nonnegative(),
  idempotency_key: z.string().trim().min(1).max(256),
  reason: z.string().trim().min(1).max(2_000),
};

const datasetCoordinate = z
  .object({ latitude: z.number().finite(), longitude: z.number().finite() })
  .strict();

/** Fixed-endpoint EPQS acquisition; no target, path, URL, or write envelope is caller supplied. */
export const acquireTerrainProfileInputSchema = z
  .object({
    from_site_id: identifier.optional(),
    to_site_id: identifier.optional(),
    from: datasetCoordinate.optional(),
    to: datasetCoordinate.optional(),
    link_id: identifier.optional(),
    target_spacing_m: z.number().finite().optional(),
    max_samples: z.number().int().optional(),
  })
  .strict();

/** Fixed TNMAccess discovery; the provider endpoint is not part of the public input. */
export const discoverDatasetsInputSchema = z
  .object({
    minimumLongitude: z.number().finite(),
    minimumLatitude: z.number().finite(),
    maximumLongitude: z.number().finite(),
    maximumLatitude: z.number().finite(),
    dataset: z.enum(["1-arc-second", "1/3-arc-second"]),
    maximumResults: z.number().int().min(1).max(100).optional(),
  })
  .strict();

/**
 * Cache operations resolve only a sourceId previously returned by discover_datasets in this
 * server session. In particular, they do not accept the product's downloadUrl or any equivalent
 * caller-controlled network target.
 */
export const datasetSourceInputSchema = z.object({ sourceId: identifier }).strict();
export const downloadDatasetInputSchema = z
  .object({
    sourceId: identifier,
    quota_bytes: z.number().int().positive().optional(),
    expected_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
  })
  .strict();

export const catalogSourceSchema = z
  .object({
    id: identifier,
    type: z.enum([
      "datasheet",
      "manufacturer-documentation",
      "measurement",
      "placeholder",
      "regulatory-filing",
      "user-provided",
    ]),
    title: z.string().trim().min(1).max(2_048),
    documentRevision: z.string().max(512).optional(),
    pageOrSection: z.string().max(512).optional(),
    uri: z.string().max(4_096).optional(),
    accessedAt: z.string().max(128).optional(),
    checksumSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    notes: z.string().max(10_000).optional(),
  })
  .strict();
export const equipmentKindSchema = z.enum([
  "radio",
  "antenna",
  "router",
  "switch",
  "power",
  "other",
]);
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
const MAX_SPECIFICATIONS_BYTES = 2 * 1024 * 1024;
const MAX_SPECIFICATIONS_DEPTH = 32;
const MAX_SPECIFICATIONS_NODES = 20_000;
const equipmentSpecificationsSchema = z
  .record(z.string().max(512), z.unknown())
  .superRefine((value, context) => {
    const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
    let nodes = 0;
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      nodes += 1;
      if (nodes > MAX_SPECIFICATIONS_NODES) {
        context.addIssue({
          code: "custom",
          message: `specifications exceed ${MAX_SPECIFICATIONS_NODES} JSON nodes`,
        });
        return;
      }
      if (current.depth > MAX_SPECIFICATIONS_DEPTH) {
        context.addIssue({
          code: "custom",
          message: `specifications exceed JSON depth ${MAX_SPECIFICATIONS_DEPTH}`,
        });
        return;
      }
      if (current.value === null || ["boolean", "string"].includes(typeof current.value)) continue;
      if (typeof current.value === "number") {
        if (!Number.isFinite(current.value)) {
          context.addIssue({ code: "custom", message: "specifications contain a non-JSON number" });
          return;
        }
        continue;
      }
      if (typeof current.value !== "object") {
        context.addIssue({ code: "custom", message: "specifications contain a non-JSON value" });
        return;
      }
      const nested = Array.isArray(current.value)
        ? current.value
        : Object.values(current.value as Record<string, unknown>);
      for (const child of nested) stack.push({ value: child, depth: current.depth + 1 });
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch {
      context.addIssue({ code: "custom", message: "specifications must be acyclic JSON" });
      return;
    }
    if (Buffer.byteLength(serialized, "utf8") > MAX_SPECIFICATIONS_BYTES) {
      context.addIssue({
        code: "custom",
        message: `specifications exceed ${MAX_SPECIFICATIONS_BYTES} encoded bytes`,
      });
    }
  }) as z.ZodType<Record<string, JsonValue>>;
export const equipmentConfigurationSchema = z
  .object({
    productId: z.string().max(512),
    regulatoryVariantId: z.string().max(512).optional(),
    centerFrequencyHz: z.number().finite().optional(),
    channelWidthHz: z.number().finite().optional(),
    topology: z.enum(["1+0", "1+1-hsb", "2+0", "2+0-xpic", "mesh"]).optional(),
    antennaSelection: z.enum(["integrated", "external"]).optional(),
    antennaRecordId: z.string().max(512).optional(),
    powerOption: z.string().max(512).optional(),
    mountingOption: z.string().max(512).optional(),
    capacityLicenseMbps: z.number().finite().optional(),
  })
  .strict();
export const equipmentDraftSchema = z
  .object({
    id: identifier,
    manufacturer: z.string().trim().min(1).max(512),
    model: z.string().trim().min(1).max(512),
    kind: equipmentKindSchema,
    sources: z.array(catalogSourceSchema).min(1).max(100),
    specifications: equipmentSpecificationsSchema.optional(),
    configuration: equipmentConfigurationSchema.optional(),
  })
  .strict();
export const equipmentPatchSchema = equipmentDraftSchema
  .omit({ id: true })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");
export const antennaPatternInput = {
  format: z.enum(["csv", "json"]),
  content: z.string().min(1).max(5_000_000),
  angle_unit: z.enum(["degrees", "radians"]),
  value_unit: z.literal("dB"),
  value_convention: z.enum(["attenuation", "relative-gain"]),
};
export const radioSelectionInput = {
  region_code: z.literal("US"),
  center_frequency_hz: z.number().finite().positive().optional(),
  channel_width_hz: z.number().finite().positive().optional(),
  minimum_capacity_mbps: z.number().finite().nonnegative().optional(),
  topology: z.enum(["1+0", "1+1-hsb", "2+0", "2+0-xpic", "mesh"]).optional(),
  licensing: z.enum(["licensed", "unlicensed", "any"]).optional(),
};
export const reportInput = {
  generated_at: z.iso.datetime({ offset: true }),
  scenario_ref: identifier.optional(),
  security_profile: z.enum(["customer", "internal"]).default("customer"),
};
export const reportWithCsvInput = {
  ...reportInput,
  include_csv: z.boolean().optional(),
};
export const bomReportInput = {
  ...reportWithCsvInput,
  include_procurement_csv: z.boolean().optional(),
};
export const calculationProvenanceSchema = z
  .object({
    source_id: identifier,
    source_type: z.enum([
      "catalog",
      "derived",
      "import",
      "manual",
      "measurement",
      "remote-dataset",
    ]),
    name: z.string().trim().min(1).max(2_048),
    version: z.string().trim().min(1).max(512).optional(),
    uri: z.string().trim().min(1).max(4_096).optional(),
    retrieved_at: z.string().trim().min(1).max(128).optional(),
    license: z.string().trim().min(1).max(2_048).optional(),
    checksum: z.string().trim().min(1).max(512).optional(),
    resolution_m: z.number().positive().max(1_000_000).optional(),
    notes: z.string().trim().min(1).max(10_000).optional(),
  })
  .strict();
export const capacityInputSchema = z
  .object({
    linkId: identifier,
    engineeredCapacityMbps: z.number().positive().max(1_000_000_000),
    requiredCapacityMbps: z.number().nonnegative().max(1_000_000_000),
    observedPeakMbps: z.number().nonnegative().max(1_000_000_000).optional(),
    source: z.string().trim().min(1).max(2_048),
    confidence: z.number().min(0).max(1).optional(),
  })
  .strict();

export const locationSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    altitudeM: z.number().finite().min(-100_000).max(100_000).optional(),
  })
  .strict();

export const siteCreateSchema = z
  .object({
    id: identifier,
    scenarioId: identifier.optional(),
    name: z.string().trim().min(1).max(512),
    location: locationSchema,
    structureType: z.enum(["building", "tower", "pole", "vehicle", "portable", "other"]).optional(),
    structureHeightM: z.number().nonnegative().max(100_000).optional(),
    groundElevationM: z.number().finite().min(-100_000).max(100_000).optional(),
    address: z.string().max(2_048).optional(),
    notes: z.string().max(50_000).optional(),
    tags: z.array(z.string().max(256)).max(1_000).default([]),
  })
  .strict();

const parsedSitePatchSchema = z
  .object({
    scenarioId: identifier.optional(),
    name: z.string().trim().min(1).max(512).optional(),
    location: locationSchema.optional(),
    structureType: z
      .enum(["building", "tower", "pole", "vehicle", "portable", "other"])
      .nullable()
      .optional(),
    structureHeightM: z.number().nonnegative().max(100_000).nullable().optional(),
    groundElevationM: z.number().finite().min(-100_000).max(100_000).nullable().optional(),
    address: z.string().max(2_048).nullable().optional(),
    notes: z.string().max(50_000).nullable().optional(),
    tags: z.array(z.string().max(256)).max(1_000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");
export const sitePatchSchema = z.preprocess((value) => {
  if (typeof value === "object" && value !== null && Object.hasOwn(value, "__proto__")) {
    return { ...(value as Record<string, unknown>), ["__proto__"]: true };
  }
  return value;
}, parsedSitePatchSchema);

export const deviceRoleSchema = z.enum([
  "radio",
  "router",
  "switch",
  "firewall",
  "server",
  "power",
  "other",
]);
export const deviceCreateSchema = z
  .object({
    id: identifier,
    scenarioId: identifier,
    siteId: identifier,
    name: z.string().trim().min(1).max(512),
    role: deviceRoleSchema,
    equipmentId: identifier.optional(),
    serialNumber: z.string().max(512).optional(),
    assetTag: z.string().max(512).optional(),
    firmwareVersion: z.string().max(512).optional(),
    notes: z.string().max(50_000).optional(),
  })
  .strict();
export const devicePatchSchema = deviceCreateSchema
  .omit({ id: true })
  .extend({
    equipmentId: identifier.nullable().optional(),
    serialNumber: z.string().max(512).nullable().optional(),
    assetTag: z.string().max(512).nullable().optional(),
    firmwareVersion: z.string().max(512).nullable().optional(),
    notes: z.string().max(50_000).nullable().optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

export const interfaceKindSchema = z.enum([
  "ethernet",
  "fiber",
  "wireless",
  "loopback",
  "tunnel",
  "other",
]);
export const macAddressSchema = z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/iu);
export const vlanIdsSchema = z.array(z.number().int().min(1).max(4094)).max(4094);
export const interfaceCreateSchema = z
  .object({
    id: identifier,
    deviceId: identifier,
    name: z.string().trim().min(1).max(512),
    kind: interfaceKindSchema,
    macAddress: macAddressSchema.optional(),
    mtu: z.number().int().min(576).max(65_535).optional(),
    vlanIds: vlanIdsSchema.default([]),
  })
  .strict();
export const interfacePatchSchema = interfaceCreateSchema
  .omit({ id: true })
  .extend({
    macAddress: macAddressSchema.nullable().optional(),
    mtu: z.number().int().min(576).max(65_535).nullable().optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

export const ipPrefixCreateSchema = z
  .object({
    id: identifier,
    scenarioId: identifier,
    cidr: z.string().trim().min(3).max(256),
    name: z.string().max(512).optional(),
    vrf: z.string().max(512).optional(),
    vlanId: z.number().int().min(1).max(4094).optional(),
  })
  .strict();
export const ipPrefixPatchSchema = ipPrefixCreateSchema
  .omit({ id: true })
  .extend({
    name: z.string().max(512).nullable().optional(),
    vrf: z.string().max(512).nullable().optional(),
    vlanId: z.number().int().min(1).max(4094).nullable().optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

export const ipRoleSchema = z.enum(["primary", "secondary", "management", "loopback", "other"]);
export const ipAddressCreateSchema = z
  .object({
    id: identifier,
    address: z.string().trim().min(2).max(256),
    interfaceId: identifier,
    prefixId: identifier.optional(),
    role: ipRoleSchema,
  })
  .strict();
export const ipAddressPatchSchema = ipAddressCreateSchema
  .omit({ id: true })
  .extend({ prefixId: identifier.nullable().optional() })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

export const rfEndpointSchema = z
  .object({
    siteId: identifier,
    deviceId: identifier.optional(),
    interfaceId: identifier.optional(),
    antennaEquipmentId: identifier.optional(),
    antennaHeightM: z.number().nonnegative().max(100_000),
    azimuthDeg: z.number().min(0).max(360).optional(),
    mechanicalTiltDeg: z.number().min(-90).max(90).optional(),
  })
  .strict();
export const lifecycleSchema = z.enum([
  "proposed",
  "quoted",
  "approved",
  "installed",
  "live",
  "retired",
]);
export const rfLinkCreateSchema = z
  .object({
    id: identifier,
    scenarioId: identifier,
    name: z.string().trim().min(1).max(512),
    kind: z.enum(["ptp", "pmp", "mesh", "licensed-microwave", "unlicensed"]),
    endpointA: rfEndpointSchema,
    endpointB: rfEndpointSchema,
    frequencyMHz: z.number().min(1).max(1_000_000),
    channelWidthMHz: z.number().min(0.001).max(1_000_000),
    txPowerDbm: z.number().min(-200).max(200).optional(),
    polarization: z.enum(["horizontal", "vertical", "dual", "circular"]).optional(),
    targetAvailabilityPercent: z.number().min(0).max(100).optional(),
    state: lifecycleSchema,
  })
  .strict();
export const rfLinkPatchSchema = rfLinkCreateSchema
  .omit({ id: true })
  .extend({
    txPowerDbm: z.number().min(-200).max(200).nullable().optional(),
    polarization: z.enum(["horizontal", "vertical", "dual", "circular"]).nullable().optional(),
    targetAvailabilityPercent: z.number().min(0).max(100).nullable().optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

const rfRadioDesignSchema = z
  .object({
    deviceId: identifier.optional(),
    equipmentId: identifier.optional(),
    txPowerDbm: z.number().min(-200).max(200).optional(),
    receiverThresholdDbm: z.number().min(-300).max(100).optional(),
    noiseFigureDb: z.number().nonnegative().max(100).optional(),
    modulation: z.string().max(512).optional(),
    dataRateMbps: z.number().nonnegative().max(1_000_000_000).optional(),
  })
  .strict();
const rfAntennaDesignSchema = z
  .object({
    equipmentId: identifier.optional(),
    gainDbi: z.number().min(-100).max(100).optional(),
    heightAglM: z.number().nonnegative().max(100_000).optional(),
    azimuthDeg: z.number().min(0).max(360).optional(),
    mechanicalTiltDeg: z.number().min(-90).max(90).optional(),
    polarization: z.enum(["horizontal", "vertical", "dual", "circular"]).optional(),
  })
  .strict();
const rfEndpointChainDesignSchema = z
  .object({
    radio: rfRadioDesignSchema,
    antenna: rfAntennaDesignSchema,
    feederLossDb: z.number().nonnegative().max(1_000).optional(),
    connectorLossDb: z.number().nonnegative().max(1_000).optional(),
    miscellaneousLossDb: z.number().nonnegative().max(1_000).optional(),
  })
  .strict();
const rfTerrainDesignSchema = z
  .object({
    status: z.enum(["available", "partial", "missing"]),
    referenceId: identifier.optional(),
    horizontalDatum: z.string().max(256).optional(),
    verticalDatum: z.string().max(256).optional(),
    sampleSpacingM: z.number().nonnegative().max(1_000_000).optional(),
    sampleCount: z.number().int().positive().max(10_000_000).optional(),
  })
  .strict();
const rfPathDesignSchema = z
  .object({
    frequencyMHz: z.number().min(1).max(1_000_000).optional(),
    channelWidthMHz: z.number().min(0.001).max(1_000_000).optional(),
    distanceKm: z.number().nonnegative().max(1_000_000).optional(),
    polarization: z.enum(["horizontal", "vertical", "dual", "circular"]).optional(),
    targetAvailabilityPercent: z.number().min(0).max(100).optional(),
    terrainProfile: rfTerrainDesignSchema.optional(),
  })
  .strict();
const rfMissingInputSchema = z
  .object({
    path: z.string().trim().min(1).max(1_024),
    reason: z.string().trim().min(1).max(10_000),
    requiredBy: z.array(z.string().trim().min(1).max(512)).min(1).max(100),
  })
  .strict();
const rfReferenceProvenanceSchema = z
  .object({
    method: z.enum(["manual", "import", "agent", "vendor", "derived"]),
    source: z.string().max(2_048).optional(),
    sourceRevision: z.string().max(512).optional(),
    confidence: z.number().min(0).max(1).optional(),
    notes: z.string().max(10_000).optional(),
  })
  .strict();
const rfDataReferenceSchema = z
  .object({
    id: identifier,
    kind: z.enum([
      "terrain",
      "surface",
      "clutter",
      "atmosphere",
      "catalog",
      "regulatory",
      "survey",
      "other",
    ]),
    source: z.string().trim().min(1).max(2_048),
    sourceRevision: z.string().max(512).optional(),
    retrievedAt: z.iso.datetime({ offset: true }).optional(),
    checksum: z.string().max(512).optional(),
    uri: z.string().max(4_096).optional(),
    coverage: z.enum(["full", "partial", "point", "unknown"]).optional(),
    provenance: rfReferenceProvenanceSchema,
  })
  .strict();
export const rfDesignCreateSchema = z
  .object({
    id: identifier,
    scenarioId: identifier,
    rfLinkId: identifier,
    name: z.string().trim().min(1).max(512),
    status: z.enum(["incomplete", "ready"]),
    endpointA: rfEndpointChainDesignSchema,
    endpointB: rfEndpointChainDesignSchema,
    path: rfPathDesignSchema,
    requestedModels: z.array(z.string().trim().min(1).max(512)).max(100),
    missingInputs: z.array(rfMissingInputSchema).max(1_000),
    references: z.array(rfDataReferenceSchema).max(1_000),
    notes: z.string().max(50_000).optional(),
  })
  .strict();
export const rfDesignPatchSchema = rfDesignCreateSchema
  .omit({ id: true, scenarioId: true, rfLinkId: true })
  .extend({
    status: z.enum(["incomplete", "ready", "superseded"]).optional(),
    supersededByDesignId: identifier.nullable().optional(),
    notes: z.string().max(50_000).nullable().optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

export const persistScalarLinkBudgetSchema = {
  calculation_id: identifier,
  design_id: identifier,
  transmit_power_dbm: z.number().min(-200).max(200).optional(),
  transmitter_cable_loss_db: z.number().nonnegative().max(1_000).optional(),
  transmitter_miscellaneous_loss_db: z.number().nonnegative().max(1_000).optional(),
  transmitter_antenna_gain_dbi: z.number().min(-1_000).max(1_000).optional(),
  path_loss_db: z.number().nonnegative().max(10_000).optional(),
  receiver_antenna_gain_dbi: z.number().min(-1_000).max(1_000).optional(),
  receiver_cable_loss_db: z.number().nonnegative().max(1_000).optional(),
  receiver_miscellaneous_loss_db: z.number().nonnegative().max(1_000).optional(),
  receiver_sensitivity_dbm: z.number().min(-1_000).max(1_000).optional(),
  input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
};
