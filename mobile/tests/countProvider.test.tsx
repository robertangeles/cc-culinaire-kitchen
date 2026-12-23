// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("../src/runtime/appContext", () => ({ client: {} }));
vi.mock("../src/runtime/appOutbox", () => ({ currentUserId: () => 1, outbox: { subscribe: () => () => {} }, runner: { kick: () => {} } }));
vi.mock("../src/storage/kv", () => ({ sqliteKv: {} }));
vi.mock("../src/count/countStore", () => ({
  createCountStore: ({ locationId }: { locationId: string }) => ({ locationId, refresh: async () => {}, dispose: () => {}, subscribe: () => () => {}, getSnapshot: () => null }),
}));

import { CountProvider, currentCountStore, useCount } from "../src/count/CountProvider";

// The count screen's test fakes this module, so the real accessor is checked here.
it("names the store the screens are given, and the new one after a location change", () => {
  const seen: unknown[] = [];
  const Probe = () => (seen.push(useCount().store), null);
  const at = (id: string) => <CountProvider locationId={id}><Probe /></CountProvider>;
  const view = render(at("L1"));
  expect(currentCountStore()).toBe(seen.at(-1));
  view.rerender(at("L2"));
  expect(currentCountStore()).toBe(seen.at(-1));
  expect(currentCountStore()).toMatchObject({ locationId: "L2" });
});
