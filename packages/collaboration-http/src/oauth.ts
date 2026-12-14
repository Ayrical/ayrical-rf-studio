import { BETTER_AUTH_BASE_PATH, cloudApiResource } from "@ayrical-rf/cloud-api";
import { z } from "zod";
import type { HostedAuthTokenCapability, HostedAuthTokens } from "./transport.js";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});
const verificationUriSchema = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    const localhost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "https:" || (url.protocol === "http:" && localhost);
  }, "Verification URI must use HTTPS (HTTP is allowed only for localhost)");
const deviceResponseSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: verificationUriSchema,
  verification_uri_complete: verificationUriSchema.optional(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive().default(5),
});
const registrationResponseSchema = z.object({ client_id: z.string().min(1) });

export interface DeviceAuthorizationNotice {
  verificationUri: string;
  userCode: string;
}

export interface HostedOAuthOptions {
  fetch?: typeof globalThis.fetch;
  clientName: string;
  requestTimeoutMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

export type HostedOAuthErrorCode =
  | "access_denied"
  | "device_authorization_failed"
  | "expired_token"
  | "invalid_response"
  | "refresh_failed"
  | "registration_failed";

export class HostedOAuthError extends Error {
  readonly code: HostedOAuthErrorCode;
  readonly status: number | undefined;

  constructor(
    code: HostedOAuthErrorCode,
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.name = "HostedOAuthError";
    this.code = code;
    this.status = options.status;
  }
}

function origin(value: string): string {
  return new URL(value).origin;
}

function hostedTokens(
  value: z.infer<typeof tokenResponseSchema>,
  clientId: string,
  now: () => number,
): HostedAuthTokens {
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token,
    expiresAt: new Date(now() + value.expires_in * 1000).toISOString(),
    clientId,
  };
}

async function parseOAuthResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (cause) {
    throw new HostedOAuthError("invalid_response", "OAuth response was not valid JSON", {
      status: response.status,
      cause,
    });
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HostedOAuthError("invalid_response", "OAuth response failed schema validation", {
      status: response.status,
      cause: parsed.error,
    });
  }
  return parsed.data;
}

async function oauthErrorCode(response: Response): Promise<string | undefined> {
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  return z.object({ error: z.string() }).safeParse(body).data?.error;
}

export async function refreshHostedTokens(
  server: string,
  tokens: HostedAuthTokens,
  options: Pick<HostedOAuthOptions, "fetch" | "now" | "requestTimeoutMs"> = {},
): Promise<HostedAuthTokens> {
  const serverOrigin = origin(server);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const response = await fetchImpl(`${serverOrigin}${BETTER_AUTH_BASE_PATH}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: tokens.clientId,
      resource: cloudApiResource(serverOrigin),
    }),
    ...(options.requestTimeoutMs === undefined
      ? {}
      : { signal: AbortSignal.timeout(options.requestTimeoutMs) }),
  });
  if (!response.ok)
    throw new HostedOAuthError(
      "refresh_failed",
      `Token refresh failed with status ${response.status}`,
      { status: response.status },
    );
  return hostedTokens(
    await parseOAuthResponse(response, tokenResponseSchema),
    tokens.clientId,
    options.now ?? Date.now,
  );
}

export async function runHostedDeviceAuthorization(
  server: string,
  auth: HostedAuthTokenCapability,
  announce: (notice: DeviceAuthorizationNotice) => void,
  options: HostedOAuthOptions,
): Promise<HostedAuthTokens> {
  const serverOrigin = origin(server);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const stored = await auth.load();
  const register = async () => {
    // Dynamic registration creates server state and has no idempotency key, so
    // a rejected or failed request is never replayed automatically.
    const response = await fetchImpl(`${serverOrigin}${BETTER_AUTH_BASE_PATH}/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: options.clientName,
        token_endpoint_auth_method: "none",
        grant_types: [DEVICE_GRANT, "refresh_token"],
        application_type: "native",
        scope: "offline_access",
      }),
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { signal: AbortSignal.timeout(options.requestTimeoutMs) }),
    });
    if (!response.ok)
      throw new HostedOAuthError(
        "registration_failed",
        `OAuth client registration failed with status ${response.status}`,
        { status: response.status },
      );
    return (await parseOAuthResponse(response, registrationResponseSchema)).client_id;
  };
  let clientId = stored?.clientId ?? (await register());
  const authorize = (id: string) =>
    // Device-code issuance also creates one-time server state and stays
    // single-attempt. Polling below already tolerates transient failures.
    fetchImpl(`${serverOrigin}${BETTER_AUTH_BASE_PATH}/device/code`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: id,
        scope: "offline_access",
        resource: cloudApiResource(serverOrigin),
      }),
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { signal: AbortSignal.timeout(options.requestTimeoutMs) }),
    });
  let recoveredInvalidClient = false;
  for (;;) {
    const response = await authorize(clientId);
    if (!response.ok) {
      if ((await oauthErrorCode(response)) === "invalid_client" && !recoveredInvalidClient) {
        await auth.clear();
        clientId = await register();
        recoveredInvalidClient = true;
        continue;
      }
      throw new HostedOAuthError(
        "device_authorization_failed",
        `Device authorization failed with status ${response.status}`,
        { status: response.status },
      );
    }
    const device = await parseOAuthResponse(response, deviceResponseSchema);
    announce({
      verificationUri: device.verification_uri_complete ?? device.verification_uri,
      userCode: device.user_code,
    });
    const deadline = now() + device.expires_in * 1000;
    let interval = device.interval;
    let lastRequestFailure: HostedOAuthError | undefined;
    let restart = false;
    while (now() < deadline) {
      await sleep(interval * 1000);
      const remainingMs = deadline - now();
      if (remainingMs <= 0) break;
      const effectiveTimeout =
        options.requestTimeoutMs === undefined
          ? undefined
          : Math.min(options.requestTimeoutMs, Math.max(1_000, remainingMs));
      let tokenResponse: Response;
      try {
        tokenResponse = await fetchImpl(`${serverOrigin}${BETTER_AUTH_BASE_PATH}/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: DEVICE_GRANT,
            device_code: device.device_code,
            client_id: clientId,
            resource: cloudApiResource(serverOrigin),
          }),
          ...(effectiveTimeout === undefined
            ? {}
            : { signal: AbortSignal.timeout(effectiveTimeout) }),
        });
      } catch (cause) {
        // A poll request that times out or fails to connect is transient while the
        // grant is still alive — the user may be mid-approval on a slow network.
        lastRequestFailure = new HostedOAuthError(
          "device_authorization_failed",
          "Device authorization polling could not reach the server",
          { cause },
        );
        continue;
      }
      if (tokenResponse.ok) {
        const tokens = hostedTokens(
          await parseOAuthResponse(tokenResponse, tokenResponseSchema),
          clientId,
          now,
        );
        await auth.store(tokens);
        return tokens;
      }
      let body: unknown;
      try {
        body = await tokenResponse.json();
      } catch (cause) {
        if (tokenResponse.status >= 500) {
          lastRequestFailure = new HostedOAuthError(
            "device_authorization_failed",
            `Device authorization failed with status ${tokenResponse.status}`,
            { status: tokenResponse.status, cause },
          );
          continue;
        }
        throw new HostedOAuthError(
          "device_authorization_failed",
          `Device authorization failed with status ${tokenResponse.status}`,
          { status: tokenResponse.status, cause },
        );
      }
      if (tokenResponse.status >= 500) {
        lastRequestFailure = new HostedOAuthError(
          "device_authorization_failed",
          `Device authorization failed with status ${tokenResponse.status}`,
          { status: tokenResponse.status },
        );
        continue;
      }
      lastRequestFailure = undefined;
      const code = z.object({ error: z.string() }).parse(body).error;
      if (code === "invalid_client" && !recoveredInvalidClient) {
        await auth.clear();
        clientId = await register();
        recoveredInvalidClient = true;
        restart = true;
        break;
      }
      if (code === "slow_down") interval += 5;
      else if (code === "access_denied")
        throw new HostedOAuthError("access_denied", "Device authorization was denied", {
          status: tokenResponse.status,
        });
      else if (code === "expired_token")
        throw new HostedOAuthError("expired_token", "Device authorization expired", {
          status: tokenResponse.status,
        });
      else if (code !== "authorization_pending")
        throw new HostedOAuthError(
          "device_authorization_failed",
          `Device authorization failed: ${code}`,
          { status: tokenResponse.status },
        );
    }
    if (restart) continue;
    if (lastRequestFailure) throw lastRequestFailure;
    throw new HostedOAuthError("expired_token", "Device authorization expired");
  }
}
