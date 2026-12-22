/**
 * @module errorHandler
 *
 * Express error-handling middleware. Every unhandled error that reaches this
 * layer is logged via pino (allowlisted fields only) and mapped to an appropriate HTTP status code:
 *
 * - **ZodError** (validation failure) -> 400 with flattened error details.
 * - **AppError** -> its own status, body `{ error, code }`.
 * - **IncompatibleUnitsError** -> 422 `INCOMPATIBLE_UNITS`.
 * - **AI provider errors** (missing/invalid API key, 401) -> 502 with a
 *   configuration hint.
 * - **All other errors** -> 500 generic internal server error.
 *
 * If response headers have already been sent (e.g. during a streaming
 * response), the middleware returns immediately without writing another
 * response to avoid an ERR_HTTP_HEADERS_SENT crash.
 */

import type { Request, Response, NextFunction } from "express";
import { pino } from "pino";
import { ZodError } from "zod";
import { IncompatibleUnitsError } from "@culinaire/shared";
import { AppError } from "../utils/appError.js";
import { failureMeta } from "../utils/safeFailureLog.js";
import { databaseLogFields } from "../db/databaseError.js";

const log = pino({ transport: { target: "pino-pretty" } });

/**
 * Central Express error-handling middleware.
 *
 * Logs allowlisted fields of every error with pino, then responds with a JSON body of the form
 * `{ error: string, details?: object }` and the appropriate HTTP status:
 *
 * | Condition                        | Status | Response `error` value                                  |
 * |----------------------------------|--------|---------------------------------------------------------|
 * | `ZodError`                       | 400    | `"Validation error"` (includes `details`)               |
 * | `AppError`                       | its own| the message, plus `code`                                |
 * | `IncompatibleUnitsError`         | 422    | the message, plus `code: "INCOMPATIBLE_UNITS"`          |
 * | API-key / 401 provider message   | 502    | `"AI provider error. Check your API key configuration."` |
 * | Everything else                  | 500    | `"Internal server error"`                               |
 *
 * If `res.headersSent` is `true`, the function returns immediately to
 * avoid writing a duplicate response.
 *
 * @param err   - The error thrown or passed via `next(err)`.
 * @param _req  - Express request (unused).
 * @param res   - Express response used to send the error JSON.
 * @param _next - Express next function (unused; required by the Express
 *                error-handler signature).
 */
export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Allowlisted fields only: an error object can carry SQL, bound values and provider text.
  log.error({ ...failureMeta("request", err), ...databaseLogFields(err) }, "Unhandled error");

  if (res.headersSent) return;

  if (err instanceof ZodError) {
    res.status(400).json({ error: "Validation error", details: err.flatten() });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }

  // A unit that cannot be converted is a set-up problem the caller cannot fix by retrying:
  // 422, not a 500 that an offline queue would retry forever.
  if (err instanceof IncompatibleUnitsError) {
    res.status(422).json({ error: err.message, code: "INCOMPATIBLE_UNITS" });
    return;
  }

  // AI SDK / provider errors — match specific AI provider patterns only
  if (
    err.message?.includes("API key") ||
    err.message?.includes("api_key") ||
    err.message?.includes("401 Unauthorized")
  ) {
    res.status(502).json({ error: "AI provider error. Check your API key configuration." });
    return;
  }

  if ("statusCode" in err && typeof (err as Error & { statusCode: unknown }).statusCode === "number") {
    const code = (err as Error & { statusCode: number }).statusCode;
    if (code >= 400 && code < 600) {
      res.status(code).json({ error: err.message });
      return;
    }
  }

  res.status(500).json({ error: "Internal server error" });
}
