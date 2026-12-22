/**
 * CK-ORG-01: `user_role` carries no organisation, so these action keys count only from the account policy the
 * scoped-authority model names (CK-ORG-01 model v1.1): the platform Administrator (all of them) and the Paid
 * Subscriber submit tier. Read from the database on each decision, so an older token cannot outlive a removed role.
 */
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { permission, role, rolePermission, user, userRole } from "../db/schema.js";

const SCOPED_KEYS = new Map<string, string | null>([
  ["purchasing:submit", "Paid Subscriber"],
  ["purchasing:approve", null],
  ["inventory:hq", null],
]);

type Claims = { roles: string[]; permissions: string[] };

export const isScopedKey = (key: string): boolean => SCOPED_KEYS.has(key);

export const needsScopedCheck = (claims: Claims): boolean =>
  claims.roles.includes("Administrator") || claims.permissions.some(isScopedKey);

/**
 * The claims with every unsupported scoped key removed. A token naming an Administrator role that has gone is marked,
 * so its bypass stops at the scoped keys. Platform routes are outside CK-ORG-01 and keep their token behaviour.
 */
export async function withCurrentAuthority<T extends Claims>(userId: number, claims: T): Promise<T> {
  if (!needsScopedCheck(claims)) return claims;
  const rows = await db
    .select({ status: user.userStatus, roleName: role.roleName, key: permission.permissionKey })
    .from(user)
    .innerJoin(userRole, eq(userRole.userId, user.userId))
    .innerJoin(role, eq(role.roleId, userRole.roleId))
    .leftJoin(rolePermission, eq(rolePermission.roleId, role.roleId))
    .leftJoin(permission, eq(permission.permissionId, rolePermission.permissionId))
    .where(eq(user.userId, userId));
  const active = rows.filter((r) => r.status === "active");
  const administrator = active.some((r) => r.roleName === "Administrator");
  const supported = (key: string) =>
    !isScopedKey(key) || administrator || active.some((r) => r.key === key && r.roleName === SCOPED_KEYS.get(key));
  return {
    ...claims,
    ...(claims.roles.includes("Administrator") && !administrator && { staleAdministrator: true }),
    permissions: claims.permissions.filter(supported),
  };
}
