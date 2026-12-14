import { CATALOG_SCHEMA_VERSION, type ProductRecord } from "@ayrical-rf/catalog-core";
import { canonicalJsonStringify, fnv1a64Checksum, sha256Text } from "@ayrical-rf/import-core";
import type {
  JsonValue,
  NamedRevision,
  ProjectEquipmentBinding,
  ProjectLedger,
  ProjectState,
  Provenance,
  Transaction,
} from "./domain.js";
import {
  isSupportedProjectSchemaVersion,
  LEGACY_PORTABLE_FORMAT_VERSION,
  LEGACY_PORTABLE_FORMAT_VERSIONS,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_CHECKPOINT_INTERVAL,
  PROJECT_SCHEMA_VERSION,
} from "./domain.js";
import { assertProjectLedgerIntegrity } from "./history.js";

export interface ImportLimits {
  maxBytes: number;
  maxDepth: number;
  maxArrayItems: number;
  maxObjectKeys: number;
  maxTransactions: number;
  maxEventsPerTransaction: number;
  maxSnapshots: number;
  maxEntities: number;
}

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxBytes: 50 * 1024 * 1024,
  maxDepth: 50,
  maxArrayItems: 1_000_000,
  maxObjectKeys: 100_000,
  maxTransactions: 100_000,
  maxEventsPerTransaction: 10_000,
  maxSnapshots: 100_001,
  maxEntities: 1_000_000,
};

export function canonicalStringify(value: unknown): string {
  return canonicalJsonStringify(value);
}

export function canonicalEqual(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) return left === right;
  return canonicalStringify(left) === canonicalStringify(right);
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(canonicalStringify(value)) as T;
}

export function normalizeProjectState(state: ProjectState): ProjectState {
  const normalized = cloneJson(state);
  normalized.project.tags = [...new Set(normalized.project.tags)].sort();
  normalized.sites.forEach((site) => {
    site.tags = [...new Set(site.tags)].sort();
  });
  normalized.interfaces.forEach((networkInterface) => {
    networkInterface.vlanIds = [...new Set(networkInterface.vlanIds)].sort((a, b) => a - b);
  });
  for (const key of [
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
  ] as const) {
    normalized[key].sort((left, right) => left.id.localeCompare(right.id));
  }
  normalized.attachments?.sort((a, b) => a.id.localeCompare(b.id));
  normalized.pmpEvaluations?.sort((a, b) => a.id.localeCompare(b.id));
  return normalized;
}

/** Stable corruption checksum. This is not a cryptographic signature. */
export function checksum(value: unknown): string {
  return fnv1a64Checksum(value);
}

/** Extends the deterministic ledger checksum chain with one transaction payload. */
export function transactionChainChecksum(
  previousChecksum: string,
  transaction: Omit<Transaction, "chainChecksum">,
): string {
  return checksum({ previousChecksum, transaction });
}

export function namedRevisionId(revision: Omit<NamedRevision, "id">): string {
  return `revision:sha256:${sha256Text(canonicalStringify(revision))}`;
}

export function namedRevisionNameKey(name: string): string {
  return name.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

export function exportProjectJson(ledger: ProjectLedger, pretty = false): string {
  assertProjectLedgerIntegrity(ledger);
  if (!pretty) return `${canonicalStringify(ledger)}\n`;
  return `${JSON.stringify(JSON.parse(canonicalStringify(ledger)), null, 2)}\n`;
}

const LEGACY_EQUIPMENT_FIELDS = [
  "id",
  "manufacturer",
  "model",
  "kind",
  "revision",
  "status",
  "specifications",
  "antennaPattern",
  "provenance",
] as const;

function legacyEquipment(value: unknown, path: string): ProjectEquipmentBinding {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${path} must be an object`);
  const source = value as Record<string, unknown>;
  for (const key of Object.keys(source))
    if (!LEGACY_EQUIPMENT_FIELDS.includes(key as (typeof LEGACY_EQUIPMENT_FIELDS)[number]))
      throw new Error(`${path}.${key} is not supported`);
  for (const key of ["id", "manufacturer", "model", "kind", "revision", "status"] as const)
    if (typeof source[key] !== "string" || !(source[key] as string).trim())
      throw new Error(`${path}.${key} must be a non-empty string`);
  if (
    typeof source.specifications !== "object" ||
    source.specifications === null ||
    Array.isArray(source.specifications)
  )
    throw new Error(`${path}.specifications must be an object`);
  const legacyKinds = ["radio", "antenna", "router", "switch", "power", "other"];
  const lifecycles = ["draft", "validated", "reviewed", "published", "superseded"];
  if (!legacyKinds.includes(source.kind as string)) throw new Error(`${path}.kind is unsupported`);
  if (!lifecycles.includes(source.status as string))
    throw new Error(`${path}.status is unsupported`);
  if (source.antennaPattern !== undefined && !Array.isArray(source.antennaPattern))
    throw new Error(`${path}.antennaPattern must be an array`);
  const provenance = source.provenance as Provenance;
  const numericRevision = Number(source.revision);
  const revision =
    Number.isSafeInteger(numericRevision) && numericRevision >= 1 ? numericRevision : 1;
  const productType = ["radio", "antenna", "router"].includes(source.kind as string)
    ? (source.kind as "radio" | "antenna" | "router")
    : "other";
  const record: ProductRecord = {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "product",
    id: source.id as string,
    lifecycle: source.status as ProductRecord["lifecycle"],
    revision,
    provenance: [
      {
        id: `migration:${source.id as string}`,
        type: "user-provided",
        title: "Migrated project equipment record",
        notes:
          "Preserved from project schema 1; verify against a manufacturer source before publication.",
      },
    ],
    manufacturerId: source.manufacturer as string,
    model: source.model as string,
    productType,
  };
  const legacyFields: Record<string, JsonValue> = {
    legacyKind: source.kind as string,
    legacyManufacturer: source.manufacturer as string,
    legacyModel: source.model as string,
    legacyRevision: source.revision as string,
    specifications: cloneJson(source.specifications) as Record<string, JsonValue>,
  };
  if (source.antennaPattern !== undefined)
    legacyFields.antennaPattern = cloneJson(source.antennaPattern) as JsonValue;
  return {
    id: source.id as string,
    catalogPin: {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      recordType: "product",
      recordId: record.id,
      revision: record.revision,
    },
    catalogSnapshot: record,
    displayName: `${source.manufacturer as string} ${source.model as string}`,
    overrides: {
      fields: legacyFields,
      reason: "Automatic migration from the embedded project-schema-1 equipment definition.",
      provenance: cloneJson(provenance),
    },
    provenance: cloneJson(provenance),
  };
}

function migrateLegacyState(value: unknown, path: string): ProjectState {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${path} must be an object`);
  const state = value as Record<string, unknown>;
  if (isSupportedProjectSchemaVersion(state.schemaVersion)) return cloneJson(value as ProjectState);
  if (state.schemaVersion !== 1 && state.schemaVersion !== 2)
    throw new Error(`${path}.schemaVersion is unsupported`);
  if (!Array.isArray(state.equipment)) throw new Error(`${path}.equipment must be an array`);
  return {
    ...cloneJson(state),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    equipment:
      state.schemaVersion === 1
        ? state.equipment.map((equipment, index) =>
            legacyEquipment(equipment, `${path}.equipment[${index}]`),
          )
        : cloneJson(state.equipment),
    rfDesigns: [],
    rfCalculations: [],
  } as unknown as ProjectState;
}

function migrateLegacyEvent(value: unknown, path: string, migrateEquipment: boolean): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const event = value as Record<string, unknown>;
  if (
    migrateEquipment &&
    (event.type === "entity.upserted" || event.type === "entity.deleted") &&
    event.entityType === "equipment"
  ) {
    return {
      ...event,
      ...(event.before === undefined
        ? {}
        : { before: legacyEquipment(event.before, `${path}.before`) }),
      ...(event.after === undefined
        ? {}
        : { after: legacyEquipment(event.after, `${path}.after`) }),
    };
  }
  return value;
}

function migrateLegacyLedger(root: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(root.transactions) || !Array.isArray(root.snapshots))
    throw new Error("Legacy portable project must contain transactions and snapshots");
  if (
    root.formatVersion === LEGACY_PORTABLE_FORMAT_VERSION &&
    root.snapshots.length !== root.transactions.length + 1
  )
    throw new Error("Legacy portable project must contain one snapshot per revision");
  if (typeof root.formatVersion === "number" && root.formatVersion >= 5) {
    for (const [index, value] of root.snapshots.entries()) {
      const snapshot = value as Record<string, unknown>;
      if (snapshot.checksum !== checksum(snapshot.state))
        throw new Error(`Legacy snapshots[${index}] checksum does not match its state`);
    }
    let previousChecksum = (root.snapshots[0] as Record<string, unknown> | undefined)?.checksum;
    for (const [index, value] of root.transactions.entries()) {
      if (
        typeof value !== "object" ||
        value === null ||
        Array.isArray(value) ||
        typeof previousChecksum !== "string"
      )
        throw new Error(`Legacy transactions[${index}] is invalid`);
      const { chainChecksum, ...payload } = value as Record<string, unknown>;
      if (
        chainChecksum !==
        transactionChainChecksum(
          previousChecksum,
          payload as unknown as Omit<Transaction, "chainChecksum">,
        )
      )
        throw new Error(`Legacy transactions[${index}] chain checksum is invalid`);
      previousChecksum = chainChecksum as string;
    }
  }
  for (const [index, value] of root.snapshots.entries()) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error(`Legacy snapshots[${index}] must be an object`);
    const snapshot = value as Record<string, unknown>;
    if (root.formatVersion === LEGACY_PORTABLE_FORMAT_VERSION && snapshot.revision !== index)
      throw new Error(`Legacy snapshots[${index}] has a non-contiguous revision`);
    if (snapshot.revision === 0) {
      if (snapshot.transactionId !== undefined)
        throw new Error("Legacy genesis snapshot must not reference a transaction");
      continue;
    }
    const transaction = root.transactions[(snapshot.revision as number) - 1];
    if (
      typeof transaction !== "object" ||
      transaction === null ||
      Array.isArray(transaction) ||
      snapshot.transactionId !== (transaction as Record<string, unknown>).id
    )
      throw new Error(`Legacy snapshots[${index}] does not identify its transaction`);
  }
  const migratesEquipment = root.snapshots.some((value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const state = (value as Record<string, unknown>).state;
    return (
      typeof state === "object" &&
      state !== null &&
      !Array.isArray(state) &&
      (state as Record<string, unknown>).schemaVersion === 1
    );
  });
  const preservesHistoricalChecksums = [5, 6].includes(root.formatVersion as number);
  const migratedTransactions = root.transactions.map((value, transactionIndex) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    const transaction = value as Record<string, unknown>;
    if (!Array.isArray(transaction.events)) return value;
    return {
      ...transaction,
      events: transaction.events.map((event, eventIndex) =>
        migrateLegacyEvent(
          event,
          `transactions[${transactionIndex}].events[${eventIndex}]`,
          migratesEquipment,
        ),
      ),
    };
  });
  const migratedSnapshots = root.snapshots.map((value, index) => {
    const snapshot = value as Record<string, unknown>;
    if (preservesHistoricalChecksums) return cloneJson(snapshot);
    const state = migrateLegacyState(snapshot.state, `snapshots[${index}].state`);
    return { ...snapshot, state, checksum: checksum(state) };
  });
  let previousChecksum = (migratedSnapshots[0] as Record<string, unknown> | undefined)?.checksum;
  const transactions = migratedTransactions.map((value) => {
    if (preservesHistoricalChecksums) return cloneJson(value);
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      typeof previousChecksum !== "string"
    )
      return value;
    const { chainChecksum: _legacyChainChecksum, ...transaction } = value as Record<
      string,
      unknown
    >;
    const chainChecksum = transactionChainChecksum(
      previousChecksum,
      transaction as unknown as Omit<Transaction, "chainChecksum">,
    );
    previousChecksum = chainChecksum;
    return { ...transaction, chainChecksum };
  });
  const headRevision = transactions.length;
  return {
    ...root,
    formatVersion: PORTABLE_FORMAT_VERSION,
    transactions,
    snapshots: migratedSnapshots.filter(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        ((value as Record<string, unknown>).revision === 0 ||
          (value as Record<string, unknown>).revision === headRevision ||
          ((value as Record<string, unknown>).revision as number) % PROJECT_CHECKPOINT_INTERVAL ===
            0),
    ),
  };
}

function scanUntrustedValue(value: unknown, limits: ImportLimits, path = "$", depth = 0): void {
  if (depth > limits.maxDepth) throw new Error(`${path}: input is nested too deeply`);
  if (Array.isArray(value)) {
    if (value.length > limits.maxArrayItems) throw new Error(`${path}: array exceeds import limit`);
    value.forEach((entry, index) => {
      scanUntrustedValue(entry, limits, `${path}[${index}]`, depth + 1);
    });
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const keys = Object.keys(value);
  if (keys.length > limits.maxObjectKeys) throw new Error(`${path}: object exceeds import limit`);
  for (const key of keys) {
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      throw new Error(`${path}.${key}: unsafe object key`);
    scanUntrustedValue(
      (value as Record<string, unknown>)[key],
      limits,
      `${path}.${key}`,
      depth + 1,
    );
  }
}

export function importProjectJson(
  text: string,
  overrides: Partial<ImportLimits> = {},
): ProjectLedger {
  const limits = { ...DEFAULT_IMPORT_LIMITS, ...overrides };
  if (new TextEncoder().encode(text).byteLength > limits.maxBytes)
    throw new Error("Portable project exceeds the configured byte limit");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error("Portable project is not valid JSON", { cause: error });
  }
  scanUntrustedValue(value, limits);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Portable project root must be an object");
  const parsedRoot = value as Record<string, unknown>;
  if (
    parsedRoot.format !== PORTABLE_FORMAT ||
    ![...LEGACY_PORTABLE_FORMAT_VERSIONS, PORTABLE_FORMAT_VERSION].includes(
      parsedRoot.formatVersion as 1 | 2 | 3 | 4 | 5 | 6 | 7,
    )
  )
    throw new Error("Unsupported portable project format or version");
  if (
    !Array.isArray(parsedRoot.transactions) ||
    parsedRoot.transactions.length > limits.maxTransactions
  )
    throw new Error("Portable project transaction count exceeds the import limit");
  if (!Array.isArray(parsedRoot.snapshots) || parsedRoot.snapshots.length > limits.maxSnapshots)
    throw new Error("Portable project snapshot count exceeds the import limit");
  const root = (LEGACY_PORTABLE_FORMAT_VERSIONS as readonly number[]).includes(
    parsedRoot.formatVersion as number,
  )
    ? migrateLegacyLedger(parsedRoot)
    : parsedRoot;
  if (!Array.isArray(root.transactions) || root.transactions.length > limits.maxTransactions)
    throw new Error("Portable project transaction count exceeds the import limit");
  if (!Array.isArray(root.snapshots) || root.snapshots.length > limits.maxSnapshots)
    throw new Error("Portable project snapshot count exceeds the import limit");
  for (const [index, transaction] of root.transactions.entries()) {
    if (
      typeof transaction !== "object" ||
      transaction === null ||
      !Array.isArray((transaction as Record<string, unknown>).events) ||
      ((transaction as Record<string, unknown>).events as unknown[]).length >
        limits.maxEventsPerTransaction
    )
      throw new Error(`transactions[${index}] has an invalid or excessive event list`);
  }
  const latest = root.snapshots.at(-1) as Record<string, unknown> | undefined;
  const state = latest?.state as Record<string, unknown> | undefined;
  if (state) {
    if (!isSupportedProjectSchemaVersion(state.schemaVersion))
      throw new Error(`Unsupported project schema version '${String(state.schemaVersion)}'`);
    const totalEntities = [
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
    ].reduce((sum, key) => sum + (Array.isArray(state[key]) ? state[key].length : 0), 0);
    if (totalEntities > limits.maxEntities)
      throw new Error("Project entity count exceeds import limit");
  }
  assertProjectLedgerIntegrity(root);
  return cloneJson(root as unknown as ProjectLedger);
}
