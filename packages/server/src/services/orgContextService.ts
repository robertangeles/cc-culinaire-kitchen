/**
 * @module services/orgContextService
 *
 * Shared utility for resolving a user's organisation context.
 * Used by Kitchen Operations features (Waste Intelligence, Prep Copilot)
 * to support organisation-level data visibility.
 */

import { db } from "../db/index.js";
import { userOrganisation, organisation } from "../db/schema.js";
import { asc, eq } from "drizzle-orm";

export interface OrgContext {
  /** Every organisation the user belongs to, earliest membership first. Not only the one they act in. */
  orgIds: number[];
  /** Admin of the organisation they act in (`primaryOrgId`); admin of another organisation does not count. */
  isOrgAdmin: boolean;
  /** Members of the organisation they act in only. */
  orgMemberUserIds: number[];
  /** The organisation the user acts in: their earliest membership, as getUserLocationContext picks it. */
  primaryOrgId: number | null;
  primaryOrgName: string | null;
}

/**
 * Resolve a user's organisation context: the organisation they act in,
 * whether they are its admin, and which other users are its members.
 */
export async function getUserOrgContext(userId: number): Promise<OrgContext> {
  // Earliest membership first, as getUserLocationContext orders them: without
  // an ORDER BY the "first" row was whichever Postgres returned.
  const memberships = await db
    .select({
      organisationId: userOrganisation.organisationId,
      role: userOrganisation.role,
    })
    .from(userOrganisation)
    .where(eq(userOrganisation.userId, userId))
    .orderBy(asc(userOrganisation.userOrganisationId));

  if (memberships.length === 0) {
    return {
      orgIds: [],
      isOrgAdmin: false,
      orgMemberUserIds: [userId],
      primaryOrgId: null,
      primaryOrgName: null,
    };
  }

  const orgIds = memberships.map((m) => m.organisationId);
  const primaryOrgId = orgIds[0];
  // Admin rights belong to the org they were granted in: being admin of a
  // second org must not reach the members of the org the user acts in.
  const isOrgAdmin = memberships[0].role === "admin";

  // Get all member user IDs in the org the user acts in
  const members = await db
    .select({ userId: userOrganisation.userId })
    .from(userOrganisation)
    .where(eq(userOrganisation.organisationId, primaryOrgId));

  const orgMemberUserIds = [...new Set(members.map((m) => m.userId))];

  // Get primary org name
  let primaryOrgName: string | null = null;
  if (primaryOrgId) {
    const [org] = await db
      .select({ organisationName: organisation.organisationName })
      .from(organisation)
      .where(eq(organisation.organisationId, primaryOrgId))
      .limit(1);
    primaryOrgName = org?.organisationName ?? null;
  }

  return { orgIds, isOrgAdmin, orgMemberUserIds, primaryOrgId, primaryOrgName };
}
