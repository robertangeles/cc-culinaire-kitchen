import * as SecureStore from "expo-secure-store";
import type { TokenStore, Tokens } from "../api/client";

const ACCESS = "culinaire.accessToken";
const REFRESH = "culinaire.refreshToken";

/** Waits for both keys even when one fails, so the next write cannot be overtaken by the slower one. Then reports the failure. */
async function both(writes: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(writes)).find((w) => w.status === "rejected");
  if (failed) throw failed.reason;
}

/** Tokens live in the Keychain (iOS) or Keystore (Android), never in plain storage. */
export function createSecureTokenStore(): TokenStore {
  return {
    async load(): Promise<Tokens | null> {
      const [accessToken, refreshToken] = await Promise.all([SecureStore.getItemAsync(ACCESS), SecureStore.getItemAsync(REFRESH)]);
      return accessToken && refreshToken ? { accessToken, refreshToken } : null;
    },
    async save(tokens: Tokens) {
      await both([SecureStore.setItemAsync(ACCESS, tokens.accessToken), SecureStore.setItemAsync(REFRESH, tokens.refreshToken)]);
    },
    async clear() {
      await both([SecureStore.deleteItemAsync(ACCESS), SecureStore.deleteItemAsync(REFRESH)]);
    },
  };
}
