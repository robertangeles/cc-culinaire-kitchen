/** What the order screens show and allow, as pure functions. The server stays the authority on every rule here. */

import { SUPPLIER_EMAIL_WINDOW_MS } from "@culinaire/shared";
import type { Discrepancy, OrderDetail, OrderItem, OrderLine, OrderSummary, SuggestionLine, SupplierOption } from "@culinaire/shared/schemas/purchasing";
import { ApiError } from "../api/client";
import type { AuthUser } from "../api/auth";
import { formatMoney, formatQty } from "../receiving/receivingFlow";
import { hasAnyPermission } from "../shell/tabs";

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  PENDING_APPROVAL: "Pending approval",
  SENT: "Sent",
  RECEIVING: "Receiving",
  RECEIVED: "Received",
  PARTIAL_RECEIVED: "Part received",
  CANCELLED: "Cancelled",
};
/** A status this version does not know is shown as the server wrote it, never guessed. */
export const statusLabel = (status: string) => STATUS_LABEL[status] ?? status;

const LINE_LABEL: Record<string, string> = { RECEIVED: "Received", SHORT: "Short", REJECTED: "Rejected", PARTIAL: "Part received", CANCELLED: "Cancelled" };

/** The web's filters, in its order. "Received" also finds the part-received ones, which the web lists only under All. */
export const FILTERS = [
  { label: "All", statuses: [] },
  { label: "Draft", statuses: ["DRAFT"] },
  { label: "Pending", statuses: ["PENDING_APPROVAL"] },
  { label: "Sent", statuses: ["SENT"] },
  { label: "Receiving", statuses: ["RECEIVING"] },
  { label: "Received", statuses: ["RECEIVED", "PARTIAL_RECEIVED"] },
  { label: "Cancelled", statuses: ["CANCELLED"] },
] as const;
export type FilterLabel = (typeof FILTERS)[number]["label"];

export const PENDING = ["PENDING_APPROVAL"] as const;

/** What a person may do, by the key the server asks for on each route (hiding a button is never the check). */
export interface OrderRights {
  list: boolean;
  create: boolean;
  submit: boolean;
  approve: boolean;
  receive: boolean;
  /** Reorder. Also what opens the order guides. */
  draft: boolean;
  credit: boolean;
  /** The suppliers' list and contacts. */
  suppliers: boolean;
  /** Reorder suggestions: what is at or below par, by supplier. */
  suggestions: boolean;
}
export function orderRights(user: AuthUser): OrderRights {
  const has = (...keys: string[]) => hasAnyPermission(user, keys);
  return {
    list: has("inventory:count", "purchasing:receive"),
    // Creating also needs the suppliers and items, which the server opens to inventory:count.
    create: has("inventory:manage") && has("inventory:count"),
    submit: has("purchasing:submit"),
    approve: has("purchasing:approve"),
    receive: has("purchasing:receive"),
    draft: has("purchasing:draft"),
    credit: has("purchasing:credit"),
    suppliers: has("inventory:count"),
    suggestions: has("inventory:manage"),
  };
}

export interface OrderActions {
  edit: boolean;
  submit: boolean;
  cancel: boolean;
  approve: boolean;
  /** An order the approver raised or changed while someone else can approve it: the server refuses it, so the reason is shown instead of the button. */
  approveBlocked: boolean;
  reject: boolean;
  receive: boolean;
  email: boolean;
  reorder: boolean;
  /** Share the order as the supplier's PDF. */
  pdf: boolean;
}

/** The buttons an order offers: the web's, by status, less the ones the person's permissions would be refused on. */
export function orderActions(order: OrderSummary, rights: OrderRights, now: number): OrderActions {
  const pending = order.status === "PENDING_APPROVAL" && rights.approve;
  const received = order.status === "RECEIVED" || order.status === "PARTIAL_RECEIVED";
  return {
    edit: order.status === "DRAFT" && rights.create,
    submit: order.status === "DRAFT" && rights.submit,
    cancel: order.status === "DRAFT" && rights.create,
    approve: pending && order.canApprove !== false,
    approveBlocked: pending && order.canApprove === false,
    reject: pending,
    receive: (order.status === "SENT" || order.status === "RECEIVING") && rights.receive,
    // The ordering method is in the list only: unknown (opened from a notification) offers it, and the server answers for a supplier that does not take email.
    email: order.status === "SENT" && rights.submit && (order.supplierOrderingMethod === null || order.supplierOrderingMethod === "email") && !emailedJustNow(order.supplierEmailedAt, now),
    reorder: received && rights.draft,
    // The web's: an order still open, not one received or cancelled. A status this version does not know offers nothing, as above.
    pdf: ["DRAFT", "PENDING_APPROVAL", "SENT", "RECEIVING"].includes(order.status) && rights.submit,
  };
}

/** Emailed inside the server's resend window: another send now would be refused as a double tap. */
export const emailedJustNow = (at: string | null, now: number) => at !== null && now - new Date(at).getTime() < SUPPLIER_EMAIL_WINDOW_MS;

/** How long an order has waited for approval. The web's cues: over a day is amber, over two is red. */
export function waiting(submittedAt: string | null, now: number): { label: string; tone: "calm" | "amber" | "red" } | null {
  if (!submittedAt) return null;
  const ms = now - new Date(submittedAt).getTime();
  if (!Number.isFinite(ms)) return null;
  const hours = Math.max(0, Math.round(ms / 3_600_000));
  return { label: hours < 1 ? "Waiting under an hour" : `Waiting ${hours} h`, tone: hours > 48 ? "red" : hours > 24 ? "amber" : "calm" };
}

/** Longest wait first. */
export const byWait = (orders: OrderSummary[]) => [...orders].sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));

export const dayLabel = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

/** An expected delivery is a calendar day the server keeps as UTC midnight: read in local time it is a day early west of UTC. */
export const calendarDay = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};

/** Money the server sent, or null for a figure it left out: hidden is never shown as zero. */
export const money = (n: number | null) => (n === null ? null : formatMoney(n));
export const itemCount = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

export interface LineFacts {
  ordered: string;
  received: string | null;
  price: string | null;
  /** The price paid at the door, when it was not the order's. */
  paid: { text: string; up: boolean } | null;
  status: string | null;
}

export function lineFacts(line: OrderLine): LineFacts {
  const repriced = line.actualUnitCost !== null && line.actualUnitCost !== line.unitCost;
  return {
    ordered: `${formatQty(line.orderedQty)} ${line.orderedUnit}`,
    received: line.receivedQty === null ? null : `${formatQty(line.receivedQty)} received`,
    price: line.unitCost === null ? null : `${formatMoney(line.unitCost)} per ${line.orderedUnit}`,
    paid: repriced ? { text: `paid ${formatMoney(line.actualUnitCost!)}`, up: line.actualUnitCost! > (line.unitCost ?? 0) } : null,
    status: LINE_LABEL[line.lineStatus] ?? null,
  };
}

/** Who signed for the delivery, and when. Every line of one receipt carries the same, so the first received line speaks for it. */
export function receipt(order: OrderDetail): string | null {
  const line = order.lines.find((l) => l.receivedDttm);
  const when = dayLabel(line?.receivedDttm ?? null);
  return when && `Received${line!.receivedByUserName ? ` by ${line!.receivedByUserName}` : ""} on ${when}`;
}

const REASONS: Record<string, string> = { quality: "quality not acceptable", damaged: "damaged", temperature: "wrong temperature", expired: "expired", other: "another reason" };

/** One line of plain words for a discrepancy. */
export function discrepancyText(d: Discrepancy): string {
  const qty = (n: number | null) => `${formatQty(n ?? 0)} ${d.orderedUnit}`.trim();
  switch (d.type) {
    case "SHORT":
      return `Short: ${qty(d.shortageQty)} missing of ${qty(d.orderedQty)}`;
    case "REJECTED":
      return `Rejected: ${d.rejectionNote ?? REASONS[d.rejectionReason ?? ""] ?? "no reason given"}`;
    case "PRICE_VARIANCE":
      return d.poUnitCost !== null && d.actualUnitCost !== null
        ? `Price changed: ${formatMoney(d.poUnitCost)} ordered, ${formatMoney(d.actualUnitCost)} charged`
        : "Price changed";
    case "SUBSTITUTION":
    case "SUBSTITUTED":
      return `Substituted: ${qty(d.orderedQty)} ordered`;
    default:
      return d.type;
  }
}

/** What to tell the person, and what it says about the order: "moved" means someone or something else already changed it. */
export interface OrderFailure {
  message: string;
  /** The request may have reached the server: look before trying again. */
  unsure: boolean;
  moved: boolean;
}

/** `doing` finishes the sentence "... needs a connection" ("Submitting an order"). */
export function orderFailure(err: unknown, doing: string): OrderFailure {
  if (!(err instanceof ApiError)) return { message: "Something went wrong. Try again.", unsure: false, moved: false };
  if (err.code === "network") return { message: `Can't reach the server. ${doing} needs a connection.`, unsure: true, moved: false };
  if (err.code === "timeout") return { message: "The server took too long to answer. Check the order before trying again.", unsure: true, moved: false };
  if (err.hasCode("INVALID_STATE")) return { message: "This order has changed since you opened it. Here is how it stands now.", unsure: false, moved: true };
  if (err.code === "forbidden" && (!err.serverCode || err.hasCode("FORBIDDEN"))) return { message: "You don't have permission for that.", unsure: false, moved: false };
  return { message: err.message, unsure: err.code === "server" && !err.serverCode, moved: false };
}

/** Why an approver is not offered Approve (`canApprove: false`). */
export const APPROVE_BLOCKED = "You raised or changed this order, so another approver must approve it.";

/** A list that could not be loaded. */
export const loadMessage = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong. Try again.");

/** The credit to claim, checked as the server will: at least a cent, kept to the cent, no more than the discrepancy is worth. */
export function creditAmount(entry: string, max: number): { ok: true; value: number } | { ok: false; message: string } {
  const typed = entry.trim().replace(",", ".").replace(/^\$/, "");
  const n = Math.round(Number(typed) * 100) / 100;
  if (typed === "" || !Number.isFinite(n) || n < 0.01) return { ok: false, message: "Enter the amount the supplier credited." };
  if (n > max) return { ok: false, message: `The credit can't be more than ${formatMoney(max)}, what this is worth.` };
  return { ok: true, value: n };
}

/** The number as the dialler takes it (digits, a leading +, pauses), or null when there is none to call. */
export function dialable(phone: string | null): string | null {
  const n = (phone ?? "").replace(/[^\d+*#,;]/g, "");
  return /\d/.test(n) ? n : null;
}

// The web's labels (SupplierManager.tsx); a key this version does not know is shown as the server wrote it.
const ORDER_VIA: Record<string, string> = { email: "Email", phone: "Phone", portal: "Online portal", edi: "EDI", in_person: "In person" };
const TERMS: Record<string, string> = { cod: "Cash on delivery", net_7: "Net 7 days", net_14: "Net 14 days", net_30: "Net 30 days", net_60: "Net 60 days", prepaid: "Prepaid" };
const DAYS: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** A supplier's terms as short facts, in the web's order; what the supplier has not set is left out. */
export function supplierFacts(s: SupplierOption): string[] {
  const days = (s.deliveryDays ?? "").split(",").map((d) => d.trim()).filter(Boolean);
  return [
    days.length > 0 ? `Delivers ${days.map((d) => DAYS[d] ?? d).join(", ")}` : null,
    s.leadTimeDays === null ? null : `${formatQty(s.leadTimeDays)} day${s.leadTimeDays === 1 ? "" : "s"} lead time`,
    s.minimumOrderValue === null ? null : `${formatMoney(s.minimumOrderValue)} minimum order`,
    s.orderingMethod ? `Order by ${(ORDER_VIA[s.orderingMethod] ?? s.orderingMethod).toLowerCase()}` : null,
    s.paymentTerms ? TERMS[s.paymentTerms] ?? s.paymentTerms : null,
  ].filter((f): f is string => f !== null);
}

/** What to order of an item below par: whole packages where it is bought in them (the web's "2 bag (25 kg)"), else the kitchen unit. */
export function suggestedOrder(l: SuggestionLine): string | null {
  if (l.suggestedPackages !== null && l.purchaseUnit) {
    return `${formatQty(l.suggestedPackages)} ${l.purchaseUnit}${l.packQty ? ` (${formatQty(l.suggestedPackages * l.packQty)} ${l.baseUnit})` : ""}`;
  }
  return l.suggestedQty === null ? null : `${formatQty(l.suggestedQty)} ${l.baseUnit}`;
}

/** The items read for one location: figures from another location are never matched to an order. */
export interface LocationItems {
  locationId: string;
  items: OrderItem[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * "In stock 3.25 kg, par 10 kg" for an order line, from the order's own location only. The item is matched by id and the figures are in its
 * kitchen unit, so a line ordered in neither that unit nor its package unit shows nothing. A figure the server left out is not shown, a zero is.
 */
export function lineStock(line: OrderLine, orderLocationId: string, source: LocationItems | null): string | null {
  if (!source || source.locationId !== orderLocationId) return null;
  const item = source.items.find((i) => i.ingredientId === line.ingredientId);
  const unit = item?.baseUnit.trim();
  if (!item || !unit || !(same(line.orderedUnit, unit) || (item.purchaseUnit && same(line.orderedUnit, item.purchaseUnit)))) return null;
  const stock = item.currentQty;
  const par = item.parLevel ?? item.orgParLevel;
  const text = [stock === null ? null : `In stock ${formatQty(stock)} ${unit}`, par === null ? null : `${stock === null ? "Par" : "par"} ${formatQty(par)} ${unit}`].filter(Boolean).join(", ");
  return text || null;
}

/** "On hand 4 kg, par 25 kg"; a figure the server left out is not shown. */
export const stockAgainstPar = (l: SuggestionLine) =>
  [l.currentQty === null ? null : `On hand ${formatQty(l.currentQty)} ${l.baseUnit}`, l.parLevel === null ? null : `par ${formatQty(l.parLevel)} ${l.baseUnit}`].filter(Boolean).join(", ");
