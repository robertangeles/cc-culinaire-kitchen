/**
 * @module utils/retryOnConflict
 *
 * Shared "retry once on unique-violation" wrapper for the close-active-row
 * + insert-new-version upsert pattern (`upsertExpiryRule`, `upsertAwardRule`).
 * Both guard a partial unique index (`..._one_active`) the same way: two
 * concurrent creates for the same key can each close the row they see, but
 * only one INSERT wins the index; the loser's 23505 is retried once so it
 * re-reads the now-closed state and completes cleanly instead of surfacing
 * a raw constraint-violation error.
 */
import { isUniqueViolation } from "../db/databaseError.js";

export async function withRetryOnConflict<T>(oneActiveIndex: string, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (isUniqueViolation(err, oneActiveIndex)) {
      return attempt();
    }
    throw err;
  }
}
