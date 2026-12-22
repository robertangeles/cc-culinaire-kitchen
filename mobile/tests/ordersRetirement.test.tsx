// @vitest-environment jsdom
/** Every cached orders list stops with its owner: at the provider's cleanup, and at the token clear before it. Made-up rows, a fake request and fake stores. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSyncExternalStore, type ReactNode } from "react";
import { render, screen, act, cleanup } from "@testing-library/react";
import { createAuthApi } from "../src/api/auth";
import { ApiError, type ApiClient } from "../src/api/client";
import { createSecureTokenStore } from "../src/auth/secureTokenStore";
import { createSession } from "../src/auth/session";
import type { CachedList } from "../src/orders/cachedList";
import type { OrdersCtx } from "../src/orders/orders";
import { OrdersProvider, useOrders } from "../src/orders/OrdersProvider";
import { FILTERS } from "../src/orders/orderView";
import { LockContextProvider } from "../src/lock/LockProvider";
import { admin, confirm, discrepancy, order } from "./ordersHarness";
import { returnToScreen, searchParams } from "../testing/mocks";
import Orders from "../app/(app)/(orders)/index";
import CreditNoteEntry from "../app/(app)/(orders)/credit-note-entry";
import Suppliers from "../app/(app)/(orders)/suppliers";

const request = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => new Map<string, string>());
const kv = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
const shown = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("../src/runtime/appContext", () => ({ useSession: () => shown.session, session: {}, client: { request } }));
vi.mock("../src/storage/kv", () => ({ sqliteKv: kv }));
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => "made-up", setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

// A full page, in the shape of every reply: suggestions read `.suppliers`.
const page = Array.from({ length: 50 }, (_, i) => ({ poId: `P${i}`, discrepancyId: `d${i}` }));
const reply = Object.assign(page, { suppliers: page });
const held = <T,>() => {
  let ok!: (v: T) => void, no!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((ok = a), (no = b)));
  return { promise, ok, no };
};
const calls = () => [request, kv.get, kv.set, kv.delete].map((f) => f.mock.calls.length);
const forget = () => [request, kv.get, kv.set, kv.delete].forEach((f) => f.mockClear());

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
  const at = (locationId = "L1", user = admin) => <OrdersProvider user={user} locationId={locationId}><Probe /></OrdersProvider>;
  return { view: render(at()), at, ctx: () => ctx };
}
const leaving = {
  "sign-out": (m: ReturnType<typeof mount>) => m.view.unmount(),
  "another sign-in": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L1", { ...admin, userId: 2 })),
  "changed permissions": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L1", { ...admin, permissions: ["purchasing:draft"] })),
  "another location": (m: ReturnType<typeof mount>) => m.view.rerender(m.at("L2")),
};
type Pick = (c: OrdersCtx) => CachedList<unknown>;
const lists: Array<[string, boolean, Pick]> = [
  ...FILTERS.map((f): [string, boolean, Pick] => [`filter ${f.label}`, true, (c) => c.list(f.label)]),
  ...(["approvals", "discrepancies", "credits", "suggestions", "suppliers"] as const).map((n, i): [string, boolean, Pick] => [n, i < 2, (c) => c[n]]),
];

describe.each(lists)("%s", (_name, pages, pick) => {
  it.each(Object.keys(leaving) as Array<keyof typeof leaving>)("after %s, the old context asks and stores nothing", async (how) => {
    const m = mount();
    const old = m.ctx();
    await act(async () => leaving[how](m));
    forget();
    // First asked for here, so a filter is made after its context was left.
    await act(async () => pick(old).refresh());
    await act(async () => pick(old).loadMore());
    expect(calls()).toEqual([0, 0, 0, 0]);
  });
  it.each([["success", (r: ReturnType<typeof held>) => r.ok(reply)], ["refusal", (r: ReturnType<typeof held>) => r.no(new ApiError("forbidden"))], ["offline failure", (r: ReturnType<typeof held>) => r.no(new ApiError("network"))]])("a late %s changes nothing, on screen or for the next owner of the same copy", async (_reply, finish) => {
    const m = mount(), late = held();
    request.mockReturnValueOnce(late.promise);
    const list = pick(m.ctx()), run = list.refresh();
    m.view.unmount();
    await pick(mount().ctx()).refresh();
    const copy = [...stored];
    forget();
    await act(async () => (finish(late), run));
    expect(list.getSnapshot()).toMatchObject({ phase: "loading", items: [] });
    expect(calls()).toEqual([0, 0, 0, 0]);
    expect([...stored]).toEqual(copy);
  });
  it("an offline copy read after leaving is not shown", async () => {
    const m = mount(), read = held<string>();
    kv.get.mockReturnValueOnce(read.promise);
    request.mockRejectedValueOnce(new ApiError("network"));
    const list = pick(m.ctx()), run = list.refresh();
    await act(async () => {});
    m.view.unmount();
    await act(async () => (read.ok(JSON.stringify({ at: "2026-11-25T08:00:00Z", items: [] })), run));
    expect(list.getSnapshot()).toMatchObject({ phase: "loading", savedAt: null });
  });
  it("the current owner still falls back offline" + (pages ? " and pages, until it leaves with another page waiting" : ""), async () => {
    const list = pick(mount().ctx());
    if (pages) {
      await list.refresh();
      expect(list.getSnapshot().hasMore).toBe(true);
      await list.loadMore();
      cleanup();
      await act(async () => list.loadMore());
      expect(request).toHaveBeenCalledTimes(2);
      expect(list.getSnapshot()).toMatchObject({ hasMore: true, loadingMore: false });
    }
    stored.clear();
    request.mockResolvedValueOnce(Object.assign([], { suppliers: [] })).mockRejectedValueOnce(new ApiError("network"));
    await pick(mount().ctx()).refresh();
    const next = pick(mount().ctx());
    await next.refresh();
    expect(next.getSnapshot()).toMatchObject({ phase: "ready", savedAt: expect.any(String) });
  });
});

// The real session and token store. The saved-user cleanup is held, so the session still says "ready" and the screens stay up.
const location = { storeLocationId: "L1", locationName: "Main" };
async function signedIn(screens?: ReactNode, replies: (path: string) => unknown = () => reply) {
  request.mockImplementation(async (_method: string, path: string): Promise<unknown> => {
    if (path === "/api/auth/login") return { user: admin, tokens: { accessToken: "a", refreshToken: "r" } };
    if (path === "/api/users/location-context") return { locations: [location], selectedLocationId: "L1" };
    return replies(path);
  });
  const tokenStore = createSecureTokenStore();
  const cleanupHeld = held<void>();
  const snapshots = { load: async () => null, save: async (s: unknown) => (s ? undefined : cleanupHeld.promise) };
  const session = createSession({ api: createAuthApi({ request } as unknown as ApiClient, tokenStore), hasTokens: async () => false, snapshots });
  await session.signIn("chef@example.test", "made-up");
  let ctx: OrdersCtx | undefined;
  const Probe = () => ((ctx = useOrders()), null);
  const App = () => {
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const { state } = (shown.session = snapshot);
    return state.phase === "ready" ? <OrdersProvider user={state.user} locationId={state.location.storeLocationId}><Probe />{screens}</OrdersProvider> : null;
  };
  render(<App />, { wrapper: ({ children }) => <LockContextProvider value={{ confirm }}>{children}</LockContextProvider> });
  return { session, tokenStore, cleanupHeld, ctx: () => ctx! };
}
const endings = {
  "sign-out": (s: Awaited<ReturnType<typeof signedIn>>) => void s.session.signOut(),
  "account deletion": (s: Awaited<ReturnType<typeof signedIn>>) => void s.session.accountDeleted(),
  // What the API client does when the server refuses the refresh, before it tells the session.
  "a refused refresh": (s: Awaited<ReturnType<typeof signedIn>>) => void s.tokenStore.clear(),
};

describe.each(lists)("%s, while the sign-in is ending", (_name, pages, pick) => {
  it.each(Object.keys(endings) as Array<keyof typeof endings>)("%s: nothing is asked, shown, stored or deleted", async (how) => {
    const s = await signedIn();
    const list = pick(s.ctx());
    await act(async () => list.refresh());
    expect(list.getSnapshot()).toMatchObject({ phase: "ready", hasMore: pages });
    // A second copy with its next page still to ask for, and two more for replies on their way.
    const [idle, other, third] = [0, 1, 2].map(() => pick(mount().ctx()));
    await act(async () => idle.refresh());
    expect(idle.getSnapshot().hasMore).toBe(pages);
    // Three replies on their way: a later page, a refusal and an offline failure that will want the saved copy.
    const [more, refused, offline] = [held(), held(), held()];
    request.mockReturnValueOnce(more.promise).mockReturnValueOnce(refused.promise).mockReturnValueOnce(offline.promise);
    const runs = [pages ? list.loadMore() : list.refresh(), other.refresh(), third.refresh()];
    await act(async () => endings[how](s));
    const published = vi.fn();
    [list, idle, other, third].forEach((l) => l.subscribe(published));
    expect(s.session.getSnapshot().state.phase).toBe("ready");
    forget();
    await act(async () => (more.ok(reply), refused.no(new ApiError("forbidden")), offline.no(new ApiError("network")), Promise.all(runs)));
    await act(async () => list.refresh());
    await act(async () => idle.loadMore());
    // A tab first opened now shows no screen at all.
    expect(mount().ctx()).toBeUndefined();
    // The new tab's provider restores its draft, which is not a cached list and is not this change's to stop.
    const read = kv.get.mock.calls.filter(([k]) => !String(k).startsWith("orders.draft."));
    expect([request.mock.calls.length, read.length, kv.set.mock.calls.length, kv.delete.mock.calls.length]).toEqual([0, 0, 0, 0]);
    expect(published).not.toHaveBeenCalled();
    [list, idle].forEach((l) => expect(l.getSnapshot()).toMatchObject({ phase: "loading", items: [], hasMore: false }));
    expect(list.lease()()).toBe(false);
    s.cleanupHeld.ok();
  });
});

// One row every list can read back, marked with the sign-in that downloaded it.
const marked = (mark: string) => () => {
  const rows = [{ ...order(), ...discrepancy(), poId: mark, discrepancyId: mark, supplierId: mark, creditNoteId: mark, creditAmount: 1, lines: [] }];
  return Object.assign(rows, { suppliers: rows });
};
const refreshAll = async (ctx: OrdersCtx, which = lists) => { for (const [, , pick] of which) await act(async () => pick(ctx).refresh()); };
// The phone's copy of each list, in the order of `lists`.
const keys = [...FILTERS.map((f) => `L1.${f.label}`), "L1.approvals", "discrepancies", "credits", "L1.suggestions", "suppliers"].map((name) => `orders.1.${name}`);
// The client's order on a refused refresh: the tokens clear, then the list hears "unauthorized". A new sign-in can land between.
it.each(["no new sign-in", "a new sign-in", "a new sign-in has saved every other list"])("a refused refresh heard after %s removes each copy the ended sign-in left, once", async (after) => {
  const s = await signedIn(undefined, marked("old"));
  await refreshAll(s.ctx());
  expect([...stored.keys()].sort()).toEqual([...keys].sort());
  const late = held();
  request.mockReturnValue(late.promise);
  // Two overlapping reads of each list share the refusal.
  const runs = lists.flatMap(([, , pick]) => [pick(s.ctx()).refresh(), pick(s.ctx()).refresh()]);
  await act(async () => s.tokenStore.clear());
  const published = vi.fn();
  lists.forEach(([, , pick]) => pick(s.ctx()).subscribe(published));
  stored.set("orders.1.L2.approvals", "another location");
  const next = after === "no new sign-in" ? undefined : await signedIn(undefined, marked("new"));
  const half = after.endsWith("every other list") ? lists.filter((_, i) => i % 2 === 0) : [];
  const fresh = keys.filter((_, i) => half.includes(lists[i]));
  if (next && half.length) {
    kv.set.mockClear();
    await refreshAll(next.ctx(), half);
    expect(kv.set.mock.calls.map(([k]) => k)).toEqual(fresh);
    expect(half[0][2](next.ctx()).lease()()).toBe(true);
  }
  await act(async () => (late.no(new ApiError("unauthorized")), Promise.all(runs)));
  expect(published).not.toHaveBeenCalled();
  expect(kv.delete.mock.calls.map(([k]) => k).sort()).toEqual(keys.filter((k) => !fresh.includes(k)).sort());
  expect([...stored.keys()].sort()).toEqual(["orders.1.L2.approvals", ...fresh].sort());
  const reader = await signedIn(undefined, () => Promise.reject(new ApiError("network")));
  await refreshAll(reader.ctx());
  lists.forEach(([, , pick], i) => expect(JSON.stringify(pick(reader.ctx()).getSnapshot().items)).toMatch(fresh.includes(keys[i]) ? /"new"/ : /^\[\]$/));
  s.cleanupHeld.ok();
});
// The real screens, with rows on them while the saved-user cleanup is held.
const replyFor = (path: string) => (path.includes("discrepanc") ? [discrepancy()] : path.includes("supplier") ? [{ supplierId: "s1", supplierName: "Fresh Farms" }] : [order()]);
it.each([["the orders list", <Orders key="o" />, /PO-100/], ["the supplier list", <Suppliers key="s" />, /Fresh Farms/], ["a credit note holding its own copy of a row", <CreditNoteEntry key="c" />, /Flour/]])("%s leaves the screen at the token clear", async (_name, screens, row) => {
  searchParams.current = { discrepancyId: "d1" };
  const s = await signedIn(screens, replyFor);
  expect((await screen.findAllByText(row)).length).toBeGreaterThan(0);
  await act(async () => s.ctx().approvals.refresh());
  expect(s.ctx().known("P1")).toBeDefined();
  await act(async () => endings["sign-out"](s));
  expect(s.session.getSnapshot().state.phase).toBe("ready");
  // Coming back to the tab while the cleanup is still held asks and shows nothing.
  request.mockClear();
  await act(async () => returnToScreen());
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryAllByText(row)).toEqual([]);
  expect(s.ctx().known("P1")).toBeUndefined();
  s.cleanupHeld.ok();
});
