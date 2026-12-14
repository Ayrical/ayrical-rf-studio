import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentSnapshot,
  exportProjectJson,
  listNamedRevisions,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import { FileProjectRepository } from "../src/repository.js";
import { mapToolError } from "../src/tool-errors.js";

const NOW = "2026-07-14T12:00:00.000Z";

function ledger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project-1",
      name: "Test Network",
      createdAt: NOW,
      actorId: "owner-1",
    }),
  );
}

describe("named revision persistence", () => {
  it("durably saves a marker transaction while ignoring an interrupted orphan temp", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-marker-"));
    const path = join(directory, "customer.rfstudio.json");
    const orphan = `${path}.interrupted.tmp`;
    try {
      await writeFile(path, exportProjectJson(ledger(), true), { mode: 0o600 });
      await writeFile(orphan, "partial marker write", { mode: 0o600 });
      const repository = new FileProjectRepository(path);
      const loaded = await repository.loadForUpdate();
      const marked = createNamedRevision(
        loaded.ledger,
        { name: "Agent review", scenarioId: "baseline" },
        {
          transactionId: "transaction:marker",
          actorId: "agent-7",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );

      await repository.save(marked, 0, loaded.contentSha256);

      const reopened = await repository.load();
      expect(currentSnapshot(reopened).revision).toBe(1);
      expect(listNamedRevisions(reopened)).toEqual([
        expect.objectContaining({ name: "Agent review", projectRevision: 0 }),
      ]);
      expect(await readFile(orphan, "utf8")).toBe("partial marker write");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves an external replacement made at the pre-commit boundary and retries cleanly", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-server-precommit-conflict-"));
    const path = join(directory, "customer.rfstudio.json");
    const base = ledger();
    const external = createNamedRevision(
      base,
      { name: "External writer", scenarioId: "baseline" },
      {
        transactionId: "transaction:external",
        actorId: "external-editor",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
      },
    );
    const externalBytes = exportProjectJson(external, true);
    let replaceAtBoundary = true;
    try {
      await writeFile(path, exportProjectJson(base, true), { mode: 0o600 });
      const repository = new FileProjectRepository(path, {
        beforeCommitValidation: async () => {
          if (!replaceAtBoundary) return;
          replaceAtBoundary = false;
          await writeFile(path, externalBytes, { mode: 0o600 });
        },
      });
      const loaded = await repository.loadForUpdate();
      const staleReplacement = createNamedRevision(
        loaded.ledger,
        { name: "Repository writer", scenarioId: "baseline" },
        {
          transactionId: "transaction:repository",
          actorId: "agent-7",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 0,
        },
      );

      const conflict = await repository
        .save(staleReplacement, 0, loaded.contentSha256)
        .then(() => undefined)
        .catch((error: unknown) => error);
      expect(mapToolError(conflict)).toMatchObject({
        code: "revision_conflict",
        retryable: true,
      });
      expect(await readFile(path, "utf8")).toBe(externalBytes);

      const reloaded = await repository.loadForUpdate();
      const retried = createNamedRevision(
        reloaded.ledger,
        { name: "Repository retry", scenarioId: "baseline" },
        {
          transactionId: "transaction:retry",
          actorId: "agent-7",
          actorType: "agent",
          occurredAt: NOW,
          expectedRevision: 1,
        },
      );
      await expect(repository.save(retried, 1, reloaded.contentSha256)).resolves.toBeUndefined();
      expect(currentSnapshot(await repository.load()).revision).toBe(2);
      expect(listNamedRevisions(await repository.load()).map(({ name }) => name)).toEqual([
        "External writer",
        "Repository retry",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
