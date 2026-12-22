// @vitest-environment jsdom
/** Every cached orders list stops with its owner, through the real provider's cleanup. Made-up rows, a fake request and a fake store. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { ApiError } from "../src/api/client";
import type { CachedList } from "../src/orders/cachedList";
import type { OrdersCtx } from "../src/orders/orders";
import { OrdersProvider, useOrders } from "../src/orders/OrdersProvider";
import { FILTERS } from "../src/orders/orderView";
import { admin } from "./ordersHarness";

const request = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => new Map<string, string>());
const kv = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock("../src/runtime/appContext", () => ({ useSession: () => null, session: {}, client: { request } }));
vi.mock("../src/storage/kv", () => ({ sqliteKv: kv }));

// A full page, in the shape of every reply: suggestions read `.suppliers`.
const page = Array.from({ length: 50 }, (_, i) => ({ poId: `P${i}`, discrepancyId: `d${i}` }));
const reply = Object.assign(page, { suppliers: page });
const held = <T,>() => {
  let ok!: (v: T) => void, no!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((ok = a), (no = b)));
  return { promise, ok, no };
};

beforeEach(() => {
  stored.clear();
  request.mockReset().mockResolvedValue(reply);
  kv.get.mockReset().mockImplementation(async (k: string) => stored.get(k) ?? null);
  kv.set.mockReset().mockImplementation(async (k: string, v: string) => void stored.set(k, v));
  kv.delete.mockReset().mockImplementation(async (k: string) => void stored.delete(k));
});

function mount() {
  let ctx!: OrdersCtx;
  const Probe = () => ((ctx = useOrders()), null);
  const at = (locationId = "L1", user = admin) => (
    <OrdersProvider user={user} locationId={locationId}>
      <Probe />
    </OrdersProvider>
  );
  const view = render(at());
  return { view, at, ctx: () => ctx };
}

const leaving = {
  "sign-out": (m: ReturnType<typeof mount>) => m.view.unmount(),
  "another sign-in": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L1", { ...admin, userId: 2 })),
  "changed permissions": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L1", { ...admin, permissions: ["purchasing:draft"] })),
  "another location": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L2")),
};

const lists: Array<[string, boolean, (c: OrdersCtx) => CachedList<unknown>]> = [
  ...FILTERS.map((f): [string, boolean, (c: OrdersCtx) => CachedList<unknown>] => [`filter ${f.label}`, true, (c) => c.list(f.label)]),
  ["approvals", true, (c) => c.approvals],
  ["discrepancies", true, (c) => c.discrepancies],
  ["credits", false, (c) => c.credits],
  ["suggestions", false, (c) => c.suggestions],
  ["suppliers", false, (c) => c.suppliers],
];

describe.each(lists)("%s", (_name, pages, pick) => {
  it.each(Object.keys(leaving) as Array<keyof typeof leaving>)("after %s, the old context asks and stores nothing", async (how) => {
    const m = mount();
    const old = m.ctx();
    await act(async () => leaving[how](m));
    request.mockClear();
    kv.get.mockClear();
    kv.set.mockClear();
    // First asked for here, so a filter is made after its context was left.
    await act(async () => pick(old).refresh());
    await act(async () => pick(old).loadMore());
    expect([request.mock.calls.length, kv.get.mock.calls.length, kv.set.mock.calls.length, kv.delete.mock.calls.length]).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ["success", (r: ReturnType<typeof held>) => r.ok(reply)],
    ["refusal", (r: ReturnType<typeof held>) => r.no(new ApiError("forbidden"))],
    ["offline failure", (r: ReturnType<typeof held>) => r.no(new ApiError("network"))],
  ])("a late %s changes nothing, on screen or for the next owner of the same copy", async (_reply, finish) => {
    const m = mount();
    const late = held();
    request.mockReturnValueOnce(late.promise);
    const list = pick(m.ctx());
    const run = list.refresh();
    m.view.unmount();
    await pick(mount().ctx()).refresh();
    const copy = [...stored];
    kv.get.mockClear();
    kv.set.mockClear();
    await act(async () => (finish(late), run));
    expect(list.getSnapshot()).toMatchObject({ phase: "loading", items: [] });
    expect([kv.get.mock.calls.length, kv.set.mock.calls.length, kv.delete.mock.calls.length]).toEqual([0, 0, 0]);
    expect([...stored]).toEqual(copy);
  });

  it("an offline copy read after leaving is not shown", async () => {
    const m = mount();
    const read = held<string>();
    kv.get.mockReturnValueOnce(read.promise);
    request.mockRejectedValueOnce(new ApiError("network"));
    const list = pick(m.ctx());
    const run = list.refresh();
    await act(async () => {});
    m.view.unmount();
    await act(async () => (read.ok(JSON.stringify({ at: "2026-11-25T08:00:00Z", items: [] })), run));
    expect(list.getSnapshot()).toMatchObject({ phase: "loading", savedAt: null });
  });

  it("the current owner still falls back offline" + (pages ? " and pages" : ""), async () => {
    const list = pick(mount().ctx());
    if (pages) {
      await list.refresh();
      await list.loadMore();
      expect(request).toHaveBeenCalledTimes(2);
      cleanup();
    }
    stored.clear();
    request.mockResolvedValueOnce(Object.assign([], { suppliers: [] })).mockRejectedValueOnce(new ApiError("network"));
    await pick(mount().ctx()).refresh();
    const next = pick(mount().ctx());
    await next.refresh();
    expect(next.getSnapshot()).toMatchObject({ phase: "ready", savedAt: expect.any(String) });
  });
});
