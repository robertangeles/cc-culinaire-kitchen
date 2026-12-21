/**
 * Log metadata for a failed provider call. Only fixed words come out of here: never the error object, its
 * message, its stack or a response body, because those can carry credentials or provider text.
 */
export type FailureCategory = "timeout" | "aborted" | "app_error" | "unknown";

export function failureCategory(err: unknown): FailureCategory {
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError") return "timeout";
  if (name === "AbortError") return "aborted";
  if (name === "AppError") return "app_error";
  return "unknown";
}

/** Allowlisted fields for a logger call: `logger.error(failureMeta("refine_recipe", err), "...")`. */
export function failureMeta(operation: string, err: unknown, extra: Record<string, string | number> = {}) {
  return { operation, failure: failureCategory(err), ...extra };
}
