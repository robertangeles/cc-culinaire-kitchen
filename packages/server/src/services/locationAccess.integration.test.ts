import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEnvPrefix } from "../utils/envShim.js";

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.env") });
applyEnvPrefix();
import { eq, inArray } from "drizzle-orm";
import type { Request, Response } from "express";
import { db } from "../db/index.js";
import {
  organisation, user, userOrganisation, userStoreLocation, storeLocation, ingredient, locationIngredient, stockLevel, consumptionLog, auditLog, menuItem, sale,
  supplier, purchaseOrder, purchaseOrderLine, stockTakeSession, stockTakeCategory, wasteLog, prepSession, prepMenuSelection, ingredientCrossUsage,
  storageArea, ingredientStorageArea, orderGuide, orderGuideItem,
} from "../db/schema.js";
import { recordSale, commitSalesCsv } from "./saleService.js";
import { canAccessLocation, assertLocationAccess } from "./locationContextService.js";
import { handleListLogs, handleLogConsumption } from "../controllers/consumptionLogController.js";
import { handleInitiateTransfer, handleListTransfers } from "../controllers/transferController.js";
import { handleStartSession } from "../controllers/receivingController.js";
import {
  handleGetPODetail, handleListPOs, handleSubmitPO, handleApprovePO, handleRejectPO, handleCancelPO, handleClonePO, handleEmailPOToSupplier, handleDownloadPOPdf,
} from "../controllers/purchaseOrderController.js";
import {
  handleGetSessionDetail, handleGetCountSheets, handleClaimCategory, handleSaveLineItem, handleGetCategoryLines, handleSubmitCategory,
  handleSubmitForReview, handleApproveSession, handleFlagSession,
} from "../controllers/stockTakeController.js";
import { handleCopyActivation } from "../controllers/ingredientController.js";
import { handleUpdateArea, handleDeactivateArea, handleListAreaItems, handleSetAreaItems } from "../controllers/storageAreaController.js";
import { handleUpdateGuide, handleDeleteGuide, handleGetGuideItems, handleSetGuideItems } from "../controllers/orderGuideController.js";
import { handleGetWasteLogs, handleGetWasteSummary } from "../controllers/wasteController.js";
import {
  handleGetTodaySession, handleGetSession, handleGetCrossUsage, handleGetHistory, handleGetSelections, handleGetPreviousSelections,
} from "../controllers/prepController.js";
import { errorHandler } from "../middleware/errorHandler.js";
import type { TokenPayload } from "./authService.js";

/**
 * Location scoping, real DB. A location sent by the client must be one the caller is assigned
 * to (org admins: any location of their organisation; `inventory:hq` holders: oversight of
 * their organisation's locations) — being in the same organisation is not enough.
 *
 * Gated on TENANT_IT=1. Self-cleaning.
 */
const RUN = process.env.TENANT_IT === "1";

const fx = {
  tag: `lac_${Date.now().toString(36)}`,
  chef: 0,
  admin: 0,
  hq: 0,
  outsider: 0,
  orgA: 0,
  orgB: 0,
  a1: "",
  a2: "",
  b1: "",
  ingId: "",
  menuItemAtA2: "",
  supplierId: "",
  /** Purchase orders, stock takes, waste entries and prep sessions, one at each location of org A. */
  po: { a1: "", a2: "" },
  count: { a1: "", a2: "" },
  waste: { a1: "", a2: "" },
  prep: { a1: "", a2: "" },
  area: { a1: "", a2: "" },
  /** `org` is an organisation-wide guide: it belongs to no location. */
  guide: { a1: "", a2: "", org: "" },
};

const today = new Date().toISOString().slice(0, 10);

const principal = (sub: number, permissions: string[] = []): TokenPayload => ({ sub, roles: [], permissions });

function call(handler: (req: Request, res: Response, next: (e?: unknown) => void) => Promise<void>, sub: number, req: object, permissions: string[] = []) {
  return new Promise<{ status: number; body: unknown }>((resolveCall, reject) => {
    let status = 200;
    const res = {
      headersSent: false,
      status(code: number) {
        status = code;
        return this;
      },
      json(body: unknown) {
        resolveCall({ status, body });
        return this;
      },
    } as unknown as Response;
    const next = (e?: unknown) => errorHandler(e as Error, {} as Request, res, () => {});
    // Express 5 sends a rejected handler to the error handler: do the same.
    handler({ user: principal(sub, permissions), body: {}, query: {}, params: {}, ...req } as unknown as Request, res, next).catch(next).catch(reject);
  });
}

describe.skipIf(!RUN)("location scoping (real DB)", () => {
  beforeAll(async () => {
    const mkUser = async (n: string) => {
      const [{ id }] = await db.insert(user).values({ userName: `LAC ${n}`, userEmail: `${fx.tag}-${n}@it.test` }).returning({ id: user.userId });
      return id;
    };
    fx.chef = await mkUser("chef");
    fx.admin = await mkUser("admin");
    fx.hq = await mkUser("hq");
    fx.outsider = await mkUser("outsider");
    for (const key of ["orgA", "orgB"] as const) {
      [{ id: fx[key] }] = await db
        .insert(organisation)
        .values({ organisationName: `${fx.tag}-${key}`, joinKey: `${fx.tag}-${key}`.slice(0, 25), createdBy: fx.admin })
        .returning({ id: organisation.organisationId });
    }
    await db.insert(userOrganisation).values([
      { userId: fx.chef, organisationId: fx.orgA, role: "member" },
      { userId: fx.admin, organisationId: fx.orgA, role: "admin" },
      { userId: fx.hq, organisationId: fx.orgA, role: "member" },
      { userId: fx.outsider, organisationId: fx.orgB, role: "admin" },
    ]);
    for (const [key, orgId] of [["a1", fx.orgA], ["a2", fx.orgA], ["b1", fx.orgB]] as const) {
      [{ id: fx[key] }] = await db
        .insert(storeLocation)
        .values({ organisationId: orgId, locationName: `${fx.tag}-${key}`, classification: "branch", storeKey: `${fx.tag}-${key}`.slice(0, 25), createdBy: fx.admin, inventoryActive: true })
        .returning({ id: storeLocation.storeLocationId });
    }
    await db.insert(userStoreLocation).values({ userId: fx.chef, storeLocationId: fx.a1 });
    [{ id: fx.ingId }] = await db
      .insert(ingredient)
      .values({ organisationId: fx.orgA, ingredientName: `${fx.tag}-flour`, ingredientCategory: "dry_goods", itemType: "KITCHEN_INGREDIENT", baseUnit: "kg" })
      .returning({ id: ingredient.ingredientId });
    // A dish the chef owns, but which belongs to a location they are not assigned to.
    [{ id: fx.menuItemAtA2 }] = await db
      .insert(menuItem)
      .values({ userId: fx.chef, organisationId: fx.orgA, storeLocationId: fx.a2, name: `${fx.tag}-dish`, category: "mains", sellingPrice: "10", servings: 1 })
      .returning({ id: menuItem.menuItemId });
    for (const locId of [fx.a1, fx.a2]) {
      await db.insert(locationIngredient).values({ ingredientId: fx.ingId, storeLocationId: locId, activeInd: true, weightedAverageCost: "2" });
      await db.insert(stockLevel).values({ storeLocationId: locId, ingredientId: fx.ingId, currentQty: "10" });
    }
    [{ id: fx.supplierId }] = await db
      .insert(supplier)
      .values({ organisationId: fx.orgA, supplierName: `${fx.tag}-supplier` })
      .returning({ id: supplier.supplierId });
    for (const key of ["a1", "a2"] as const) {
      const storeLocationId = fx[key];
      [{ id: fx.po[key] }] = await db
        .insert(purchaseOrder)
        .values({ organisationId: fx.orgA, storeLocationId, supplierId: fx.supplierId, poNumber: `${fx.tag}-${key}`, createdByUserId: fx.admin })
        .returning({ id: purchaseOrder.poId });
      await db.insert(purchaseOrderLine).values({ poId: fx.po[key], ingredientId: fx.ingId, orderedQty: "1", orderedUnit: "kg", unitCost: "2" });
      [{ id: fx.count[key] }] = await db
        .insert(stockTakeSession)
        .values({ organisationId: fx.orgA, storeLocationId, openedByUserId: fx.admin })
        .returning({ id: stockTakeSession.sessionId });
      await db.insert(stockTakeCategory).values({ sessionId: fx.count[key], categoryName: "dry_goods" });
      // Entries a colleague (the admin) logged at each location: the chef's team view may show A1's only.
      [{ id: fx.waste[key] }] = await db
        .insert(wasteLog)
        .values({ userId: fx.admin, organisationId: fx.orgA, storeLocationId, ingredientName: `${fx.tag}-flour`, quantity: "1", unit: "kg", estimatedCost: "2" })
        .returning({ id: wasteLog.wasteLogId });
      [{ id: fx.prep[key] }] = await db
        .insert(prepSession)
        .values({ userId: fx.admin, organisationId: fx.orgA, storeLocationId, prepDate: today })
        .returning({ id: prepSession.prepSessionId });
      await db.insert(prepMenuSelection).values({ prepSessionId: fx.prep[key], dishName: `${fx.tag}-dish`, expectedPortions: 4 });
      await db.insert(ingredientCrossUsage).values({ userId: fx.admin, prepSessionId: fx.prep[key], ingredientName: `${fx.tag}-flour`, dishCount: 2, totalQuantity: "1", unit: "kg", dishNames: ["a", "b"] });
      [{ id: fx.area[key] }] = await db
        .insert(storageArea)
        .values({ organisationId: fx.orgA, storeLocationId, areaName: `${fx.tag}-shelf` })
        .returning({ id: storageArea.storageAreaId });
      await db.insert(ingredientStorageArea).values({ ingredientId: fx.ingId, storageAreaId: fx.area[key] });
    }
    for (const key of ["a1", "a2", "org"] as const) {
      [{ id: fx.guide[key] }] = await db
        .insert(orderGuide)
        .values({ organisationId: fx.orgA, storeLocationId: key === "org" ? null : fx[key], supplierId: fx.supplierId, name: `${fx.tag}-${key}`, createdByUserId: fx.admin })
        .returning({ id: orderGuide.orderGuideId });
      await db.insert(orderGuideItem).values({ orderGuideId: fx.guide[key], ingredientId: fx.ingId, defaultOrderQty: "1" });
    }
  });

  afterAll(async () => {
    const prepIds = (await db.select({ id: prepSession.prepSessionId }).from(prepSession).where(eq(prepSession.organisationId, fx.orgA))).map((r) => r.id);
    if (prepIds.length) {
      await db.delete(ingredientCrossUsage).where(inArray(ingredientCrossUsage.prepSessionId, prepIds));
      await db.delete(prepMenuSelection).where(inArray(prepMenuSelection.prepSessionId, prepIds));
      await db.delete(prepSession).where(inArray(prepSession.prepSessionId, prepIds));
    }
    await db.delete(wasteLog).where(eq(wasteLog.organisationId, fx.orgA));
    const countIds = (await db.select({ id: stockTakeSession.sessionId }).from(stockTakeSession).where(eq(stockTakeSession.organisationId, fx.orgA))).map((r) => r.id);
    if (countIds.length) {
      await db.delete(stockTakeCategory).where(inArray(stockTakeCategory.sessionId, countIds));
      await db.delete(stockTakeSession).where(inArray(stockTakeSession.sessionId, countIds));
    }
    const poIds = (await db.select({ id: purchaseOrder.poId }).from(purchaseOrder).where(eq(purchaseOrder.organisationId, fx.orgA))).map((r) => r.id);
    if (poIds.length) {
      await db.delete(purchaseOrderLine).where(inArray(purchaseOrderLine.poId, poIds));
      await db.delete(purchaseOrder).where(inArray(purchaseOrder.poId, poIds));
    }
    const guideIds = (await db.select({ id: orderGuide.orderGuideId }).from(orderGuide).where(eq(orderGuide.organisationId, fx.orgA))).map((r) => r.id);
    if (guideIds.length) {
      await db.delete(orderGuideItem).where(inArray(orderGuideItem.orderGuideId, guideIds));
      await db.delete(orderGuide).where(inArray(orderGuide.orderGuideId, guideIds));
    }
    const areaIds = (await db.select({ id: storageArea.storageAreaId }).from(storageArea).where(eq(storageArea.organisationId, fx.orgA))).map((r) => r.id);
    if (areaIds.length) {
      await db.delete(ingredientStorageArea).where(inArray(ingredientStorageArea.storageAreaId, areaIds));
      await db.delete(storageArea).where(inArray(storageArea.storageAreaId, areaIds));
    }
    await db.delete(supplier).where(eq(supplier.organisationId, fx.orgA));
    await db.delete(sale).where(eq(sale.menuItemId, fx.menuItemAtA2));
    await db.delete(menuItem).where(eq(menuItem.menuItemId, fx.menuItemAtA2));
    await db.delete(consumptionLog).where(eq(consumptionLog.ingredientId, fx.ingId));
    await db.delete(stockLevel).where(eq(stockLevel.ingredientId, fx.ingId));
    await db.delete(locationIngredient).where(eq(locationIngredient.ingredientId, fx.ingId));
    await db.delete(ingredient).where(eq(ingredient.ingredientId, fx.ingId));
    await db.delete(userStoreLocation).where(eq(userStoreLocation.userId, fx.chef));
    await db.delete(storeLocation).where(inArray(storeLocation.storeLocationId, [fx.a1, fx.a2, fx.b1]));
    for (const orgId of [fx.orgA, fx.orgB]) {
      await db.delete(auditLog).where(eq(auditLog.organisationId, orgId));
      await db.delete(userOrganisation).where(eq(userOrganisation.organisationId, orgId));
      await db.delete(organisation).where(eq(organisation.organisationId, orgId));
    }
    await db.delete(user).where(inArray(user.userId, [fx.chef, fx.admin, fx.hq, fx.outsider]));
  });

  describe("canAccessLocation", () => {
    it("lets staff use a location they are assigned to", async () => {
      expect(await canAccessLocation(principal(fx.chef), fx.a1)).toBe(true);
    });

    it("refuses a location of the same organisation the staff member is not assigned to", async () => {
      expect(await canAccessLocation(principal(fx.chef), fx.a2)).toBe(false);
    });

    it("refuses a location of another organisation", async () => {
      expect(await canAccessLocation(principal(fx.chef), fx.b1)).toBe(false);
    });

    it("lets an organisation admin use every location of the organisation, and none of another", async () => {
      expect(await canAccessLocation(principal(fx.admin), fx.a1)).toBe(true);
      expect(await canAccessLocation(principal(fx.admin), fx.a2)).toBe(true);
      expect(await canAccessLocation(principal(fx.admin), fx.b1)).toBe(false);
    });

    it("lets an inventory:hq holder oversee the organisation's locations, but not another organisation's", async () => {
      expect(await canAccessLocation(principal(fx.hq, ["inventory:hq"]), fx.a2)).toBe(true);
      expect(await canAccessLocation(principal(fx.hq, ["inventory:hq"]), fx.b1)).toBe(false);
      expect(await canAccessLocation(principal(fx.hq), fx.a2)).toBe(false);
    });

    it("answers 403 LOCATION_NOT_ALLOWED when asserted", async () => {
      await expect(assertLocationAccess(principal(fx.chef), fx.a2)).rejects.toMatchObject({ statusCode: 403, code: "LOCATION_NOT_ALLOWED" });
    });
  });

  describe("controllers that take a location from the client", () => {
    it("consumption log: refuses to list another assigned-location's log", async () => {
      const out = await call(handleListLogs, fx.chef, { query: { storeLocationId: fx.a2 } });
      expect(out.status).toBe(403);
      expect(out.body).toMatchObject({ code: "LOCATION_NOT_ALLOWED" });
    });

    it("consumption log: refuses to write at a location the user is not assigned to", async () => {
      const out = await call(handleLogConsumption, fx.chef, {
        body: { ingredientId: fx.ingId, quantity: 1, unit: "kg", reason: "spoilage", storeLocationId: fx.a2 },
      });
      expect(out.status).toBe(403);
      const rows = await db.select().from(consumptionLog).where(eq(consumptionLog.ingredientId, fx.ingId));
      expect(rows).toEqual([]);
    });

    it("consumption log: lists the user's own assigned location", async () => {
      const out = await call(handleListLogs, fx.chef, { query: { storeLocationId: fx.a1 } });
      expect(out.status).toBe(200);
    });

    it("transfers: refuses to start a transfer out of a location the user is not assigned to", async () => {
      const out = await call(handleInitiateTransfer, fx.chef, {
        body: { fromLocationId: fx.a2, toLocationId: fx.a1, lines: [{ ingredientId: fx.ingId, sentQty: 1, sentUnit: "kg" }] },
      });
      expect(out.status).toBe(403);
    });

    it("transfers: refuses to list the transfers of a location the user is not assigned to", async () => {
      const out = await call(handleListTransfers, fx.chef, { query: { storeLocationId: fx.a2 } });
      expect(out.status).toBe(403);
    });

    it("receiving: refuses to start a session at a location the user is not assigned to", async () => {
      const out = await call(handleStartSession, fx.chef, {
        body: { poId: "00000000-0000-4000-8000-000000000000", storeLocationId: fx.a2 },
      });
      expect(out.status).toBe(403);
    });
  });

  describe("sales", () => {
    const locationOf = async (saleId: string) => (await db.select({ loc: sale.storeLocationId }).from(sale).where(eq(sale.saleId, saleId)))[0].loc;

    it("records a sale that names no location at the chef's own location, not the menu item's", async () => {
      const res = await recordSale(fx.orgA, fx.chef, { menuItemId: fx.menuItemAtA2, qtySold: 1, actor: principal(fx.chef) });
      expect(await locationOf(res.saleId)).toBe(fx.a1);
    });

    it("falls back to the menu item's location only for a caller who may use it, and asks for a location otherwise", async () => {
      // fx.hq is assigned nowhere, so has no selected location.
      await expect(
        recordSale(fx.orgA, fx.hq, { menuItemId: fx.menuItemAtA2, qtySold: 1, actor: principal(fx.hq) }),
      ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });
      const res = await recordSale(fx.orgA, fx.hq, { menuItemId: fx.menuItemAtA2, qtySold: 1, actor: principal(fx.hq, ["inventory:hq"]) });
      expect(await locationOf(res.saleId)).toBe(fx.a2);
    });

    it("refuses an explicit location the chef is not assigned to", async () => {
      await expect(
        recordSale(fx.orgA, fx.chef, { menuItemId: fx.menuItemAtA2, qtySold: 1, locationId: fx.a2, actor: principal(fx.chef) }),
      ).rejects.toMatchObject({ code: "LOCATION_NOT_ALLOWED" });
    });

    it("a CSV row follows the same rule: recorded at the chef's location, failed for a caller with none", async () => {
      const none = await commitSalesCsv(fx.orgA, fx.hq, [{ rowIndex: 1, name: `${fx.tag}-dish`, qtySold: 1 }], principal(fx.hq));
      expect(none.succeeded).toEqual([]);
      expect(none.failed).toEqual([{ rowIndex: 1, reason: "Choose a location for this sale" }]);
      const res = await commitSalesCsv(fx.orgA, fx.chef, [{ rowIndex: 1, name: `${fx.tag}-dish`, qtySold: 1 }], principal(fx.chef));
      expect(res.failed).toEqual([]);
      expect(await locationOf(res.succeeded[0].saleId)).toBe(fx.a1);
    });
  });

  describe("records addressed by id belong to their location", () => {
    const BUYER = ["inventory:count", "inventory:manage", "inventory:cost", "purchasing:draft", "purchasing:submit", "purchasing:approve"];
    const COUNTER = ["inventory:count", "inventory:manage"];
    const poStatus = async (poId: string) => (await db.select({ s: purchaseOrder.status }).from(purchaseOrder).where(eq(purchaseOrder.poId, poId)))[0].s;

    it("purchase orders: refuses every action on an order of a location the user is not assigned to", async () => {
      const id = { params: { id: fx.po.a2 } };
      const attempts = [
        call(handleGetPODetail, fx.chef, id, BUYER),
        call(handleSubmitPO, fx.chef, id, BUYER),
        call(handleApprovePO, fx.chef, id, BUYER),
        call(handleRejectPO, fx.chef, { ...id, body: { reason: "no" } }, BUYER),
        call(handleCancelPO, fx.chef, id, BUYER),
        call(handleClonePO, fx.chef, { ...id, body: { storeLocationId: fx.a1 } }, BUYER),
        call(handleEmailPOToSupplier, fx.chef, id, BUYER),
        call(handleDownloadPOPdf, fx.chef, id, BUYER),
      ];
      for (const out of await Promise.all(attempts)) {
        expect(out).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      }
      expect(await poStatus(fx.po.a2)).toBe("DRAFT");
      expect(await db.select().from(purchaseOrder).where(eq(purchaseOrder.organisationId, fx.orgA))).toHaveLength(2);
    });

    it("purchase orders: a list with no location lists only the user's locations; an admin's lists every location", async () => {
      const ids = (out: { body: unknown }) => (out.body as Array<{ poId: string }>).map((p) => p.poId);
      const chef = await call(handleListPOs, fx.chef, {}, BUYER);
      expect(ids(chef)).toContain(fx.po.a1);
      expect(ids(chef)).not.toContain(fx.po.a2);
      const admin = await call(handleListPOs, fx.admin, {}, BUYER);
      expect(ids(admin)).toEqual(expect.arrayContaining([fx.po.a1, fx.po.a2]));
    });

    it("purchase orders: still work at the user's own location, and at every location for an admin", async () => {
      expect((await call(handleGetPODetail, fx.chef, { params: { id: fx.po.a1 } }, BUYER)).status).toBe(200);
      expect((await call(handleClonePO, fx.chef, { params: { id: fx.po.a1 }, body: { storeLocationId: fx.a1 } }, BUYER)).status).toBe(201);
      expect((await call(handleCancelPO, fx.chef, { params: { id: fx.po.a1 } }, BUYER)).status).toBe(200);
      expect((await call(handleGetPODetail, fx.admin, { params: { id: fx.po.a2 } }, BUYER)).status).toBe(200);
      expect((await call(handleCancelPO, fx.admin, { params: { id: fx.po.a2 } }, BUYER)).status).toBe(200);
      expect(await poStatus(fx.po.a2)).toBe("CANCELLED");
    });

    it("stock takes: refuses every session route for a session at a location the user is not assigned to", async () => {
      const id = { params: { id: fx.count.a2, cat: "dry_goods" } };
      const attempts = [
        call(handleGetSessionDetail, fx.chef, id, COUNTER),
        call(handleGetCountSheets, fx.chef, id, COUNTER),
        call(handleClaimCategory, fx.chef, id, COUNTER),
        call(handleSaveLineItem, fx.chef, { ...id, body: { ingredientId: fx.ingId, rawQty: 1, countedUnit: "kg" } }, COUNTER),
        call(handleGetCategoryLines, fx.chef, id, COUNTER),
        call(handleSubmitCategory, fx.chef, id, COUNTER),
        call(handleSubmitForReview, fx.chef, id, COUNTER),
        call(handleApproveSession, fx.chef, id, COUNTER),
        call(handleFlagSession, fx.chef, { ...id, body: { flaggedCategories: ["dry_goods"], reason: "recount" } }, COUNTER),
      ];
      for (const out of await Promise.all(attempts)) {
        expect(out).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      }
      const [cat] = await db.select().from(stockTakeCategory).where(eq(stockTakeCategory.sessionId, fx.count.a2));
      expect(cat.categoryStatus).toBe("NOT_STARTED");
    });

    it("stock takes: still work at the user's own location, and at every location for an admin", async () => {
      expect((await call(handleGetSessionDetail, fx.chef, { params: { id: fx.count.a1 } }, COUNTER)).status).toBe(200);
      expect((await call(handleClaimCategory, fx.chef, { params: { id: fx.count.a1, cat: "dry_goods" } }, COUNTER)).status).toBe(200);
      expect((await call(handleGetSessionDetail, fx.admin, { params: { id: fx.count.a2 } }, COUNTER)).status).toBe(200);
    });

    it("copy activation: refuses a source location the user is not assigned to; an admin may copy from it", async () => {
      const req = { params: { locId: fx.a1 }, body: { sourceLocationId: fx.a2 } };
      expect(await call(handleCopyActivation, fx.chef, req, COUNTER)).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      expect((await call(handleCopyActivation, fx.admin, req, COUNTER)).status).toBe(200);
    });

    const areaRow = async (id: string) => (await db.select().from(storageArea).where(eq(storageArea.storageAreaId, id)))[0];
    const areaItemCount = async (id: string) => (await db.select().from(ingredientStorageArea).where(eq(ingredientStorageArea.storageAreaId, id))).length;
    const guideRow = async (id: string) => (await db.select().from(orderGuide).where(eq(orderGuide.orderGuideId, id)))[0];
    const guideItemCount = async (id: string) => (await db.select().from(orderGuideItem).where(eq(orderGuideItem.orderGuideId, id))).length;

    it("storage areas: refuses every route for an area of a location the user is not assigned to", async () => {
      const id = { params: { areaId: fx.area.a2 } };
      const attempts = [
        call(handleUpdateArea, fx.chef, { ...id, body: { areaName: "renamed" } }, COUNTER),
        call(handleDeactivateArea, fx.chef, id, COUNTER),
        call(handleListAreaItems, fx.chef, id, COUNTER),
        call(handleSetAreaItems, fx.chef, { ...id, body: { items: [] } }, COUNTER),
      ];
      for (const out of await Promise.all(attempts)) {
        expect(out).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      }
      expect(await areaRow(fx.area.a2)).toMatchObject({ areaName: `${fx.tag}-shelf`, activeInd: true });
      expect(await areaItemCount(fx.area.a2)).toBe(1);
    });

    it("storage areas: still work at the user's own location, and at every location for an admin", async () => {
      expect((await call(handleListAreaItems, fx.chef, { params: { areaId: fx.area.a1 } }, COUNTER)).body).toHaveLength(1);
      expect((await call(handleUpdateArea, fx.chef, { params: { areaId: fx.area.a1 }, body: { sortOrder: 3 } }, COUNTER)).status).toBe(200);
      expect((await call(handleListAreaItems, fx.admin, { params: { areaId: fx.area.a2 } }, COUNTER)).body).toHaveLength(1);
      expect((await call(handleUpdateArea, fx.admin, { params: { areaId: fx.area.a2 }, body: { sortOrder: 4 } }, COUNTER)).status).toBe(200);
      expect((await call(handleSetAreaItems, fx.admin, { params: { areaId: fx.area.a2 }, body: { items: [{ ingredientId: fx.ingId }] } }, COUNTER)).status).toBe(200);
      expect((await call(handleDeactivateArea, fx.admin, { params: { areaId: fx.area.a2 } }, COUNTER)).status).toBe(200);
      expect(await areaRow(fx.area.a2)).toMatchObject({ sortOrder: 4, activeInd: false });
    });

    it("order guides: refuses every route for a guide of a location the user is not assigned to", async () => {
      const id = { params: { guideId: fx.guide.a2 } };
      const attempts = [
        call(handleUpdateGuide, fx.chef, { ...id, body: { name: "renamed" } }, BUYER),
        call(handleDeleteGuide, fx.chef, id, BUYER),
        // Asking for the guide's lines at the user's own location does not open another location's guide.
        call(handleGetGuideItems, fx.chef, { ...id, query: { locationId: fx.a1 } }, BUYER),
        call(handleSetGuideItems, fx.chef, { ...id, body: { items: [] } }, BUYER),
      ];
      for (const out of await Promise.all(attempts)) {
        expect(out).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      }
      expect(await guideRow(fx.guide.a2)).toMatchObject({ name: `${fx.tag}-a2`, activeInd: true });
      expect(await guideItemCount(fx.guide.a2)).toBe(1);
    });

    it("order guides: still work at the user's own location and for an organisation-wide guide, and at every location for an admin", async () => {
      expect((await call(handleGetGuideItems, fx.chef, { params: { guideId: fx.guide.a1 }, query: { locationId: fx.a1 } }, BUYER)).body).toHaveLength(1);
      expect((await call(handleUpdateGuide, fx.chef, { params: { guideId: fx.guide.a1 }, body: { sortOrder: 2 } }, BUYER)).status).toBe(200);
      expect((await call(handleGetGuideItems, fx.chef, { params: { guideId: fx.guide.org }, query: { locationId: fx.a1 } }, BUYER)).body).toHaveLength(1);
      expect((await call(handleUpdateGuide, fx.chef, { params: { guideId: fx.guide.org }, body: { sortOrder: 2 } }, BUYER)).status).toBe(200);
      expect((await call(handleGetGuideItems, fx.admin, { params: { guideId: fx.guide.a2 }, query: { locationId: fx.a2 } }, BUYER)).body).toHaveLength(1);
      expect((await call(handleUpdateGuide, fx.admin, { params: { guideId: fx.guide.a2 }, body: { sortOrder: 5 } }, BUYER)).status).toBe(200);
      expect((await call(handleSetGuideItems, fx.admin, { params: { guideId: fx.guide.a2 }, body: { items: [] } }, BUYER)).status).toBe(200);
      expect((await call(handleDeleteGuide, fx.admin, { params: { guideId: fx.guide.a2 } }, BUYER)).status).toBe(200);
      expect(await guideItemCount(fx.guide.a2)).toBe(0);
    });

    it("unknown ids keep their old answer", async () => {
      const unknown = "00000000-0000-4000-8000-000000000000";
      expect((await call(handleListAreaItems, fx.chef, { params: { areaId: unknown } }, COUNTER)).status).toBe(404);
      expect((await call(handleDeleteGuide, fx.chef, { params: { guideId: unknown } }, BUYER)).status).toBe(404);
    });
  });

  describe("team views show colleagues' records at the user's own locations only", () => {
    const WASTE = ["waste:read", "waste:log"];
    const PREP = ["prep:read", "prep:manage"];

    it("waste: the team list and summary leave out entries at another location; an admin's include them", async () => {
      const ids = (out: { body: unknown }) => (out.body as { data: Array<{ wasteLogId: string }> }).data.map((w) => w.wasteLogId);
      const chef = await call(handleGetWasteLogs, fx.chef, { query: { teamView: "true" } }, WASTE);
      expect(ids(chef)).toEqual([fx.waste.a1]);
      const admin = await call(handleGetWasteLogs, fx.admin, { query: { teamView: "true" } }, WASTE);
      expect(ids(admin)).toEqual(expect.arrayContaining([fx.waste.a1, fx.waste.a2]));

      const range = { startDate: today, endDate: today, teamView: "true" };
      const entries = (out: { body: unknown }) => (out.body as { totalEntries: number }).totalEntries;
      expect(entries(await call(handleGetWasteSummary, fx.chef, { query: range }, WASTE))).toBe(1);
      expect(entries(await call(handleGetWasteSummary, fx.admin, { query: range }, WASTE))).toBe(2);
    });

    it("prep: the team view leaves out sessions at another location; an admin's include them", async () => {
      const team = { teamView: "true" };
      const historyIds = (out: { body: unknown }) => (out.body as Array<{ prepSessionId: string }>).map((p) => p.prepSessionId);
      const chef = await call(handleGetHistory, fx.chef, { query: team }, PREP);
      expect(historyIds(chef)).toEqual([fx.prep.a1]);
      expect(historyIds(await call(handleGetHistory, fx.admin, { query: team }, PREP))).toEqual(expect.arrayContaining([fx.prep.a1, fx.prep.a2]));

      expect((await call(handleGetSession, fx.chef, { params: { id: fx.prep.a2 }, query: team }, PREP)).status).toBe(404);
      expect((await call(handleGetSession, fx.chef, { params: { id: fx.prep.a1 }, query: team }, PREP)).status).toBe(200);
      expect((await call(handleGetSession, fx.admin, { params: { id: fx.prep.a2 }, query: team }, PREP)).status).toBe(200);

      expect(await call(handleGetSelections, fx.chef, { params: { id: fx.prep.a2 }, query: team }, PREP)).toMatchObject({ body: [] });
      expect((await call(handleGetSelections, fx.chef, { params: { id: fx.prep.a1 }, query: team }, PREP)).body).toHaveLength(1);

      expect(await call(handleGetCrossUsage, fx.chef, { params: { sessionId: fx.prep.a2 }, query: team }, PREP)).toMatchObject({ body: [] });
      expect((await call(handleGetCrossUsage, fx.chef, { params: { sessionId: fx.prep.a1 }, query: team }, PREP)).body).toHaveLength(1);

      const todayAtA2 = await call(handleGetTodaySession, fx.chef, { query: { ...team, storeLocationId: fx.a2 } }, PREP);
      expect(todayAtA2).toMatchObject({ status: 403, body: { code: "LOCATION_NOT_ALLOWED" } });
      const todayAnywhere = await call(handleGetTodaySession, fx.chef, { query: team }, PREP);
      expect(todayAnywhere.body).toMatchObject({ session: { prepSessionId: fx.prep.a1 } });

      const previous = await call(handleGetPreviousSelections, fx.chef, { query: team }, PREP);
      expect(previous.body).toMatchObject([{ prepSessionId: fx.prep.a1 }]);
    });
  });
});
