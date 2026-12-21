import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderDetail, OrderSummary } from "@culinaire/shared/schemas/purchasing";
import type { OrdersApi } from "./ordersApi";
import { loadMessage, orderFailure } from "./orderView";

/** What an action did: `notice` is something to tell the person, good or bad. */
export interface Notice {
  text: string;
  bad: boolean;
}

/**
 * One order. The server holds the truth: after every action it is read again, and an action whose answer was lost counts as done only when
 * the order shows it. With no signal the list's row (`known`) is shown without its items.
 */
export function useOrder(api: OrdersApi, poId: string, known: OrderSummary | undefined) {
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  // The order read that last authorised this order: only the latest read started for this order may set it. What is read alongside the
  // order (stock, par) belongs to its `id` and is read again for each new one. A new order starts with none.
  const [granted, setGranted] = useState<{ poId: string; id: number } | null>(null);
  const [seen, setSeen] = useState(poId);
  if (seen !== poId) {
    setSeen(poId);
    setGranted(null);
  }
  const latest = useRef(0);
  // Which order this render is for. It moves on every change, so a callback made for an earlier order stays out of date even when the
  // same order id comes back. A change of api never reaches here: the order screen is mounted again for each scope.
  const scope = useRef({ poId, epoch: 0 });
  if (scope.current.poId !== poId) scope.current = { poId, epoch: scope.current.epoch + 1 };
  const epoch = scope.current.epoch;
  const epochNow = useRef(epoch);
  epochNow.current = epoch;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const alive = useRef(true);
  const working = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback(async (): Promise<OrderDetail | null> => {
    // A read made for an earlier scope takes no request id and reads nothing: it must not supersede the active scope's read.
    if (!alive.current || epochNow.current !== epoch) return null;
    // An answer to an earlier read, or to another scope, changes nothing: it must not lift a denial the latest read set.
    const id = ++latest.current;
    const current = () => alive.current && id === latest.current && epochNow.current === epoch;
    try {
      const next = await api.detail(poId);
      if (!current()) return epochNow.current === epoch ? next : null;
      setDetail(next);
      setGranted({ poId, id });
      setError(null);
      return next;
    } catch (err) {
      if (current()) setError(loadMessage(err));
      return null;
    }
  }, [api, poId, epoch]);

  /** `name` is the action shown as busy, `doing` finishes "... needs a connection". Returns true when it was done. */
  const act = useCallback(
    async (name: string, doing: string, run: () => Promise<Notice | string | void>): Promise<boolean> => {
      // A ref, not the state: two taps in one frame both see the state as it was.
      if (working.current) return false;
      working.current = true;
      setBusy(name);
      setNotice(null);
      const before = detail?.status;
      try {
        const said = await run();
        await load();
        if (alive.current && said) setNotice(typeof said === "string" ? { text: said, bad: false } : said);
        return true;
      } catch (err) {
        const f = orderFailure(err, doing);
        const now = f.unsure || f.moved ? await load() : null;
        if (f.unsure && now && before && now.status !== before) return true;
        if (alive.current) setNotice({ text: f.message, bad: true });
        return false;
      } finally {
        working.current = false;
        if (alive.current) setBusy(null);
      }
    },
    [detail?.status, load],
  );

  // The detail does not send these three; the list's row has them when the order was opened from it.
  const order: OrderSummary | null = detail
    ? { ...detail, submittedAt: detail.submittedAt ?? known?.submittedAt ?? null, supplierOrderingMethod: detail.supplierOrderingMethod ?? known?.supplierOrderingMethod ?? null, lineCount: detail.lines.length }
    : known ?? null;

  return { order, lines: detail?.lines ?? null, detail, reads: granted?.poId === poId ? granted.id : null, error, busy, notice, setNotice, load, act };
}
