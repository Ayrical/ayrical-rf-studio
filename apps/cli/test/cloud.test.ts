import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cloudApiResource } from "@ayrical-rf/cloud-api";
import {
  checksum,
  createEmptyProject,
  createProjectLedger,
  currentState,
} from "@ayrical-rf/project-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindCloudProject,
  cloudConfigPath,
  cloudRequestTimeoutMs,
  cloudServer,
  createCloudProject,
  credentialsPath,
  deviceLogin,
  FileHostedAuthTokenCapability,
  listCloudProjects,
  NO_CLOUD_SERVER_MESSAGE,
  pullCloudProject,
  pushCloudProject,
  storeDefaultCloudServer,
} from "../src/cloud.js";
import { EXIT } from "../src/output.js";
import { type RunCliDependencies, runCli } from "../src/runner.js";

const now = "2026-08-27T00:00:00.000Z";
const originA = "https://a.example";
const originB = "https://b.example";
const tokens = {
  accessToken: "access-a",
  refreshToken: "refresh-a",
  expiresAt: "2026-08-28T00:00:00.000Z",
  clientId: "client-a",
};
const organization = {
  id: "org-id",
  name: "Org",
  slug: "org",
  role: "owner" as const,
};
const meResponse = {
  user: { id: "user-id", name: "Test", email: "test@example.test" },
  organizations: [organization],
};
const secondOrganization = {
  ...organization,
  id: "org-two-id",
  name: "Second Org",
  slug: "org-two",
};
const projectSummary = {
  id: "created-id",
  orgId: organization.id,
  localProjectId: "local-project-id",
  name: "Project",
  lifecycleState: "proposed" as const,
  portableFormat: "rfstudio.portable-project" as const,
  portableFormatVersion: 6,
  projectSchemaVersion: 3,
  currentRevision: 0,
  createdBy: "user-id",
  createdAt: now,
  updatedAt: now,
  scenarios: [],
};
const me = {
  user: { id: "user-id", email: "test@example.test", name: "Test User" },
  organizations: [
    {
      id: "org-id",
      name: "Test Organization",
      slug: "test-org",
      role: "admin",
    },
  ],
};
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rfstudio-cloud-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.RF_STUDIO_CLOUD_URL;
  delete process.env.XDG_CONFIG_HOME;
  await rm(directory, { recursive: true, force: true });
});

describe.sequential("cloud security boundaries", () => {
  it("stores and clears credentials only for the exact issuing origin", async () => {
    const path = join(directory, "credentials.json");
    const a = new FileHostedAuthTokenCapability(originA, { path });
    const b = new FileHostedAuthTokenCapability(originB, { path });
    await a.store(tokens);
    await b.store({ ...tokens, accessToken: "access-b", clientId: "client-b" });
    expect(await a.load()).toEqual(tokens);
    expect(await b.load()).toMatchObject({ accessToken: "access-b", clientId: "client-b" });
    await a.clear();
    expect(await a.load()).toBeNull();
    expect(await b.load()).toMatchObject({ accessToken: "access-b" });
  });

  it("replaces credential files atomically without leaving sibling temp files", async () => {
    const path = join(directory, "credentials.json");
    const capability = new FileHostedAuthTokenCapability(originA, { path });
    await capability.store(tokens);
    await capability.store({ ...tokens, accessToken: "replaced" });

    expect(await capability.load()).toMatchObject({ accessToken: "replaced" });
    expect(await readdir(directory)).toEqual(["credentials.json"]);
  });

  it("reads a legacy flat binding and rewrites it under the current origin on first write", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "legacy-local",
        name: "Legacy binding",
        createdAt: now,
        actorId: "test",
      }),
    );
    const bindingPath = join(directory, "rfstudio", "cloud-bindings.json");
    await mkdir(dirname(bindingPath), { recursive: true });
    await writeFile(bindingPath, JSON.stringify({ "legacy-local": "legacy-remote" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/head"))
          return Response.json({
            revision: 0,
            state: currentState(ledger),
            snapshotChecksum: checksum(currentState(ledger)),
            stateSha256: "0".repeat(64),
          });
        return Response.json({
          ...projectSummary,
          id: "legacy-remote",
          localProjectId: "legacy-local",
        });
      }),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(pushCloudProject(originA, auth, ledger)).resolves.toMatchObject({
      projectId: "legacy-remote",
      created: false,
      pushed: 0,
    });
    expect(JSON.parse(await readFile(bindingPath, "utf8"))).toEqual({
      "legacy-local": "legacy-remote",
    });

    await bindCloudProject(originA, auth, ledger, "legacy-remote");
    expect(JSON.parse(await readFile(bindingPath, "utf8"))).toEqual({
      [originA]: { "legacy-local": "legacy-remote" },
    });
    expect(await readdir(dirname(bindingPath))).toEqual(["cloud-bindings.json"]);
  });

  it("keeps bindings for the same local project separate by server origin", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    let created = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/v1/me")) return Response.json(meResponse);
        created += 1;
        return Response.json({ ...projectSummary, id: `remote-${created}` });
      }),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await pushCloudProject(originA, auth, ledger);
    await pushCloudProject(originB, auth, ledger);

    expect(
      JSON.parse(await readFile(join(directory, "rfstudio", "cloud-bindings.json"), "utf8")),
    ).toEqual({
      [originA]: { "local-project-id": "remote-1" },
      [originB]: { "local-project-id": "remote-2" },
    });
  });

  it("clears its entry even if POSIX permissions are unsafe", async () => {
    if (process.platform === "win32") return;
    const path = join(directory, "credentials.json");
    const capability = new FileHostedAuthTokenCapability(originA, { path });
    await capability.store(tokens);
    await chmod(path, 0o644);
    await capability.clear();
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("single-flights concurrent refreshes and uses the registered client", async () => {
    const path = join(directory, "credentials.json");
    let calls = 0;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("grant_type")).toBe("refresh_token");
      expect(body.get("client_id")).toBe(tokens.clientId);
      expect(body.get("resource")).toBe(cloudApiResource(originA));
      await Promise.resolve();
      return Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 });
    });
    const capability = new FileHostedAuthTokenCapability(originA, { path, fetch: fetchImpl });
    await capability.store(tokens);
    const [first, second] = await Promise.all([
      capability.refresh(tokens),
      capability.refresh(tokens),
    ]);
    expect(calls).toBe(1);
    expect(first).toEqual(second);
  });

  it("adopts credentials rotated by another capability without refreshing again", async () => {
    const path = join(directory, "credentials.json");
    const fetchImpl = vi.fn(async () =>
      Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }),
    );
    const capabilityA = new FileHostedAuthTokenCapability(originA, { path, fetch: fetchImpl });
    const capabilityB = new FileHostedAuthTokenCapability(originA, { path, fetch: fetchImpl });
    await capabilityA.store(tokens);
    const rotated = await capabilityA.refresh(tokens);
    await capabilityA.store(rotated);

    await expect(capabilityB.refresh(tokens)).resolves.toEqual(rotated);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("accepts only timer-safe timeout seconds", () => {
    expect(cloudRequestTimeoutMs(2_147_483)).toBe(2_147_483_000);
    expect(() => cloudRequestTimeoutMs(2_147_484)).toThrow(
      "--timeout is outside the supported range",
    );
  });

  it("classifies a successful non-JSON response as a non-retryable protocol failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not JSON")),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(listCloudProjects(originA, auth)).rejects.toMatchObject({
      code: "invalid_response",
      exitCode: EXIT.network,
      retryable: false,
    });
  });

  it("classifies malformed me and create payloads as invalid_response", async () => {
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({})),
    );
    await expect(listCloudProjects(originA, auth)).rejects.toMatchObject({
      code: "invalid_response",
      exitCode: EXIT.network,
      retryable: false,
    });

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json(meResponse))
        .mockResolvedValueOnce(Response.json({ projects: [{ id: "incomplete" }] })),
    );
    await expect(listCloudProjects(originA, auth)).resolves.toMatchObject({
      projects: [],
      warnings: [
        {
          code: "invalid_response",
          retryable: false,
          organization: { id: organization.id, name: organization.name, slug: organization.slug },
        },
      ],
    });

    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json(meResponse))
        .mockResolvedValueOnce(Response.json({ id: "incomplete" })),
    );
    await expect(createCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "invalid_response",
      exitCode: EXIT.network,
      retryable: false,
    });
  });

  it("retries a CLI GET after a 503 with injected backoff", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(Response.json(meResponse))
      .mockResolvedValueOnce(Response.json({ projects: [projectSummary] }));
    const sleep = vi.fn(async () => undefined);
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(
      listCloudProjects(originA, auth, 10_000, { fetch, sleep, now: () => 0 }),
    ).resolves.toMatchObject({ projects: [{ id: projectSummary.id }], warnings: [] });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(500);
  });

  it("does not retry non-idempotent project creation", async () => {
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(meResponse))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(createCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "network_error",
      retryable: true,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("returns successful organizations with structured warnings for failed listings", async () => {
    let failedOrganizationCalls = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/me"))
        return Response.json({
          ...meResponse,
          organizations: [organization, secondOrganization],
        });
      if (url.includes(`/orgs/${organization.id}/`))
        return Response.json({ projects: [projectSummary] });
      failedOrganizationCalls += 1;
      return Response.json(
        { error: { code: "internal", message: "Second organization is unavailable" } },
        { status: 503 },
      );
    });
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(
      listCloudProjects(originA, auth, 10_000, {
        fetch,
        sleep: async () => undefined,
        now: () => 0,
      }),
    ).resolves.toEqual({
      projects: [
        {
          organization: {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
          },
          ...projectSummary,
        },
      ],
      warnings: [
        {
          code: "internal",
          message: "Second organization is unavailable",
          retryable: true,
          organization: {
            id: secondOrganization.id,
            name: secondOrganization.name,
            slug: secondOrganization.slug,
          },
        },
      ],
    });
    expect(failedOrganizationCalls).toBe(3);
  });

  it.each([
    ["organization id", secondOrganization.id],
    ["organization slug", secondOrganization.slug],
  ])("selects a push organization by %s", async (_label, selector) => {
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({ ...meResponse, organizations: [organization, secondOrganization] }),
      )
      .mockResolvedValueOnce(Response.json({ ...projectSummary, orgId: secondOrganization.id }));
    vi.stubGlobal("fetch", fetchMock);
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(
      createCloudProject(originA, auth, ledger, undefined, selector),
    ).resolves.toMatchObject({ orgId: secondOrganization.id });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      `/api/v1/orgs/${secondOrganization.id}/projects`,
    );
  });

  it.each([
    ["Unknown", "missing", [organization, secondOrganization]],
    [
      "Ambiguous",
      "shared",
      [
        { ...organization, id: "shared", slug: "first" },
        { ...secondOrganization, id: "second", slug: "shared" },
      ],
    ],
  ])("rejects an %s organization selector and lists available organizations", async (expected, selector, organizations) => {
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...meResponse, organizations })),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(
      createCloudProject(originA, auth, ledger, undefined, selector),
    ).rejects.toMatchObject({
      code: "usage_error",
      message: expect.stringMatching(new RegExp(`^${expected} organization`)),
      exitCode: EXIT.usage,
    });
    await expect(createCloudProject(originA, auth, ledger, undefined, selector)).rejects.toThrow(
      "Available organizations:",
    );
  });

  it("requires --org for a multi-organization first push", async () => {
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ...meResponse, organizations: [organization, secondOrganization] }),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(createCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "usage_error",
      message: expect.stringContaining("Use --org <id-or-slug>"),
      exitCode: EXIT.usage,
    });
  });

  it("verifies and stores an explicit cloud binding", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(projectSummary)),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(bindCloudProject(originA, auth, ledger, projectSummary.id)).resolves.toEqual({
      project_id: projectSummary.id,
      local_project_id: "local-project-id",
    });
    expect(
      JSON.parse(await readFile(join(directory, "rfstudio", "cloud-bindings.json"), "utf8")),
    ).toEqual({ [originA]: { "local-project-id": projectSummary.id } });
  });

  it("records a verified pull as an origin-scoped binding", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "pulled-local-id",
        name: "Pulled project",
        createdAt: now,
        actorId: "test",
      }),
    );
    const state = currentState(ledger);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(
          Response.json({
            revision: 0,
            state,
            snapshotChecksum: checksum(state),
            stateSha256: "0".repeat(64),
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            revision: 0,
            state,
            snapshotChecksum: checksum(state),
            stateSha256: "0".repeat(64),
            createdAt: now,
          }),
        )
        .mockResolvedValueOnce(Response.json({ commits: [], headRevision: 0 })),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(pullCloudProject(originA, auth, "pulled-remote-id")).resolves.toEqual(ledger);
    expect(
      JSON.parse(await readFile(join(directory, "rfstudio", "cloud-bindings.json"), "utf8")),
    ).toEqual({ [originA]: { "pulled-local-id": "pulled-remote-id" } });
  });

  it("rejects a binding when the local project ids differ", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "different-local-id",
        name: "Different",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(projectSummary)),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(bindCloudProject(originA, auth, ledger, projectSummary.id)).rejects.toMatchObject({
      code: "usage_error",
      message: expect.stringContaining(
        "Local project id 'different-local-id' does not match cloud project local id 'local-project-id'",
      ),
      exitCode: EXIT.usage,
    });
    await expect(
      readFile(join(directory, "rfstudio", "cloud-bindings.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("turns a create collision into actionable bind-or-pull guidance", async () => {
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "local-project-id",
        name: "Project",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json(meResponse))
        .mockResolvedValueOnce(
          Response.json(
            { error: { code: "conflict", message: "Already exists" } },
            { status: 409 },
          ),
        ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };

    await expect(createCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "conflict",
      message:
        "A cloud project with this local project id already exists in Org (org); use 'rf-studio cloud bind' or pull it first",
      exitCode: EXIT.conflict,
    });
  });

  it("classifies malformed transport responses as invalid_response", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "invalid-remote",
        name: "Invalid remote",
        createdAt: now,
        actorId: "test",
      }),
    );
    const bindingPath = join(directory, "rfstudio", "cloud-bindings.json");
    await mkdir(dirname(bindingPath), { recursive: true });
    await writeFile(bindingPath, JSON.stringify({ "invalid-remote": "remote-id" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ revision: "zero" })),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(pushCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "invalid_response",
      exitCode: EXIT.network,
      retryable: false,
    });
  });

  it("classifies malformed OAuth success responses as invalid_response", async () => {
    const auth = {
      load: async () => null,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(
      deviceLogin(
        originA,
        auth,
        vi.fn(),
        vi.fn(async () => Response.json({})),
      ),
    ).rejects.toMatchObject({
      code: "invalid_response",
      exitCode: EXIT.network,
      retryable: false,
    });
  });

  it("classifies a non-JSON 5xx as retryable network failure instead of a CLI crash", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad gateway", { status: 502 })),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(
      listCloudProjects(originA, auth, undefined, { sleep: async () => undefined }),
    ).rejects.toMatchObject({
      code: "network_error",
      message: "Cloud request failed with status 502",
      exitCode: EXIT.network,
      retryable: true,
    });
  });

  it.each([
    {
      code: "unauthorized",
      message: "Authentication is required",
      status: 401,
      details: undefined,
      retryable: false,
      exitCode: EXIT.authorization,
    },
    {
      code: "forbidden",
      message: "Organization access is required",
      status: 403,
      details: undefined,
      retryable: false,
      exitCode: EXIT.authorization,
    },
    {
      code: "rate_limited",
      message: "Too many requests",
      status: 429,
      details: undefined,
      retryable: true,
      exitCode: EXIT.network,
    },
  ])("preserves structured API code $code with its actionable exit", async (failure) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            error: {
              code: failure.code,
              message: failure.message,
              ...(failure.details === undefined ? {} : { details: failure.details }),
            },
          },
          { status: failure.status },
        ),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(
      listCloudProjects(originA, auth, undefined, { sleep: async () => undefined }),
    ).rejects.toMatchObject({
      code: failure.code,
      message: failure.message,
      exitCode: failure.exitCode,
      retryable: failure.retryable,
    });
  });

  it("preserves a parsed 5xx code while using the retryable network exit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: { code: "internal", message: "Cloud worker unavailable" } },
          { status: 502 },
        ),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(
      listCloudProjects(originA, auth, undefined, { sleep: async () => undefined }),
    ).rejects.toMatchObject({
      code: "internal",
      message: "Cloud worker unavailable",
      exitCode: EXIT.network,
      retryable: true,
    });
  });

  it("turns an expired request deadline into a network error naming the server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(listCloudProjects(originA, auth, 1)).rejects.toMatchObject({
      code: "network_error",
      message: `Cloud request to ${originA} timed out`,
      exitCode: EXIT.network,
    });
  });

  it("rejects a push when the remote head does not match the local ledger prefix", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "diverged",
        name: "Diverged",
        createdAt: now,
        actorId: "test",
      }),
    );
    const bindingPath = join(directory, "rfstudio", "cloud-bindings.json");
    await mkdir(dirname(bindingPath), { recursive: true });
    await writeFile(bindingPath, JSON.stringify({ diverged: "remote-id" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          revision: 0,
          state: currentState(ledger),
          snapshotChecksum: "not-the-local-checksum",
          stateSha256: "0".repeat(64),
        }),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(pushCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "revision_conflict",
      exitCode: 5,
    });
    delete process.env.XDG_CONFIG_HOME;
  });

  it("reports a remote-ahead push as the same revision conflict scripts already handle", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "behind",
        name: "Behind",
        createdAt: now,
        actorId: "test",
      }),
    );
    const bindingPath = join(directory, "rfstudio", "cloud-bindings.json");
    await mkdir(dirname(bindingPath), { recursive: true });
    await writeFile(bindingPath, JSON.stringify({ behind: "remote-id" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          revision: 1,
          state: currentState(ledger),
          snapshotChecksum: "remote-checksum",
          stateSha256: "0".repeat(64),
        }),
      ),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(pushCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "revision_conflict",
      message: "Cloud project is ahead of the local portable project",
      exitCode: EXIT.conflict,
    });
  });

  it("classifies transport fetch failures at the CLI cloud boundary", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "offline",
        name: "Offline",
        createdAt: now,
        actorId: "test",
      }),
    );
    const bindingPath = join(directory, "rfstudio", "cloud-bindings.json");
    await mkdir(dirname(bindingPath), { recursive: true });
    await writeFile(bindingPath, JSON.stringify({ offline: "remote-id" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed: ECONNREFUSED");
      }),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(pushCloudProject(originA, auth, ledger)).rejects.toMatchObject({
      code: "network_error",
      message: expect.stringContaining(originA),
      exitCode: EXIT.network,
    });
  });

  it("normalizes to an origin and warns for non-local HTTP", async () => {
    const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await cloudServer("http://example.test/path")).toBe("http://example.test");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("insecure HTTP"));
  });

  it("resolves explicit, environment, then persisted cloud servers in that order", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    // There is no hosted default (ADR 0008): nothing configured is a usage error.
    await expect(cloudServer()).rejects.toMatchObject({
      code: "server_not_configured",
      message: NO_CLOUD_SERVER_MESSAGE,
      exitCode: EXIT.usage,
    });

    await storeDefaultCloudServer("https://default.example/path");
    expect(JSON.parse(await readFile(cloudConfigPath(), "utf8"))).toEqual({
      default_server: "https://default.example",
    });
    expect(await cloudServer()).toBe("https://default.example");

    process.env.RF_STUDIO_CLOUD_URL = "https://environment.example/path";
    expect(await cloudServer()).toBe("https://environment.example");
    expect(await cloudServer("https://explicit.example/path")).toBe("https://explicit.example");
  });

  it("whoami reports identity, organization roles, server, and an expired stored token", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    await new FileHostedAuthTokenCapability(originA).store({
      ...tokens,
      expiresAt: "2026-08-26T00:00:00.000Z",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(me)),
    );
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    expect(
      await runCli(["whoami", "--server", originA, "--json"], {
        now: () => Date.parse(now),
      }),
    ).toBe(EXIT.success);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      command: "whoami",
      data: {
        user: me.user,
        organizations: [
          { id: "org-id", name: "Test Organization", slug: "test-org", role: "admin" },
        ],
        server: originA,
        token: {
          credentials_exist: true,
          expires_at: "2026-08-26T00:00:00.000Z",
          expired: true,
        },
      },
    });
  });

  it("whoami uses the authorization exit when no credential exists", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    expect(await runCli(["whoami", "--server", originA, "--json"])).toBe(EXIT.authorization);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      command: "whoami",
      error: {
        code: "unauthorized",
        message: "Run 'rf-studio login' first",
        details: {
          server: originA,
          token: { credentials_exist: false, expires_at: null, expired: null },
        },
      },
    });
  });

  it("keeps diagnostics offline and reports a null server for an unconfigured cloud", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const network = vi.fn(() => {
      throw new Error("diagnostics must not use the network");
    });
    vi.stubGlobal("fetch", network);
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    expect(await runCli(["diagnostics", "--json"])).toBe(EXIT.success);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      command: "diagnostics",
      data: {
        cloud: {
          server: null,
          credential_file: join(directory, "rfstudio", "credentials.json"),
          credential_file_permissions_safe: null,
          credentials_exist: false,
          expires_at: null,
          expired: null,
        },
      },
    });
    expect(network).not.toHaveBeenCalled();
  });

  it("logout reports whether credentials actually existed for the selected origin", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    await new FileHostedAuthTokenCapability(originA).store(tokens);
    const stdout: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    expect(await runCli(["logout", "--server", originA, "--json"])).toBe(EXIT.success);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      data: { logged_out: true, had_credentials: true },
    });
    stdout.length = 0;
    expect(await runCli(["logout", "--server", originA, "--json"])).toBe(EXIT.success);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      data: { logged_out: true, had_credentials: false },
    });
  });

  it("logout with no server configured removes every stored credential, including the old default", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    delete process.env.RF_STUDIO_CLOUD_URL;
    const network = vi.fn(() => {
      throw new Error("logout must not use the network");
    });
    vi.stubGlobal("fetch", network);
    await new FileHostedAuthTokenCapability("https://studio.example.com").store(tokens);
    await new FileHostedAuthTokenCapability(originA).store(tokens);
    const stdout: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    expect(await runCli(["logout", "--json"])).toBe(EXIT.success);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      data: {
        logged_out: true,
        had_credentials: true,
        servers: [originA, "https://studio.example.com"].sort(),
      },
    });
    expect(existsSync(credentialsPath())).toBe(false);
    stdout.length = 0;
    expect(await runCli(["logout", "--json"])).toBe(EXIT.success);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      data: { logged_out: true, had_credentials: false, servers: [] },
    });
    expect(network).not.toHaveBeenCalled();
  });

  it("emits JSON login progress without opening a browser and only opens on an interactive login", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const openBrowser = vi.fn();
    const fakeLogin: NonNullable<RunCliDependencies["deviceLogin"]> = async (
      _server,
      _auth,
      announce,
    ) => {
      announce({ verificationUri: "https://verify.example/code", userCode: "ABCD-EFGH" });
      return tokens;
    };

    expect(
      await runCli(["login", "--server", originA, "--json"], {
        deviceLogin: fakeLogin,
        openBrowser,
        stdoutIsTTY: true,
      }),
    ).toBe(EXIT.success);
    expect(JSON.parse(stderr.join(""))).toEqual({
      type: "device_authorization",
      verification_uri: "https://verify.example/code",
      user_code: "ABCD-EFGH",
    });
    expect(JSON.parse(stdout.join(""))).toMatchObject({ ok: true, command: "login" });
    expect(openBrowser).not.toHaveBeenCalled();

    stdout.length = 0;
    stderr.length = 0;
    await runCli(["login", "--server", originA], {
      deviceLogin: fakeLogin,
      openBrowser,
      stdoutIsTTY: false,
    });
    expect(openBrowser).not.toHaveBeenCalled();

    stdout.length = 0;
    stderr.length = 0;
    await runCli(["login", "--server", originA], {
      deviceLogin: fakeLogin,
      openBrowser,
      stdoutIsTTY: true,
    });
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(openBrowser).toHaveBeenCalledWith("https://verify.example/code");
  });

  it("login --set-default persists the successfully selected origin", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const fakeLogin: NonNullable<RunCliDependencies["deviceLogin"]> = async (
      _server,
      _auth,
      announce,
    ) => {
      announce({ verificationUri: "https://verify.example", userCode: "ABCD" });
      return tokens;
    };
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);

    expect(
      await runCli(["login", "--server", "https://default.example/path", "--set-default"], {
        deviceLogin: fakeLogin,
        stdoutIsTTY: false,
      }),
    ).toBe(EXIT.success);
    expect(await cloudServer()).toBe("https://default.example");
  });

  it("login without a configured server fails as a usage error and says how to set one", async () => {
    // There is no hosted default (ADR 0008): a bare `rf-studio login` must not guess a server.
    process.env.XDG_CONFIG_HOME = directory;
    const deviceLoginSpy = vi.fn<NonNullable<RunCliDependencies["deviceLogin"]>>();
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    expect(await runCli(["login", "--json"], { deviceLogin: deviceLoginSpy })).toBe(EXIT.usage);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      command: "login",
      error: { code: "server_not_configured", message: NO_CLOUD_SERVER_MESSAGE },
    });
    expect(NO_CLOUD_SERVER_MESSAGE).toContain("--server");
    expect(NO_CLOUD_SERVER_MESSAGE).toContain("RF_STUDIO_CLOUD_URL");
    expect(NO_CLOUD_SERVER_MESSAGE).toContain("rf-studio login --server <url> --set-default");

    expect(await runCli(["login"], { deviceLogin: deviceLoginSpy })).toBe(EXIT.usage);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(NO_CLOUD_SERVER_MESSAGE));
    expect(deviceLoginSpy).not.toHaveBeenCalled();
    await expect(readFile(cloudConfigPath(), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("login signs in to the server from RF_STUDIO_CLOUD_URL or the saved default", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const servers: string[] = [];
    const fakeLogin: NonNullable<RunCliDependencies["deviceLogin"]> = async (
      server,
      _auth,
      announce,
    ) => {
      servers.push(server);
      announce({ verificationUri: `${server}/device`, userCode: "ABCD-EFGH" });
      return tokens;
    };
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);

    process.env.RF_STUDIO_CLOUD_URL = `${originA}/path`;
    expect(await runCli(["login"], { deviceLogin: fakeLogin, stdoutIsTTY: false })).toBe(
      EXIT.success,
    );
    delete process.env.RF_STUDIO_CLOUD_URL;
    await storeDefaultCloudServer(originB);
    expect(await runCli(["login"], { deviceLogin: fakeLogin, stdoutIsTTY: false })).toBe(
      EXIT.success,
    );
    expect(servers).toEqual([originA, originB]);
  });

  it("does not treat Object prototype properties as project bindings", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "constructor",
        name: "Safe",
        createdAt: now,
        actorId: "test",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/v1/me")) return Response.json(meResponse);
        expect(String(input)).toContain("/api/v1/orgs/org-id/projects");
        return Response.json(projectSummary);
      }),
    );
    const auth = {
      load: async () => tokens,
      store: async () => {},
      clear: async () => {},
      refresh: async () => tokens,
    };
    await expect(pushCloudProject(originA, auth, ledger)).resolves.toMatchObject({ created: true });
    delete process.env.XDG_CONFIG_HOME;
  });

  it("runCli refuses every server command when no server is configured", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const network = vi.fn(() => {
      throw new Error("an unconfigured cloud command must not use the network");
    });
    vi.stubGlobal("fetch", network);
    const stdout: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const file = join(directory, "plan.rfstudio.json");
    const commands = [
      ["whoami"],
      ["cloud", "projects"],
      ["cloud", "push", file],
      ["cloud", "pull", "remote-id", join(directory, "pulled.rfstudio")],
      ["cloud", "bind", file, "remote-id"],
    ];

    for (const command of commands) {
      stdout.length = 0;
      expect(await runCli([...command, "--json"])).toBe(EXIT.usage);
      expect(JSON.parse(stdout.join(""))).toMatchObject({
        ok: false,
        error: { code: "server_not_configured", message: NO_CLOUD_SERVER_MESSAGE },
      });
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("runCli reaches the server from --server, RF_STUDIO_CLOUD_URL, or the saved default", async () => {
    // Each configured source resolves a server, so a signed-out command gets as far as
    // asking for login instead of failing for a missing server.
    process.env.XDG_CONFIG_HOME = directory;
    const network = vi.fn(() => {
      throw new Error("a signed-out cloud command must not use the network");
    });
    vi.stubGlobal("fetch", network);
    const stdout: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const signedOut = { ok: false, error: { code: "unauthorized" } };
    const pull = ["cloud", "pull", "remote-id", join(directory, "pulled.rfstudio"), "--json"];

    expect(await runCli([...pull, "--server", originA])).toBe(EXIT.authorization);
    expect(JSON.parse(stdout.join(""))).toMatchObject(signedOut);

    stdout.length = 0;
    process.env.RF_STUDIO_CLOUD_URL = originA;
    expect(await runCli(["cloud", "projects", "--json"])).toBe(EXIT.authorization);
    expect(JSON.parse(stdout.join(""))).toMatchObject(signedOut);
    delete process.env.RF_STUDIO_CLOUD_URL;

    stdout.length = 0;
    await storeDefaultCloudServer(originB);
    expect(await runCli(pull)).toBe(EXIT.authorization);
    expect(JSON.parse(stdout.join(""))).toMatchObject(signedOut);
    expect(network).not.toHaveBeenCalled();
  });

  it("runCli exposes authorization and gateway failures with distinct exits and messages", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    await new FileHostedAuthTokenCapability(originA).store(tokens);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: { code: "forbidden", message: "Editing needs the editor role" } },
          { status: 403 },
        ),
      ),
    );

    expect(await runCli(["cloud", "projects", "--server", originA])).toBe(EXIT.authorization);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Editing needs the editor role"));

    stderr.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad gateway", { status: 502 })),
    );
    expect(await runCli(["cloud", "projects", "--server", originA])).toBe(EXIT.network);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("Cloud request failed with status 502"),
    );
  });

  it("runCli classifies OAuth registration and refresh rejection as authorization failures", async () => {
    process.env.XDG_CONFIG_HOME = directory;
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 400 })),
    );

    expect(await runCli(["login", "--server", originA])).toBe(EXIT.authorization);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("OAuth client registration failed with status 400"),
    );

    stderr.mockClear();
    await new FileHostedAuthTokenCapability(originA).store(tokens);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/api/auth/oauth2/token")
          ? new Response(null, { status: 400 })
          : new Response(null, { status: 401 }),
      ),
    );
    expect(await runCli(["cloud", "projects", "--server", originA])).toBe(EXIT.authorization);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("Token refresh failed with status 400"),
    );
  });
});
