import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { AuthUser } from "../api/auth";
import { onSignInEnded } from "../auth/signInLease";
import { client } from "../runtime/appContext";
import { sqliteKv } from "../storage/kv";
import type { CachedList } from "./cachedList";
import type { DraftStore } from "./draftStore";
import { createOrders, type OrdersCtx } from "./orders";
import { createOrdersApi } from "./ordersApi";

const OrdersContext = createContext<OrdersCtx | null>(null);

/** The orders module: its lists and the order being written live as long as the tab, one set per location and account. */
export function OrdersProvider({ user, locationId, children }: { user: AuthUser; locationId: string; children: ReactNode }) {
  // By what the account is, not by the object: the session hands out a new one each time it checks in, and an order being typed must survive that.
  const account = JSON.stringify([user.userId, user.roles, user.permissions]);
  const ctx = useMemo(() => createOrders({ api: createOrdersApi(client), kv: sqliteKv, user, locationId, now: () => new Date().toISOString() }), [account, locationId]);
  useEffect(() => {
    void ctx.draft.restore();
  }, [ctx]);
  // Layout effects run before any screen's effect, so a list is live again before a screen reads it.
  useLayoutEffect(() => {
    ctx.revive();
    return () => ctx.retire();
  }, [ctx]);
  // The token clear comes before the session catches up. Every order screen comes down with it, with any row it copied.
  const signedIn = useSyncExternalStore(onSignInEnded, ctx.signedIn);
  return <OrdersContext.Provider value={ctx}>{signedIn ? children : null}</OrdersContext.Provider>;
}

/** Test seam: the screens on a set of orders the test made. */
export const OrdersContextProvider = OrdersContext.Provider;

export function useOrders(): OrdersCtx {
  const ctx = useContext(OrdersContext);
  if (!ctx) throw new Error("order screens must be inside OrdersProvider");
  return ctx;
}

export function useList<T>(list: CachedList<T>) {
  return useSyncExternalStore(list.subscribe, list.getSnapshot);
}

export function useDraft(store: DraftStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
