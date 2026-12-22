import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import * as s from "../db/schema.js";
import { authenticate, hasPermission } from "../middleware/auth.js";
import { generateTokens, getUserWithRolesAndPermissions, refreshAccessToken } from "./authService.js";
import { createOrganisation, getMembership } from "./organisationService.js";
import { accessibleLocationIds, getUserLocationContext } from "./locationContextService.js";
import { createStoreLocation, assignStaffToLocation } from "./storeLocationService.js";
import { handleCreateStoreLocation } from "../controllers/storeLocationController.js";
import { approveRequest } from "./catalogRequestService.js";
import { withApprovalRights } from "./purchaseOrderService.js";
import { notifyHQAdmins } from "./notificationService.js";

vi.mock("./emailService.js", async (orig) => ({ ...(await orig<object>()), sendDirectEmail: vi.fn(async () => ({ sent: false })) }));

/** CK-ORG-01 model v1.1 §4, on synthetic rows. Gated on TENANT_IT=1; run against a throwaway database. */
const SCOPED = ["purchasing:submit", "purchasing:approve", "inventory:hq"];

describe.skipIf(process.env.TENANT_IT !== "1")("CK-ORG-01 scoped authority (real DB)", () => {
  const tag = `ckorg_${Date.now().toString(36)}`;
  const users: number[] = [];
  const orgs: number[] = [];
  const customRoles: number[] = [];
  let orgA: number, orgC: number, a1: string, a2: string, c1: string;

  async function makeRole(name: string, key: string) {
    const [r] = await db.insert(s.role).values({ roleName: `${tag}-${name}` }).returning();
    const [p] = await db.select().from(s.permission).where(eq(s.permission.permissionKey, key));
    await db.insert(s.rolePermission).values({ roleId: r.roleId, permissionId: p.permissionId });
    customRoles.push(r.roleId);
    return r.roleName;
  }
  async function grant(userId: number, roleName: string) {
    const [r] = await db.select().from(s.role).where(eq(s.role.roleName, roleName));
    await db.insert(s.userRole).values({ userId, roleId: r.roleId });
  }
  /** A member of A assigned to A1 unless `inA` says otherwise. */
  async function actor(roles: string[] = [], inA: "member" | "admin" | null = "member") {
    const [{ id }] = await db.insert(s.user).values({ userName: tag, userEmail: `${tag}-${users.length}@it.test` }).returning({ id: s.user.userId });
    users.push(id);
    for (const name of roles) await grant(id, name);
    if (inA) {
      await db.insert(s.userOrganisation).values({ userId: id, organisationId: orgA, role: inA });
      await assignStaffToLocation(a1, id, id);
    }
    return id;
  }
  async function create(userId: number) {
    const org = await createOrganisation(userId, { name: `${tag}-B${orgs.length}` });
    orgs.push(org.organisationId);
    return org.organisationId;
  }
  async function decide(accessToken: string) {
    const req = { headers: { authorization: `Bearer ${accessToken}` } } as unknown as Request;
    await authenticate(req, {} as Response, (err?: unknown) => expect(err).toBeUndefined());
    const u = req.user!;
    return { can: SCOPED.filter((key) => hasPermission(u, key)), venues: (await accessibleLocationIds(u)).sort() };
  }
  /** A pre-fix access token: every scoped key, whatever the rows say now. */
  const stale = async (userId: number, roles: string[] = []) => (await generateTokens({ userId, roles, permissions: SCOPED } as never)).accessToken;
  /** The same answer from a fresh (or post-create re-minted), a refreshed and a still-valid older session. */
  async function decisions(userId: number) {
    const fresh = await generateTokens(await getUserWithRolesAndPermissions(userId));
    const answer = await decide(fresh.accessToken);
    expect(await decide((await refreshAccessToken(fresh.refreshToken)).accessToken)).toEqual(answer);
    expect(await decide(await stale(userId))).toEqual(answer);
    return answer;
  }
  const rows = async (userId: number) => ({
    roles: (await db.select({ id: s.userRole.roleId }).from(s.userRole).where(eq(s.userRole.userId, userId))).map((r) => r.id),
    inA: await db.select().from(s.userOrganisation).where(and(eq(s.userOrganisation.userId, userId), eq(s.userOrganisation.organisationId, orgA))),
  });
  /** Creating B changes no decision, account role or membership of A. */
  async function createsNothingInA(userId: number, expected: { can: string[]; venues: string[] }) {
    expect(await decisions(userId)).toEqual(expected);
    const before = await rows(userId);
    const orgB = await create(userId);
    expect(await decisions(userId)).toEqual(expected);
    expect(await rows(userId)).toEqual(before);
    expect((await getMembership(userId, orgB))?.role).toBe("admin");
    return orgB;
  }
  async function addVenue(userId: number, organisationId: number) {
    let status = 0;
    let venue = "";
    const res = { status: (code: number) => ((status = code), res), json: (body: { storeLocation?: { storeLocationId: string } }) => (venue = body.storeLocation?.storeLocationId ?? "") };
    await handleCreateStoreLocation({ user: { sub: userId }, body: { organisationId, locationName: tag, classification: "branch" } } as unknown as Request, res as unknown as Response, (e) => { throw e; });
    return { status, venue };
  }

  beforeAll(async () => {
    const owner = await actor([], null);
    for (const name of ["A", "C"]) {
      const [o] = await db.insert(s.organisation).values({ organisationName: `${tag}-${name}`, joinKey: `${tag}-${name}`, createdBy: owner }).returning();
      orgs.push(o.organisationId);
    }
    [orgA, orgC] = orgs;
    a1 = (await createStoreLocation(orgA, { locationName: "A1", classification: "hq" }, owner)).storeLocationId;
    a2 = (await createStoreLocation(orgA, { locationName: "A2", classification: "branch" }, owner)).storeLocationId;
    c1 = (await createStoreLocation(orgC, { locationName: "C1", classification: "hq" }, owner)).storeLocationId;
  });

  afterAll(async () => {
    await db.delete(s.notification).where(inArray(s.notification.organisationId, orgs));
    await db.delete(s.pendingCatalogRequest).where(inArray(s.pendingCatalogRequest.organisationId, orgs));
    await db.delete(s.refreshToken).where(inArray(s.refreshToken.userId, users));
    await db.delete(s.userRole).where(inArray(s.userRole.userId, users));
    await db.delete(s.userStoreLocation).where(inArray(s.userStoreLocation.userId, users));
    await db.update(s.user).set({ selectedLocationId: null }).where(inArray(s.user.userId, users));
    const venues = db.select({ id: s.storeLocation.storeLocationId }).from(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.storageArea).where(inArray(s.storageArea.storeLocationId, venues));
    await db.delete(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.userOrganisation).where(inArray(s.userOrganisation.organisationId, orgs));
    await db.delete(s.organisation).where(inArray(s.organisation.organisationId, orgs));
    await db.delete(s.user).where(inArray(s.user.userId, users));
    await db.delete(s.rolePermission).where(inArray(s.rolePermission.roleId, customRoles));
    await db.delete(s.role).where(inArray(s.role.roleId, customRoles));
  });

  it("A01, A09: an ordinary member keeps exactly A1 and gains no action or account role", async () => {
    await createsNothingInA(await actor(), { can: [], venues: [a1] });
  });

  it("A02a, A09: a Paid Subscriber keeps submit at A1 until the role is removed", async () => {
    const id = await actor(["Paid Subscriber"]);
    await createsNothingInA(id, { can: ["purchasing:submit"], venues: [a1] });
    const old = await stale(id);
    await db.delete(s.userRole).where(eq(s.userRole.userId, id));
    expect((await decide(old)).can).toEqual([]);
  });

  it("A02b: a platform Administrator keeps A-wide actions until removed, with nothing in B or C", async () => {
    const id = await actor(["Administrator"]);
    const orgB = await createsNothingInA(id, { can: SCOPED, venues: [a1, a2].sort() });
    await addVenue(id, orgB);
    expect((await decide(await stale(id, ["Administrator"]))).venues).toEqual([a1, a2].sort());
    const old = await stale(id, ["Administrator"]);
    await db.delete(s.userRole).where(eq(s.userRole.userId, id));
    expect(await decide(old)).toEqual({ can: [], venues: [a1] });
  });

  it("A02c, A04: custom and historical Operations Admin links prove no grant", async () => {
    const custom = await actor([await makeRole("approver", "purchasing:approve"), await makeRole("hq", "inventory:hq")]);
    expect(await decisions(custom)).toEqual({ can: [], venues: [a1] });
    const legacy = await actor(["Operations Admin"]);
    await createsNothingInA(legacy, { can: [], venues: [a1] });
    await grant(legacy, "Paid Subscriber");
    expect((await decisions(legacy)).can).toEqual(["purchasing:submit"]);
    // A conflicting second membership row never confers admin.
    await db.insert(s.userOrganisation).values({ userId: legacy, organisationId: orgA, role: "admin" });
    expect((await getUserLocationContext(legacy)).isOrgAdmin).toBe(false);
    expect((await getMembership(legacy, orgA))?.role).toBe("member");
  });

  it("A03, A06: a first-time creator manages B and adds its venue at once, until demoted", async () => {
    const id = await actor([], null);
    const orgB = await create(id);
    expect((await getUserWithRolesAndPermissions(id)).permissions).toEqual(["org:manage-organisation"]);
    expect(await decisions(id)).toEqual({ can: [], venues: [] });
    const { status, venue } = await addVenue(id, orgB);
    expect(status).toBe(201);
    expect(await decisions(id)).toEqual({ can: [], venues: [venue] });
    expect((await addVenue(id, orgA)).status).toBe(403);
    await db.update(s.userOrganisation).set({ role: "member" }).where(eq(s.userOrganisation.userId, id));
    expect((await addVenue(id, orgB)).status).toBe(403);
    expect((await getUserWithRolesAndPermissions(id)).permissions).toEqual([]);
  });

  it("A05: a missing account and a foreign venue are denied", async () => {
    expect((await decide((await generateTokens({ userId: await actor([], null), roles: ["Administrator"], permissions: SCOPED } as never)).accessToken)).can).toEqual([]);
    const id = await actor(["Administrator"]);
    const [request] = await db.insert(s.pendingCatalogRequest).values({ organisationId: orgA, storeLocationId: c1, requestedByUserId: id, itemName: tag }).returning();
    await expect(approveRequest(request.requestId, orgA, id)).rejects.toThrow("Request not found");
  });

  // A07 (order states, reasons, email prerequisites) stays with the purchasing and catalogue suites.
  it("A08: only an Administrator is asked to approve, and an unproven approver blocks self-approval", async () => {
    await db.update(s.user).set({ userStatus: "suspended" }).where(inArray(s.user.userId, users));
    const author = await actor(["Administrator"]);
    const order = [{ poId: randomUUID(), status: "PENDING_APPROVAL", createdByUserId: author }];
    expect((await withApprovalRights(order, orgA, author))[0].canApprove).toBe(true);
    const unproven = await actor(["Operations Admin"]);
    expect((await withApprovalRights(order, orgA, author))[0].canApprove).toBe(false);
    await notifyHQAdmins(orgA, "APPROVAL_REQUIRED", {}, "purchase_order", order[0].poId, "s", "b");
    const told = await db.select({ id: s.notification.recipientUserId }).from(s.notification).where(eq(s.notification.organisationId, orgA));
    expect([...new Set(told.map((n) => n.id))]).toEqual([author]);
    expect(told.some((n) => n.id === unproven)).toBe(false);
  });

  it("A10: a local A admin keeps venue coverage only, with or without a revoked grant and stale claims", async () => {
    for (const roles of [[], ["Operations Admin"]]) {
      const id = await actor(roles, "admin");
      await db.delete(s.userRole).where(eq(s.userRole.userId, id));
      await createsNothingInA(id, { can: [], venues: [a1, a2].sort() });
    }
  });
});
