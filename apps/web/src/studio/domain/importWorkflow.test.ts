import { previewImport, utf8Source } from "@ayrical-rf/import-core";
import { currentSnapshot, currentState, exportProjectJson } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { applyProjectImport, applySiteImport, SiteImportError } from "./importWorkflow";
import { reverseLastTransaction as reverseAsUser } from "./projectStore";

const NOW = "2026-07-14T18:00:00.000Z";

function sitePreview(csv = "id,name,lat,lon,address\ns1,West Ridge,39.2,-105.4,1 Ridge Rd\n") {
  return previewImport(utf8Source(csv, "sites.csv"), "csv", {
    mapping: {
      kind: "site",
      externalKey: "id",
      name: "name",
      latitude: "lat",
      longitude: "lon",
      address: "address",
    },
  });
}

function apply(ledger = createDemoLedger(), preview = sitePreview()) {
  return applySiteImport(ledger, preview, {
    actorId: "user:local",
    expectedRevision: currentSnapshot(ledger).revision,
    occurredAt: NOW,
    reason: "Import surveyed sites",
    scenarioId: "baseline",
    transactionId: `transaction:import:${currentSnapshot(ledger).revision}`,
  });
}

describe("desktop site import transaction", () => {
  it("applies every clean record atomically with source provenance and supports one-step undo", () => {
    const preview = sitePreview(
      "id,name,lat,lon,address\ns1,West Ridge,39.2,-105.4,1 Ridge Rd\ns2,East Ridge,39.3,-105.2,2 Ridge Rd\n",
    );
    const before = createDemoLedger();
    const result = apply(before, preview);
    const imported = currentState(result.ledger).sites.filter((site) =>
      result.createdSiteIds.includes(site.id),
    );
    expect(imported).toHaveLength(2);
    expect(imported[0]?.provenance).toMatchObject({
      method: "import",
      actorId: "user:local",
      source: `sha256:${preview.source.sha256}`,
    });
    expect(result.transaction.events).toHaveLength(2);

    const undone = reverseLastTransaction(result.ledger, "2026-07-14T18:01:00.000Z");
    expect(currentState(undone).sites).toEqual(currentState(before).sites);
    expect(undone.transactions.at(-1)?.revertsTransactionId).toBe(result.transaction.id);
  });

  it("rejects duplicate source IDs and leaves the original ledger byte-for-byte unchanged", () => {
    const before = createDemoLedger();
    const preview = sitePreview(
      "id,name,lat,lon,address\ns1,West Ridge,39.2,-105.4,One\ns1,Duplicate,39.3,-105.2,Two\n",
    );
    expect(preview.statistics.duplicateRecords).toBe(1);
    expect(() => apply(before, preview)).toThrow(SiteImportError);
    expect(exportProjectJson(before)).toBe(exportProjectJson(createDemoLedger()));
  });

  it("detects an existing stable ID and stale project revision before mutation", () => {
    const preview = sitePreview();
    const first = apply(createDemoLedger(), preview).ledger;
    expect(() => apply(first, preview)).toThrow(
      "Create-only import collides with 1 existing project entity",
    );
    expect(() =>
      applySiteImport(createDemoLedger(), preview, {
        actorId: "user:local",
        expectedRevision: 0,
        occurredAt: NOW,
        reason: "Stale preview",
        scenarioId: "baseline",
        transactionId: "transaction:stale",
      }),
    ).toThrow("project changed after preview");
  });
});

describe("desktop IP import transaction", () => {
  it("creates a missing interface, network prefix, and address atomically and undoes all three", () => {
    const before = createDemoLedger();
    const state = currentState(before);
    const device = state.devices[0];
    if (!device) throw new Error("Expected a demo device");
    const preview = previewImport(
      utf8Source(
        "id,address,prefix,device,interface\naddress:uplink,192.0.2.14,29,source-device,uplink0\n",
        "addresses.csv",
      ),
      "csv",
      {
        mapping: {
          kind: "ip",
          externalKey: "id",
          address: "address",
          prefixLength: "prefix",
          deviceExternalKey: "device",
          interfaceName: "interface",
        },
      },
    );
    const normalizedRecord = preview.records[0];
    if (normalizedRecord?.kind !== "ip" || !normalizedRecord.deviceExternalKey)
      throw new Error("Expected normalized IP device relationship");
    const result = applyProjectImport(before, preview, {
      actorId: "user:local",
      expectedRevision: currentSnapshot(before).revision,
      occurredAt: NOW,
      reason: "Import addressing plan",
      scenarioId: "baseline",
      transactionId: "transaction:import:ip",
      application: {
        kind: "ip",
        role: "management",
        parentIds: { [normalizedRecord.deviceExternalKey]: device.id },
        createMissingInterfaceAs: "ethernet",
      },
    });
    expect(result.createdByType).toEqual({ interface: 1, ipPrefix: 1, ipAddress: 1 });
    expect(result.transaction.events).toHaveLength(3);
    const after = currentState(result.ledger);
    const importedAddress = after.ipAddresses.find(({ id }) => id === normalizedRecord.externalKey);
    expect(importedAddress).toMatchObject({
      address: "192.0.2.14",
      role: "management",
    });
    expect(after.interfaces.find(({ id }) => id === importedAddress?.interfaceId)).toMatchObject({
      deviceId: device.id,
      name: "uplink0",
      kind: "ethernet",
    });
    expect(after.ipPrefixes.find(({ id }) => id === importedAddress?.prefixId)?.cidr).toBe(
      "192.0.2.8/29",
    );

    const undone = reverseLastTransaction(result.ledger, "2026-07-14T18:01:00.000Z");
    expect(currentState(undone)).toEqual(currentState(before));
  });
});

function reverseLastTransaction(ledger: Parameters<typeof reverseAsUser>[0], occurredAt: string) {
  return reverseAsUser(ledger, occurredAt, "signed-in-editor");
}
