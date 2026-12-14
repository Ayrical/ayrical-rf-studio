import { z } from "zod";
import { API_BASE_PATH, API_VERSION } from "./constants.js";

/**
 * Server identification (ADR 0008 §3). One web build serves both a self-hosted Ayrical RF Studio server and
 * a static host: the client asks this path once and runs in server mode only when the answer is
 * this exact identity. A static host's 404, an SPA fallback page, a network error or a timeout
 * all mean local mode. The route is unauthenticated and carries no account or project data.
 *
 * This module imports nothing but zod so the browser can load it before the rest of the API
 * contract (`@ayrical-rf/cloud-api/instance`).
 */
export const INSTANCE_PATH = `${API_BASE_PATH}/instance` as const;
export const INSTANCE_KIND = "rfstudio-server" as const;

/** Extra fields (a server version, a display name) are allowed and ignored by identification. */
export const instanceResponseSchema = z.looseObject({
  kind: z.literal(INSTANCE_KIND),
  apiVersion: z.literal(API_VERSION),
});
export type InstanceResponse = z.infer<typeof instanceResponseSchema>;
