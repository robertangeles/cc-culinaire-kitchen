/** The orders module's data for one person at one location, without React: the screens get it through `OrdersProvider`. */

import { CreditNoteListSchema, DiscrepancyListSchema, OrderListSchema, SuggestionBlockListSchema, SupplierListSchema, type CreditNote, type Discrepancy, type OrderSummary, type SuggestionBlock, type SupplierOption } from "@culinaire/shared/schemas/purchasing";
import type { AuthUser } from "../api/auth";
import { signInLease } from "../auth/signInLease";
import type { KvStore } from "../storage/kv";
import { newUuid } from "../outbox/uuid";
import { createCachedList, type CachedList } from "./cachedList";
import { createDraftStore, type DraftStore } from "./draftStore";
import { PAGE, type OrdersApi } from "./ordersApi";
import { FILTERS, loadMessage, orderRights, PENDING, type FilterLabel, type OrderRights } from "./orderView";

/** `retire`: the account or location has gone, so every list stops asking and storing. */
export interface OrdersCtx extends Pick<CachedList<unknown>, "retire" | "revive"> {
  api: OrdersApi;
  rights: OrderRights;
  /** One list per filter, kept apart so switching filters shows what that one last had. */
  list(filter: FilterLabel): CachedList<OrderSummary>;
  approvals: CachedList<OrderSummary>;
  discrepancies: CachedList<Discrepancy>;
  credits: CachedList<CreditNote>;
  /** Kept on the phone, so a supplier can be called with no signal. */
  suppliers: CachedList<SupplierOption>;
  suggestions: CachedList<SuggestionBlock>;
  draft: DraftStore;
  /** A saved draft opened to change it. Not kept on the phone: the server has it, and someone else may change it meanwhile. */
  editDraft(poId: string): DraftStore;
  /** The row a list last had for an order: some fields are sent only there. */
  known(poId: string): OrderSummary | undefined;
  /** False from the token clear of the sign-in these were made for. */
  signedIn(): boolean;
}

export function createOrders({ api, kv, user, locationId, now }: { api: OrdersApi; kv: KvStore; user: AuthUser; locationId: string; now: () => string }): OrdersCtx {
  const rights = orderRights(user);
  // Every list made here, so leaving the account or location stops them all, including one first asked for afterwards.
  const made: CachedList<unknown>[] = [];
  let retired = false;
  // The sign-in these lists belong to. It ends at the token clear, while the screens can still be up.
  const signedIn = signInLease();
  const cached = <T,>(deps: Omit<Parameters<typeof createCachedList<T>>[0], "kv" | "message" | "now">) => {
    const list = createCachedList<T>({ ...deps, kv, message: loadMessage, now, signedIn });
    if (retired) list.retire();
    made.push(list);
    return list;
  };
  const orders = (name: string, statuses: readonly string[]) =>
    cached<OrderSummary>({ key: `orders.${user.userId}.${locationId}.${name}`, fetch: (offset) => api.list(locationId, statuses, offset), schema: OrderListSchema, id: (o) => o.poId, pageSize: PAGE });
  const lists = new Map<FilterLabel, CachedList<OrderSummary>>();
  const approvals = orders("approvals", PENDING);
  return {
    api,
    rights,
    signedIn,
    list(filter) {
      let list = lists.get(filter);
      if (!list) lists.set(filter, (list = orders(filter, FILTERS.find((f) => f.label === filter)!.statuses)));
      return list;
    },
    approvals,
    // Credit notes are the organisation's, whatever the location.
    discrepancies: cached<Discrepancy>({ key: `orders.${user.userId}.discrepancies`, fetch: (offset) => api.discrepancies(offset), schema: DiscrepancyListSchema, id: (d) => d.discrepancyId, pageSize: PAGE }),
    credits: cached<CreditNote>({ key: `orders.${user.userId}.credits`, fetch: () => api.creditNotes(), schema: CreditNoteListSchema, id: (n) => n.creditNoteId, pageSize: Infinity }),
    suppliers: cached<SupplierOption>({ key: `orders.${user.userId}.suppliers`, fetch: () => api.suppliers(), schema: SupplierListSchema, id: (s) => s.supplierId, pageSize: Infinity }),
    suggestions: cached<SuggestionBlock>({ key: `orders.${user.userId}.${locationId}.suggestions`, fetch: () => api.suggestions(locationId), schema: SuggestionBlockListSchema, id: (b) => b.supplierId ?? "", pageSize: Infinity }),
    draft: createDraftStore({ api, kv, key: `orders.draft.${user.userId}.${locationId}`, locationId, newId: newUuid, guidesAllowed: rights.draft }),
    editDraft: (poId) => createDraftStore({ api, kv, key: "", locationId, newId: newUuid, guidesAllowed: rights.draft, editing: poId }),
    known(poId) {
      return [approvals, ...lists.values()].flatMap((l) => l.getSnapshot().items).find((o) => o.poId === poId);
    },
    retire: () => ((retired = true), made.forEach((l) => l.retire())),
    revive: () => ((retired = false), made.forEach((l) => l.revive())),
  };
}
