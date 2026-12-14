import { ApiError, type OrgRole, roleAtLeast } from "@ayrical-rf/cloud-api";
import type { CloudAuth } from "./auth.js";
import type { Db } from "./db.js";

/** Better Auth's organization routes that list every invitation of an organization. */
const INVITATION_LISTINGS = new Set([
  "/organization/list-invitations",
  "/organization/get-full-organization",
]);

/** Acceptance by matching email address, which proves nothing without a mailbox check. */
const ACCEPT_BY_EMAIL = new Set([
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/list-user-invitations",
]);

/**
 * Policy for Better Auth routes that its own options cannot express. Runs before the request
 * reaches Better Auth; throwing refuses it.
 *
 * - Invitations are created only by `POST /api/v1/orgs/:orgId/invitations`, which issues the
 *   link's one-time secret.
 * - Invitation listings (IDs, addresses, roles) are for organization owners and admins.
 * - Without email, an address on an account is unverified, so nothing may be accepted, rejected
 *   or discovered by address: every acceptance goes through the invitation link's secret.
 */
export function createAuthRouteGuard(options: { auth: CloudAuth; db: Db; emailEnabled: boolean }) {
  const { auth, db, emailEnabled } = options;
  return async (request: Request): Promise<void> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/auth/u, "").replace(/\/+$/u, "");
    if (path === "/organization/invite-member")
      throw new ApiError(
        "forbidden",
        "Invite members with POST /api/v1/orgs/{orgId}/invitations, which issues the invitation link",
      );
    if (!emailEnabled && ACCEPT_BY_EMAIL.has(path))
      throw new ApiError(
        "forbidden",
        "This server has no email. Accept an invitation with the link from your administrator.",
      );
    if (!INVITATION_LISTINGS.has(path)) return;
    const session = await auth.api.getSession({ headers: request.headers });
    if (session === null) return; // Better Auth answers 401 itself.
    // Resolve the organization exactly as Better Auth will; an ambiguous query is refused.
    if (
      ["organizationId", "organizationSlug"].some(
        (name) => url.searchParams.getAll(name).length > 1,
      )
    )
      throw new ApiError("validation_failed", "Repeated organization parameters are not allowed");
    const slug = url.searchParams.get("organizationSlug");
    const orgId = slug
      ? db.prepare<[string], { id: string }>("SELECT id FROM organization WHERE slug=?").get(slug)
          ?.id
      : url.searchParams.get("organizationId") ||
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId;
    if (!orgId) return; // Better Auth refuses or answers null without an organization.
    const role = db
      .prepare<[string, string], { role: OrgRole }>(
        "SELECT role FROM member WHERE user_id=? AND organization_id=?",
      )
      .get(session.user.id, orgId)?.role;
    if (!role || !roleAtLeast(role, "admin"))
      throw new ApiError(
        "forbidden",
        "Organization invitations are visible to organization owners and admins only",
      );
  };
}
