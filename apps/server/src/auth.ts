import { cloudApiResource } from "@ayrical-rf/cloud-api";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import { oauthDeviceAuthorization } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin as adminPlugin, jwt, organization } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { ac, platformAc, platformRoles, roles } from "./access-control.js";
import { issueInvitationSecret } from "./accounts.js";
import type { AuthEmail } from "./auth-email.js";
import type { Db } from "./db.js";
import { revokeDelegatedAccess } from "./revocation.js";
import { schema } from "./schema.js";

/**
 * The client address header the server itself sets from the socket (and, behind trusted proxies,
 * their forwarded chain); any inbound copy is replaced. Better Auth's rate limits key on it.
 */
export const CLIENT_IP_HEADER = "x-rfstudio-client-ip";

/** Instance administrators carry Better Auth's platform `admin` user role (the bootstrap owner). */
export function isInstanceAdmin(user: object): boolean {
  const role = (user as { role?: unknown }).role;
  return typeof role === "string" && role.split(",").includes("admin");
}

/** The account-wide MCP endpoint is the OAuth protected resource for hosted MCP clients. */
export function mcpResourceUrl(publicUrl: string): string {
  return `${publicUrl}/mcp`;
}

export function createAuth(options: {
  publicUrl: string;
  authSecret: string;
  db: Db;
  email: AuthEmail;
}) {
  const { publicUrl, email } = options;
  const db = drizzle(options.db, { schema });
  // Recovery remains an account-existence-neutral acknowledgement even during provider outages.
  async function recoveryEmail(send: () => Promise<void>) {
    try {
      await send();
    } catch (error) {
      // The email boundary already records a safe stage for its own failures.
      if (!(error instanceof APIError && error.body?.code === "AUTH_EMAIL_UNAVAILABLE"))
        console.error("Authentication email delivery could not be confirmed");
    }
  }
  return betterAuth({
    baseURL: publicUrl,
    secret: options.authSecret,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    advanced: {
      // Explicit for review: HTTPS public origins (all but loopback) get Secure, Lax cookies.
      useSecureCookies: publicUrl.startsWith("https:"),
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
      // Better Auth skips Origin, CSRF and callback-URL checks whenever NODE_ENV=test or TEST is
      // set. Pin them on so no environment variable can disable them and tests exercise them.
      disableOriginCheck: false,
      // Never X-Forwarded-For directly: a client can set it. See server.ts (RF_STUDIO_TRUSTED_PROXIES).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    emailAndPassword: {
      enabled: true,
      // Accounts come from bootstrap or an invitation; there is no public sign-up.
      disableSignUp: true,
      sendResetPassword: (data) => recoveryEmail(() => email.sendResetPassword(data)),
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      sendVerificationEmail: (data) => recoveryEmail(() => email.sendVerificationEmail(data)),
      sendOnSignUp: false,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Changing your own password signs out your other sessions, whatever the client asked:
        // a password change is how a user recovers from a stolen session. (CLI and MCP access
        // is revoked by the 0006 triggers.)
        if (ctx.path === "/change-password")
          return { context: { body: { ...ctx.body, revokeOtherSessions: true } } };
        if (!email.enabled || ctx.path !== "/organization/invite-member") return;
        // Better Auth 1.7.2 normally swallows background callback errors. Invitations must
        // acknowledge actual provider acceptance, including resends. Hook context is per call;
        // do not mutate the shared auth context or change other endpoints' background work.
        return {
          context: {
            context: {
              runInBackgroundOrAwait: async (promise: Promise<unknown>) => {
                await promise;
              },
            },
          },
        };
      }),
      after: createAuthMiddleware(async (ctx) => {
        // Password changes and bans revoke delegated access in the database (0006 triggers).
        // Revoking a user's sessions is the administrator's "sign out everywhere": it ends their
        // CLI and MCP access too.
        if (ctx.path !== "/admin/revoke-user-sessions") return;
        if (ctx.context.returned instanceof Error) return;
        const userId = (ctx.body as { userId?: unknown } | undefined)?.userId;
        if (typeof userId === "string") revokeDelegatedAccess(options.db, userId);
      }),
    },
    plugins: [
      jwt(),
      organization({
        ac,
        roles,
        // Instance administrators create further organizations; members are invited.
        allowUserToCreateOrganization: (user) => isInstanceAdmin(user),
        // With email, accepting by address requires a verified address. Without email Better
        // Auth's accept-by-address routes are refused (auth-guards.ts) and every acceptance goes
        // through the invitation link's one-time secret (accounts.ts).
        requireEmailVerificationOnInvitation: email.enabled,
        // With email the link, and its secret, go only to the invitee's mailbox. Without email
        // the inviting administrator receives the link instead (app.ts).
        sendInvitationEmail: async (data) => {
          if (!email.enabled) return;
          await email.sendInvitationEmail({
            ...data,
            token: issueInvitationSecret(options.db, data.id),
          });
        },
        // Deleting an organization would cascade through its project ledgers in the one SQLite
        // database. History is append-only; nothing in the product deletes it.
        disableOrganizationDeletion: true,
      }),
      // Platform roles (`user.role`: admin | user) use their own access control: the
      // organization roles have no `user`/`session` statements and would deny every admin
      // endpoint. The admin role is deliberately narrow (see access-control.ts).
      adminPlugin({ ac: platformAc, roles: platformRoles, adminRoles: ["admin"] }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowPublicClientPrelogin: true,
        resource: mcpResourceUrl(publicUrl),
        scopes: ["openid", "profile", "email", "offline_access", "mcp.hosted"],
        resources: [cloudApiResource(publicUrl)],
        clientRegistrationDefaultResources: [cloudApiResource(publicUrl)],
        // Open RFC 7591 registration lets MCP clients (Claude, Cursor, Codex) connect.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }) as unknown as ReturnType<typeof jwt>,
      oauthDeviceAuthorization({ verificationUri: "/device" }) as unknown as ReturnType<typeof jwt>,
    ],
  });
}

export type CloudAuth = ReturnType<typeof createAuth>;
