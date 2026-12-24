/**
 * Vitest globalSetup: make sure the test database has the preferred-supplier
 * trigger. `drizzle-kit push` creates tables only, so a fresh local or CI
 * database has no trigger, and ingredient.preferred_unit_cost is never kept in
 * sync with ingredient_supplier. The order guide suite then fails 1 of 3.
 *
 * The trigger text is copied unchanged from the historical migration
 * (phase-1-catalog-spine.ts, removed in 98168a0). It is idempotent. It runs
 * only for the real-DB suites (TENANT_IT=1), and only against a local database
 * named culinaire_it (CI and scripts/localIntegrationDb.sh). It owns its client
 * and closes it. Test setup only: no production migration.
 */
import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { applyEnvPrefix, isProductionProcess } from "../../src/utils/envShim.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const STATEMENTS = [
  `CREATE OR REPLACE FUNCTION fn_recompute_preferred_supplier_cost(p_ingredient_id UUID)
   RETURNS VOID LANGUAGE plpgsql AS $$
   DECLARE
     v_supplier_id UUID;
     v_unit_cost NUMERIC(10,2);
   BEGIN
     SELECT supplier_id, cost_per_unit INTO v_supplier_id, v_unit_cost
       FROM ingredient_supplier
      WHERE ingredient_id = p_ingredient_id AND preferred_ind = TRUE
      ORDER BY ingredient_supplier_id LIMIT 1;
     UPDATE ingredient
        SET preferred_unit_cost = v_unit_cost,
            preferred_supplier_id = v_supplier_id,
            updated_dttm = now()
      WHERE ingredient_id = p_ingredient_id;
   END;
   $$`,
  `CREATE OR REPLACE FUNCTION trg_ingredient_supplier_preferred_cost()
   RETURNS TRIGGER LANGUAGE plpgsql AS $$
   BEGIN
     IF TG_OP = 'DELETE' THEN
       PERFORM fn_recompute_preferred_supplier_cost(OLD.ingredient_id);
       RETURN OLD;
     ELSE
       PERFORM fn_recompute_preferred_supplier_cost(NEW.ingredient_id);
       IF TG_OP = 'UPDATE' AND OLD.ingredient_id IS DISTINCT FROM NEW.ingredient_id THEN
         PERFORM fn_recompute_preferred_supplier_cost(OLD.ingredient_id);
       END IF;
       RETURN NEW;
     END IF;
   END;
   $$`,
  `DROP TRIGGER IF EXISTS trg_ingredient_supplier_preferred_cost ON ingredient_supplier`,
  `CREATE TRIGGER trg_ingredient_supplier_preferred_cost
   AFTER INSERT OR UPDATE OR DELETE ON ingredient_supplier
   FOR EACH ROW EXECUTE FUNCTION trg_ingredient_supplier_preferred_cost()`,
];

/**
 * DATABASE_URL, or a throw unless it is clearly the isolated test database.
 * Query strings are refused: postgres.js lets `?database=` override the path.
 * The message never carries the URL, which holds a password.
 */
function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? "";
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (
    isProductionProcess() ||
    (process.env.APP_ENV || "dev").toLowerCase() !== "dev" ||
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !LOCAL_HOSTS.has(url.hostname) ||
    url.pathname !== "/culinaire_it" ||
    url.search !== ""
  ) {
    throw new Error(
      "Refusing test trigger setup: TENANT_IT=1 needs APP_ENV=dev and a DATABASE_URL for database culinaire_it on localhost.",
    );
  }
  return raw;
}

export default async function setup(): Promise<void> {
  if (process.env.TENANT_IT !== "1") return;
  config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.env") });
  applyEnvPrefix();
  const client = postgres(testDatabaseUrl(), { max: 1, onnotice: () => {} });
  try {
    for (const stmt of STATEMENTS) await client.unsafe(stmt);
  } finally {
    await client.end();
  }
}
