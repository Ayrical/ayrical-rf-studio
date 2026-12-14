import {
  type ApiErrorCode,
  apiErrorEnvelopeSchema,
  type MeResponse,
  meResponseSchema,
  type ProjectSummary,
  paths,
  projectSummarySchema,
  projectsResponseSchema,
  type RemoteProjectHead,
  remoteProjectHeadSchema,
} from "@ayrical-rf/cloud-api";
import type { z } from "zod";

/**
 * The signed-in web client is a same-origin cookie client: Better Auth sets the
 * session cookie on the server's origin and the server serves both this bundle
 * and `/api`, so no token is ever handled in JavaScript. `credentials: "include"`
 * is still explicit because the dev server proxies `/api` to the local server.
 */
const CREDENTIALS: RequestCredentials = "include";

/** A response the server refused to give us — carries the contract's error code. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | "unknown",
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** True for the one failure every screen must handle by sending the visitor to sign in. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 401;
}

async function errorFromResponse(response: Response): Promise<ApiRequestError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const envelope = apiErrorEnvelopeSchema.safeParse(body);
  if (envelope.success)
    return new ApiRequestError(
      response.status,
      envelope.data.error.code,
      envelope.data.error.message,
    );
  return new ApiRequestError(
    response.status,
    response.status === 401 ? "unauthorized" : "unknown",
    `The request failed with status ${response.status}`,
  );
}

/**
 * Every read goes through here so that no screen ever renders unvalidated server
 * data: the response is parsed with the same zod schema the Worker answers with,
 * and a contract drift fails loudly instead of rendering `undefined`.
 */
export async function apiGet<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  signal?: AbortSignal,
  expectedUserId?: string,
): Promise<z.output<Schema>> {
  const response = await fetch(path, {
    credentials: CREDENTIALS,
    headers: {
      accept: "application/json",
      ...(expectedUserId ? { "X-RFStudio-Expected-User": expectedUserId } : {}),
    },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await errorFromResponse(response);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success)
    throw new ApiRequestError(
      response.status,
      "validation_failed",
      `The server returned a ${path} response this client cannot read`,
    );
  return parsed.data;
}

export function fetchMe(signal?: AbortSignal): Promise<MeResponse> {
  return apiGet(paths.me, meResponseSchema, signal);
}

export function fetchOrganizationProjects(
  orgId: string,
  signal?: AbortSignal,
  expectedUserId?: string,
): Promise<ProjectSummary[]> {
  return apiGet(
    paths.organizationProjects(orgId),
    projectsResponseSchema,
    signal,
    expectedUserId,
  ).then(({ projects }) => projects);
}

export function fetchProject(
  projectId: string,
  signal?: AbortSignal,
  expectedUserId?: string,
): Promise<ProjectSummary> {
  return apiGet(paths.project(projectId), projectSummarySchema, signal, expectedUserId);
}

export function fetchProjectHead(
  projectId: string,
  signal?: AbortSignal,
): Promise<RemoteProjectHead> {
  return apiGet(paths.projectHead(projectId), remoteProjectHeadSchema, signal);
}

/** Import a complete audited ledger as a distinct cloud project. */
export async function createCloudProject(
  orgId: string,
  ledger: import("@ayrical-rf/project-core").ProjectLedger,
  userId: string,
): Promise<ProjectSummary> {
  const state = ledger.snapshots.at(-1)?.state;
  if (!state) throw new Error("Project history has no current snapshot");
  const response = await fetch(paths.organizationProjects(orgId), {
    method: "POST",
    credentials: CREDENTIALS,
    headers: { "content-type": "application/json", "x-rfstudio-expected-user": userId },
    body: JSON.stringify({
      localProjectId: state.project.id,
      name: state.project.name,
      ...(state.project.description === undefined
        ? {}
        : { description: state.project.description }),
      ledger,
    }),
  });
  if (!response.ok) throw await errorFromResponse(response);
  return projectSummarySchema.parse(await response.json());
}
