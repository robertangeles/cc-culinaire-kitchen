import { describe, it, expect, vi } from "vitest";
import type { OrderSummary } from "@culinaire/shared/schemas/purchasing";
import type { AuthUser } from "../api/auth";
import type { KvStore } from "../storage/kv";
import { ApiError } from "../api/client";
import { createCachedList } from "./cachedList";
import { createOrders } from "./orders";
import type { OrdersApi } from "./ordersApi";
import { FILTERS } from "./orderView";

type Row = { id: string };
const memoryKv = (): KvStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), delete: async (k) => void data.delete(k) };
};
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));
const make = (fetch: (offset: number) => Promise<Row[]>, kv: KvStore = memoryKv(), pageSize = 2) =>
  createCachedList<Row>({ kv, key: "k", fetch, schema: { parse: (d) => d as Row[] }, id: (r) => r.id, pageSize, message: (e) => (e instanceof Error ? e.message : "?"), now: () => "2026-11-25T08:00:00Z" });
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

describe("a refused list is shown to nobody", () => {
  const no = () => new ApiError("forbidden", "No access", 403);
  const gate = <T,>() => {
    let open!: (v: T) => void;
    let fail!: (e: unknown) => void;
    const wait = new Promise<T>((res, rej) => ((open = res), (fail = rej)));
    return { wait, open, fail };
  };
  /** Two lists that the server refuses together, as two filters of the orders are. */
  const pair = async (kv = memoryKv()) => {
    const of = (key: string, fetch: (offset: number) => Promise<Row[]>) =>
      createCachedList<Row>({ kv, key, refusedWith: ["a", "b"], fetch, schema: { parse: (d) => d as Row[] }, id: (r) => r.id, pageSize: 1, message: (e) => (e as Error).message, now: () => "2026-11-25T08:00:00Z" });
    const fetchA = vi.fn(async (_: number) => rows("a"));
    const fetchB = vi.fn(async (_: number) => rows("b"));
    const a = of("a", fetchA);
    const b = of("b", fetchB);
    await a.refresh();
    await b.refresh();
    return { kv, of, a, b, fetchA, fetchB };
  };
  const shown = { phase: "error", items: [], savedAt: null, hasMore: false };

  it("blanks and deletes every list refused with it, at once, and offline brings nothing back", async () => {
    const { kv, of, a, b, fetchA, fetchB } = await pair();
    fetchA.mockRejectedValueOnce(no());
    await a.refresh();
    expect(b.getSnapshot()).toMatchObject({ ...shown, error: "No access" });
    expect(kv.data.size).toBe(0);
    for (const list of [a, b, of("b", down)]) {
      fetchA.mockImplementationOnce(down);
      fetchB.mockImplementationOnce(down);
      await list.refresh();
      expect(list.getSnapshot()).toMatchObject(shown);
    }
  });

  it("hides the copy even when the phone cannot delete it", async () => {
    const kv = memoryKv();
    kv.delete = () => Promise.reject(new Error("disk"));
    const { of, a, fetchA } = await pair(kv);
    fetchA.mockRejectedValueOnce(no());
    await a.refresh();
    const later = of("b", down);
    await later.refresh();
    expect(later.getSnapshot()).toMatchObject(shown);
  });

  it("drops an offline read, a reply and a next page that were already out", async () => {
    const { kv, of, a, b, fetchA, fetchB } = await pair();
    const disk = gate<string | null>();
    const old = kv.data.get("b")!;
    const offline = of("b", down);
    vi.spyOn(kv, "get").mockReturnValueOnce(disk.wait);
    const reading = offline.refresh();
    const reply = gate<Row[]>();
    fetchB.mockReturnValueOnce(reply.wait);
    const asking = b.refresh();
    const page = gate<Row[]>();
    fetchA.mockReturnValueOnce(page.wait);
    const paging = a.loadMore();
    await of("a", async () => { throw no(); }).refresh();
    disk.open(old);
    reply.open(rows("late"));
    page.open(rows("late"));
    await Promise.all([reading, asking, paging]);
    for (const list of [a, b, offline]) expect(list.getSnapshot()).toMatchObject(shown);
    expect(kv.data.size).toBe(0);
  });

  it("removes a copy whose write was still out when the refusal came", async () => {
    const { kv, a, b, fetchA } = await pair();
    const write = gate<void>();
    vi.spyOn(kv, "set").mockImplementationOnce(async (k, v) => {
      await write.wait;
      kv.data.set(k, v);
    });
    const saving = b.refresh();
    await vi.waitFor(() => expect(kv.set).toHaveBeenCalled());
    fetchA.mockRejectedValueOnce(no());
    await a.refresh();
    write.open();
    await saving;
    expect(kv.data.size).toBe(0);
  });

  it("acts on a refusal that a newer request overtook, and on a refused next page", async () => {
    const first = await pair();
    const slow = gate<Row[]>();
    first.fetchA.mockReturnValueOnce(slow.wait).mockImplementationOnce(down);
    const older = first.a.refresh();
    await first.a.refresh();
    slow.fail(no());
    await older;
    expect(first.a.getSnapshot()).toMatchObject(shown);

    const second = await pair();
    second.fetchA.mockRejectedValueOnce(no());
    await second.a.loadMore();
    expect(second.b.getSnapshot()).toMatchObject(shown);
    expect(second.kv.data.size).toBe(0);
  });

  it("reads the copy again once the server has sent the list again", async () => {
    const { of, a, fetchA } = await pair();
    fetchA.mockRejectedValueOnce(no());
    await a.refresh();
    await a.refresh();
    const later = of("a", down);
    await later.refresh();
    expect(later.getSnapshot()).toMatchObject({ phase: "ready", items: rows("a") });
  });

  it("hides every order filter and Approvals from someone removed from the organisation (400, code FORBIDDEN)", async () => {
    const kv = memoryKv();
    const list = vi.fn(async (): Promise<OrderSummary[]> => [{ poId: "p1" } as OrderSummary]);
    const user = { userId: 1, roles: [], permissions: [] } as unknown as AuthUser;
    const orders = createOrders({ api: { list } as unknown as OrdersApi, kv, user, locationId: "l1", now: () => "2026-11-25T08:00:00Z" });
    const all = [...FILTERS.map((f) => orders.list(f.label)), orders.approvals];
    for (const one of all) await one.refresh();
    expect(kv.data.size).toBe(all.length);

    list.mockRejectedValueOnce(new ApiError("bad_request", "You are not a member of any organisation", 400, undefined, "FORBIDDEN"));
    await all[0]!.refresh();
    const nothing = () => all.forEach((one) => expect(one.getSnapshot()).toMatchObject({ phase: "error", items: [] }));
    nothing();
    expect(kv.data.size).toBe(0);

    list.mockImplementation(down);
    for (const one of all) await one.refresh();
    nothing();
  });
});
