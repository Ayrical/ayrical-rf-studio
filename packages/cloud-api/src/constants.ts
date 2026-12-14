export const API_VERSION = "v1" as const;
export const API_BASE_PATH = `/api/${API_VERSION}` as const;

/** Better Auth owns this namespace. The cloud API deliberately does not model its endpoints. */
export const BETTER_AUTH_BASE_PATH = "/api/auth" as const;
export const BETTER_AUTH_PATH_PATTERN = "/api/auth/*" as const;

/**
 * OAuth resource identifier for the cloud API, shared by the auth server (resource
 * registration, token audience) and clients (RFC 8707 resource indicator on device-code and
 * token requests). Tokens without this audience are not valid bearers on /api/v1.
 */
export const CLOUD_API_RESOURCE_PATH = "/api" as const;
export function cloudApiResource(serverOrigin: string): string {
  return `${new URL(serverOrigin).origin}${CLOUD_API_RESOURCE_PATH}`;
}

export const MAX_STATE_BYTES = 50 * 1024 * 1024;
export const MAX_EVENTS_BYTES = 10 * 1024 * 1024;
export const MAX_BLOB_BYTES = 100 * 1024 * 1024;
export const MAX_PULL_LIMIT = 200;
export const DEFAULT_PULL_LIMIT = 100;
