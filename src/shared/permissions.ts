// Probe for Gate guard, do not merge.
import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  userAc,
} from "better-auth/plugins/admin/access";

/**
 * A statement is a set of resource name and relative actions
 * We can expand the default statements and add our custom ones
 *
 * For more informations on Access Control read the doc
 * @ref https://www.better-auth.com/docs/plugins/admin#access-control
 */
export const ac = createAccessControl({
  ...defaultStatements,
  todo: ["create", "list", "update", "delete"],
});

// Here we define rosources and actions for the user role
export const userRole = ac.newRole({
  todo: ["create", "list", "update", "delete"],
  ...userAc.statements,
});

// Here we define rosources and actions for the admin role
export const adminRole = ac.newRole({
  todo: ["create", "list", "update", "delete"],
  ...adminAc.statements,
});

// ... add custom roles if needed

/**
 * Custom utility types
 */
export const ROLES = {
  ADMIN: "admin",
  USER: "user",
} as const;
export type Role = (typeof ROLES)[keyof typeof ROLES];

export type AccessControlStatements = typeof ac.statements;

export type Permissions = {
  [
    Resource in keyof AccessControlStatements
  ]?: AccessControlStatements[Resource] extends readonly (infer Actions)[]
    ? readonly Actions[]
    : never;
};

const statementsByRole: Record<string, Permissions> = {
  [ROLES.ADMIN]: adminRole.statements,
  [ROLES.USER]: userRole.statements,
};

/**
 * The permissions of a user. Like Better Auth, it takes several roles separated by
 * commas, and treats a user without a role as a normal user.
 */
export function expandRoles(roles: string | null | undefined): Permissions {
  const merged: Record<string, readonly string[]> = {};
  for (const role of (roles || ROLES.USER).split(",")) {
    for (const [resource, actions] of Object.entries(
      statementsByRole[role.trim()] ?? {},
    )) {
      merged[resource] = [
        ...new Set([...(merged[resource] ?? []), ...actions]),
      ];
    }
  }
  return merged as Permissions;
}

/** Whether to show the admin pages. The API checks the permission again. */
export function canManageUsers(roles: string | null | undefined) {
  return expandRoles(roles).user?.includes("list") ?? false;
}

export function formatPermissions(permissions: Permissions) {
  return Object.entries(permissions)
    .map(([resource, actions]) =>
      actions.map((action) => `${resource}:${action}`),
    )
    .join(", ");
}
