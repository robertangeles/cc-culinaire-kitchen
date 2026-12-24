/**
 * A list read from the server a page at a time, with its first page kept on the phone: opened with no signal it shows what was last
 * downloaded and says so. Used for the orders (one list per filter), the approvals and the credit lists.
 */

import { ApiError } from "../api/client";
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
  /** The saved copies the server refuses together with this one (its own included). Left out: this copy alone. */
  refusedWith?: string[];
}

const unreachable = (err: unknown) => err instanceof ApiError && (err.code === "network" || err.code === "timeout" || err.code === "server");
// Someone removed from the organisation is told so with a 400 and the code FORBIDDEN, not with a 403.
const denied = (err: unknown) => err instanceof ApiError && (err.code === "unauthorized" || err.code === "forbidden" || err.hasCode("FORBIDDEN"));

/** What the server has refused, for as long as the app runs: it outlives the lists, which are remade when permissions change. */
type Refused = { count: number; barred: Set<string>; lists: Set<(why: string) => void> };
const refusals = new WeakMap<KvStore, Map<string, Refused>>();
function refusalsFor(kv: KvStore, name: string) {
  const all = refusals.get(kv) ?? new Map<string, Refused>();
  refusals.set(kv, all);
  const one: Refused = all.get(name) ?? { count: 0, barred: new Set(), lists: new Set() };
  all.set(name, one);
  return one;
}

export function createCachedList<T>({ kv, key, fetch, schema, id, pageSize, message, now, refusedWith = [key] }: CachedListDeps<T>) {
  let snapshot: ListSnapshot<T> = { phase: "loading", items: [], savedAt: null, error: null, hasMore: false, loadingMore: false };
  const listeners = new Set<() => void>();
  // A newer refresh wins over a slower older one.
  let generation = 0;
  // The account or location this list was made for has gone: it asks nothing more, and a reply still on its way changes nothing.
  let retired = false;
  let retirements = 0;
  /** Where the next page starts. shortcut: a row this version cannot read is not counted, so a page holding one reads as the last; count raw rows if a new server ever sends such rows. */
  let offset = 0;

  const set = (next: Partial<ListSnapshot<T>>) => {
    snapshot = { ...snapshot, ...next };
    listeners.forEach((l) => l());
  };

  // shortcut: a list remade after a permission change leaves its old entry here until the app closes; a handful at most.
  const shared = refusalsFor(kv, refusedWith.join(" "));
  shared.lists.add((why) => set({ phase: "error", items: [], savedAt: null, error: why, hasMore: false, loadingMore: false }));

  /** The server said no: at once nobody shows or reads these rows, and then they leave the phone. */
  async function refuse(why: string) {
    shared.count++;
    refusedWith.forEach((k) => shared.barred.add(k));
    shared.lists.forEach((drop) => drop(why));
    await Promise.all(refusedWith.map((k) => kv.delete(k).catch(() => undefined)));
  }

  async function saved(): Promise<{ at: string; items: T[] } | null> {
    try {
      const doc = JSON.parse((await kv.get(key)) ?? "null") as { at: string; items: unknown } | null;
      return doc && { at: doc.at, items: schema.parse(doc.items) };
    } catch {
      return null;
    }
  }

  async function refresh(): Promise<void> {
    if (retired) return;
    const mine = ++generation;
    const seen = shared.count;
    // A newer request, or a refusal since this one was asked: its answer is not used.
    const outdated = () => mine !== generation || seen !== shared.count;
    set({ loadingMore: false });
    try {
      const items = await fetch(0);
      if (outdated()) return;
      offset = items.length;
      set({ phase: "ready", items, savedAt: null, error: null, hasMore: items.length >= pageSize });
      await kv.set(key, JSON.stringify({ at: now(), items }));
      // A copy saved after the last refusal may be read again. One refused while it was being written is removed.
      if (seen === shared.count) shared.barred.delete(key);
      else await kv.delete(key).catch(() => undefined);
    } catch (err) {
      // Heard even when a newer request is out: a refusal is never too old to act on.
      if (denied(err) && !retired) return refuse(message(err));
      if (outdated()) return;
      if (!unreachable(err)) {
        // Any other rejection must not leave the old rows on screen or on the phone either.
        shared.barred.add(key);
        await kv.delete(key).catch(() => undefined);
        if (!outdated()) set({ phase: "error", items: [], savedAt: null, error: message(err), hasMore: false });
        return;
      }
      // Rows already on screen stay; a fresh start falls back to the saved copy.
      const copy = shared.barred.has(key) ? null : await saved();
      if (outdated()) return;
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
    getSnapshot: () => snapshot,
    refresh,
    retire() {
      retired = true;
      retirements++;
      generation++;
    },
    /** A check, taken now, that stays true until this list is next retired. A later revive does not turn it back. */
    lease() {
      const taken = retirements;
      return () => !retired && taken === retirements;
    },
    revive() {
      retired = false;
    },
    async loadMore(): Promise<void> {
      if (!snapshot.hasMore || snapshot.loadingMore) return;
      const mine = ++generation;
      const seen = shared.count;
      set({ loadingMore: true, error: null });
      try {
        const next = await fetch(offset);
        if (mine !== generation || seen !== shared.count) return;
        offset += next.length;
        const known = new Set(snapshot.items.map(id));
        set({ items: [...snapshot.items, ...next.filter((r) => !known.has(id(r)))], hasMore: next.length >= pageSize, loadingMore: false });
      } catch (err) {
        if (denied(err) && !retired) return refuse(message(err));
        if (mine === generation) set({ loadingMore: false, error: message(err) });
      }
    },
  };
}

export type CachedList<T> = ReturnType<typeof createCachedList<T>>;
