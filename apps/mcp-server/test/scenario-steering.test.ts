import { readFile } from "node:fs/promises";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
  exportProjectJson,
  IMPLICIT_BASELINE_WRITE_WARNING,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import { ServiceContext } from "../src/service-runtime.js";

const NOW = "2026-08-25T12:00:00.000Z";

function repository() {
  return new InMemoryProjectRepository(
    createProjectLedger(
      createEmptyProject({
        projectId: "steering-project",
        name: "Scenario steering fixture",
        createdAt: NOW,
        actorId: "fixture-owner",
      }),
    ),
  );
}

function scope(actorId: string, overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId,
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "steering-project",
    ...overrides,
  };
}

function siteArguments(
  revision: number,
  key: string,
  id: string,
  scenarioId?: string,
): Record<string, unknown> {
  return {
    expected_revision: revision,
    idempotency_key: key,
    reason: `Create ${id}`,
    site: {
      id,
      ...(scenarioId === undefined ? {} : { scenarioId }),
      name: id,
      location: { latitude: 40, longitude: -105 },
      tags: [],
    },
  };
}

const CSV_SOURCE = {
  encoding: "utf8" as const,
  file_name: "preview.csv",
  content: "id,name,latitude,longitude\npreview,Preview site,40,-105\n",
};

const SITE_MAPPING = {
  kind: "site" as const,
  externalKey: "id",
  name: "name",
  latitude: "latitude",
  longitude: "longitude",
};

describe("scenario-first write steering", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  async function connect(project: InMemoryProjectRepository, connectionScope: ConnectionScope) {
    const server = createPlannerMcpServer({
      repository: project,
      scope: connectionScope,
      now: () => NOW,
    });
    const client = new Client({ name: "scenario-steering-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("labels the sole-baseline carve-out and keeps explicit baseline intent silent", async () => {
    const project = repository();
    const client = await connect(project, scope("steering-agent"));
    const implicit = await client.callTool({
      name: "create_site",
      arguments: siteArguments(0, "implicit-baseline", "site:implicit"),
    });
    expect(implicit.isError, JSON.stringify(implicit)).not.toBe(true);
    expect(implicit.structuredContent).toMatchObject({
      committed_revision: 1,
      warnings: [IMPLICIT_BASELINE_WRITE_WARNING],
    });

    await client.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 1,
        idempotency_key: "add-alternative",
        reason: "Create a review branch",
        scenario: { id: "alternative", name: "Alternative" },
      },
    });
    const explicit = await client.callTool({
      name: "create_site",
      arguments: siteArguments(2, "explicit-baseline", "site:explicit", "baseline"),
    });
    expect(explicit.isError, JSON.stringify(explicit)).not.toBe(true);
    expect(explicit.structuredContent).toMatchObject({ committed_revision: 3, warnings: [] });
  });

  it("refuses an implicit baseline write once the project has another scenario", async () => {
    const project = repository();
    const client = await connect(project, scope("steering-agent"));
    await client.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 0,
        idempotency_key: "multi-scenario",
        reason: "Create another scenario",
        scenario: { id: "alternative", name: "Alternative" },
      },
    });
    const refused = await client.callTool({
      name: "create_site",
      arguments: siteArguments(1, "implicit-multi", "site:refused"),
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toEqual({
      code: "scenario_required",
      message:
        'This project has multiple scenarios. Create or clone a scenario and write there, or pass scenario_ref: "baseline" to edit main deliberately.',
      retryable: false,
      reasons: [
        { kind: "create_or_clone_scenario" },
        { kind: "explicit_baseline_required", scenario_ref: "baseline" },
      ],
    });
    expect(currentSnapshot(await project.load()).revision).toBe(1);
  });

  it("keeps a fresh two-pass LPP bootstrap in baseline and labels both writes", async () => {
    const project = repository();
    const service = new PlannerMcpService({
      repository: project,
      scope: scope("bootstrap-agent"),
      now: () => NOW,
    });
    const bytes = await readFile(
      new URL(
        "../../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
        import.meta.url,
      ),
    );
    const source = {
      encoding: "base64" as const,
      file_name: "bootstrap.lpp",
      content: bytes.toString("base64"),
    };
    const sites = await service.applyImport({
      format: "lpp",
      source,
      mapping: { kind: "site", name: "places.attrs.name" },
      expected_revision: 0,
      idempotency_key: "bootstrap-sites",
      reason: "Bootstrap LINKPlanner sites",
    });
    const links = await service.applyImport({
      format: "lpp",
      source,
      mapping: { kind: "link", name: "links.attrs.name" },
      application: { kind: "link", linkKind: "ptp" },
      expected_revision: 1,
      idempotency_key: "bootstrap-links",
      reason: "Bootstrap LINKPlanner links",
    });
    expect(sites.warnings).toContain(IMPLICIT_BASELINE_WRITE_WARNING);
    expect(links.warnings).toContain(IMPLICIT_BASELINE_WRITE_WARNING);
    expect(sites.applied_import.scenario_ref).toBe("baseline");
    expect(links.applied_import.scenario_ref).toBe("baseline");
    expect(currentState(await project.load())).toMatchObject({
      scenarios: [expect.objectContaining({ id: "baseline" })],
      sites: expect.any(Array),
      rfLinks: expect.any(Array),
    });
  });

  it("enforces durable actor ownership in branch mode and exposes scenario tools", async () => {
    const project = repository();
    const branchScope = scope("branch-agent", { scenarioMode: "branch" });
    const branch = await connect(project, branchScope);
    expect((await branch.listTools()).tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "create_scenario",
        "clone_scenario",
        "compare_scenarios",
        "restore_scenario_from_revision",
      ]),
    );
    expect(
      (await branch.callTool({ name: "get_project", arguments: {} })).structuredContent,
    ).toMatchObject({
      scenarios: [expect.objectContaining({ id: "baseline" })],
      scope: { scenario_ref: null, scenario_mode: "branch" },
    });

    const created = await branch.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 0,
        idempotency_key: "branch-owned",
        reason: "Create owned branch",
        scenario: { id: "agent-work", name: "Agent work" },
      },
    });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const ownedWrite = await branch.callTool({
      name: "create_site",
      arguments: siteArguments(1, "owned-write", "site:owned", "agent-work"),
    });
    expect(ownedWrite.isError, JSON.stringify(ownedWrite)).not.toBe(true);

    for (const [id, scenarioId] of [
      ["site:baseline-refused", "baseline"],
      ["site:missing-refused", undefined],
    ] as const) {
      const refused = await branch.callTool({
        name: "create_site",
        arguments: siteArguments(2, id, id, scenarioId),
      });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({
        code: "scenario_required",
        reasons: [
          { kind: "owned_scenario_required", actor_id: "branch-agent" },
          { kind: "unscoped_connection_required" },
        ],
      });
    }

    const other = await connect(project, scope("other-agent"));
    const otherScenario = await other.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 2,
        idempotency_key: "other-branch",
        reason: "Create another actor's scenario",
        scenario: { id: "other-work", name: "Other work" },
      },
    });
    expect(otherScenario.isError, JSON.stringify(otherScenario)).not.toBe(true);
    const otherRefused = await branch.callTool({
      name: "create_site",
      arguments: siteArguments(3, "other-refused", "site:other", "other-work"),
    });
    expect(otherRefused.isError).toBe(true);
    expect(otherRefused.structuredContent).toMatchObject({ code: "scenario_required" });

    const reconnected = await connect(project, branchScope);
    const durableWrite = await reconnected.callTool({
      name: "create_site",
      arguments: siteArguments(3, "reconnected-owned", "site:reconnected", "agent-work"),
    });
    expect(durableWrite.isError, JSON.stringify(durableWrite)).not.toBe(true);
    expect(durableWrite.structuredContent).toMatchObject({ committed_revision: 4 });
  });

  it("refuses every project-wide event even when the transaction also edits an owned scenario", async () => {
    const project = repository();
    const branchScope = scope("branch-agent", { scenarioMode: "branch" });
    const service = new PlannerMcpService({
      repository: project,
      scope: branchScope,
      now: () => NOW,
    });
    await service.createScenario({
      expected_revision: 0,
      idempotency_key: "mixed-owned-scenario",
      reason: "Create owned scenario",
      scenario: { id: "owned", name: "Owned" },
    });
    await service.createSite(siteArguments(1, "mixed-owned-site", "site:owned", "owned") as never);

    const context = new ServiceContext(project, branchScope, { now: () => NOW });
    await expect(
      context.write(
        "imports",
        "import_project_package",
        {
          expected_revision: 2,
          idempotency_key: "mixed-project-and-owned",
          reason: "Attempt a mixed-scope transaction",
        },
        { proof: "project-wide event bundled with owned edit" },
        (ledger, occurredAt) => {
          const state = currentState(ledger);
          const ownedSite = state.sites.find(({ id }) => id === "site:owned");
          if (!ownedSite) throw new Error("Missing owned test site");
          const semanticInput = { proof: "project-wide event bundled with owned edit" };
          return commitTransaction(
            ledger,
            [
              {
                type: "update-project",
                project: { ...state.project, name: "Unauthorized project rename" },
              },
              {
                type: "put-entity",
                entityType: "site",
                entity: { ...ownedSite, name: "Authorized scenario rename" },
              },
            ],
            {
              transactionId: context.transactionId(
                ledger,
                {
                  expected_revision: 2,
                  idempotency_key: "mixed-project-and-owned",
                  reason: "Attempt a mixed-scope transaction",
                },
                "import_project_package",
                semanticInput,
              ),
              actorId: branchScope.actorId,
              actorType: "agent",
              occurredAt,
              expectedRevision: 2,
              reason: "Attempt a mixed-scope transaction",
            },
          );
        },
      ),
    ).rejects.toThrow(
      "Branch mode refused event 'project.updated' because the event is project-wide; branch connections write only inside scenarios this actor created.",
    );
    expect(currentState(await project.load())).toMatchObject({
      project: { name: "Scenario steering fixture" },
      sites: [expect.objectContaining({ id: "site:owned", name: "site:owned" })],
    });
    expect(currentSnapshot(await project.load()).revision).toBe(2);
  });

  it("refuses whole-project imports in branch mode before parsing their effects", async () => {
    const project = repository();
    const client = await connect(project, scope("branch-agent", { scenarioMode: "branch" }));
    await client.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 0,
        idempotency_key: "package-owned-scenario",
        reason: "Create package test scenario",
        scenario: { id: "package-owned", name: "Package owned" },
      },
    });
    await client.callTool({
      name: "create_site",
      arguments: siteArguments(1, "package-owned-site", "site:package", "package-owned"),
    });
    const imported = currentState(await project.load());
    imported.project.name = "Unauthorized imported name";
    const importedSite = imported.sites.find(({ id }) => id === "site:package");
    if (!importedSite) throw new Error("Missing package test site");
    importedSite.name = "Bundled owned-scenario rename";
    const refused = await client.callTool({
      name: "import_project_package",
      arguments: {
        expected_revision: 2,
        idempotency_key: "branch-package-refused",
        reason: "Attempt whole-project import",
        content: exportProjectJson(createProjectLedger(imported), true),
      },
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      code: "dependency_conflict",
      message:
        "Whole-project import is unavailable in branch mode because it can contain project-wide changes; reconnect without --scenario-mode branch",
    });
    expect(currentState(await project.load())).toMatchObject({
      project: { name: "Scenario steering fixture" },
      sites: [expect.objectContaining({ id: "site:package", name: "site:package" })],
    });
    expect(currentSnapshot(await project.load()).revision).toBe(2);
  });

  it("refuses orphan equipment events in branch mode", async () => {
    const project = repository();
    const client = await connect(project, scope("branch-agent", { scenarioMode: "branch" }));
    const refused = await client.callTool({
      name: "create_equipment_draft",
      arguments: {
        expected_revision: 0,
        idempotency_key: "branch-orphan-equipment",
        reason: "Attempt orphan equipment draft",
        equipment: {
          id: "orphan-radio",
          manufacturer: "Fixture",
          model: "Orphan",
          kind: "radio",
          sources: [{ id: "source", type: "user-provided", title: "Fixture source" }],
          specifications: {},
        },
      },
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      code: "scenario_required",
      message: expect.stringContaining(
        "Branch mode refused event 'entity.upserted:equipment' because the event is unresolved",
      ),
    });
    expect(currentSnapshot(await project.load()).revision).toBe(0);
  });

  it("reports an import preview target only when the matching apply can use it", async () => {
    const project = repository();
    const unscoped = new PlannerMcpService({
      repository: project,
      scope: scope("preview-agent"),
      now: () => NOW,
    });
    await expect(
      unscoped.previewImport({ format: "csv", source: CSV_SOURCE, mapping: SITE_MAPPING }),
    ).resolves.toMatchObject({ target_scenario_ref: "baseline", applicable: true });
    await unscoped.createScenario({
      expected_revision: 0,
      idempotency_key: "preview-alternative",
      reason: "Create preview alternative",
      scenario: { id: "alternative", name: "Alternative" },
    });
    await expect(
      unscoped.previewImport({ format: "csv", source: CSV_SOURCE, mapping: SITE_MAPPING }),
    ).resolves.toMatchObject({
      target_scenario_ref: null,
      applicable: false,
      application_issues: [expect.stringContaining("This project has multiple scenarios")],
    });
    await expect(
      unscoped.previewImport({
        format: "csv",
        source: CSV_SOURCE,
        mapping: SITE_MAPPING,
        scenario_ref: "baseline",
      }),
    ).resolves.toMatchObject({ target_scenario_ref: "baseline", applicable: true });

    const branch = new PlannerMcpService({
      repository: project,
      scope: scope("preview-agent", { scenarioMode: "branch" }),
      now: () => NOW,
    });
    await expect(
      branch.previewImport({ format: "csv", source: CSV_SOURCE, mapping: SITE_MAPPING }),
    ).resolves.toMatchObject({
      target_scenario_ref: null,
      applicable: false,
      application_issues: [expect.stringContaining("Branch mode requires scenario_ref")],
    });
    await expect(
      branch.previewImport({
        format: "csv",
        source: CSV_SOURCE,
        mapping: SITE_MAPPING,
        scenario_ref: "baseline",
      }),
    ).resolves.toMatchObject({
      target_scenario_ref: null,
      applicable: false,
      application_issues: [expect.stringContaining("Branch mode requires scenario_ref")],
    });
    await expect(
      branch.previewImport({
        format: "csv",
        source: CSV_SOURCE,
        mapping: SITE_MAPPING,
        scenario_ref: "alternative",
      }),
    ).resolves.toMatchObject({ target_scenario_ref: "alternative", applicable: true });
  });

  it("allows branch reverts confined to owned scenarios and refuses project-wide reverts", async () => {
    const project = repository();
    const branchScope = scope("branch-agent", { scenarioMode: "branch" });
    const branch = new PlannerMcpService({
      repository: project,
      scope: branchScope,
      now: () => NOW,
    });
    const created = await branch.createScenario({
      expected_revision: 0,
      idempotency_key: "revert-owned-create",
      reason: "Create owned reversible scenario",
      scenario: { id: "owned-revert", name: "Owned revert" },
    });
    const ownedRevert = await branch.revertTransaction({
      expected_revision: 1,
      idempotency_key: "revert-owned-create-transaction",
      reason: "Revert owned scenario creation",
      transaction_id: created.transaction.id,
    });
    expect(ownedRevert.transaction.revertsTransactionId).toBe(created.transaction.id);

    await branch.createScenario({
      expected_revision: 2,
      idempotency_key: "recreate-owned-revert",
      reason: "Recreate owned scenario",
      scenario: { id: "owned-revert", name: "Owned revert" },
    });
    const imported = currentState(await project.load());
    imported.project.name = "Project-wide imported rename";
    const unscoped = new PlannerMcpService({
      repository: project,
      scope: scope("unscoped-agent"),
      now: () => NOW,
    });
    const projectWide = await unscoped.importProjectPackage({
      expected_revision: 3,
      idempotency_key: "project-wide-rename",
      reason: "Rename project through package import",
      content: exportProjectJson(createProjectLedger(imported), true),
    });
    await expect(
      branch.revertTransaction({
        expected_revision: 4,
        idempotency_key: "refuse-project-wide-revert",
        reason: "Attempt project-wide revert",
        transaction_id: projectWide.transaction.id,
      }),
    ).rejects.toThrow(
      "Branch mode refused event 'project.updated' because the event is project-wide; branch connections write only inside scenarios this actor created.",
    );
    expect(currentState(await project.load()).project.name).toBe("Project-wide imported rename");
    expect(currentSnapshot(await project.load()).revision).toBe(4);
  });

  it("keeps an actor-owned scenario creation reversible in branch mode", async () => {
    const project = repository();
    const branch = await connect(project, scope("branch-agent", { scenarioMode: "branch" }));
    const created = await branch.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 0,
        idempotency_key: "reversible-branch",
        reason: "Create a reversible owned branch",
        scenario: { id: "reversible", name: "Reversible" },
      },
    });
    const reversal = (
      created.structuredContent as { reversal: { arguments: Record<string, unknown> } }
    ).reversal;
    const reverted = await branch.callTool({
      name: "revert_transaction",
      arguments: reversal.arguments,
    });
    expect(reverted.isError, JSON.stringify(reverted)).not.toBe(true);
    expect(currentState(await project.load()).scenarios).toEqual([
      expect.objectContaining({ id: "baseline" }),
    ]);
  });

  it("composes branch mode with read-only while keeping reads unscoped", async () => {
    const project = repository();
    const writable = await connect(project, scope("branch-agent", { scenarioMode: "branch" }));
    await writable.callTool({
      name: "create_scenario",
      arguments: {
        expected_revision: 0,
        idempotency_key: "read-only-visible",
        reason: "Create visible branch",
        scenario: { id: "visible", name: "Visible" },
      },
    });
    const readOnly = await connect(
      project,
      scope("branch-agent", { scenarioMode: "branch", readOnly: true }),
    );
    const names = (await readOnly.listTools()).tools.map(({ name }) => name);
    expect(names).toContain("compare_scenarios");
    expect(names).not.toContain("create_scenario");
    expect(
      (await readOnly.callTool({ name: "get_project", arguments: {} })).structuredContent,
    ).toMatchObject({
      scenarios: [
        expect.objectContaining({ id: "baseline" }),
        expect.objectContaining({ id: "visible" }),
      ],
      scope: { read_only: true, scenario_ref: null, scenario_mode: "branch" },
    });
    const refused = await readOnly.callTool({ name: "create_scenario", arguments: {} });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      code: "tool_unavailable",
      reasons: [{ kind: "read_write_required" }],
    });
  });
});
