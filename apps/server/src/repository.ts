import {
  ApiError,
  type MeResponse,
  type OrgRole,
  type ProjectSummary,
  roleAtLeast,
  type User,
} from "@ayrical-rf/cloud-api";
import type { Db } from "./db.js";
import { projectSummaryFromRow } from "./ledger.js";
import { bearerUserAllowed } from "./revocation.js";

export interface Membership {
  id: string;
  slug: string;
  name: string;
  role: OrgRole;
}

/** Reads of the account, organization and project index. Ledger writes live in LedgerStore. */
export class CloudRepository {
  constructor(private readonly db: Db) {}

  /** Whether a verified bearer for this user, issued at `issuedAt`, may still act (revocation.ts). */
  bearerAllowed(userId: unknown, issuedAt: unknown): boolean {
    return bearerUserAllowed(this.db, userId, issuedAt);
  }

  async userById(id: string): Promise<User | null> {
    return (
      this.db.prepare<[string], User>("SELECT id, email, name FROM user WHERE id = ?").get(id) ??
      null
    );
  }

  async organizationRole(userId: string, orgId: string): Promise<OrgRole | null> {
    const row = this.db
      .prepare<[string, string], { role: OrgRole }>(
        "SELECT role FROM member WHERE user_id=? AND organization_id=?",
      )
      .get(userId, orgId);
    return row?.role ?? null;
  }

  async requireOrganizationRole(userId: string, orgId: string, minimum: OrgRole): Promise<OrgRole> {
    const role = await this.organizationRole(userId, orgId);
    if (!role || !roleAtLeast(role, minimum))
      throw new ApiError("forbidden", "Organization access is required");
    return role;
  }

  async memberships(userId: string): Promise<Membership[]> {
    return this.db
      .prepare<[string], Membership>(
        "SELECT o.id, o.slug, o.name, m.role FROM member m JOIN organization o ON o.id=m.organization_id WHERE m.user_id=? ORDER BY o.name, o.id",
      )
      .all(userId);
  }

  async project(id: string): Promise<ProjectSummary | null> {
    const row = this.db
      .prepare<[string], Record<string, string | number | null>>(
        "SELECT * FROM project_registry WHERE id=?",
      )
      .get(id);
    return row ? projectSummaryFromRow(row) : null;
  }

  async projects(orgId: string): Promise<ProjectSummary[]> {
    return this.db
      .prepare<[string], Record<string, string | number | null>>(
        "SELECT * FROM project_registry WHERE org_id=? ORDER BY created_at, id",
      )
      .all(orgId)
      .map(projectSummaryFromRow);
  }

  async me(userId: string): Promise<MeResponse | null> {
    const user = await this.userById(userId);
    if (user === null) return null;
    return { user, organizations: await this.memberships(userId) };
  }
}
