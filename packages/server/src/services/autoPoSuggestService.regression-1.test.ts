import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { ingredient, organisation, supplier } from "../db/schema.js";
import { disposableTestDbUrl } from "../utils/disposableTestDb.js";
import { getAutoPoSuggestions } from "./autoPoSuggestService.js";

// This suite writes fixtures. It runs only against the throwaway database, and `db` connects
// on first use, so a rejected target is never contacted.
const testDbUrl = process.env.TENANT_IT === "1" ? disposableTestDbUrl(process.env) : null;
if (testDbUrl) process.env.DATABASE_URL = testDbUrl;

/**
 * Regression: ISSUE-002 — auto-PO suggestions leaked every tenant's catalogue.
 * Found by /qa on 2026-08-02
 * Report: .gstack/qa-reports/qa-report-localhost-2026-08-02.md
 *
 * `getAutoPoSuggestions` had no organisation filter. `stock_level` and
 * `location_ingredient` are LEFT JOINs, so another org's ingredient — with no
 * stock row at this location — scored current_qty = 0 and passed the below-par
 * test on its own org-level par. Standing in Almost French Pâtisserie (org 2)
 * the buyer saw Comfort Spoon Co. (org 1) items, their unit costs and preferred
 * suppliers, with the estimated spend total inflated by more than half.
 *
 * Deliberately a real-DB test: the bug was a missing SQL predicate, which a
 * mocked query cannot express, and both orgs must genuinely exist for the
 * assertion to mean anything.
 */

// No stock or location rows are seeded for it, so on-hand counts as zero.
const LOCATION_ID = "60b2ae1c-4a83-4108-a37f-e702b916751c";

// Two synthetic tenants, each with one below-par ingredient and its own supplier.
// A db:push + db:seed database has none, and serial org ids cannot be assumed.
const TAG = `apo_${Date.now().toString(36)}`;
let ORG_ID: number;
let OTHER_ORG_ID: number;
let supplierId: string;
let ingredientId: string;
let otherIngredientId: string;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function seedTenant(tx: Tx, label: string) {
  const [org] = await tx
    .insert(organisation)
    .values({ organisationName: `${TAG}-${label}`, joinKey: `${TAG}-${label}`, createdBy: 0 })
    .returning({ id: organisation.organisationId });
  const [sup] = await tx
    .insert(supplier)
    .values({ organisationId: org.id, supplierName: `${TAG}-supplier` })
    .returning({ id: supplier.supplierId });
  const [ing] = await tx
    .insert(ingredient)
    .values({
      organisationId: org.id,
      ingredientName: `${TAG}-${label}-flour`,
      ingredientCategory: "dry_goods",
      baseUnit: "kg",
      parLevel: "5",
      preferredSupplierId: sup.id,
    })
    .returning({ id: ingredient.ingredientId });
  return { orgId: org.id, supplierId: sup.id, ingredientId: ing.id };
}

describe.runIf(testDbUrl)("getAutoPoSuggestions — tenant isolation (real DB)", () => {
  beforeAll(async () => {
    // One transaction: a failed insert leaves no fixture behind.
    const [mine, theirs] = await db.transaction(async (tx) => [
      await seedTenant(tx, "mine"),
      await seedTenant(tx, "theirs"),
    ]);
    ({ orgId: ORG_ID, supplierId, ingredientId } = mine);
    ({ orgId: OTHER_ORG_ID, ingredientId: otherIngredientId } = theirs);
  });

  afterAll(async () => {
    const orgIds = [ORG_ID, OTHER_ORG_ID].filter(Boolean);
    if (orgIds.length === 0) return;
    await db.delete(ingredient).where(inArray(ingredient.organisationId, orgIds));
    await db.delete(supplier).where(inArray(supplier.organisationId, orgIds));
    await db.delete(organisation).where(inArray(organisation.organisationId, orgIds));
  });

  it("returns ONLY ingredients belonging to the requested organisation", async () => {
    const result = await getAutoPoSuggestions(LOCATION_ID, ORG_ID);
    const names = result.suppliers.flatMap((s) => s.lines.map((l) => l.ingredientName));
    expect(names.length).toBeGreaterThan(0); // guard: a vacuous pass proves nothing
    expect(names).toEqual([`${TAG}-mine-flour`]);

    // Every name returned must exist in THIS org. A name that exists only in
    // another org is the leak.
    // Parameterised IN list — a JS array does not bind to ANY() on this driver.
    const nameList = sql.join(names.map((n) => sql`${n}`), sql`, `);
    const foreign = (await db.execute<{ ingredient_name: string }>(sql`
      SELECT DISTINCT i.ingredient_name
        FROM ingredient i
       WHERE i.organisation_id <> ${ORG_ID}
         AND i.ingredient_name IN (${nameList})
         AND NOT EXISTS (
           SELECT 1 FROM ingredient mine
            WHERE mine.organisation_id = ${ORG_ID}
              AND mine.ingredient_name = i.ingredient_name
         )
    `)) as unknown as Array<{ ingredient_name: string }>;

    expect(
      foreign.map((r) => r.ingredient_name),
      "suggestions contain ingredients from another organisation",
    ).toEqual([]);
  }, 60_000);

  // Asserted by supplier_id, NOT name: both organisations legitimately have a
  // supplier called "PFD Food Services" as separate rows, so a name match is a
  // false positive. Only the id proves which tenant a block belongs to.
  it("does not surface another organisation's suppliers", async () => {
    const result = await getAutoPoSuggestions(LOCATION_ID, ORG_ID);
    const supplierIds = result.suppliers
      .map((s) => s.supplierId)
      .filter((id): id is string => !!id);

    expect(supplierIds).toEqual([supplierId]); // an empty list would prove nothing

    const idList = sql.join(supplierIds.map((id) => sql`${id}::uuid`), sql`, `);
    const foreign = (await db.execute<{ supplier_name: string; organisation_id: number }>(sql`
      SELECT supplier_name, organisation_id FROM supplier
       WHERE supplier_id IN (${idList})
         AND organisation_id <> ${ORG_ID}
    `)) as unknown as Array<{ supplier_name: string; organisation_id: number }>;

    expect(
      foreign.map((r) => `${r.supplier_name} (org ${r.organisation_id})`),
      "suggestions grouped under another organisation's supplier",
    ).toEqual([]);
  }, 60_000);

  it("scopes the estimated spend total to this organisation only", async () => {
    const mine = await getAutoPoSuggestions(LOCATION_ID, ORG_ID);
    const theirs = await getAutoPoSuggestions(LOCATION_ID, OTHER_ORG_ID);

    // Same location, different org → the two result sets must be DISJOINT by
    // ingredient id. Before the fix both calls returned the union of every
    // tenant, so the sets were identical and this overlap was total.
    expect(mine.totalLines).toBeGreaterThan(0);
    expect(theirs.totalLines).toBeGreaterThan(0);

    const mineIds = new Set(
      mine.suppliers.flatMap((s) => s.lines.map((l) => l.ingredientId)),
    );
    expect([...mineIds]).toEqual([ingredientId]);
    expect(theirs.suppliers.flatMap((s) => s.lines.map((l) => l.ingredientId))).toEqual([
      otherIngredientId,
    ]);
    const overlap = theirs.suppliers
      .flatMap((s) => s.lines.map((l) => l.ingredientId))
      .filter((id) => mineIds.has(id));

    expect(overlap, "the same ingredient was suggested to two organisations").toEqual([]);
  }, 60_000);
});
