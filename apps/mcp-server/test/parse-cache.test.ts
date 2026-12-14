import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentReadState,
  currentSnapshot,
  currentState,
  exportProjectJson,
  type ProjectLedger,
  type ProjectState,
  type Site,
} from "@ayrical-rf/project-core";
import { afterEach, describe, expect, it } from "vitest";
import { FileProjectRepository } from "../src/repository.js";

const NOW = "2026-07-14T12:00:00.000Z";

function provenance() {
  return { method: "manual" as const, actorId: "owner-1", recordedAt: NOW };
}

/**
 * A project large enough that parsing it is a measurable per-call cost, not a rounding error. The
 * single-character `marker` is embedded in every site name so two markers produce byte-identical
 * serialized sizes with different content — exercising the same-size-rewrite cache probe.
 */
function largeLedger(siteCount: number, marker = "a"): ProjectLedger {
  const state = createEmptyProject({
    projectId: "project-1",
    name: "Perf Network",
    createdAt: NOW,
    actorId: "owner-1",
  });
  const sites: Site[] = [];
  for (let index = 0; index < siteCount; index += 1) {
    sites.push({
      id: `site:${index}`,
      scenarioId: "baseline",
      name: `Site ${index} [${marker}] with a deliberately long descriptive label for bytes`,
      location: { latitude: 39 + (index % 1000) / 1e6, longitude: -104 - (index % 1000) / 1e6 },
      structureHeightM: 30 + (index % 50),
      tags: ["alpha", "bravo", "charlie"],
      provenance: provenance(),
    });
  }
  const populated: ProjectState = { ...state, sites };
  return createProjectLedger(populated);
}

const directories: string[] = [];

async function tempProject(ledger: ProjectLedger): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "rfstudio-parse-cache-"));
  directories.push(directory);
  const path = join(directory, "customer.rfstudio.json");
  await writeFile(path, exportProjectJson(ledger, true), { mode: 0o600 });
  return path;
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("FileProjectRepository parse cache", () => {
  it("serves a cache hit that is identical to a cold parse of the same bytes", async () => {
    const source = largeLedger(200);
    const path = await tempProject(source);

    const warm = new FileProjectRepository(path);
    const first = await warm.load();
    const second = await warm.load();

    // A cache hit must reuse the parse, not re-run it: the object identity proves no re-parse. If the
    // cache is removed or keyed wrongly, these are separate parses and this reference check fails.
    expect(second).toBe(first);

    // The cached parse must equal what a first-time (cold) reader of the same file sees. A separate
    // repository shares no cache, so this compares warm-hit output against a genuine cold parse.
    const cold = await new FileProjectRepository(path).load();
    expect(second).not.toBe(cold);
    expect(exportProjectJson(second, true)).toBe(exportProjectJson(cold, true));
    expect(currentSnapshot(second).revision).toBe(0);
  });

  it("re-parses after an external edit so a stale revision is never served", async () => {
    const path = await tempProject(largeLedger(50));
    const repository = new FileProjectRepository(path);

    const before = await repository.load();
    expect(before.snapshots[0]?.state.sites).toHaveLength(50);

    // An external editor replaces the file with different content and a different byte length. The
    // next read must reflect the new file. If the cache ignored the change it would return the stale
    // 50-site parse and this assertion would fail — that is exactly the stale read we must catch.
    await writeFile(path, exportProjectJson(largeLedger(73), true), { mode: 0o600 });

    const after = await repository.load();
    expect(after).not.toBe(before);
    expect(after.snapshots[0]?.state.sites).toHaveLength(73);
  });

  it("re-parses a same-size in-place rewrite so a stale ledger is never served", async () => {
    // Two ledgers whose serialized bytes differ but have the identical byte length.
    const original = exportProjectJson(largeLedger(40, "a"), true);
    const rewritten = exportProjectJson(largeLedger(40, "b"), true);
    expect(Buffer.byteLength(rewritten)).toBe(Buffer.byteLength(original));

    const path = await tempProject(largeLedger(40, "a"));
    const repository = new FileProjectRepository(path);
    const before = await repository.load();
    expect(before.snapshots[0]?.state.sites[0]?.name).toContain("[a]");

    // An in-place rewrite (writeFile truncates and reuses the inode) keeps device, inode, and byte
    // size identical; only the modification time advances. With a millisecond-precision probe a
    // same-millisecond rewrite would slip through and serve the stale parse. The nanosecond probe
    // must miss and re-parse — if it does not, this reads the stale "[a]" ledger and fails.
    await writeFile(path, rewritten, { mode: 0o600 });

    const after = await repository.load();
    expect(after).not.toBe(before);
    expect(after.snapshots[0]?.state.sites[0]?.name).toContain("[b]");
  });

  it("clears the cache after a committed write so the next read sees the new revision", async () => {
    const path = await tempProject(largeLedger(10));
    const repository = new FileProjectRepository(path);

    const loaded = await repository.loadForUpdate();
    expect(currentSnapshot(loaded.ledger).revision).toBe(0);

    const newSite: Site = {
      id: "site:new",
      scenarioId: "baseline",
      name: "Committed after warming the cache",
      location: { latitude: 40, longitude: -105 },
      structureHeightM: 42,
      tags: [],
      provenance: provenance(),
    };
    // Build revision 1 through the real commit path so checksums and the chain are valid on save.
    const next = commitTransaction(
      loaded.ledger,
      [{ type: "put-entity", entityType: "site", entity: newSite }],
      {
        transactionId: "transaction:add-site",
        actorId: "owner-1",
        actorType: "agent",
        occurredAt: NOW,
        expectedRevision: 0,
        reason: "add site after warming the cache",
      },
    );

    await repository.save(next, 0, loaded.contentSha256);

    const reloaded = await repository.load();
    // If the write path did not invalidate the warm cache, this read would still see revision 0.
    expect(currentSnapshot(reloaded).revision).toBe(1);
    expect(reloaded.snapshots.at(-1)?.state.sites).toHaveLength(11);
  });

  it("warm loads are measurably cheaper than repeated cold parses", {
    timeout: 30_000,
  }, async () => {
    const path = await tempProject(largeLedger(1_500));
    const iterations = 12;

    const coldStart = process.hrtime.bigint();
    for (let index = 0; index < iterations; index += 1) {
      // A fresh repository per iteration shares no cache: every load is a full cold parse.
      await new FileProjectRepository(path).load();
    }
    const coldMs = Number(process.hrtime.bigint() - coldStart) / 1e6;

    const warmRepository = new FileProjectRepository(path);
    await warmRepository.load(); // warm the cache once
    const warmStart = process.hrtime.bigint();
    for (let index = 0; index < iterations; index += 1) {
      await warmRepository.load();
    }
    const warmMs = Number(process.hrtime.bigint() - warmStart) / 1e6;

    process.stdout.write(
      `parse-cache bench: cold ${(coldMs / iterations).toFixed(2)} ms/load, ` +
        `warm ${(warmMs / iterations).toFixed(2)} ms/load\n`,
    );
    // The cache must remove the parse+hash cost. A very safe inequality still fails loudly if the
    // cache is removed or bypassed, without depending on absolute machine speed.
    expect(warmMs * 3).toBeLessThan(coldMs);
  });
});

describe("currentReadState", () => {
  it("returns a frozen view that equals currentState but avoids the clone", () => {
    const ledger = largeLedger(5);

    const view = currentReadState(ledger);
    const cloned = currentState(ledger);

    // The read view must be semantically identical to the defensively cloned state.
    expect(exportProjectJson(ledger, true)).toContain(view.project.id);
    expect(view).toStrictEqual(cloned);

    // Repeated read views of the same head reuse one frozen object; the clone is always fresh.
    expect(currentReadState(ledger)).toBe(view);
    expect(cloned).not.toBe(view);

    // Freezing enforces the read-only contract: accidental mutation of a read view throws rather
    // than silently corrupting a shared, cached ledger.
    expect(() => {
      (view.sites as Site[]).push(view.sites[0] as Site);
    }).toThrow();
    expect(Object.isFrozen(view)).toBe(true);
  });

  it("freezes nested arrays and objects even when the head state was only shallow-frozen", () => {
    const ledger = largeLedger(3);
    // Simulate a head state that is only shallow-frozen: the top object is frozen but its nested
    // arrays/objects are still mutable. A naive deepFreeze that early-returns on the frozen top
    // would leave view.sites writable and let a caller corrupt the shared snapshot.
    Object.freeze(currentSnapshot(ledger).state);

    const view = currentReadState(ledger);

    expect(Object.isFrozen(view.sites)).toBe(true);
    expect(Object.isFrozen(view.sites[0])).toBe(true);
    expect(() => {
      (view.sites[0] as Site).name = "mutated";
    }).toThrow();
    expect(() => {
      (view.sites as Site[]).push(view.sites[0] as Site);
    }).toThrow();
  });
});
