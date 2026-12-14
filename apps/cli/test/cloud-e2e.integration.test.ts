import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { accountResponseSchema, paths } from "@ayrical-rf/cloud-api";
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  exportProjectJson,
  importProjectJson,
} from "@ayrical-rf/project-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/runner.js";
import {
  CLOUD_E2E_BOOTSTRAP_TOKEN,
  CLOUD_E2E_OWNER_EMAIL,
  CLOUD_E2E_OWNER_PASSWORD,
  type CloudE2eServer,
  cloudE2eUnavailableReason,
  removeBestEffort,
  startCloudE2eServer,
} from "./cloud-e2e-server.js";

const NOW = "2026-08-28T12:00:00.000Z";

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  json: Record<string, unknown>;
}

interface Machine {
  home: string;
  config: string;
}

let directory: string;
let server: CloudE2eServer | undefined;
let unavailableReason: string | undefined;

function restoreEnvironment(name: "HOME" | "XDG_CONFIG_HOME", value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function runJsonCli(
  machine: Machine,
  arguments_: readonly string[],
  interact?: (stderr: () => string) => Promise<void>,
): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  const previousHome = process.env.HOME;
  const previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.HOME = machine.home;
  process.env.XDG_CONFIG_HOME = machine.config;
  try {
    // A generous per-request deadline: the server shares this process's event loop with
    // the CLI, and shared CI runners are slow enough to approach the 30s default.
    const pending = runCli([...arguments_, "--timeout", "120", "--json"]);
    await interact?.(() => stderr.join(""));
    const exitCode = await pending;
    const output = stdout.join("");
    return {
      exitCode,
      stdout: output,
      stderr: stderr.join(""),
      json: JSON.parse(output) as Record<string, unknown>,
    };
  } finally {
    restoreEnvironment("HOME", previousHome);
    restoreEnvironment("XDG_CONFIG_HOME", previousConfig);
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  }
}

async function waitForDeviceCode(stderr: () => string): Promise<string> {
  for (let attempt = 0; attempt < 400; attempt++) {
    for (const line of stderr().split("\n")) {
      try {
        const progress = JSON.parse(line) as { type?: string; user_code?: string };
        if (progress.type === "device_authorization" && progress.user_code) {
          return progress.user_code;
        }
      } catch {
        // The non-JSON login path remains human-readable.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`CLI did not announce a device code. stderr:\n${stderr()}`);
}

function sessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";", 1)[0]);
  if (cookies.length === 0) throw new Error("Email/password sign-in did not set a session cookie");
  return cookies.join("; ");
}

async function jsonRequest(
  origin: string,
  path: string,
  expectedStatus: number,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await fetch(`${origin}${path}`, init);
  const text = await response.text();
  expect(response.status, `${init.method ?? "GET"} ${path} returned ${text}`).toBe(expectedStatus);
  return JSON.parse(text) as unknown;
}

/** Bootstrap the instance owner with the first organization, then sign in as a browser would. */
async function provisionOwner(origin: string): Promise<{ cookie: string }> {
  const account = accountResponseSchema.parse(
    await jsonRequest(origin, paths.bootstrap, 201, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: CLOUD_E2E_BOOTSTRAP_TOKEN,
        email: CLOUD_E2E_OWNER_EMAIL,
        name: "Cloud E2E Owner",
        password: CLOUD_E2E_OWNER_PASSWORD,
        organization: { name: "Cloud E2E Organization", slug: "cloud-e2e" },
      }),
    }),
  );
  expect(account.organization).toMatchObject({ slug: "cloud-e2e" });
  const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      email: CLOUD_E2E_OWNER_EMAIL,
      password: CLOUD_E2E_OWNER_PASSWORD,
    }),
  });
  expect(signIn.status, "the bootstrapped user must be able to create a real session").toBe(200);
  return { cookie: sessionCookie(signIn) };
}

async function approveCliDevice(origin: string, cookie: string, stderr: () => string) {
  const userCode = await waitForDeviceCode(stderr);
  const verify = await fetch(
    `${origin}/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    { headers: { cookie } },
  );
  expect(verify.status, "the provisioned user must be able to inspect the CLI device grant").toBe(
    200,
  );
  const approve = await fetch(`${origin}/api/auth/device/approve`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ userCode }),
  });
  expect(approve.status, "the provisioned user must be able to approve the CLI device grant").toBe(
    200,
  );
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-cli-cloud-e2e-"));
  try {
    server = await startCloudE2eServer();
  } catch (error) {
    unavailableReason = cloudE2eUnavailableReason(error);
    if (unavailableReason === undefined) throw error;
  }
}, 60_000);

afterAll(async () => {
  await server?.stop();
  if (directory) await removeBestEffort(directory);
  vi.restoreAllMocks();
});

describe.sequential("CLI to real Ayrical RF Studio server integration", () => {
  it("logs in, lists, pushes, no-ops, pulls, and reports a second-machine conflict over real HTTP", async ({
    annotate,
    skip,
  }) => {
    if (unavailableReason !== undefined) {
      console.warn(`SKIP cloud CLI e2e: ${unavailableReason}`);
      await annotate(unavailableReason, "environment");
      skip(unavailableReason);
    }
    if (!server) throw new Error("Cloud e2e server was not started");
    const { origin } = server;
    const machineA: Machine = {
      home: join(directory, "machine-a", "home"),
      config: join(directory, "machine-a", "config"),
    };
    const machineB: Machine = {
      home: join(directory, "machine-b", "home"),
      config: join(directory, "machine-b", "config"),
    };
    await Promise.all([
      mkdir(machineA.home, { recursive: true }),
      mkdir(machineA.config, { recursive: true }),
      mkdir(machineB.home, { recursive: true }),
      mkdir(machineB.config, { recursive: true }),
    ]);
    const { cookie } = await provisionOwner(origin);

    const login = await runJsonCli(machineA, ["login", "--server", origin], (stderr) =>
      approveCliDevice(origin, cookie, stderr),
    );
    expect(login.exitCode, "the real CLI device flow must complete after browser approval").toBe(0);
    expect(login.json).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "login",
      data: { authenticated: true, server: origin },
    });
    await expect(
      readFile(join(machineA.config, "rfstudio", "credentials.json"), "utf8"),
      "login must persist credentials in only the selected machine config",
    ).resolves.toContain(origin);

    const whoami = await runJsonCli(machineA, ["whoami", "--server", origin]);
    expect(whoami.exitCode, "whoami must resolve identity and access through the real server").toBe(
      0,
    );
    expect(whoami.json).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "whoami",
      data: {
        user: {
          id: expect.any(String),
          email: CLOUD_E2E_OWNER_EMAIL,
          name: "Cloud E2E Owner",
        },
        organizations: [
          {
            id: expect.any(String),
            name: "Cloud E2E Organization",
            slug: "cloud-e2e",
            role: "owner",
          },
        ],
        server: origin,
        token: {
          credentials_exist: true,
          expires_at: expect.any(String),
          expired: false,
        },
      },
    });

    const projects = await runJsonCli(machineA, ["cloud", "projects", "--server", origin]);
    expect(projects.exitCode, "an authenticated CLI must reach the server's project list").toBe(0);
    expect(projects.json).toEqual({
      schema_version: 1,
      ok: true,
      command: "cloud projects",
      data: { projects: [], warnings: [] },
    });

    const projectFile = join(directory, "machine-a", "portable-project.json");
    let source = createProjectLedger(
      createEmptyProject({
        projectId: "cli-server-e2e",
        name: "CLI Server E2E",
        createdAt: NOW,
        actorId: "cloud-e2e-owner",
      }),
    );
    // A fresh machine must recover genesis and all history even after a newer checkpoint exists.
    for (let revision = 1; revision <= 101; revision++) {
      source = commitTransaction(
        source,
        [
          {
            type: "update-project",
            project: {
              ...currentSnapshot(source).state.project,
              name: `Reviewed revision ${revision}`,
            },
          },
        ],
        {
          transactionId: `checkpoint-recovery:${revision}`,
          actorId: "cloud-e2e-owner",
          actorType: "human",
          occurredAt: NOW,
          expectedRevision: revision - 1,
        },
      );
    }
    await writeFile(projectFile, exportProjectJson(source, true));
    const firstPush = await runJsonCli(machineA, [
      "cloud",
      "push",
      projectFile,
      "--server",
      origin,
    ]);
    expect(firstPush.exitCode, "cloud push must create a project through the real ledger").toBe(0);
    expect(firstPush.json).toMatchObject({
      schema_version: 1,
      ok: true,
      command: "cloud push",
      data: { created: true, pushed: 0, project: { localProjectId: "cli-server-e2e" } },
    });
    const remoteProjectId = (firstPush.json.data as { project: { id: string } }).project.id;

    const secondPush = await runJsonCli(machineA, [
      "cloud",
      "push",
      projectFile,
      "--server",
      origin,
    ]);
    expect(secondPush.exitCode, "retrying an unchanged project must be a successful no-op").toBe(0);
    expect(secondPush.json).toMatchObject({
      ok: true,
      command: "cloud push",
      data: { projectId: remoteProjectId, created: false, pushed: 0 },
    });

    const machineACredentials = join(machineA.config, "rfstudio", "credentials.json");
    const machineBCredentials = join(machineB.config, "rfstudio", "credentials.json");
    await mkdir(dirname(machineBCredentials), { recursive: true });
    await copyFile(machineACredentials, machineBCredentials);
    const divergedFile = join(directory, "machine-b", "diverged-project.json");
    const diverged = createProjectLedger(
      createEmptyProject({
        projectId: "cli-server-e2e",
        name: "Diverged on machine B",
        createdAt: NOW,
        actorId: "cloud-e2e-owner",
      }),
    );
    await writeFile(divergedFile, exportProjectJson(diverged, true));
    const conflict = await runJsonCli(machineB, [
      "cloud",
      "push",
      divergedFile,
      "--server",
      origin,
    ]);
    expect(
      conflict.exitCode,
      "a second machine colliding on a local project ID must see the server's conflict, not a CLI crash",
    ).toBe(5);
    expect(conflict.json).toMatchObject({
      schema_version: 1,
      ok: false,
      command: "cloud push",
      error: {
        code: "conflict",
        message: expect.stringContaining("use 'rf-studio cloud bind' or pull it first"),
        retryable: false,
      },
    });

    const bind = await runJsonCli(machineB, [
      "cloud",
      "bind",
      divergedFile,
      remoteProjectId,
      "--server",
      origin,
    ]);
    expect(bind.exitCode, "cloud bind must adopt a verified matching local project ID").toBe(0);
    expect(bind.json).toMatchObject({
      ok: true,
      command: "cloud bind",
      data: { project_id: remoteProjectId, local_project_id: "cli-server-e2e" },
    });

    const pulledFile = join(directory, "machine-b", "pulled-project.json");
    const pull = await runJsonCli(machineB, [
      "cloud",
      "pull",
      remoteProjectId,
      pulledFile,
      "--server",
      origin,
    ]);
    expect(pull.exitCode, "a second machine must be able to materialize the cloud project").toBe(0);
    expect(pull.json).toMatchObject({
      ok: true,
      command: "cloud pull",
      data: { project_id: remoteProjectId, file: pulledFile, revision: 101 },
    });
    expect(
      exportProjectJson(importProjectJson(await readFile(pulledFile, "utf8"))),
      "pull must preserve the canonical portable ledger pushed by the first machine",
    ).toBe(exportProjectJson(source));

    const machineBPush = await runJsonCli(machineB, [
      "cloud",
      "push",
      pulledFile,
      "--server",
      origin,
    ]);
    expect(machineBPush.exitCode, "a pull-created binding must make the next push a no-op").toBe(0);
    expect(machineBPush.json).toMatchObject({
      ok: true,
      command: "cloud push",
      data: { projectId: remoteProjectId, created: false, pushed: 0 },
    });

    // The instance owner creates further organizations through Better Auth and owns them.
    const secondOrganization = (await jsonRequest(origin, "/api/auth/organization/create", 200, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ name: "Cloud E2E Second Organization", slug: "cloud-e2e-second" }),
    })) as { id: string; slug: string };
    const secondProjectFile = join(directory, "machine-a", "second-organization-project.json");
    await writeFile(
      secondProjectFile,
      exportProjectJson(
        createProjectLedger(
          createEmptyProject({
            projectId: "cli-server-e2e-second-org",
            name: "CLI Server E2E Second Org",
            createdAt: NOW,
            actorId: "cloud-e2e-owner",
          }),
        ),
        true,
      ),
    );
    const secondOrganizationPush = await runJsonCli(machineA, [
      "cloud",
      "push",
      secondProjectFile,
      "--org",
      secondOrganization.slug,
      "--server",
      origin,
    ]);
    expect(secondOrganizationPush.exitCode, "--org must select the second organization").toBe(0);
    expect(secondOrganizationPush.json).toMatchObject({
      ok: true,
      command: "cloud push",
      data: {
        created: true,
        project: {
          orgId: secondOrganization.id,
          localProjectId: "cli-server-e2e-second-org",
        },
      },
    });
  }, 120_000);
});
