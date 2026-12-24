import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEnvPrefix } from "../utils/envShim.js";

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.env") });
applyEnvPrefix();

import type { Request, Response } from "express";
import { eq, and, inArray } from "drizzle-orm";
import { db, getDb } from "../db/index.js";
import { organisation, user, userOrganisation, userRole, role } from "../db/schema.js";
import { createOrganisation, joinOrganisation, leaveOrganisation } from "./organisationService.js";
import { getUserWithRolesAndPermissions, type TokenPayload } from "./authService.js";
import {
  handleUpdateOrganisation,
  handleUpdateMemberRole,
  handleRemoveMember,
  handleOrganisationLogoUpload,
} from "../controllers/organisationController.js";
import { getMembership, regenerateJoinKey } from "./organisationService.js";
import { getUserLocationContext } from "./locationContextService.js";
import { createStoreLocation } from "./storeLocationService.js";
import * as s from "../db/schema.js";
import { handleGetMembers, handleGetMyOrganisation } from "../controllers/organisationController.js";
import {
  handleGetStoreLocation,
  handleJoinStoreLocation,
  handleSwitchLocation,
  handleUpdateModulePreference,
  handleUpdateStoreLocation,
} from "../controllers/storeLocationController.js";

/**
 * Real-database tenant-isolation canary for the Operations Admin role.
 *
 * org:manage-organisation is a GLOBAL permission (user_role has no
 * organisationId column — see the plan's disclosed limitation), so the
 * thing that actually needs proving here isn't "does Operations Admin get
 * the permission" (that's organisationService.test.ts's job, hermetic and
 * fast) — it's "does holding that global permission ever let someone act on
 * an org they don't belong to." It must not, and getMembership()'s
 * unconditional first check (isOrgManager in organisationController.ts) is
 * what's supposed to prevent it.
 *
 * Calls the real controller handlers directly (not through Express) against
 * the real DB, since the authorization decision lives inline in those
 * handlers, not in route middleware — rosterPermissions.test.ts's
 * middleware-stack-walking technique doesn't apply here.
 *
 * Gated on TENANT_IT=1. Self-cleaning in reverse dependency order.
 */
const RUN = process.env.TENANT_IT === "1";

function makeRes() {
  let statusCode: number | null = null;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(data: unknown) {
      body = data;
      return res;
    },
  };
  return { res: res as unknown as Response, getStatus: () => statusCode, getBody: () => body };
}

function makeReq(userPayload: TokenPayload, params: Record<string, string>, bodyData: Record<string, unknown> = {}) {
  return { user: userPayload, params, body: bodyData } as unknown as Request;
}

const noopNext = () => {};

describe.skipIf(!RUN)("Operations Admin — tenant isolation (real DB)", () => {
  const tag = `oait_${Date.now().toString(36)}`;
  let userA: number;
  let userB: number;
  let userC: number;
  let userD: number;
  let orgA: number;
  let orgB: number;
  let orgD: number;
  let secondOrgForUserA: number;
  let opsAdminRoleId: number;

  beforeAll(async () => {
    [{ id: userA }] = await db.insert(user).values({ userName: "OAIT A", userEmail: `${tag}-a@it.test` }).returning({ id: user.userId });
    [{ id: userB }] = await db.insert(user).values({ userName: "OAIT B", userEmail: `${tag}-b@it.test` }).returning({ id: user.userId });
    [{ id: userC }] = await db.insert(user).values({ userName: "OAIT C", userEmail: `${tag}-c@it.test` }).returning({ id: user.userId });
    [{ id: userD }] = await db.insert(user).values({ userName: "OAIT D", userEmail: `${tag}-d@it.test` }).returning({ id: user.userId });

    const [opsAdmin] = await db.select().from(role).where(eq(role.roleName, "Operations Admin"));
    if (!opsAdmin) throw new Error("Operations Admin role not seeded — run db/seed.ts before this suite.");
    opsAdminRoleId = opsAdmin.roleId;

    const orgAResult = await createOrganisation(userA, { name: `${tag}-orgA` });
    orgA = orgAResult.organisationId;
    const orgBResult = await createOrganisation(userB, { name: `${tag}-orgB` });
    orgB = orgBResult.organisationId;
    const orgDResult = await createOrganisation(userD, { name: `${tag}-orgD` });
    orgD = orgDResult.organisationId;

    // userC joins orgB as a plain member — not an org admin, not Operations Admin.
    await joinOrganisation(userC, orgBResult.joinKey);
    // userD is Operations Admin of their OWN org (orgD), then separately joins
    // orgB as a plain member — the exact shape the cross-org escalation needs:
    // a real global org:manage-organisation holder who is genuinely a member
    // (not admin) of a DIFFERENT org.
    await joinOrganisation(userD, orgBResult.joinKey);
  });

  afterAll(async () => {
    const orgIds = [orgA, orgB, orgD, secondOrgForUserA].filter(Boolean);
    if (orgIds.length) {
      await db.delete(userRole).where(and(inArray(userRole.userId, [userA, userB, userC, userD]), eq(userRole.roleId, opsAdminRoleId)));
      await db.delete(userOrganisation).where(inArray(userOrganisation.organisationId, orgIds));
      await db.delete(organisation).where(inArray(organisation.organisationId, orgIds));
    }
    await db.delete(user).where(inArray(user.userId, [userA, userB, userC, userD]));
  });

  it("createOrganisation grants the creator exactly one Operations Admin user_role row", async () => {
    const rows = await db
      .select()
      .from(userRole)
      .where(and(eq(userRole.userId, userA), eq(userRole.roleId, opsAdminRoleId)));
    expect(rows).toHaveLength(1);
  });

  it("creating a second organisation for the same user never duplicates the grant", async () => {
    const secondOrg = await createOrganisation(userA, { name: `${tag}-orgA-second` });
    secondOrgForUserA = secondOrg.organisationId;

    const rows = await db
      .select()
      .from(userRole)
      .where(and(eq(userRole.userId, userA), eq(userRole.roleId, opsAdminRoleId)));
    expect(rows).toHaveLength(1);
  });

  it("a member of a kitchen who creates their own gains no account role, so nothing new reaches that kitchen (CK-ORG-01)", async () => {
    const before = await getUserWithRolesAndPermissions(userC);
    const own = await createOrganisation(userC, { name: `${tag}-orgC-own` });
    try {
      const after = await getUserWithRolesAndPermissions(userC);
      expect(after.roles).toEqual(before.roles);
      expect(after.permissions).toEqual(before.permissions);
      expect(after.permissions).not.toContain("inventory:manage");
      const held = await db.select().from(userOrganisation).where(eq(userOrganisation.userId, userC));
      expect(held.map((m) => [m.organisationId, m.role]).sort()).toEqual([[orgB, "member"], [own.organisationId, "admin"]].sort());
    } finally {
      await db.delete(userOrganisation).where(eq(userOrganisation.organisationId, own.organisationId));
      await db.delete(organisation).where(eq(organisation.organisationId, own.organisationId));
    }
  });

  it("Operations Admin of org A cannot manage org B's members, despite holding the same global permission org B's own admin holds", async () => {
    const authUserA = await getUserWithRolesAndPermissions(userA);
    expect(authUserA.permissions).toContain("org:manage-organisation");

    const reqPayload: TokenPayload = { sub: userA, roles: authUserA.roles, permissions: authUserA.permissions };

    const { res: patchRes, getStatus: patchStatus } = makeRes();
    await handleUpdateMemberRole(
      makeReq(reqPayload, { id: String(orgB), userId: String(userC) }, { role: "admin" }),
      patchRes,
      noopNext,
    );
    expect(patchStatus()).toBe(403);

    const { res: deleteRes, getStatus: deleteStatus } = makeRes();
    await handleRemoveMember(makeReq(reqPayload, { id: String(orgB), userId: String(userC) }), deleteRes, noopNext);
    expect(deleteStatus()).toBe(403);

    const { res: updateRes, getStatus: updateStatus } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgB) }, { name: "Hijacked name" }), updateRes, noopNext);
    expect(updateStatus()).toBe(403);

    // Same isOrgManager gate, same handler family — handleOrganisationLogoUpload
    // checks it before looking at req.file, so the 403 fires without a file.
    const { res: logoRes, getStatus: logoStatus } = makeRes();
    await handleOrganisationLogoUpload(makeReq(reqPayload, { id: String(orgB) }), logoRes, noopNext);
    expect(logoStatus()).toBe(403);
  });

  it("Operations Admin of org A CAN update org A's own details — the positive case the negative case above is contrasted against", async () => {
    const authUserA = await getUserWithRolesAndPermissions(userA);
    const reqPayload: TokenPayload = { sub: userA, roles: authUserA.roles, permissions: authUserA.permissions };

    const { res, getStatus, getBody } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgA) }, { name: `${tag}-orgA-renamed` }), res, noopNext);
    expect(getStatus()).toBeNull(); // no error status set — handler responded via res.json without calling status()
    expect((getBody() as { organisation?: { organisationName?: string } })?.organisation?.organisationName).toBe(
      `${tag}-orgA-renamed`,
    );
  });

  it("a global org:manage-organisation holder who is merely a MEMBER of org B (not org B's admin) cannot self-promote, promote others, remove members, or edit org B's details — closes the cross-org escalation isOrgManager's old OR-fallback allowed", async () => {
    const authUserD = await getUserWithRolesAndPermissions(userD);
    expect(authUserD.permissions).toContain("org:manage-organisation");

    const reqPayload: TokenPayload = { sub: userD, roles: authUserD.roles, permissions: authUserD.permissions };

    // Self-promotion to admin in a foreign org — the persistent-privilege
    // escalation: a global permission must never let someone write a NEW
    // standing per-org admin flag into an org they don't already administer.
    const { res: selfPromoteRes, getStatus: selfPromoteStatus } = makeRes();
    await handleUpdateMemberRole(
      makeReq(reqPayload, { id: String(orgB), userId: String(userD) }, { role: "admin" }),
      selfPromoteRes,
      noopNext,
    );
    expect(selfPromoteStatus()).toBe(403);

    // Promoting someone ELSE to admin in a foreign org.
    const { res: promoteRes, getStatus: promoteStatus } = makeRes();
    await handleUpdateMemberRole(
      makeReq(reqPayload, { id: String(orgB), userId: String(userC) }, { role: "admin" }),
      promoteRes,
      noopNext,
    );
    expect(promoteStatus()).toBe(403);

    const { res: removeRes, getStatus: removeStatus } = makeRes();
    await handleRemoveMember(makeReq(reqPayload, { id: String(orgB), userId: String(userC) }), removeRes, noopNext);
    expect(removeStatus()).toBe(403);

    const { res: updateRes, getStatus: updateStatus } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgB) }, { name: "Hijacked by a mere member" }), updateRes, noopNext);
    expect(updateStatus()).toBe(403);

    // Sanity: userD's OWN org (orgD, where they're the real creator/admin)
    // is unaffected by tightening isOrgManager.
    const { res: ownOrgRes, getStatus: ownOrgStatus, getBody: ownOrgBody } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgD) }, { name: `${tag}-orgD-renamed` }), ownOrgRes, noopNext);
    expect(ownOrgStatus()).toBeNull();
    expect((ownOrgBody() as { organisation?: { organisationName?: string } })?.organisation?.organisationName).toBe(
      `${tag}-orgD-renamed`,
    );
  });

  it("branding fields survive a submit from the org-details form (which never sends them), but an explicit empty string clears them", async () => {
    const authUserA = await getUserWithRolesAndPermissions(userA);
    const reqPayload: TokenPayload = { sub: userA, roles: authUserA.roles, permissions: authUserA.permissions };

    // Organisation Settings form sets a colour.
    const { res: setRes, getBody: setBody } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgA) }, { name: `${tag}-orgA`, colorAccent: "#FF6B35" }), setRes, noopNext);
    expect((setBody() as { organisation: { organisationColorAccent: string | null } }).organisation.organisationColorAccent).toBe("#FF6B35");

    // Org-details form submits name-only — colorAccent is absent from the body, not "".
    const { res: preserveRes, getBody: preserveBody } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgA) }, { name: `${tag}-orgA-v2` }), preserveRes, noopNext);
    expect((preserveBody() as { organisation: { organisationColorAccent: string | null } }).organisation.organisationColorAccent).toBe(
      "#FF6B35",
    );

    // Organisation Settings form explicitly clears it.
    const { res: clearRes, getBody: clearBody } = makeRes();
    await handleUpdateOrganisation(makeReq(reqPayload, { id: String(orgA) }, { name: `${tag}-orgA-v2`, colorAccent: "" }), clearRes, noopNext);
    expect((clearBody() as { organisation: { organisationColorAccent: string | null } }).organisation.organisationColorAccent).toBeNull();
  });

  it("updating own org with an invalid colorAccent is rejected 400 by the Zod schema, not silently coerced or persisted", async () => {
    const authUserA = await getUserWithRolesAndPermissions(userA);
    const reqPayload: TokenPayload = { sub: userA, roles: authUserA.roles, permissions: authUserA.permissions };

    const { res, getStatus, getBody } = makeRes();
    await handleUpdateOrganisation(
      makeReq(reqPayload, { id: String(orgA) }, { name: `${tag}-orgA`, colorAccent: "not-a-hex-color" }),
      res,
      noopNext,
    );
    expect(getStatus()).toBe(400);
    expect(getBody()).toHaveProperty("error");
  });

  it("uploading a logo with no file attached is rejected 400 after the (passing) admin gate — the not-file-missing branch, not the auth branch", async () => {
    const authUserA = await getUserWithRolesAndPermissions(userA);
    const reqPayload: TokenPayload = { sub: userA, roles: authUserA.roles, permissions: authUserA.permissions };

    const { res, getStatus, getBody } = makeRes();
    await handleOrganisationLogoUpload(makeReq(reqPayload, { id: String(orgA) }), res, noopNext);
    expect(getStatus()).toBe(400);
    expect(getBody()).toEqual({ error: "No file provided" });
  });

  it("a plain member of org B (not an org admin, not Operations Admin) cannot manage org B's members", async () => {
    const authUserC = await getUserWithRolesAndPermissions(userC);
    expect(authUserC.permissions).not.toContain("org:manage-organisation");

    const reqPayload: TokenPayload = { sub: userC, roles: authUserC.roles, permissions: authUserC.permissions };
    const { res, getStatus } = makeRes();
    await handleRemoveMember(makeReq(reqPayload, { id: String(orgB), userId: String(userB) }), res, noopNext);
    expect(getStatus()).toBe(403);
  });
});

/**
 * Adversarial review (real gap, confirmed by direct code read): the deleted
 * ORG_ADMIN_PERMISSIONS bridge was recomputed live on every token mint, off
 * current userOrganisation rows — it dropped the instant a user stopped
 * admining anywhere. The role-based Operations Admin grant is a static
 * user_role row; nothing revoked it. Worst case: compliance:manage-rules
 * gates document_expiry_rule, which carries no organisationId at all — a
 * stale grant meant global, platform-wide compliance-rule authorship for a
 * user with zero organisations. Fixed by revokeOperationsAdminRoleIfNoLongerAdmin,
 * called from leaveOrganisation / removeMember / updateMemberRole (demotion).
 */
describe.skipIf(!RUN)("Operations Admin — grant is revoked, not just orphaned (real DB)", () => {
  const tag = `oarv_${Date.now().toString(36)}`;
  let userE: number;
  let userF: number;
  let userG: number;
  let orgE: number;
  let orgESecond: number;
  let orgF: number;
  let orgG: number;
  let coAdminForG: number;
  let opsAdminRoleId: number;

  async function holdsOperationsAdmin(userId: number): Promise<boolean> {
    const rows = await db.select().from(userRole).where(and(eq(userRole.userId, userId), eq(userRole.roleId, opsAdminRoleId)));
    return rows.length > 0;
  }

  beforeAll(async () => {
    [{ id: userE }] = await db.insert(user).values({ userName: "OARV E", userEmail: `${tag}-e@it.test` }).returning({ id: user.userId });
    [{ id: userF }] = await db.insert(user).values({ userName: "OARV F", userEmail: `${tag}-f@it.test` }).returning({ id: user.userId });
    [{ id: userG }] = await db.insert(user).values({ userName: "OARV G", userEmail: `${tag}-g@it.test` }).returning({ id: user.userId });

    const [opsAdmin] = await db.select().from(role).where(eq(role.roleName, "Operations Admin"));
    if (!opsAdmin) throw new Error("Operations Admin role not seeded — run db/seed.ts before this suite.");
    opsAdminRoleId = opsAdmin.roleId;
  });

  afterAll(async () => {
    const orgIds = [orgE, orgESecond, orgF, orgG].filter(Boolean);
    const userIds = [userE, userF, userG, coAdminForG].filter(Boolean);
    if (orgIds.length) {
      await db.delete(userRole).where(and(inArray(userRole.userId, userIds), eq(userRole.roleId, opsAdminRoleId)));
      await db.delete(userOrganisation).where(inArray(userOrganisation.organisationId, orgIds));
      await db.delete(organisation).where(inArray(organisation.organisationId, orgIds));
    }
    await db.delete(user).where(inArray(user.userId, userIds));
  });

  it("leaving your only admin org revokes the Operations Admin grant", async () => {
    const org = await createOrganisation(userE, { name: `${tag}-orgE` });
    orgE = org.organisationId;
    expect(await holdsOperationsAdmin(userE)).toBe(true);

    await leaveOrganisation(userE, orgE);

    expect(await holdsOperationsAdmin(userE)).toBe(false);
  });

  it("leaving one org keeps the grant while still admining another", async () => {
    const first = await createOrganisation(userF, { name: `${tag}-orgF` });
    orgF = first.organisationId;
    const second = await createOrganisation(userF, { name: `${tag}-orgE-second` });
    orgESecond = second.organisationId;
    expect(await holdsOperationsAdmin(userF)).toBe(true);

    await leaveOrganisation(userF, orgF);

    expect(await holdsOperationsAdmin(userF)).toBe(true);
  });

  it("being demoted (Make Member) out of your only admin org revokes the grant", async () => {
    const org = await createOrganisation(userG, { name: `${tag}-orgG` });
    orgG = org.organisationId;
    expect(await holdsOperationsAdmin(userG)).toBe(true);

    const authUserG = await getUserWithRolesAndPermissions(userG);
    const reqPayload: TokenPayload = { sub: userG, roles: authUserG.roles, permissions: authUserG.permissions };
    // updateMemberRole's "last admin" guard blocks demoting the ONLY admin
    // — seed a second admin first via a direct membership row so userG's
    // own demotion is the case under test, not the guard.
    [{ id: coAdminForG }] = await db.insert(user).values({ userName: "OARV G co-admin", userEmail: `${tag}-g2@it.test` }).returning({ id: user.userId });
    await db.insert(userOrganisation).values({ userId: coAdminForG, organisationId: orgG, role: "admin" });

    const { res, getStatus } = makeRes();
    await handleUpdateMemberRole(makeReq(reqPayload, { id: String(orgG), userId: String(userG) }, { role: "member" }), res, noopNext);
    expect(getStatus()).toBeNull();

    expect(await holdsOperationsAdmin(userG)).toBe(false);
  });
});

/** CK-ORG-01 model v1.1 §2 and A05, on synthetic rows. Gated on TENANT_IT=1; run against a throwaway database. */
describe.skipIf(process.env.TENANT_IT !== "1")("current membership (real DB)", () => {
  const tag = `ckmem_${Date.now().toString(36)}`;
  const users: number[] = [];
  const orgs: number[] = [];
  let primary: number, other: number;

  async function actor(rows: Array<[number, string]>, userStatus = "active") {
    const [{ id }] = await db
      .insert(s.user)
      .values({ userName: tag, userEmail: `${tag}-${users.length}@it.test`, userStatus })
      .returning({ id: s.user.userId });
    users.push(id);
    for (const [organisationId, role] of rows) await db.insert(s.userOrganisation).values({ userId: id, organisationId, role });
    return id;
  }
  const denied = { organisationId: null, isOrgAdmin: false, hasLocationAccess: false, locations: [] };

  beforeAll(async () => {
    const owner = await actor([]);
    for (const name of ["primary", "other"]) {
      const [o] = await db.insert(s.organisation).values({ organisationName: `${tag}-${name}`, joinKey: `${tag}-${name}`, createdBy: owner }).returning();
      orgs.push(o.organisationId);
    }
    [primary, other] = orgs;
    await createStoreLocation(primary, { locationName: tag, classification: "hq" }, owner);
  });

  afterAll(async () => {
    await db.update(s.user).set({ selectedLocationId: null }).where(inArray(s.user.userId, users));
    const venues = db.select({ id: s.storeLocation.storeLocationId }).from(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.storageArea).where(inArray(s.storageArea.storeLocationId, venues));
    await db.delete(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.userOrganisation).where(inArray(s.userOrganisation.userId, users));
    await db.delete(s.organisation).where(inArray(s.organisation.organisationId, orgs));
    await db.delete(s.user).where(inArray(s.user.userId, users));
  });

  it("gives an active admin the admin role, also with a duplicate row that agrees", async () => {
    const id = await actor([[primary, "admin"], [primary, "admin"]]);
    expect((await getMembership(id, primary))?.role).toBe("admin");
    expect(await getUserLocationContext(id)).toMatchObject({ organisationId: primary, isOrgAdmin: true, hasLocationAccess: true });
  });

  it("denies conflicting rows without downgrading or falling back, and keeps an unrelated organisation", async () => {
    for (const roles of [["admin", "member"], ["member", "admin"]]) {
      const id = await actor([[primary, roles[0]], [primary, roles[1]], [other, "admin"]]);
      expect(await getMembership(id, primary)).toBeNull();
      expect(await getUserLocationContext(id)).toMatchObject(denied);
      expect((await getMembership(id, other))?.role).toBe("admin");
    }
  });

  /** Run `work` and say whether any statement it sent named a protected organisation or venue column. */
  async function readsProtected(work: () => Promise<unknown>) {
    const sent = vi.spyOn((getDb() as unknown as { $client: { unsafe: (text: string) => unknown } }).$client, "unsafe");
    await work();
    const found = sent.mock.calls.some(([text]) => /"(organisation_email|join_key|location_address_enc|address_line_1)"/.test(text));
    sent.mockRestore();
    return found;
  }

  /** One handler's answer for this user. */
  async function call(handler: typeof handleGetMyOrganisation, userId: number, params = {}, body = {}) {
    let status = 200;
    let sent: any;
    const res = { status: (code: number) => ((status = code), res), json: (value: unknown) => (sent = value) };
    await handler({ user: { sub: userId }, params, body } as unknown as Request, res as unknown as Response, (e) => { throw e; });
    return { status, body: sent };
  }

  it("shows the organisation and venue, and lets a member join it, only on current membership", async () => {
    const [venue] = await db.select().from(s.storeLocation).where(eq(s.storeLocation.organisationId, primary));
    const assigned = () => db.select().from(s.userStoreLocation).where(eq(s.userStoreLocation.storeLocationId, venue.storeLocationId));
    const join = (id: number) => call(handleJoinStoreLocation, id, {}, { storeKey: venue.storeKey });
    const read = (id: number) => call(handleGetStoreLocation, id, { id: venue.storeLocationId });
    const overview = async (id: number) => (await call(handleGetMyOrganisation, id)).body.organisation;

    for (const id of [await actor([[primary, "admin"]], "suspended"), await actor([[primary, "admin"], [primary, "member"]]), await actor([])]) {
      expect(await readsProtected(async () => expect(await overview(id)).toBeNull())).toBe(false);
      expect(await readsProtected(async () => expect((await join(id)).status).toBe(403))).toBe(false);
      // An assignment row written earlier opens nothing either.
      await db.insert(s.userStoreLocation).values({ userId: id, storeLocationId: venue.storeLocationId });
      expect((await read(id)).status).toBe(403);
      expect((await call(handleSwitchLocation, id, {}, { storeLocationId: venue.storeLocationId, moduleKey: tag })).status).toBe(403);
      expect((await call(handleUpdateModulePreference, id, {}, { storeLocationId: venue.storeLocationId, moduleKey: tag })).status).toBe(403);
      const [account] = await db.select({ selected: s.user.selectedLocationId }).from(s.user).where(eq(s.user.userId, id));
      expect(account.selected).toBeNull();
      expect(await db.select().from(s.userLocationPreference).where(eq(s.userLocationPreference.userId, id))).toEqual([]);
      await db.delete(s.userStoreLocation).where(eq(s.userStoreLocation.userId, id));
    }
    expect(await assigned()).toEqual([]);

    const admin = await actor([[primary, "admin"]]);
    expect(await readsProtected(async () => expect((await overview(admin)).organisationId).toBe(primary))).toBe(true);
    expect((await read(admin)).status).toBe(200);
    const member = await actor([[primary, "member"]]);
    expect((await read(member)).status).toBe(403);
    expect(await readsProtected(async () => expect((await join(member)).status).toBe(200))).toBe(true);
    expect((await read(member)).status).toBe(200);
    expect(await assigned()).toHaveLength(1);
    await db.delete(s.userStoreLocation).where(eq(s.userStoreLocation.userId, member));
  });

  it("keeps an orphan first membership as primary, with no fallback to a later organisation", async () => {
    const id = await actor([[2_000_000_000, "admin"], [primary, "admin"]]);
    expect((await call(handleGetMyOrganisation, id)).body.organisation).toBeNull();
    expect(await getUserLocationContext(id)).toMatchObject(denied);
    expect((await getMembership(id, primary))?.role).toBe("admin");
    // An exact target that does not exist gives no membership, no member list and no role change.
    const target = { id: "2000000000", userId: String(id) };
    expect((await call(handleGetMembers, id, target)).status).toBe(404);
    expect((await call(handleUpdateMemberRole, id, target, { role: "member" })).status).toBe(403);
    // The same account still administers its existing second organisation.
    expect((await call(handleGetMembers, id, { id: String(primary) })).status).toBe(200);
  });

  it("reads venue details for an edit only after the admin check", async () => {
    const [venue] = await db.select().from(s.storeLocation).where(eq(s.storeLocation.organisationId, primary));
    const edit = (id: number) => call(handleUpdateStoreLocation, id, { id: venue.storeLocationId }, { colorAccent: "#000000" });
    const member = await actor([[primary, "member"]]);
    expect(await readsProtected(async () => expect((await edit(member)).status).toBe(403))).toBe(false);
    const admin = await actor([[primary, "admin"]]);
    expect(await readsProtected(async () => expect((await edit(admin)).status).toBe(200))).toBe(true);
  });

  it("gives a member only the primary organisation's assigned venues, without reading their addresses", async () => {
    const [own] = await db.select().from(s.storeLocation).where(eq(s.storeLocation.organisationId, primary));
    const foreign = await createStoreLocation(other, { locationName: `${tag}-other` }, users[0]);
    const id = await actor([[primary, "member"]]);
    for (const { storeLocationId } of [own, foreign]) await db.insert(s.userStoreLocation).values({ userId: id, storeLocationId });
    expect(
      await readsProtected(async () =>
        expect((await getUserLocationContext(id)).locations).toMatchObject([{ storeLocationId: own.storeLocationId, locationName: tag }]),
      ),
    ).toBe(false);
    await db.delete(s.userStoreLocation).where(eq(s.userStoreLocation.userId, id));
  });

  it("rotates the join key only after the admin check, refusing a missing organisation the same way", async () => {
    const member = await actor([[primary, "member"]]);
    for (const target of [primary, 2_000_000_000])
      expect(await readsProtected(() => expect(regenerateJoinKey(member, target)).rejects.toThrow(/admin/))).toBe(false);
    expect(await regenerateJoinKey(await actor([[primary, "admin"]]), primary)).toMatch(/^CULINAIRE-/);
  });

  it("denies every account that is not active, on the next decision", async () => {
    for (const userStatus of ["suspended", "cancelled", "deleted"]) {
      const id = await actor([[primary, "admin"]]);
      expect(await getMembership(id, primary)).not.toBeNull();
      await db.update(s.user).set({ userStatus }).where(eq(s.user.userId, id));
      expect(await getMembership(id, primary)).toBeNull();
      expect(await getUserLocationContext(id)).toMatchObject(denied);
    }
  });
});
