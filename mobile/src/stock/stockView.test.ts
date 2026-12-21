import { describe, it, expect } from "vitest";
import type { LocationDashboard, LocationItem } from "@culinaire/shared/schemas/storeRoom";
import { alertLists, areasOf, categoryChoices, categoryLabel, findItems, itemTypeChoices, money, qtyText, valueRows, type UseFilter } from "./stockView";

const item = (over: Partial<LocationItem> = {}): LocationItem => ({ ingredientId: "i1", ingredientName: "Salt", ingredientCategory: "dry_goods", itemType: "KITCHEN_INGREDIENT", baseUnit: "kg", parLevel: 10, activeInd: true, currentQty: 2, lastCountedDttm: null, supplierName: null, ...over });
const dashboard = (over: Partial<LocationDashboard["stockSummary"]> = {}): LocationDashboard => ({
  stockLevels: [{ ingredientId: "i9", ingredientName: "Saffron", ingredientCategory: "spices", baseUnit: "g", currentQty: 1, parLevel: 20 }],
  stockSummary: { lowCount: 1, criticalCount: 2, lowIngredientIds: ["i2"], criticalIngredientIds: ["i1", "i9"], ...over },
  activeSession: null,
  lastCompletedSession: null,
});

describe("blind count: a figure the server left out is a dash, never a zero", () => {
  it("writes a quantity with its unit, and a dash for one that is hidden or not recorded", () => {
    expect(qtyText(2.5, "kg")).toBe("2.5 kg");
    expect(qtyText(0, "kg")).toBe("0 kg");
    expect(qtyText(1 / 3, "L")).toBe("0.33 L");
    expect(qtyText(undefined, "kg")).toBe("—");
    expect(qtyText(null, "kg")).toBe("—");
  });

  it("lists low and critical items from the server's ids, with a dash where the quantity is hidden", () => {
    const { critical, low } = alertLists(dashboard(), [item(), item({ ingredientId: "i2", ingredientName: "Flour", currentQty: undefined, parLevel: 25 })]);
    expect(critical.map((a) => [a.name, a.onHand, a.par])).toEqual([["Saffron", "1 g", "20 g"], ["Salt", "2 kg", "10 kg"]]);
    expect(low.map((a) => [a.name, a.onHand, a.par])).toEqual([["Flour", "—", "25 kg"]]);
  });

  it("still names an item the item list does not hold", () => {
    expect(alertLists(dashboard({ criticalIngredientIds: ["gone"] }), []).critical).toEqual([{ ingredientId: "gone", name: "An item no longer in the catalogue", onHand: "—", par: "—" }]);
  });

  it("shows no value rows when the server sent no value", () => {
    expect(valueRows(dashboard())).toBeNull();
    expect(valueRows(dashboard({ stockValue: 1500.4, valueByCategory: [{ category: "dry_goods", value: 300 }, { category: "proteins", value: 1200.4 }] }))).toEqual({ total: "$1,500", rows: [{ label: "Proteins", value: "$1,200", share: 0.8 }, { label: "Dry Goods", value: "$300", share: 0.2 }] });
  });
});

describe("item lookup", () => {
  const items = [item({ ingredientName: "Sea salt", ingredientId: "a" }), item({ ingredientName: "Salted butter", ingredientId: "b", activeInd: false }), item({ ingredientName: "Basil", ingredientId: "c" })];

  it("lists the items active here, A to Z, when nothing is typed", () => {
    expect(findItems(items, "").map((i) => i.ingredientName)).toEqual(["Basil", "Sea salt"]);
  });

  it("searches the whole catalogue by name, active or not, best match first", () => {
    expect(findItems(items, "sal").map((i) => i.ingredientName)).toEqual(["Salted butter", "Sea salt"]);
  });

  it("applies an explicit use filter before ranking and the 50 limit", () => {
    expect(findItems(items, "", "here").map((i) => i.ingredientName)).toEqual(["Basil", "Sea salt"]);
    expect(findItems(items, "", "not-here").map((i) => i.ingredientName)).toEqual(["Salted butter"]);
    expect(findItems(items, "sal", "here").map((i) => i.ingredientName)).toEqual(["Sea salt"]);
    expect(findItems(items, "basil", "not-here")).toEqual([]);
    const many = Array.from({ length: 60 }, (_, n) => item({ ingredientId: `x${n}`, ingredientName: `Salt ${n}`, activeInd: n >= 55 }));
    expect(findItems(many, "salt", "here")).toHaveLength(5);
    expect(findItems(many, "salt")).toHaveLength(50);
  });

  it("narrows by category before ranking and the 50 limit, with the use filter and the query", () => {
    const lime = [item({ ingredientId: "a", ingredientName: "Lime powder" }), item({ ingredientId: "b", ingredientName: "Lime", ingredientCategory: "produce" }), item({ ingredientId: "c", ingredientName: "Lime syrup", activeInd: false }), item({ ingredientId: "d", ingredientName: "Lime peel", ingredientCategory: "" }), item({ ingredientId: "e", ingredientName: "Lime mix", ingredientCategory: "other" })];
    const names = (query: string, use: UseFilter, category: string) => findItems(lime, query, use, category).map((i) => i.ingredientName);
    expect(names("", "default", "dry_goods")).toEqual(["Lime powder"]);
    expect(names("", "not-here", "dry_goods")).toEqual(["Lime syrup"]);
    expect(names("  LIME ", "here", "dry_goods")).toEqual(["Lime powder"]);
    expect(names("lime", "default", "other").sort()).toEqual(["Lime mix", "Lime peel"]);
    expect(names("zzzz", "default", "produce")).toEqual([]);
    expect(categoryChoices(lime).map((c) => c.label)).toEqual(["Dry Goods", "Other", "Produce"]);
    const many = [...Array.from({ length: 55 }, (_, n) => item({ ingredientId: `p${n}`, ingredientName: `Lime ${n}`, ingredientCategory: "produce" })), item({ ingredientId: "d1", ingredientName: "Dried lime" })];
    expect(findItems(many, "lime")).toHaveLength(50);
    expect(findItems(many, "lime", "default", "dry_goods").map((i) => i.ingredientName)).toEqual(["Dried lime"]);
  });

  it("narrows by item type before ranking and the 50 limit, keeps blank types under all types, and combines with the other filters", () => {
    const mix = [item({ ingredientId: "k", ingredientName: "Lime mix" }), item({ ingredientId: "f", ingredientName: "Lime cups", itemType: "FOH_CONSUMABLE" }), item({ ingredientId: "x", ingredientName: "Lime peel", itemType: "" }), item({ ingredientId: "n", ingredientName: "Lime wedge", itemType: undefined as unknown as string }), item({ ingredientId: "o", ingredientName: "Lime tray", itemType: "FOH_CONSUMABLE", ingredientCategory: "produce", activeInd: false })];
    const ids = (query: string, use: UseFilter, category: string, type: string) => findItems(mix, query, use, category, type).map((i) => i.ingredientId).sort();
    expect(itemTypeChoices(mix)).toEqual([{ value: "FOH_CONSUMABLE", label: "FOH Consumable" }, { value: "KITCHEN_INGREDIENT", label: "Kitchen Ingredient" }]);
    expect(ids("lime", "default", "", "")).toEqual(["f", "k", "n", "o", "x"]);
    expect(ids("lime", "default", "", "FOH_CONSUMABLE")).toEqual(["f", "o"]);
    expect(ids("lime", "default", "", "KITCHEN_INGREDIENT")).toEqual(["k"]);
    expect(ids("lime", "not-here", "produce", "FOH_CONSUMABLE")).toEqual(["o"]);
    expect(ids("lime", "here", "produce", "FOH_CONSUMABLE")).toEqual([]);
    const many = [...Array.from({ length: 55 }, (_, n) => item({ ingredientId: `m${n}`, ingredientName: `Lime mix ${n}` })), item({ ingredientId: "t", ingredientName: "Lime drink cups", itemType: "FOH_CONSUMABLE" })];
    expect(findItems(many, "lime")).toHaveLength(50);
    expect(findItems(many, "lime").map((i) => i.ingredientId)).not.toContain("t");
    expect(findItems(many, "lime", "default", "", "FOH_CONSUMABLE").map((i) => i.ingredientId)).toEqual(["t"]);
  });

  it("names the areas an item is kept in, in the venue's order", () => {
    const areas = [{ storageAreaId: "a1", areaName: "Dry Store" }, { storageAreaId: "a2", areaName: "Cool Room" }];
    expect(areasOf("i1", { i1: ["a2", "a1", "gone"] }, areas)).toEqual(["Dry Store", "Cool Room"]);
    expect(areasOf("i2", {}, areas)).toEqual([]);
  });

  it("writes categories and money as the web does", () => {
    expect(categoryLabel("dry_goods")).toBe("Dry Goods");
    expect(categoryLabel("")).toBe("Other");
    expect(money(1234.5)).toBe("$1,235");
  });
});
