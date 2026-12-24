/**
 * CK-ORG-01: the one reading of `user_organisation` for protected decisions. An account that is not active holds no
 * membership, and rows that disagree about a role for one organisation (no unique constraint) give none for it.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { organisation, user, userOrganisation } from "../db/schema.js";

/** An active account's membership rows, oldest first. A decision about one organisation reads only that one's rows. */
export function currentMemberships(userId: number, organisationId?: number) {
  return db
    .select({ organisationId: userOrganisation.organisationId, role: userOrganisation.role, parentId: organisation.organisationId })
    .from(userOrganisation)
    .innerJoin(user, and(eq(user.userId, userOrganisation.userId), eq(user.userStatus, "active")))
    // Left join: an orphan row (no foreign key) must stay in place, or a later organisation would become primary.
    .leftJoin(organisation, eq(organisation.organisationId, userOrganisation.organisationId))
    .where(and(eq(userOrganisation.userId, userId), organisationId === undefined ? undefined : eq(userOrganisation.organisationId, organisationId)))
    .orderBy(asc(userOrganisation.userOrganisationId));
}

/**
 * The primary organisation is the one on the oldest membership row. Null, with no fallback to a later one, when
 * that row gives no agreed role in an existing organisation.
 */
export async function primaryMembership(userId: number): Promise<{ organisationId: number; role: string } | null> {
  const rows = await currentMemberships(userId);
  if (!rows.length) return null;
  const { organisationId } = rows[0];
  const role = agreedRole(rows, organisationId);
  return role === null ? null : { organisationId, role };
}

/** The role all of these rows give in one organisation, or null when there is none, they disagree or it does not exist. */
export function agreedRole(
  rows: Array<{ organisationId: number; role: string; parentId?: number | null }>,
  organisationId: number,
): string | null {
  const own = rows.filter((r) => r.organisationId === organisationId);
  const roles = new Set(own.map((r) => r.role));
  return roles.size === 1 && own[0].parentId !== null ? [...roles][0] : null;
}
