import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionScope } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";

const NOW = "2026-07-14T12:00:00.000Z";

function baseLedger(includeDesignScenario = false) {
  const ledger = createProjectLedger(
    createEmptyProject({
      projectId: "project-1",
      name: "Topology test",
      createdAt: NOW,
      actorId: "owner",
    }),
  );
  if (!includeDesignScenario) return ledger;
  return commitTransaction(
    ledger,
    [
      {
        type: "put-entity",
        entityType: "scenario",
        entity: {
          id: "design-b",
          name: "Private design",
          state: "draft",
          provenance: { method: "manual", actorId: "owner", recordedAt: NOW },
        },
      },
    ],
    {
      transactionId: "seed-design",
      actorId: "owner",
      actorType: "human",
      occurredAt: NOW,
      expectedRevision: 0,
    },
  );
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "agent-topology",
    readOnly: false,
    features: new Set(["projects", "topology", "rf", "history"]),
    projectRef: "project-1",
    ...overrides,
  };
}

function site(id: string, scenarioId = "baseline") {
  return {
    id,
    scenarioId,
    name: `${scenarioId}-${id}`,
    location: id.endsWith("a")
      ? { latitude: 41.8781, longitude: -87.6298 }
      : { latitude: 41.95, longitude: -87.7 },
    tags: [],
  };
}

async function seedGraph(service: PlannerMcpService, startingRevision = 0) {
  let revision = startingRevision;
  for (const id of ["site-a", "site-b"]) {
    await service.createSite({
      expected_revision: revision++,
      idempotency_key: `site-${id}-${startingRevision}`,
      reason: "Seed endpoint",
      site: site(id),
    });
  }
  for (const [id, siteId] of [
    ["device-a", "site-a"],
    ["device-b", "site-b"],
  ] as const) {
    await service.createDevice({
      expected_revision: revision++,
      idempotency_key: `device-${id}-${startingRevision}`,
      reason: "Seed radio",
      device: {
        id,
        scenarioId: "baseline",
        siteId,
        name: id,
        role: "radio",
      },
    });
  }
  for (const [id, deviceId] of [
    ["interface-a", "device-a"],
    ["interface-b", "device-b"],
  ] as const) {
    await service.createInterface({
      expected_revision: revision++,
      idempotency_key: `interface-${id}-${startingRevision}`,
      reason: "Seed radio interface",
      interface: { id, deviceId, name: "radio0", kind: "wireless", vlanIds: [101] },
    });
  }
  await service.createIpPrefix({
    expected_revision: revision++,
    idempotency_key: `prefix-${startingRevision}`,
    reason: "Seed management prefix",
    ip_prefix: {
      id: "prefix-1",
      scenarioId: "baseline",
      cidr: "10.1.0.0/24",
      name: "Management",
      vlanId: 101,
    },
  });
  await service.createIpAddress({
    expected_revision: revision++,
    idempotency_key: `address-${startingRevision}`,
    reason: "Seed management address",
    ip_address: {
      id: "address-a",
      address: "10.1.0.10",
      interfaceId: "interface-a",
      prefixId: "prefix-1",
      role: "management",
    },
  });
  await service.createRfLink({
    expected_revision: revision++,
    idempotency_key: `rf-${startingRevision}`,
    reason: "Seed stored RF link",
    rf_link: {
      id: "rf-1",
      scenarioId: "baseline",
      name: "A to B",
      kind: "ptp",
      endpointA: {
        siteId: "site-a",
        deviceId: "device-a",
        interfaceId: "interface-a",
        antennaHeightM: 30,
      },
      endpointB: {
        siteId: "site-b",
        deviceId: "device-b",
        interfaceId: "interface-b",
        antennaHeightM: 30,
      },
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      txPowerDbm: 20,
      targetAvailabilityPercent: 99.999,
      state: "proposed",
    },
  });
  return revision;
}

describe("topology and RF audited service", () => {
  it("creates, lists, gets, updates, retries, exactly reverts, and honestly calculates a graph", async () => {
    const repository = new InMemoryProjectRepository(baseLedger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const revision = await seedGraph(service);

    await expect(service.listDevices({ site_id: "site-a" })).resolves.toMatchObject({
      count: 1,
      devices: [{ id: "device-a" }],
    });
    await expect(service.listInterfaces({ scenario_ref: "baseline" })).resolves.toMatchObject({
      count: 2,
    });
    await expect(service.getIpAddress({ address_id: "address-a" })).resolves.toMatchObject({
      ip_address: { address: "10.1.0.10", prefixId: "prefix-1" },
    });
    await expect(service.getRfLink({ rf_link_id: "rf-1" })).resolves.toMatchObject({
      rf_link: { frequencyMHz: 11_000 },
    });

    const stored = await service.calculateStoredRfLink({ rf_link_id: "rf-1" });
    expect(stored).toMatchObject({
      revision,
      free_space_path_loss: { calculation: { id: "free-space-path-loss" } },
      link_budget: null,
      availability: null,
    });
    expect(stored.missing_inputs).toEqual(
      expect.arrayContaining(["terrain_profile", "receiver_antenna_gain_dbi"]),
    );
    expect(JSON.stringify(stored)).not.toContain("99.999% availability");

    const before = currentState(await repository.load()).devices.find(
      ({ id }) => id === "device-a",
    );
    const request = {
      expected_revision: revision,
      idempotency_key: "rename-device",
      reason: "Apply field label",
      device_id: "device-a",
      patch: { name: "North radio", firmwareVersion: "1.2.3" },
    };
    const updated = await service.updateDevice(request);
    expect((await service.updateDevice(request)).idempotent_replay).toBe(true);
    expect(updated.reversal.arguments).toEqual({
      transaction_id: updated.transaction.id,
      expected_revision: revision + 1,
      idempotency_key: `revert:${updated.transaction.id}`,
      reason: `Revert transaction ${updated.transaction.id}`,
    });
    await service.revertTransaction({
      expected_revision: revision + 1,
      idempotency_key: "undo-device-update",
      reason: "Restore exact previous record",
      transaction_id: updated.transaction.id,
    });
    expect(
      currentState(await repository.load()).devices.find(({ id }) => id === "device-a"),
    ).toEqual(before);
  });

  it("rejects missing/cross-parent references, dependency deletions, stale writes, and key reuse", async () => {
    const repository = new InMemoryProjectRepository(baseLedger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const revision = await seedGraph(service);

    await expect(
      service.createDevice({
        expected_revision: revision,
        idempotency_key: "missing-site",
        reason: "Must fail",
        device: {
          id: "bad-device",
          scenarioId: "baseline",
          siteId: "missing",
          name: "Bad",
          role: "radio",
        },
      }),
    ).rejects.toThrow("Site 'missing' was not found");
    await expect(
      service.createRfLink({
        expected_revision: revision,
        idempotency_key: "wrong-device-site",
        reason: "Must fail",
        rf_link: {
          id: "bad-rf",
          scenarioId: "baseline",
          name: "Bad",
          kind: "ptp",
          endpointA: { siteId: "site-a", deviceId: "device-b", antennaHeightM: 10 },
          endpointB: { siteId: "site-b", antennaHeightM: 10 },
          frequencyMHz: 5_800,
          channelWidthMHz: 20,
          state: "proposed",
        },
      }),
    ).rejects.toThrow("belongs to another site");
    await expect(
      service.deleteSite({
        expected_revision: revision,
        idempotency_key: "delete-parent-site",
        reason: "Must fail",
        site_id: "site-a",
      }),
    ).rejects.toThrow("referenced by device");
    await expect(
      service.deleteDevice({
        expected_revision: revision,
        idempotency_key: "delete-parent-device",
        reason: "Must fail",
        device_id: "device-a",
      }),
    ).rejects.toThrow("referenced by interface");
    await expect(
      service.deleteInterface({
        expected_revision: revision,
        idempotency_key: "delete-parent-interface",
        reason: "Must fail",
        interface_id: "interface-a",
      }),
    ).rejects.toThrow("referenced by IP address");
    await expect(
      service.deleteIpPrefix({
        expected_revision: revision,
        idempotency_key: "delete-parent-prefix",
        reason: "Must fail",
        prefix_id: "prefix-1",
      }),
    ).rejects.toThrow("referenced by IP address");
    await expect(
      service.updateIpAddress({
        expected_revision: revision - 1,
        idempotency_key: "stale-address",
        reason: "Must fail",
        address_id: "address-a",
        patch: { role: "primary" },
      }),
    ).rejects.toThrow(`Expected revision ${revision - 1}, but current revision is ${revision}`);

    const deleted = await service.deleteRfLink({
      expected_revision: revision,
      idempotency_key: "delete-rf-once",
      reason: "Remove design link",
      rf_link_id: "rf-1",
    });
    expect(
      (
        await service.deleteRfLink({
          expected_revision: revision,
          idempotency_key: "delete-rf-once",
          reason: "Remove design link",
          rf_link_id: "rf-1",
        })
      ).idempotent_replay,
    ).toBe(true);
    await expect(
      service.deleteRfLink({
        expected_revision: revision + 1,
        idempotency_key: "delete-rf-once",
        reason: "Different request",
        rf_link_id: "another-link",
      }),
    ).rejects.toThrow("idempotency_key was already used");
    await service.revertTransaction({
      expected_revision: revision + 1,
      idempotency_key: "undo-rf-delete",
      reason: "Restore deleted link",
      transaction_id: deleted.transaction.id,
    });
    expect(currentState(await repository.load()).rfLinks).toHaveLength(1);
  });

  it("returns the FCC 11 GHz width warning without rejecting the RF link update", async () => {
    // The write receipt is shared by MCP and CLI. Keeping the warning in its existing string array
    // makes the legal caveat visible to both clients while the committed transaction proves it is
    // advisory for waiver or special-authorization workflows.
    const repository = new InMemoryProjectRepository(baseLedger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    const revision = await seedGraph(service);

    const updated = await service.updateRfLink({
      expected_revision: revision,
      idempotency_key: "fcc-width-advisory",
      reason: "Record a specially authorized width",
      rf_link_id: "rf-1",
      patch: { channelWidthMHz: 112 },
    });

    expect(updated.committed_revision).toBe(revision + 1);
    expect(updated.warnings).toEqual([
      expect.stringContaining(
        "112 MHz is not FCC-authorized in the US 11 GHz (10.7–11.7 GHz) band",
      ),
    ]);
    await expect(service.getRfLink({ rf_link_id: "rf-1" })).resolves.toMatchObject({
      rf_link: { channelWidthMHz: 112 },
    });
  });

  it("updates every nested entity and restores a dependency-safe deletion chain exactly", async () => {
    const repository = new InMemoryProjectRepository(baseLedger());
    const service = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    await seedGraph(service);
    const original = currentState(await repository.load());
    let revision = currentSnapshot(await repository.load()).revision;

    const updates = [
      await service.updateInterface({
        expected_revision: revision++,
        idempotency_key: "update-interface",
        reason: "Apply surveyed MAC",
        interface_id: "interface-a",
        patch: { name: "radio-primary", macAddress: "02:00:00:00:00:01" },
      }),
      await service.updateIpPrefix({
        expected_revision: revision++,
        idempotency_key: "update-prefix",
        reason: "Apply IPAM label",
        prefix_id: "prefix-1",
        patch: { name: "Operations management", vrf: "management" },
      }),
      await service.updateIpAddress({
        expected_revision: revision++,
        idempotency_key: "update-address",
        reason: "Set primary role",
        address_id: "address-a",
        patch: { role: "primary" },
      }),
      await service.updateRfLink({
        expected_revision: revision++,
        idempotency_key: "update-rf",
        reason: "Apply coordinated channel width",
        rf_link_id: "rf-1",
        patch: { name: "North to South", channelWidthMHz: 30 },
      }),
    ];
    expect(updates.every(({ transaction }) => transaction.actorId === "agent-topology")).toBe(true);

    for (const [index, update] of [...updates].reverse().entries()) {
      await service.revertTransaction({
        expected_revision: revision++,
        idempotency_key: `revert-nested-update-${index}`,
        reason: "Restore exact nested record",
        transaction_id: update.transaction.id,
      });
    }
    expect(currentState(await repository.load())).toEqual(original);

    const deletions = [];
    deletions.push(
      await service.deleteIpAddress({
        expected_revision: revision++,
        idempotency_key: "delete-address-chain",
        reason: "Remove leaf first",
        address_id: "address-a",
      }),
    );
    deletions.push(
      await service.deleteIpPrefix({
        expected_revision: revision++,
        idempotency_key: "delete-prefix-chain",
        reason: "Remove now-unreferenced prefix",
        prefix_id: "prefix-1",
      }),
    );
    deletions.push(
      await service.deleteRfLink({
        expected_revision: revision++,
        idempotency_key: "delete-rf-chain",
        reason: "Remove link dependency",
        rf_link_id: "rf-1",
      }),
    );
    deletions.push(
      await service.deleteInterface({
        expected_revision: revision++,
        idempotency_key: "delete-interface-chain",
        reason: "Remove now-unreferenced interface",
        interface_id: "interface-a",
      }),
    );
    deletions.push(
      await service.deleteDevice({
        expected_revision: revision++,
        idempotency_key: "delete-device-chain",
        reason: "Remove now-unreferenced device",
        device_id: "device-a",
      }),
    );
    deletions.push(
      await service.deleteSite({
        expected_revision: revision++,
        idempotency_key: "delete-site-chain",
        reason: "Remove now-unreferenced site",
        site_id: "site-a",
      }),
    );
    expect(currentState(await repository.load())).toMatchObject({
      sites: [{ id: "site-b" }],
      devices: [{ id: "device-b" }],
      interfaces: [{ id: "interface-b" }],
      ipPrefixes: [],
      ipAddresses: [],
      rfLinks: [],
    });

    for (const [index, deletion] of [...deletions].reverse().entries()) {
      await service.revertTransaction({
        expected_revision: revision++,
        idempotency_key: `revert-deletion-chain-${index}`,
        reason: "Restore exact deleted record",
        transaction_id: deletion.transaction.id,
      });
    }
    expect(currentState(await repository.load())).toEqual(original);
  });

  it("derives scenario scope through parents and redacts every out-of-scope topology record", async () => {
    const repository = new InMemoryProjectRepository(baseLedger(true));
    const unscoped = new PlannerMcpService({ repository, scope: scope(), now: () => NOW });
    let revision = currentSnapshot(await repository.load()).revision;
    await unscoped.createSite({
      expected_revision: revision++,
      idempotency_key: "baseline-private-looking",
      reason: "Seed baseline",
      site: site("site-a"),
    });
    await unscoped.createSite({
      expected_revision: revision++,
      idempotency_key: "design-private",
      reason: "Seed private scenario",
      site: site("private-a", "design-b"),
    });
    await unscoped.createDevice({
      expected_revision: revision++,
      idempotency_key: "private-device",
      reason: "Seed private device",
      device: {
        id: "private-device",
        scenarioId: "design-b",
        siteId: "private-a",
        name: "Secret customer router",
        role: "router",
      },
    });
    await unscoped.createInterface({
      expected_revision: revision,
      idempotency_key: "private-interface",
      reason: "Seed private interface",
      interface: {
        id: "private-interface",
        deviceId: "private-device",
        name: "secret0",
        kind: "ethernet",
        vlanIds: [],
      },
    });

    const baseline = new PlannerMcpService({
      repository,
      scope: scope({ scenarioRef: "baseline" }),
      now: () => NOW,
    });
    for (const response of [
      await baseline.listSites({}),
      await baseline.listDevices({}),
      await baseline.listInterfaces({}),
      await baseline.listIpAddresses({}),
    ]) {
      expect(JSON.stringify(response)).not.toContain("private");
      expect(JSON.stringify(response)).not.toContain("Secret customer router");
    }
    await expect(baseline.getDevice({ device_id: "private-device" })).rejects.toThrow(
      "scoped to scenario 'baseline'",
    );
    await expect(baseline.getInterface({ interface_id: "private-interface" })).rejects.toThrow(
      "scoped to scenario 'baseline'",
    );
  });

  it("rechecks feature, read-only, project, and scenario authorization inside handlers", async () => {
    const repository = new InMemoryProjectRepository(baseLedger());
    const readOnly = new PlannerMcpService({
      repository,
      scope: scope({ readOnly: true }),
      now: () => NOW,
    });
    await expect(
      readOnly.createIpPrefix({
        expected_revision: 0,
        idempotency_key: "blocked",
        reason: "Must fail",
        ip_prefix: { id: "p", scenarioId: "baseline", cidr: "10.0.0.0/24" },
      }),
    ).rejects.toThrow("read-only");
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ features: new Set(["projects"]) }),
      }).listDevices({}),
    ).rejects.toThrow("Feature group 'topology' is disabled");
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ projectRef: "wrong" }),
      }).listRfLinks({}),
    ).rejects.toThrow("scoped to project 'wrong'");
    await expect(
      new PlannerMcpService({
        repository,
        scope: scope({ scenarioRef: "baseline" }),
      }).listIpPrefixes({ scenario_ref: "design-b" }),
    ).rejects.toThrow("scoped to scenario 'baseline'");
  });
});

describe("topology MCP protocol contract", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => Promise.all(cleanup.splice(0).map((close) => close())));

  async function clientFor(connectionScope: ConnectionScope) {
    const repository = new InMemoryProjectRepository(baseLedger());
    const server = createPlannerMcpServer({ repository, scope: connectionScope, now: () => NOW });
    const client = new Client({ name: "topology-contract", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return { client, repository };
  }

  it("advertises strict topology/RF schemas and omits every write in read-only mode", async () => {
    const { client } = await clientFor(scope({ readOnly: true }));
    const tools = (await client.listTools()).tools;
    const names = tools.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_devices",
        "get_interface",
        "list_ip_prefixes",
        "get_ip_address",
        "list_rf_links",
        "list_rf_designs",
        "get_rf_design",
        "list_rf_calculations",
        "get_rf_calculation",
        "calculate_stored_rf_link",
      ]),
    );
    expect(names.some((name) => /^(create|update|delete)_/u.test(name))).toBe(false);
    expect(names.some((name) => name.includes("calculate_and_persist"))).toBe(false);
    const stored = tools.find(({ name }) => name === "calculate_stored_rf_link");
    expect(stored?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it("requires write envelopes and rejects invalid nested input before mutation", async () => {
    const { client, repository } = await clientFor(scope());
    const tools = (await client.listTools()).tools;
    const createDevice = tools.find(({ name }) => name === "create_device");
    expect(createDevice?.inputSchema).toMatchObject({
      type: "object",
      required: ["expected_revision", "idempotency_key", "reason", "device"],
    });
    const persistedBudget = tools.find(
      ({ name }) => name === "calculate_and_persist_scalar_link_budget",
    );
    expect(persistedBudget?.inputSchema).toMatchObject({
      type: "object",
      required: expect.arrayContaining([
        "expected_revision",
        "idempotency_key",
        "reason",
        "calculation_id",
        "design_id",
      ]),
    });
    const result = await client.callTool({
      name: "create_interface",
      arguments: {
        expected_revision: 0,
        idempotency_key: "bad-interface",
        reason: "Must reject invalid values",
        interface: {
          id: "interface-bad",
          deviceId: "device-missing",
          name: "bad",
          kind: "ethernet",
          mtu: 1,
          vlanIds: [5000],
          unexpected: "not allowed",
        },
      },
    });
    expect(result.isError).toBe(true);
    expect(currentSnapshot(await repository.load()).revision).toBe(0);
  });
});
