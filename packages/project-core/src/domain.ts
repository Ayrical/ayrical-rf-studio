import type {
  CatalogRecord,
  CatalogRecordPin,
  EquipmentConfiguration,
} from "@ayrical-rf/catalog-core";
import type { PmpEvaluationRecord } from "./pmp.js";

export const PROJECT_SCHEMA_VERSION = 4 as const;
/** Schema 3 ledgers retain their exact historical state and checksum chain. */
export function isSupportedProjectSchemaVersion(value: unknown): value is 3 | 4 {
  return value === 3 || value === PROJECT_SCHEMA_VERSION;
}

export const PORTABLE_FORMAT = "rfstudio.portable-project" as const;
export const PORTABLE_FORMAT_VERSION = 7 as const;
export const LEGACY_PORTABLE_FORMAT_VERSION = 1 as const;
export const LEGACY_PORTABLE_FORMAT_VERSIONS = [1, 2, 3, 4, 5, 6] as const;
/** Full-state checkpoints are retained at this revision interval, plus genesis and the current head. */
export const PROJECT_CHECKPOINT_INTERVAL = 100 as const;
/** Hosted collaboration currently bounds one transaction at 10,000 events. */
export const MAX_SCENARIO_CLONE_COMMANDS = 10_000;

export type EntityId = string;
export type IsoDateTime = string;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface Provenance {
  method: "manual" | "import" | "agent" | "vendor" | "derived";
  actorId: string;
  recordedAt: IsoDateTime;
  source?: string;
  sourceRevision?: string;
  confidence?: number;
  notes?: string;
}

export type LifecycleState = "proposed" | "quoted" | "approved" | "installed" | "live" | "retired";

export interface ProjectMetadata {
  id: EntityId;
  name: string;
  description?: string;
  lifecycleState: LifecycleState;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  tags: string[];
}

/** Recorded clone-to-source identity. Older ordinary clones may omit this manifest. */
export interface ScenarioForkManifest {
  /** The scenario the records were copied from. It may be absent from the current state. */
  sourceScenarioId: EntityId;
  /** Per-type maps from the minted clone ID to the source record ID. */
  sites: Record<EntityId, EntityId>;
  devices: Record<EntityId, EntityId>;
  interfaces: Record<EntityId, EntityId>;
  ipPrefixes: Record<EntityId, EntityId>;
  ipAddresses: Record<EntityId, EntityId>;
  rfLinks: Record<EntityId, EntityId>;
}

export interface Scenario {
  id: EntityId;
  name: string;
  description?: string;
  baseScenarioId?: EntityId;
  /** Persisted clone identity; never inheritance. */
  forkManifest?: ScenarioForkManifest;
  state: "draft" | "in-review" | "approved" | "archived";
  provenance: Provenance;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
  altitudeM?: number;
}

export interface Site {
  id: EntityId;
  scenarioId: EntityId;
  name: string;
  location: GeoPoint;
  structureType?: "building" | "tower" | "pole" | "vehicle" | "portable" | "other";
  structureHeightM?: number;
  groundElevationM?: number;
  address?: string;
  regulatory?: {
    asrRegistrationNumber?: string;
    fccCallSigns: string[];
  };
  notes?: string;
  tags: string[];
  provenance: Provenance;
}

export type AttachmentTarget =
  | { entityType: "project"; entityId?: never }
  | { entityType: "site" | "rfLink" | "device"; entityId: EntityId };

export interface Attachment {
  id: EntityId;
  scenarioId?: EntityId;
  target: AttachmentTarget;
  kind: "fcc-asr" | "fcc-uls" | "structure-inspection" | "photo" | "survey" | "drawing" | "other";
  filename: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  effectiveAt?: IsoDateTime;
  title?: string;
  notes?: string;
  tags: string[];
  provenance: Provenance;
}

export interface ProjectEquipmentOverrides {
  /** Project- or installation-specific values; never treated as vendor catalog facts. */
  fields: Record<string, JsonValue>;
  reason: string;
  provenance: Provenance;
}

export type EquipmentCatalogPin = CatalogRecordPin & {
  recordType: "antenna" | "product";
};

/**
 * A project-local binding to catalog-core data.
 *
 * `catalogSnapshot` is an optional immutable offline cache of the exact pinned revision. It is
 * validated against the pin and remains catalog-core shaped; project-core owns only the binding
 * and explicit overrides.
 */
export interface ProjectEquipmentBinding {
  id: EntityId;
  catalogPin: EquipmentCatalogPin;
  catalogSnapshot?: Extract<CatalogRecord, { recordType: "antenna" | "product" }>;
  /** Explicit user or agent choices used to resolve this product's bill of materials. */
  configuration?: EquipmentConfiguration;
  /** Non-authoritative fallback used when the pinned catalog revision is unavailable offline. */
  displayName: string;
  overrides?: ProjectEquipmentOverrides;
  provenance: Provenance;
}

/** @deprecated Use ProjectEquipmentBinding. */
export type EquipmentCatalogRecord = ProjectEquipmentBinding;

export interface Device {
  id: EntityId;
  scenarioId: EntityId;
  siteId: EntityId;
  name: string;
  role: "radio" | "router" | "switch" | "firewall" | "server" | "power" | "other";
  equipmentId?: EntityId;
  serialNumber?: string;
  assetTag?: string;
  firmwareVersion?: string;
  notes?: string;
  provenance: Provenance;
}

export interface NetworkInterface {
  id: EntityId;
  deviceId: EntityId;
  name: string;
  kind: "ethernet" | "fiber" | "wireless" | "loopback" | "tunnel" | "other";
  macAddress?: string;
  mtu?: number;
  vlanIds: number[];
  provenance: Provenance;
}

export interface IpPrefix {
  id: EntityId;
  scenarioId: EntityId;
  cidr: string;
  name?: string;
  vrf?: string;
  vlanId?: number;
  provenance: Provenance;
}

export interface IpAddress {
  id: EntityId;
  address: string;
  interfaceId: EntityId;
  prefixId?: EntityId;
  role: "primary" | "secondary" | "management" | "loopback" | "other";
  provenance: Provenance;
}

export interface RfEndpoint {
  siteId: EntityId;
  deviceId?: EntityId;
  interfaceId?: EntityId;
  antennaEquipmentId?: EntityId;
  /** Absent only when `RfLink.unresolvedInputs` records the matching endpoint path. */
  antennaHeightM?: number;
  azimuthDeg?: number;
  mechanicalTiltDeg?: number;
}

/**
 * Every RF link field a source may leave unresolved. The list is closed so that an unresolved
 * input is machine-checkable rather than free text, and so a typo cannot silently excuse an
 * absent engineering value.
 */
export const RF_LINK_UNRESOLVABLE_PATHS = [
  "channelWidthMHz",
  "endpointA.antennaEquipmentId",
  "endpointA.antennaHeightM",
  "endpointA.deviceId",
  "endpointB.antennaEquipmentId",
  "endpointB.antennaHeightM",
  "endpointB.deviceId",
  "frequencyMHz",
  "polarization",
  "targetAvailabilityPercent",
  "txPowerDbm",
] as const;

export type RfLinkUnresolvablePath = (typeof RF_LINK_UNRESOLVABLE_PATHS)[number];

/** RF link fields a link cannot omit unless the omission is recorded in `unresolvedInputs`. */
export const RF_LINK_REQUIRED_PATHS = [
  "channelWidthMHz",
  "endpointA.antennaHeightM",
  "endpointB.antennaHeightM",
  "frequencyMHz",
] as const satisfies readonly RfLinkUnresolvablePath[];

/**
 * An RF link input a source named but could not resolve, or could not supply at all.
 *
 * Recording one is the only legal way to omit a required RF link value, which keeps three states
 * distinguishable: resolved (the field holds a value), unresolved (the field is absent and listed
 * here), and inapplicable (the field is absent, optional, and not listed here). Consumers must
 * never substitute a default for an unresolved input.
 */
export interface RfUnresolvedInput {
  path: RfLinkUnresolvablePath;
  reason: string;
  /** Verbatim source token that failed to resolve. Retained as evidence, never interpreted. */
  sourceValue?: string;
}

export interface RfLink {
  id: EntityId;
  scenarioId: EntityId;
  name: string;
  kind: "ptp" | "pmp" | "mesh" | "licensed-microwave" | "unlicensed";
  endpointA: RfEndpoint;
  endpointB: RfEndpoint;
  /** Absent only when `unresolvedInputs` records `frequencyMHz`. */
  frequencyMHz?: number;
  /** Absent only when `unresolvedInputs` records `channelWidthMHz`. */
  channelWidthMHz?: number;
  txPowerDbm?: number;
  polarization?: "horizontal" | "vertical" | "dual" | "circular";
  targetAvailabilityPercent?: number;
  state: LifecycleState;
  /** Non-empty only for links whose source left engineering inputs unresolved. */
  unresolvedInputs?: RfUnresolvedInput[];
  provenance: Provenance;
}

/** Current shape of independently versioned RF design records. */
export const RF_DESIGN_RECORD_VERSION = 2 as const;
/** Current shape of independently versioned RF model-run records. */
export const RF_CALCULATION_RECORD_VERSION = 2 as const;

export interface RfMissingInput {
  /** JSON-style field path identifying the absent or unusable value. */
  path: string;
  reason: string;
  /** Model identifiers which require this input. */
  requiredBy: string[];
}

export interface RfDataReference {
  id: EntityId;
  kind:
    | "terrain"
    | "surface"
    | "clutter"
    | "atmosphere"
    | "catalog"
    | "regulatory"
    | "survey"
    | "other";
  /** Human- or machine-resolvable source identifier; never an implied default dataset. */
  source: string;
  sourceRevision?: string;
  retrievedAt?: IsoDateTime;
  checksum?: string;
  /** Embedded payload when the reference can be verified without external I/O. */
  payload?: JsonValue;
  uri?: string;
  coverage?: "full" | "partial" | "point" | "unknown";
  provenance: Provenance;
}

export interface RfRadioInput {
  deviceId?: EntityId;
  equipmentId?: EntityId;
  txPowerDbm?: number;
  receiverThresholdDbm?: number;
  noiseFigureDb?: number;
  modulation?: string;
  dataRateMbps?: number;
}

export interface RfAntennaInput {
  equipmentId?: EntityId;
  gainDbi?: number;
  heightAglM?: number;
  azimuthDeg?: number;
  mechanicalTiltDeg?: number;
  polarization?: "horizontal" | "vertical" | "dual" | "circular";
}

export interface RfEndpointChainInput {
  radio: RfRadioInput;
  antenna: RfAntennaInput;
  feederLossDb?: number;
  connectorLossDb?: number;
  miscellaneousLossDb?: number;
}

export interface RfTerrainProfileInput {
  status: "available" | "partial" | "missing";
  /** Must identify a terrain data reference when status is available or partial. */
  referenceId?: EntityId;
  horizontalDatum?: string;
  verticalDatum?: string;
  sampleSpacingM?: number;
  sampleCount?: number;
}

export interface RfPathDesignInput {
  frequencyMHz?: number;
  channelWidthMHz?: number;
  distanceKm?: number;
  polarization?: "horizontal" | "vertical" | "dual" | "circular";
  targetAvailabilityPercent?: number;
  terrainProfile?: RfTerrainProfileInput;
}

/**
 * A durable RF input snapshot. Optional engineering values represent genuinely missing inputs;
 * consumers must not substitute defaults and must preserve the structured missing-input list.
 */
export interface RfDesignRecord {
  id: EntityId;
  recordVersion: typeof RF_DESIGN_RECORD_VERSION;
  revision: number;
  scenarioId: EntityId;
  rfLinkId: EntityId;
  /** SHA-256 of the live RF link engineering fields and endpoint coordinates at capture time. */
  dependencyFingerprint: string;
  name: string;
  status: "incomplete" | "ready" | "superseded";
  endpointA: RfEndpointChainInput;
  endpointB: RfEndpointChainInput;
  path: RfPathDesignInput;
  requestedModels: string[];
  missingInputs: RfMissingInput[];
  references: RfDataReference[];
  supersededByDesignId?: EntityId;
  notes?: string;
  provenance: Provenance;
}

export interface RfModelIdentity {
  id: string;
  version: string;
  implementation: string;
}

export interface RfCalculationFailure {
  code: string;
  message: string;
  details?: Record<string, JsonValue>;
}

/** One durable model invocation, including the exact input and output snapshots. */
export interface RfCalculationRecord {
  id: EntityId;
  recordVersion: typeof RF_CALCULATION_RECORD_VERSION;
  scenarioId: EntityId;
  rfLinkId: EntityId;
  designId: EntityId;
  designRevision: number;
  /** Must equal the design fingerprint used for this invocation. */
  dependencyFingerprint: string;
  model: RfModelIdentity;
  status: "blocked" | "complete" | "partial" | "failed" | "stale";
  inputs: Record<string, JsonValue>;
  inputChecksum: string;
  outputs?: Record<string, JsonValue>;
  missingInputs: RfMissingInput[];
  warnings: string[];
  references: RfDataReference[];
  calculatedAt?: IsoDateTime;
  failure?: RfCalculationFailure;
  stalenessReason?: string;
  provenance: Provenance;
}

export interface ProjectState {
  schemaVersion: 3 | typeof PROJECT_SCHEMA_VERSION;
  project: ProjectMetadata;
  scenarios: Scenario[];
  sites: Site[];
  equipment: ProjectEquipmentBinding[];
  devices: Device[];
  interfaces: NetworkInterface[];
  ipPrefixes: IpPrefix[];
  ipAddresses: IpAddress[];
  rfLinks: RfLink[];
  rfDesigns: RfDesignRecord[];
  rfCalculations: RfCalculationRecord[];
  /** Absent in older snapshots; materialize only when an attachment is written. */
  attachments?: Attachment[];
  /** Absent in pre-format-7 snapshots; never materialize during a read. */
  pmpEvaluations?: PmpEvaluationRecord[];
}

export interface EntityTypeMap {
  scenario: Scenario;
  site: Site;
  equipment: ProjectEquipmentBinding;
  device: Device;
  interface: NetworkInterface;
  ipPrefix: IpPrefix;
  ipAddress: IpAddress;
  rfLink: RfLink;
  rfDesign: RfDesignRecord;
  rfCalculation: RfCalculationRecord;
  attachment: Attachment;
  pmpEvaluation: PmpEvaluationRecord;
}

export type EntityType = keyof EntityTypeMap;
export type ProjectEntity = EntityTypeMap[EntityType];

export type PutEntityCommand = {
  [K in EntityType]: { type: "put-entity"; entityType: K; entity: EntityTypeMap[K] };
}[EntityType];

export interface DeleteEntityCommand {
  type: "delete-entity";
  entityType: EntityType;
  entityId: EntityId;
}

export interface UpdateProjectCommand {
  type: "update-project";
  project: ProjectMetadata;
}

export type ProjectCommand = PutEntityCommand | DeleteEntityCommand | UpdateProjectCommand;

export interface ProjectUpdatedEvent {
  type: "project.updated";
  before: ProjectMetadata;
  after: ProjectMetadata;
}

export interface EntityUpsertedEvent<K extends EntityType = EntityType> {
  type: "entity.upserted";
  entityType: K;
  before?: EntityTypeMap[K];
  after: EntityTypeMap[K];
}

export interface EntityDeletedEvent<K extends EntityType = EntityType> {
  type: "entity.deleted";
  entityType: K;
  before: EntityTypeMap[K];
}

export type ProjectEvent =
  | ProjectUpdatedEvent
  | EntityUpsertedEvent
  | EntityDeletedEvent
  | NamedRevisionCreatedEvent;

export interface Transaction {
  id: string;
  commandChecksum: string;
  /** FNV checksum of this transaction and the preceding ledger checksum. */
  chainChecksum: string;
  actorId: string;
  actorType: "human" | "agent" | "system";
  occurredAt: IsoDateTime;
  /** Optimistic-concurrency precondition supplied by the original caller, if any. */
  expectedRevision?: number;
  reason?: string;
  revertsTransactionId?: string;
  baseRevision: number;
  committedRevision: number;
  events: ProjectEvent[];
}

export interface ProjectSnapshot {
  revision: number;
  createdAt: IsoDateTime;
  transactionId?: string;
  checksum: string;
  state: ProjectState;
}

/**
 * An immutable, human-named pointer to an exact project-ledger revision.
 *
 * Named revisions do not duplicate project state. `stateChecksum` binds the marker to the state
 * reconstructed at `projectRevision`; `historyChecksum` binds it to the append-only transaction
 * chain at that point. The enclosing `revision.named` transaction protects marker provenance and
 * ordering with the ordinary ledger checksum chain.
 */
export interface NamedRevision {
  id: string;
  name: string;
  description?: string;
  projectRevision: number;
  stateChecksum: string;
  historyChecksum: string;
  /** Optional planning context. The referenced state remains a complete project revision. */
  scenarioId?: EntityId;
  /** Exact checksum of the scenario projection when `scenarioId` is present. */
  scenarioChecksum?: string;
  /** Prior named revision in marker creation order, not state ancestry or an implicit overlay. */
  previousMarkerId?: string;
  actorId: string;
  actorType: "human" | "agent" | "system";
  createdAt: IsoDateTime;
}

export interface NamedRevisionCreatedEvent {
  type: "revision.named";
  revision: NamedRevision;
}

export interface ProjectLedger {
  format: typeof PORTABLE_FORMAT;
  formatVersion: typeof PORTABLE_FORMAT_VERSION;
  transactions: Transaction[];
  snapshots: ProjectSnapshot[];
}

export interface CommitMetadata {
  transactionId: string;
  actorId: string;
  actorType: "human" | "agent" | "system";
  occurredAt: IsoDateTime;
  expectedRevision?: number;
  reason?: string;
  revertsTransactionId?: string;
}
