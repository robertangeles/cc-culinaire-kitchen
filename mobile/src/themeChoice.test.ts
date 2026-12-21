import { describe, it, expect, vi } from "vitest";
import { createThemeChoice, THEME_VARIANT_KEY } from "./themeChoice";
import { palettes } from "./theme";
import { optionAPalettes } from "./themeOptionA";
import type { KvStore } from "./storage/kv";

function memoryKv(seed: Record<string, string> = {}): KvStore {
  const m = new Map(Object.entries(seed));
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k) };
}

describe("theme choice", () => {
  it("defaults to today's palette, before and after loading an empty store", async () => {
    const t = createThemeChoice(memoryKv());
    expect(t.colors()).toBe(palettes.light);
    await t.load();
    expect(t.get()).toBe("current");
    expect(t.colors()).toBe(palettes.light);
  });

  it("loads a saved Option A choice and tells subscribers", async () => {
    const t = createThemeChoice(memoryKv({ [THEME_VARIANT_KEY]: "optionA" }));
    const seen = vi.fn();
    t.subscribe(seen);
    await t.load();
    expect(t.colors()).toBe(optionAPalettes.light);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("saves a choice to the device store and switches back", async () => {
    const kv = memoryKv();
    const t = createThemeChoice(kv);
    await t.set("optionA");
    expect(await kv.get(THEME_VARIANT_KEY)).toBe("optionA");
    await t.set("current");
    expect(t.colors()).toBe(palettes.light);
  });

  it.each(["", "{", "\"optionA\"", "OptionA", " optionA "])("keeps the current look for saved value %j, with no write", async (raw) => {
    const kv = memoryKv({ [THEME_VARIANT_KEY]: raw });
    const set = vi.spyOn(kv, "set");
    const del = vi.spyOn(kv, "delete");
    const t = createThemeChoice(kv);
    await t.load();
    expect(t.get()).toBe("current");
    expect(t.colors()).toBe(palettes.light);
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(await kv.get(THEME_VARIANT_KEY)).toBe(raw);
  });

  it("ignores an unknown saved value and a storage failure", async () => {
    const odd = createThemeChoice(memoryKv({ [THEME_VARIANT_KEY]: "neon" }));
    await odd.load();
    expect(odd.get()).toBe("current");
    const broken = createThemeChoice({ get: async () => { throw new Error("db"); }, set: async () => {}, delete: async () => {} });
    await expect(broken.load()).resolves.toBeUndefined();
    expect(broken.get()).toBe("current");
  });
});
