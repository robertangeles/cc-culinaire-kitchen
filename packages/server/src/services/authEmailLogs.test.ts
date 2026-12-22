/**
 * Auth and email log records hold fixed words only. All values here are synthetic.
 * A failed assertion reports marker labels, counts or booleans, never a captured value.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { inspect, isDeepStrictEqual } from "node:util";
import type { Request, Response } from "express";

const h = vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test";
  return { lines: [] as string[], send: vi.fn(), rows: [] as unknown[], auth: {} as Record<string, ReturnType<typeof vi.fn>> };
});

// Real pino with each logger's own options. Only the destination changes. `transport` is dropped, so this
// checks the JSON record that pino-pretty would be handed.
vi.mock("pino", async () => {
  const real = (await vi.importActual<typeof import("pino")>("pino")).pino;
  const make = ({ transport: _, ...options }: Record<string, unknown> = {}) =>
    real(options, { write: (line: string) => void h.lines.push(line) });
  return { default: make, pino: make };
});
vi.mock("resend", () => ({ Resend: class { emails = { send: h.send }; } }));
// Any query chain resolves to the next queued row set.
vi.mock("../db/index.js", () => {
  const chain: unknown = new Proxy(() => chain, {
    get: (_t, key) => (key === "then" ? (done: (v: unknown) => void) => done(h.rows.shift() ?? []) : () => chain),
  });
  return { db: chain };
});
vi.mock("./authService.js", () => {
  for (const n of ["registerUser", "loginUser", "verifyGoogleIdToken", "handleOAuthCallback"]) h.auth[n] = vi.fn();
  class AuthError extends Error {
    name = "AuthError";
    constructor(public code: string) {
      super(code);
    }
  }
  return { ...h.auth, AuthError };
});
vi.mock("./guestService.js", () => ({ linkGuestConversations: vi.fn() }));
vi.mock("./pushDeviceService.js", () => ({ removeSignedOutDeviceTokens: vi.fn() }));
vi.mock("./credentialService.js", () => ({ getCredentialValueWithFallback: vi.fn() }));
vi.mock("./pdfService.js", () => ({ generatePOPdf: async () => ({ buffer: Buffer.from("") }) }));
vi.mock("./recipePersistenceService.js", () => ({
  getRecipe: async () => ({ isPublicInd: true, recipeId: MARK.recipeId, title: MARK.name, recipeData: {}, imageUrl: null, slug: null }),
}));
vi.mock("./locationContextService.js", () => ({
  getUserLocationContext: async () => ({ locations: [], organisationId: 4 }),
  assertLocationAccess: vi.fn(),
}));

const auth = await import("../controllers/authController.js");
const { linkGuestConversations } = await import("./guestService.js");
const { AuthError } = await import("./authService.js");
const email = await import("./emailService.js");
const { sendEmailNotification } = await import("./notificationService.js");
const { handleEmailPOToSupplier } = await import("../controllers/purchaseOrderController.js");
const { handleEmailRecipe } = await import("../controllers/recipeController.js");
const { errorHandler } = await import("../middleware/errorHandler.js");

const MARK = {
  address: "synthetic.cook@example.test",
  name: "SYN-NAME",
  token: "00000000-0000-4000-8000-00000000abcd",
  outer: "SYN-OUTER-MESSAGE",
  cause: "SYN-CAUSE-MESSAGE",
  stack: "SYN-STACK-ONLY",
  nested: "SYN-PROVIDER-DETAIL",
  recipeId: "SYN-RECIPE-ID",
  poNumber: "SYN-PO-NUMBER",
  poId: "SYN-PO-ID",
  notificationId: "SYN-NOTIFICATION-ID",
  userId: "918273645",
};
const rawError = (name = "Error") => {
  const cause = Object.assign(new Error(MARK.cause), { stack: "Error\n    at synthetic" });
  const err = Object.assign(new Error(MARK.outer, { cause }), { name, response: { data: MARK.nested } });
  err.stack = `Error\n    at ${MARK.stack}`;
  return err;
};
const providerError = { name: "x", message: `${MARK.outer} ${MARK.address}`, detail: { nested: MARK.nested, token: MARK.token } };

const request = (body: object = {}, extra: object = {}) =>
  ({ body, query: {}, params: {}, headers: {}, user: { sub: Number(MARK.userId) }, ...extra }) as unknown as Request;
const response = () => {
  const res = { status: vi.fn(), json: vi.fn(), redirect: vi.fn(), cookie: vi.fn() };
  res.status.mockReturnValue(res);
  return res as typeof res & Response;
};

const leaked = () => Object.entries(MARK).filter(([, v]) => h.lines.join("").includes(v)).map(([label]) => label);
/** Scans the raw lines first, then returns each record without pino's time, pid and hostname. */
function records() {
  expect(leaked()).toEqual([]);
  return h.lines.map((line) => {
    const { time: _t, pid: _p, hostname: _h, ...rest } = JSON.parse(line) as Record<string, unknown>;
    return rest;
  });
}
/** Exact comparison for captured values. A mismatch prints only `false` and `true`, never the values. */
const exact = (actual: unknown, expected: unknown) => expect(isDeepStrictEqual(actual, expected)).toBe(true);
const info = (name: string, msg: string, fields: object) => ({ level: 30, name, msg, ...fields });
const failure = (name: string, msg: string, operation: string, category = "unknown", level = 50) =>
  ({ level, name, msg, operation, failure: category });

beforeEach(() => {
  h.lines.length = 0;
  h.rows.length = 0;
  h.send.mockReset().mockResolvedValue({ error: providerError });
});

it("control: the marker scan catches each way pino can carry a value", async () => {
  const { default: pino } = await import("pino");
  const log = pino({ name: "control" });
  const cases: [() => void, string[]][] = [
    [() => log.error(rawError()), ["outer", "cause", "stack"]],
    [() => log.error({ err: rawError() }, "fixed"), ["outer", "cause", "stack"]],
    [() => log.child({ who: MARK.address }).info("fixed"), ["address"]],
    [() => log.info("sent %s", MARK.token), ["token"]],
    [() => log.error({ error: providerError }, "fixed"), ["address", "token", "nested"]],
  ];
  for (const [write, expected] of cases) {
    h.lines.length = 0;
    write();
    expect(leaked()).toEqual(expect.arrayContaining(expected));
  }
});

it("control: a mismatched response or log record fails without carrying the value", async () => {
  // Joined at run time and absent from MARK, so it gets past the marker scan and no code frame can show it.
  const unlisted = ["SYN", "UNLISTED", "VALUE"].join("-");
  const { default: pino } = await import("pino");
  const log = pino({ name: "control" });
  const wanted = [{ level: 30, name: "control", msg: "fixed" }];
  const res = response();
  res.json({ error: unlisted });
  const mismatches = [
    () => exact(res.json.mock.calls, [[{ error: "Internal server error" }]]),
    ...[() => log.info({ extra: unlisted }, "fixed"), () => log.info(unlisted)].map((write) => () => {
      h.lines.length = 0;
      write();
      exact(records(), wanted);
    }),
  ];
  for (const mismatch of mismatches) {
    let thrown: unknown;
    try {
      mismatch();
    } catch (error) {
      thrown = error;
    }
    const shown = inspect(thrown, { depth: Infinity, showHidden: true, maxStringLength: Infinity });
    expect([shown.includes("expected false to be true"), shown.includes(unlisted)]).toEqual([true, false]);
  }
});

describe("auth logs", () => {
  const body = { name: MARK.name, email: MARK.address, password: "Passw0rdx" };

  it.each([
    [undefined, ""],
    [MARK.token, "re_test"],
  ])("registers (guest %#) with fixed success records and the same 201", async (guestToken, key) => {
    h.auth.registerUser.mockResolvedValue(Number(MARK.userId));
    process.env.RESEND_API_KEY = key;
    const res = response();
    await auth.handleRegister(request({ ...body, guestToken }), res, vi.fn());
    process.env.RESEND_API_KEY = "re_test";
    exact(res.status.mock.calls, [[201]]);
    expect(res.json.mock.calls[0][0].userId === Number(MARK.userId)).toBe(true);
    const linked = info("authController", "Guest conversations linked to new user", { operation: "link_guest" });
    exact(records(), [
      ...(guestToken ? [linked] : []),
      info("authController", "User registered", { operation: "register", autoVerified: !key }),
    ]);
  });

  it("keeps registering when the guest link fails", async () => {
    h.auth.registerUser.mockResolvedValue(Number(MARK.userId));
    vi.mocked(linkGuestConversations).mockRejectedValueOnce(rawError());
    const res = response();
    await auth.handleRegister(request({ ...body, guestToken: MARK.token }), res, vi.fn());
    exact(res.status.mock.calls, [[201]]);
    exact(records()[0], failure("authController", "Failed to link guest conversations (non-fatal)", "link_guest", "unknown", 40));
  });

  it.each([
    ["login", "Login error", "loginUser", auth.handleLogin, "Error", "unknown"],
    ["google_id_token", "Google ID token sign-in failed", "verifyGoogleIdToken", auth.handleGoogleIdToken, "TimeoutError", "timeout"],
  ] as const)("%s failure: fixed record here and centrally, same error forwarded", async (operation, msg, service, handler, name, category) => {
    const err = rawError(name);
    h.auth[service].mockRejectedValue(err);
    const res = response();
    const next = vi.fn();
    await handler(request({ email: MARK.address, password: "x", idToken: MARK.token }), res, next);
    expect(next.mock.calls.length === 1 && next.mock.calls[0][0] === err).toBe(true);
    expect([res.status, res.json, res.cookie, res.redirect].flatMap((f) => f.mock.calls).length).toBe(0);
    errorHandler(err, request(), res, vi.fn());
    exact(res.status.mock.calls, [[500]]);
    exact(res.json.mock.calls, [[{ error: "Internal server error" }]]);
    exact(records(), [
      failure("authController", msg, operation, category),
      { level: 50, msg: "Unhandled error", operation: "request", failure: category },
    ]);
  });

  it.each([
    ["loginUser", "INVALID_CREDENTIALS", 401, "Invalid email or password."],
    ["loginUser", "EMAIL_NOT_VERIFIED", 403, "Please verify your email before logging in."],
    ["loginUser", "ACCOUNT_SUSPENDED", 403, "Your account has been suspended."],
    ["loginUser", "ACCOUNT_CANCELLED", 403, "Your account has been cancelled."],
    ["verifyGoogleIdToken", "OAUTH_NOT_CONFIGURED", 500, "Google sign-in is not configured on this server."],
    ["verifyGoogleIdToken", "INVALID_ID_TOKEN", 401, "Invalid Google ID token."],
    ["verifyGoogleIdToken", "EMAIL_NOT_VERIFIED_BY_GOOGLE", 401, "Google account email is not verified."],
  ] as const)("%s %s keeps its typed answer and writes no failure record", async (service, code, status, error) => {
    h.auth[service].mockRejectedValue(new (AuthError as unknown as new (c: string) => Error)(code));
    const res = response();
    const next = vi.fn();
    const handler = service === "loginUser" ? auth.handleLogin : auth.handleGoogleIdToken;
    await handler(request({ email: MARK.address, password: "x", idToken: MARK.token }), res, next);
    exact(res.status.mock.calls, [[status]]);
    exact(res.json.mock.calls, [[{ error }]]);
    expect(next.mock.calls.length + res.cookie.mock.calls.length + h.lines.length).toBe(0);
  });

  it("Google callback failure: fixed record and the same redirect", async () => {
    h.auth.handleOAuthCallback.mockRejectedValue(rawError());
    const res = response();
    const next = vi.fn();
    await auth.handleGoogleCallback(request({}, { query: { code: MARK.token } }), res, next);
    const [target, ...others] = res.redirect.mock.calls.flat() as unknown[];
    expect(res.redirect.mock.calls.length === 1 && others.length === 0).toBe(true);
    expect(typeof target === "string" && /\/login\?error=oauth_failed$/.test(target)).toBe(true);
    expect([next, res.status, res.json, res.cookie].flatMap((f) => f.mock.calls).length).toBe(0);
    exact(records(), [failure("authController", "Google OAuth callback failed", "google_callback")]);
  });
});

const recipe = { name: MARK.name, description: "", yield: "1", prepTime: "", cookTime: "", difficulty: "", allergenNote: "", ingredients: [], steps: [] };

describe("email logs", () => {
  it.each([
    ["Failed to send verification email", "send_verification", () => email.sendVerificationEmail(MARK.address, MARK.name, MARK.token)],
    ["Failed to send direct email", "send_direct_email", () => email.sendDirectEmail(MARK.address, "s", "b")],
    ["Failed to send password reset email", "send_password_reset_email", () => email.sendPasswordResetEmail(MARK.address, MARK.name, MARK.token)],
  ])("%s: fixed record, same result", async (msg, operation, run) => {
    const result = (await run()) as { sent: boolean; error?: string } | undefined;
    expect(result === undefined || (!result.sent && result.error === providerError.message)).toBe(true);
    exact(records(), [failure("emailService", msg, operation)]);
  });

  it("recipe attachment failure then a successful send: two fixed records", async () => {
    h.send.mockResolvedValue({ error: null, data: { id: MARK.nested } });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(rawError()));
    const result = await email.sendRecipeEmail(MARK.address, recipe, `/uploads/${MARK.token}`, null, MARK.recipeId);
    vi.unstubAllGlobals();
    exact(result, { sent: true });
    exact(records(), [
      failure("emailService", "Failed to attach hero image to recipe email", "attach_recipe_image", "unknown", 40),
      info("emailService", "Recipe email sent", { operation: "send_recipe_email" }),
    ]);
  });

  it("recipe send failure through the controller: two fixed records, same 502", async () => {
    const res = response();
    await handleEmailRecipe(request({ to: MARK.address }, { params: { id: MARK.recipeId } }), res, vi.fn());
    exact(res.status.mock.calls, [[502]]);
    exact(res.json.mock.calls, [[{ error: "The email could not be sent. Please try again later.", code: "EMAIL_FAILED" }]]);
    exact(records(), [
      failure("emailService", "Failed to send recipe email", "send_recipe_email"),
      failure("recipeController", "handleEmailRecipe: email not sent", "send_recipe_email"),
    ]);
  });

  /** Controller, service and email layers over queued rows: location lookup, order, claim. */
  async function emailOrder() {
    const po = { status: "SENT", orderingMethod: "email", contactEmail: MARK.address, poNumber: MARK.poNumber, supplierName: MARK.name };
    h.rows.push([], [po], [{ poId: MARK.poId }]);
    const res = response();
    const next = vi.fn();
    await handleEmailPOToSupplier(request({}, { params: { id: MARK.poId } }), res, next);
    return { res, next };
  }

  it("PO success logs once across all layers and still answers with the recipient", async () => {
    h.send.mockResolvedValue({ error: null });
    const { res } = await emailOrder();
    expect(res.json.mock.calls[0][0].to === MARK.address).toBe(true);
    exact(records(), [info("emailService", "Purchase order email sent", { operation: "send_purchase_order_email" })]);
  });

  it("PO failure logs fixed records and forwards the same 502", async () => {
    const { next } = await emailOrder();
    const forwarded = next.mock.calls[0][0] as { statusCode?: number; code?: string } | undefined;
    expect(forwarded?.statusCode === 502 && forwarded.code === "EMAIL_FAILED").toBe(true);
    exact(records(), [
      failure("emailService", "Failed to send purchase order email", "send_purchase_order_email"),
      failure("purchaseOrderService", "Supplier email failed", "send_purchase_order_email"),
    ]);
  });

  it.each([true, false])("email notification (sent: %s) logs no IDs or provider text", async (sent) => {
    if (sent) h.send.mockResolvedValue({ error: null });
    h.rows.push([{ notificationId: MARK.notificationId }]);
    const params = { recipientEmail: MARK.address, recipientUserId: Number(MARK.userId), type: "T", subject: "s", htmlBody: "b" };
    const result = await sendEmailNotification(params as unknown as Parameters<typeof sendEmailNotification>[0]);
    expect(result.error === (sent ? undefined : providerError.message)).toBe(true);
    const notified = sent
      ? [info("notificationService", "Email notification sent", { operation: "send_email_notification", type: "T" })]
      : [
          failure("emailService", "Failed to send direct email", "send_direct_email"),
          failure("notificationService", "Email notification failed", "send_email_notification"),
        ];
    exact(records(), notified);
  });
});
