import {
  CATALOG_SCHEMA_VERSION,
  parseCatalogRecord,
  validateCatalogRecord,
} from "@ayrical-rf/catalog-core";
import type {
  Attachment,
  Device,
  EntityType,
  IpAddress,
  IpPrefix,
  NetworkInterface,
  ProjectEntity,
  ProjectEquipmentBinding,
  ProjectMetadata,
  ProjectState,
  Provenance,
  RfCalculationRecord,
  RfDataReference,
  RfDesignRecord,
  RfEndpointChainInput,
  RfLink,
  RfLinkUnresolvablePath,
  RfMissingInput,
  Scenario,
  Site,
} from "./domain.js";
import {
  isSupportedProjectSchemaVersion,
  MAX_SCENARIO_CLONE_COMMANDS,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  RF_LINK_UNRESOLVABLE_PATHS,
} from "./domain.js";
import { pmpDependencyFingerprint } from "./pmp-integrity.js";
import { assertPmpEvaluationRecord } from "./pmp-validation.js";
import { isSha256Checksum, rfDependencyFingerprint, sha256Checksum } from "./rf-integrity.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

export class ProjectValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[]) {
    super(message);
    this.name = "ProjectValidationError";
    this.issues = issues;
  }
}

type RecordValue = Record<string, unknown>;
type Validator<T> = (value: unknown, path: string, issues: ValidationIssue[]) => value is T;

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ENTITY_KEYS = {
  scenario: "scenarios",
  site: "sites",
  equipment: "equipment",
  device: "devices",
  interface: "interfaces",
  ipPrefix: "ipPrefixes",
  ipAddress: "ipAddresses",
  rfLink: "rfLinks",
  rfDesign: "rfDesigns",
  rfCalculation: "rfCalculations",
  attachment: "attachments",
  pmpEvaluation: "pmpEvaluations",
} as const satisfies Record<EntityType, keyof ProjectState>;

function issue(issues: ValidationIssue[], path: string, message: string): false {
  issues.push({ path, message });
  return false;
}

function objectAt(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  allowedKeys?: readonly string[],
): value is RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return issue(issues, path, "must be an object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return issue(issues, path, "must be a plain object");
  }
  const keys = Object.keys(value);
  for (const key of keys) {
    if (DANGEROUS_KEYS.has(key)) issue(issues, `${path}.${key}`, "unsafe key is not allowed");
    if (allowedKeys && !allowedKeys.includes(key)) issue(issues, `${path}.${key}`, "unknown field");
  }
  return true;
}

function stringAt(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  options: { optional?: boolean; max?: number; nonempty?: boolean } = {},
): boolean {
  if (value === undefined && options.optional) return true;
  if (typeof value !== "string") return issue(issues, path, "must be a string");
  if (options.nonempty !== false && value.trim().length === 0)
    return issue(issues, path, "must not be empty");
  if (value.length > (options.max ?? 10_000)) return issue(issues, path, "is too long");
  return true;
}

function numberAt(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  options: { optional?: boolean; min?: number; max?: number; integer?: boolean } = {},
): boolean {
  if (value === undefined && options.optional) return true;
  if (typeof value !== "number" || !Number.isFinite(value))
    return issue(issues, path, "must be a finite number");
  if (options.integer && !Number.isInteger(value)) return issue(issues, path, "must be an integer");
  if (options.min !== undefined && value < options.min)
    return issue(issues, path, `must be at least ${options.min}`);
  if (options.max !== undefined && value > options.max)
    return issue(issues, path, `must be at most ${options.max}`);
  return true;
}

function enumAt(
  value: unknown,
  values: readonly string[],
  path: string,
  issues: ValidationIssue[],
): boolean {
  return typeof value === "string" && values.includes(value)
    ? true
    : issue(issues, path, `must be one of: ${values.join(", ")}`);
}

/** Strict ISO-8601 extended date-time with a required UTC designator or numeric offset. */
export function isIsoDateTime(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    );
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const millisecond = Number((fraction ?? "0").padEnd(3, "0"));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    return false;
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone?.[0] === "-" ? -1 : 1;
    const offsetHours = Number(zone?.slice(1, 3));
    const offsetRemainderMinutes = Number(zone?.slice(4, 6));
    if (offsetHours > 23 || offsetRemainderMinutes > 59) return false;
    offsetMinutes = sign * (offsetHours * 60 + offsetRemainderMinutes);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const localRoundTrip = new Date(parsed + offsetMinutes * 60_000);
  return (
    localRoundTrip.getUTCFullYear() === year &&
    localRoundTrip.getUTCMonth() + 1 === month &&
    localRoundTrip.getUTCDate() === day &&
    localRoundTrip.getUTCHours() === hour &&
    localRoundTrip.getUTCMinutes() === minute &&
    localRoundTrip.getUTCSeconds() === second &&
    localRoundTrip.getUTCMilliseconds() === millisecond
  );
}

function isoDateAt(value: unknown, path: string, issues: ValidationIssue[]): boolean {
  if (!stringAt(value, path, issues, { max: 64 })) return false;
  return isIsoDateTime(value as string)
    ? true
    : issue(issues, path, "must be an ISO-8601 date-time");
}

function stringArrayAt(value: unknown, path: string, issues: ValidationIssue[]): boolean {
  if (!Array.isArray(value)) return issue(issues, path, "must be an array");
  if (value.length > 1_000) issue(issues, path, "has too many entries");
  value.forEach((item, index) => {
    stringAt(item, `${path}[${index}]`, issues, { max: 256 });
  });
  return true;
}

function validateProvenance(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is Provenance {
  if (
    !objectAt(value, path, issues, [
      "method",
      "actorId",
      "recordedAt",
      "source",
      "sourceRevision",
      "confidence",
      "notes",
    ])
  )
    return false;
  enumAt(
    value.method,
    ["manual", "import", "agent", "vendor", "derived"],
    `${path}.method`,
    issues,
  );
  stringAt(value.actorId, `${path}.actorId`, issues, { max: 256 });
  isoDateAt(value.recordedAt, `${path}.recordedAt`, issues);
  stringAt(value.source, `${path}.source`, issues, { optional: true, max: 2_048 });
  stringAt(value.sourceRevision, `${path}.sourceRevision`, issues, { optional: true, max: 256 });
  numberAt(value.confidence, `${path}.confidence`, issues, { optional: true, min: 0, max: 1 });
  stringAt(value.notes, `${path}.notes`, issues, { optional: true, max: 10_000 });
  return true;
}

const LIFECYCLE = ["proposed", "quoted", "approved", "installed", "live", "retired"] as const;

const validateProject: Validator<ProjectMetadata> = (
  value,
  path,
  issues,
): value is ProjectMetadata => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "name",
      "description",
      "lifecycleState",
      "createdAt",
      "updatedAt",
      "tags",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  stringAt(value.description, `${path}.description`, issues, { optional: true, max: 50_000 });
  enumAt(value.lifecycleState, LIFECYCLE, `${path}.lifecycleState`, issues);
  isoDateAt(value.createdAt, `${path}.createdAt`, issues);
  isoDateAt(value.updatedAt, `${path}.updatedAt`, issues);
  stringArrayAt(value.tags, `${path}.tags`, issues);
  return true;
};

const FORK_MANIFEST_COLLECTIONS = [
  "sites",
  "devices",
  "interfaces",
  "ipPrefixes",
  "ipAddresses",
  "rfLinks",
] as const;

/**
 * A fork manifest is recorded clone-to-source identity, not inheritance: it may never be larger
 * than the clone that produced it, and it must not name the scenario that carries it.
 */
function validateForkManifest(
  value: unknown,
  scenarioId: unknown,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!objectAt(value, path, issues, ["sourceScenarioId", ...FORK_MANIFEST_COLLECTIONS])) return;
  stringAt(value.sourceScenarioId, `${path}.sourceScenarioId`, issues, { max: 256 });
  if (typeof scenarioId === "string" && value.sourceScenarioId === scenarioId)
    issue(issues, `${path}.sourceScenarioId`, "cannot reference the scenario it describes");
  let entries = 0;
  for (const collection of FORK_MANIFEST_COLLECTIONS) {
    const mapping = value[collection];
    if (!objectAt(mapping, `${path}.${collection}`, issues)) continue;
    for (const [cloneId, sourceId] of Object.entries(mapping)) {
      entries += 1;
      stringAt(cloneId, `${path}.${collection} key '${cloneId}'`, issues, { max: 256 });
      stringAt(sourceId, `${path}.${collection}.${cloneId}`, issues, { max: 256 });
    }
  }
  if (entries > MAX_SCENARIO_CLONE_COMMANDS)
    issue(
      issues,
      path,
      `has ${entries} entries; a materialized clone is limited to ${MAX_SCENARIO_CLONE_COMMANDS}`,
    );
}

const validateScenario: Validator<Scenario> = (value, path, issues): value is Scenario => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "name",
      "description",
      "baseScenarioId",
      "forkManifest",
      "state",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  stringAt(value.description, `${path}.description`, issues, { optional: true, max: 50_000 });
  stringAt(value.baseScenarioId, `${path}.baseScenarioId`, issues, { optional: true, max: 256 });
  if (value.forkManifest !== undefined)
    validateForkManifest(value.forkManifest, value.id, `${path}.forkManifest`, issues);
  enumAt(value.state, ["draft", "in-review", "approved", "archived"], `${path}.state`, issues);
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

const validateSite: Validator<Site> = (value, path, issues): value is Site => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "scenarioId",
      "name",
      "location",
      "structureType",
      "structureHeightM",
      "groundElevationM",
      "address",
      "regulatory",
      "notes",
      "tags",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  if (
    objectAt(value.location, `${path}.location`, issues, ["latitude", "longitude", "altitudeM"])
  ) {
    numberAt(value.location.latitude, `${path}.location.latitude`, issues, { min: -90, max: 90 });
    numberAt(value.location.longitude, `${path}.location.longitude`, issues, {
      min: -180,
      max: 180,
    });
    numberAt(value.location.altitudeM, `${path}.location.altitudeM`, issues, { optional: true });
  }
  if (value.structureType !== undefined)
    enumAt(
      value.structureType,
      ["building", "tower", "pole", "vehicle", "portable", "other"],
      `${path}.structureType`,
      issues,
    );
  numberAt(value.structureHeightM, `${path}.structureHeightM`, issues, { optional: true, min: 0 });
  numberAt(value.groundElevationM, `${path}.groundElevationM`, issues, { optional: true });
  stringAt(value.address, `${path}.address`, issues, { optional: true, max: 2_048 });
  if (
    value.regulatory !== undefined &&
    objectAt(value.regulatory, `${path}.regulatory`, issues, [
      "asrRegistrationNumber",
      "fccCallSigns",
    ])
  ) {
    stringAt(
      value.regulatory.asrRegistrationNumber,
      `${path}.regulatory.asrRegistrationNumber`,
      issues,
      { optional: true, max: 64 },
    );
    stringArrayAt(value.regulatory.fccCallSigns, `${path}.regulatory.fccCallSigns`, issues);
  }
  stringAt(value.notes, `${path}.notes`, issues, { optional: true, max: 50_000 });
  stringArrayAt(value.tags, `${path}.tags`, issues);
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

const validateAttachment: Validator<Attachment> = (value, path, issues): value is Attachment => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "scenarioId",
      "target",
      "kind",
      "filename",
      "mediaType",
      "byteSize",
      "sha256",
      "effectiveAt",
      "title",
      "notes",
      "tags",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { optional: true, max: 256 });
  if (objectAt(value.target, `${path}.target`, issues, ["entityType", "entityId"])) {
    enumAt(
      value.target.entityType,
      ["site", "rfLink", "device", "project"],
      `${path}.target.entityType`,
      issues,
    );
    stringAt(value.target.entityId, `${path}.target.entityId`, issues, {
      optional: true,
      max: 256,
    });
    if (value.target.entityType === "project" && value.target.entityId !== undefined)
      issue(issues, `${path}.target.entityId`, "must be omitted for a project attachment");
    if (value.target.entityType !== "project" && value.target.entityId === undefined)
      issue(issues, `${path}.target.entityId`, "is required for an entity attachment");
  }
  enumAt(
    value.kind,
    ["fcc-asr", "fcc-uls", "structure-inspection", "photo", "survey", "drawing", "other"],
    `${path}.kind`,
    issues,
  );
  stringAt(value.filename, `${path}.filename`, issues, { max: 1_024 });
  stringAt(value.mediaType, `${path}.mediaType`, issues, { max: 256 });
  numberAt(value.byteSize, `${path}.byteSize`, issues, { min: 0, integer: true });
  if (
    !stringAt(value.sha256, `${path}.sha256`, issues, { max: 64 }) ||
    !/^[a-f0-9]{64}$/u.test(value.sha256 as string)
  )
    issue(issues, `${path}.sha256`, "must be a lowercase SHA-256 digest");
  if (value.effectiveAt !== undefined) isoDateAt(value.effectiveAt, `${path}.effectiveAt`, issues);
  stringAt(value.title, `${path}.title`, issues, { optional: true, max: 1_024 });
  stringAt(value.notes, `${path}.notes`, issues, { optional: true, max: 50_000 });
  stringArrayAt(value.tags, `${path}.tags`, issues);
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

function jsonValueAt(value: unknown, path: string, issues: ValidationIssue[], depth = 0): boolean {
  if (depth > 20) return issue(issues, path, "JSON value is nested too deeply");
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number")
    return Number.isFinite(value) ? true : issue(issues, path, "number must be finite");
  if (Array.isArray(value)) {
    if (value.length > 10_000) issue(issues, path, "array is too large");
    value.forEach((item, index) => {
      jsonValueAt(item, `${path}[${index}]`, issues, depth + 1);
    });
    return true;
  }
  if (!objectAt(value, path, issues)) return false;
  if (Object.keys(value).length > 10_000) issue(issues, path, "object has too many fields");
  for (const [key, item] of Object.entries(value))
    jsonValueAt(item, `${path}.${key}`, issues, depth + 1);
  return true;
}

const validateEquipment: Validator<ProjectEquipmentBinding> = (
  value,
  path,
  issues,
): value is ProjectEquipmentBinding => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "catalogPin",
      "catalogSnapshot",
      "configuration",
      "displayName",
      "overrides",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.displayName, `${path}.displayName`, issues, { max: 1_024 });
  const pin = value.catalogPin;
  let decodedPin: RecordValue | undefined;
  if (
    objectAt(pin, `${path}.catalogPin`, issues, [
      "schemaVersion",
      "recordType",
      "recordId",
      "revision",
    ])
  ) {
    decodedPin = pin;
    if (pin.schemaVersion !== CATALOG_SCHEMA_VERSION)
      issue(issues, `${path}.catalogPin.schemaVersion`, "uses an unsupported catalog schema");
    enumAt(pin.recordType, ["product", "antenna"], `${path}.catalogPin.recordType`, issues);
    stringAt(pin.recordId, `${path}.catalogPin.recordId`, issues, { max: 512 });
    numberAt(pin.revision, `${path}.catalogPin.revision`, issues, {
      integer: true,
      min: 1,
    });
  }
  if (value.catalogSnapshot !== undefined) {
    try {
      const snapshot = parseCatalogRecord(value.catalogSnapshot);
      const validation = validateCatalogRecord(snapshot);
      for (const diagnostic of validation.diagnostics)
        if (diagnostic.severity === "error")
          issue(
            issues,
            `${path}.catalogSnapshot${diagnostic.field ? `.${diagnostic.field}` : ""}`,
            diagnostic.message,
          );
      if (snapshot.recordType !== "product" && snapshot.recordType !== "antenna")
        issue(issues, `${path}.catalogSnapshot.recordType`, "must identify equipment");
      else if (
        decodedPin !== undefined &&
        (snapshot.schemaVersion !== decodedPin.schemaVersion ||
          snapshot.recordType !== decodedPin.recordType ||
          snapshot.id !== decodedPin.recordId ||
          snapshot.revision !== decodedPin.revision)
      )
        issue(issues, `${path}.catalogSnapshot`, "does not match the exact catalog pin");
    } catch (error) {
      issue(
        issues,
        `${path}.catalogSnapshot`,
        error instanceof Error ? error.message : "must be a valid catalog record",
      );
    }
  }
  if (
    value.configuration !== undefined &&
    objectAt(value.configuration, `${path}.configuration`, issues, [
      "productId",
      "regulatoryVariantId",
      "centerFrequencyHz",
      "channelWidthHz",
      "topology",
      "antennaSelection",
      "antennaRecordId",
      "powerOption",
      "mountingOption",
      "capacityLicenseMbps",
    ])
  ) {
    stringAt(value.configuration.productId, `${path}.configuration.productId`, issues, {
      max: 512,
    });
    stringAt(
      value.configuration.regulatoryVariantId,
      `${path}.configuration.regulatoryVariantId`,
      issues,
      { optional: true, max: 512 },
    );
    numberAt(
      value.configuration.centerFrequencyHz,
      `${path}.configuration.centerFrequencyHz`,
      issues,
      { optional: true },
    );
    numberAt(value.configuration.channelWidthHz, `${path}.configuration.channelWidthHz`, issues, {
      optional: true,
    });
    if (value.configuration.topology !== undefined)
      enumAt(
        value.configuration.topology,
        ["1+0", "1+1-hsb", "2+0", "2+0-xpic", "mesh"],
        `${path}.configuration.topology`,
        issues,
      );
    if (value.configuration.antennaSelection !== undefined)
      enumAt(
        value.configuration.antennaSelection,
        ["integrated", "external"],
        `${path}.configuration.antennaSelection`,
        issues,
      );
    stringAt(value.configuration.antennaRecordId, `${path}.configuration.antennaRecordId`, issues, {
      optional: true,
      max: 512,
    });
    stringAt(value.configuration.powerOption, `${path}.configuration.powerOption`, issues, {
      optional: true,
      max: 512,
    });
    stringAt(value.configuration.mountingOption, `${path}.configuration.mountingOption`, issues, {
      optional: true,
      max: 512,
    });
    numberAt(
      value.configuration.capacityLicenseMbps,
      `${path}.configuration.capacityLicenseMbps`,
      issues,
      { optional: true },
    );
    if (
      decodedPin?.recordType === "product" &&
      typeof value.configuration.productId === "string" &&
      value.configuration.productId !== decodedPin.recordId
    )
      issue(
        issues,
        `${path}.configuration.productId`,
        "must match the product catalog pin recordId",
      );
  }
  if (value.overrides !== undefined) {
    if (
      objectAt(value.overrides, `${path}.overrides`, issues, ["fields", "reason", "provenance"])
    ) {
      jsonValueAt(value.overrides.fields, `${path}.overrides.fields`, issues);
      stringAt(value.overrides.reason, `${path}.overrides.reason`, issues, { max: 10_000 });
      validateProvenance(value.overrides.provenance, `${path}.overrides.provenance`, issues);
    }
  }
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

const validateDevice: Validator<Device> = (value, path, issues): value is Device => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "scenarioId",
      "siteId",
      "name",
      "role",
      "equipmentId",
      "serialNumber",
      "assetTag",
      "firmwareVersion",
      "notes",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  stringAt(value.siteId, `${path}.siteId`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  enumAt(
    value.role,
    ["radio", "router", "switch", "firewall", "server", "power", "other"],
    `${path}.role`,
    issues,
  );
  for (const key of [
    "equipmentId",
    "serialNumber",
    "assetTag",
    "firmwareVersion",
    "notes",
  ] as const)
    stringAt(value[key], `${path}.${key}`, issues, {
      optional: true,
      max: key === "notes" ? 50_000 : 512,
    });
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

const validateInterface: Validator<NetworkInterface> = (
  value,
  path,
  issues,
): value is NetworkInterface => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "deviceId",
      "name",
      "kind",
      "macAddress",
      "mtu",
      "vlanIds",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.deviceId, `${path}.deviceId`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  enumAt(
    value.kind,
    ["ethernet", "fiber", "wireless", "loopback", "tunnel", "other"],
    `${path}.kind`,
    issues,
  );
  if (value.macAddress !== undefined) {
    if (
      typeof value.macAddress !== "string" ||
      !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value.macAddress)
    )
      issue(issues, `${path}.macAddress`, "must be a colon-delimited MAC address");
  }
  numberAt(value.mtu, `${path}.mtu`, issues, {
    optional: true,
    integer: true,
    min: 576,
    max: 65_535,
  });
  if (!Array.isArray(value.vlanIds)) issue(issues, `${path}.vlanIds`, "must be an array");
  else
    value.vlanIds.forEach((vlan, index) => {
      numberAt(vlan, `${path}.vlanIds[${index}]`, issues, {
        integer: true,
        min: 1,
        max: 4094,
      });
    });
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

function parseIpv4(value: string): number[] | undefined {
  const parts = value.split(".");
  if (parts.length !== 4) return undefined;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return undefined;
    const byte = Number(part);
    if (byte > 255 || String(byte) !== part) return undefined;
    bytes.push(byte);
  }
  return bytes;
}

function parseIpv6(value: string): number[] | undefined {
  if (!value.includes(":") || !/^[0-9a-f:.]+$/iu.test(value)) return undefined;
  if (value.indexOf("::") !== value.lastIndexOf("::")) return undefined;
  let candidate = value;
  if (candidate.includes(".")) {
    const lastColon = candidate.lastIndexOf(":");
    if (lastColon < 0) return undefined;
    const ipv4Bytes = parseIpv4(candidate.slice(lastColon + 1));
    if (!ipv4Bytes) return undefined;
    const high = ((ipv4Bytes[0] ?? 0) << 8) | (ipv4Bytes[1] ?? 0);
    const low = ((ipv4Bytes[2] ?? 0) << 8) | (ipv4Bytes[3] ?? 0);
    candidate = `${candidate.slice(0, lastColon)}:${high.toString(16)}:${low.toString(16)}`;
  }
  const compressed = candidate.includes("::");
  const [left = "", right = ""] = compressed ? candidate.split("::") : [candidate, ""];
  const leftGroups = left === "" ? [] : left.split(":");
  const rightGroups = right === "" ? [] : right.split(":");
  const explicitGroups = [...leftGroups, ...rightGroups];
  if (!explicitGroups.every((group) => /^[0-9a-f]{1,4}$/iu.test(group))) return undefined;
  if (compressed ? explicitGroups.length >= 8 : leftGroups.length !== 8) return undefined;
  const zeroGroups = compressed ? 8 - explicitGroups.length : 0;
  return [
    ...leftGroups.map((group) => Number.parseInt(group, 16)),
    ...Array.from({ length: zeroGroups }, () => 0),
    ...rightGroups.map((group) => Number.parseInt(group, 16)),
  ];
}

function ipBytes(value: string): number[] | undefined {
  const ipv4 = parseIpv4(value);
  if (ipv4) return ipv4;
  const groups = parseIpv6(value);
  if (!groups) return undefined;
  return groups.flatMap((group) => [group >> 8, group & 0xff]);
}

export function isIpAddress(value: string): boolean {
  return ipBytes(value) !== undefined;
}

function isCidr(value: string): boolean {
  const separator = value.lastIndexOf("/");
  if (separator <= 0) return false;
  const address = value.slice(0, separator);
  const prefixText = value.slice(separator + 1);
  if (!/^\d{1,3}$/u.test(prefixText)) return false;
  const bytes = ipBytes(address);
  if (!bytes) return false;
  const prefix = Number(prefixText);
  const bitLength = bytes.length * 8;
  if (prefix < 0 || prefix > bitLength) return false;
  const wholeBytes = Math.floor(prefix / 8);
  const remainingBits = prefix % 8;
  if (remainingBits > 0) {
    const hostMask = (1 << (8 - remainingBits)) - 1;
    if (((bytes[wholeBytes] ?? 0) & hostMask) !== 0) return false;
  }
  const firstHostByte = wholeBytes + (remainingBits > 0 ? 1 : 0);
  return bytes.slice(firstHostByte).every((byte) => byte === 0);
}

const validateIpPrefix: Validator<IpPrefix> = (value, path, issues): value is IpPrefix => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "scenarioId",
      "cidr",
      "name",
      "vrf",
      "vlanId",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  if (typeof value.cidr !== "string" || !isCidr(value.cidr))
    issue(issues, `${path}.cidr`, "must be valid IPv4 or IPv6 CIDR notation");
  stringAt(value.name, `${path}.name`, issues, { optional: true, max: 512 });
  stringAt(value.vrf, `${path}.vrf`, issues, { optional: true, max: 512 });
  numberAt(value.vlanId, `${path}.vlanId`, issues, {
    optional: true,
    integer: true,
    min: 1,
    max: 4094,
  });
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

const validateIpAddress: Validator<IpAddress> = (value, path, issues): value is IpAddress => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "address",
      "interfaceId",
      "prefixId",
      "role",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  if (typeof value.address !== "string" || !isIpAddress(value.address))
    issue(issues, `${path}.address`, "must be a valid IPv4 or IPv6 address");
  stringAt(value.interfaceId, `${path}.interfaceId`, issues, { max: 256 });
  stringAt(value.prefixId, `${path}.prefixId`, issues, { optional: true, max: 256 });
  enumAt(
    value.role,
    ["primary", "secondary", "management", "loopback", "other"],
    `${path}.role`,
    issues,
  );
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

function validateEndpoint(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  unresolved: ReadonlySet<string>,
  prefix: "endpointA" | "endpointB",
): boolean {
  if (
    !objectAt(value, path, issues, [
      "siteId",
      "deviceId",
      "interfaceId",
      "antennaEquipmentId",
      "antennaHeightM",
      "azimuthDeg",
      "mechanicalTiltDeg",
    ])
  )
    return false;
  stringAt(value.siteId, `${path}.siteId`, issues, { max: 256 });
  for (const key of ["deviceId", "interfaceId", "antennaEquipmentId"] as const)
    stringAt(value[key], `${path}.${key}`, issues, { optional: true, max: 256 });
  resolvableNumberAt(value.antennaHeightM, `${path}.antennaHeightM`, issues, unresolved, {
    unresolvablePath: `${prefix}.antennaHeightM`,
    min: 0,
  });
  numberAt(value.azimuthDeg, `${path}.azimuthDeg`, issues, { optional: true, min: 0, max: 360 });
  numberAt(value.mechanicalTiltDeg, `${path}.mechanicalTiltDeg`, issues, {
    optional: true,
    min: -90,
    max: 90,
  });
  return true;
}

/**
 * Required RF link values may be absent only when the link records the omission explicitly, so
 * "not yet known" can never be mistaken for a value and can never be filled in with a default.
 */
function resolvableNumberAt(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  unresolved: ReadonlySet<string>,
  options: { unresolvablePath: string; min: number },
): boolean {
  const recorded = unresolved.has(options.unresolvablePath);
  if (value === undefined)
    return recorded
      ? true
      : issue(
          issues,
          path,
          `must be a finite number, or be recorded in unresolvedInputs as '${options.unresolvablePath}'`,
        );
  if (recorded)
    return issue(
      issues,
      path,
      `is resolved and must not also be recorded in unresolvedInputs as '${options.unresolvablePath}'`,
    );
  return numberAt(value, path, issues, { min: options.min });
}

function validateUnresolvedInputs(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): ReadonlySet<string> {
  const paths = new Set<string>();
  if (value === undefined) return paths;
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array");
    return paths;
  }
  if (value.length > RF_LINK_UNRESOLVABLE_PATHS.length)
    issue(issues, path, "has more entries than there are unresolvable RF link fields");
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!objectAt(entry, entryPath, issues, ["path", "reason", "sourceValue"])) return;
    if (!enumAt(entry.path, RF_LINK_UNRESOLVABLE_PATHS, `${entryPath}.path`, issues)) return;
    stringAt(entry.reason, `${entryPath}.reason`, issues, { max: 2_000 });
    stringAt(entry.sourceValue, `${entryPath}.sourceValue`, issues, {
      optional: true,
      max: 4_096,
      nonempty: false,
    });
    if (paths.has(entry.path as string))
      issue(issues, `${entryPath}.path`, "duplicates another unresolved input");
    paths.add(entry.path as string);
  });
  return paths;
}

/** Reports an optional RF link field recorded as unresolved while it also carries a value. */
function assertNotResolvedAndUnresolved(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  unresolved: ReadonlySet<string>,
  unresolvablePath: RfLinkUnresolvablePath,
): void {
  if (value !== undefined && unresolved.has(unresolvablePath))
    issue(
      issues,
      `${path}.${unresolvablePath}`,
      `is resolved and must not also be recorded in unresolvedInputs as '${unresolvablePath}'`,
    );
}

const validateRfLink: Validator<RfLink> = (value, path, issues): value is RfLink => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "scenarioId",
      "name",
      "kind",
      "endpointA",
      "endpointB",
      "frequencyMHz",
      "channelWidthMHz",
      "txPowerDbm",
      "polarization",
      "targetAvailabilityPercent",
      "state",
      "unresolvedInputs",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  enumAt(
    value.kind,
    ["ptp", "pmp", "mesh", "licensed-microwave", "unlicensed"],
    `${path}.kind`,
    issues,
  );
  const unresolved = validateUnresolvedInputs(
    value.unresolvedInputs,
    `${path}.unresolvedInputs`,
    issues,
  );
  validateEndpoint(value.endpointA, `${path}.endpointA`, issues, unresolved, "endpointA");
  validateEndpoint(value.endpointB, `${path}.endpointB`, issues, unresolved, "endpointB");
  resolvableNumberAt(value.frequencyMHz, `${path}.frequencyMHz`, issues, unresolved, {
    unresolvablePath: "frequencyMHz",
    min: 1,
  });
  resolvableNumberAt(value.channelWidthMHz, `${path}.channelWidthMHz`, issues, unresolved, {
    unresolvablePath: "channelWidthMHz",
    min: 0.001,
  });
  numberAt(value.txPowerDbm, `${path}.txPowerDbm`, issues, { optional: true, min: -200, max: 200 });
  if (value.polarization !== undefined)
    enumAt(
      value.polarization,
      ["horizontal", "vertical", "dual", "circular"],
      `${path}.polarization`,
      issues,
    );
  numberAt(value.targetAvailabilityPercent, `${path}.targetAvailabilityPercent`, issues, {
    optional: true,
    min: 0,
    max: 100,
  });
  for (const optionalPath of ["txPowerDbm", "polarization", "targetAvailabilityPercent"] as const)
    assertNotResolvedAndUnresolved(value[optionalPath], path, issues, unresolved, optionalPath);
  for (const endpoint of ["endpointA", "endpointB"] as const) {
    const record = value[endpoint];
    if (!objectAt(record, `${path}.${endpoint}`, issues)) continue;
    for (const field of ["antennaEquipmentId", "deviceId"] as const)
      assertNotResolvedAndUnresolved(
        record[field],
        path,
        issues,
        unresolved,
        `${endpoint}.${field}`,
      );
  }
  enumAt(value.state, LIFECYCLE, `${path}.state`, issues);
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  return true;
};

function validateMissingInputs(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is RfMissingInput[] {
  if (!Array.isArray(value)) return issue(issues, path, "must be an array");
  if (value.length > 1_000) issue(issues, path, "has too many entries");
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!objectAt(entry, entryPath, issues, ["path", "reason", "requiredBy"])) return;
    stringAt(entry.path, `${entryPath}.path`, issues, { max: 1_024 });
    stringAt(entry.reason, `${entryPath}.reason`, issues, { max: 10_000 });
    stringArrayAt(entry.requiredBy, `${entryPath}.requiredBy`, issues);
    if (Array.isArray(entry.requiredBy) && entry.requiredBy.length === 0)
      issue(issues, `${entryPath}.requiredBy`, "must identify at least one model");
  });
  return true;
}

function validateReferences(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is RfDataReference[] {
  if (!Array.isArray(value)) return issue(issues, path, "must be an array");
  if (value.length > 10_000) issue(issues, path, "has too many entries");
  const ids = new Set<string>();
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (
      !objectAt(entry, entryPath, issues, [
        "id",
        "kind",
        "source",
        "sourceRevision",
        "retrievedAt",
        "checksum",
        "payload",
        "uri",
        "coverage",
        "provenance",
      ])
    )
      return;
    stringAt(entry.id, `${entryPath}.id`, issues, { max: 256 });
    if (typeof entry.id === "string") {
      if (ids.has(entry.id)) issue(issues, `${entryPath}.id`, "duplicates a reference ID");
      ids.add(entry.id);
    }
    enumAt(
      entry.kind,
      ["terrain", "surface", "clutter", "atmosphere", "catalog", "regulatory", "survey", "other"],
      `${entryPath}.kind`,
      issues,
    );
    stringAt(entry.source, `${entryPath}.source`, issues, { max: 2_048 });
    stringAt(entry.sourceRevision, `${entryPath}.sourceRevision`, issues, {
      optional: true,
      max: 512,
    });
    if (entry.retrievedAt !== undefined)
      isoDateAt(entry.retrievedAt, `${entryPath}.retrievedAt`, issues);
    stringAt(entry.checksum, `${entryPath}.checksum`, issues, { optional: true, max: 71 });
    if (entry.checksum !== undefined && !isSha256Checksum(entry.checksum))
      issue(
        issues,
        `${entryPath}.checksum`,
        "must be a sha256: identifier with 64 lowercase hex digits",
      );
    if (entry.payload !== undefined) {
      jsonValueAt(entry.payload, `${entryPath}.payload`, issues);
      if (entry.checksum === undefined)
        issue(issues, `${entryPath}.checksum`, "is required when a reference embeds a payload");
      else if (isSha256Checksum(entry.checksum) && entry.checksum !== sha256Checksum(entry.payload))
        issue(issues, `${entryPath}.checksum`, "does not match the canonical embedded payload");
    }
    stringAt(entry.uri, `${entryPath}.uri`, issues, { optional: true, max: 8_192 });
    if (entry.coverage !== undefined)
      enumAt(
        entry.coverage,
        ["full", "partial", "point", "unknown"],
        `${entryPath}.coverage`,
        issues,
      );
    validateProvenance(entry.provenance, `${entryPath}.provenance`, issues);
  });
  return true;
}

function validateEndpointChain(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): value is RfEndpointChainInput {
  if (
    !objectAt(value, path, issues, [
      "radio",
      "antenna",
      "feederLossDb",
      "connectorLossDb",
      "miscellaneousLossDb",
    ])
  )
    return false;
  if (
    objectAt(value.radio, `${path}.radio`, issues, [
      "deviceId",
      "equipmentId",
      "txPowerDbm",
      "receiverThresholdDbm",
      "noiseFigureDb",
      "modulation",
      "dataRateMbps",
    ])
  ) {
    stringAt(value.radio.deviceId, `${path}.radio.deviceId`, issues, {
      optional: true,
      max: 256,
    });
    stringAt(value.radio.equipmentId, `${path}.radio.equipmentId`, issues, {
      optional: true,
      max: 256,
    });
    numberAt(value.radio.txPowerDbm, `${path}.radio.txPowerDbm`, issues, {
      optional: true,
      min: -200,
      max: 200,
    });
    numberAt(value.radio.receiverThresholdDbm, `${path}.radio.receiverThresholdDbm`, issues, {
      optional: true,
      min: -300,
      max: 100,
    });
    numberAt(value.radio.noiseFigureDb, `${path}.radio.noiseFigureDb`, issues, {
      optional: true,
      min: 0,
      max: 100,
    });
    stringAt(value.radio.modulation, `${path}.radio.modulation`, issues, {
      optional: true,
      max: 512,
    });
    numberAt(value.radio.dataRateMbps, `${path}.radio.dataRateMbps`, issues, {
      optional: true,
      min: 0,
    });
  }
  if (
    objectAt(value.antenna, `${path}.antenna`, issues, [
      "equipmentId",
      "gainDbi",
      "heightAglM",
      "azimuthDeg",
      "mechanicalTiltDeg",
      "polarization",
    ])
  ) {
    stringAt(value.antenna.equipmentId, `${path}.antenna.equipmentId`, issues, {
      optional: true,
      max: 256,
    });
    numberAt(value.antenna.gainDbi, `${path}.antenna.gainDbi`, issues, {
      optional: true,
      min: -100,
      max: 100,
    });
    numberAt(value.antenna.heightAglM, `${path}.antenna.heightAglM`, issues, {
      optional: true,
      min: 0,
    });
    numberAt(value.antenna.azimuthDeg, `${path}.antenna.azimuthDeg`, issues, {
      optional: true,
      min: 0,
      max: 360,
    });
    numberAt(value.antenna.mechanicalTiltDeg, `${path}.antenna.mechanicalTiltDeg`, issues, {
      optional: true,
      min: -90,
      max: 90,
    });
    if (value.antenna.polarization !== undefined)
      enumAt(
        value.antenna.polarization,
        ["horizontal", "vertical", "dual", "circular"],
        `${path}.antenna.polarization`,
        issues,
      );
  }
  for (const key of ["feederLossDb", "connectorLossDb", "miscellaneousLossDb"] as const)
    numberAt(value[key], `${path}.${key}`, issues, { optional: true, min: 0, max: 1_000 });
  return true;
}

const validateRfDesign: Validator<RfDesignRecord> = (
  value,
  path,
  issues,
): value is RfDesignRecord => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "recordVersion",
      "revision",
      "scenarioId",
      "rfLinkId",
      "dependencyFingerprint",
      "name",
      "status",
      "endpointA",
      "endpointB",
      "path",
      "requestedModels",
      "missingInputs",
      "references",
      "supersededByDesignId",
      "notes",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  if (value.recordVersion !== RF_DESIGN_RECORD_VERSION)
    issue(issues, `${path}.recordVersion`, "uses an unsupported RF design record version");
  numberAt(value.revision, `${path}.revision`, issues, { integer: true, min: 1 });
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  stringAt(value.rfLinkId, `${path}.rfLinkId`, issues, { max: 256 });
  stringAt(value.dependencyFingerprint, `${path}.dependencyFingerprint`, issues, { max: 71 });
  if (!isSha256Checksum(value.dependencyFingerprint))
    issue(issues, `${path}.dependencyFingerprint`, "must be a canonical SHA-256 fingerprint");
  stringAt(value.name, `${path}.name`, issues, { max: 512 });
  enumAt(value.status, ["incomplete", "ready", "superseded"], `${path}.status`, issues);
  validateEndpointChain(value.endpointA, `${path}.endpointA`, issues);
  validateEndpointChain(value.endpointB, `${path}.endpointB`, issues);
  if (
    objectAt(value.path, `${path}.path`, issues, [
      "frequencyMHz",
      "channelWidthMHz",
      "distanceKm",
      "polarization",
      "targetAvailabilityPercent",
      "terrainProfile",
    ])
  ) {
    numberAt(value.path.frequencyMHz, `${path}.path.frequencyMHz`, issues, {
      optional: true,
      min: 1,
    });
    numberAt(value.path.channelWidthMHz, `${path}.path.channelWidthMHz`, issues, {
      optional: true,
      min: 0.001,
    });
    numberAt(value.path.distanceKm, `${path}.path.distanceKm`, issues, {
      optional: true,
      min: 0,
    });
    if (value.path.polarization !== undefined)
      enumAt(
        value.path.polarization,
        ["horizontal", "vertical", "dual", "circular"],
        `${path}.path.polarization`,
        issues,
      );
    numberAt(
      value.path.targetAvailabilityPercent,
      `${path}.path.targetAvailabilityPercent`,
      issues,
      { optional: true, min: 0, max: 100 },
    );
    if (value.path.terrainProfile !== undefined) {
      const terrainPath = `${path}.path.terrainProfile`;
      if (
        objectAt(value.path.terrainProfile, terrainPath, issues, [
          "status",
          "referenceId",
          "horizontalDatum",
          "verticalDatum",
          "sampleSpacingM",
          "sampleCount",
        ])
      ) {
        enumAt(
          value.path.terrainProfile.status,
          ["available", "partial", "missing"],
          `${terrainPath}.status`,
          issues,
        );
        stringAt(value.path.terrainProfile.referenceId, `${terrainPath}.referenceId`, issues, {
          optional: true,
          max: 256,
        });
        stringAt(
          value.path.terrainProfile.horizontalDatum,
          `${terrainPath}.horizontalDatum`,
          issues,
          { optional: true, max: 256 },
        );
        stringAt(value.path.terrainProfile.verticalDatum, `${terrainPath}.verticalDatum`, issues, {
          optional: true,
          max: 256,
        });
        numberAt(
          value.path.terrainProfile.sampleSpacingM,
          `${terrainPath}.sampleSpacingM`,
          issues,
          { optional: true, min: 0 },
        );
        numberAt(value.path.terrainProfile.sampleCount, `${terrainPath}.sampleCount`, issues, {
          optional: true,
          integer: true,
          min: 1,
        });
        if (
          value.path.terrainProfile.status !== "missing" &&
          value.path.terrainProfile.referenceId === undefined
        )
          issue(issues, `${terrainPath}.referenceId`, "is required for available terrain data");
        if (
          value.path.terrainProfile.status === "missing" &&
          value.path.terrainProfile.referenceId !== undefined
        )
          issue(issues, `${terrainPath}.referenceId`, "must be omitted when terrain is missing");
      }
    }
  }
  stringArrayAt(value.requestedModels, `${path}.requestedModels`, issues);
  validateMissingInputs(value.missingInputs, `${path}.missingInputs`, issues);
  validateReferences(value.references, `${path}.references`, issues);
  stringAt(value.supersededByDesignId, `${path}.supersededByDesignId`, issues, {
    optional: true,
    max: 256,
  });
  stringAt(value.notes, `${path}.notes`, issues, { optional: true, max: 50_000 });
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  const design = value as unknown as RfDesignRecord;
  const designMissingInputs = Array.isArray(design.missingInputs) ? design.missingInputs : [];
  const requestedModels = Array.isArray(design.requestedModels) ? design.requestedModels : [];
  if (design.status === "incomplete" && designMissingInputs.length === 0)
    issue(issues, `${path}.missingInputs`, "must explain why an incomplete design is incomplete");
  if (design.status === "ready") {
    if (designMissingInputs.length > 0)
      issue(issues, `${path}.missingInputs`, "must be empty for a ready design");
    if (requestedModels.length === 0)
      issue(issues, `${path}.requestedModels`, "must identify at least one requested model");
  }
  if (design.status === "superseded" && design.supersededByDesignId === undefined)
    issue(issues, `${path}.supersededByDesignId`, "is required for a superseded design");
  if (design.status !== "superseded" && design.supersededByDesignId !== undefined)
    issue(issues, `${path}.supersededByDesignId`, "is only allowed for a superseded design");
  if (design.supersededByDesignId === design.id)
    issue(issues, `${path}.supersededByDesignId`, "cannot reference the same design");
  const terrainReference =
    typeof design.path === "object" && design.path !== null
      ? design.path.terrainProfile?.referenceId
      : undefined;
  if (
    terrainReference !== undefined &&
    (!Array.isArray(design.references) ||
      !design.references.some(
        (reference) => reference.id === terrainReference && reference.kind === "terrain",
      ))
  )
    issue(
      issues,
      `${path}.path.terrainProfile.referenceId`,
      "must identify a terrain reference on this design",
    );
  return true;
};

const validateRfCalculation: Validator<RfCalculationRecord> = (
  value,
  path,
  issues,
): value is RfCalculationRecord => {
  if (
    !objectAt(value, path, issues, [
      "id",
      "recordVersion",
      "scenarioId",
      "rfLinkId",
      "designId",
      "designRevision",
      "dependencyFingerprint",
      "model",
      "status",
      "inputs",
      "inputChecksum",
      "outputs",
      "missingInputs",
      "warnings",
      "references",
      "calculatedAt",
      "failure",
      "stalenessReason",
      "provenance",
    ])
  )
    return false;
  stringAt(value.id, `${path}.id`, issues, { max: 256 });
  if (value.recordVersion !== RF_CALCULATION_RECORD_VERSION)
    issue(issues, `${path}.recordVersion`, "uses an unsupported RF calculation record version");
  stringAt(value.scenarioId, `${path}.scenarioId`, issues, { max: 256 });
  stringAt(value.rfLinkId, `${path}.rfLinkId`, issues, { max: 256 });
  stringAt(value.designId, `${path}.designId`, issues, { max: 256 });
  numberAt(value.designRevision, `${path}.designRevision`, issues, { integer: true, min: 1 });
  stringAt(value.dependencyFingerprint, `${path}.dependencyFingerprint`, issues, { max: 71 });
  if (!isSha256Checksum(value.dependencyFingerprint))
    issue(issues, `${path}.dependencyFingerprint`, "must be a canonical SHA-256 fingerprint");
  if (objectAt(value.model, `${path}.model`, issues, ["id", "version", "implementation"])) {
    stringAt(value.model.id, `${path}.model.id`, issues, { max: 512 });
    stringAt(value.model.version, `${path}.model.version`, issues, { max: 512 });
    stringAt(value.model.implementation, `${path}.model.implementation`, issues, { max: 2_048 });
  }
  enumAt(
    value.status,
    ["blocked", "complete", "partial", "failed", "stale"],
    `${path}.status`,
    issues,
  );
  if (!objectAt(value.inputs, `${path}.inputs`, issues)) {
    // objectAt reports the structural issue.
  } else jsonValueAt(value.inputs, `${path}.inputs`, issues);
  stringAt(value.inputChecksum, `${path}.inputChecksum`, issues, { max: 71 });
  if (!isSha256Checksum(value.inputChecksum))
    issue(
      issues,
      `${path}.inputChecksum`,
      "must be a sha256: identifier with 64 lowercase hex digits",
    );
  else if (
    typeof value.inputs === "object" &&
    value.inputs !== null &&
    !Array.isArray(value.inputs) &&
    value.inputChecksum !== sha256Checksum(value.inputs)
  )
    issue(issues, `${path}.inputChecksum`, "does not match the canonical input snapshot");
  if (value.outputs !== undefined) {
    if (objectAt(value.outputs, `${path}.outputs`, issues))
      jsonValueAt(value.outputs, `${path}.outputs`, issues);
  }
  validateMissingInputs(value.missingInputs, `${path}.missingInputs`, issues);
  stringArrayAt(value.warnings, `${path}.warnings`, issues);
  validateReferences(value.references, `${path}.references`, issues);
  if (value.calculatedAt !== undefined)
    isoDateAt(value.calculatedAt, `${path}.calculatedAt`, issues);
  if (value.failure !== undefined) {
    if (objectAt(value.failure, `${path}.failure`, issues, ["code", "message", "details"])) {
      stringAt(value.failure.code, `${path}.failure.code`, issues, { max: 256 });
      stringAt(value.failure.message, `${path}.failure.message`, issues, { max: 10_000 });
      if (value.failure.details !== undefined) {
        if (objectAt(value.failure.details, `${path}.failure.details`, issues))
          jsonValueAt(value.failure.details, `${path}.failure.details`, issues);
      }
    }
  }
  stringAt(value.stalenessReason, `${path}.stalenessReason`, issues, {
    optional: true,
    max: 10_000,
  });
  validateProvenance(value.provenance, `${path}.provenance`, issues);
  const calculation = value as unknown as RfCalculationRecord;
  const calculationMissingInputs = Array.isArray(calculation.missingInputs)
    ? calculation.missingInputs
    : [];

  if (calculation.status === "blocked") {
    if (calculationMissingInputs.length === 0)
      issue(issues, `${path}.missingInputs`, "must explain why calculation is blocked");
    if (calculation.outputs !== undefined)
      issue(issues, `${path}.outputs`, "must be omitted for a blocked calculation");
    if (calculation.calculatedAt !== undefined)
      issue(issues, `${path}.calculatedAt`, "must be omitted for a blocked calculation");
  }
  if (calculation.status === "complete") {
    if (calculation.outputs === undefined)
      issue(issues, `${path}.outputs`, "is required when complete");
    if (calculationMissingInputs.length > 0)
      issue(issues, `${path}.missingInputs`, "must be empty when complete");
  }
  if (calculation.status === "partial") {
    if (calculation.outputs === undefined)
      issue(issues, `${path}.outputs`, "is required when partial");
    if (calculationMissingInputs.length === 0)
      issue(issues, `${path}.missingInputs`, "must explain why results are partial");
  }
  if (["complete", "partial", "failed", "stale"].includes(calculation.status)) {
    if (calculation.calculatedAt === undefined)
      issue(issues, `${path}.calculatedAt`, "is required after a model invocation");
  }
  if (calculation.status === "failed" && calculation.failure === undefined)
    issue(issues, `${path}.failure`, "is required when calculation failed");
  if (calculation.status !== "failed" && calculation.failure !== undefined)
    issue(issues, `${path}.failure`, "is only allowed when calculation failed");
  if (calculation.status === "stale") {
    if (calculation.outputs === undefined)
      issue(issues, `${path}.outputs`, "is required for a stale prior result");
    if (calculation.stalenessReason === undefined)
      issue(issues, `${path}.stalenessReason`, "is required when calculation is stale");
  } else if (calculation.stalenessReason !== undefined)
    issue(issues, `${path}.stalenessReason`, "is only allowed when calculation is stale");
  return true;
};

const ENTITY_VALIDATORS: { [K in EntityType]: Validator<import("./domain.js").EntityTypeMap[K]> } =
  {
    scenario: validateScenario,
    site: validateSite,
    equipment: validateEquipment,
    device: validateDevice,
    interface: validateInterface,
    ipPrefix: validateIpPrefix,
    ipAddress: validateIpAddress,
    rfLink: validateRfLink,
    rfDesign: validateRfDesign,
    rfCalculation: validateRfCalculation,
    attachment: validateAttachment,
    pmpEvaluation: (value, path, issues): value is import("./pmp.js").PmpEvaluationRecord => {
      try {
        assertPmpEvaluationRecord(value);
        validateProvenance(value.provenance, `${path}.provenance`, issues);
        return true;
      } catch (error) {
        return issue(issues, path, error instanceof Error ? error.message : "invalid PMP record");
      }
    },
  };

export function assertEntity<K extends EntityType>(
  entityType: K,
  value: unknown,
): asserts value is import("./domain.js").EntityTypeMap[K] {
  const issues: ValidationIssue[] = [];
  ENTITY_VALIDATORS[entityType](value, entityType, issues);
  if (issues.length > 0) throw new ProjectValidationError(`Invalid ${entityType}`, issues);
}

export function assertProjectMetadata(value: unknown): asserts value is ProjectMetadata {
  const issues: ValidationIssue[] = [];
  validateProject(value, "project", issues);
  if (issues.length > 0) throw new ProjectValidationError("Invalid project metadata", issues);
}

function validateEntityArray<K extends EntityType>(
  value: unknown,
  entityType: K,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!Array.isArray(value)) {
    issue(issues, path, "must be an array");
    return;
  }
  const ids = new Set<string>();
  value.forEach((entity, index) => {
    ENTITY_VALIDATORS[entityType](entity, `${path}[${index}]`, issues);
    if (objectAt(entity, `${path}[${index}]`, issues) && typeof entity.id === "string") {
      if (ids.has(entity.id))
        issue(issues, `${path}[${index}].id`, "duplicates an ID in this collection");
      ids.add(entity.id);
    }
  });
}

export function collectProjectStateIssues(value: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (
    !objectAt(value, "state", issues, [
      "schemaVersion",
      "project",
      "scenarios",
      "sites",
      "equipment",
      "devices",
      "interfaces",
      "ipPrefixes",
      "ipAddresses",
      "rfLinks",
      "rfDesigns",
      "rfCalculations",
      "attachments",
      "pmpEvaluations",
    ])
  )
    return issues;
  if (!isSupportedProjectSchemaVersion(value.schemaVersion))
    issue(issues, "state.schemaVersion", "unsupported schema version; expected 3 or 4");
  validateProject(value.project, "state.project", issues);
  for (const [entityType, key] of Object.entries(ENTITY_KEYS) as [EntityType, keyof typeof value][])
    validateEntityArray(
      (entityType === "pmpEvaluation" || entityType === "attachment") && value[key] === undefined
        ? []
        : value[key],
      entityType,
      `state.${String(key)}`,
      issues,
    );

  if (issues.length > 0) return issues;
  const state = value as unknown as ProjectState;
  const scenarios = new Map(state.scenarios.map((entry) => [entry.id, entry]));
  const sites = new Map(state.sites.map((entry) => [entry.id, entry]));
  const equipment = new Map(state.equipment.map((entry) => [entry.id, entry]));
  const devices = new Map(state.devices.map((entry) => [entry.id, entry]));
  const interfaces = new Map(state.interfaces.map((entry) => [entry.id, entry]));
  const prefixes = new Map(state.ipPrefixes.map((entry) => [entry.id, entry]));
  for (const record of state.pmpEvaluations ?? []) {
    if (record.status === "complete") {
      for (const terminal of [
        record.inputs.sector.ap,
        ...record.inputs.subscribers.map((s) => s.terminal),
      ]) {
        const site = state.sites.find(({ id }) => id === terminal.siteId);
        if (
          site &&
          (terminal.latitude !== site.location.latitude ||
            terminal.longitude !== site.location.longitude ||
            (site.groundElevationM !== undefined &&
              terminal.groundElevationM !== site.groundElevationM))
        )
          issue(
            issues,
            `pmpEvaluation.${record.id}.inputs`,
            "terminal coordinates/elevation differ from the stored site",
          );
      }
    }
    const fingerprint = pmpDependencyFingerprint(state, record.scenarioId, record.inputs);
    if (!fingerprint)
      issue(
        issues,
        `pmpEvaluation.${record.id}`,
        "references a missing or out-of-scenario site/device/equipment",
      );
    else if (record.status === "complete" && fingerprint !== record.dependencyFingerprint)
      issue(
        issues,
        `pmpEvaluation.${record.id}.dependencyFingerprint`,
        "does not match live dependencies; result must be stale",
      );
  }
  const rfLinks = new Map(state.rfLinks.map((entry) => [entry.id, entry]));
  const rfDesigns = new Map(state.rfDesigns.map((entry) => [entry.id, entry]));
  const attachmentTargets = {
    site: new Map(state.sites.map((entry) => [entry.id, entry.scenarioId])),
    rfLink: new Map(state.rfLinks.map((entry) => [entry.id, entry.scenarioId])),
    device: new Map(state.devices.map((entry) => [entry.id, entry.scenarioId])),
  };

  const requireScenario = (scenarioId: string, path: string): void => {
    if (!scenarios.has(scenarioId))
      issue(issues, path, `references missing scenario '${scenarioId}'`);
  };
  state.scenarios.forEach((scenario, index) => {
    if (scenario.baseScenarioId === scenario.id)
      issue(issues, `state.scenarios[${index}].baseScenarioId`, "cannot reference itself");
    else if (scenario.baseScenarioId && !scenarios.has(scenario.baseScenarioId))
      issue(issues, `state.scenarios[${index}].baseScenarioId`, "references a missing scenario");
  });
  const resolvedLineage = new Set<string>();
  const scenarioIndex = new Map(state.scenarios.map((scenario, index) => [scenario.id, index]));
  for (const scenario of state.scenarios) {
    if (resolvedLineage.has(scenario.id)) continue;
    const path: Scenario[] = [];
    const pathIndex = new Map<string, number>();
    let current: Scenario | undefined = scenario;
    while (current && !resolvedLineage.has(current.id)) {
      const cycleStart = pathIndex.get(current.id);
      if (cycleStart !== undefined) {
        for (const participant of path.slice(cycleStart)) {
          const index = scenarioIndex.get(participant.id);
          if (index !== undefined)
            issue(
              issues,
              `state.scenarios[${index}].baseScenarioId`,
              "participates in a cyclic baseScenarioId lineage",
            );
        }
        break;
      }
      pathIndex.set(current.id, path.length);
      path.push(current);
      current = current.baseScenarioId ? scenarios.get(current.baseScenarioId) : undefined;
    }
    for (const visited of path) resolvedLineage.add(visited.id);
  }
  state.sites.forEach((site, index) => {
    requireScenario(site.scenarioId, `state.sites[${index}].scenarioId`);
  });
  (state.attachments ?? []).forEach((attachment, index) => {
    const path = `state.attachments[${index}]`;
    if (attachment.target.entityType === "project") {
      if (attachment.scenarioId !== undefined)
        issue(issues, `${path}.scenarioId`, "must be omitted for a project attachment");
      return;
    }
    const targetScenario = attachmentTargets[attachment.target.entityType].get(
      attachment.target.entityId,
    );
    if (targetScenario === undefined) {
      issue(
        issues,
        `${path}.target.entityId`,
        `references a missing ${attachment.target.entityType}`,
      );
      return;
    }
    if (attachment.scenarioId === undefined)
      issue(issues, `${path}.scenarioId`, "is required for a scenario-scoped target");
    else if (attachment.scenarioId !== targetScenario)
      issue(issues, `${path}.scenarioId`, "must equal the target scenario");
  });
  state.devices.forEach((device, index) => {
    requireScenario(device.scenarioId, `state.devices[${index}].scenarioId`);
    const site = sites.get(device.siteId);
    if (!site) issue(issues, `state.devices[${index}].siteId`, "references a missing site");
    else if (site.scenarioId !== device.scenarioId)
      issue(issues, `state.devices[${index}].siteId`, "site belongs to another scenario");
    if (device.equipmentId && !equipment.has(device.equipmentId))
      issue(issues, `state.devices[${index}].equipmentId`, "references missing equipment");
  });
  state.interfaces.forEach((entry, index) => {
    if (!devices.has(entry.deviceId))
      issue(issues, `state.interfaces[${index}].deviceId`, "references a missing device");
  });
  state.ipPrefixes.forEach((prefix, index) => {
    requireScenario(prefix.scenarioId, `state.ipPrefixes[${index}].scenarioId`);
  });
  state.ipAddresses.forEach((address, index) => {
    const networkInterface = interfaces.get(address.interfaceId);
    if (!networkInterface)
      issue(issues, `state.ipAddresses[${index}].interfaceId`, "references a missing interface");
    if (address.prefixId) {
      const prefix = prefixes.get(address.prefixId);
      if (!prefix)
        issue(issues, `state.ipAddresses[${index}].prefixId`, "references a missing prefix");
      else if (networkInterface) {
        const device = devices.get(networkInterface.deviceId);
        if (device && prefix.scenarioId !== device.scenarioId)
          issue(
            issues,
            `state.ipAddresses[${index}].prefixId`,
            "prefix belongs to another scenario than the interface device",
          );
      }
    }
  });
  state.rfLinks.forEach((link, index) => {
    requireScenario(link.scenarioId, `state.rfLinks[${index}].scenarioId`);
    for (const endpointName of ["endpointA", "endpointB"] as const) {
      const endpoint = link[endpointName];
      const endpointPath = `state.rfLinks[${index}].${endpointName}`;
      const site = sites.get(endpoint.siteId);
      if (!site) issue(issues, `${endpointPath}.siteId`, "references a missing site");
      else if (site.scenarioId !== link.scenarioId)
        issue(issues, `${endpointPath}.siteId`, "site belongs to another scenario");
      if (endpoint.deviceId) {
        const device = devices.get(endpoint.deviceId);
        if (!device) issue(issues, `${endpointPath}.deviceId`, "references a missing device");
        else if (device.siteId !== endpoint.siteId)
          issue(issues, `${endpointPath}.deviceId`, "device belongs to another site");
      }
      if (endpoint.interfaceId) {
        const networkInterface = interfaces.get(endpoint.interfaceId);
        if (!networkInterface)
          issue(issues, `${endpointPath}.interfaceId`, "references a missing interface");
        else if (!endpoint.deviceId || networkInterface.deviceId !== endpoint.deviceId)
          issue(
            issues,
            `${endpointPath}.interfaceId`,
            "interface does not belong to endpoint device",
          );
      }
      if (endpoint.antennaEquipmentId && !equipment.has(endpoint.antennaEquipmentId))
        issue(issues, `${endpointPath}.antennaEquipmentId`, "references missing equipment");
    }
    if (link.endpointA.siteId === link.endpointB.siteId)
      issue(issues, `state.rfLinks[${index}]`, "RF link endpoints must be at different sites");
  });
  state.rfDesigns.forEach((design, index) => {
    const path = `state.rfDesigns[${index}]`;
    requireScenario(design.scenarioId, `${path}.scenarioId`);
    const link = rfLinks.get(design.rfLinkId);
    if (!link) issue(issues, `${path}.rfLinkId`, "references a missing RF link");
    else if (link.scenarioId !== design.scenarioId)
      issue(issues, `${path}.rfLinkId`, "RF link belongs to another scenario");
    const liveFingerprint = rfDependencyFingerprint(state, design.rfLinkId);
    if (
      design.status === "ready" &&
      liveFingerprint !== undefined &&
      liveFingerprint !== design.dependencyFingerprint
    )
      issue(
        issues,
        `${path}.dependencyFingerprint`,
        "does not match the live RF link engineering fields and endpoint coordinates",
      );
    for (const endpointName of ["endpointA", "endpointB"] as const) {
      const chain = design[endpointName];
      const chainPath = `${path}.${endpointName}`;
      if (chain.radio.deviceId) {
        const device = devices.get(chain.radio.deviceId);
        if (!device) issue(issues, `${chainPath}.radio.deviceId`, "references a missing device");
        else if (link && device.siteId !== link[endpointName].siteId)
          issue(issues, `${chainPath}.radio.deviceId`, "device is not at the RF link endpoint");
      }
      if (chain.radio.equipmentId && !equipment.has(chain.radio.equipmentId))
        issue(issues, `${chainPath}.radio.equipmentId`, "references missing equipment");
      if (chain.antenna.equipmentId && !equipment.has(chain.antenna.equipmentId))
        issue(issues, `${chainPath}.antenna.equipmentId`, "references missing equipment");
    }
    if (design.supersededByDesignId) {
      const successor = rfDesigns.get(design.supersededByDesignId);
      if (!successor)
        issue(issues, `${path}.supersededByDesignId`, "references a missing RF design");
      else if (successor.rfLinkId !== design.rfLinkId || successor.scenarioId !== design.scenarioId)
        issue(
          issues,
          `${path}.supersededByDesignId`,
          "successor belongs to another RF link or scenario",
        );
      else if (successor.revision <= design.revision)
        issue(issues, `${path}.supersededByDesignId`, "successor revision must be newer");
    }
  });
  state.rfCalculations.forEach((calculation, index) => {
    const path = `state.rfCalculations[${index}]`;
    requireScenario(calculation.scenarioId, `${path}.scenarioId`);
    const link = rfLinks.get(calculation.rfLinkId);
    if (!link) issue(issues, `${path}.rfLinkId`, "references a missing RF link");
    else if (link.scenarioId !== calculation.scenarioId)
      issue(issues, `${path}.rfLinkId`, "RF link belongs to another scenario");
    const design = rfDesigns.get(calculation.designId);
    if (!design) issue(issues, `${path}.designId`, "references a missing RF design");
    else {
      if (design.rfLinkId !== calculation.rfLinkId || design.scenarioId !== calculation.scenarioId)
        issue(issues, `${path}.designId`, "RF design belongs to another link or scenario");
      if (
        design.revision !== calculation.designRevision &&
        (calculation.status === "complete" || calculation.status === "partial")
      )
        issue(
          issues,
          `${path}.designRevision`,
          "must match the current design revision unless the result is marked stale",
        );
      if (design.dependencyFingerprint !== calculation.dependencyFingerprint)
        issue(
          issues,
          `${path}.dependencyFingerprint`,
          "must match the dependency fingerprint captured by the RF design",
        );
      if (
        design.status === "superseded" &&
        (calculation.status === "complete" || calculation.status === "partial")
      )
        issue(
          issues,
          `${path}.designId`,
          "confident calculations must not cite a superseded RF design",
        );
    }
    const liveFingerprint = rfDependencyFingerprint(state, calculation.rfLinkId);
    // An unresolved live fingerprint means the link's endpoints cannot be resolved;
    // a confident result must fail closed rather than skip the staleness check.
    if (
      (liveFingerprint === undefined || liveFingerprint !== calculation.dependencyFingerprint) &&
      (calculation.status === "complete" || calculation.status === "partial")
    )
      issue(
        issues,
        `${path}.dependencyFingerprint`,
        "does not match the live RF link engineering fields and endpoint coordinates",
      );
  });
  return issues;
}

export function assertProjectState(value: unknown): asserts value is ProjectState {
  const issues = collectProjectStateIssues(value);
  if (issues.length > 0) throw new ProjectValidationError("Invalid project state", issues);
}

export function getEntityCollection<K extends EntityType>(
  state: ProjectState,
  entityType: K,
): import("./domain.js").EntityTypeMap[K][] {
  return (state[ENTITY_KEYS[entityType]] ?? []) as import("./domain.js").EntityTypeMap[K][];
}

export function getEntity(
  state: ProjectState,
  entityType: EntityType,
  id: string,
): ProjectEntity | undefined {
  return (getEntityCollection(state, entityType) as ProjectEntity[]).find(
    (entity) => entity.id === id,
  );
}
