import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEnvPrefix } from "./utils/envShim.js";

// Load .env before the first query. Every other real-DB suite in this repo does
// this; these four did not, so they threw "DATABASE_URL environment variable is
// required" anywhere DATABASE_URL was not already exported — i.e. everywhere
// except the dedicated CI Postgres job. The result was 63 tests, including the
// entire tenant-isolation boundary suite, that no developer could run before
// pushing. Safe in CI too: dotenv never overrides an already-set variable, and
// applyEnvPrefix copies the same value CI already provides.
//
// `db` is a lazy proxy that connects on first use, not on import, so running
// this after the import statements is early enough.
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });
applyEnvPrefix();
import { and, eq, inArray } from "drizzle-orm";
import { db, getDb } from "./db/index.js";
import * as s from "./db/schema.js";
import { createStoreLocation } from "./services/storeLocationService.js";
import { listPendingRequests, approveRequest, rejectRequest } from "./services/catalogRequestService.js";
import { getPendingReviewSessions, getApprovedSessions, getOrgDashboardSummary } from "./services/stockTakeSessionService.js";
import {
  organisation,
  user,
  userOrganisation,
  ingredient,
  supplier,
  storeLocation,
  menuItem,
  sale,
  conversation,
  message,
  wasteLog,
} from "./db/schema.js";
import {
  listIngredients,
  getIngredient,
  getSupplierInOrg,
  createIngredient,
  createSupplier,
} from "./services/ingredientService.js";
import { getMenuItem, getMenuItems, updateMenuItem, deleteMenuItem } from "./services/menuIntelligenceService.js";
import { recordSale, voidSale } from "./services/saleService.js";
import { saveMessages } from "./services/conversationService.js";
import { getLocationInOrg } from "./services/locationContextService.js";
import { getUserOrgContext } from "./services/orgContextService.js";
import { deleteWasteLog, editWasteLog } from "./services/wasteService.js";

/**
 * Real-database tenant-isolation boundary suite.
 *
 * Unlike the mocked unit tests, this seeds TWO organisations + TWO users into a
 * live Postgres and asserts the isolation guarantee directly on the real service
 * queries: a caller from org/user B can never read org/user A's data, and a
 * cross-owner write is refused. Proves the fixes from the 2026-07 tenant-
 * isolation remediation against an actual database — the layer the mocked suite
 * cannot exercise.
 *
 * Gated on TENANT_IT=1 so it is skipped by the DB-less main CI job and run only
 * by the dedicated Postgres integration job (and locally against a dev DB).
 * Self-cleaning: afterAll deletes exactly the rows it seeded, so it is safe to
 * run against a shared database.
 */
const RUN = process.env.TENANT_IT === "1";

describe.skipIf(!RUN)("tenant isolation — real DB", () => {
  const tag = `tenantit_${Date.now()}`;
  let userA: number;
  let userB: number;
  let orgA: number;
  let orgB: number;
  let ingA: string;
  let supA: string;
  let locA: string;
  let menuA: number;
  const convA = `${tag}-conv`;

  beforeAll(async () => {
    [{ userId: userA }] = await db
      .insert(user)
      .values({ userName: "IT A", userEmail: `${tag}-a@it.test` })
      .returning({ userId: user.userId });
    [{ userId: userB }] = await db
      .insert(user)
      .values({ userName: "IT B", userEmail: `${tag}-b@it.test` })
      .returning({ userId: user.userId });

    [{ id: orgA }] = await db
      .insert(organisation)
      .values({ organisationName: `${tag}-A`, joinKey: `${tag}-ka`, createdBy: userA })
      .returning({ id: organisation.organisationId });
    [{ id: orgB }] = await db
      .insert(organisation)
      .values({ organisationName: `${tag}-B`, joinKey: `${tag}-kb`, createdBy: userB })
      .returning({ id: organisation.organisationId });

    await db.insert(userOrganisation).values([
      { userId: userA, organisationId: orgA, role: "admin" },
      { userId: userB, organisationId: orgB, role: "admin" },
    ]);

    ingA = (await createIngredient(orgA, {
      ingredientName: `${tag}-ing`,
      ingredientCategory: "produce",
      baseUnit: "kg",
    })).ingredientId;
    supA = (await createSupplier(orgA, { supplierName: `${tag}-sup` })).supplierId;

    [{ id: locA }] = await db
      .insert(storeLocation)
      .values({ organisationId: orgA, locationName: `${tag}-loc`, storeKey: `${tag}-sk`, createdBy: userA })
      .returning({ id: storeLocation.storeLocationId });

    [{ id: menuA }] = await db
      .insert(menuItem)
      .values({ userId: userA, name: `${tag}-menu`, category: "mains", sellingPrice: "10.00" })
      .returning({ id: menuItem.menuItemId });

    await db
      .insert(conversation)
      .values({ conversationId: convA, conversationTitle: `${tag}-c`, userId: userA });
  });

  afterAll(async () => {
    // Children first (FK-safe), then parents. Only the rows this suite created.
    await db.delete(message).where(eq(message.conversationId, convA));
    await db.delete(conversation).where(eq(conversation.conversationId, convA));
    if (menuA) await db.delete(menuItem).where(eq(menuItem.menuItemId, menuA));
    if (locA) await db.delete(storeLocation).where(eq(storeLocation.storeLocationId, locA));
    if (supA) await db.delete(supplier).where(eq(supplier.supplierId, supA));
    if (ingA) await db.delete(ingredient).where(eq(ingredient.ingredientId, ingA));
    if (orgA && orgB) {
      await db.delete(userOrganisation).where(inArray(userOrganisation.organisationId, [orgA, orgB]));
      await db.delete(organisation).where(inArray(organisation.organisationId, [orgA, orgB]));
    }
    if (userA && userB) await db.delete(user).where(inArray(user.userId, [userA, userB]));
  });

  it("listIngredients scopes to the caller's org", async () => {
    const bRows = (await listIngredients(orgB)) as Array<{ ingredientId: string }>;
    expect(bRows.some((r) => r.ingredientId === ingA)).toBe(false); // org B cannot see org A's ingredient
    const aRows = (await listIngredients(orgA)) as Array<{ ingredientId: string }>;
    expect(aRows.some((r) => r.ingredientId === ingA)).toBe(true); // org A sees its own
  });

  it("getIngredient is org-scoped", async () => {
    expect(await getIngredient(ingA, orgB)).toBeNull();
    expect(await getIngredient(ingA, orgA)).not.toBeNull();
  });

  it("getSupplierInOrg is org-scoped", async () => {
    expect(await getSupplierInOrg(supA, orgB)).toBeNull();
    expect(await getSupplierInOrg(supA, orgA)).not.toBeNull();
  });

  it("getLocationInOrg is org-scoped", async () => {
    expect(await getLocationInOrg(locA, orgB)).toBe(false);
    expect(await getLocationInOrg(locA, orgA)).toBe(true);
  });

  // `menuA` above has no organisation (a row an older server wrote), so it only proves the creator-only fallback.
  // This item carries organisation_id, which is the path every new item takes.
  it("an item that belongs to organisation A cannot be read, changed, sold or voided from organisation B, member or admin", async () => {
    const [item] = await db
      .insert(menuItem)
      .values({ userId: userA, organisationId: orgA, name: `${tag}-org-menu`, category: "mains", sellingPrice: "10.00" })
      .returning({ id: menuItem.menuItemId });
    let saleId: string | undefined;
    try {
      const scopeA = { userId: userA, organisationId: orgA, isOrgAdmin: true };
      const made = await recordSale(orgA, userA, { menuItemId: item.id, qtySold: 1, locationId: locA });
      saleId = made.saleId;

      for (const isOrgAdmin of [false, true]) {
        const scopeB = { userId: userB, organisationId: orgB, isOrgAdmin };
        expect(await getMenuItem(item.id, scopeB)).toBeNull();
        expect((await getMenuItems(scopeB)).map((i) => i.menuItemId)).not.toContain(item.id);
        await expect(updateMenuItem(item.id, scopeB, { name: "hijacked" })).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
        await expect(deleteMenuItem(item.id, scopeB)).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
        await expect(recordSale(orgB, userB, { menuItemId: item.id, qtySold: 1, locationId: locA })).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
        await expect(voidSale(scopeB as typeof scopeB & { organisationId: number }, saleId, { sub: userB, roles: [], permissions: [] })).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      }

      // Nothing moved, and organisation A itself still reads and changes it.
      const [row] = await db.select({ name: menuItem.name, sold: menuItem.unitsSold }).from(menuItem).where(eq(menuItem.menuItemId, item.id));
      expect(row).toEqual({ name: `${tag}-org-menu`, sold: 1 });
      const [saleRow] = await db.select({ voidedAt: sale.voidedAt }).from(sale).where(eq(sale.saleId, saleId));
      expect(saleRow.voidedAt).toBeNull();
      expect(await getMenuItem(item.id, scopeA)).not.toBeNull();
      await updateMenuItem(item.id, scopeA, { name: `${tag}-org-menu-2` });
      expect((await getMenuItem(item.id, scopeA))?.name).toBe(`${tag}-org-menu-2`);
    } finally {
      if (saleId) await db.delete(sale).where(eq(sale.saleId, saleId));
      await db.delete(menuItem).where(eq(menuItem.menuItemId, item.id));
    }
  });

  it("getMenuItem is organisation-scoped (another organisation's admin cannot see it)", async () => {
    expect(await getMenuItem(menuA, { userId: userB, organisationId: orgB, isOrgAdmin: true })).toBeNull();
    expect(await getMenuItem(menuA, { userId: userA, organisationId: orgA, isOrgAdmin: true })).not.toBeNull();
  });

  // A user acts in their earliest organisation, as getUserLocationContext decides, and is an admin only there.
  // The waste controller passes getUserOrgContext to deleteWasteLog and editWasteLog, so these run the same pair.
  it("an admin of one organisation cannot edit or delete waste entries of another organisation they are only a member of", async () => {
    const newUser = async (name: string) =>
      (await db.insert(user).values({ userName: name, userEmail: `${tag}-${name}@it.test` }).returning({ id: user.userId }))[0].id;
    const memberB = await newUser("mb");
    const memberA = await newUser("ma");
    const memberBAdminA = await newUser("mbaa");
    const users = [memberB, memberA, memberBAdminA];
    await db.insert(userOrganisation).values({ userId: memberB, organisationId: orgB, role: "member" });
    await db.insert(userOrganisation).values({ userId: memberA, organisationId: orgA, role: "member" });
    // userA is admin of orgA first, then joins orgB as a plain member.
    await db.insert(userOrganisation).values({ userId: userA, organisationId: orgB, role: "member" });
    // memberBAdminA joins orgB as a plain member first, then becomes admin of orgA.
    await db.insert(userOrganisation).values({ userId: memberBAdminA, organisationId: orgB, role: "member" });
    await db.insert(userOrganisation).values({ userId: memberBAdminA, organisationId: orgA, role: "admin" });

    const entry = async (userId: number, organisationId: number) =>
      (await db.insert(wasteLog).values({ userId, organisationId, ingredientName: `${tag}-waste`, quantity: "1", unit: "kg" }).returning({ id: wasteLog.wasteLogId }))[0].id;
    const notesOf = async (id: string) => (await db.select({ notes: wasteLog.notes }).from(wasteLog).where(eq(wasteLog.wasteLogId, id)))[0]?.notes;
    const asCaller = async (userId: number) => ({ userId, ctx: await getUserOrgContext(userId) });
    try {
      const wasteB = await entry(memberB, orgB);
      const wasteA = await entry(memberA, orgA);

      // Admin of orgA, member of orgB: admin of orgA only, and orgB's people are not in its member ids.
      const adminA = await asCaller(userA);
      expect(adminA.ctx).toMatchObject({ isOrgAdmin: true, primaryOrgId: orgA });
      expect(adminA.ctx.orgMemberUserIds).not.toContain(memberB);
      expect(await editWasteLog(wasteB, adminA.userId, { notes: "hijacked" }, adminA.ctx)).toBeNull();
      await expect(deleteWasteLog(wasteB, adminA.userId, adminA.ctx)).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });

      // Member of orgB first, admin of orgA later: acts in orgB as a plain member, so neither organisation's entries.
      const laterAdmin = await asCaller(memberBAdminA);
      expect(laterAdmin.ctx).toMatchObject({ isOrgAdmin: false, primaryOrgId: orgB });
      for (const id of [wasteB, wasteA]) {
        expect(await editWasteLog(id, laterAdmin.userId, { notes: "hijacked" }, laterAdmin.ctx)).toBeNull();
        await expect(deleteWasteLog(id, laterAdmin.userId, laterAdmin.ctx)).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });
      }
      expect(await notesOf(wasteB)).toBeNull();
      expect(await notesOf(wasteA)).toBeNull();

      // The real admin of the organisation they act in still edits and deletes its members' entries.
      expect((await editWasteLog(wasteA, adminA.userId, { notes: "by admin A" }, adminA.ctx))?.notes).toBe("by admin A");
      const adminB = await asCaller(userB);
      expect(adminB.ctx).toMatchObject({ isOrgAdmin: true, primaryOrgId: orgB });
      expect((await editWasteLog(wasteB, adminB.userId, { notes: "by admin B" }, adminB.ctx))?.notes).toBe("by admin B");
      await deleteWasteLog(wasteA, adminA.userId, adminA.ctx);
      expect(await notesOf(wasteA)).toBeUndefined();

      // A single-organisation member still edits and deletes their own entry.
      const member = await asCaller(memberB);
      expect(member.ctx).toMatchObject({ isOrgAdmin: false, primaryOrgId: orgB });
      expect((await editWasteLog(wasteB, member.userId, { notes: "mine" }, member.ctx))?.notes).toBe("mine");
      await deleteWasteLog(wasteB, member.userId, member.ctx);
      expect(await notesOf(wasteB)).toBeUndefined();
    } finally {
      await db.delete(wasteLog).where(inArray(wasteLog.userId, users));
      await db.delete(userOrganisation).where(inArray(userOrganisation.userId, users));
      await db.delete(userOrganisation).where(and(eq(userOrganisation.userId, userA), eq(userOrganisation.organisationId, orgB)));
      await db.delete(user).where(inArray(user.userId, users));
    }
  });

  it("saveMessages refuses a cross-owner write and inserts nothing", async () => {
    const msg = [{ messageId: `${tag}-m`, messageRole: "user", messageBody: "x", messageSequence: 0 }];
    expect(await saveMessages(convA, { userId: userB }, msg)).toBe(false);
    const rows = await db
      .select({ id: message.messageId })
      .from(message)
      .where(eq(message.conversationId, convA));
    expect(rows.length).toBe(0); // nothing was written on the cross-owner attempt
    expect(await saveMessages(convA, { userId: userA }, [])).toEqual([]); // owner allowed
  });
});

/** CK-ORG-01 model v1.1 §2 and A05: a record counts only when its venue belongs to its organisation. Synthetic rows. */
describe.skipIf(process.env.TENANT_IT !== "1")("record and venue agreement (real DB)", () => {
  const tag = `ckvenue_${Date.now().toString(36)}`;
  const orgs: number[] = [];
  let userId: number, orgA: number, own: string, foreign: string;
  const requests: Record<string, string> = {};

  beforeAll(async () => {
    [{ userId }] = await db.insert(s.user).values({ userName: tag, userEmail: `${tag}@it.test` }).returning({ userId: s.user.userId });
    const venues: string[] = [];
    for (const name of ["A", "C"]) {
      const [o] = await db.insert(s.organisation).values({ organisationName: `${tag}-${name}`, joinKey: `${tag}-${name}`, createdBy: userId }).returning();
      orgs.push(o.organisationId);
      venues.push((await createStoreLocation(o.organisationId, { locationName: name, classification: "hq" }, userId)).storeLocationId);
    }
    [orgA] = orgs;
    [own, foreign] = venues;
    for (const [key, storeLocationId] of [["own", own], ["foreign", foreign]]) {
      const [r] = await db.insert(s.pendingCatalogRequest).values({ organisationId: orgA, storeLocationId, requestedByUserId: userId, itemName: `${tag}-${key}` }).returning();
      requests[key] = r.requestId;
      for (const sessionStatus of ["PENDING_REVIEW", "APPROVED"]) {
        await db.insert(s.stockTakeSession).values({ organisationId: orgA, storeLocationId, openedByUserId: userId, sessionStatus, closedDttm: new Date() });
      }
    }
    // A session owned by C at A's venue says nothing about A's venue.
    await db.insert(s.stockTakeSession).values({ organisationId: orgs[1], storeLocationId: own, openedByUserId: userId, sessionStatus: "APPROVED", closedDttm: new Date(Date.now() + 86_400_000) });
  });

  afterAll(async () => {
    await db.delete(s.stockTakeSession).where(inArray(s.stockTakeSession.organisationId, orgs));
    await db.delete(s.pendingCatalogRequest).where(inArray(s.pendingCatalogRequest.organisationId, orgs));
    const venues = db.select({ id: s.storeLocation.storeLocationId }).from(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.storageArea).where(inArray(s.storageArea.storeLocationId, venues));
    await db.delete(s.storeLocation).where(inArray(s.storeLocation.organisationId, orgs));
    await db.delete(s.organisation).where(inArray(s.organisation.organisationId, orgs));
    await db.delete(s.user).where(eq(s.user.userId, userId));
  });

  it("omits a foreign venue from the review lists and keeps the organisation's own", async () => {
    expect((await listPendingRequests(orgA)).map((r) => r.requestId)).toEqual([requests.own]);
    for (const list of [getPendingReviewSessions, getApprovedSessions]) {
      expect((await list(orgA)).map((r) => r.storeLocationId)).toEqual([own]);
    }
  });

  it("dates the HQ dashboard's last count from the organisation's own sessions", async () => {
    const [venue] = await getOrgDashboardSummary(orgA, { withValue: false });
    expect(venue.lastCountDttm!.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("refuses to approve or reject a request at a foreign venue, with no write", async () => {
    const sent = vi.spyOn((getDb() as unknown as { $client: { unsafe: (text: string) => unknown } }).$client, "unsafe");
    await expect(approveRequest(requests.foreign, orgA, userId)).rejects.toThrow("Request not found");
    await expect(rejectRequest(requests.foreign, orgA, userId, "no")).rejects.toThrow("Request not found");
    // A denied request is never read: every read of its personal fields also requires the venue to agree.
    const reads = sent.mock.calls.map(([text]) => text).filter((text) => text.includes('"review_notes"'));
    sent.mockRestore();
    expect(reads).toHaveLength(2);
    for (const text of reads) expect(text).toContain('inner join "store_location"');
    const [row] = await db.select().from(s.pendingCatalogRequest).where(eq(s.pendingCatalogRequest.requestId, requests.foreign));
    expect(row.status).toBe("PENDING");
    expect(await db.select().from(s.ingredient).where(eq(s.ingredient.organisationId, orgA))).toEqual([]);
    expect((await rejectRequest(requests.own, orgA, userId, "no")).status).toBe("REJECTED");
  });
});
