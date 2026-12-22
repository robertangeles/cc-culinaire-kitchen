import { describe, it, expect, vi } from "vitest";
import { withRetryOnConflict } from "./retryOnConflict.js";

const violation = (constraint_name: string) =>
  new Error("x", { cause: { code: "23505", constraint_name } });

describe("withRetryOnConflict", () => {
  it("retries once on its own one-active index", async () => {
    const attempt = vi.fn().mockRejectedValueOnce(violation("idx_one_active")).mockResolvedValue("ok");
    await expect(withRetryOnConflict("idx_one_active", attempt)).resolves.toBe("ok");
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("does not retry another unique violation, such as one from the audit insert", async () => {
    const attempt = vi.fn().mockRejectedValue(violation("audit_log_pkey"));
    await expect(withRetryOnConflict("idx_one_active", attempt)).rejects.toThrow("x");
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
