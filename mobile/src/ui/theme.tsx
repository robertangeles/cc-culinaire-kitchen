import { useSyncExternalStore } from "react";
import { type Palette } from "../theme";
import { themeChoice } from "../runtime/themeChoice";

/** The phone app is light paper only, like the first CulinAIre app. Which token set it uses is a device setting: today's look unless Option A is chosen. */
export function useColors(): Palette {
  useSyncExternalStore(themeChoice.subscribe, themeChoice.get);
  return themeChoice.colors();
}
