import { describe, it, expect, vi } from "vitest";
import { trackSignIns } from "../api/client";
import { createSecureTokenStore } from "./secureTokenStore";

const native = vi.hoisted(() => ({ values: new Map<string, string>(), op: async (_value?: string) => {} }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => native.values.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => (await native.op(value), void native.values.set(key, value)),
  deleteItemAsync: async (key: string) => (await native.op(), void native.values.delete(key)),
}));

const next = { accessToken: "next-access", refreshToken: "next-refresh" };

describe("one key of a token write fails while the other is still being written", () => {
  it.each([["sign-out", null], ["a new sign-in", next]] as const)("%s still comes after both, and the failure is reported", async (_, to) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    native.values.clear();
    native.op = async (value) => {
      if (value === "old-access") throw new Error("keychain");
      if (value === "old-refresh") await held;
    };
    const store = trackSignIns(createSecureTokenStore());
    const failed = store.save({ accessToken: "old-access", refreshToken: "old-refresh" }).catch((e: Error) => e.message);
    const later = to ? store.save(to) : store.clear();
    await new Promise((r) => setTimeout(r));
    release();
    await later;
    expect(await failed).toBe("keychain");
    expect([...native.values.values()].sort()).toEqual(to ? ["next-access", "next-refresh"] : []);
  });
});
