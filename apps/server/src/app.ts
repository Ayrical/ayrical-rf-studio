import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import {
  API_VERSION,
  ApiError,
  bootstrapRequestSchema,
  commitRequestSchema,
  conflictResolutionRecordSchema,
  createInvitationRequestSchema,
  createProjectRequestSchema,
  DEFAULT_PULL_LIMIT,
  type InstanceResponse,
  type InvitationResponse,
  invitationAcceptRequestSchema,
  invitationSignUpRequestSchema,
  MAX_BLOB_BYTES,
  MAX_EVENTS_BYTES,
  MAX_PULL_LIMIT,
  MAX_STATE_BYTES,
  type OrgRole,
  paths,
  routePatterns,
  syncClientRequestSchema,
} from "@ayrical-rf/cloud-api";
import { isSupportedProjectSchemaVersion } from "@ayrical-rf/project-core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import packageJson from "../package.json" with { type: "json" };
import {
  acceptInvitationWithSecret,
  bootstrapOwner,
  issueInvitationSecret,
  signUpWithInvitation,
} from "./accounts.js";
import { type Assets, noAssets } from "./assets.js";
import { type CloudAuth, mcpResourceUrl } from "./auth.js";
import type { AuthEmail } from "./auth-email.js";
import { createAuthRouteGuard } from "./auth-guards.js";
import { blobRange } from "./blob-range.js";
import { registerBrowserAuth } from "./browser-auth.js";
import type { Db } from "./db.js";
import type { FileStore } from "./files.js";
import { createAccountMcpHandler } from "./hosted-account-mcp.js";
import { createHostedMcpHandler } from "./hosted-mcp.js";
import { apiError, parseCheckpointBound, parseJson, requireSameOrigin } from "./http.js";
import { KeyedMutex } from "./keyed-mutex.js";
import type { LedgerStore } from "./ledger.js";
import { withNativeLoopbackDefault } from "./oauth-registration.js";
import {
  type CloudVariables,
  createBetterAuthPrincipalResolver,
  type PrincipalResolver,
  principalMiddleware,
} from "./principal.js";
import { registerCloudProject, requireProjectCreation } from "./project-registration.js";
import { CloudRepository } from "./repository.js";
import { submissionIdentity } from "./submission.js";

export const SERVER_VERSION: string = packageJson.version;

const MiB = 1024 * 1024;
/**
 * Request body limits, from the caps each route enforces. Bodies are buffered and parsed on the
 * server's single event loop, so nothing larger than a route can accept is read.
 */
const BODY_LIMITS = {
  /** A blob is stored as sent. */
  blob: MAX_BLOB_BYTES,
  /** Resulting state, the transaction's events, and the commit envelope. */
  commit: MAX_STATE_BYTES + MAX_EVENTS_BYTES + MiB,
  /** A whole portable ledger: genesis, checkpoints, head and every transaction. */
  import: 128 * MiB,
  /**
   * Hosted MCP tool calls. Their largest input is 10 MiB of import or package source text
   * (MAX_IMPORT_SOURCE_BYTES and friends), sent as a JSON string, where escaping can grow each
   * byte to six (`\u0000`); plus the JSON-RPC envelope.
   */
  mcp: 6 * 10 * MiB + MiB,
  /** Everything else: accounts, invitations, cursors, conflict records. */
  default: MiB,
} as const;
const SHA256 = /^[a-f0-9]{64}$/u;

export interface AppServices {
  publicUrl: string;
  bootstrapToken?: string;
  orgStorageQuotaBytes: number;
  db: Db;
  files: FileStore;
  ledger: LedgerStore;
  auth: CloudAuth;
  email: AuthEmail;
  assets?: Assets;
  repository?: CloudRepository;
  resolver?: PrincipalResolver;
}

interface BlobRow {
  sha256: string;
  byte_size: number;
  media_type: string;
  created_at: string;
}

function blobFromRow(row: BlobRow) {
  return {
    sha256: row.sha256,
    byteSize: row.byte_size,
    mediaType: row.media_type,
    createdAt: row.created_at,
  };
}

function requireSchemaVersion(version: unknown): void {
  if (!isSupportedProjectSchemaVersion(version))
    throw new ApiError(
      "unsupported_schema_version",
      `Project schema version ${String(version)} is not supported`,
    );
}

export function createApp(services: AppServices) {
  const { auth, db, files, ledger, email, publicUrl } = services;
  const repository = services.repository ?? new CloudRepository(db);
  const resolver = services.resolver ?? createBetterAuthPrincipalResolver(auth, db);
  const assets = services.assets ?? noAssets;
  const blobLocks = new KeyedMutex();
  const app = new Hono<{ Variables: CloudVariables }>();
  app.onError((error, c) => apiError(c, error));
  app.use("*", async (c, next) => {
    await next();
    if (c.res.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() === "text/html") {
      // Preserve the release's HTML bytes: a CDN or proxy in front of the server must not rewrite
      // or inject into the pages that carry the sign-in and consent surfaces.
      const cacheControl = c.res.headers.get("Cache-Control");
      if (
        !cacheControl?.split(",").some((value) => value.trim().toLowerCase() === "no-transform")
      ) {
        c.header("Cache-Control", cacheControl ? `${cacheControl}, no-transform` : "no-transform");
      }
    }
  });
  const limit = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => apiError(c, new ApiError("payload_too_large", "Request body is too large")),
    });
  const limits = Object.fromEntries(
    Object.entries(BODY_LIMITS).map(([route, bytes]) => [route, limit(bytes)]),
  ) as Record<keyof typeof BODY_LIMITS, ReturnType<typeof limit>>;
  const pattern = (route: string) =>
    new RegExp(`^${route.replace(/:[A-Za-z0-9]+/gu, "[^/]+")}$`, "u");
  const projectBlob = pattern(routePatterns.projectBlob);
  const projectCommits = pattern(routePatterns.projectCommits);
  const organizationProjects = pattern(routePatterns.organizationProjects);
  app.use("/api/*", (c, next) => {
    const route =
      c.req.method === "PUT" && projectBlob.test(c.req.path)
        ? "blob"
        : c.req.method === "POST" && projectCommits.test(c.req.path)
          ? "commit"
          : c.req.method === "POST" && organizationProjects.test(c.req.path)
            ? "import"
            : "default";
    return limits[route](c, next);
  });
  app.use("/mcp", limits.mcp);
  app.use("/mcp/*", limits.mcp);

  // Unauthenticated: how a client recognizes an Ayrical RF Studio server (ADR 0008).
  app.get(paths.instance, (c) =>
    c.json(
      {
        kind: "rfstudio-server",
        apiVersion: API_VERSION,
        version: SERVER_VERSION,
      } satisfies InstanceResponse,
      200,
      { "Cache-Control": "no-store" },
    ),
  );
  app.post(paths.bootstrap, async (c) => {
    const input = await parseJson(c.req.raw, (body) => bootstrapRequestSchema.parse(body));
    return c.json(await bootstrapOwner(db, auth, services.bootstrapToken, input), 201);
  });
  // Public: the invitation link's one-time secret is the credential. A link that came by email
  // proves the invitee's mailbox; one an administrator handed out does not (accounts.ts).
  app.post(routePatterns.invitationSignUp, async (c) => {
    const input = await parseJson(c.req.raw, (body) => invitationSignUpRequestSchema.parse(body));
    const account = await signUpWithInvitation(db, auth, c.req.param("invitationId"), input, {
      emailVerified: email.enabled,
    });
    return c.json(account, 201);
  });

  const guardAuthRoute = createAuthRouteGuard({ auth, db, emailEnabled: email.enabled });
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    await guardAuthRoute(c.req.raw);
    const request =
      c.req.method === "POST" && c.req.path === "/api/auth/oauth2/register"
        ? await withNativeLoopbackDefault(c.req.raw)
        : c.req.raw;
    const response = await auth.handler(request);
    // Account-action redirects contain bearer tokens; never cache or send them as referrers.
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Referrer-Policy", "no-referrer");
    return new Response(response.body, { status: response.status, headers });
  });
  const authDiscoveryAtIssuer = (request: Request) => {
    const url = new URL(request.url);
    url.pathname = `/api/auth${url.pathname}`;
    return auth.handler(new Request(url, request));
  };
  // better-auth's MCP/provider hooks match RFC 8414/9728 discovery at the origin root even though
  // the rest of its router is mounted below /api/auth. OpenID configuration is the issuer-path
  // exception. These root paths are matched before the web client fallback (#433).
  app.on(
    ["GET", "HEAD"],
    ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/*"],
    (c) => auth.handler(c.req.raw),
  );
  app.on(
    ["GET", "HEAD"],
    ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/*"],
    (c) => auth.handler(c.req.raw),
  );
  app.on(["GET", "HEAD"], "/.well-known/openid-configuration", (c) =>
    authDiscoveryAtIssuer(c.req.raw),
  );
  const mcpServices = { auth, ledger, repository, resource: mcpResourceUrl(publicUrl) };
  const hostedMcp = createHostedMcpHandler(mcpServices);
  const accountMcp = createAccountMcpHandler(mcpServices);
  // `/mcp` is the OAuth resource itself: one account-wide connection, projectId on every call.
  app.all("/mcp", (c) => accountMcp(c.req.raw));
  app.all("/mcp/:projectId", (c) => hostedMcp(c.req.raw, c.req.param("projectId")));
  registerBrowserAuth(app, publicUrl, auth, assets);

  app.use("/api/v1/*", principalMiddleware(resolver));
  app.use("/api/v1/*", async (c, next) => {
    const expectedUser = c.req.header("x-rfstudio-expected-user");
    if (expectedUser !== undefined && expectedUser !== c.var.principal.userId)
      throw new ApiError(
        "forbidden",
        "The signed-in account changed. Restore the original session before continuing this project.",
      );
    if (
      c.var.principal.kind === "session" &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)
    ) {
      requireSameOrigin(c.req.raw, publicUrl);
    }
    await next();
  });
  app.get(paths.me, async (c) => {
    const result = await repository.me(c.var.principal.userId);
    if (result === null) throw new ApiError("not_found", "User was not found");
    return c.json(result);
  });
  app.post(routePatterns.organizationInvitations, async (c) => {
    if (c.var.principal.kind !== "session")
      throw new ApiError("forbidden", "Inviting members requires a signed-in browser session");
    const orgId = c.req.param("orgId");
    await repository.requireOrganizationRole(c.var.principal.userId, orgId, "admin");
    const input = await parseJson(c.req.raw, (body) => createInvitationRequestSchema.parse(body));
    // Better Auth re-checks the inviter's permission and owns invitation state and email.
    const invitation = await auth.api.createInvitation({
      headers: c.req.raw.headers,
      // Inviting a pending address again resends it, with a fresh link secret.
      body: { email: input.email, role: input.role, organizationId: orgId, resend: true },
    });
    // With email the link and its secret went only to the invitee. Without email the inviting
    // administrator receives the link once, here, to hand over; it is never shown again.
    const url = email.enabled
      ? undefined
      : email.invitationUrl(invitation.id, issueInvitationSecret(db, invitation.id));
    return c.json(
      {
        invitation: {
          id: invitation.id,
          organizationId: invitation.organizationId,
          email: invitation.email,
          role: invitation.role as OrgRole,
          status: invitation.status as InvitationResponse["invitation"]["status"],
          expiresAt: new Date(invitation.expiresAt).toISOString(),
        },
        ...(url === undefined ? {} : { url }),
        emailSent: email.enabled,
      } satisfies InvitationResponse,
      201,
    );
  });
  app.post(routePatterns.invitationAccept, async (c) => {
    if (c.var.principal.kind !== "session")
      throw new ApiError(
        "forbidden",
        "Accepting an invitation requires a signed-in browser session",
      );
    const input = await parseJson(c.req.raw, (body) => invitationAcceptRequestSchema.parse(body));
    const user = await repository.userById(c.var.principal.userId);
    if (user === null) throw new ApiError("not_found", "User was not found");
    return c.json(
      acceptInvitationWithSecret(db, c.req.param("invitationId"), input.token, user),
      201,
    );
  });
  const projectAccess = async (c: { var: CloudVariables }, projectId: string, role: OrgRole) => {
    const project = await repository.project(projectId);
    if (!project) throw new ApiError("not_found", "Project was not found");
    await repository.requireOrganizationRole(c.var.principal.userId, project.orgId, role);
    return project;
  };

  app.get(routePatterns.organizationProjects, async (c) => {
    const orgId = c.req.param("orgId");
    await repository.requireOrganizationRole(c.var.principal.userId, orgId, "viewer");
    const projects = await repository.projects(orgId);
    // Listed from the registry index alone; no project state is parsed.
    return c.json({ projects });
  });
  app.post(routePatterns.organizationProjects, async (c) => {
    const orgId = c.req.param("orgId");
    await requireProjectCreation(repository, c.var.principal.userId, orgId);
    const raw = await parseJson(c.req.raw, (value) => value);
    requireSchemaVersion(
      (raw as { ledger?: { snapshots?: Array<{ state?: { schemaVersion?: unknown } }> } }).ledger
        ?.snapshots?.[0]?.state?.schemaVersion,
    );
    const input = createProjectRequestSchema.parse(raw);
    const { summary } = await registerCloudProject(ledger, orgId, c.var.principal, input);
    return c.json(summary, 201);
  });
  app.get(routePatterns.project, async (c) => {
    return c.json(await projectAccess(c, c.req.param("projectId"), "viewer"));
  });
  app.get(routePatterns.projectHead, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    return c.json(ledger.head(project.id));
  });
  app.get(routePatterns.projectTransactions, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    const after = Number(c.req.query("after"));
    if (!Number.isSafeInteger(after) || after < 0)
      throw new ApiError("validation_failed", "after must be a nonnegative integer");
    const requested = Number(c.req.query("limit") ?? DEFAULT_PULL_LIMIT);
    const limit = Number.isFinite(requested)
      ? Math.min(MAX_PULL_LIMIT, Math.max(1, Math.trunc(requested)))
      : DEFAULT_PULL_LIMIT;
    return c.json(ledger.transactions(project.id, after, limit));
  });
  app.post(routePatterns.projectCommits, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "editor");
    const raw = await parseJson(c.req.raw, (body) => body);
    requireSchemaVersion(
      (raw as { resultingState?: { schemaVersion?: unknown } }).resultingState?.schemaVersion,
    );
    const input = commitRequestSchema.parse(raw);
    return c.json(await ledger.commit(project, input, submissionIdentity(c.var.principal)));
  });
  app.post(routePatterns.projectConflictResolutions, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "editor");
    const input = await parseJson(c.req.raw, (body) => conflictResolutionRecordSchema.parse(body));
    return c.json(ledger.recordConflictResolution(project.id, input));
  });
  app.get(routePatterns.projectLatestCheckpoint, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    return c.json(ledger.checkpoint(project, parseCheckpointBound(c.req.raw)));
  });
  app.put(routePatterns.projectSyncClient, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    const input = await parseJson(c.req.raw, (body) => syncClientRequestSchema.parse(body));
    ledger.putSyncClient(project.id, c.req.param("clientId"), input);
    return c.body(null, 204);
  });
  app.get(routePatterns.projectScenarios, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    return c.json({ scenarios: project.scenarios });
  });

  const blobRow = (projectId: string, sha: string) =>
    db
      .prepare<[string, string], BlobRow>(
        "SELECT sha256, byte_size, media_type, created_at FROM project_blob WHERE project_id=? AND sha256=?",
      )
      .get(projectId, sha);
  app.put(routePatterns.projectBlob, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "editor");
    const sha = c.req.param("sha256");
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > MAX_BLOB_BYTES)
      throw new ApiError("payload_too_large", "Blob exceeds the maximum size");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > MAX_BLOB_BYTES)
      throw new ApiError("payload_too_large", "Blob exceeds the maximum size");
    if (!SHA256.test(sha) || createHash("sha256").update(bytes).digest("hex") !== sha)
      throw new ApiError("validation_failed", "Blob digest does not match the path");
    const mediaType = c.req.header("content-type") ?? "application/octet-stream";
    return blobLocks.run(`${project.id}/${sha}`, async () => {
      const existing = blobRow(project.id, sha);
      if (existing) return c.json(blobFromRow(existing));
      // The file lands before the row that lists it, so a listed blob is always readable.
      await files.writeBlob(project.orgId, project.id, sha, bytes);
      const createdAt = new Date().toISOString();
      try {
        db.transaction(() => {
          const quota = services.orgStorageQuotaBytes;
          db.prepare(
            "INSERT INTO org_storage_quota (org_id, limit_bytes, used_bytes) VALUES (?, ?, 0) ON CONFLICT(org_id) DO UPDATE SET limit_bytes=excluded.limit_bytes",
          ).run(project.orgId, quota);
          const reserved = db
            .prepare(
              "UPDATE org_storage_quota SET used_bytes=used_bytes+? WHERE org_id=? AND used_bytes+?<=?",
            )
            .run(bytes.byteLength, project.orgId, bytes.byteLength, quota);
          if (reserved.changes !== 1) {
            const usage = db
              .prepare<[string], { used_bytes: number }>(
                "SELECT used_bytes FROM org_storage_quota WHERE org_id=?",
              )
              .get(project.orgId);
            throw new ApiError("quota_exceeded", "Organization storage quota was exceeded", {
              limitBytes: quota,
              usedBytes: usage?.used_bytes ?? 0,
            });
          }
          db.prepare("INSERT INTO project_blob VALUES (?, ?, ?, ?, ?, ?)").run(
            project.id,
            project.orgId,
            sha,
            bytes.byteLength,
            mediaType,
            createdAt,
          );
        }).immediate();
      } catch (error) {
        await files.removeBlob(project.orgId, project.id, sha);
        throw error;
      }
      return c.json({ sha256: sha, byteSize: bytes.byteLength, mediaType, createdAt }, 201);
    });
  });
  app.on(["HEAD", "GET"], routePatterns.projectBlob, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    const sha = c.req.param("sha256");
    const row = blobRow(project.id, sha);
    if (!row) throw new ApiError("not_found", "Blob was not found");
    const size = row.byte_size;
    const etag = `"${sha}"`;
    const headers = new Headers({
      "content-length": String(size),
      "content-type": row.media_type,
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store, no-transform",
      "accept-ranges": "bytes",
      etag,
    });
    const ifMatch = c.req.header("if-match");
    if (
      ifMatch !== undefined &&
      ifMatch !== "*" &&
      !ifMatch.split(",").some((value) => value.trim() === etag)
    ) {
      headers.delete("content-length");
      return new Response(null, { status: 412, headers });
    }
    const stored = await files.blobSize(project.orgId, project.id, sha);
    if (stored === undefined) throw new ApiError("not_found", "Blob was not found");
    if (stored !== size)
      throw new ApiError("internal", "Stored blob size does not match its descriptor");
    if (c.req.method === "HEAD") return new Response(null, { status: 200, headers });
    const rangeHeader = c.req.header("range");
    const ifRange = c.req.header("if-range");
    const requestedRange =
      rangeHeader !== undefined &&
      /^bytes=/i.test(rangeHeader.trim()) &&
      (ifRange === undefined || ifRange === etag);
    const range = requestedRange ? blobRange(rangeHeader, size) : undefined;
    if (range === null) {
      headers.set("content-range", `bytes */${size}`);
      headers.delete("content-length");
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      headers.set(
        "content-range",
        `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`,
      );
      headers.set("content-length", String(range.length));
    }
    const stream = createReadStream(
      files.blobPath(project.orgId, project.id, sha),
      range ? { start: range.offset, end: range.offset + range.length - 1 } : {},
    );
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range ? 206 : 200,
      headers,
    });
  });
  app.get(routePatterns.projectBlobs, async (c) => {
    const project = await projectAccess(c, c.req.param("projectId"), "viewer");
    const rows = db
      .prepare<[string], BlobRow>(
        "SELECT sha256, byte_size, media_type, created_at FROM project_blob WHERE project_id=? ORDER BY created_at, sha256",
      )
      .all(project.id);
    return c.json({ blobs: rows.map(blobFromRow) });
  });

  // Everything the server does not own falls through to the static web client. /api, /mcp and
  // /.well-known never do: those are client errors, not page requests, and stay JSON (#433).
  app.all("*", (c) => {
    const isNavigation = c.req.method === "GET" || c.req.method === "HEAD";
    const reserved = ["/api/", "/mcp/", "/.well-known/"].some((prefix) =>
      `${c.req.path}/`.startsWith(prefix),
    );
    if (isNavigation && !reserved) return assets(c.req.raw);
    return c.json(new ApiError("not_found", "Route was not found").toEnvelope(), 404);
  });
  return app;
}
