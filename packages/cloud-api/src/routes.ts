import { z } from "zod";
import type { OrgRole } from "./authorization.js";
import { API_BASE_PATH, DEFAULT_PULL_LIMIT, MAX_PULL_LIMIT } from "./constants.js";
import { INSTANCE_PATH, instanceResponseSchema } from "./instance.js";
import {
  accountResponseSchema,
  binaryBodySchema,
  blobDescriptorSchema,
  blobsResponseSchema,
  bootstrapRequestSchema,
  commitRequestSchema,
  commitResponseSchema,
  conflictResolutionRecordSchema,
  conflictResolutionResponseSchema,
  createInvitationRequestSchema,
  createProjectRequestSchema,
  emptyResponseSchema,
  invitationAcceptRequestSchema,
  invitationResponseSchema,
  invitationSignUpRequestSchema,
  meResponseSchema,
  projectCheckpointQuerySchema,
  projectSummarySchema,
  projectsResponseSchema,
  remoteProjectCheckpointSchema,
  remoteProjectHeadSchema,
  scenariosResponseSchema,
  syncClientRequestSchema,
  transactionsResponseSchema,
} from "./schemas.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "HEAD";

export interface ApiRoute {
  readonly id: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly params: z.ZodType;
  readonly query?: z.ZodType;
  readonly request?: z.ZodType;
  readonly response: z.ZodType;
  readonly minimumRole?: OrgRole;
  /** No authentication: instance discovery, bootstrap, and invitation sign-up. */
  readonly public?: true;
  /** Requires a signed-in browser session; delegated CLI/MCP bearer tokens are refused. */
  readonly sessionOnly?: true;
}

const noParamsSchema = z.strictObject({});
const orgParamsSchema = z.strictObject({ orgId: z.string().min(1) });
const invitationParamsSchema = z.strictObject({ invitationId: z.string().min(1) });
const projectParamsSchema = z.strictObject({ projectId: z.string().min(1) });
const blobParamsSchema = projectParamsSchema.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export const ROUTES = [
  {
    id: "getInstance",
    method: "GET",
    path: INSTANCE_PATH,
    params: noParamsSchema,
    response: instanceResponseSchema,
    public: true,
  },
  {
    id: "bootstrap",
    method: "POST",
    path: `${API_BASE_PATH}/bootstrap`,
    params: noParamsSchema,
    request: bootstrapRequestSchema,
    response: accountResponseSchema,
    public: true,
  },
  {
    id: "getMe",
    method: "GET",
    path: `${API_BASE_PATH}/me`,
    params: noParamsSchema,
    response: meResponseSchema,
  },
  {
    id: "listProjects",
    method: "GET",
    path: `${API_BASE_PATH}/orgs/{orgId}/projects`,
    params: orgParamsSchema,
    response: projectsResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "createProject",
    method: "POST",
    path: `${API_BASE_PATH}/orgs/{orgId}/projects`,
    params: orgParamsSchema,
    request: createProjectRequestSchema,
    response: projectSummarySchema,
    minimumRole: "editor",
  },
  {
    id: "getProject",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}`,
    params: projectParamsSchema,
    response: projectSummarySchema,
    minimumRole: "viewer",
  },
  {
    id: "getProjectHead",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/head`,
    params: projectParamsSchema,
    response: remoteProjectHeadSchema,
    minimumRole: "viewer",
  },
  {
    id: "getProjectTransactions",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/transactions`,
    params: projectParamsSchema,
    query: z.strictObject({
      after: z.coerce.number().int().nonnegative(),
      limit: z.coerce.number().int().min(1).max(MAX_PULL_LIMIT).default(DEFAULT_PULL_LIMIT),
    }),
    response: transactionsResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "createProjectCommit",
    method: "POST",
    path: `${API_BASE_PATH}/projects/{projectId}/commits`,
    params: projectParamsSchema,
    request: commitRequestSchema,
    response: commitResponseSchema,
    minimumRole: "editor",
  },
  {
    id: "recordConflictResolution",
    method: "POST",
    path: `${API_BASE_PATH}/projects/{projectId}/conflict-resolutions`,
    params: projectParamsSchema,
    request: conflictResolutionRecordSchema,
    response: conflictResolutionResponseSchema,
    minimumRole: "editor",
  },
  {
    id: "getLatestProjectCheckpoint",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/checkpoints/latest`,
    params: projectParamsSchema,
    query: projectCheckpointQuerySchema,
    response: remoteProjectCheckpointSchema,
    minimumRole: "viewer",
  },
  {
    id: "updateSyncClient",
    method: "PUT",
    path: `${API_BASE_PATH}/projects/{projectId}/sync-clients/{clientId}`,
    params: projectParamsSchema.extend({ clientId: z.string().min(1) }),
    request: syncClientRequestSchema,
    response: emptyResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "listProjectScenarios",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/scenarios`,
    params: projectParamsSchema,
    response: scenariosResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "putProjectBlob",
    method: "PUT",
    path: `${API_BASE_PATH}/projects/{projectId}/blobs/{sha256}`,
    params: blobParamsSchema,
    request: binaryBodySchema,
    response: blobDescriptorSchema,
    minimumRole: "editor",
  },
  {
    id: "headProjectBlob",
    method: "HEAD",
    path: `${API_BASE_PATH}/projects/{projectId}/blobs/{sha256}`,
    params: blobParamsSchema,
    response: emptyResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "getProjectBlob",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/blobs/{sha256}`,
    params: blobParamsSchema,
    response: binaryBodySchema,
    minimumRole: "viewer",
  },
  {
    id: "listProjectBlobs",
    method: "GET",
    path: `${API_BASE_PATH}/projects/{projectId}/blobs`,
    params: projectParamsSchema,
    response: blobsResponseSchema,
    minimumRole: "viewer",
  },
  {
    id: "createInvitation",
    method: "POST",
    path: `${API_BASE_PATH}/orgs/{orgId}/invitations`,
    params: orgParamsSchema,
    request: createInvitationRequestSchema,
    response: invitationResponseSchema,
    minimumRole: "admin",
    sessionOnly: true,
  },
  {
    id: "signUpWithInvitation",
    method: "POST",
    path: `${API_BASE_PATH}/invitations/{invitationId}/sign-up`,
    params: invitationParamsSchema,
    request: invitationSignUpRequestSchema,
    response: accountResponseSchema,
    public: true,
  },
  {
    id: "acceptInvitation",
    method: "POST",
    path: `${API_BASE_PATH}/invitations/{invitationId}/accept`,
    params: invitationParamsSchema,
    request: invitationAcceptRequestSchema,
    response: accountResponseSchema,
    sessionOnly: true,
  },
] as const satisfies readonly ApiRoute[];

export type Route = (typeof ROUTES)[number] & ApiRoute;
export type RouteId = Route["id"];
export type RouteById<Id extends RouteId> = Extract<Route, { readonly id: Id }>;
export type RouteParams<Id extends RouteId> = z.input<RouteById<Id>["params"]>;
export type RouteQuery<Id extends RouteId> =
  RouteById<Id> extends {
    readonly query: infer Schema extends z.ZodType;
  }
    ? z.input<Schema>
    : never;
export type RouteRequest<Id extends RouteId> =
  RouteById<Id> extends {
    readonly request: infer Schema extends z.ZodType;
  }
    ? z.input<Schema>
    : never;
export type RouteResponse<Id extends RouteId> = z.output<RouteById<Id>["response"]>;
