import { ApiError, cloudApiResource, type Principal, principalSchema } from "@ayrical-rf/cloud-api";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import type { MiddlewareHandler } from "hono";
import type { JSONWebKeySet } from "jose";
import type { CloudAuth } from "./auth.js";
import type { Db } from "./db.js";
import { bearerUserAllowed } from "./revocation.js";

export interface PrincipalResolver {
  resolve(request: Request): Promise<Principal | null>;
}

function scopes(value: unknown): string[] {
  if (Array.isArray(value))
    return value.filter((scope): scope is string => typeof scope === "string");
  return typeof value === "string" ? value.split(" ").filter(Boolean) : [];
}

// Module scope, not per-resolver: the core's function-source JWKS cache keys entries by this
// object and never evicts, and one deployment has one JWKS set — a per-request key would both
// leak the cache Map and reread the JWKS from SQLite on every bearer verification.
const jwksCacheKey = {};

export function createBetterAuthPrincipalResolver(auth: CloudAuth, db: Db): PrincipalResolver {
  // Verify bearers locally against this instance's own JWKS. The oauth-provider resource
  // client only takes a jwksUrl, which would make the server fetch itself over HTTP on
  // every cold verification, through whatever proxy fronts it.
  // Unlike verifyAccessTokenRequest, this path does not enforce DPoP proof-of-possession;
  // revisit before any DPoP-bound client or resource is introduced.
  const audience = cloudApiResource(auth.options.baseURL as string);
  // The jwt plugin stamps `iss` as baseURL + basePath (default /api/auth).
  const base = new URL(auth.options.baseURL as string).origin;
  const issuer = `${base}${(auth.options as { basePath?: string }).basePath ?? "/api/auth"}`;
  return {
    async resolve(request) {
      const authorization = request.headers.get("authorization");
      if (authorization !== null) {
        const bearer = /^Bearer ([^\s]+)$/i.exec(authorization);
        if (!bearer?.[1]) return null;
        try {
          const claims = await verifyJwsAccessToken(bearer[1], {
            jwksFetch: async () =>
              (await auth.api.getJwks()) as unknown as JSONWebKeySet | undefined,
            jwksCacheKey,
            // typ pins RFC 9068 access tokens: id_tokens and generic jwt-plugin tokens
            // fail the header check even before audience/issuer.
            verifyOptions: { audience, issuer, typ: "at+jwt" },
          });
          // A valid signature says nothing about a ban, a deleted account or a revocation since
          // the token was issued (revocation.ts).
          if (!bearerUserAllowed(db, claims.sub, claims.iat)) return null;
          return principalSchema.parse({
            userId: claims.sub,
            kind: claims.device_id === undefined ? "oauth" : "device",
            clientId: claims.client_id,
            scopes: scopes(claims.scope),
            actorType: claims.actor_type === "agent" ? "agent" : "human",
            externalAgentId: claims.external_agent_id,
          });
        } catch {
          return null;
        }
      }
      const session = await auth.api.getSession({ headers: request.headers });
      if (session === null) return null;
      return { userId: session.user.id, kind: "session", scopes: [], actorType: "human" };
    },
  };
}

export type CloudVariables = { principal: Principal };

export function principalMiddleware(
  resolver: PrincipalResolver,
): MiddlewareHandler<{ Variables: CloudVariables }> {
  return async (c, next) => {
    const principal = await resolver.resolve(c.req.raw);
    if (principal === null) throw new ApiError("unauthorized", "Authentication is required");
    c.set("principal", principal);
    await next();
  };
}
