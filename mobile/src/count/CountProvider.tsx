import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { client } from "../runtime/appContext";
import { currentUserId, outbox, runner } from "../runtime/appOutbox";
import { createCountApi } from "./countApi";
import { createCountStore, type CountStore } from "./countStore";
import { sqliteKv } from "../storage/kv";

const Ctx = createContext<CountStore | null>(null);
let latest: CountStore | null = null;

/** The store the provider holds now. Read when called: an old callback must not wait for a redraw to learn of a new one. */
export const currentCountStore = () => latest;

/** One count store per location, downloading the open stock take as soon as it exists. */
export function CountProvider({ locationId, children }: { locationId: string; children: ReactNode }) {
  const store = useMemo(
    () =>
      createCountStore({
        api: createCountApi(client),
        kv: sqliteKv,
        outbox,
        getUserId: () => currentUserId() ?? -1,
        locationId,
        kick: runner.kick,
      }),
    [locationId],
  );
  latest = store;
  useEffect(() => {
    void store.refresh();
    return () => store.dispose();
  }, [store]);
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

/** The count store and its current snapshot, re-rendering on every change. */
export function useCount() {
  const store = useContext(Ctx);
  if (!store) throw new Error("useCount must be used inside CountProvider");
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { store, snap };
}
