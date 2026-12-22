import type { KvStore } from "./storage/kv";
import { palettes, type Palette } from "./theme";
import { optionAPalettes } from "./themeOptionA";

/** Which token set the phone draws with. "current" is today's look and the default. */
export type ThemeVariant = "current" | "optionA";

/** Device-local setting. It holds no personal data. The app does not sync it. OS backup and restore are outside the app's control. */
export const THEME_VARIANT_KEY = "device.themeVariant";

const VARIANTS: Record<ThemeVariant, Record<"light" | "dark", Palette>> = { current: palettes, optionA: optionAPalettes };

export function createThemeChoice(kv: KvStore) {
  let variant: ThemeVariant = "current";
  const listeners = new Set<() => void>();
  const apply = (next: ThemeVariant) => {
    if (next === variant) return;
    variant = next;
    listeners.forEach((l) => l());
  };
  return {
    get: (): ThemeVariant => variant,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Read the saved choice. Anything unknown, or a storage error, keeps the current look. */
    async load(): Promise<void> {
      try {
        const saved = await kv.get(THEME_VARIANT_KEY);
        apply(saved === "optionA" ? "optionA" : "current");
      } catch {
        // Keep the default.
      }
    },
    async set(next: ThemeVariant): Promise<void> {
      apply(next);
      await kv.set(THEME_VARIANT_KEY, next);
    },
    /** The light palette for the chosen variant (the app is light only today). */
    colors: (): Palette => VARIANTS[variant].light,
  };
}

export type ThemeChoice = ReturnType<typeof createThemeChoice>;
