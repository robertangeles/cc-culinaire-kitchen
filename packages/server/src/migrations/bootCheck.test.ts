import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { DbOrTx } from "../services/auditService.js";
import type { Migration } from "./runner.js";
import { MIGRATE_COMMAND, migrationsAllowStart } from "./bootCheck.js";

const ALL: Migration[] = ["0001_a", "0002_b", "0003_c"].map((id) => ({ id, description: id, statements: [] }));

/** A database whose ledger holds `applied`, answering the two reads `appliedMigrationIds` makes. */
function ledgerDb(applied: string[]) {
  const execute = vi
    .fn()
    .mockResolvedValueOnce([{ present: true }])
    .mockResolvedValueOnce(applied.map((migration_id) => ({ migration_id })));
  return { db: { execute } as unknown as DbOrTx, execute };
}

const saved = { NODE_ENV: process.env.NODE_ENV, APP_ENV: process.env.APP_ENV };
let log: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };

beforeEach(() => {
  process.env.NODE_ENV = "production";
  delete process.env.APP_ENV;
  log = { error: vi.fn(), warn: vi.fn() };
});

afterEach(() => {
  if (saved.NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = saved.NODE_ENV;
  if (saved.APP_ENV === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = saved.APP_ENV;
});

describe("migrationsAllowStart", () => {
  it("starts when every migration is applied", async () => {
    const { db } = ledgerDb(["0001_a", "0002_b", "0003_c"]);
    expect(await migrationsAllowStart(db, ALL, log)).toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("refuses when one migration is pending, naming it and the command", async () => {
    const { db } = ledgerDb(["0001_a", "0002_b"]);
    expect(await migrationsAllowStart(db, ALL, log)).toBe(false);
    expect(log.error).toHaveBeenCalledTimes(1);
    const message = log.error.mock.calls[0][0] as string;
    expect(message).toContain("missing a migration");
    expect(message).toContain("0003_c");
    expect(message).not.toContain("0002_b");
    expect(message).toContain(MIGRATE_COMMAND);
  });

  it("refuses when several are pending, naming each", async () => {
    const { db } = ledgerDb(["0001_a"]);
    expect(await migrationsAllowStart(db, ALL, log)).toBe(false);
    const message = log.error.mock.calls[0][0] as string;
    expect(message).toContain("missing 2 migrations");
    expect(message).toContain("0002_b, 0003_c");
  });

  it("refuses when the ledger table does not exist", async () => {
    const execute = vi.fn().mockResolvedValueOnce([{ present: false }]);
    expect(await migrationsAllowStart({ execute } as unknown as DbOrTx, ALL, log)).toBe(false);
    expect(log.error.mock.calls[0][0]).toContain("0001_a, 0002_b, 0003_c");
  });

  it("is also on for APP_ENV=prod", async () => {
    delete process.env.NODE_ENV;
    process.env.APP_ENV = "prod";
    const { db } = ledgerDb([]);
    expect(await migrationsAllowStart(db, ALL, log)).toBe(false);
  });

  it("does not touch the database outside production", async () => {
    delete process.env.NODE_ENV;
    process.env.APP_ENV = "dev";
    const { db, execute } = ledgerDb([]);
    expect(await migrationsAllowStart(db, ALL, log)).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it("starts with a warning when the database cannot be read, as start-up does today", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"));
    expect(await migrationsAllowStart({ execute } as unknown as DbOrTx, ALL, log)).toBe(true);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });
});
