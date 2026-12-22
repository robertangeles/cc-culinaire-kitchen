/** Auth and email log records carry fixed words and our own IDs only. All values here are synthetic. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

const h = vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test";
  return { records: [] as string[], send: vi.fn(), auth: {} as Record<string, ReturnType<typeof vi.fn>> };
});

// Real pino and its real serializers, writing to memory.
vi.mock("pino", async () => {
  const real = (await vi.importActual<typeof import("pino")>("pino")).pino;
  const make = (o?: { name?: string }) => real({ name: o?.name }, { write: (line: string) => void h.records.push(line) });
  return { default: make, pino: make };
});
vi.mock("resend", () => ({ Resend: class { emails = { send: h.send }; } }));
vi.mock("../db/index.js", () => ({ db: {} }));
vi.mock("./authService.js", () => {
  for (const n of ["registerUser", "loginUser", "verifyGoogleIdToken", "handleOAuthCallback"]) h.auth[n] = vi.fn();
  return { ...h.auth, AuthError: class extends Error {} };
});
vi.mock("./guestService.js", () => ({ linkGuestConversations: vi.fn() }));
vi.mock("./pushDeviceService.js", () => ({ removeSignedOutDeviceTokens: vi.fn() }));
vi.mock("./credentialService.js", () => ({ getCredentialValueWithFallback: vi.fn() }));

const auth = await import("../controllers/authController.js");
const email = await import("./emailService.js");
const { sendEmailNotification } = await import("./notificationService.js");
const { errorHandler } = await import("../middleware/errorHandler.js");

const ADDRESS = "synthetic.cook@example.test";
const TOKEN = "00000000-0000-4000-8000-00000000abcd";
const MARK = "SYNTHETIC-RAW-DIAGNOSTIC";
const rawError = () =>
  Object.assign(new Error(`${MARK} ${ADDRESS}`, { cause: new Error(`${MARK} nested ${TOKEN}`) }), { detail: { to: ADDRESS } });
const providerError = { name: MARK, message: `${MARK} ${ADDRESS}`, detail: { token: TOKEN } };

const request = (body: object, query: object = {}) => ({ body, query, headers: {} }) as unknown as Request;
const response = () => {
  const res = { status: vi.fn(), json: vi.fn(), redirect: vi.fn(), cookie: vi.fn() };
  res.status.mockReturnValue(res);
  return res as typeof res & Response;
};

/** Asserts no record holds a synthetic value, then returns the parsed records. */
function cleanRecords() {
  const all = h.records.join("");
  for (const secret of [ADDRESS, TOKEN, MARK]) expect(all).not.toContain(secret);
  return h.records.map((line) => JSON.parse(line) as Record<string, unknown>);
}

beforeEach(() => {
  h.records.length = 0;
  h.send.mockReset().mockResolvedValue({ error: providerError });
});

describe("auth logs", () => {
  it("registers and links a guest without logging the token or address", async () => {
    h.auth.registerUser.mockResolvedValue(7);
    const res = response();
    await auth.handleRegister(request({ name: "Cook", email: ADDRESS, password: "Passw0rdx", guestToken: TOKEN }), res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(201);
    expect(cleanRecords()).toMatchObject([{ userId: 7 }, { userId: 7, autoVerified: false }]);
  });

  it.each([
    ["login", "loginUser", auth.handleLogin, { email: ADDRESS, password: "x" }],
    ["google_id_token", "verifyGoogleIdToken", auth.handleGoogleIdToken, { idToken: TOKEN }],
  ] as const)("logs %s failures by category, here and in the central handler", async (operation, service, handler, body) => {
    const err = rawError();
    h.auth[service].mockRejectedValue(err);
    const res = response();
    const next = vi.fn();
    await handler(request(body), res, next);
    expect(next).toHaveBeenCalledWith(err);
    errorHandler(err, request(body), res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "Internal server error" });
    expect(cleanRecords()).toMatchObject([{ operation, failure: "unknown" }, { operation: "request" }]);
  });

  it("logs Google callback failures by category and keeps the redirect", async () => {
    h.auth.handleOAuthCallback.mockRejectedValue(rawError());
    const res = response();
    await auth.handleGoogleCallback(request({}, { code: TOKEN }), res, vi.fn());
    expect(res.redirect).toHaveBeenCalledWith(expect.stringContaining("/login?error=oauth_failed"));
    expect(cleanRecords()).toMatchObject([{ operation: "google_callback", failure: "unknown" }]);
  });
});

const recipe = { name: MARK, description: "", yield: "1", prepTime: "", cookTime: "", difficulty: "", allergenNote: "", ingredients: [], steps: [] };
const order = { poNumber: "PO-1", supplierName: "S", orgName: "O", locationName: "L", expectedDeliveryDate: null };
const failed = { sent: false, error: providerError.message };
const sends = [
  ["send_verification", () => email.sendVerificationEmail(ADDRESS, "Cook", TOKEN), undefined],
  ["send_direct", () => email.sendDirectEmail(ADDRESS, "s", "b"), failed],
  ["send_password_reset", () => email.sendPasswordResetEmail(ADDRESS, "Cook", TOKEN), failed],
  ["send_recipe", () => email.sendRecipeEmail(ADDRESS, recipe, null, null, "id-1"), failed],
  ["send_purchase_order", () => email.sendPurchaseOrderEmail(ADDRESS, order, Buffer.from("")), failed],
] as const;

describe("email logs", () => {
  it.each(sends)("%s failure keeps its result and logs no provider text or recipient", async (operation, run, result) => {
    expect(await run()).toEqual(result);
    expect(cleanRecords()).toMatchObject([{ operation, failure: "unknown" }]);
  });

  it.each(sends.slice(3))("%s success logs no recipient or recipe text", async (_operation, run) => {
    h.send.mockResolvedValue({ error: null });
    expect(await run()).toEqual({ sent: true });
    expect(cleanRecords()).toHaveLength(1);
  });

  it("logs a failed hero image fetch without the error or URL", async () => {
    h.send.mockResolvedValue({ error: null });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(rawError()));
    await email.sendRecipeEmail(ADDRESS, recipe, `/uploads/${TOKEN}`, null, "id-1");
    vi.unstubAllGlobals();
    expect(cleanRecords()[0]).toMatchObject({ operation: "attach_recipe_image", failure: "unknown" });
  });

  it("logs a failed email notification without the provider message it still returns", async () => {
    const chain = { values: () => ({ returning: async () => [{ notificationId: "n-1" }] }), set: () => ({ where: async () => {} }) };
    const tx = { insert: () => chain, update: () => chain } as unknown as Parameters<typeof sendEmailNotification>[1];
    const params = { recipientEmail: ADDRESS, subject: "s", htmlBody: "b" } as Parameters<typeof sendEmailNotification>[0];
    expect(await sendEmailNotification(params, tx)).toMatchObject(failed);
    expect(cleanRecords().at(-1)).toMatchObject({ operation: "email_notification", notificationId: "n-1" });
  });
});
