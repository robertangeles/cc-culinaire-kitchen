import { describe, it, expect, vi } from "vitest";
import type { KvStore } from "../storage/kv";
import { ApiError } from "../api/client";
import { signInEnded, signInLease, signInStarted } from "../auth/signInLease";
import { createCachedList, type CachedList } from "./cachedList";
import type { AuthUser } from "../api/auth";
import { createSecureTokenStore } from "../auth/secureTokenStore";
import { createOrders } from "./orders";
import type { OrdersApi } from "./ordersApi";

vi.mock("expo-secure-store", () => ({ setItemAsync: vi.fn(), getItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));

type Row = { id: string };
const memoryKv = (): KvStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), delete: async (k) => void data.delete(k) };
};
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));
const make = (fetch: (offset: number) => Promise<Row[]>, kv: KvStore = memoryKv(), pageSize = 2, signedIn?: () => boolean) =>
  createCachedList<Row>({ signedIn, kv, key: "k", fetch, schema: { parse: (d) => d as Row[] }, id: (r) => r.id, pageSize, message: (e) => (e instanceof Error ? e.message : "?"), now: () => "2026-11-25T08:00:00Z" });
const down = async () => { throw new ApiError("network"); };

describe("a list kept on the phone", () => {
  it("shows what the server sent", async () => {
    const list = make(async () => rows("a"));
    expect(list.getSnapshot().phase).toBe("loading");
    await list.refresh();
    expect(list.getSnapshot()).toMatchObject({ phase: "ready", items: rows("a"), savedAt: null, error: null, hasMore: false });
  });

  it("opened with no signal shows the last download, when it was made, and why", async () => {
    const kv = memoryKv();
    await make(async () => rows("a", "b"), kv).refresh();
    const later = make(down, kv);
    await later.refresh();
    expect(later.getSnapshot()).toMatchObject({ phase: "ready", items: rows("a", "b"), savedAt: "2026-11-25T08:00:00Z", error: "Can't reach the server. Try again.", hasMore: false });
  });

  it("with no signal and nothing saved is an error, and a damaged copy counts as nothing saved", async () => {
    const kv = memoryKv();
    kv.data.set("k", "{not json");
    const list = make(down, kv);
    await list.refresh();
    expect(list.getSnapshot()).toMatchObject({ phase: "error", items: [] });
  });

  it("keeps the rows on screen when only a refresh failed", async () => {
    const fetch = vi.fn(async () => rows("a"));
    const list = make(fetch);
    await list.refresh();
    fetch.mockImplementationOnce(down);
    await list.refresh();
    expect(list.getSnapshot()).toMatchObject({ phase: "ready", items: rows("a"), savedAt: "2026-11-25T08:00:00Z" });
  });

  it("forgets the rows, on screen and on the phone, when the server refuses them", async () => {
    const kv = memoryKv();
    const fetch = vi.fn(async () => rows("a"));
    const list = make(fetch, kv);
    await list.refresh();
    fetch.mockRejectedValueOnce(new ApiError("forbidden", "No access", 403));
    await list.refresh();
    expect(list.getSnapshot()).toMatchObject({ phase: "error", items: [], error: "No access" });
    expect(kv.data.has("k")).toBe(false);
  });

  it("adds the next page, each row once, and stops at a short one", async () => {
    const fetch = vi.fn(async (offset: number) => (offset === 0 ? rows("a", "b") : rows("b", "c").slice(0, offset === 2 ? 2 : 0)));
    const list = make(fetch);
    await list.refresh();
    expect(list.getSnapshot().hasMore).toBe(true);
    await list.loadMore();
    expect(list.getSnapshot().items.map((r) => r.id)).toEqual(["a", "b", "c"]);
    await list.loadMore();
    expect(fetch).toHaveBeenLastCalledWith(4);
    expect(list.getSnapshot().hasMore).toBe(false);
    await list.loadMore();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("a newer refresh wins over a slower older one", async () => {
    let slow!: (r: Row[]) => void;
    const fetch = vi.fn().mockReturnValueOnce(new Promise<Row[]>((r) => (slow = r))).mockResolvedValueOnce(rows("new"));
    const list = make(fetch);
    const first = list.refresh();
    await list.refresh();
    slow(rows("old"));
    await first;
    expect(list.getSnapshot().items).toEqual(rows("new"));
  });
});

describe("a refused refresh heard after its sign-in ended", () => {
  // A list still live also deletes after its own failed write, hence two.
  it.each([["succeeds", false, 0], ["succeeds", true, 0], ["fails", false, 2], ["fails", true, 1]])("waits for a later write that %s (its list retired: %s)", async (outcome, retired, deletes) => {
    // A live sign-in's list, its copy saved by a normal write. Its next read waits for `refuse`.
    signInStarted();
    const kv = memoryKv();
    let refuse!: () => void;
    const late = new Promise<Row[]>((_, no) => (refuse = () => no(new ApiError("unauthorized"))));
    const list = make(vi.fn(() => late).mockResolvedValueOnce(rows("old")), kv, 2, signInLease());
    await list.refresh();
    kv.data.set("unrelated", "kept");
    const remove = vi.spyOn(kv, "delete");
    const run = list.refresh();
    signInEnded();
    signInStarted();
    const set = kv.set;
    let finish: (() => void) | undefined;
    kv.set = (k, v) => new Promise((ok, no) => (finish = () => (outcome === "fails" ? no(new Error("disk full")) : ok(set(k, v)))));
    const next = make(async () => rows("new"), kv, 2, signInLease());
    const writing = next.refresh();
    await vi.waitFor(() => expect(finish).toBeDefined());
    if (retired) next.retire();
    refuse();
    await new Promise((r) => setTimeout(r));
    expect(remove).not.toHaveBeenCalled();
    finish!();
    await Promise.all([run, writing]);
    expect(remove.mock.calls).toEqual(Array(deletes).fill(["k"]));
    const offline = make(down, kv);
    await offline.refresh();
    expect(offline.getSnapshot().items).toEqual(outcome === "fails" ? [] : rows("new"));
    expect(kv.data.get("unrelated")).toBe("kept");
  });
});

describe("a refusal, while the phone has not finished deleting", () => {
  // The old sign-in saved O. The new one has O and N, and its save is held. A list of each kind is then open.
  it.each(["succeeds", "fails"])("hides the refused copy at once, and the held save %s", async (outcome) => {
    signInStarted();
    const kv = memoryKv();
    let refuse!: () => void;
    const late = new Promise<Row[]>((_, no) => (refuse = () => no(new ApiError("unauthorized"))));
    const old = make(vi.fn(() => late).mockResolvedValueOnce(rows("O")), kv, 2, signInLease());
    await old.refresh();
    const run = old.refresh();
    signInEnded();
    signInStarted();
    const shown = make(down, kv);
    await shown.refresh();
    const set = kv.set;
    let finish: (() => void) | undefined;
    kv.set = (k, v) => new Promise((ok, no) => (finish = () => (outcome === "fails" ? no(new Error("disk full")) : ok(set(k, v)))));
    const fetch = vi.fn(async () => rows("O", "N"));
    const live = make(fetch, kv, 3, signInLease());
    const writing = live.refresh();
    await vi.waitFor(() => expect(finish).toBeDefined());
    fetch.mockImplementationOnce(down);
    await live.refresh();
    expect(live.getSnapshot().savedAt).not.toBeNull();
    // A read already out when the refusal lands, still holding the old copy when it comes back.
    const get = kv.get;
    const copy = await get("k");
    let answer: (() => void) | undefined;
    kv.get = () => new Promise((ok) => (answer = () => ok(copy)));
    const outstanding = make(down, kv);
    const reading = outstanding.refresh();
    await vi.waitFor(() => expect(answer).toBeDefined());
    kv.get = get;

    refuse();
    await new Promise((r) => setTimeout(r));
    const fresh = make(down, kv);
    await fresh.refresh();
    const unavailable = { phase: "error", items: [], savedAt: null, error: "Can't reach the server. Try again." };
    [fresh, shown].forEach((l) => expect(l.getSnapshot()).toMatchObject(unavailable));
    // A read begun after the refusal, also answered with the old copy.
    const answerFirst = answer!;
    answer = undefined;
    kv.get = () => new Promise((ok) => (answer = () => ok(copy)));
    const begunBarred = make(down, kv);
    const readingBarred = begunBarred.refresh();
    await vi.waitFor(() => expect(answer).toBeDefined());
    kv.get = get;
    expect(live.getSnapshot()).toMatchObject({ phase: "ready", items: rows("O", "N"), savedAt: null });
    // Offline again: the rows stay, and the refused copy lends them neither rows nor a time.
    fetch.mockImplementationOnce(down);
    await live.refresh();
    expect(live.getSnapshot()).toMatchObject({ phase: "ready", items: rows("O", "N"), savedAt: null });

    finish!();
    await Promise.all([run, writing]);
    // Both old answers come back only now, when a successful save has already lifted the bar.
    answerFirst();
    answer!();
    await Promise.all([reading, readingBarred]);
    [outstanding, begunBarred].forEach((l) => expect(l.getSnapshot()).toMatchObject(unavailable));
    const after = make(down, kv);
    await after.refresh();
    expect(after.getSnapshot().items).toEqual(outcome === "fails" ? [] : rows("O", "N"));
  });

  it("hides a copy refused while signed in before the delete has finished", async () => {
    const kv = memoryKv();
    const fetch = vi.fn(async () => rows("O"));
    const list = make(fetch, kv);
    await list.refresh();
    const shown = make(down, kv);
    await shown.refresh();
    let finish: (() => void) | undefined;
    kv.delete = () => new Promise((ok) => (finish = ok));
    // Another list's save of the same copy is still out when the refusal arrives, and lands before the delete does.
    const set = kv.set;
    let commit: (() => void) | undefined;
    kv.set = (k, v) => new Promise((ok) => (commit = () => ok(set(k, v))));
    const writing = make(fetch, kv).refresh();
    await vi.waitFor(() => expect(commit).toBeDefined());
    fetch.mockRejectedValueOnce(new ApiError("forbidden", "No access", 403));
    const refused = list.refresh();
    await new Promise((r) => setTimeout(r));
    commit!();
    await vi.waitFor(() => expect(finish).toBeDefined());
    const fresh = make(down, kv);
    await fresh.refresh();
    [list, shown, fresh].forEach((l) => expect(l.getSnapshot()).toMatchObject({ phase: "error", items: [] }));
    finish!();
    await Promise.all([refused, writing]);
  });

  it("leaves a write still waiting its turn off the phone once its sign-in has ended", async () => {
    signInStarted();
    const kv = memoryKv();
    let finish: (() => void) | undefined;
    const write = vi.fn(() => new Promise<void>((ok) => (finish = ok)));
    kv.set = write;
    const runs = [1, 2].map(() => make(async () => rows("O"), kv, 2, signInLease()).refresh());
    await vi.waitFor(() => expect(finish).toBeDefined());
    signInEnded();
    finish!();
    await Promise.all(runs);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("tells a screen of the ended sign-in at once, whether its rows were live or saved", async () => {
    signInStarted();
    const kv = memoryKv();
    let refuse!: () => void;
    const late = new Promise<Row[]>((_, no) => (refuse = () => no(new ApiError("unauthorized"))));
    const live = make(vi.fn(() => late).mockResolvedValueOnce(rows("O")), kv, 2, signInLease());
    await live.refresh();
    const saved = make(down, kv, 2, signInLease());
    await saved.refresh();
    const seen = [live, saved].map((l) => {
      const shown = { items: l.getSnapshot().items };
      l.subscribe(() => (shown.items = l.getSnapshot().items));
      return shown;
    });
    const run = live.refresh();
    signInEnded();
    refuse();
    await run;
    expect(seen).toEqual([{ items: [] }, { items: [] }]);
  });

  it("holds only its own copy behind a stalled write, and a restart reads what the phone last committed", async () => {
    const kv = memoryKv();
    const fetch = vi.fn(async () => rows("O"));
    const list = make(fetch, kv);
    await list.refresh();
    const set = kv.set;
    let finish: (() => void) | undefined;
    kv.set = (k, v) => (k === "k" ? new Promise((ok) => (finish = () => ok(set(k, v)))) : set(k, v));
    const stalled = make(fetch, kv).refresh();
    await vi.waitFor(() => expect(finish).toBeDefined());
    fetch.mockRejectedValueOnce(new ApiError("forbidden", "No access", 403));
    const refused = list.refresh();
    const offline = async (store: KvStore, key = "k") => {
      const next = createCachedList<Row>({ kv: store, key, fetch: down, schema: { parse: (d) => d as Row[] }, id: (r) => r.id, pageSize: 2, message: () => "down", now: () => "now" });
      await next.refresh();
      return next.getSnapshot().items;
    };
    await createCachedList<Row>({ kv, key: "other", fetch: async () => rows("U"), schema: { parse: (d) => d as Row[] }, id: (r) => r.id, pageSize: 2, message: () => "", now: () => "now" }).refresh();
    expect(await offline(kv)).toEqual([]);
    expect(await offline(kv, "other")).toEqual(rows("U"));
    // Closed here, before the delete had its turn. The bar is memory only, so a new run reads the old copy: nothing is stored to stop it.
    expect(await offline({ ...kv })).toEqual(rows("O"));
    finish!();
    await Promise.all([stalled, refused]);
    expect(await offline({ ...kv })).toEqual([]);
  });

  it("is blank in every Orders list from the real token clear", async () => {
    signInStarted();
    const one = async () => [{ poId: "P", discrepancyId: "D", creditNoteId: "C", supplierId: "S" }];
    const api = { list: one, discrepancies: one, creditNotes: one, suppliers: one, suggestions: one } as unknown as OrdersApi;
    const user = { userId: 1, roles: [], permissions: [] } as unknown as AuthUser;
    const ctx = createOrders({ api, kv: memoryKv(), user, locationId: "L1", now: () => "now" });
    const lists: CachedList<unknown>[] = [ctx.list("All"), ctx.approvals, ctx.discrepancies, ctx.credits, ctx.suppliers, ctx.suggestions];
    await Promise.all(lists.map((l) => l.refresh()));
    expect(lists.map((l) => l.getSnapshot().items.length)).toEqual([1, 1, 1, 1, 1, 1]);
    await createSecureTokenStore().clear();
    expect(lists.map((l) => l.getSnapshot().items.length)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("writes one copy in the order asked, so an earlier slow write cannot land last", async () => {
    const kv = memoryKv();
    const set = kv.set;
    const held: Array<() => void> = [];
    kv.set = (k, v) => new Promise((ok) => held.push(() => ok(set(k, v))));
    const first = make(async () => rows("first"), kv).refresh();
    const second = make(async () => rows("second"), kv).refresh();
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await new Promise((r) => setTimeout(r));
    expect(held).toHaveLength(1);
    held[0]!();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!();
    await Promise.all([first, second]);
    expect(kv.data.get("k")).toContain("second");
  });
});
