import { describe, it, expect, vi } from "vitest";
import { createApiClient, trackSignIns, type TokenStore, type Tokens } from "./client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const gate = <T = void>() => {
  let open!: (v: T) => void;
  return { promise: new Promise<T>((r) => (open = r)), open };
};

function setup(responses: Array<Response | (() => Response | Promise<Response>)>) {
  const seen: Request[] = [];
  const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(url as string, init));
    const next = responses.shift()!;
    return typeof next === "function" ? next() : next;
  });
  const store: TokenStore & { current: Tokens | null } = {
    current: { accessToken: "A1", refreshToken: "R1" },
    load: async () => store.current,
    save: async (t) => void (store.current = t),
    clear: async () => void (store.current = null),
  };
  const signIns = trackSignIns(store);
  const onSessionExpired = vi.fn();
  const client = createApiClient({ baseUrl: "https://api.test", tokenStore: signIns, appVersion: "0.1.0", fetchFn, onSessionExpired, timeoutMs: 50 });
  return { client, store, signIns, seen, fetchFn, onSessionExpired };
}

describe("a refresh and a retry belong to the sign-in that made the request", () => {
  const B = { accessToken: "B1", refreshToken: "R1" }; // the same account again: same refresh token, new sign-in
  const rotated = () => json(200, { tokens: { accessToken: "A2", refreshToken: "R2" } });
  const switches = [["signed out", null], ["signed in again", B]] as const;
  const change = (s: TokenStore, to: Tokens | null) => (to ? s.save(to) : s.clear());
  const sent = (seen: Request[]) => seen.map((r) => r.headers.get("authorization"));

  it.each(switches)("does not refresh or retry a 401 that lands after %s", async (_, to) => {
    const reply = gate<Response>();
    const t = setup([() => reply.promise]);
    const call = t.client.request("GET", "/api/x");
    await vi.waitFor(() => expect(t.seen).toHaveLength(1));
    await change(t.signIns, to);
    reply.open(json(401, {}));
    await expect(call).rejects.toMatchObject({ code: "aborted" });
    expect(t.fetchFn).toHaveBeenCalledTimes(1);
    expect(t.store.current).toEqual(to);
    expect(t.onSessionExpired).not.toHaveBeenCalled();
  });

  it.each(switches.flatMap(([how, to]) => [[how, "success", to, rotated], [how, "refusal", to, () => json(401, {})]] as const))(
    "%s: a late refresh %s writes nothing, retries nothing and expires nothing",
    async (_, __, to, answer) => {
      const reply = gate<Response>();
      const t = setup([json(401, {}), () => reply.promise]);
      const save = vi.spyOn(t.store, "save");
      const clear = vi.spyOn(t.store, "clear");
      const call = t.client.request("GET", "/api/x");
      await vi.waitFor(() => expect(t.seen).toHaveLength(2));
      await change(t.signIns, to);
      reply.open(answer());
      await expect(call).rejects.toMatchObject({ code: "aborted" });
      expect(t.fetchFn).toHaveBeenCalledTimes(2);
      expect([save.mock.calls.length, clear.mock.calls.length]).toEqual(to ? [1, 0] : [0, 1]); // the switch's own write only
      expect(t.store.current).toEqual(to);
      expect(t.onSessionExpired).not.toHaveBeenCalled();
    },
  );

  it("gives the new sign-in its own refresh, which the old one's end does not drop", async () => {
    const old = gate<Response>();
    const fresh = gate<Response>();
    const late = gate<Response>();
    const t = setup([json(401, {}), () => old.promise, json(401, {}), () => fresh.promise, () => late.promise, json(200, 1), json(200, 2)]);
    const first = t.client.request("GET", "/api/a").catch((e) => e);
    await vi.waitFor(() => expect(t.seen).toHaveLength(2));
    await t.signIns.save({ accessToken: "B1", refreshToken: "RB" });
    const second = t.client.request("GET", "/api/b");
    await vi.waitFor(() => expect(t.seen).toHaveLength(4)); // it did not join the old job
    const third = t.client.request("GET", "/api/c");
    await vi.waitFor(() => expect(t.seen).toHaveLength(5));
    old.open(rotated());
    expect(await first).toMatchObject({ code: "aborted" });
    late.open(json(401, {})); // joins the new job, still running
    await new Promise((r) => setTimeout(r));
    fresh.open(json(200, { tokens: { accessToken: "B2", refreshToken: "RB" } }));
    expect(await Promise.all([second, third])).toEqual([1, 2]);
    expect(t.seen.filter((r) => r.url.endsWith("/refresh"))).toHaveLength(2);
    expect(sent(t.seen).slice(5)).toEqual(["Bearer B2", "Bearer B2"]);
    expect(t.store.current).toEqual({ accessToken: "B2", refreshToken: "RB" });
  });

  it.each(switches.flatMap(([how, to]) => [[how, "save", to, rotated], [how, "clear", to, () => json(401, {})]] as const))(
    "%s while the refresh's %s is still being written: the switch wins",
    async (_, write, to, answer) => {
      const t = setup([json(401, {}), answer()]);
      const real = t.store[write] as (tokens?: Tokens) => Promise<void>;
      const held = gate();
      const started = vi.fn();
      t.store[write] = async (tokens?: Tokens) => {
        if (!started.mock.calls.length) await (started(), held.promise);
        await real(tokens!);
      };
      const call = t.client.request("GET", "/api/x");
      await vi.waitFor(() => expect(started).toHaveBeenCalled());
      const switched = change(t.signIns, to);
      held.open();
      await switched;
      await expect(call).rejects.toMatchObject({ code: "aborted" });
      expect(t.fetchFn).toHaveBeenCalledTimes(2);
      expect(t.store.current).toEqual(to);
      expect(t.onSessionExpired).not.toHaveBeenCalled();
    },
  );

  it.each([["success", rotated], ["refusal", () => json(401, {})]] as const)(
    "a sign-in landing at any step after a refresh %s gets no retry and no expiry from the old request",
    async (_, answer) => {
      const late: string[] = [];
      for (let steps = 0; steps < 20; steps++) {
        let replaced = false;
        const t = setup([json(401, {}), answer(), () => (replaced && late.push(`retry at step ${steps}`), json(200, 1))]);
        t.onSessionExpired.mockImplementation(() => replaced && late.push(`expiry at step ${steps}`));
        const rotate = t.signIns.rotate;
        t.signIns.rotate = async (asked, tokens) => {
          const written = await rotate(asked, tokens);
          let step = Promise.resolve();
          for (let i = 0; i < steps; i++) step = step.then(() => {});
          void step.then(() => ((replaced = true), t.signIns.save(B)));
          return written;
        };
        await t.client.request("GET", "/api/x").catch(() => undefined);
      }
      expect(late).toEqual([]);
    },
  );

  it("uses a token another request already rotated, without refreshing again", async () => {
    const slow = gate<Response>();
    const t = setup([() => slow.promise, json(401, {}), rotated(), json(200, 2), json(200, 1)]);
    const first = t.client.request("GET", "/api/a");
    await vi.waitFor(() => expect(t.seen).toHaveLength(1));
    expect(await t.client.request("GET", "/api/b")).toBe(2);
    slow.open(json(401, {}));
    expect(await first).toBe(1);
    expect(sent(t.seen)).toEqual(["Bearer A1", "Bearer A1", null, "Bearer A2", "Bearer A2"]);
  });
});
