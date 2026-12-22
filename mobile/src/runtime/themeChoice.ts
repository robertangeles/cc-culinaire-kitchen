import { createThemeChoice } from "../themeChoice";
import type { KvStore } from "../storage/kv";

/**
 * The storage module loads on first use, so a screen that calls useColors does not pull in the SQLite
 * native module (the screen tests render screens without it).
 */
const deviceKv: KvStore = {
  get: async (key) => (await import("../storage/kv")).sqliteKv.get(key),
  set: async (key, value) => (await import("../storage/kv")).sqliteKv.set(key, value),
  delete: async (key) => (await import("../storage/kv")).sqliteKv.delete(key),
};

/** The one device theme choice. Loaded at start in app/_layout.tsx, read by useColors. */
export const themeChoice = createThemeChoice(deviceKv);
