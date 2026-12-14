/**
 * `/mcp`: one hosted MCP connection for every project the caller can reach (#527).
 *
 * Stateless by design. Every project tool takes a required `projectId`; each call is authorized
 * with the same gate as `/mcp/:projectId` and dispatched to a fresh server bound to that project.
 * Rejected alternative: an `open_project` tool that selects a project for the session. It needs
 * server-side MCP session state and breaks whenever a client drops or restarts its session.
 * See docs/mcp-design.md.
 */
import {
  ApiError,
  createProjectRequestSchema,
  type OrgRole,
  type Principal,
  roleAtLeast,
} from "@ayrical-rf/cloud-api";
import {
  AuthorizationError,
  buildServerInstructions,
  type CreateServerOptions,
  createProjectGenesis,
  FEATURE_GROUPS,
  isPlannerToolName,
  ListToolsRequestSchema,
  McpServer,
  McpServiceError,
  PLANNER_SERVER_INFO,
  registerAgentGuideResource,
  type Tool,
  toolErrorResult,
} from "@ayrical-rf/mcp-server/hosted";
import { z } from "zod";
import {
  authorizeHostedProject,
  type HostedMcpServices,
  hostedActorId,
  hostedPlannerServer,
  hostedProjectServer,
  isMutatingTool,
  readHostedMcpRequest,
  serveMcp,
} from "./hosted-mcp.js";
import { registerCloudProject, requireProjectCreation } from "./project-registration.js";
import type { Membership } from "./repository.js";

interface AccountContext {
  services: HostedMcpServices;
  identity: Principal;
}

const ACCOUNT_TOOL_NAMES: ReadonlySet<string> = new Set(["list_projects", "create_project"]);

/** Error results need a scope argument; nothing in it is caller-specific. */
const ACCOUNT_SCOPE = {
  actorId: "hosted-account",
  readOnly: false,
  features: new Set(FEATURE_GROUPS),
};

const ACCOUNT_INSTRUCTIONS = buildServerInstructions(ACCOUNT_SCOPE, false, false, true, [
  "Ayrical RF Studio server account connection: one connection reaches every project on this server the signed-in user can access, across all of their organizations. The server keeps no project selection between calls.",
  "Call list_projects first. It returns each project's projectId with its organization, the user's role, and whether writes are allowed. Pass projectId on every other tool call; each call acts only on the project it names. create_project starts an empty project and returns its projectId; it needs orgId only when the user belongs to more than one organization, and it is not idempotent, so after an uncertain outcome call list_projects before retrying.",
  "Access is checked on every call. Reads need membership in the project's organization; writes and create_project need the editor role or higher. A refused call names the missing requirement: relay it to the user instead of retrying. A project that does not exist or is not shared with the user is reported as not found.",
  "The project guidance below applies to the project named by each call's projectId.",
]);

const PROJECT_ID_INPUT = {
  type: "string",
  minLength: 1,
  description:
    "Project id from list_projects or create_project. The call reads or changes only this project.",
};

/** Adds the routing key to one advertised project tool; a tool already using the name is fatal. */
function withProjectIdInput(tool: Tool): Tool {
  const properties = tool.inputSchema.properties ?? {};
  if ("projectId" in properties)
    throw new Error(`Tool '${tool.name}' already declares a projectId input; /mcp cannot route it`);
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { projectId: PROJECT_ID_INPUT, ...properties },
      required: ["projectId", ...(tool.inputSchema.required ?? [])],
    },
  };
}

const UNBOUND_PROJECT: CreateServerOptions["repository"] = {
  description: "no project (tool inventory only)",
  load: () => Promise.reject(new Error("The tool inventory server is not bound to a project")),
  save: () => Promise.reject(new Error("The tool inventory server is not bound to a project")),
};

// The inventory is fixed per server build. Cache the resolved value once it is known.
let projectTools: Tool[] | undefined;

/**
 * A writer's view of the project tools, each with the required projectId. `/mcp` lists every
 * project tool regardless of the caller's access; authorization happens per call.
 */
async function projectToolDefinitions(): Promise<Tool[]> {
  if (projectTools !== undefined) return projectTools;
  const response = await serveMcp(
    hostedPlannerServer(UNBOUND_PROJECT, {
      actorId: "hosted-account",
      actorType: "agent",
      readOnly: false,
    }),
    new Request("https://account-mcp.invalid/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
    }),
    { jsonrpc: "2.0", id: 0, method: "tools/list" },
  );
  const listed = (await response.json()) as { result?: { tools: Tool[] } };
  if (listed.result === undefined)
    throw new Error("The project tool inventory could not be listed");
  projectTools = listed.result.tools.map(withProjectIdInput);
  return projectTools;
}

/** Appends project tools to the SDK-owned tools/list, using the contract-server interception seam. */
function advertiseProjectTools(server: McpServer, tools: readonly Tool[]): void {
  const protocol = server.server;
  const setRequestHandler = protocol.setRequestHandler.bind(protocol);
  protocol.setRequestHandler = ((schema: unknown, handler: (...args: unknown[]) => unknown) => {
    if (schema !== ListToolsRequestSchema)
      return Reflect.apply(setRequestHandler, undefined, [schema, handler]);
    return setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
      const listed = (await handler(request, extra)) as { tools: Tool[] };
      return { ...listed, tools: [...listed.tools, ...tools] };
    });
  }) as typeof protocol.setRequestHandler;
}

function structured<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

/** Translate a role refusal into a tool error that names what is missing. */
function accessDenied(error: ApiError, action: string, owner: string): Error {
  if (error.code === "forbidden")
    return new AuthorizationError(
      `${action} requires the editor role (or higher) in ${owner}. Ask an organization administrator for editor access.`,
      { authorizationScope: "project" },
    );
  return new Error(error.message);
}

interface ProjectToolCall {
  id: string | number;
  name: string;
  params: Record<string, unknown>;
}

/** A tools/call for a planner project tool (not an account tool) is routed by projectId. */
function projectToolCall(body: unknown): ProjectToolCall | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const message = body as { id?: unknown; method?: unknown; params?: unknown };
  if (message.method !== "tools/call") return undefined;
  if (typeof message.id !== "string" && typeof message.id !== "number") return undefined;
  if (typeof message.params !== "object" || message.params === null) return undefined;
  const params = message.params as Record<string, unknown>;
  const name = params.name;
  if (typeof name !== "string" || ACCOUNT_TOOL_NAMES.has(name) || !isPlannerToolName(name))
    return undefined;
  return { id: message.id, name, params };
}

async function callProjectTool(
  context: AccountContext,
  request: Request,
  body: Record<string, unknown>,
  call: ProjectToolCall,
): Promise<Response> {
  const refuse = (error: Error) =>
    Response.json({ jsonrpc: "2.0", id: call.id, result: toolErrorResult(error, ACCOUNT_SCOPE) });
  const rawArguments = call.params.arguments ?? {};
  const { projectId, ...toolArguments } =
    typeof rawArguments === "object" && rawArguments !== null && !Array.isArray(rawArguments)
      ? (rawArguments as Record<string, unknown>)
      : {};
  if (typeof projectId !== "string" || projectId.length === 0)
    return refuse(
      new McpServiceError(
        "validation_failed",
        `${call.name} requires projectId on this connection. Call list_projects and pass one of its projectId values.`,
      ),
    );
  let access: Awaited<ReturnType<typeof authorizeHostedProject>>;
  try {
    access = await authorizeHostedProject(
      context.services.repository,
      context.identity.userId,
      projectId,
      isMutatingTool(call.name),
      { concealForeignProjects: true },
    );
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === "not_found")
      return refuse(
        new McpServiceError(
          "not_found",
          `Project '${projectId}' was not found or is not shared with you. Call list_projects for the projects you can use.`,
        ),
      );
    return refuse(
      accessDenied(
        error,
        `${call.name} on project '${projectId}'`,
        `the organization that owns project '${projectId}'`,
      ),
    );
  }
  // The project server sees exactly the per-project call: same tool, arguments minus the routing key.
  return serveMcp(
    hostedProjectServer(context.services.ledger, context.identity, access.project, access.readOnly),
    request,
    { ...body, params: { ...call.params, arguments: toolArguments } },
  );
}

/** Advisory summary of the role gate authorizeHostedProject and create_project enforce per call. */
function organizationAccess(membership: Membership): {
  writesAllowed: boolean;
  restriction?: string;
} {
  if (roleAtLeast(membership.role, "editor")) return { writesAllowed: true };
  return {
    writesAllowed: false,
    restriction: `writes require the editor role and your role is ${membership.role}`,
  };
}

const roleSchema = z.enum(["owner", "admin", "editor", "reviewer", "viewer"] satisfies OrgRole[]);

const listProjectsOutput = z.object({
  organizations: z.array(
    z.object({
      orgId: z.string(),
      name: z.string(),
      role: roleSchema,
      writesAllowed: z
        .boolean()
        .describe("Project writes and create_project are allowed for this user here."),
      restriction: z.string().optional().describe("Why access is limited, when it is."),
    }),
  ),
  projects: z.array(
    z.object({
      projectId: z.string(),
      name: z.string(),
      description: z.string().optional(),
      orgId: z.string(),
      orgName: z.string(),
      role: roleSchema,
      writesAllowed: z.boolean(),
      lifecycleState: z.string(),
      currentRevision: z.number().int(),
      updatedAt: z.string(),
    }),
  ),
});

async function listProjects({ services, identity }: AccountContext) {
  const organizations = await Promise.all(
    (await services.repository.memberships(identity.userId)).map(async (membership) => ({
      membership,
      access: organizationAccess(membership),
      projects: await services.repository.projects(membership.id),
    })),
  );
  return {
    organizations: organizations.map(({ membership, access }) => ({
      orgId: membership.id,
      name: membership.name,
      role: membership.role,
      ...access,
    })),
    projects: organizations.flatMap(({ membership, access, projects }) =>
      projects.map((project) => ({
        projectId: project.id,
        name: project.name,
        ...(project.description === undefined ? {} : { description: project.description }),
        orgId: membership.id,
        orgName: membership.name,
        role: membership.role,
        writesAllowed: access.writesAllowed,
        lifecycleState: project.lifecycleState,
        currentRevision: project.currentRevision,
        updatedAt: project.updatedAt,
      })),
    ),
  };
}

const createProjectInput = z.strictObject({
  name: z.string().trim().min(1).max(512),
  description: z.string().max(50_000).optional(),
  orgId: z
    .string()
    .min(1)
    .optional()
    .describe("Organization for the new project; required only when you belong to more than one."),
});

const createProjectOutput = z.object({
  projectId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  orgId: z.string(),
  orgName: z.string(),
  currentRevision: z.number().int(),
  createdAt: z.string(),
});

async function creationOrganization(
  repository: HostedMcpServices["repository"],
  userId: string,
  orgId: string | undefined,
): Promise<Membership> {
  const memberships = await repository.memberships(userId);
  if (orgId !== undefined) {
    const selected = memberships.find((membership) => membership.id === orgId);
    if (selected === undefined)
      throw new McpServiceError(
        "not_found",
        `Organization '${orgId}' was not found or you are not a member. Call list_projects for your organizations.`,
      );
    return selected;
  }
  const [only, ...others] = memberships;
  if (only === undefined)
    throw new AuthorizationError(
      "You are not a member of any organization, so there is nowhere to create a project. Ask an administrator to add you to one.",
    );
  if (others.length > 0)
    throw new McpServiceError(
      "validation_failed",
      `orgId is required because you belong to ${memberships.length} organizations: ${memberships
        .map((membership) => `${membership.id} (${membership.name})`)
        .join(", ")}.`,
    );
  return only;
}

async function createProject(
  { services, identity }: AccountContext,
  input: z.infer<typeof createProjectInput>,
) {
  const organization = await creationOrganization(
    services.repository,
    identity.userId,
    input.orgId,
  );
  try {
    // The same gate as POST /api/v1/orgs/:orgId/projects.
    await requireProjectCreation(services.repository, identity.userId, organization.id);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw accessDenied(error, "create_project", `organization '${organization.name}'`);
  }
  const { ledger } = createProjectGenesis({
    projectId: crypto.randomUUID(),
    name: input.name,
    createdAt: new Date().toISOString(),
    actorId: hostedActorId(identity),
    actorType: identity.actorType,
    ...(input.description === undefined ? {} : { description: input.description }),
  });
  const { summary } = await registerCloudProject(
    services.ledger,
    organization.id,
    identity,
    createProjectRequestSchema.parse({
      localProjectId: ledger.snapshots[0]?.state.project.id,
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      ledger,
    }),
  );
  return {
    projectId: summary.id,
    name: summary.name,
    ...(summary.description === undefined ? {} : { description: summary.description }),
    orgId: organization.id,
    orgName: organization.name,
    currentRevision: summary.currentRevision,
    createdAt: summary.createdAt,
  };
}

function accountToolError(error: unknown) {
  if (!(error instanceof AuthorizationError || error instanceof McpServiceError)) throw error;
  const result = toolErrorResult(error, ACCOUNT_SCOPE);
  return { ...result, structuredContent: { ...result.structuredContent } };
}

async function accountServer(context: AccountContext): Promise<McpServer> {
  const server = new McpServer(PLANNER_SERVER_INFO, {
    capabilities: { logging: {} },
    instructions: ACCOUNT_INSTRUCTIONS,
  });
  advertiseProjectTools(server, await projectToolDefinitions());
  server.registerTool(
    "list_projects",
    {
      title: "List accessible projects",
      description:
        "List every project on this server you can access across all of your organizations, with your role and whether you may write. Call this first; pass a returned projectId to every project tool.",
      inputSchema: z.strictObject({}),
      outputSchema: listProjectsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => structured(await listProjects(context)),
  );
  server.registerTool(
    "create_project",
    {
      title: "Create a project",
      description:
        "Create an empty revision-zero project on this server and return its projectId. orgId is required only when you belong to more than one organization. Requires the editor role or higher. Not idempotent: after an uncertain outcome, call list_projects before retrying.",
      inputSchema: createProjectInput,
      outputSchema: createProjectOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        return structured(await createProject(context, input));
      } catch (error) {
        return accountToolError(error);
      }
    },
  );
  registerAgentGuideResource(server);
  return server;
}

export function createAccountMcpHandler(services: HostedMcpServices) {
  return async (request: Request): Promise<Response> => {
    const read = await readHostedMcpRequest(services, request);
    if (read instanceof Response) return read;
    const { identity, body } = read;
    // MCP 2025-06-18 removed JSON-RPC batching; one message per request keeps each call's
    // project authorization unambiguous.
    if (Array.isArray(body))
      return Response.json(
        {
          jsonrpc: "2.0",
          error: {
            code: -32600,
            message: "Batch requests are not supported; send one JSON-RPC message per request.",
          },
          id: null,
        },
        { status: 400 },
      );
    const context: AccountContext = { services, identity };
    const call = projectToolCall(body);
    if (call !== undefined)
      return callProjectTool(context, request, body as Record<string, unknown>, call);
    return serveMcp(await accountServer(context), request, body);
  };
}
