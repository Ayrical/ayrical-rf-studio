import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, commandName } from "../src/commands.js";
import { BUILTIN_INPUT_CONTRACTS, type HelpContract } from "../src/contracts.js";
import { EXIT } from "../src/output.js";
import { runCli } from "../src/runner.js";
import type { CommandDefinition } from "../src/types.js";

/**
 * The CLI is an agent-facing contract: `rf-studio <command> --help --json`
 * publishes `mutation`, `destructive`, `input_fields`, and `input_schema`, and
 * orchestrators authorize calls from those flags. A command that writes durable
 * state while publishing `mutation: false` therefore bypasses the caller's write
 * discipline, and a command that silently reads JSON while publishing no input
 * contract cannot be called correctly from the contract alone (GitHub #125).
 *
 * These tests compare the published contract against observed behavior for
 * every command in COMMANDS, so metadata that lies fails CI instead of shipping.
 * They are deliberately exhaustive and table-driven: new commands are covered
 * automatically, and there is no per-command allowlist to append to.
 */

let stdout: string[];
let stderr: string[];
let networkFetch: ReturnType<typeof vi.fn>;
let configHome: string;
const inheritedConfigHome = process.env.XDG_CONFIG_HOME;
const inheritedCloudUrl = process.env.RF_STUDIO_CLOUD_URL;

beforeEach(async () => {
  // A developer's saved cloud default must not change which server a probe resolves.
  configHome = await mkdtemp(join(tmpdir(), "rfstudio-contract-config-"));
  process.env.XDG_CONFIG_HOME = configHome;
  delete process.env.RF_STUDIO_CLOUD_URL;
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  // Probing every command must never reach the network. A command that tries
  // fails loudly instead of quietly calling a live provider from CI.
  networkFetch = vi.fn(() => {
    throw new Error("The command contract probe must not perform network I/O");
  });
  vi.stubGlobal("fetch", networkFetch);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (inheritedConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = inheritedConfigHome;
  if (inheritedCloudUrl === undefined) delete process.env.RF_STUDIO_CLOUD_URL;
  else process.env.RF_STUDIO_CLOUD_URL = inheritedCloudUrl;
  await rm(configHome, { recursive: true, force: true });
});

interface Envelope {
  ok: boolean;
  data?: { contract?: HelpContract };
  error?: { code: string; message: string };
}

async function run(argv: readonly string[]): Promise<{ exit: number; envelope: Envelope }> {
  stdout.length = 0;
  const exit = await runCli([...argv]);
  return { exit, envelope: JSON.parse(stdout.join("")) as Envelope };
}

/** The contract exactly as an agent reads it, not the internal declaration. */
async function publishedContract(definition: CommandDefinition): Promise<HelpContract> {
  const { exit, envelope } = await run([...definition.path, "--help", "--json"]);
  expect(exit).toBe(EXIT.success);
  const contract = envelope.data?.contract;
  if (!contract) throw new Error(`${commandName(definition)} published no contract`);
  return contract;
}

function failureCode(envelope: Envelope): string {
  return envelope.ok ? "ok" : (envelope.error?.code ?? "unknown");
}

/** One exact reviewed TNM product, as `dataset discover` returns it. */
const REVIEWED_TNM_PRODUCT = {
  sourceId: "USGS_13_n40w106",
  title: "USGS 1/3 arc-second n40w106",
  format: "GeoTIFF",
  downloadUrl:
    "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n40w106.tif",
  sizeBytes: 410_392_672,
  lastUpdated: "2026-07-01T00:00:00.000Z",
  boundingBox: {
    minimumLongitude: -106,
    minimumLatitude: 39,
    maximumLongitude: -105,
    maximumLatitude: 40,
  },
} as const;

function resolve(name: string): CommandDefinition {
  const definition = COMMANDS.find((candidate) => commandName(candidate) === name);
  if (!definition) throw new Error(`Command '${name}' no longer exists`);
  return definition;
}

const cases = COMMANDS.map((definition) => [commandName(definition), definition] as const);
const builtinCases = COMMANDS.filter(
  (definition): definition is Extract<CommandDefinition, { kind: "builtin" }> =>
    definition.kind === "builtin",
).map((definition) => [commandName(definition), definition] as const);

describe("published command contract", () => {
  it("publishes the per-request timeout only on cloud commands that make requests", async () => {
    for (const name of [
      "login",
      "whoami",
      "cloud projects",
      "cloud push",
      "cloud bind",
      "cloud pull",
    ]) {
      const contract = await publishedContract(resolve(name));
      expect(contract.options.map((option) => option.name)).toContain("timeout");
      expect(contract.option_schema).toMatchObject({
        properties: { timeout: { type: "integer", "x-cli-flags": ["--timeout"] } },
      });
    }
    const logout = await publishedContract(resolve("logout"));
    expect(logout.options.map((option) => option.name)).not.toContain("timeout");
    expect(logout.option_schema.properties).not.toHaveProperty("timeout");
  });

  it("publishes login's persisted-default flag without adding it to other cloud commands", async () => {
    const login = await publishedContract(resolve("login"));
    expect(login.options.map((option) => option.name)).toContain("set-default");
    expect(login.option_schema).toMatchObject({
      properties: {
        set_default: { type: "boolean", "x-cli-flags": ["--set-default"] },
      },
    });
    for (const name of [
      "logout",
      "whoami",
      "cloud projects",
      "cloud push",
      "cloud bind",
      "cloud pull",
    ]) {
      expect(
        (await publishedContract(resolve(name))).options.map((option) => option.name),
      ).not.toContain("set-default");
    }
  });

  it("publishes how a server is configured wherever a cloud server is resolved", async () => {
    // Agents read --help --json instead of docs; they must see that there is no hosted
    // default (ADR 0008) and how to configure a server, so they never guess a URL.
    const login = await publishedContract(resolve("login"));
    expect(login.description).toContain("RF_STUDIO_CLOUD_URL");
    expect(login.description).not.toContain("studio.example.com");
    for (const definition of COMMANDS) {
      const contract = await publishedContract(definition);
      const server = contract.options.find((option) => option.name === "server");
      if (server === undefined) continue;
      expect(server.description).toContain("RF_STUDIO_CLOUD_URL");
      expect(server.description).toContain("--set-default");
      expect(server.description).not.toContain("studio.example.com");
    }
  });

  it("publishes --org only for cloud push", async () => {
    const push = await publishedContract(resolve("cloud push"));
    expect(push.options.map((option) => option.name)).toContain("org");
    expect(push.option_schema).toMatchObject({
      properties: { org: { type: "string", "x-cli-flags": ["--org"] } },
    });
    for (const name of ["cloud projects", "cloud bind", "cloud pull"]) {
      expect(
        (await publishedContract(resolve(name))).options.map((option) => option.name),
      ).not.toContain("org");
    }
  });

  /**
   * A curated set, not a derivation: adding or reclassifying a mutating command
   * must be a deliberate, reviewed edit here rather than a silent flag change.
   */
  it("publishes exactly the intended set of mutating commands", () => {
    expect(COMMANDS.filter((definition) => definition.mutation === true).map(commandName)).toEqual([
      "login",
      "logout",
      "cloud push",
      "cloud bind",
      "cloud pull",
      "serve",
      "project create",
      "scenario merge apply",
      "scenario create",
      "scenario clone",
      "scenario update",
      "scenario archive",
      "equipment create",
      "equipment update",
      "equipment transition",
      "equipment pattern import",
      "site create",
      "site update",
      "site delete",
      "attachment add",
      "attachment remove",
      "topology device create",
      "topology device update",
      "topology device delete",
      "topology interface create",
      "topology interface update",
      "topology interface delete",
      "topology prefix create",
      "topology prefix update",
      "topology prefix delete",
      "topology address create",
      "topology address update",
      "topology address delete",
      "link create",
      "link update",
      "link delete",
      "rf design create",
      "rf design update",
      "rf pmp evaluate",
      "rf calculate scalar",
      "rf calculate fspl",
      "rf calculate itm",
      "rf calculate gas",
      "rf calculate rain",
      "rf calculate propagation",
      "rf calculate multipath",
      "rf calculate diffraction",
      "rf calculate clutter",
      "import apply",
      "import project",
      "dataset download",
      "dataset discard",
      "history undo",
      "history revision create",
      "history revision restore",
    ]);
  });

  /**
   * The load-bearing invariant: `--read-only` blocks exactly the commands
   * published as mutating and is never the reason a published read-only command
   * fails. Probes run with no other arguments, so a read-only command stops at
   * its own usage or validation boundary before touching a project or provider.
   */
  it.each(
    cases,
  )("%s is gated by --read-only exactly as its published contract declares", async (name, definition) => {
    const contract = await publishedContract(definition);
    expect({ mutation: contract.mutation, destructive: contract.destructive }).toEqual({
      mutation: definition.mutation === true,
      destructive: definition.destructive === true,
    });

    const { exit, envelope } = await run([...definition.path, "--read-only", "--json"]);
    if (contract.mutation) {
      expect({ name, exit, code: failureCode(envelope) }).toEqual({
        name,
        exit: EXIT.authorization,
        code: "authorization_denied",
      });
    } else {
      expect({ name, exit, code: failureCode(envelope) }).not.toEqual({
        name,
        exit: EXIT.authorization,
        code: "authorization_denied",
      });
      expect(failureCode(envelope)).not.toBe("authorization_denied");
    }
    expect(networkFetch).not.toHaveBeenCalled();
  });

  /**
   * Builtins have no shared service registry to derive input from, which is how
   * the declared/actual drift in #125 happened. A builtin that accepts JSON must
   * publish non-empty `input_fields` and a non-null `input_schema`, and one that
   * publishes nothing must actually refuse JSON rather than ignore it.
   */
  it.each(
    builtinCases,
  )("%s publishes the JSON input it really accepts", async (_name, definition) => {
    const contract = await publishedContract(definition);
    const declared = BUILTIN_INPUT_CONTRACTS[definition.handler];
    expect(contract.input_fields).toEqual([...declared.fields]);
    expect(contract.input_schema).toEqual(declared.jsonSchema);
    expect(declared.accepts).toBe(declared.fields.length > 0);
    expect(declared.accepts).toBe(declared.jsonSchema !== null);

    const probe = JSON.stringify({ rfstudio_contract_probe: true });
    // A destructive builtin refuses noninteractively before it reads input, so
    // probes pre-confirm. Without this the confirmation refusal would stand in
    // for every answer below and silently hide what the command does with input.
    const confirmed = definition.destructive === true ? ["--yes"] : [];
    const { envelope } = await run([
      ...definition.path,
      ...confirmed,
      "--input-json",
      probe,
      "--json",
    ]);
    // An undeclared field is never silently accepted, whichever branch applies.
    expect(envelope.ok).toBe(false);
    const refusedInput = (envelope.error?.message ?? "").includes("does not accept JSON input");
    expect(refusedInput).toBe(!declared.accepts);

    // Independent of the declaration: a builtin that rejects an empty payload
    // as invalid input is reading a payload, so it must publish one. This is
    // what catches a payload builtin being declared input-free.
    const bare = await run([...definition.path, ...confirmed, "--json"]);
    const demandsInput = failureCode(bare.envelope) === "validation_failed";
    expect(demandsInput && !declared.accepts).toBe(false);
    // No probe configures a server, so even bare `login` stops before any request.
    expect(networkFetch).not.toHaveBeenCalled();
  });

  /**
   * The `--read-only` gate is driven by the declaration, so the probe above
   * cannot by itself catch a mutating command declared read-only. These two
   * builtins — the ones that drifted in #125 — are pinned to evidence of the
   * durable write itself, which no metadata edit can fake.
   */
  it("holds project create to the durable file it actually writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio contract Ω "));
    try {
      const project = join(directory, "durable.rfstudio");
      const created = await run([
        "project",
        "create",
        "--project",
        project,
        "--id",
        "contract-evidence",
        "--name",
        "Contract evidence",
        "--actor-id",
        "contract-test",
        "--json",
      ]);
      expect(created.exit).toBe(EXIT.success);
      await expect(stat(project)).resolves.toMatchObject({ size: expect.any(Number) });
      expect((await publishedContract(resolve("project create"))).mutation).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("holds dataset download to the shared cache state it persists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio contract Ω "));
    try {
      const { exit, envelope } = await run([
        "dataset",
        "download",
        "--input-json",
        JSON.stringify({ product: REVIEWED_TNM_PRODUCT }),
        "--cache-dir",
        join(directory, "cache"),
        "--policy-path",
        join(directory, "policy.json"),
        "--dry-run",
        "--json",
      ]);
      expect(exit).toBe(EXIT.success);
      // A dry run that reports a persistence decision is a write path.
      expect(envelope.data).toMatchObject({
        dry_run: true,
        persisted: false,
        cache_directory: expect.stringContaining("cache"),
        policy_path: expect.stringContaining("policy.json"),
      });
      expect((await publishedContract(resolve("dataset download"))).mutation).toBe(true);
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  /**
   * Deleting cached bytes is irreversible and unattended agents run the CLI
   * without a terminal. A destructive command that ran anyway in a
   * noninteractive session would silently destroy an operator's cache, so the
   * refusal must happen and must leave the cache untouched.
   */
  it("refuses dataset discard without confirmation in a noninteractive session", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio contract Ω "));
    try {
      const cache = join(directory, "cache");
      const { exit, envelope } = await run([
        "dataset",
        "discard",
        "--input-json",
        JSON.stringify({ product: REVIEWED_TNM_PRODUCT }),
        "--cache-dir",
        cache,
        "--policy-path",
        join(directory, "policy.json"),
        "--json",
      ]);
      expect({ exit, code: failureCode(envelope) }).toEqual({
        exit: 7,
        code: "confirmation_required",
      });
      // The refusal is real: nothing was created or removed on the way to it.
      await expect(stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await publishedContract(resolve("dataset discard"))).destructive).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  /**
   * `--dry-run` is how a caller previews a deletion. If it created or removed
   * anything, the preview would itself be the destructive act it exists to
   * avoid. It must still report the exact entry it would target.
   */
  it("previews dataset discard without creating or removing anything", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio contract Ω "));
    try {
      const cache = join(directory, "cache");
      const policy = join(directory, "policy.json");
      const { exit, envelope } = await run([
        "dataset",
        "discard",
        "--input-json",
        JSON.stringify({ product: REVIEWED_TNM_PRODUCT }),
        "--cache-dir",
        cache,
        "--policy-path",
        policy,
        "--dry-run",
        "--json",
      ]);
      expect(exit).toBe(EXIT.success);
      expect(envelope.data).toMatchObject({
        dry_run: true,
        persisted: false,
        removed: false,
        cache_key: expect.stringMatching(/^usgs-tnm:[a-f0-9]{64}$/u),
      });
      await expect(stat(cache)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(policy)).rejects.toMatchObject({ code: "ENOENT" });
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("declares an input contract for every builtin handler and no unused ones", () => {
    const handlers = new Set(
      COMMANDS.flatMap((definition) => (definition.kind === "builtin" ? [definition.handler] : [])),
    );
    // The Record type makes the forward direction a compile error; this catches
    // stale declarations left behind by a removed command.
    expect(Object.keys(BUILTIN_INPUT_CONTRACTS).sort()).toEqual([...handlers].sort());
  });
});
