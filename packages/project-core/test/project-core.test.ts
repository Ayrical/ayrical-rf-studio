import { describe, expect, it } from "vitest";
import {
  appendRecordedTransaction,
  assertProjectLedgerIntegrity,
  type CommitMetadata,
  canonicalStringify,
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  exportProjectJson,
  HistoryConflictError,
  importProjectJson,
  importSitesFromCsv,
  importSitesFromGeoJson,
  isIpAddress,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  PROJECT_CHECKPOINT_INTERVAL,
  PROJECT_SCHEMA_VERSION,
  type ProjectCommand,
  type ProjectEquipmentBinding,
  ProjectValidationError,
  type Provenance,
  projectEquipmentBindingSchema,
  projectStateSchema,
  revertTransaction,
  type Site,
  siteSchema,
  stateAtRevision,
} from "../src/index.js";

const NOW = "2026-07-14T15:00:00.000Z";
const provenance: Provenance = {
  method: "manual",
  actorId: "user:1",
  recordedAt: NOW,
};

function initialLedger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:1",
      name: "North Ring",
      createdAt: NOW,
      actorId: "user:1",
    }),
  );
}

function metadata(id: string, expectedRevision?: number): CommitMetadata {
  return {
    transactionId: id,
    actorId: "user:1",
    actorType: "human",
    occurredAt: NOW,
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
  };
}

function site(id: string, name = id): Site {
  return {
    id,
    scenarioId: "baseline",
    name,
    location: { latitude: 35.0844, longitude: -106.6504 },
    tags: [],
    provenance,
  };
}

function equipmentBinding(id = "equipment:1"): ProjectEquipmentBinding {
  return {
    id,
    catalogPin: {
      schemaVersion: "1.0.0",
      recordType: "product",
      recordId: "product:user-radio",
      revision: 2,
    },
    catalogSnapshot: {
      schemaVersion: "1.0.0",
      recordType: "product",
      id: "product:user-radio",
      lifecycle: "draft",
      revision: 2,
      provenance: [{ id: "source:user", type: "user-provided", title: "User upload" }],
      manufacturerId: "manufacturer:user",
      model: "User radio",
      productType: "radio",
    },
    displayName: "User radio",
    overrides: {
      fields: { mountingBracket: "project-specific" },
      reason: "Customer installation requirement",
      provenance,
    },
    provenance,
  };
}

describe("versioned runtime schemas", () => {
  it("accepts valid entities without returning caller-owned references", () => {
    const original = site("site:a");
    const parsed = siteSchema.parse(original);
    expect(siteSchema.version).toBe(1);
    expect(parsed).toEqual(original);
    expect(parsed).not.toBe(original);
    parsed.name = "changed";
    expect(original.name).toBe("site:a");
  });

  it("reports precise invalid coordinates and rejects unknown fields", () => {
    const invalid = {
      ...site("site:a"),
      location: { latitude: 91, longitude: -106 },
      surprise: true,
    };
    const result = siteSchema.safeParse(invalid);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(ProjectValidationError);
      expect((result.error as ProjectValidationError).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "site.surprise" }),
          expect.objectContaining({ path: "site.location.latitude" }),
        ]),
      );
    }
  });

  it("validates IPv4 and IPv6 addresses and prefixes", () => {
    expect(isIpAddress("192.0.2.1")).toBe(true);
    expect(isIpAddress("2001:db8::1")).toBe(true);
    expect(isIpAddress("999.0.0.1")).toBe(false);
    expect(isIpAddress("2001:::1")).toBe(false);
    expect(isIpAddress(":1:2:3:4:5:6:7:8")).toBe(false);
    expect(isIpAddress("1:2:3:4:5:6:7:8:")).toBe(false);
    expect(isIpAddress("1::2::3")).toBe(false);
    expect(isIpAddress("1:2:3:4:5:6:7:8:9")).toBe(false);
    expect(isIpAddress("::ffff:192.0.2.1")).toBe(true);
  });

  it("requires CIDR records to use network addresses with all host bits clear", () => {
    const state = createEmptyProject({
      projectId: "project:cidr",
      name: "CIDR boundaries",
      createdAt: NOW,
      actorId: "user:1",
    });
    const prefix = (cidr: string) => ({
      id: `prefix:${cidr}`,
      scenarioId: "baseline",
      cidr,
      provenance,
    });
    state.ipPrefixes = [prefix("10.0.0.0/8"), prefix("2001:db8::/32")];
    expect(projectStateSchema.safeParse(state).success).toBe(true);

    state.ipPrefixes = [prefix("10.0.0.1/8")];
    expect(projectStateSchema.safeParse(state).success).toBe(false);
    state.ipPrefixes = [prefix("2001:db8::1/32")];
    expect(projectStateSchema.safeParse(state).success).toBe(false);
    state.ipPrefixes = [prefix("0.0.0.0/0"), prefix("::/0")];
    expect(projectStateSchema.safeParse(state).success).toBe(true);
    state.ipPrefixes = [prefix("10.0.0.0/0")];
    expect(projectStateSchema.safeParse(state).success).toBe(false);
  });

  it("accepts strict ISO-8601 instants and rejects informal or normalized dates", () => {
    expect(() =>
      createEmptyProject({
        projectId: "project:bad-date",
        name: "Bad date",
        createdAt: "July 14, 2026",
        actorId: "user:1",
      }),
    ).toThrow("ISO-8601");
    expect(() => createProjectLedger(currentState(initialLedger()), "July 14, 2026")).toThrow(
      "ISO-8601",
    );
    expect(() =>
      commitTransaction(
        initialLedger(),
        [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
        {
          ...metadata("tx:bad-date"),
          occurredAt: "2026-02-30T15:00:00.000Z",
        },
      ),
    ).toThrow("ISO-8601");
    expect(() =>
      commitTransaction(
        initialLedger(),
        [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
        {
          ...metadata("tx:informal-date"),
          occurredAt: "July 14, 2026",
        },
      ),
    ).toThrow("ISO-8601");
    expect(() =>
      commitTransaction(
        initialLedger(),
        [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
        {
          ...metadata("tx:offset-date"),
          occurredAt: "2026-07-14T10:00:00-05:00",
        },
      ),
    ).not.toThrow();
  });

  it("enforces cross-entity references", () => {
    const state = createEmptyProject({
      projectId: "project:1",
      name: "test",
      createdAt: NOW,
      actorId: "user:1",
    });
    state.sites.push({ ...site("site:a"), scenarioId: "missing" });
    const result = projectStateSchema.safeParse(state);
    expect(result.success).toBe(false);
    if (!result.success)
      expect((result.error as ProjectValidationError).issues[0]?.message).toContain(
        "missing scenario",
      );
  });

  it("keeps equipment as exact catalog pins with explicit project overrides", () => {
    const binding = equipmentBinding();
    expect(projectEquipmentBindingSchema.parse(binding)).toEqual(binding);
    const invalid = {
      ...binding,
      catalogSnapshot: { ...binding.catalogSnapshot, revision: 3 },
    };
    const result = projectEquipmentBindingSchema.safeParse(invalid);
    expect(result.success).toBe(false);
    if (!result.success)
      expect((result.error as ProjectValidationError).issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: "equipment.catalogSnapshot",
            message: "does not match the exact catalog pin",
          }),
        ]),
      );
  });

  it("rejects configuration fields that could silently change BOM defaults", () => {
    const binding = equipmentBinding();
    const result = projectEquipmentBindingSchema.safeParse({
      ...binding,
      configuration: { productId: binding.catalogPin.recordId, surpriseOption: "enabled" },
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect((result.error as ProjectValidationError).issues).toContainEqual({
        path: "equipment.configuration.surpriseOption",
        message: "unknown field",
      });
  });

  it("rejects a configuration for a different pinned product", () => {
    // Otherwise BOM resolution would order parts for the wrong radio while the binding still
    // claimed to pin the original catalog product.
    const result = projectEquipmentBindingSchema.safeParse({
      ...equipmentBinding(),
      configuration: { productId: "product:different-radio" },
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect((result.error as ProjectValidationError).issues).toContainEqual({
        path: "equipment.configuration.productId",
        message: "must match the product catalog pin recordId",
      });
  });

  it("rejects an illegal topology so BOM rules cannot interpret an invented mode", () => {
    const result = projectEquipmentBindingSchema.safeParse({
      ...equipmentBinding(),
      configuration: { productId: "product:user-radio", topology: "4+0" },
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect((result.error as ProjectValidationError).issues).toContainEqual({
        path: "equipment.configuration.topology",
        message: "must be one of: 1+0, 1+1-hsb, 2+0, 2+0-xpic, mesh",
      });
  });
});

describe("command-to-event transactions", () => {
  it("rejects cyclic command data with a clean serialization validation error", () => {
    const cyclicSite = site("site:cyclic") as Site & { self?: unknown };
    cyclicSite.self = cyclicSite;
    expect(() =>
      commitTransaction(
        initialLedger(),
        [{ type: "put-entity", entityType: "site", entity: cyclicSite } as never],
        metadata("tx:cyclic"),
      ),
    ).toThrow(new TypeError("Cannot serialize a cyclic structure"));
  });

  it("applies an atomic transaction, records history, and leaves the input immutable", () => {
    const before = initialLedger();
    const commands: ProjectCommand[] = [
      { type: "put-entity", entityType: "site", entity: site("site:b") },
      { type: "put-entity", entityType: "site", entity: site("site:a") },
    ];
    const after = commitTransaction(before, commands, metadata("tx:1", 0));

    expect(currentState(before).sites).toHaveLength(0);
    expect(currentState(after).sites.map((entry) => entry.id)).toEqual(["site:a", "site:b"]);
    expect(after.transactions).toHaveLength(1);
    expect(after.transactions[0]).toMatchObject({
      id: "tx:1",
      baseRevision: 0,
      committedRevision: 1,
    });
    expect(after.snapshots).toHaveLength(2);
    expect(after.snapshots[1]?.transactionId).toBe("tx:1");
  });

  it("handles exact retries idempotently and rejects stale or conflicting writers", () => {
    const firstCommand = {
      type: "put-entity" as const,
      entityType: "site" as const,
      entity: site("site:a"),
    };
    const once = commitTransaction(initialLedger(), [firstCommand], metadata("tx:1", 0));
    const retried = commitTransaction(once, [firstCommand], metadata("tx:1", 0));
    expect(retried).toEqual(once);
    expect(retried).not.toBe(once);
    expect(retried.transactions).toHaveLength(1);
    expect(() => commitTransaction(once, [firstCommand], metadata("tx:1", 1))).toThrow(
      "already exists",
    );
    const withoutPrecondition = commitTransaction(
      initialLedger(),
      [firstCommand],
      metadata("tx:without-precondition"),
    );
    expect(() =>
      commitTransaction(
        withoutPrecondition,
        [firstCommand],
        metadata("tx:without-precondition", 0),
      ),
    ).toThrow("already exists");
    expect(() =>
      commitTransaction(
        once,
        [{ type: "put-entity", entityType: "site", entity: site("site:b") }],
        metadata("tx:2", 0),
      ),
    ).toThrow(HistoryConflictError);
    expect(() =>
      commitTransaction(
        once,
        [{ type: "put-entity", entityType: "site", entity: site("site:b") }],
        metadata("tx:1", 1),
      ),
    ).toThrow("already exists");
    expect(() =>
      commitTransaction(
        once,
        [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
        metadata("tx:retry", 1),
      ),
    ).toThrow("no changes");
  });

  it("validates references after all commands, making a multi-entity import atomic", () => {
    const device = {
      id: "device:1",
      scenarioId: "baseline",
      siteId: "site:a",
      name: "Backhaul",
      role: "radio" as const,
      provenance,
    };
    const commands: ProjectCommand[] = [
      { type: "put-entity", entityType: "device", entity: device },
      { type: "put-entity", entityType: "site", entity: site("site:a") },
    ];
    const result = commitTransaction(initialLedger(), commands, metadata("tx:import"));
    expect(currentState(result).devices[0]?.siteId).toBe("site:a");
  });

  it("refuses a delete that would leave dangling topology", () => {
    const ledger = commitTransaction(
      initialLedger(),
      [
        { type: "put-entity", entityType: "site", entity: site("site:a") },
        {
          type: "put-entity",
          entityType: "device",
          entity: {
            id: "device:1",
            scenarioId: "baseline",
            siteId: "site:a",
            name: "Backhaul",
            role: "radio",
            provenance,
          },
        },
      ],
      metadata("tx:seed"),
    );
    expect(() =>
      commitTransaction(
        ledger,
        [{ type: "delete-entity", entityType: "site", entityId: "site:a" }],
        metadata("tx:delete"),
      ),
    ).toThrow(ProjectValidationError);
    expect(currentState(ledger).sites).toHaveLength(1);
  });

  it("verifies and appends collaboration transactions without trusting their state", () => {
    const base = initialLedger();
    const source = commitTransaction(
      base,
      [{ type: "put-entity", entityType: "site", entity: site("site:remote") }],
      metadata("tx:remote", 0),
    );
    const transaction = source.transactions[0];
    if (!transaction) throw new Error("expected remote transaction fixture");
    const appended = appendRecordedTransaction(base, transaction, currentState(source));
    expect(appended).toEqual(source);

    const wrongState = currentState(source);
    const remoteSite = wrongState.sites[0];
    if (remoteSite) remoteSite.name = "unrecorded mutation";
    expect(() => appendRecordedTransaction(base, transaction, wrongState)).toThrow(
      "does not match replayed events",
    );
    expect(() => appendRecordedTransaction(source, transaction, currentState(source))).toThrow(
      HistoryConflictError,
    );
  });
});

describe("compensating transaction revert", () => {
  it("undoes a transaction without deleting append-only history", () => {
    const changed = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
      metadata("tx:add"),
    );
    const reverted = revertTransaction(changed, "tx:add", {
      ...metadata("tx:undo", 1),
      reason: "Operator requested undo",
    });
    expect(currentState(reverted).sites).toEqual([]);
    expect(reverted.transactions.map((entry) => entry.id)).toEqual(["tx:add", "tx:undo"]);
    expect(reverted.transactions[1]?.revertsTransactionId).toBe("tx:add");
    expect(reverted.snapshots.map((snapshot) => snapshot.revision)).toEqual([0, 2]);
  });

  it("reverts multiple updates to one entity in the correct reverse order", () => {
    const changed = commitTransaction(
      initialLedger(),
      [
        { type: "put-entity", entityType: "site", entity: site("site:a", "A") },
        { type: "put-entity", entityType: "site", entity: site("site:a", "B") },
      ],
      metadata("tx:add-twice"),
    );
    const reverted = revertTransaction(changed, "tx:add-twice", metadata("tx:undo", 1));
    expect(currentState(reverted).sites).toEqual([]);
    expect(reverted.transactions[1]?.events).toHaveLength(2);
  });

  it("reverts entities after canonical collection normalization", () => {
    const changed = commitTransaction(
      initialLedger(),
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site("site:a"), tags: ["planned", "LOCAL-003"] },
        },
      ],
      metadata("tx:add-normalized"),
    );
    expect(currentState(changed).sites[0]?.tags).toEqual(["LOCAL-003", "planned"]);

    const reverted = revertTransaction(
      changed,
      "tx:add-normalized",
      metadata("tx:undo-normalized", 1),
    );
    expect(currentState(reverted).sites).toEqual([]);
  });

  it("rejects a revert when the current value differs from the transaction's after-value", () => {
    const added = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "A") }],
      metadata("tx:add"),
    );
    const edited = commitTransaction(
      added,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "newer") }],
      metadata("tx:edit"),
    );
    expect(() => revertTransaction(edited, "tx:add", metadata("tx:unsafe-undo"))).toThrow(
      HistoryConflictError,
    );
    expect(currentState(edited).sites[0]?.name).toBe("newer");
  });

  it("permits the documented value-equality revert after an ABA re-assertion", () => {
    const versionOne = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "v1") }],
      metadata("tx:v1"),
    );
    const versionTwo = commitTransaction(
      versionOne,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "v2") }],
      metadata("tx:v2"),
    );
    const versionThree = commitTransaction(
      versionTwo,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "v3") }],
      metadata("tx:v3"),
    );
    const reassertedVersionTwo = commitTransaction(
      versionThree,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "v2") }],
      metadata("tx:v2-again"),
    );
    const reverted = revertTransaction(reassertedVersionTwo, "tx:v2", metadata("tx:revert-v2", 4));
    expect(currentState(reverted).sites[0]?.name).toBe("v1");
    expect(reverted.transactions.at(-1)?.revertsTransactionId).toBe("tx:v2");
  });
});

describe("portable project package", () => {
  it("keeps every scenario and its owned records together so a saved project resumes completely", () => {
    const ledger = commitTransaction(
      initialLedger(),
      [
        {
          type: "put-entity",
          entityType: "scenario",
          entity: {
            id: "scenario:alternate",
            name: "Alternate alignment",
            state: "draft",
            provenance,
          },
        },
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            ...site("site:alternate", "Alternate tower"),
            scenarioId: "scenario:alternate",
          },
        },
      ],
      { ...metadata("tx:alternate"), reason: "Create an alternate network option" },
    );

    const reopened = importProjectJson(exportProjectJson(ledger));
    expect(currentState(reopened).scenarios.map(({ name }) => name)).toEqual([
      "Baseline",
      "Alternate alignment",
    ]);
    expect(currentState(reopened).sites).toEqual([
      expect.objectContaining({ name: "Alternate tower", scenarioId: "scenario:alternate" }),
    ]);
    expect(reopened.transactions).toEqual(ledger.transactions);
  });

  it("round-trips deterministically and verifies the retained checkpoints", () => {
    const ledger = commitTransaction(
      initialLedger(),
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: { ...site("site:z"), tags: ["west", "west"] },
        },
        { type: "put-entity", entityType: "site", entity: site("site:a") },
      ],
      { ...metadata("tx:1"), reason: "initial import" },
    );
    const exported = exportProjectJson(ledger);
    const imported = importProjectJson(exported);

    expect(exportProjectJson(imported)).toBe(exported);
    expect(currentState(imported).sites.map((entry) => entry.id)).toEqual(["site:a", "site:z"]);
    expect(currentState(imported).sites[1]?.tags).toEqual(["west"]);
    expect(() => assertProjectLedgerIntegrity(imported)).not.toThrow();
  });

  it("round-trips a typed equipment configuration byte-identically for BOM resolution", () => {
    const configured = {
      ...equipmentBinding(),
      configuration: {
        productId: "product:user-radio",
        regulatoryVariantId: "variant:us",
        centerFrequencyHz: 18_200_000_000,
        channelWidthHz: 80_000_000,
        topology: "2+0-xpic" as const,
        antennaSelection: "external" as const,
        antennaRecordId: "antenna:2ft",
        powerOption: "-48vdc",
        mountingOption: "split-mount",
        capacityLicenseMbps: 2_000,
      },
    };
    const ledger = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "equipment", entity: configured }],
      metadata("tx:configured-equipment", 0),
    );
    const exported = exportProjectJson(ledger);
    expect(exportProjectJson(importProjectJson(exported))).toBe(exported);
  });

  it("still loads schema-three projects whose bindings predate typed configuration", () => {
    // Configuration is additive, so every already-deployed project must remain readable unchanged.
    const ledger = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "equipment", entity: equipmentBinding() }],
      metadata("tx:unconfigured-equipment", 0),
    );
    const imported = importProjectJson(exportProjectJson(ledger));
    expect(currentState(imported).equipment[0]).toEqual(equipmentBinding());
    expect(currentState(imported).schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
  });

  it("bounds full-state storage to periodic checkpoints plus the current head", () => {
    let ledger = initialLedger();
    const revisionCount = PROJECT_CHECKPOINT_INTERVAL * 2 + 5;
    for (let revision = 0; revision < revisionCount; revision += 1) {
      ledger = commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: site("site:a", `Revision ${revision + 1}`),
          },
        ],
        metadata(`tx:${revision + 1}`, revision),
      );
    }
    expect(ledger.snapshots.map((snapshot) => snapshot.revision)).toEqual([
      0,
      PROJECT_CHECKPOINT_INTERVAL,
      PROJECT_CHECKPOINT_INTERVAL * 2,
      revisionCount,
    ]);
    expect(currentState(ledger).sites[0]?.name).toBe(`Revision ${revisionCount}`);
    expect(stateAtRevision(ledger, 0).sites).toEqual([]);
    expect(stateAtRevision(ledger, PROJECT_CHECKPOINT_INTERVAL + 50).sites[0]?.name).toBe(
      `Revision ${PROJECT_CHECKPOINT_INTERVAL + 50}`,
    );
    expect(stateAtRevision(ledger, PROJECT_CHECKPOINT_INTERVAL * 2).sites[0]?.name).toBe(
      `Revision ${PROJECT_CHECKPOINT_INTERVAL * 2}`,
    );
    expect(() => stateAtRevision(ledger, revisionCount + 1)).toThrow(RangeError);
    expect(() => assertProjectLedgerIntegrity(ledger)).not.toThrow();
  });

  it("commits 5,000 single-entity revisions with linear package growth", {
    timeout: 20_000,
  }, () => {
    let ledger = initialLedger();
    let halfwayBytes = 0;
    const startedAtMs = Date.now();
    for (let revision = 0; revision < 5_000; revision += 1) {
      ledger = commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "site",
            entity: site("site:performance", `Revision ${revision + 1}`),
          },
        ],
        metadata(`tx:performance:${revision + 1}`, revision),
      );
      if (revision === 2_499)
        halfwayBytes = new TextEncoder().encode(canonicalStringify(ledger)).byteLength;
    }
    const durationMs = Date.now() - startedAtMs;
    const finalBytes = new TextEncoder().encode(canonicalStringify(ledger)).byteLength;
    expect(durationMs).toBeLessThan(10_000);
    expect(finalBytes / halfwayBytes).toBeLessThan(2.25);
    expect(ledger.snapshots).toHaveLength(51);
    expect(currentState(ledger).sites[0]?.name).toBe("Revision 5000");
  });

  it("imports version-one ledgers and compacts their redundant snapshots", () => {
    const genesis = initialLedger();
    const first = commitTransaction(
      genesis,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "First") }],
      metadata("tx:1", 0),
    );
    const second = commitTransaction(
      first,
      [{ type: "put-entity", entityType: "site", entity: site("site:a", "Second") }],
      metadata("tx:2", 1),
    );
    const legacy = {
      ...second,
      formatVersion: 1,
      snapshots: [genesis.snapshots[0], first.snapshots.at(-1), second.snapshots.at(-1)],
    };
    const imported = importProjectJson(JSON.stringify(legacy));
    expect(imported.formatVersion).toBe(PORTABLE_FORMAT_VERSION);
    expect(imported.snapshots.map((snapshot) => snapshot.revision)).toEqual([0, 2]);
    expect(currentState(imported).sites[0]?.name).toBe("Second");
  });

  it("migrates portable version four by adding deterministic transaction checksums", () => {
    const current = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
      metadata("tx:v4", 0),
    );
    const legacy = structuredClone(current) as unknown as Record<string, unknown>;
    legacy.formatVersion = 4;
    const legacyTransaction = (legacy.transactions as Record<string, unknown>[])[0];
    if (!legacyTransaction) throw new Error("Expected version-four transaction fixture");
    delete legacyTransaction.chainChecksum;
    delete legacyTransaction.expectedRevision;

    const migrated = importProjectJson(JSON.stringify(legacy));
    expect(migrated.formatVersion).toBe(PORTABLE_FORMAT_VERSION);
    expect(migrated.transactions[0]?.chainChecksum).toMatch(/^fnv1a64:[0-9a-f]{16}$/u);
    expect(currentState(migrated)).toEqual(currentState(current));
    expect(() => assertProjectLedgerIntegrity(migrated)).not.toThrow();
  });

  it("strictly migrates schema-one embedded equipment from portable version two", () => {
    const state = createEmptyProject({
      projectId: "project:legacy",
      name: "Legacy",
      createdAt: NOW,
      actorId: "user:1",
    });
    const legacyEquipment = {
      id: "equipment:legacy",
      manufacturer: "User supplied manufacturer",
      model: "User supplied model",
      kind: "radio",
      revision: "datasheet-a",
      status: "draft",
      specifications: { throughputMbps: 100 },
      antennaPattern: [{ azimuthDeg: 0, attenuationDb: 0 }],
      provenance,
    };
    const legacyState = { ...state, schemaVersion: 1, equipment: [] };
    const legacyHead = { ...legacyState, equipment: [legacyEquipment] };
    const legacy = {
      format: PORTABLE_FORMAT,
      formatVersion: 2,
      transactions: [
        {
          id: "tx:legacy-equipment",
          commandChecksum: "fnv1a64:legacy",
          actorId: "user:1",
          actorType: "human",
          occurredAt: NOW,
          baseRevision: 0,
          committedRevision: 1,
          events: [
            {
              type: "entity.upserted",
              entityType: "equipment",
              after: legacyEquipment,
            },
          ],
        },
      ],
      snapshots: [
        {
          revision: 0,
          createdAt: NOW,
          checksum: checksum(legacyState),
          state: legacyState,
        },
        {
          revision: 1,
          createdAt: NOW,
          transactionId: "tx:legacy-equipment",
          checksum: checksum(legacyHead),
          state: legacyHead,
        },
      ],
    };
    const imported = importProjectJson(JSON.stringify(legacy));
    const binding = currentState(imported).equipment[0];
    expect(imported.formatVersion).toBe(PORTABLE_FORMAT_VERSION);
    expect(currentState(imported).schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(binding).toMatchObject({
      id: "equipment:legacy",
      displayName: "User supplied manufacturer User supplied model",
      catalogPin: { recordType: "product", recordId: "equipment:legacy", revision: 1 },
      overrides: {
        fields: {
          legacyRevision: "datasheet-a",
          specifications: { throughputMbps: 100 },
        },
      },
    });

    const unsafeLegacy = structuredClone(legacy);
    Object.assign(unsafeLegacy.snapshots[1]?.state.equipment[0] ?? {}, { copiedVendorFact: true });
    expect(() => importProjectJson(JSON.stringify(unsafeLegacy))).toThrow(
      "copiedVendorFact is not supported",
    );
  });

  it("is deterministic across insertion orders once state is committed", () => {
    const left = commitTransaction(
      initialLedger(),
      [
        { type: "put-entity", entityType: "site", entity: site("site:b") },
        { type: "put-entity", entityType: "site", entity: site("site:a") },
      ],
      metadata("tx:1"),
    );
    const right = commitTransaction(
      initialLedger(),
      [
        { type: "put-entity", entityType: "site", entity: site("site:a") },
        { type: "put-entity", entityType: "site", entity: site("site:b") },
      ],
      metadata("tx:1"),
    );
    expect(canonicalStringify(currentState(left))).toBe(canonicalStringify(currentState(right)));
    expect(left.snapshots[1]?.checksum).toBe(right.snapshots[1]?.checksum);
  });

  it("rejects tampering, unsafe keys, and configured size limits", () => {
    const ledger = commitTransaction(
      initialLedger(),
      [{ type: "put-entity", entityType: "site", entity: site("site:a") }],
      metadata("tx:1"),
    );
    const tampered = JSON.parse(exportProjectJson(ledger)) as {
      snapshots: { state: { project: { name: string } } }[];
    };
    const latest = tampered.snapshots.at(-1);
    if (latest) latest.state.project.name = "tampered";
    expect(() => importProjectJson(JSON.stringify(tampered))).toThrow(ProjectValidationError);
    const chainTampered = JSON.parse(exportProjectJson(ledger)) as {
      transactions: { actorId: string }[];
    };
    const firstTransaction = chainTampered.transactions[0];
    if (firstTransaction) firstTransaction.actorId = "attacker";
    expect(() => importProjectJson(JSON.stringify(chainTampered))).toThrow(ProjectValidationError);
    expect(() =>
      importProjectJson('{"format":"rfstudio.portable-project","__proto__":{}}'),
    ).toThrow("unsafe object key");
    expect(() => importProjectJson(exportProjectJson(ledger), { maxBytes: 10 })).toThrow(
      "byte limit",
    );
  });
});

describe("site import boundaries", () => {
  it("imports quoted CSV rows with optional engineering fields", () => {
    const csv = [
      "id,name,latitude,longitude,altitude_m,structure_height_m,address,tags",
      'a,"Mesa, North",35.1,-106.6,1600,30,"1 Main St",hub;licensed',
    ].join("\n");
    const sites = importSitesFromCsv(csv, { scenarioId: "baseline", provenance });
    expect(sites[0]).toMatchObject({
      id: "a",
      name: "Mesa, North",
      location: { latitude: 35.1, longitude: -106.6, altitudeM: 1600 },
      structureHeightM: 30,
      tags: ["hub", "licensed"],
    });
  });

  it("imports GeoJSON points and rejects non-point geometry", () => {
    const sites = importSitesFromGeoJson(
      {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "site:a",
            geometry: { type: "Point", coordinates: [-106.6, 35.1, 1600] },
            properties: { name: "Mesa", structure_height_m: 20 },
          },
        ],
      },
      { scenarioId: "baseline", provenance },
    );
    expect(sites[0]?.location).toEqual({ longitude: -106.6, latitude: 35.1, altitudeM: 1600 });
    expect(() =>
      importSitesFromGeoJson(
        {
          type: "FeatureCollection",
          features: [{ geometry: { type: "LineString", coordinates: [] }, properties: {} }],
        },
        { scenarioId: "baseline", provenance },
      ),
    ).toThrow("Point geometry");
  });
});
