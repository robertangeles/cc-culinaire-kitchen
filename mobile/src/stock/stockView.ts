/**
 * What the stock screens show, as pure functions. The blind count rule lives here: a quantity or value the server left out
 * (no `inventory:cost`) is written as a dash, never as 0, and nothing is decided on it.
 */

import { CATEGORY_LABELS, type LocationDashboard, type LocationItem } from "@culinaire/shared/schemas/storeRoom";
import type { StorageArea } from "@culinaire/shared/schemas/stockMovement";
import { rankIngredients } from "../ingredients/source";

export const DASH = "—";

const amount = (n: number) => String(Math.round(n * 100) / 100);

/** "2.5 kg"; a dash when the quantity is hidden (undefined) or not recorded (null). */
export const qtyText = (qty: number | null | undefined, unit: string) => (qty === null || qty === undefined ? DASH : `${amount(qty)}${unit ? ` ${unit}` : ""}`);

/** Whole dollars, as the web's dashboard writes them. */
export const money = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;

/** "dry_goods" -> "Dry Goods": the web's label, else the key with its words capitalised. */
export const categoryLabel = (key: string) => CATEGORY_LABELS[key] ?? (key ? key.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase()) : "Other");

export interface AlertItem {
  ingredientId: string;
  name: string;
  onHand: string;
  par: string;
}

/**
 * The server's low and critical lists (`stockSummary`), with names and figures from the location's item list, else the dashboard's
 * stock rows. Everyone who may see stock gets these lists; only the quantities are hidden from a blind counter.
 */
export function alertLists(dashboard: LocationDashboard, items: LocationItem[]): { critical: AlertItem[]; low: AlertItem[] } {
  const byId = new Map<string, { ingredientName: string; baseUnit: string; currentQty?: number | null; parLevel: number | null }>(dashboard.stockLevels.map((l) => [l.ingredientId, l]));
  for (const i of items) byId.set(i.ingredientId, { ...i, currentQty: i.currentQty ?? byId.get(i.ingredientId)?.currentQty });
  const toAlerts = (ids: string[]) =>
    ids
      .map((id): AlertItem => {
        const i = byId.get(id);
        return i ? { ingredientId: id, name: i.ingredientName, onHand: qtyText(i.currentQty, i.baseUnit), par: qtyText(i.parLevel, i.baseUnit) } : { ingredientId: id, name: "An item no longer in the catalogue", onHand: DASH, par: DASH };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  return { critical: toAlerts(dashboard.stockSummary.criticalIngredientIds), low: toAlerts(dashboard.stockSummary.lowIngredientIds) };
}

/** Stock value by category, largest first, or null when the server sent no value (no `inventory:cost`): then no value is shown at all. */
export function valueRows(dashboard: LocationDashboard): { total: string; rows: { label: string; value: string; share: number }[] } | null {
  const { stockValue, valueByCategory } = dashboard.stockSummary;
  if (stockValue === undefined) return null;
  const rows = [...(valueByCategory ?? [])].sort((a, b) => b.value - a.value).map((v) => ({ label: categoryLabel(v.category), value: money(v.value), share: stockValue > 0 ? Math.round((v.value / stockValue) * 100) / 100 : 0 }));
  return { total: money(stockValue), rows };
}

/** Typed: every item the store holds (active here, then the rest of the catalogue), best match first. Empty: the items active here, A to Z. */
export type UseFilter = "default" | "here" | "not-here";

/** A missing category is the same choice as "other", as `categoryLabel` already shows both as "Other". */
export const categoryKey = (i: LocationItem) => i.ingredientCategory || "other";

/** The categories in the list, A to Z by label, one choice each. */
export const categoryChoices = (items: LocationItem[]) => [...new Set(items.map(categoryKey))].map((value) => ({ value, label: categoryLabel(value) })).sort((a, b) => a.label.localeCompare(b.label));

const ITEM_TYPE_LABELS: Record<string, string> = { KITCHEN_INGREDIENT: "Kitchen Ingredient", FOH_CONSUMABLE: "FOH Consumable", OPERATIONAL_SUPPLY: "Operational Supply" };

/** The web's label for a known item type, else the key with its words capitalised. */
export const itemTypeLabel = (key: string) => ITEM_TYPE_LABELS[key] ?? key.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());

/** The item types in the list, A to Z by label, one choice each. Items with no type have no choice: they show under "All types" only. */
export const itemTypeChoices = (items: LocationItem[]) => [...new Set(items.map((i) => (i.itemType ?? "").trim()).filter(Boolean))].map((value) => ({ value, label: itemTypeLabel(value) })).sort((a, b) => a.label.localeCompare(b.label));

/** "" = every item. */
export type StockLevel = "" | "low" | "critical";

const LEVEL_CEILING = { low: 0.75, critical: 0.25 };

/**
 * The web catalogue's rule: on hand at or below 75% (low) or 25% (critical) of the location's par, else the organisation's.
 * An item not used here, with no par above 0, or with stock hidden or not recorded is at no level.
 */
export function atOrBelow(item: LocationItem, level: "low" | "critical"): boolean {
  const par = item.parLevel ?? item.orgParLevel;
  // The small margin keeps exactly 75% in: 7.65 / 10.2 is 0.7500000000000001.
  return item.activeInd && typeof item.currentQty === "number" && typeof par === "number" && par > 0 && item.currentQty / par <= LEVEL_CEILING[level] + 1e-9;
}

/** An explicit use filter, a category, an item type and a stock level ("" = all) narrow the items before they are ranked and cut to 50. "default" keeps the rules above. */
export function findItems(items: LocationItem[], query: string, use: UseFilter = "default", category = "", itemType = "", level: StockLevel = ""): LocationItem[] {
  const atLevel = level ? items.filter((i) => atOrBelow(i, level)) : items;
  const ofType = itemType ? atLevel.filter((i) => (i.itemType ?? "").trim() === itemType) : atLevel;
  const inCategory = category ? ofType.filter((i) => categoryKey(i) === category) : ofType;
  const pool = use === "default" ? inCategory : inCategory.filter((i) => i.activeInd === (use === "here"));
  if (!query.trim()) return pool.filter((i) => use !== "default" || i.activeInd).sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
  return rankIngredients(query, pool.map((i) => ({ ...i, name: i.ingredientName })), 50);
}

/** The areas an item is kept in at this location, in the venue's own order; an area no longer in use is left out. */
export const areasOf = (ingredientId: string, assignments: Record<string, string[]>, areas: StorageArea[]) => {
  const ids = new Set(assignments[ingredientId] ?? []);
  return areas.filter((a) => ids.has(a.storageAreaId)).map((a) => a.areaName);
};
