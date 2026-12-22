/**
 * @module db/databaseError
 *
 * Drizzle 0.45 wraps a failed query in an error whose message holds the SQL and every bound value. This
 * replaces it at the one method all queries pass through, so no log or response can receive them.
 * Importing this module installs the replacement.
 */
import { PgPreparedQuery } from "drizzle-orm/pg-core";

const SAFE_CODE = /^[A-Z0-9_]{2,40}$/;
const SAFE_NAME = /^[A-Za-z0-9_]{1,63}$/;

/** Allowlisted fields of a driver error, direct or one `cause` deep. All come from the same object. */
export function databaseFields(err: unknown): { code?: string; constraint_name?: string; table_name?: string } {
  const name = (v: unknown) => (typeof v === "string" && SAFE_NAME.test(v) ? v : undefined);
  for (const e of [err, (err as { cause?: unknown } | null)?.cause] as Array<Record<string, unknown> | null | undefined>) {
    const code = e?.code;
    if (typeof code !== "string" || !SAFE_CODE.test(code)) continue;
    return { code, constraint_name: name(e?.constraint_name), table_name: name(e?.table_name) };
  }
  return {};
}

/** True for a unique violation (23505) of exactly this index, direct or wrapped. */
export function isUniqueViolation(err: unknown, index: string): boolean {
  const { code, constraint_name } = databaseFields(err);
  return code === "23505" && constraint_name === index;
}

/**
 * The only database fields a log may carry, taken from an error this module built. Any other error can
 * put private text in `code`, `constraint_name` or `table_name`.
 */
export function databaseLogFields(err: unknown): ReturnType<typeof databaseFields> {
  const own = [err, (err as { cause?: unknown } | null)?.cause].find((e) => e instanceof DatabaseError);
  const fields = databaseFields(own);
  return fields.code && /^[0-9A-Z]{5}$/.test(fields.code) ? fields : {};
}

export class DatabaseError extends Error {
  declare code?: string;
  declare constraint_name?: string;
  declare table_name?: string;

  constructor(err: unknown) {
    const fields = databaseFields(err);
    // Some handlers match on "unique" or a constraint name in the message. Both are schema words.
    const kind = fields.code === "23505" ? "unique violation" : "query failed";
    super(["Database", kind, fields.constraint_name].filter(Boolean).join(" "));
    this.name = "DatabaseError";
    Object.assign(this, fields);
    this.stack = `${this.name}: ${this.message}`;
  }
}

type Run = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const prepared = PgPreparedQuery.prototype as unknown as { queryWithCache?: Run };
const original = prepared.queryWithCache;
// Stop at startup if a Drizzle upgrade moves the method. Carrying on would put SQL back into the logs.
if (!original) throw new Error("drizzle-orm: PgPreparedQuery.queryWithCache is missing");
prepared.queryWithCache = async function (...args) {
  try {
    return await original.apply(this, args);
  } catch (err) {
    throw new DatabaseError(err);
  }
};
