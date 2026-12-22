import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import * as s from "../db/schema.js";
import { createStoreLocation } from "./storeLocationService.js";
import { listPendingRequests, approveRequest, rejectRequest } from "./catalogRequestService.js";
import { getPendingReviewSessions, getApprovedSessions, getOrgDashboardSummary } from "./stockTakeSessionService.js";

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
    await expect(approveRequest(requests.foreign, orgA, userId)).rejects.toThrow("Request not found");
    await expect(rejectRequest(requests.foreign, orgA, userId, "no")).rejects.toThrow("Request not found");
    const [row] = await db.select().from(s.pendingCatalogRequest).where(eq(s.pendingCatalogRequest.requestId, requests.foreign));
    expect(row.status).toBe("PENDING");
    expect(await db.select().from(s.ingredient).where(eq(s.ingredient.organisationId, orgA))).toEqual([]);
    expect((await rejectRequest(requests.own, orgA, userId, "no")).status).toBe("REJECTED");
  });
});
