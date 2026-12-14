import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements } from "better-auth/plugins/admin/access";

export const statement = {
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
} as const;

export const ac = createAccessControl(statement);
export const owner = ac.newRole({
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
});
export const admin = ac.newRole({
  organization: ["update"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
});
export const editor = ac.newRole({ organization: [], member: [], invitation: [] });
export const reviewer = ac.newRole({ organization: [], member: [], invitation: [] });
export const viewer = ac.newRole({ organization: [], member: [], invitation: [] });
export const roles = { owner, admin, editor, reviewer, viewer };

// Platform roles for Better Auth's admin plugin (`user.role`). The instance administrator
// recovers accounts on servers without email: list and read users, set a password, ban, and
// revoke sessions. Impersonation, role changes, user creation and deletion stay off; accounts
// come from bootstrap and invitations.
export const platformAc = createAccessControl(defaultStatements);
export const platformRoles = {
  admin: platformAc.newRole({
    user: ["list", "get", "set-password", "ban"],
    session: ["list", "revoke"],
  }),
  user: platformAc.newRole({ user: [], session: [] }),
};
