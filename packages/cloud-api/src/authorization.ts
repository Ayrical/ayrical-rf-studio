import { z } from "zod";

export const ORG_ROLES = ["owner", "admin", "editor", "reviewer", "viewer"] as const;
export const orgRoleSchema = z.enum(ORG_ROLES);
export type OrgRole = z.infer<typeof orgRoleSchema>;

const ROLE_RANK: Record<OrgRole, number> = {
  owner: 4,
  admin: 3,
  editor: 2,
  reviewer: 1,
  viewer: 0,
};

/**
 * Organization permissions are cumulative: read requires viewer, comment reviewer, commit editor,
 * and member administration admin. Owners satisfy every organization-role requirement.
 */
export function roleAtLeast(role: OrgRole, minimum: OrgRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export const principalSchema = z.strictObject({
  userId: z.string().min(1),
  kind: z.enum(["session", "oauth", "device"]),
  clientId: z.string().min(1).optional(),
  scopes: z.array(z.string()),
  actorType: z.enum(["human", "agent"]),
  externalAgentId: z.string().min(1).optional(),
});
export type Principal = z.infer<typeof principalSchema>;
