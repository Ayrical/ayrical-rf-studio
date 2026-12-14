import {
  ApiError,
  type CommitRequest,
  type Principal,
  type ProjectSummary,
  roleAtLeast,
} from "@ayrical-rf/cloud-api";
import {
  type CreateServerOptions,
  createPlannerMcpServer,
  FEATURE_GROUPS,
  type McpServer,
  MUTATING_TOOL_EFFECT_FEATURES,
  WebStandardStreamableHTTPServerTransport,
} from "@ayrical-rf/mcp-server/hosted";
import {
  checksum,
  currentSnapshot,
  HistoryConflictError,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import type { JSONWebKeySet } from "jose";
import type { CloudAuth } from "./auth.js";
import type { LedgerStore, ProjectRef } from "./ledger.js";
import type { CloudRepository } from "./repository.js";
import { type SubmissionIdentity, submissionIdentity } from "./submission.js";

const mcpJwksCacheKey = {};
const mutatingTools = new Set(Object.keys(MUTATING_TOOL_EFFECT_FEATURES));

function challenge(resource: string): Response {
  const resourcePath = new URL(resource).pathname.replace(/\/$/u, "");
  const metadata = new URL(`/.well-known/oauth-protected-resource${resourcePath}`, resource);
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Authentication is required" }, id: null },
    {
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="${metadata.toString()}"`,
      },
    },
  );
}

function scopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return typeof value === "string" ? value.split(" ").filter(Boolean) : [];
}

async function principal(
  auth: CloudAuth,
  repository: CloudRepository,
  request: Request,
  audience: string,
): Promise<Principal | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const base = new URL(auth.options.baseURL as string).origin;
  const issuer = `${base}${(auth.options as { basePath?: string }).basePath ?? "/api/auth"}`;
  try {
    const claims = await verifyJwsAccessToken(authorization.slice(7), {
      jwksFetch: async () => (await auth.api.getJwks()) as unknown as JSONWebKeySet | undefined,
      jwksCacheKey: mcpJwksCacheKey,
      verifyOptions: { audience, issuer, typ: "at+jwt" },
    });
    if (typeof claims.sub !== "string") return null;
    // Banned, deleted or revoked users lose MCP access before their token expires.
    if (!repository.bearerAllowed(claims.sub, claims.iat)) return null;
    return {
      userId: claims.sub,
      kind: claims.device_id === undefined ? "oauth" : "device",
      scopes: scopes(claims.scope),
      actorType: claims.actor_type === "agent" ? "agent" : "human",
      ...(typeof claims.client_id === "string" ? { clientId: claims.client_id } : {}),
      ...(typeof claims.external_agent_id === "string"
        ? { externalAgentId: claims.external_agent_id }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Shared by `/mcp` and `/mcp/:projectId`. */
export interface HostedMcpServices {
  auth: CloudAuth;
  ledger: LedgerStore;
  repository: CloudRepository;
  /** The OAuth protected resource (`<public origin>/mcp`), and the bearer token audience. */
  resource: string;
}

/** Phrase revision conflicts so mapToolError hands the agent its structured guidance. */
function toolConflict(error: unknown): never {
  if (error instanceof ApiError && error.code === "revision_conflict") {
    const currentRevision = (error.details as { currentRevision?: number } | undefined)
      ?.currentRevision;
    throw new HistoryConflictError(
      currentRevision === undefined
        ? error.message
        : `${error.message}: the current revision is ${currentRevision}`,
      "revision",
    );
  }
  throw error;
}

/**
 * The planner tool runtime's view of one stored project. Loads seed project-core from the
 * stored genesis, checkpoints and head instead of replaying history (#443); saves go through the
 * same trusted commit path as `POST /projects/:id/commits`.
 */
class HostedProjectRepository {
  readonly description: string;

  constructor(
    private readonly ledger: LedgerStore,
    private readonly project: ProjectRef,
    private readonly submittedBy: SubmissionIdentity,
  ) {
    this.description = `hosted project ${project.id}`;
  }

  async load(): Promise<ProjectLedger> {
    return this.ledger.loadLedger(this.project, { checkpoints: true });
  }

  async save(ledger: ProjectLedger, expectedRevision: number): Promise<void> {
    const snapshot = currentSnapshot(ledger);
    const transaction = ledger.transactions.find(
      (candidate) => candidate.committedRevision === expectedRevision + 1,
    );
    if (!transaction) throw new Error("Hosted write did not produce one transaction");
    const request: CommitRequest = {
      originalTransactionId: transaction.id,
      transactionId: transaction.id,
      baseRevision: expectedRevision,
      transaction,
      resultingState: snapshot.state,
      snapshotChecksum: checksum(snapshot.state),
    };
    await this.ledger.commit(this.project, request, this.submittedBy).catch(toolConflict);
  }
}

function requestMutates(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (typeof message !== "object" || message === null) return false;
    const value = message as { method?: unknown; params?: { name?: unknown } };
    return (
      value.method === "tools/call" &&
      typeof value.params?.name === "string" &&
      isMutatingTool(value.params.name)
    );
  });
}

export function isMutatingTool(name: string): boolean {
  return mutatingTools.has(name);
}

/** Bearer verification, POST-only, and JSON parsing shared by `/mcp` and `/mcp/:projectId`. */
export async function readHostedMcpRequest(
  services: Pick<HostedMcpServices, "auth" | "repository" | "resource">,
  request: Request,
): Promise<{ identity: Principal; body: unknown } | Response> {
  const identity = await principal(services.auth, services.repository, request, services.resource);
  if (!identity) return challenge(services.resource);
  // Authorization rests on the verified audience and organization membership;
  // token scopes are descriptive claims and are deliberately not an authorization gate here.
  if (request.method !== "POST")
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null },
      { status: 405, headers: { allow: "POST" } },
    );
  try {
    return { identity, body: await request.clone().json() };
  } catch {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null },
      { status: 400 },
    );
  }
}

/**
 * The one hosted MCP project gate, shared by `/mcp/:projectId` and every project tool call on
 * `/mcp`: organization role, viewer to read and editor to write. A reviewer or viewer gets a
 * read-only planner server. `concealForeignProjects` makes a project in an organization the
 * caller does not belong to indistinguishable from a missing one; `/mcp/:projectId` keeps its
 * established 403.
 */
export async function authorizeHostedProject(
  repository: CloudRepository,
  userId: string,
  projectId: string,
  mutates: boolean,
  options: { concealForeignProjects?: boolean } = {},
): Promise<{ project: ProjectSummary; readOnly: boolean }> {
  const project = await repository.project(projectId);
  if (
    !project ||
    (options.concealForeignProjects &&
      (await repository.organizationRole(userId, project.orgId)) === null)
  )
    throw new ApiError("not_found", "Project was not found");
  const role = await repository.requireOrganizationRole(
    userId,
    project.orgId,
    mutates ? "editor" : "viewer",
  );
  return { project, readOnly: !roleAtLeast(role, "editor") };
}

export interface HostedConnection {
  actorId: string;
  actorType: Principal["actorType"];
  readOnly: boolean;
  scenarioRef?: string;
}

/** The hosted server flags live here once, so `/mcp` advertises exactly what dispatch serves. */
export function hostedPlannerServer(
  repository: CreateServerOptions["repository"],
  connection: HostedConnection,
): McpServer {
  return createPlannerMcpServer({
    repository,
    scope: {
      actorId: connection.actorId,
      readOnly: connection.readOnly,
      features: new Set(FEATURE_GROUPS),
      ...(connection.scenarioRef === undefined ? {} : { scenarioRef: connection.scenarioRef }),
    },
    actorType: connection.actorType,
    terrainOperationsAvailable: false,
    attachmentOperationsAvailable: false,
    hosted: true,
  });
}

export function hostedActorId(identity: Principal): string {
  return identity.externalAgentId ?? identity.clientId ?? identity.userId;
}

/** A planner server bound to one registered project for one verified caller. */
export function hostedProjectServer(
  ledger: LedgerStore,
  identity: Principal,
  project: ProjectRef,
  readOnly: boolean,
  scenarioRef?: string,
): McpServer {
  return hostedPlannerServer(
    new HostedProjectRepository(ledger, project, submissionIdentity(identity)),
    {
      actorId: hostedActorId(identity),
      actorType: identity.actorType,
      readOnly,
      ...(scenarioRef === undefined ? {} : { scenarioRef }),
    },
  );
}

/** Answer one stateless Streamable HTTP request with a fresh server, then close it. */
export async function serveMcp(server: McpServer, request: Request, body: unknown) {
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, { parsedBody: body });
  } finally {
    await server.close();
  }
}

export function createHostedMcpHandler(services: HostedMcpServices) {
  return async (request: Request, projectId: string): Promise<Response> => {
    const read = await readHostedMcpRequest(services, request);
    if (read instanceof Response) return read;
    const { identity, body } = read;
    const { project, readOnly } = await authorizeHostedProject(
      services.repository,
      identity.userId,
      projectId,
      requestMutates(body),
    );
    const scenarioRef = new URL(request.url).searchParams.get("scenario") ?? undefined;
    return serveMcp(
      hostedProjectServer(services.ledger, identity, project, readOnly, scenarioRef),
      request,
      body,
    );
  };
}
