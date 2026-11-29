/**
 * @module migrations/bootCheck
 *
 * Production start-up gate. `main` deploys on every merge while migrations are applied by hand, so a
 * server version could go live before the migration it reads; it would then fail on first use. The
 * server asks this gate before it listens and exits instead, so the platform keeps the previous release.
 */
import type { Logger } from "pino";
import type { DbOrTx } from "../services/auditService.js";
import { isProductionProcess } from "../utils/envShim.js";
import { pendingMigrations, type Migration } from "./runner.js";

export const MIGRATE_COMMAND = "APP_ENV=prod pnpm --filter @culinaire/server exec tsx src/scripts/migrate.ts";

/**
 * False (after logging which migrations and the command that applies them) when this is a production
 * process and the database lacks a migration in `all`. Always true elsewhere. A database it cannot
 * read passes with a warning: start-up already carries on without the database, and this adds no second way to fail.
 */
export async function migrationsAllowStart(db: DbOrTx, all: Migration[], log: Pick<Logger, "error" | "warn">): Promise<boolean> {
  if (!isProductionProcess()) return true;
  let pending: Migration[];
  try {
    pending = await pendingMigrations(db, all);
  } catch (err) {
    log.warn({ err }, "Pending-migration check could not read the database (non-fatal)");
    return true;
  }
  if (pending.length === 0) return true;
  log.error(
    `Refusing to start: the database is missing ${pending.length === 1 ? "a migration" : `${pending.length} migrations`} ` +
      `this server version needs: ${pending.map((m) => m.id).join(", ")}. Apply them with: ${MIGRATE_COMMAND}`,
  );
  return false;
}
