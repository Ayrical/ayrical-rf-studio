import type { ImportPreview, NormalizedIpRecord } from "@ayrical-rf/import-core";
import {
  checksum,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  RF_CALCULATION_RECORD_VERSION,
  RF_DESIGN_RECORD_VERSION,
  rfDependencyFingerprint,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { ImportCollisionError, importCommands, networkCidr, normalizedSite } from "../src/index.js";

function ip(address: string, addressFamily: 4 | 6, prefixLength?: number): NormalizedIpRecord {
  return {
    kind: "ip",
    externalKey: `ip:${address}`,
    externalKeyOrigin: "source",
    address,
    addressFamily,
    ...(prefixLength === undefined ? {} : { prefixLength }),
    sourceRecordIndex: 0,
  };
}

describe("project import application", () => {
  it("keeps newly imported sites planned instead of projecting them as online", () => {
    const preview = {
      accepted: true,
      format: "kml",
      source: { sha256: "a".repeat(64), byteLength: 10 },
      parserVersion: "kml@1",
      normalizationVersion: "normalize@1",
      mapping: { kind: "site", name: "name" },
      records: [],
      diagnostics: [],
      diagnosticsTruncated: false,
      statistics: {
        candidateRecords: 0,
        acceptedRecords: 0,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
    } as ImportPreview;
    const result = normalizedSite(
      {
        kind: "site",
        externalKey: "site:kml:test",
        externalKeyOrigin: "source",
        name: "Imported",
        latitudeDegrees: 40,
        longitudeDegrees: -105,
        sourceRecordIndex: 0,
      },
      "baseline",
      "user:test",
      "2026-07-14T00:00:01.000Z",
      preview,
    );
    expect(result.tags).toEqual(["planned"]);
  });

  it("derives exact IPv4 and IPv6 networks", () => {
    expect(networkCidr(ip("10.1.2.3", 4, 24))).toBe("10.1.2.0/24");
    expect(networkCidr(ip("2001:db8:1::abcd", 6, 64))).toBe("2001:db8:1:0:0:0:0:0/64");
    expect(networkCidr(ip("192.0.2.1", 4))).toBeUndefined();
  });

  it("requires explicit device parent assignment and role", () => {
    const state = createEmptyProject({
      projectId: "project:test",
      name: "Test",
      createdAt: "2026-07-14T00:00:00.000Z",
      actorId: "user:test",
      scenarioId: "baseline",
    });
    const scenario = state.scenarios[0];
    if (!scenario) throw new Error("Expected baseline scenario");
    state.sites.push({
      id: "site:one",
      scenarioId: "baseline",
      name: "One",
      location: { latitude: 40, longitude: -105 },
      tags: [],
      provenance: scenario.provenance,
    });
    const preview = {
      accepted: true,
      format: "csv",
      source: { sha256: "a".repeat(64), byteLength: 10 },
      parserVersion: "csv@1",
      normalizationVersion: "normalize@1",
      mapping: { kind: "device", name: "name", siteExternalKey: "site" },
      records: [
        {
          kind: "device",
          externalKey: "device:one",
          externalKeyOrigin: "source",
          name: "Router",
          siteExternalKey: "external-site",
          sourceRecordIndex: 0,
        },
      ],
      diagnostics: [],
      diagnosticsTruncated: false,
      statistics: {
        candidateRecords: 1,
        acceptedRecords: 1,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
    } as ImportPreview;
    expect(() =>
      importCommands(
        preview,
        state,
        "baseline",
        { kind: "device", role: "router", parentIds: {} },
        { mode: "create-only" },
        "user:test",
        "2026-07-14T00:00:01.000Z",
      ),
    ).toThrow(/has not been assigned/);
    expect(
      importCommands(
        preview,
        state,
        "baseline",
        {
          kind: "device",
          role: "router",
          parentIds: { "external-site": "site:one" },
        },
        { mode: "create-only" },
        "user:test",
        "2026-07-14T00:00:01.000Z",
      ),
    ).toMatchObject([{ entityType: "device", entity: { siteId: "site:one", role: "router" } }]);
  });

  it("independently refuses previews whose statistics hide a possible-duplicate diagnostic", () => {
    const state = createEmptyProject({
      projectId: "project:test",
      name: "Test",
      createdAt: "2026-07-14T00:00:00.000Z",
      actorId: "user:test",
      scenarioId: "baseline",
    });
    // A derived (row-excluded) preview supplies its own statistics. The atomic
    // gate must re-derive duplicate evidence from the diagnostics rather than
    // trust zeroed counts, so a surviving possible-duplicate can never apply.
    const preview = {
      accepted: true,
      format: "csv",
      source: { sha256: "a".repeat(64), byteLength: 10 },
      parserVersion: "csv@1",
      normalizationVersion: "normalize@1",
      mapping: { kind: "site", name: "name" },
      records: [
        {
          kind: "site",
          externalKey: "site:one",
          externalKeyOrigin: "source",
          name: "Site One",
          latitudeDegrees: 40,
          longitudeDegrees: -105,
          sourceRecordIndex: 0,
        },
      ],
      diagnostics: [
        {
          severity: "warning",
          code: "POSSIBLE_DUPLICATE_RECORD",
          message: "A preceding record has the same normalized identity.",
          recordIndex: 0,
        },
      ],
      diagnosticsTruncated: false,
      statistics: {
        candidateRecords: 1,
        acceptedRecords: 1,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
    } as ImportPreview;
    expect(() =>
      importCommands(
        preview,
        state,
        "baseline",
        { kind: "site" },
        { mode: "create-only" },
        "user:test",
        "2026-07-14T00:00:01.000Z",
      ),
    ).toThrow(/possible-duplicate/);
  });

  it("defaults policy behavior to create-only semantics and reports every collision", () => {
    const state = createEmptyProject({
      projectId: "project:test",
      name: "Test",
      createdAt: "2026-07-14T00:00:00.000Z",
      actorId: "user:test",
      scenarioId: "baseline",
    });
    const scenario = state.scenarios[0];
    if (!scenario) throw new Error("Expected baseline scenario");
    state.sites.push({
      id: "site:one",
      scenarioId: "baseline",
      name: "Existing",
      location: { latitude: 40, longitude: -105 },
      tags: [],
      provenance: scenario.provenance,
    });
    const preview = {
      accepted: true,
      format: "csv",
      source: { sha256: "a".repeat(64), byteLength: 10 },
      parserVersion: "csv@1",
      normalizationVersion: "normalize@1",
      mapping: { kind: "site", name: "name", latitude: "lat", longitude: "lon" },
      records: [
        {
          kind: "site",
          externalKey: "site:one",
          externalKeyOrigin: "source",
          name: "Imported",
          latitudeDegrees: 41,
          longitudeDegrees: -104,
          sourceRecordIndex: 0,
        },
      ],
      diagnostics: [],
      diagnosticsTruncated: false,
      statistics: {
        candidateRecords: 1,
        acceptedRecords: 1,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
    } as ImportPreview;
    let collision: ImportCollisionError | undefined;
    try {
      importCommands(
        preview,
        state,
        "baseline",
        { kind: "site" },
        { mode: "create-only" },
        "user:test",
        "2026-07-14T00:00:01.000Z",
      );
    } catch (error) {
      if (error instanceof ImportCollisionError) collision = error;
      else throw error;
    }
    expect(collision?.collisions).toEqual([
      expect.objectContaining({ entityType: "site", entityId: "site:one" }),
    ]);

    expect(() =>
      importCommands(
        preview,
        state,
        "baseline",
        { kind: "site" },
        {
          mode: "update",
          expectedPriorChecksums: { "site:site:one": "fnv1a64:0000000000000000" },
          mergeReason: "Reviewed coordinate correction",
        },
        "user:test",
        "2026-07-14T00:00:01.000Z",
      ),
    ).toThrow(/precondition failed/u);

    const commands = importCommands(
      preview,
      state,
      "baseline",
      { kind: "site" },
      {
        mode: "update",
        expectedPriorChecksums: { "site:site:one": checksum(state.sites[0]) },
        mergeReason: "Reviewed coordinate correction",
      },
      "user:test",
      "2026-07-14T00:00:01.000Z",
    );
    expect(commands).toMatchObject([
      {
        entityType: "site",
        entity: {
          name: "Imported",
          provenance: { notes: expect.stringContaining("Reviewed coordinate correction") },
        },
      },
    ]);
  });

  it("invalidates a complete RF calculation when an update import changes endpoint coordinates", () => {
    const state = createEmptyProject({
      projectId: "project:rf-import",
      name: "RF import",
      createdAt: "2026-07-14T00:00:00.000Z",
      actorId: "user:test",
      scenarioId: "baseline",
    });
    const scenario = state.scenarios[0];
    if (!scenario) throw new Error("Fixture scenario unavailable");
    const { provenance } = scenario;
    state.sites.push(
      {
        id: "site:a",
        scenarioId: "baseline",
        name: "A",
        location: { latitude: 40, longitude: -105 },
        tags: [],
        provenance,
      },
      {
        id: "site:b",
        scenarioId: "baseline",
        name: "B",
        location: { latitude: 40.1, longitude: -104.9 },
        tags: [],
        provenance,
      },
    );
    state.rfLinks.push({
      id: "link:ab",
      scenarioId: "baseline",
      name: "A-B",
      kind: "licensed-microwave",
      endpointA: { siteId: "site:a", antennaHeightM: 20 },
      endpointB: { siteId: "site:b", antennaHeightM: 20 },
      frequencyMHz: 11_000,
      channelWidthMHz: 40,
      state: "proposed",
      provenance,
    });
    const fingerprint = rfDependencyFingerprint(state, "link:ab");
    if (!fingerprint) throw new Error("Fixture dependency fingerprint unavailable");
    state.rfDesigns.push({
      id: "design:ab",
      recordVersion: RF_DESIGN_RECORD_VERSION,
      revision: 1,
      scenarioId: "baseline",
      rfLinkId: "link:ab",
      dependencyFingerprint: fingerprint,
      name: "A-B design",
      status: "ready",
      endpointA: { radio: {}, antenna: {} },
      endpointB: { radio: {}, antenna: {} },
      path: { frequencyMHz: 11_000, distanceKm: 14 },
      requestedModels: ["free-space-path-loss"],
      missingInputs: [],
      references: [],
      provenance,
    });
    const inputs = { distanceMeters: 14_000, frequencyHz: 11_000_000_000 };
    state.rfCalculations.push({
      id: "calculation:ab",
      recordVersion: RF_CALCULATION_RECORD_VERSION,
      scenarioId: "baseline",
      rfLinkId: "link:ab",
      designId: "design:ab",
      designRevision: 1,
      dependencyFingerprint: fingerprint,
      model: { id: "free-space-path-loss", version: "1", implementation: "fixture" },
      status: "complete",
      inputs,
      inputChecksum: sha256Checksum(inputs),
      outputs: { pathLossDb: 136 },
      missingInputs: [],
      warnings: [],
      references: [],
      calculatedAt: "2026-07-14T00:00:00.000Z",
      provenance,
    });
    const preview = {
      accepted: true,
      format: "csv",
      source: { sha256: "b".repeat(64), byteLength: 10 },
      parserVersion: "csv@1",
      normalizationVersion: "normalize@1",
      mapping: { kind: "site", name: "name", latitude: "lat", longitude: "lon" },
      records: [
        {
          kind: "site",
          externalKey: "site:b",
          externalKeyOrigin: "source",
          name: "B corrected",
          latitudeDegrees: 40.2,
          longitudeDegrees: -104.8,
          sourceRecordIndex: 0,
        },
      ],
      diagnostics: [],
      diagnosticsTruncated: false,
      statistics: {
        candidateRecords: 1,
        acceptedRecords: 1,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
    } as ImportPreview;
    const commands = importCommands(
      preview,
      state,
      "baseline",
      { kind: "site" },
      {
        mode: "update",
        expectedPriorChecksums: { "site:site:b": checksum(state.sites[1]) },
        mergeReason: "Surveyed coordinate correction",
      },
      "user:importer",
      "2026-07-14T00:01:00.000Z",
    );
    const updated = commitTransaction(createProjectLedger(state), commands, {
      transactionId: "tx:coordinate-import",
      actorId: "user:importer",
      actorType: "human",
      occurredAt: "2026-07-14T00:01:00.000Z",
      reason: "Import surveyed endpoint coordinates",
    });
    expect(currentState(updated).rfCalculations[0]?.status).toBe("stale");
  });
});
