/**
 * Push on this phone, as plain logic: whether the person turned it on, the system permission, registering the device's token
 * with the sign-in it belongs to, and removing it again. The native calls (`expo-notifications`) are behind `PushNative`, so the
 * tests drive a fake. The system permission is asked only when the person taps "Turn on", never at launch.
 */

import { PushDataSchema, type PushData } from "@culinaire/shared/schemas/push";
import type { KvStore } from "../storage/kv";
import type { NotificationsApi } from "./notificationsApi";

export type Permission = { status: "granted" | "denied" | "undetermined"; canAskAgain: boolean };

export interface PushNative {
  platform: "android" | "ios";
  permission(): Promise<Permission>;
  /** Shows the system prompt (only when it can still be shown). */
  requestPermission(): Promise<Permission>;
  /** The Expo push token. Throws when this build cannot get one (no Expo project id, no Firebase set-up on Android). */
  token(): Promise<string>;
  /** The system settings page for this app, for a permission that was refused for good. */
  openSettings(): void;
}

/**
 * - `off`: not turned on in the app (or the system has not been asked yet).
 * - `on`: allowed, and this device's token is registered for the signed-in account.
 * - `blocked`: the system permission was refused; only the phone's settings can change it.
 * - `unavailable`: allowed, but this build cannot get a push token (the owner's Expo and Firebase set-up is missing).
 */
export type PushStatus = "checking" | "off" | "on" | "blocked" | "unavailable";

export interface PushDeps {
  native: PushNative;
  api: Pick<NotificationsApi, "registerDevice" | "unregisterDevice">;
  kv: KvStore;
  getUserId: () => number | null;
  /** The sign-in current now (`SignInStore.lease`): push work stops writing and sending once it is over. */
  lease: () => () => boolean;
}

/** The longest sign-out waits for the server to forget this device; the server also drops it when the sign-in ends. */
const UNREGISTER_TIMEOUT_MS = 3000;

export function createPush({ native, api, kv, getUserId, lease }: PushDeps) {
  let status: PushStatus = "checking";
  let busy: (() => boolean) | null = null; // the running flow's lease: a retired one does not hold up the next sign-in
  const listeners = new Set<() => void>();
  const set = (next: PushStatus) => {
    status = next;
    listeners.forEach((l) => l());
  };
  const wantedKey = (userId: number) => `push.wanted.${userId}`;
  const tokenKey = (userId: number) => `push.token.${userId}`;

  /** With permission granted: get the token and register it. A server that cannot be reached leaves it "on"; the next sync registers. */
  async function register(userId: number, current: () => boolean): Promise<void> {
    let token: string;
    try {
      token = await native.token();
    } catch {
      if (current()) set("unavailable");
      return;
    }
    if (!current()) return;
    await kv.set(tokenKey(userId), token);
    if (!current()) return;
    set("on");
    await api.registerDevice(token, native.platform, current).catch(() => undefined);
  }

  /** `current` is taken before the first wait. A status listener can end the sign-in, so API calls carry `current` too. */
  async function run(work: (userId: number, current: () => boolean) => Promise<void>) {
    const userId = getUserId();
    const current = lease();
    if (userId === null || busy?.() || !current()) return;
    busy = current;
    try {
      await work(userId, current);
    } finally {
      if (busy === current) busy = null;
    }
  }

  return {
    getStatus: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** At each sign-in and app start: register again if push is on (the token can change, and it belongs to this sign-in). Never prompts. */
    sync(): Promise<void> {
      return run(async (userId, current) => {
        const permission = await native.permission();
        const wanted = await kv.get(wantedKey(userId));
        if (!current()) return;
        if (wanted !== "1") return set(permission.status === "denied" && !permission.canAskAgain ? "blocked" : "off");
        if (permission.status !== "granted") return set(permission.status === "denied" ? "blocked" : "off");
        await register(userId, current);
      });
    },

    /** The person tapped "Turn on": ask the system if it may still ask, else send them to the settings. */
    enable(): Promise<void> {
      return run(async (userId, current) => {
        await kv.set(wantedKey(userId), "1");
        let permission = await native.permission();
        if (!current()) return;
        if (permission.status !== "granted" && permission.canAskAgain) permission = await native.requestPermission();
        if (!current()) return;
        if (permission.status !== "granted") {
          if (!permission.canAskAgain) native.openSettings();
          return set("blocked");
        }
        await register(userId, current);
      });
    },

    /** Turned off in the app: the server forgets this device, so nothing is sent to it. */
    disable(): Promise<void> {
      return run(async (userId, current) => {
        await kv.set(wantedKey(userId), "0");
        const token = await kv.get(tokenKey(userId));
        if (!current()) return;
        set("off");
        if (token) {
          await api.unregisterDevice(token, undefined, undefined, current).catch(() => undefined);
          if (current()) await kv.delete(tokenKey(userId));
        }
      });
    },

    /** Before the tokens are cleared at sign-out: the next person on this phone must not get this one's pushes. Best effort and short. */
    async beforeSignOut(departing?: () => boolean): Promise<void> {
      const userId = getUserId();
      if (userId === null) return;
      const token = await kv.get(tokenKey(userId)).catch(() => null);
      if (!token) return;
      await api.unregisterDevice(token, UNREGISTER_TIMEOUT_MS, departing).catch(() => undefined);
      if (departing?.() === false) return;
      await kv.delete(tokenKey(userId)).catch(() => undefined);
      if (departing?.() !== false) set("checking"); // a newer sign-in may have published its own status meanwhile
    },

    openSettings: () => native.openSettings(),
  };
}

export type Push = ReturnType<typeof createPush>;

/** The data of a tapped push, or null for one that is not ours (or a malformed one): ids and an in-app route, never text. */
export function readPushData(data: unknown): PushData | null {
  const parsed = PushDataSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}
