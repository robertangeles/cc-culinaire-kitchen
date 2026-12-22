/**
 * A list read from the server a page at a time, with its first page kept on the phone: opened with no signal it shows what was last
 * downloaded and says so. Used for the orders (one list per filter), the approvals and the credit lists.
 */

import { ApiError } from "../api/client";
import { signInsEnded } from "../auth/signInLease";
import type { KvStore } from "../storage/kv";

export interface ListSnapshot<T> {
  phase: "loading" | "ready" | "error";
  items: T[];
  /** When these rows were downloaded, if they are the phone's saved copy because the server could not be reached. */
  savedAt: string | null;
  error: string | null;
  /** The server may have another page. */
  hasMore: boolean;
  loadingMore: boolean;
}

export interface CachedListDeps<T> {
  kv: KvStore;
  key: string;
  fetch: (offset: number) => Promise<T[]>;
  schema: { parse(data: unknown): T[] };
  id: (row: T) => string;
  pageSize: number;
  message: (err: unknown) => string;
  now: () => string;
  /** False once the sign-in that owns this list has ended, which can be before its screen is gone. */
  signedIn?: () => boolean;
}

const unreachable = (err: unknown) => err instanceof ApiError && (err.code === "network" || err.code === "timeout" || err.code === "server");

// The sign-in whose write last reached the phone, per copy, once every write so far has settled. A late refusal leaves a newer copy alone.
const onPhone = new Map<string, Promise<number>>();

export function createCachedList<T>({ kv, key, fetch, schema, id, pageSize, message, now, signedIn = () => true }: CachedListDeps<T>) {
  let snapshot: ListSnapshot<T> = { phase: "loading", items: [], savedAt: null, error: null, hasMore: false, loadingMore: false };
  // What a reader gets once the sign-in has ended: the rows belonged to it.
  const blank = snapshot;
  const listeners = new Set<() => void>();
  // A newer refresh wins over a slower older one.
  let generation = 0;
  // The account or location this list was made for has gone: it asks nothing more, and a reply still on its way changes nothing.
  let retired = false;
  let retirements = 0;
  /** Where the next page starts. shortcut: a row this version cannot read is not counted, so a page holding one reads as the last; count raw rows if a new server ever sends such rows. */
  let offset = 0;
  // Overlapping reads can share one refused refresh: the copy is dealt with once.
  let purged = false;

  const gone = () => retired || !signedIn();
  // Asked before every publish and every touch of the saved copy.
  const stale = (mine: number) => mine !== generation || !signedIn();

  const set = (next: Partial<ListSnapshot<T>>) => {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((l) => l());
  };

  async function saved(): Promise<{ at: string; items: T[] } | null> {
    try {
      const doc = JSON.parse((await kv.get(key)) ?? "null") as { at: string; items: unknown } | null;
      return doc && { at: doc.at, items: schema.parse(doc.items) };
    } catch {
      return null;
    }
  }

  async function refresh(): Promise<void> {
    if (gone()) return;
    const mine = ++generation;
    const era = signInsEnded();
    set({ loadingMore: false });
    try {
      const items = await fetch(0);
      if (stale(mine)) return;
      offset = items.length;
      set({ phase: "ready", items, savedAt: null, error: null, hasMore: items.length >= pageSize });
      // Credited only once it is on the phone: a write that fails leaves the earlier copy there.
      const before = onPhone.get(key) ?? Promise.resolve(0);
      const write = kv.set(key, JSON.stringify({ at: now(), items }));
      onPhone.set(key, write.then(() => era, () => before));
      await write;
    } catch (err) {
      if (stale(mine)) {
        // A refused refresh ends the sign-in before its list hears of it. The copy still goes, unless a later sign-in has written it since.
        if (err instanceof ApiError && err.code === "unauthorized" && !signedIn() && !purged) {
          purged = true;
          let by = 0;
          for (let seen: Promise<number> | undefined; seen !== onPhone.get(key); ) by = await (seen = onPhone.get(key))!;
          if (by <= era) await kv.delete(key).catch(() => undefined);
        }
        return;
      }
      if (!unreachable(err)) {
        // A refusal (a permission taken away) must not leave the old rows on screen or on the phone.
        await kv.delete(key).catch(() => undefined);
        if (!stale(mine)) set({ phase: "error", items: [], savedAt: null, error: message(err), hasMore: false });
        return;
      }
      // Rows already on screen stay; a fresh start falls back to the saved copy.
      const copy = await saved();
      if (stale(mine)) return;
      if (copy && snapshot.phase !== "ready") set({ phase: "ready", items: copy.items, savedAt: copy.at, error: message(err), hasMore: false });
      else if (copy) set({ savedAt: copy.at, error: message(err), hasMore: false });
      else set({ phase: snapshot.phase === "ready" ? "ready" : "error", error: message(err), hasMore: false });
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => (signedIn() ? snapshot : blank),
    refresh,
    retire() {
      retired = true;
      retirements++;
      generation++;
    },
    /** A check, taken now, that stays true until this list is next retired. A later revive does not turn it back. */
    lease() {
      const taken = retirements;
      return () => !gone() && taken === retirements;
    },
    revive() {
      retired = false;
    },
    async loadMore(): Promise<void> {
      if (gone() || !snapshot.hasMore || snapshot.loadingMore) return;
      const mine = ++generation;
      set({ loadingMore: true, error: null });
      try {
        const next = await fetch(offset);
        if (stale(mine)) return;
        offset += next.length;
        const known = new Set(snapshot.items.map(id));
        set({ items: [...snapshot.items, ...next.filter((r) => !known.has(id(r)))], hasMore: next.length >= pageSize, loadingMore: false });
      } catch (err) {
        if (!stale(mine)) set({ loadingMore: false, error: message(err) });
      }
    },
  };
}

export type CachedList<T> = ReturnType<typeof createCachedList<T>>;
