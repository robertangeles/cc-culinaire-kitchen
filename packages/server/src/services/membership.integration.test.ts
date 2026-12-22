import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import * as s from "../db/schema.js";
import { getMembership } from "./organisationService.js";
import { getUserLocationContext } from "./locationContextService.js";
import { createStoreLocation } from "./storeLocationService.js";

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
