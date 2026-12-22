/**
 * CK-ORG-01: the one reading of `user_organisation` for protected decisions. An account that is not active holds no
 * membership, and rows that disagree about a role for one organisation (no unique constraint) give none for it.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { user, userOrganisation } from "../db/schema.js";

/** An active account's membership rows, oldest first. A decision about one organisation reads only that one's rows. */
export function currentMemberships(userId: number, organisationId?: number) {
  return db
    .select({ organisationId: userOrganisation.organisationId, role: userOrganisation.role })
    .from(userOrganisation)
    .innerJoin(user, and(eq(user.userId, userOrganisation.userId), eq(user.userStatus, "active")))
    .where(and(eq(userOrganisation.userId, userId), organisationId === undefined ? undefined : eq(userOrganisation.organisationId, organisationId)))
    .orderBy(asc(userOrganisation.userOrganisationId));
}

/** The role all of these rows give in one organisation, or null when there is none or they disagree. */
export function agreedRole(rows: Array<{ organisationId: number; role: string }>, organisationId: number): string | null {
  const roles = new Set(rows.filter((r) => r.organisationId === organisationId).map((r) => r.role));
  return roles.size === 1 ? [...roles][0] : null;
}
