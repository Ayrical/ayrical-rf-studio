import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewLppMigration } from "@ayrical-rf/import-core";
import { AGENT_GUIDE_MARKDOWN } from "@ayrical-rf/mcp-server";
import {
  createProjectFile,
  FEATURE_GROUPS,
  FileProjectRepository,
  PlannerMcpService,
} from "@ayrical-rf/mcp-server/application";
import { currentSnapshot, currentState } from "@ayrical-rf/project-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CLI_INPUT_BYTES } from "../src/io.js";
import { runCli } from "../src/runner.js";

let directory: string;
let stdout: string[];
let stderr: string[];

function capture(stream: NodeJS.WriteStream, target: string[]) {
  return vi.spyOn(stream, "write").mockImplementation(((chunk: unknown) => {
    target.push(String(chunk));
    return true;
  }) as typeof stream.write);
}

function output(): string {
  return stdout.join("");
}

function jsonOutput() {
  return JSON.parse(output()) as Record<string, unknown>;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio cli Ω "));
  stdout = [];
  stderr = [];
  capture(process.stdout, stdout);
  capture(process.stderr, stderr);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

describe.sequential("Ayrical RF Studio CLI integration", () => {
  it("rejects branch mode combined with strict scenario scope before MCP startup", async () => {
    expect(
      await runCli([
        "mcp",
        "--project",
        join(directory, "unused.rfstudio"),
        "--actor-id",
        "startup-validation-agent",
        "--scenario-mode",
        "branch",
        "--scenario-ref",
        "strict-scenario",
      ]),
    ).toBe(2);
    expect(stdout).toEqual([]);
    expect(stderr.join("")).toContain(
      "--scenario-mode branch and --scenario-ref are mutually exclusive",
    );
  });

  it("emits stable golden version JSON with clean stderr", async () => {
    expect(await runCli(["version", "--json"])).toBe(0);
    expect(output()).toMatchInlineSnapshot(
      `"{"schema_version":1,"ok":true,"command":"version","data":{"cli_version":"0.1.5","portable_format_version":7,"project_schema_version":4}}\n"`,
    );
    expect(stderr).toEqual([]);
  });

  it("creates path-first with filename-derived identity and lets explicit identity override it", async () => {
    const inferredPath = join(directory, "Customer Backhaul Ω.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        inferredPath,
        "--actor-id",
        "path-first-test",
        "--dry-run",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      command: "project create",
      data: {
        dry_run: true,
        persisted: false,
        project: { id: "customer-backhaul", name: "Customer Backhaul Ω" },
      },
    });
    await expect(access(inferredPath)).rejects.toMatchObject({ code: "ENOENT" });

    stdout.length = 0;
    expect(
      await runCli([
        "project",
        "create",
        inferredPath,
        "--id",
        "explicit-id",
        "--name",
        "Explicit name",
        "--actor-id",
        "path-first-test",
        "--dry-run",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { project: { id: "explicit-id", name: "Explicit name" } },
    });

    stdout.length = 0;
    const optionPath = join(directory, "Option Path.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        optionPath,
        "--actor-id",
        "path-first-test",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        project: { id: "option-path", name: "Option Path" },
        path: optionPath,
      },
    });
    await expect(access(optionPath)).resolves.toBeUndefined();
  });

  it("writes byte-identical genesis through the CLI and the shared MCP creation path", async () => {
    const generatedAt = "2026-08-25T12:00:00.000Z";
    const cliPath = join(directory, "CLI genesis.rfstudio");
    const sharedPath = join(directory, "MCP genesis.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        cliPath,
        "--id",
        "genesis-parity",
        "--name",
        "Genesis parity",
        "--actor-id",
        "genesis-parity-agent",
        "--actor-type",
        "agent",
        "--generated-at",
        generatedAt,
        "--json",
      ]),
    ).toBe(0);

    const repository = new FileProjectRepository(sharedPath);
    await createProjectFile(
      {
        destination: sharedPath,
        projectId: "genesis-parity",
        name: "Genesis parity",
        actorId: "genesis-parity-agent",
        actorType: "agent",
        createdAt: generatedAt,
      },
      { repository },
    );
    expect(await readFile(cliPath, "utf8")).toBe(await readFile(sharedPath, "utf8"));
  });

  it("inspects native LPP from canonical base64 JSON input", async () => {
    const project = join(directory, "LPP inspection.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "lpp-inspection",
        "--name",
        "LPP inspection",
        "--actor-id",
        "cli-lpp-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    const bytes = await readFile(
      new URL(
        "../../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
        import.meta.url,
      ),
    );
    expect(
      await runCli([
        "import",
        "inspect",
        "--project",
        project,
        "--actor-id",
        "cli-lpp-test",
        "--input-json",
        JSON.stringify({
          format: "lpp",
          source: {
            encoding: "base64",
            file_name: "synthetic.lpp",
            content: bytes.toString("base64"),
          },
        }),
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        format: "lpp",
        accepted: true,
        detected_schema: { place_count: 2, link_count: 7, end_count: 14 },
      },
    });
  });

  it("inspects, previews, and applies a native LPP file straight from --source", async () => {
    // Operators should never have to hand-assemble base64 JSON for a binary
    // container: --source must carry the exact bytes for kmz/lpp too.
    const project = join(directory, "LPP source.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "lpp-source",
        "--name",
        "LPP source",
        "--actor-id",
        "cli-lpp-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    const fixture = new URL(
      "../../../packages/import-core/test/fixtures/lpp/subscriber-places.lpp",
      import.meta.url,
    );
    const lppPath = join(directory, "synthetic.lpp");
    await writeFile(lppPath, await readFile(fixture));

    expect(
      await runCli([
        "import",
        "inspect",
        "--project",
        project,
        "--format",
        "lpp",
        "--source",
        lppPath,
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        format: "lpp",
        accepted: true,
        detected_schema: { place_count: 2, link_count: 7, end_count: 14 },
      },
    });
    stdout.length = 0;

    const mapping = JSON.stringify({ mapping: { kind: "site", name: "places.attrs.name" } });
    expect(
      await runCli([
        "import",
        "preview",
        "--project",
        project,
        "--format",
        "lpp",
        "--source",
        lppPath,
        "--input-json",
        mapping,
        "--read-only",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        accepted: true,
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            severity: "warning",
            code: "SOURCE_CONTENT_NOT_IMPORTED",
            field: "subscriber_places",
            message: expect.stringMatching(/subscriber_places: 3 rows/u),
          }),
        ]),
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "import",
        "apply",
        "--project",
        project,
        "--format",
        "lpp",
        "--source",
        lppPath,
        "--input-json",
        mapping,
        "--actor-id",
        "cli-lpp-test",
        "--actor-type",
        "agent",
        "--idempotency-key",
        "lpp-source-apply-1",
        "--reason",
        "Import LINKPlanner sites from a local file",
        "--yes",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { committed_revision: 1 } });
    stdout.length = 0;

    expect(await runCli(["site", "list", "--project", project, "--read-only", "--json"])).toBe(0);
    expect((jsonOutput().data as { sites: unknown[] }).sites).toHaveLength(2);
  });

  it("refuses a --source import whose format contradicts the JSON envelope", async () => {
    // A silent winner between two declared formats would decode bytes with the
    // wrong parser, so the conflict has to fail closed as a usage error.
    const project = join(directory, "LPP conflict.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "lpp-conflict",
        "--name",
        "LPP conflict",
        "--actor-id",
        "cli-lpp-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    const csvPath = join(directory, "sites.csv");
    await writeFile(csvPath, "name,latitude,longitude\nA,34.7,-97.5\n", "utf8");
    expect(
      await runCli([
        "import",
        "inspect",
        "--project",
        project,
        "--format",
        "csv",
        "--source",
        csvPath,
        "--input-json",
        JSON.stringify({ format: "lpp" }),
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({ ok: false, error: { code: "usage_error" } });
  });

  it("validates an import format before trying to read its source path", async () => {
    const missingPath = join(directory, "does-not-exist.data");
    expect(
      await runCli([
        "import",
        "inspect",
        "--project",
        join(directory, "also-missing.rfstudio"),
        "--format",
        "xml",
        "--source",
        missingPath,
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "validation_failed",
        message: "Unsupported import format 'xml'. Supported formats: csv, geojson, kml, kmz, lpp.",
      },
    });
  });

  it("maps invalid import content and missing import parents to distinct existing exits", async () => {
    const project = join(directory, "Typed import failures.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "typed-import-failures",
        "--name",
        "Typed import failures",
        "--actor-id",
        "cli-import-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const duplicateCsv = join(directory, "duplicates.csv");
    await writeFile(
      duplicateCsv,
      "id,name,latitude,longitude\na,First,40,-90\na,Second,41,-91\n",
      "utf8",
    );
    expect(
      await runCli([
        "import",
        "apply",
        "--project",
        project,
        "--format",
        "csv",
        "--source",
        duplicateCsv,
        "--input-json",
        JSON.stringify({
          mapping: {
            kind: "site",
            externalKey: "id",
            name: "name",
            latitude: "latitude",
            longitude: "longitude",
          },
        }),
        "--actor-id",
        "cli-import-test",
        "--reason",
        "Verify typed diagnostics failure",
        "--yes",
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "validation_failed",
        message: "Import contains error diagnostics; resolve them before applying",
      },
    });
    stdout.length = 0;

    const linksKml = join(directory, "links-before-sites.kml");
    await writeFile(
      linksKml,
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark id="a"><name>A</name><Point><coordinates>-90,40</coordinates></Point></Placemark><Placemark id="b"><name>B</name><Point><coordinates>-91,41</coordinates></Point></Placemark><Placemark id="a-b"><name>A-B</name><LineString><coordinates>-90,40 -91,41</coordinates></LineString></Placemark></Document></kml>',
      "utf8",
    );
    expect(
      await runCli([
        "import",
        "apply",
        "--project",
        project,
        "--format",
        "kml",
        "--source",
        linksKml,
        "--input-json",
        JSON.stringify({
          mapping: { kind: "link", name: "Placemark/name" },
          application: { kind: "link", linkKind: "ptp" },
        }),
        "--actor-id",
        "cli-import-test",
        "--reason",
        "Verify typed missing-parent failure",
        "--yes",
        "--json",
      ]),
    ).toBe(5);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "dependency_conflict",
        message: expect.stringContaining("import the sites first"),
      },
    });
  });

  it("refuses an oversized --source payload on both envelopes it can fill, because the import paths never re-check the size themselves", async () => {
    // `source` (import) and `content` (package/profile) are the two envelopes --source fills, and
    // neither looks at the byte count again after the read hands it over. If the read is not the
    // bound, nothing downstream is, and an operator-named file becomes an unbounded allocation.
    const project = join(directory, "Oversized source.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "oversized-source",
        "--name",
        "Oversized source",
        "--actor-id",
        "cli-bounds-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const oversized = join(directory, "oversized.csv");
    await writeFile(oversized, Buffer.alloc(MAX_CLI_INPUT_BYTES + 1, 0x61));

    for (const argv of [
      ["import", "inspect", "--format", "csv", "--source", oversized],
      ["profile", "analyze", "--source", oversized],
    ]) {
      expect(await runCli([...argv, "--project", project, "--read-only", "--json"])).toBe(3);
      expect(jsonOutput()).toMatchObject({
        ok: false,
        error: {
          code: "validation_failed",
          message: `Input exceeds the ${MAX_CLI_INPUT_BYTES} byte limit`,
        },
      });
      stdout.length = 0;
    }
  });

  it("exports native LPP as intact bzip2 SQLite bytes to a file", async () => {
    const project = join(directory, "LPP export.rfstudio");
    const outputPath = join(directory, "LPP export.lpp");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "lpp-export",
        "--name",
        "LPP export",
        "--actor-id",
        "cli-lpp-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "project",
        "export",
        "--project",
        project,
        "--format",
        "lpp",
        "--output",
        outputPath,
        "--json",
      ]),
    ).toBe(0);
    const bytes = await readFile(outputPath);
    expect(bytes.subarray(0, 3).toString()).toBe("BZh");
    const inspected = await previewLppMigration({ bytes });
    expect(inspected.metadata).toEqual({ appVersion: "6.4.2", fileVersion: "3.1" });

    const aliasPath = join(directory, "LPP export alias.lpp");
    stdout.length = 0;
    expect(
      await runCli(["export", "lpp", "--project", project, "--output", aliasPath, "--json"]),
    ).toBe(0);
    expect(await readFile(aliasPath)).toEqual(bytes);
  });

  it("scopes a native LPP export to the requested scenario", async () => {
    // A scenario-scoped export that silently emitted whole-project content
    // would hand a customer sites they were never meant to see.
    const project = join(directory, "LPP scenario.rfstudio");
    const write = (revision: number, key: string) => [
      "--project",
      project,
      "--actor-id",
      "cli-lpp-test",
      "--actor-type",
      "agent",
      "--expected-revision",
      String(revision),
      "--idempotency-key",
      key,
      "--reason",
      "Scenario-scoped export fixture",
      "--yes",
      "--json",
    ];
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "lpp-scenario",
        "--name",
        "LPP scenario",
        "--actor-id",
        "cli-lpp-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "site",
        "create",
        ...write(0, "lpp-scenario-baseline-site"),
        "--input-json",
        JSON.stringify({
          site: {
            id: "baseline-tower",
            scenarioId: "baseline",
            name: "BASELINE-TOWER",
            location: { latitude: 39, longitude: -105 },
            tags: [],
          },
        }),
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "scenario",
        "create",
        ...write(1, "lpp-scenario-create"),
        "--input-json",
        JSON.stringify({ scenario: { id: "experiment", name: "Experiment" } }),
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "site",
        "create",
        ...write(2, "lpp-scenario-experiment-site"),
        "--input-json",
        JSON.stringify({
          site: {
            id: "experiment-tower",
            scenarioId: "experiment",
            name: "EXPERIMENT-TOWER",
            location: { latitude: 40, longitude: -104 },
            tags: [],
          },
        }),
      ]),
    ).toBe(0);
    stdout.length = 0;

    const wholePath = join(directory, "whole.lpp");
    expect(
      await runCli(["export", "lpp", "--project", project, "--output", wholePath, "--json"]),
    ).toBe(0);
    stdout.length = 0;
    const scopedPath = join(directory, "scoped.lpp");
    expect(
      await runCli([
        "export",
        "lpp",
        "--project",
        project,
        "--scenario",
        "experiment",
        "--output",
        scopedPath,
        "--json",
      ]),
    ).toBe(0);

    const whole = await previewLppMigration({ bytes: await readFile(wholePath) });
    const scoped = await previewLppMigration({ bytes: await readFile(scopedPath) });
    expect(whole.places.map(({ name }) => name).sort()).toEqual([
      "BASELINE-TOWER",
      "EXPERIMENT-TOWER",
    ]);
    expect(scoped.places.map(({ name }) => name)).toEqual(["EXPERIMENT-TOWER"]);
  });

  it("keeps help, guide, and completion inside the JSON contract", async () => {
    expect(await runCli(["--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "help",
      data: { usage: expect.stringContaining("Usage: rf-studio") },
    });
    expect((jsonOutput().data as { usage: string }).usage).toContain(
      "Start here: rf-studio project create <path> → rf-studio import inspect → import preview → import apply → project validate → rf-studio cloud push <path>",
    );
    stdout.length = 0;
    expect(await runCli(["project", "--help"])).toBe(0);
    expect(output()).toContain("Subcommands:\n");
    expect(output()).toContain("create       Create a new revision-zero portable project.");
    expect(output()).toContain("validate     Fully validate and replay a portable project.");
    stdout.length = 0;
    expect(await runCli(["import", "--help"])).toBe(0);
    expect(output()).toContain(
      "inspect      Inspect bounded CSV, GeoJSON, KML, KMZ, or LPP source data",
    );
    expect(output()).toContain("preview      Preview an explicitly mapped import");
    expect(output()).toContain("apply        Apply a clean import as one transaction.");
    stdout.length = 0;
    expect(await runCli(["import", "inspect", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          option_schema: {
            properties: {
              source: {
                description: "Local source file (10 MiB maximum) read into the command payload.",
              },
            },
          },
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["project", "create", "--help"])).toBe(0);
    expect(output()).toContain("Usage: rf-studio project create <path> [options]");
    expect(output()).toContain("--project <path>");
    expect(output()).toContain("[required] New project path");
    expect(output()).toContain("--id <id>");
    expect(output()).toContain("[required or inferred] Project ID");
    expect(output()).toContain("--name <name>");
    expect(output()).toContain("[required or inferred] Project name");
    expect(output()).toContain("--actor-id <id>");
    expect(output()).toContain("Required CLI inputs: --project, --actor-id");
    expect(output()).toContain("Input JSON: not accepted");
    expect(output()).not.toContain("Input JSON fields: none");
    stdout.length = 0;
    expect(await runCli(["project", "create", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          positional_fields: ["path"],
          required_input_fields: [],
          input_fields: [],
          input_schema: null,
          options: expect.arrayContaining([
            expect.objectContaining({ name: "project", requirement: "required" }),
            expect.objectContaining({ name: "id", requirement: "required-or-inferred" }),
            expect.objectContaining({ name: "name", requirement: "required-or-inferred" }),
            expect.objectContaining({ name: "actor-id", requirement: "required" }),
          ]),
          option_schema: {
            type: "object",
            required: ["project", "actor_id"],
            properties: {
              project: expect.objectContaining({ "x-cli-flags": ["-p", "--project"] }),
              id: expect.objectContaining({ "x-requirement": "required-or-inferred" }),
              name: expect.objectContaining({ "x-requirement": "required-or-inferred" }),
              actor_id: expect.objectContaining({ "x-requirement": "required" }),
            },
            additionalProperties: false,
          },
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["equipment", "create", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          name: "equipment create",
          kind: "service",
          mutation: true,
          destructive: false,
          positional_id_field: null,
          positional_fields: [],
          input_fields: ["equipment"],
          input_schema: {
            type: "object",
            required: ["equipment"],
            additionalProperties: false,
            properties: {
              equipment: {
                type: "object",
                required: ["id", "manufacturer", "model", "kind", "sources"],
                additionalProperties: false,
                properties: {
                  kind: {
                    enum: ["radio", "antenna", "router", "switch", "power", "other"],
                  },
                  sources: {
                    type: "array",
                    items: {
                      required: ["id", "type", "title"],
                      additionalProperties: false,
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    stdout.length = 0;
    expect(
      await runCli(["equipment", "transition", "equipment-synthetic-radio-6ghz-v1", "--help"]),
    ).toBe(0);
    expect(output()).toContain("Usage: rf-studio equipment transition [options]");
    expect(output()).not.toContain("Commands:\n");
    expect(output()).toContain("Positional ID field: equipment_id");
    expect(output()).toContain("Input JSON fields: equipment_id, to_status, superseded_by_id");
    expect(output()).toContain("--help --json for the complete nested");
    stdout.length = 0;
    expect(await runCli(["report", "bom", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          name: "report bom",
          input_fields: [
            "generated_at",
            "scenario_ref",
            "security_profile",
            "include_csv",
            "include_procurement_csv",
          ],
          input_schema: {
            properties: { include_procurement_csv: { type: "boolean" } },
            additionalProperties: false,
          },
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["history", "diff", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          name: "history diff",
          kind: "builtin",
          positional_id_field: "transaction_id",
          positional_fields: ["transaction_id"],
          input_fields: [
            "transaction_id",
            "left_revision",
            "right_revision",
            "scenario_ref",
            "max_changes",
            "max_paths_per_change",
            "max_serialized_bytes",
          ],
          // Either an exact transaction or a revision pair; both branches are
          // published so an agent can generate a valid call from the contract.
          input_schema: {
            anyOf: [
              { properties: { transaction_id: expect.any(Object) } },
              { properties: { left_revision: expect.any(Object) } },
            ],
          },
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["history", "revision", "diff", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          name: "history revision diff",
          kind: "builtin",
          positional_fields: ["left_revision_id", "right_revision_id"],
          input_fields: [
            "left_revision_id",
            "right_revision_id",
            "scenario_ref",
            "max_changes",
            "max_paths_per_change",
            "max_serialized_bytes",
          ],
          input_schema: { properties: { left_revision_id: expect.any(Object) } },
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["history", "revision", "diff", "left", "right", "--help"])).toBe(0);
    expect(output()).toContain("Usage: rf-studio history revision diff [options]");
    expect(output()).toContain("Positional fields: left_revision_id, right_revision_id");
    stdout.length = 0;
    expect(await runCli(["guide"])).toBe(0);
    expect(output()).toBe(AGENT_GUIDE_MARKDOWN);
    stdout.length = 0;
    expect(await runCli(["guide", "--json"])).toBe(0);
    expect(jsonOutput()).toEqual({
      schema_version: 1,
      ok: true,
      command: "guide",
      data: { format: "markdown", content: AGENT_GUIDE_MARKDOWN },
    });
    stdout.length = 0;
    expect(await runCli(["guide", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "help",
      data: {
        contract: {
          name: "guide",
          description: "Print the embedded agent guide as Markdown.",
          kind: "builtin",
          mutation: false,
          destructive: false,
          positional_id_field: null,
          positional_fields: [],
          required_input_fields: [],
          input_fields: [],
          input_schema: null,
        },
      },
    });
    stdout.length = 0;
    expect(await runCli(["completion", "powershell", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "completion",
      data: { shell: "powershell", content: expect.stringContaining("-CommandName rf-studio ") },
    });
    expect(stderr).toEqual([]);
  });

  it("exposes radio selection through the shared self-describing CLI service seam", async () => {
    // CLI/MCP parity requires agents to discover the exact selector input and receive candidates
    // without needing a project file, rather than relying on transport-specific catalog logic.
    expect(await runCli(["equipment", "select", "--help", "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        contract: {
          name: "equipment select",
          kind: "service",
          mutation: false,
          destructive: false,
          input_fields: [
            "region_code",
            "center_frequency_hz",
            "channel_width_hz",
            "minimum_capacity_mbps",
            "topology",
            "licensing",
          ],
          input_schema: {
            type: "object",
            required: ["region_code"],
            additionalProperties: false,
          },
        },
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "select",
        "--input-json",
        JSON.stringify({ region_code: "US", center_frequency_hz: 5_800_000_000 }),
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        candidates: expect.arrayContaining([
          expect.objectContaining({ manufacturerId: "manufacturer:example-radio" }),
        ]),
      },
    });
  });

  it("rejects malformed nested service input before a mutation can commit", async () => {
    const project = join(directory, "Malformed equipment.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "malformed-equipment",
        "--name",
        "Malformed equipment",
        "--actor-id",
        "cli-validation-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "create",
        "--project",
        project,
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Reject an incomplete equipment record",
        "--input-json",
        '{"equipment":{}}',
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({
      ok: false,
      command: "equipment create",
      error: {
        code: "validation_failed",
        retryable: false,
        details: expect.arrayContaining([
          { path: "equipment.sources", message: expect.any(String) },
        ]),
      },
    });
    stdout.length = 0;

    expect(
      await runCli(["project", "info", "--project", project, "--actor-id", "reader", "--json"]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { revision: 0 } });
  });

  it("creates and updates typed equipment configuration through the CLI contract", async () => {
    // CLI users need the same procurement write path as MCP agents; otherwise the shared service
    // can support configuration while the shipped executable still produces empty procurement BOMs.
    const project = join(directory, "Configured equipment.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "configured-equipment",
        "--name",
        "Configured equipment",
        "--actor-id",
        "cli-procurement-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "create",
        "--project",
        project,
        "--actor-id",
        "cli-procurement-test",
        "--reason",
        "Create a procurement-resolvable radio",
        "--input-json",
        JSON.stringify({
          equipment: {
            id: "product:demo-5",
            manufacturer: "Example Radio",
            model: "Demo 5",
            kind: "radio",
            sources: [{ id: "catalog", type: "user-provided", title: "Synthetic catalog" }],
            configuration: {
              productId: "product:demo-5",
              topology: "1+0",
              antennaSelection: "integrated",
            },
          },
        }),
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "update",
        "product:demo-5",
        "--project",
        project,
        "--actor-id",
        "cli-procurement-test",
        "--reason",
        "Select the external antenna",
        "--input-json",
        JSON.stringify({
          patch: {
            configuration: {
              productId: "product:demo-5",
              topology: "1+0",
              antennaSelection: "external",
            },
          },
        }),
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "get",
        "product:demo-5",
        "--project",
        project,
        "--actor-id",
        "cli-procurement-test",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        equipment: {
          configuration: {
            productId: "product:demo-5",
            topology: "1+0",
            antennaSelection: "external",
          },
        },
      },
    });
  });

  it("classifies malformed project JSON as caller validation", async () => {
    const project = join(directory, "Corrupt project.rfstudio");
    await writeFile(project, '{"format":', { mode: 0o600 });

    expect(await runCli(["project", "validate", "--project", project, "--json"])).toBe(3);
    expect(jsonOutput()).toMatchObject({
      ok: false,
      command: "project validate",
      error: {
        code: "validation_failed",
        message: "Portable project is not valid JSON",
        retryable: false,
      },
    });
  });

  it("validates and authorizes writes before project I/O or destructive confirmation", async () => {
    const missingProject = join(directory, "missing.rfstudio");
    expect(
      await runCli([
        "site",
        "delete",
        "--project",
        missingProject,
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Exercise validation ordering",
        "--input-json",
        '{"site_id":" "}',
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "validation_failed",
        details: expect.arrayContaining([{ path: "site_id", message: expect.any(String) }]),
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "delete",
        "missing-site",
        "--project",
        missingProject,
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Exercise read-only ordering",
        "--read-only",
        "--json",
      ]),
    ).toBe(6);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "authorization_denied",
        message: expect.stringContaining("--read-only"),
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        missingProject,
        "--actor-type",
        "agent",
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Reject a missing retry identity",
        "--input-json",
        JSON.stringify({
          site: { id: "new-site", name: "New site", location: { latitude: 1, longitude: 1 } },
        }),
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({
      error: { code: "usage_error", message: expect.stringContaining("--idempotency-key") },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        missingProject,
        "--actor-type",
        "agent",
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Reject before opening caller input",
        "--input",
        join(directory, "missing-input.json"),
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "usage_error",
        help: expect.stringContaining("'rf-studio site create --help --json'"),
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        missingProject,
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "Deny before opening caller input",
        "--input",
        join(directory, "missing-input.json"),
        "--read-only",
        "--json",
      ]),
    ).toBe(6);
    expect(jsonOutput()).toMatchObject({ error: { code: "authorization_denied" } });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        missingProject,
        "--actor-id",
        "cli-validation-test",
        "--reason",
        "x".repeat(2_001),
        "--input-json",
        JSON.stringify({
          site: { id: "new-site", name: "New site", location: { latitude: 1, longitude: 1 } },
        }),
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "validation_failed",
        details: expect.arrayContaining([{ path: "reason", message: expect.any(String) }]),
      },
    });
    stdout.length = 0;

    expect(
      await runCli(["export", "package", "--project", missingProject, "--output", "-", "--json"]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "usage_error",
        message: "--json cannot be combined with raw artifact output to standard output",
      },
    });
  });

  it("round-trips preview row identities into a partial import through --input-json", async () => {
    const project = join(directory, "Partial import.rfstudio");
    const source = join(directory, "survey.csv");
    await writeFile(
      source,
      "id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\nc,Charlie,42,-107\n",
      "utf8",
    );
    expect(
      await runCli([
        "project",
        "create",
        project,
        "--id",
        "partial-import",
        "--name",
        "Partial import",
        "--actor-id",
        "cli-import-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const mapping = {
      kind: "site",
      externalKey: "id",
      name: "name",
      latitude: "lat",
      longitude: "lon",
    };
    expect(
      await runCli([
        "import",
        "preview",
        "--project",
        project,
        "--format",
        "csv",
        "--source",
        source,
        "--input-json",
        JSON.stringify({ mapping }),
        "--json",
      ]),
    ).toBe(0);
    const preview = jsonOutput().data as {
      diagnostics: Array<{ code: string; recordIndex?: number }>;
    };
    const recordIndex = preview.diagnostics.find(
      ({ code }) => code === "REQUIRED_VALUE_MISSING",
    )?.recordIndex;
    expect(recordIndex).toBe(1);
    stdout.length = 0;

    const applyOptions = [
      "--project",
      project,
      "--format",
      "csv",
      "--source",
      source,
      "--actor-type",
      "agent",
      "--actor-id",
      "cli-import-test",
      "--expected-revision",
      "0",
      "--reason",
      "Import surveyed sites",
      "--yes",
      "--json",
    ];
    expect(
      await runCli([
        "import",
        "apply",
        ...applyOptions,
        "--idempotency-key",
        "invalid-exclusion-shape",
        "--input-json",
        JSON.stringify({
          mapping,
          application: {
            kind: "site",
            exclusions: [{ recordIndex, reasonCode: "invented" }],
          },
        }),
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({ error: { code: "validation_failed" } });
    expect(currentSnapshot(await new FileProjectRepository(project).load()).revision).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "import",
        "apply",
        ...applyOptions,
        "--idempotency-key",
        "preview-derived-exclusion",
        "--input-json",
        JSON.stringify({
          mapping,
          application: { kind: "site", exclusions: [{ recordIndex }] },
        }),
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        applied_import: { record_count: 2, scenario_ref: "baseline" },
        transaction: {
          reason: "Import surveyed sites — excluded 1 row: line 3 (REQUIRED_VALUE_MISSING)",
        },
      },
    });
    const imported = await new FileProjectRepository(project).load();
    expect(currentState(imported).sites.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["Alpha", "Charlie"]),
    );

    stdout.length = 0;
    expect(await runCli(["import", "apply", "--help", "--json"])).toBe(0);
    const help = jsonOutput() as {
      data: {
        contract: {
          input_schema: {
            properties: {
              application: { oneOf: Array<Record<string, unknown>> };
            };
          };
        };
      };
    };
    expect(help.data.contract.input_schema.properties.application.oneOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          additionalProperties: false,
          properties: expect.objectContaining({
            exclusions: expect.objectContaining({
              type: "array",
              items: expect.objectContaining({ additionalProperties: false }),
            }),
          }),
        }),
      ]),
    );
  });

  it("creates, updates, validates, transitions, and assigns sourced equipment", {
    timeout: 20_000,
  }, async () => {
    const project = join(directory, "Equipment workflow.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "equipment-workflow",
        "--name",
        "Equipment workflow",
        "--actor-id",
        "cli-equipment-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const writeOptions = (revision: number, key: string, reason: string) => [
      "--project",
      project,
      "--actor-type",
      "agent",
      "--actor-id",
      "cli-equipment-test",
      "--expected-revision",
      String(revision),
      "--idempotency-key",
      key,
      "--reason",
      reason,
      "--json",
    ];
    expect(
      await runCli([
        "equipment",
        "create",
        ...writeOptions(0, "equipment-create-radio", "Create synthetic radio draft"),
        "--input-json",
        JSON.stringify({
          equipment: {
            id: "equipment-radio-11ghz",
            manufacturer: "Synthetic Eval",
            model: "11 GHz Radio A",
            kind: "radio",
            sources: [
              {
                id: "source-synthetic-brief-v1",
                type: "user-provided",
                title: "Synthetic equipment brief v1",
              },
            ],
            specifications: {
              frequencyRangesMHz: [[10700, 11700]],
              channelWidthsMHz: [20, 40],
              maxTxPowerDbm: 24,
              receiverThresholdDbm: -78,
            },
          },
        }),
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { committed_revision: 1 } });
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "update",
        "equipment-radio-11ghz",
        ...writeOptions(1, "equipment-update-radio", "Add evaluated modulation"),
        "--input-json",
        JSON.stringify({
          patch: {
            specifications: {
              frequencyRangesMHz: [[10700, 11700]],
              channelWidthsMHz: [20, 40],
              maxTxPowerDbm: 24,
              receiverThresholdDbm: -78,
              modulation: "synthetic-256qam",
            },
          },
        }),
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { committed_revision: 2 } });
    stdout.length = 0;

    const pattern = join(directory, "Synthetic pattern.csv");
    await writeFile(pattern, "angle,azimuth_db,elevation_db\n0,0,0\n90,12,20\n", "utf8");
    const patternInput = JSON.stringify({
      format: "csv",
      angle_unit: "degrees",
      value_unit: "dB",
      value_convention: "attenuation",
    });
    expect(
      await runCli([
        "equipment",
        "pattern",
        "preview",
        "--project",
        project,
        "--source",
        pattern,
        "--input-json",
        patternInput,
        "--read-only",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { accepted: true, mutation: false, revision: 2 } });
    stdout.length = 0;
    expect(
      await runCli([
        "equipment",
        "pattern",
        "import",
        "equipment-radio-11ghz",
        ...writeOptions(2, "equipment-pattern-radio", "Import reviewed synthetic pattern"),
        "--source",
        pattern,
        "--input-json",
        patternInput,
        "--yes",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { committed_revision: 3, pattern_preview: { accepted: true } },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "equipment",
        "validate",
        "equipment-radio-11ghz",
        "--project",
        project,
        "--read-only",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { equipment_id: "equipment-radio-11ghz", status: "draft", valid: true, revision: 3 },
    });
    stdout.length = 0;

    for (const [revision, status] of [
      [3, "validated"],
      [4, "reviewed"],
      [5, "published"],
    ] as const) {
      expect(
        await runCli([
          "equipment",
          "transition",
          "equipment-radio-11ghz",
          ...writeOptions(revision, `equipment-transition-${status}`, `Transition to ${status}`),
          "--input-json",
          JSON.stringify({ to_status: status }),
        ]),
      ).toBe(0);
      stdout.length = 0;
    }

    expect(
      await runCli([
        "site",
        "create",
        ...writeOptions(6, "equipment-site", "Create equipment test site"),
        "--input-json",
        JSON.stringify({
          site: {
            id: "equipment-site",
            name: "Equipment Site",
            location: { latitude: 35, longitude: -106 },
            tags: ["synthetic"],
          },
        }),
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "topology",
        "device",
        "create",
        ...writeOptions(7, "equipment-device", "Assign published radio"),
        "--input-json",
        JSON.stringify({
          device: {
            id: "equipment-device",
            scenarioId: "baseline",
            siteId: "equipment-site",
            name: "Assigned radio",
            role: "radio",
            equipmentId: "equipment-radio-11ghz",
          },
        }),
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "topology",
        "device",
        "get",
        "equipment-device",
        "--project",
        project,
        "--read-only",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        device: { id: "equipment-device", equipmentId: "equipment-radio-11ghz" },
        revision: 8,
      },
    });
  });

  it("isolates shared equipment on the CLI exactly as the MCP seam does", {
    timeout: 20_000,
  }, async () => {
    // The enforcement lives in the shared service, not in a transport adapter, so the CLI must
    // refuse the same in-place edit and take the same copy-on-write path without extra code.
    const project = join(directory, "Shared equipment.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "shared-equipment",
        "--name",
        "Shared equipment",
        "--actor-id",
        "cli-shared-test",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const writeOptions = (revision: number, key: string, reason: string) => [
      "--project",
      project,
      "--actor-type",
      "agent",
      "--actor-id",
      "cli-shared-test",
      "--expected-revision",
      String(revision),
      "--idempotency-key",
      key,
      "--reason",
      reason,
      "--json",
    ];
    const run = async (args: string[], expected: number) => {
      expect(await runCli(args), output()).toBe(expected);
      const result = jsonOutput();
      stdout.length = 0;
      return result;
    };

    await run(
      [
        "equipment",
        "create",
        ...writeOptions(0, "shared-create", "Create the shared radio draft"),
        "--input-json",
        JSON.stringify({
          equipment: {
            id: "shared-radio",
            manufacturer: "Synthetic Eval",
            model: "Shared radio",
            kind: "radio",
            sources: [
              { id: "source-shared-v1", type: "user-provided", title: "Synthetic brief v1" },
            ],
            specifications: {},
          },
        }),
      ],
      0,
    );
    await run(
      [
        "scenario",
        "create",
        ...writeOptions(1, "shared-scenario", "Add the experiment scenario"),
        "--input-json",
        JSON.stringify({ scenario: { id: "experiment", name: "Experiment" } }),
      ],
      0,
    );
    let revision = 2;
    for (const scenarioId of ["baseline", "experiment"]) {
      await run(
        [
          "site",
          "create",
          ...writeOptions(revision, `shared-site-${scenarioId}`, "Add a tower"),
          "--input-json",
          JSON.stringify({
            site: {
              id: `${scenarioId}-site`,
              scenarioId,
              name: "Tower",
              location: { latitude: 35, longitude: -106 },
              tags: [],
            },
          }),
        ],
        0,
      );
      revision += 1;
      await run(
        [
          "topology",
          "device",
          "create",
          ...writeOptions(revision, `shared-device-${scenarioId}`, "Use the shared radio"),
          "--input-json",
          JSON.stringify({
            device: {
              id: `${scenarioId}-device`,
              scenarioId,
              siteId: `${scenarioId}-site`,
              name: "Radio",
              role: "radio",
              equipmentId: "shared-radio",
            },
          }),
        ],
        0,
      );
      revision += 1;
    }

    const refused = await run(
      [
        "equipment",
        "update",
        "shared-radio",
        ...writeOptions(revision, "shared-blind-edit", "Retune the shared radio"),
        "--input-json",
        JSON.stringify({ patch: { model: "Retuned radio" } }),
      ],
      5,
    );
    expect(refused).toMatchObject({
      error: {
        code: "dependency_conflict",
        message: expect.stringContaining("shared dependency of scenarios"),
      },
    });

    const copied = await run(
      [
        "equipment",
        "update",
        "shared-radio",
        ...writeOptions(revision, "shared-scoped-edit", "Retune the radio for the experiment"),
        "--input-json",
        JSON.stringify({ patch: { model: "Retuned radio" }, scenario_ref: "experiment" }),
      ],
      0,
    );
    expect(copied).toMatchObject({
      data: {
        copy_on_write: {
          source_equipment_id: "shared-radio",
          scenario_ref: "experiment",
          repointed_device_ids: ["experiment-device"],
        },
      },
    });

    const baselineDevice = await run(
      ["topology", "device", "get", "baseline-device", "--project", project, "--json"],
      0,
    );
    expect(baselineDevice).toMatchObject({
      data: { device: { equipmentId: "shared-radio" } },
    });
  });

  it("rejects ignored builtin input and positional arguments", async () => {
    expect(await runCli(["version", "--input-json", "{}", "--json"])).toBe(2);
    expect(jsonOutput()).toMatchObject({ error: { code: "usage_error" } });
    stdout.length = 0;
    expect(await runCli(["project", "info", "ignored", "--json"])).toBe(2);
    expect(jsonOutput()).toMatchObject({
      error: { code: "usage_error", message: expect.stringContaining("Unexpected positional") },
    });
  });

  it("maps regional discovery HTTP failures to the network exit contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    expect(
      await runCli([
        "dataset",
        "discover",
        "--input-json",
        JSON.stringify({
          minimumLongitude: -88,
          minimumLatitude: 41,
          maximumLongitude: -87,
          maximumLatitude: 42,
          dataset: "1-arc-second",
        }),
        "--json",
      ]),
    ).toBe(9);
    expect(jsonOutput()).toMatchObject({
      error: { code: "network_error", message: "TNMAccess request failed with HTTP 503" },
    });
  });

  it("does not create a project when read-only mode is requested", async () => {
    const project = join(directory, "read-only.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "read-only",
        "--name",
        "Read only",
        "--actor-id",
        "engineer-a",
        "--read-only",
        "--json",
      ]),
    ).toBe(6);
    expect(jsonOutput()).toMatchObject({
      error: { code: "authorization_denied", message: expect.stringContaining("--read-only") },
    });
    await expect(access(project)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("creates, mutates, dry-runs, validates, exports, and exactly undoes a project", async () => {
    const project = join(directory, "Customer Backhaul Ω.rfstudio");
    const roundTrip = join(directory, "Round Trip Ω.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "backhaul-demo",
        "--name",
        "Customer Backhaul Ω",
        "--actor-id",
        "engineer-a",
        "--generated-at",
        "2026-07-22T12:00:00.000Z",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    const createCode = await runCli([
      "site",
      "create",
      "--project",
      project,
      "--actor-id",
      "engineer-a",
      "--reason",
      "Add north endpoint",
      "--input-json",
      JSON.stringify({
        site: {
          id: "north",
          name: "North Ω",
          location: { latitude: 41.9, longitude: -87.6 },
          tags: [],
        },
      }),
      "--json",
    ]);
    expect(createCode).toBe(0);
    const created = jsonOutput() as {
      data: { transaction: { id: string; actorType: string }; committed_revision: number };
    };
    expect(created.data.transaction.actorType).toBe("human");
    const transactionId = created.data.transaction.id;
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "update",
        "north",
        "--project",
        project,
        "--actor-id",
        "codex-cli-test",
        "--actor-type",
        "agent",
        "--idempotency-key",
        "preview-north-rename",
        "--reason",
        "Preview a rename",
        "--input-json",
        JSON.stringify({ patch: { name: "Not persisted" } }),
        "--dry-run",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { dry_run: true, persisted: false } });
    stdout.length = 0;

    expect(await runCli(["site", "get", "north", "--project", project, "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { site: { name: "North Ω" }, revision: 1 } });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "delete",
        "north",
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Preview endpoint removal",
        "--dry-run",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { dry_run: true, persisted: false } });
    stdout.length = 0;
    expect(await runCli(["site", "get", "north", "--project", project, "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { site: { id: "north" }, revision: 1 } });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "undo",
        transactionId,
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Remove the test endpoint",
        "--yes",
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { transaction: { actorType: "human", revertsTransactionId: transactionId } },
    });
    stdout.length = 0;

    expect(
      await runCli(["export", "package", "--project", project, "--output", roundTrip, "--json"]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { output_path: roundTrip, history_included: true },
    });
    stdout.length = 0;

    expect(await runCli(["project", "validate", "--project", roundTrip, "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { valid: true, revision: 2, transactions: 2 } });
    expect((await readFile(roundTrip, "utf8")).endsWith("\n")).toBe(true);
    expect(stderr).toEqual([]);
  });

  it("keeps JSON errors stable and refuses destructive noninteractive writes without --yes", async () => {
    const project = join(directory, "safety.rfstudio");
    expect(
      await runCli([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "safety",
        "--name",
        "Safety",
        "--actor-id",
        "engineer-a",
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;
    expect(
      await runCli([
        "site",
        "delete",
        "missing",
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Test refusal",
        "--json",
      ]),
    ).toBe(7);
    expect(output()).toMatchInlineSnapshot(
      `"{"schema_version":1,"ok":false,"command":"site delete","error":{"code":"confirmation_required","message":"Refusing site delete in noninteractive mode without --yes","retryable":false}}\n"`,
    );
    expect(stderr).toEqual([]);
  });

  it("requires stable idempotency keys for agent writes", async () => {
    const project = join(directory, "agent.rfstudio");
    await runCli([
      "project",
      "create",
      "--project",
      project,
      "--id",
      "agent",
      "--name",
      "Agent",
      "--actor-id",
      "owner",
      "--json",
    ]);
    stdout.length = 0;
    expect(
      await runCli([
        "site",
        "create",
        "--project",
        project,
        "--actor-id",
        "codex-agent",
        "--actor-type",
        "agent",
        "--reason",
        "Attempt without retry identity",
        "--input-json",
        JSON.stringify({
          site: {
            id: "one",
            name: "One",
            location: { latitude: 1, longitude: 1 },
            tags: [],
          },
        }),
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({
      error: { code: "usage_error", message: "--idempotency-key for agent writes is required" },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        project,
        "--actor-id",
        "codex-agent",
        "--actor-type",
        "agent",
        "--expected-revision",
        "0",
        "--idempotency-key",
        "stable-key",
        "--reason",
        "Create the first exact operation",
        "--input-json",
        JSON.stringify({
          site: {
            id: "one",
            name: "One",
            location: { latitude: 1, longitude: 1 },
            tags: [],
          },
        }),
        "--json",
      ]),
    ).toBe(0);
    stdout.length = 0;

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        project,
        "--actor-id",
        "codex-agent",
        "--actor-type",
        "agent",
        "--expected-revision",
        "1",
        "--idempotency-key",
        " stable-key ",
        "--reason",
        "Attempt a different operation with the same normalized key",
        "--input-json",
        JSON.stringify({
          site: {
            id: "two",
            name: "Two",
            location: { latitude: 2, longitude: 2 },
            tags: [],
          },
        }),
        "--json",
      ]),
    ).toBe(5);
    expect(jsonOutput()).toMatchObject({ error: { code: "idempotency_conflict" } });
    stdout.length = 0;
    expect(await runCli(["site", "list", "--project", project, "--json"])).toBe(0);
    expect(jsonOutput()).toMatchObject({ data: { count: 1, revision: 1 } });
  });

  it("replays pre-schema CLI writes without changing their semantic fingerprint", async () => {
    const project = join(directory, "legacy-idempotency.rfstudio");
    await runCli([
      "project",
      "create",
      "--project",
      project,
      "--id",
      "legacy-idempotency",
      "--name",
      "Legacy idempotency",
      "--actor-id",
      "owner",
      "--json",
    ]);
    stdout.length = 0;
    const repository = new FileProjectRepository(project);
    const service = new PlannerMcpService({
      repository,
      scope: {
        actorId: "legacy-cli-agent",
        readOnly: false,
        features: new Set(FEATURE_GROUPS),
      },
      actorType: "agent",
      provenanceMethod: "agent",
      provenanceSource: "Legacy CLI compatibility fixture",
    });
    await service.createSite({
      expected_revision: 0,
      idempotency_key: "  legacy-site-create-v1  ",
      reason: "Create a site before shared schema normalization",
      site: {
        id: "legacy-site",
        name: "  Legacy site  ",
        location: { latitude: 41.9, longitude: -87.6 },
        tags: [],
      },
    });

    expect(
      await runCli([
        "site",
        "create",
        "--project",
        project,
        "--actor-type",
        "agent",
        "--actor-id",
        "legacy-cli-agent",
        "--expected-revision",
        "0",
        "--idempotency-key",
        "  legacy-site-create-v1  ",
        "--reason",
        "Create a site before shared schema normalization",
        "--input-json",
        JSON.stringify({
          site: {
            id: "legacy-site",
            name: "  Legacy site  ",
            location: { latitude: 41.9, longitude: -87.6 },
            tags: [],
          },
        }),
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { idempotent_replay: true, committed_revision: 1 },
    });
  });

  it("names, compares, and safely restores historical scenario work", {
    timeout: 20_000,
  }, async () => {
    const project = join(directory, "Revision restore Ω.rfstudio");
    await runCli([
      "project",
      "create",
      "--project",
      project,
      "--id",
      "revision-workflow",
      "--name",
      "Revision workflow",
      "--actor-id",
      "engineer-a",
      "--generated-at",
      "2026-07-22T12:00:00.000Z",
      "--json",
    ]);
    stdout.length = 0;
    await runCli([
      "site",
      "create",
      "--project",
      project,
      "--actor-id",
      "engineer-a",
      "--reason",
      "Record the surveyed endpoint",
      "--input-json",
      JSON.stringify({
        site: {
          id: "surveyed",
          scenarioId: "baseline",
          name: "Surveyed",
          location: { latitude: 41.9, longitude: -87.6 },
          tags: [],
        },
      }),
      "--json",
    ]);
    stdout.length = 0;
    expect(
      await runCli([
        "history",
        "revision",
        "create",
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--name",
        "Survey accepted",
        "--scenario-id",
        "baseline",
        "--reason",
        "Mark the accepted survey",
        "--json",
      ]),
    ).toBe(0);
    const first = jsonOutput() as {
      data: { transaction: { id: string; events: Array<{ revision: { id: string } }> } };
    };
    const firstRevisionId = first.data.transaction.events[0]?.revision.id;
    if (!firstRevisionId) throw new Error("Expected first named revision ID");
    const firstTransactionId = first.data.transaction.id;
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "create",
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Reject a malformed marker",
        "--input-json",
        '{"revision":null}',
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({ error: { code: "validation_failed" } });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "restore",
        firstRevisionId,
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Reject a restore without a target",
        "--input-json",
        "{}",
        "--json",
      ]),
    ).toBe(3);
    expect(jsonOutput()).toMatchObject({ error: { code: "validation_failed" } });
    stdout.length = 0;

    await runCli([
      "site",
      "update",
      "surveyed",
      "--project",
      project,
      "--actor-id",
      "engineer-a",
      "--reason",
      "Move the endpoint during redesign",
      "--input-json",
      JSON.stringify({ patch: { name: "Redesigned" } }),
      "--json",
    ]);
    stdout.length = 0;
    await runCli([
      "history",
      "revision",
      "create",
      "--project",
      project,
      "--actor-id",
      "engineer-a",
      "--name",
      "Redesign complete",
      "--scenario-id",
      "baseline",
      "--reason",
      "Mark the redesign",
      "--json",
    ]);
    const second = jsonOutput() as {
      data: { transaction: { events: Array<{ revision: { id: string } }> } };
    };
    const secondRevisionId = second.data.transaction.events[0]?.revision.id;
    if (!secondRevisionId) throw new Error("Expected second named revision ID");
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "diff",
        firstRevisionId,
        secondRevisionId,
        "--project",
        project,
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        diff: {
          scenarioId: "baseline",
          counts: { created: 0, updated: 1, deleted: 0 },
          changes: [{ entityType: "site", entityId: "surveyed", kind: "updated" }],
        },
        semantics: "bounded-structural-named-revision-diff",
      },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "diff",
        "--project",
        project,
        "--input-json",
        JSON.stringify({
          left_revision_id: firstRevisionId,
          right_revision_id: secondRevisionId,
        }),
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { diff: { counts: { updated: 1 } } },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "diff",
        firstRevisionId,
        secondRevisionId,
        "--project",
        project,
        "--input-json",
        JSON.stringify({
          left_revision_id: firstRevisionId,
          right_revision_id: secondRevisionId,
        }),
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({ error: { code: "usage_error" } });
    stdout.length = 0;

    expect(
      await runCli(["history", "diff", "--from", "1", "--to", "3", "--project", project, "--json"]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { diff: { leftRevision: 1, rightRevision: 3 } },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "diff",
        "--project",
        project,
        "--input-json",
        '{"left_revision":1,"right_revision":3}',
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { diff: { leftRevision: 1, rightRevision: 3 } },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "diff",
        "--from",
        "1",
        "--to",
        "3",
        "--project",
        project,
        "--input-json",
        '{"left_revision":1,"right_revision":3}',
        "--json",
      ]),
    ).toBe(2);
    expect(jsonOutput()).toMatchObject({ error: { code: "usage_error" } });
    stdout.length = 0;

    expect(await runCli(["history", "diff", " ", "--project", project, "--json"])).toBe(3);
    expect(jsonOutput()).toMatchObject({
      error: {
        code: "validation_failed",
        details: [{ path: "transaction_id", message: expect.any(String) }],
      },
    });
    stdout.length = 0;

    expect(
      await runCli(["history", "diff", firstTransactionId, "--project", project, "--json"]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: { transaction_id: firstTransactionId, semantics: "exact-transaction-events" },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "revision",
        "restore",
        firstRevisionId,
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Recover the accepted survey without resetting head",
        "--input-json",
        JSON.stringify({ target: { id: "recovered", name: "Recovered survey" } }),
        "--json",
      ]),
    ).toBe(0);
    expect(jsonOutput()).toMatchObject({
      data: {
        restored_from: {
          source_scenario_id: "baseline",
          head_reset: false,
          inheritance: "none",
        },
      },
    });
    stdout.length = 0;
    await runCli([
      "scenario",
      "get",
      "recovered",
      "--project",
      project,
      "--input-json",
      '{"include_state":true}',
      "--json",
    ]);
    expect(jsonOutput()).toMatchObject({
      data: { state: { sites: [{ name: "Surveyed" }] } },
    });
    stdout.length = 0;

    expect(
      await runCli([
        "history",
        "undo",
        firstTransactionId,
        "--project",
        project,
        "--actor-id",
        "engineer-a",
        "--reason",
        "Prove immutable markers cannot be undone",
        "--yes",
        "--json",
      ]),
    ).toBe(5);
    expect(jsonOutput()).toMatchObject({ error: { code: "revision_conflict" } });
  });
});
