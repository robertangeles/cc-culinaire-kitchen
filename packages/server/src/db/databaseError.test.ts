import { describe, it, expect, vi } from "vitest";
import { inspect } from "node:util";
import type { Request, Response } from "express";

/** Every part of a failed query that can carry user data is marked. None may reach a log or a response. */
const MARK = "MARK_291_private";
const sink = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("pino", async () => {
  const real = await vi.importActual<typeof import("pino")>("pino");
  const make = ({ transport: _t, ...rest }: { transport?: unknown }) =>
    real.pino(rest, { write: (s: string) => void sink.lines.push(s) });
  return { default: make, pino: make };
});

const registerUser = vi.hoisted(() => vi.fn());
vi.mock("../services/authService.js", () => ({ registerUser, AuthError: class extends Error {} }));
vi.mock("../services/turnstileService.js", () => ({ verifyTurnstileToken: async () => ({ success: true }) }));

const { handleRegister } = await import("../controllers/authController.js");
const { DatabaseError, databaseFields, isUniqueViolation } = await import("./databaseError.js");
const { drizzle } = await import("drizzle-orm/postgres-js");
const { pgTable, text } = await import("drizzle-orm/pg-core");
const { errorHandler } = await import("../middleware/errorHandler.js");

const table = pgTable(`t`, { email: text("email") });

function driverError(code: string, constraint: string) {
  const err = new Error(`${MARK}_message`, { cause: new Error(`${MARK}_cause`) });
  return Object.assign(err, { code, constraint_name: constraint, table_name: "t", detail: `${MARK}_detail` });
}

/** Real Drizzle over a postgres client whose every statement is rejected. */
async function failedInsert(failure: Error) {
  // `returning()` reads `.values()`. Rejecting lazily leaves no unused rejected promise behind.
  const rejected = () => ({ values: () => Promise.reject(failure) });
  const db = drizzle({ options: { parsers: {}, serializers: {} }, unsafe: rejected } as never);
  return db.insert(table).values({ email: `${MARK}_bound` }).returning().then(
    () => expect.unreachable(),
    (err: unknown) => err as Error,
  );
}

describe("database errors", () => {
  it.each([
    ["23505", "uq_staff_availability_window"],
    ["23514", "chk_compliance_document_subject"],
  ])("a real Drizzle failure keeps SQLSTATE %s and its constraint, and nothing else", async (code, constraint) => {
    const err = await failedInsert(driverError(code, constraint));

    expect(err).toBeInstanceOf(DatabaseError);
    expect(err).toMatchObject({ code, constraint_name: constraint, table_name: "t" });
    const everything = inspect(err, { depth: 5, showHidden: true });
    expect(everything).not.toContain(MARK);
    expect(everything).not.toContain("insert into");
  });

  it("errorHandler logs allowlisted fields and answers a generic 500, direct and wrapped", async () => {
    const real = await failedInsert(driverError("23514", "chk_a"));
    for (const err of [real, new Error(`${MARK}_wrapper`, { cause: real })]) {
      sink.lines.length = 0;
      const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn() };
      errorHandler(err, {} as Request, res as unknown as Response, vi.fn());

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
      const logged = sink.lines.join("");
      expect(logged).toContain('"code":"23514","constraint_name":"chk_a"');
      expect(logged).not.toContain(MARK);
      expect(logged).not.toContain("insert into");
    }
  });

  it("registration keeps a wrapped failure out of its log line and its response", async () => {
    const real = await failedInsert(driverError("23502", "chk_b"));
    registerUser.mockRejectedValue(new Error(`${MARK}_wrapper`, { cause: real }));
    sink.lines.length = 0;
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const body = { name: "Chef", email: "chef@example.test", password: "Password1", turnstileToken: "t" };
    await handleRegister({ body, headers: {}, get: () => undefined } as unknown as Request, res as unknown as Response, vi.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Registration failed. Please try again." });
    expect(sink.lines.join("")).toContain('"operation":"register","failure":"unknown","code":"23502"');
    expect(sink.lines.join("")).not.toContain(MARK);
  });

  it("logs no code or name from an error the database did not raise, even when they look valid", async () => {
    const forged = Object.assign(new Error(MARK), { code: "MARK1", constraint_name: MARK, table_name: MARK });
    registerUser.mockRejectedValue(forged);
    sink.lines.length = 0;
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn() };
    const body = { name: "Chef", email: "chef@example.test", password: "Password1", turnstileToken: "t" };
    await handleRegister({ body, headers: {}, get: () => undefined } as unknown as Request, res as unknown as Response, vi.fn());
    errorHandler(new Error(MARK, { cause: forged }), {} as Request, res as unknown as Response, vi.fn());

    expect(sink.lines).toHaveLength(2);
    expect(sink.lines.join("")).not.toMatch(/MARK|constraint_name|table_name/);
  });

  it("matches a unique violation only on its own index, direct and wrapped", () => {
    const raw = driverError("23505", "idx_a");
    for (const err of [raw, new Error("x", { cause: raw })]) {
      expect(isUniqueViolation(err, "idx_a")).toBe(true);
      expect(isUniqueViolation(err, "idx_other")).toBe(false);
    }
    expect(isUniqueViolation(driverError("23514", "idx_a"), "idx_a")).toBe(false);
  });

  it("takes the code and the constraint from the same object", () => {
    const outer = Object.assign(new Error("x"), { constraint_name: "other", cause: { code: "23505" } });
    expect(databaseFields(outer)).toEqual({ code: "23505" });
    expect(databaseFields(new Error("plain"))).toEqual({});
  });
});
