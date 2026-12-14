import { ApiError, projectCheckpointQuerySchema } from "@ayrical-rf/cloud-api";
import { APIError } from "better-auth/api";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** Better Auth refusals reached through `auth.api.*` keep their status and safe message. */
function fromBetterAuth(error: APIError): ApiError {
  const message = error.body?.message ?? error.message;
  switch (error.statusCode) {
    case 401:
      return new ApiError("unauthorized", message);
    case 403:
      return new ApiError("forbidden", message);
    case 404:
      return new ApiError("not_found", message);
    case 409:
      return new ApiError("conflict", message);
    case 429:
      return new ApiError("rate_limited", message);
    case 503:
      // The email boundary's safe refusal (auth-email.ts); never provider details.
      return error.body?.code === "AUTH_EMAIL_UNAVAILABLE"
        ? new ApiError("internal", message)
        : new ApiError("internal", "The request could not be completed");
    default:
      return error.statusCode >= 400 && error.statusCode < 500
        ? new ApiError("validation_failed", message)
        : new ApiError("internal", "The request could not be completed");
  }
}

export function apiError(c: Context, error: unknown): Response {
  if (error instanceof APIError) error = fromBetterAuth(error);
  if (error instanceof ApiError)
    return c.json(error.toEnvelope(), error.status as ContentfulStatusCode);
  if (
    typeof error === "object" &&
    error !== null &&
    "issues" in error &&
    Array.isArray(error.issues)
  ) {
    const invalid = new ApiError("validation_failed", "Request validation failed", error.issues);
    return c.json(invalid.toEnvelope(), 400);
  }
  console.error(error);
  const internal = new ApiError("internal", "The request could not be completed");
  return c.json(internal.toEnvelope(), 500);
}

export async function parseJson<T>(request: Request, parse: (value: unknown) => T): Promise<T> {
  let body: unknown;
  try {
    body = await request.json();
  } catch (cause) {
    throw new ApiError("validation_failed", "Request body must be valid JSON", undefined, {
      cause,
    });
  }
  return parse(body);
}

/** Parse the checkpoint bound once, including duplicate-parameter rejection. */
export function parseCheckpointBound(request: Request): number | undefined {
  const values = new URL(request.url).searchParams.getAll("atOrBeforeRevision");
  const parsed = projectCheckpointQuerySchema.safeParse({
    atOrBeforeRevision: values.length > 1 ? values : values[0],
  });
  if (!parsed.success)
    throw new ApiError(
      "validation_failed",
      "Invalid checkpoint revision bound",
      parsed.error.issues,
    );
  return parsed.data.atOrBeforeRevision;
}

/** Session cookies are ambient authority: every custom mutation requires the configured Origin. */
export function requireSameOrigin(request: Request, baseURL: string): void {
  if (
    request.headers.get("origin") !== new URL(baseURL).origin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    throw new ApiError("forbidden", "A same-origin browser request is required");
  }
}
