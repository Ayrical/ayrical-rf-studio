import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import committedOpenApi from "../openapi.json";
import {
  API_ERROR_CODES,
  apiErrorEnvelopeSchema,
  createOpenApiDocument,
  httpStatusForErrorCode,
  instanceResponseSchema,
  invitationResponseSchema,
  invitationTokenSchema,
  meResponseSchema,
  paths,
  ROUTES,
  type RouteId,
  roleAtLeast,
  routePatterns,
} from "../src/index.js";

const NOW = "2026-08-27T12:00:00.000Z";
const SHA256 = "a".repeat(64);
const state = createEmptyProject({
  projectId: "local-project-1",
  name: "Microwave plan",
  createdAt: NOW,
  actorId: "user-1",
});
const ledger = createProjectLedger(state);

const scenario = {
  externalId: "baseline",
  name: "Baseline",
  state: "draft" as const,
  headRevision: 0,
};

const project = {
  id: "project-1",
  orgId: "org-1",
  localProjectId: "local-project-1",
  name: "Microwave plan",
  lifecycleState: "proposed" as const,
  portableFormat: "rfstudio.portable-project" as const,
  portableFormatVersion: 6,
  projectSchemaVersion: 3,
  currentRevision: 0,
  createdBy: "user-1",
  createdAt: NOW,
  updatedAt: NOW,
  scenarios: [scenario],
};

const transaction = {
  id: "transaction-1",
  commandChecksum: "fnv:command",
  chainChecksum: "fnv:chain",
  actorId: "user-1",
  actorType: "human" as const,
  occurredAt: NOW,
  baseRevision: 0,
  committedRevision: 1,
  events: [],
};
const { chainChecksum: _chainChecksum, ...remoteTransaction } = transaction;

const remoteHead = {
  revision: 0,
  state,
  snapshotChecksum: ledger.snapshots[0]?.checksum ?? "snapshot",
  stateSha256: SHA256,
};

const blob = {
  sha256: SHA256,
  byteSize: 3,
  mediaType: "text/plain",
  createdAt: NOW,
};

const user = { id: "user-1", email: "user@example.com", name: "Example User" };
const organization = { id: "org-1", slug: "example", name: "Example Organization" };
const invitation = {
  id: "invitation-1",
  organizationId: "org-1",
  email: "invitee@example.com",
  role: "editor" as const,
  status: "pending" as const,
  expiresAt: NOW,
};

const requestExamples: Partial<Record<RouteId, unknown>> = {
  createProject: {
    localProjectId: "local-project-1",
    name: "Microwave plan",
    ledger,
  },
  createProjectCommit: {
    originalTransactionId: "local-transaction-1",
    transactionId: "transaction-1",
    baseRevision: 0,
    transaction,
    resultingState: state,
    snapshotChecksum: remoteHead.snapshotChecksum,
  },
  recordConflictResolution: {
    type: "conflict.resolved",
    resolutionId: "resolution-1",
    strategy: "choose-remote",
    pendingChange: {
      localTransactionId: "local-transaction-1",
      cloudBaseRevision: 0,
      commands: [{ type: "site.create", siteId: "site-1" }],
      metadata: { actorId: "user-1", actorType: "human", createdAt: NOW },
    },
    conflict: {
      pendingTransactionId: "local-transaction-1",
      reason: "same-object-changed",
      objectKeys: ["site:site-1"],
      remoteTransactionIds: ["transaction-1"],
      message: "Site site-1 changed remotely.",
    },
    actorId: "user-1",
    actorType: "human",
    occurredAt: NOW,
    projectRevisionBefore: 0,
    projectRevisionAfter: 1,
  },
  updateSyncClient: {
    lastPulledRevision: 0,
    clientName: "Field laptop",
    platform: "darwin",
  },
  putProjectBlob: new Uint8Array([97, 98, 99]),
  bootstrap: {
    token: "one-time-token",
    email: "owner@example.com",
    name: "Instance Owner",
    password: "correct horse battery staple",
    organization: { name: "Example Organization", slug: "example" },
  },
  createInvitation: { email: "invitee@example.com", role: "editor" },
  signUpWithInvitation: {
    token: "a".repeat(43),
    name: "Invitee",
    password: "correct horse battery staple",
  },
  acceptInvitation: { token: "a".repeat(43) },
};

const responseExamples: Record<RouteId, unknown> = {
  getInstance: { kind: "rfstudio-server", apiVersion: "v1", version: "0.1.0" },
  bootstrap: { user, organization },
  getMe: {
    user,
    organizations: [{ ...organization, role: "owner" }],
  },
  listProjects: { projects: [project] },
  createProject: project,
  getProject: project,
  getProjectHead: remoteHead,
  getProjectTransactions: {
    commits: [
      {
        transaction: remoteTransaction,
        snapshotChecksum: remoteHead.snapshotChecksum,
      },
    ],
    headRevision: 1,
  },
  createProjectCommit: { committedRevision: 1, wasDuplicate: false },
  recordConflictResolution: { wasDuplicate: false },
  getLatestProjectCheckpoint: { ...remoteHead, createdAt: NOW },
  updateSyncClient: undefined,
  listProjectScenarios: { scenarios: [scenario] },
  putProjectBlob: blob,
  headProjectBlob: undefined,
  getProjectBlob: new Uint8Array([97, 98, 99]),
  listProjectBlobs: { blobs: [blob] },
  createInvitation: {
    invitation,
    url: `https://rfstudio.example.com/accept-invitation?invitationId=invitation-1#token=${"a".repeat(43)}`,
    emailSent: false,
  },
  signUpWithInvitation: { user, organization },
  acceptInvitation: { user, organization },
};

describe("route contracts", () => {
  it("round-trips a valid response and rejects a malformed response for every route", () => {
    for (const route of ROUTES) {
      const example = responseExamples[route.id];
      expect(route.response.parse(example), route.id).toEqual(example);
      expect(route.response.safeParse(null).success, route.id).toBe(false);
    }
  });

  it("round-trips a valid request and rejects a malformed request for every request route", () => {
    for (const route of ROUTES) {
      if (!("request" in route)) continue;
      const example = requestExamples[route.id];
      expect(example, `${route.id} is missing its test request`).not.toBeUndefined();
      expect(route.request.parse(example), route.id).toEqual(example);
      expect(route.request.safeParse(null).success, route.id).toBe(false);
    }
  });
});

describe("authorization", () => {
  it("orders cumulative organization roles", () => {
    expect(roleAtLeast("owner", "admin")).toBe(true);
    expect(roleAtLeast("admin", "editor")).toBe(true);
    expect(roleAtLeast("editor", "reviewer")).toBe(true);
    expect(roleAtLeast("reviewer", "viewer")).toBe(true);
    expect(roleAtLeast("viewer", "reviewer")).toBe(false);
    expect(roleAtLeast("editor", "admin")).toBe(false);
  });

  it("no longer carries entitlements or seats on /me", () => {
    expect(
      meResponseSchema.safeParse({
        user,
        organizations: [{ ...organization, role: "owner", entitlements: {} }],
      }).success,
    ).toBe(false);
    expect(
      apiErrorEnvelopeSchema.safeParse({ error: { code: "not_entitled", message: "x" } }).success,
    ).toBe(false);
  });
});

it("maps every public error code to its HTTP status", () => {
  expect(
    Object.fromEntries(API_ERROR_CODES.map((code) => [code, httpStatusForErrorCode(code)])),
  ).toEqual({
    unauthorized: 401,
    forbidden: 403,
    not_found: 404,
    validation_failed: 400,
    unsupported_schema_version: 400,
    revision_conflict: 409,
    idempotency_conflict: 409,
    conflict: 409,
    payload_too_large: 413,
    quota_exceeded: 413,
    rate_limited: 429,
    internal: 500,
  });
});

it("keeps the committed OpenAPI document semantically identical to the route table", () => {
  expect(createOpenApiDocument()).toEqual(committedOpenApi);
});

it("regenerates the committed OpenAPI document without a byte-level diff", () => {
  const packageDirectory = fileURLToPath(new URL("..", import.meta.url));
  const openApiPath = fileURLToPath(new URL("../openapi.json", import.meta.url));
  const before = readFileSync(openApiPath, "utf8");

  // Launch the JS entry point with Node; Windows cannot execFile a pnpm.cmd shim.
  const viteNode = createRequire(import.meta.url).resolve("vite-node/vite-node.mjs");
  execFileSync(process.execPath, [viteNode, "scripts/generate-openapi.mjs"], {
    cwd: packageDirectory,
    stdio: "pipe",
  });

  expect(readFileSync(openApiPath, "utf8")).toBe(before);
});

it("builds encoded API paths", () => {
  expect(paths.projectCommits("project/one")).toBe("/api/v1/projects/project%2Fone/commits");
  expect(paths.organizationInvitations("org one")).toBe("/api/v1/orgs/org%20one/invitations");
  expect(paths.invitationSignUp("inv/1")).toBe("/api/v1/invitations/inv%2F1/sign-up");
  expect(paths.invitationAccept("inv/1")).toBe("/api/v1/invitations/inv%2F1/accept");
  expect(paths.instance).toBe("/api/v1/instance");
});

describe("instance identification", () => {
  it("identifies an Ayrical RF Studio server at a fixed unauthenticated path", () => {
    expect(paths.instance).toBe("/api/v1/instance");
    const route = ROUTES.find(({ id }) => id === "getInstance");
    expect(route).toMatchObject({ method: "GET", path: "/api/v1/instance" });
    expect(route && "minimumRole" in route).toBe(false);
  });

  it("accepts extra server fields but only the exact kind and API version", () => {
    expect(
      instanceResponseSchema.safeParse({
        kind: "rfstudio-server",
        apiVersion: "v1",
        version: "1.2.3",
      }).success,
    ).toBe(true);
    for (const value of [
      { kind: "rfstudio-server", apiVersion: "v2" },
      { kind: "something-else", apiVersion: "v1" },
      { apiVersion: "v1" },
      "<!doctype html>",
      [],
    ])
      expect(instanceResponseSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });
});

describe("invitation links", () => {
  it("require a long one-time secret and hide the link when email delivers it", () => {
    for (const token of ["", "short", "a".repeat(42), `${"a".repeat(43)}!`])
      expect(invitationTokenSchema.safeParse(token).success, token).toBe(false);
    expect(invitationTokenSchema.safeParse("A-_9".repeat(11)).success).toBe(true);
    expect(
      invitationResponseSchema.safeParse({
        invitation: {
          id: "invitation-1",
          organizationId: "org-1",
          email: "invitee@example.com",
          role: "editor",
          status: "pending",
          expiresAt: "2026-10-14T00:00:00.000Z",
        },
        emailSent: true,
      }).success,
    ).toBe(true);
  });
});

it("keeps Hono route patterns aligned with path builders", () => {
  const resolve = (pattern: string, params: Record<string, string>) =>
    pattern.replace(/:([A-Za-z0-9]+)/g, (_, name: string) => {
      const value = params[name];
      if (value === undefined) throw new Error(`Missing route parameter: ${name}`);
      return encodeURIComponent(value);
    });

  expect(resolve(routePatterns.organizationInvitations, { orgId: "org one" })).toBe(
    paths.organizationInvitations("org one"),
  );
  expect(resolve(routePatterns.invitationSignUp, { invitationId: "inv one" })).toBe(
    paths.invitationSignUp("inv one"),
  );
  expect(resolve(routePatterns.invitationAccept, { invitationId: "inv one" })).toBe(
    paths.invitationAccept("inv one"),
  );
  expect(resolve(routePatterns.projectBlob, { projectId: "p 1", sha256: SHA256 })).toBe(
    paths.projectBlob("p 1", SHA256),
  );
});
