import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";

/**
 * A provider failure carrying marker text in its message, stack and body must not reach the log sink.
 * pino is real, writing to an in-memory sink, so the assertions run on the serialized output.
 */
const MARK = "MARK_7f3a9c_provider_text";
const sink = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("pino", async () => {
  const real = await vi.importActual<typeof import("pino")>("pino");
  const dest = { write: (s: string) => void sink.lines.push(s) };
  // The middleware asks for a pino-pretty transport. The test swaps it for the same in-memory sink (a stated limit:
  // pino-pretty formatting is not exercised, the record content is).
  const make = (opts: { transport?: unknown }) => {
    const { transport: _t, ...rest } = opts;
    return real.pino(rest, dest);
  };
  return { default: make, pino: make };
});

const generateRecipe = vi.fn();
vi.mock("../services/recipeService.js", () => ({ generateRecipe: (...a: unknown[]) => generateRecipe(...a), RECIPE_DOMAINS: ["recipe"] }));
const buildContextString = vi.fn();
vi.mock("../services/userContextService.js", () => ({ buildContextString: (...a: unknown[]) => buildContextString(...a) }));
vi.mock("../services/activeOrgService.js", () => ({ resolveActiveOrg: vi.fn(async () => null) }));
const refineRecipe = vi.fn();
vi.mock("../services/recipeRefinementService.js", () => ({ refineRecipe: (...a: unknown[]) => refineRecipe(...a) }));
const getRecipe = vi.fn();
vi.mock("../services/recipePersistenceService.js", () => ({ getRecipe: (...a: unknown[]) => getRecipe(...a) }));
const generateImage = vi.fn();
const realImage = vi.hoisted(() => ({ on: false }));
vi.mock("../services/settingsService.js", () => ({ getAllSettings: vi.fn(async () => ({ image_generation_model: "test/model" })) }));
vi.mock("../services/imageService.js", async () => {
  const real = await vi.importActual<typeof import("../services/imageService.js")>("../services/imageService.js");
  return { generateImage: (...a: Parameters<typeof real.generateImage>) => (realImage.on ? real.generateImage(...a) : generateImage(...a)) };
});
vi.mock("../services/brainCaptureService.js", () => ({ recordOpsEvent: vi.fn() }));
vi.mock("../services/emailService.js", () => ({ sendRecipeEmail: vi.fn() }));
vi.mock("../services/orgContextService.js", () => ({ getUserOrgContext: vi.fn() }));

const rows = [{ recipeId: "r1", userId: 5, title: "Dish", imagePrompt: "a dish", recipeData: {} }];
vi.mock("../db/index.js", () => {
  const select: Record<string, unknown> = {
    from: () => select,
    where: () => select,
    limit: async () => rows,
    then: (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok),
  };
  return { db: { select: () => select, update: () => ({ set: () => ({ where: async () => undefined }) }) } };
});

const { recipeHandler, handleRefineRecipe, handleRegenerateImage, handleRegenerateImages } = await import("./recipeController.js");

function failure() {
  const err = new Error(`401 invalid key ${MARK}_message`, { cause: new Error(`${MARK}_cause`) });
  err.stack = `Error: ${MARK}_stack\n    at ${MARK}_frame (file.ts:1:1)`;
  Object.assign(err, { response: { body: `${MARK}_body` } });
  return err;
}

function reqRes() {
  const res = Object.assign(new EventEmitter(), {
    writableFinished: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response & EventEmitter;
  const req = { user: { sub: 5 }, body: { request: "a dish", instruction: "less salt" }, params: { id: "r1" } } as unknown as Request;
  return { req, res, next: vi.fn() };
}

const logged = () => sink.lines.join("");
const records = () => sink.lines.map((l) => JSON.parse(l) as Record<string, unknown>);

describe("recipe controller failure logs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sink.lines.length = 0;
    rows.splice(0, rows.length, { recipeId: "r1", userId: 5, title: "Dish", imagePrompt: "a dish", recipeData: {} });
    getRecipe.mockResolvedValue({ userId: 5, recipeData: { name: "Dish" }, kitchenContext: null });
    buildContextString.mockResolvedValue("");
  });

  async function expectSafeAndGeneric(operation: string, next: ReturnType<typeof vi.fn>) {
    expect(logged().includes(MARK)).toBe(false);
    const rec = records().find((r) => r.operation === operation);
    expect(rec?.operation === operation && rec.failure === "unknown").toBe(true);
    expect(rec !== undefined && "err" in rec).toBe(false);
    if (next.mock.calls.length) {
      const sent = next.mock.calls[0][0] as { statusCode: number; code: string; message: string };
      expect([sent.statusCode, sent.code]).toEqual([503, "AI_UNAVAILABLE"]);
      expect(sent.message.includes(MARK)).toBe(false);
    }
  }

  it("generate", async () => {
    generateRecipe.mockRejectedValue(failure());
    const { req, res, next } = reqRes();
    await recipeHandler("recipe")(req, res, next);
    await expectSafeAndGeneric("generate_recipe", next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("kitchen context load", async () => {
    buildContextString.mockRejectedValue(failure());
    generateRecipe.mockResolvedValue({ recipe: { name: "Dish" }, imageUrl: null, recipeId: "r1", slug: "s", proseResponse: null, memories: null });
    const { req, res, next } = reqRes();
    await recipeHandler("recipe")(req, res, next);
    await expectSafeAndGeneric("load_kitchen_context", next);
    expect(next).not.toHaveBeenCalled();
  });

  it("refine", async () => {
    refineRecipe.mockRejectedValue(failure());
    const { req, res, next } = reqRes();
    await handleRefineRecipe(req, res, next);
    await expectSafeAndGeneric("refine_recipe", next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("regenerate one image", async () => {
    generateImage.mockRejectedValue(failure());
    const { req, res, next } = reqRes();
    await handleRegenerateImage(req, res, next);
    await expectSafeAndGeneric("regenerate_image", next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("regenerate images in bulk counts the failed row, continues and keeps its recipe id and category", async () => {
    rows.push({ recipeId: "r2", userId: 5, title: "Dish2", imagePrompt: "b dish", recipeData: {} });
    generateImage.mockRejectedValue(failure());
    const { req, res, next } = reqRes();
    await handleRegenerateImages(req, res, next);
    await expectSafeAndGeneric("regenerate_image_batch", next);
    const batch = records().filter((r) => r.operation === "regenerate_image_batch");
    expect(batch.map((r) => [r.level, r.recipeId])).toEqual([[40, "r1"], [40, "r2"]]);
    expect(generateImage).toHaveBeenCalledTimes(2);
    const body = (res.json as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as { failed?: number } | undefined;
    expect(body?.failed === 2).toBe(true);
  });

  it("levels: the three error catches log at error, the context load at warn", async () => {
    generateRecipe.mockRejectedValue(failure());
    refineRecipe.mockRejectedValue(failure());
    generateImage.mockRejectedValue(failure());
    for (const run of [(a: ReturnType<typeof reqRes>) => recipeHandler("recipe")(a.req, a.res, a.next), (a: ReturnType<typeof reqRes>) => handleRefineRecipe(a.req, a.res, a.next), (a: ReturnType<typeof reqRes>) => handleRegenerateImage(a.req, a.res, a.next)]) await run(reqRes());
    expect(records().filter((r) => r.level === 50).map((r) => r.operation)).toEqual(["generate_recipe", "refine_recipe", "regenerate_image"]);
  });

  describe("real image service behind single-image regeneration", () => {
    beforeEach(() => {
      realImage.on = true;
      vi.stubEnv("OPENROUTER_API_KEY", "test-key-not-real");
    });
    afterEach(() => {
      realImage.on = false;
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it("fetch rejection: both module records are safe, the prompt is not logged", async () => {
      rows[0].imagePrompt = `${MARK}_prompt`;
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure()));
      const { req, res, next } = reqRes();
      await handleRegenerateImage(req, res, next);
      expect(logged().includes(MARK)).toBe(false);
      const names = records().map((r) => [r.name, r.operation]);
      expect(names).toEqual([["imageService", "image_generate"], ["recipeController", "regenerate_image"]]);
      expect(records()[0]).toMatchObject({ stage: "transport", model: "test/model" });
      expect((next.mock.calls[0][0] as { code: string }).code).toBe("AI_UNAVAILABLE");
    });

    it("non-OK response with a marked body", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 502, text: async () => `${MARK}_body` }));
      const { req, res, next } = reqRes();
      await handleRegenerateImage(req, res, next);
      expect(logged().includes(MARK)).toBe(false);
      expect(records()[0]).toMatchObject({ name: "imageService", stage: "http_status", status: 502 });
      expect(records()[1]).toMatchObject({ name: "recipeController", operation: "regenerate_image" });
    });
  });

  it("errorHandler fed the deadline handler's next: generic 503, middleware record, no markers", async () => {
    refineRecipe.mockRejectedValue(failure());
    const { errorHandler } = await import("../middleware/errorHandler.js");
    const { req, res, next } = reqRes();
    await handleRefineRecipe(req, res, next);
    sink.lines.length = 0;
    const out = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    errorHandler(next.mock.calls[0][0] as Error, req, out as unknown as Response, vi.fn());
    // Projections keep captured values out of assertion diagnostics.
    expect(out.status.mock.calls.map((c) => c[0] === 503)).toEqual([true]);
    expect(out.json.mock.calls.map((c) => JSON.stringify(c[0]) === JSON.stringify({ error: "The AI service could not complete that. Please try again.", code: "AI_UNAVAILABLE" }))).toEqual([true]);
    expect(records().length).toBe(1);
    expect(logged().includes(MARK)).toBe(false);
  });
});
