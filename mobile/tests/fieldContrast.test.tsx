// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { SwitchProps } from "react-native";
import { contrast } from "../testing/contrast";

// What the field and the two switches draw with, in both light token sets. React Native Web ignores
// `thumbColor` on a switch that is on, so the switch props are read where the screens pass them.
const switches = vi.hoisted(() => new Map<string, SwitchProps>());
vi.mock("react-native", async (original) => ({
  ...(await original<typeof import("react-native")>()),
  Switch: (props: SwitchProps) => (switches.set(props.accessibilityLabel!, props), null),
}));
vi.mock("../src/storage/kv", () => ({ sqliteKv: { get: async () => null, set: async () => {}, delete: async () => {} } }));
vi.mock("../src/runtime/appContext", () => ({
  push: {},
  usePushStatus: () => "off",
  notificationsApi: { preferences: async () => ({ types: [{ type: "SHIFT_ASSIGNED", label: "New shifts", enabled: true }], quietHours: null }) },
}));
const brain = vi.hoisted(() => ({ api: { nudges: async () => true } }));
vi.mock("../src/brain/BrainProvider", () => ({ useBrain: () => brain }));

import { themeChoice } from "../src/runtime/themeChoice";
import { TextField } from "../src/ui/TextField";
import { NudgesCard } from "../src/brain/NudgesCard";
import NotificationSettings from "../app/notification-settings";

describe.each(["current", "optionA"] as const)("%s light contrast as drawn", (variant) => {
  it("draws the field placeholder in muted text, at 4.5:1 or more on the field", async () => {
    await act(() => themeChoice.set(variant));
    const c = themeChoice.colors();
    render(<TextField label="From" placeholder="22:00" />);
    const drawn = screen.getByPlaceholderText("22:00").style.getPropertyValue("--placeholderTextColor");
    expect(drawn).toBe(c.textMuted);
    expect(contrast(drawn, c.field)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["New shifts", <NotificationSettings />],
    ["Proactive nudges", <NudgesCard reload={0} />],
  ])('keeps the %s switch thumb at 3:1 or more on its "on" track', async (label, node) => {
    await act(() => themeChoice.set(variant));
    const c = themeChoice.colors();
    switches.clear();
    render(node);
    await vi.waitFor(() => expect(switches.get(label)?.value).toBe(true));
    const { thumbColor, trackColor } = switches.get(label)!;
    expect(thumbColor).toBe(c.surface);
    expect(trackColor).toEqual({ true: c.accentText, false: c.border });
    expect(contrast(c.surface, c.accentText)).toBeGreaterThanOrEqual(3);
  });
});
