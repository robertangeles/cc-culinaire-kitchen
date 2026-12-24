// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { NOW } from "./stockHarness";
import { dashboard, item, makeStoreRoom, storeRoom } from "./storeRoomHarness";
import { ApiError } from "../src/api/client";
import { routerMock, searchParams, sessionState } from "../testing/mocks";

vi.mock("../src/stock/StockProvider", async () => {
  const { storeRoom } = await import("./storeRoomHarness");
  return {
    useStock: () => {
      const snap = useSyncExternalStore(storeRoom.stock.subscribe, storeRoom.stock.getSnapshot);
      return { store: storeRoom.stock, snap };
    },
  };
});
vi.mock("../src/runtime/appContext", async () => {
  const { sessionMock, sessionState, authApiMock } = await import("../testing/mocks");
  return { session: sessionMock, authApi: authApiMock, googleEnabled: false, appleEnabled: false, useSession: () => sessionState.current };
});
vi.mock("../src/runtime/appOutbox", async () => {
  const { storeRoom } = await import("./storeRoomHarness");
  return { get outbox() { return storeRoom.outbox; }, runner: { kick: vi.fn() } };
});

import StockHome from "../app/(app)/(stock)/index";
import Items from "../app/(app)/(stock)/items";
import ItemScreen from "../app/(app)/(stock)/item/[ingredientId]";
import RequestNew from "../app/(app)/(stock)/request-new";
import Requests from "../app/(app)/(stock)/requests";

const main = { storeLocationId: "L1", organisationId: 1, locationName: "Main Kitchen", classification: "branch" };
const signIn = (permissions: string[]) => (sessionState.current = { state: { phase: "ready", user: { userId: 1, userName: "Cook", userEmail: "c@x.test", mfaEnabled: false, roles: [], permissions }, location: main, locations: [main] }, busy: false });

beforeEach(() => {
  signIn(["inventory:count", "inventory:cost"]);
  searchParams.current = {};
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the stock dashboard", () => {
  const withValue = dashboard({ activeSession: { submitted: 1, total: 3 } }, { lowIngredientIds: ["i2"], stockValue: 1520.4, valueByCategory: [{ category: "spirits", value: 1200 }, { category: "dry_goods", value: 320.4 }] });
  const items = [item(), item({ ingredientId: "i2", ingredientName: "Tonic", ingredientCategory: "beverages", baseUnit: "each", currentQty: 10, parLevel: 24 })];

  it("shows the server's critical and low counts, opens each list to its items and an item to its page, and the value for a cost holder", async () => {
    await makeStoreRoom({ dashboard: withValue, items });
    render(<StockHome />);
    expect(screen.getByRole("button", { name: "Critical, reorder now: 1 item" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Low stock, keep an eye on it: 1 item" })).toBeTruthy();
    expect(screen.getByText("$1,520")).toBeTruthy();
    expect(screen.getByLabelText("Spirits, $1,200")).toBeTruthy();
    expect(screen.getByText("Stock take in progress: 1 of 3 submitted")).toBeTruthy();
    press("Low stock, keep an eye on it: 1 item");
    press("Tonic, on hand 10 each, par 24 each");
    expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/item/[ingredientId]", params: { ingredientId: "i2" } });
  });

  it("shows a blind counter the same lists with dashes for quantities and no value at all", async () => {
    signIn(["inventory:count"]);
    await makeStoreRoom({ canSeeQty: false, dashboard: dashboard({ stockLevels: [{ ingredientId: "i1", ingredientName: "Gin", ingredientCategory: "spirits", baseUnit: "L", parLevel: 6 }] }), items });
    render(<StockHome />);
    press("Critical, reorder now: 1 item");
    expect(screen.getByRole("button", { name: "Gin, on hand —, par 6 L" })).toBeTruthy();
    expect(screen.queryByText("Stock value")).toBeNull();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("says when nothing is low", async () => {
    await makeStoreRoom({ dashboard: dashboard({}, { criticalIngredientIds: [] }) });
    render(<StockHome />);
    expect(screen.getByText("Nothing is running low")).toBeTruthy();
    expect(screen.queryByText("No stock figures yet")).toBeNull();
  });

  it("says when nothing has been counted yet, and only that", async () => {
    await makeStoreRoom({ dashboard: dashboard({ stockLevels: [] }, { criticalIngredientIds: [] }) });
    render(<StockHome />);
    expect(screen.queryByText("Nothing is running low")).toBeNull();
    expect(screen.getByText("No stock figures yet")).toBeTruthy();
  });

  it("says it is offline and that nothing was downloaded yet", async () => {
    await makeStoreRoom({ readsFail: new ApiError("network") });
    render(<StockHome />);
    expect(screen.getByText(/the stock figures have not been downloaded to this phone yet/)).toBeTruthy();
  });

  it("leads to lookup, a new request and my requests", async () => {
    await makeStoreRoom();
    render(<StockHome />);
    press("Look up an item");
    press("Ask for a new item");
    press("My requests");
    expect(routerMock.push.mock.calls.slice(-3)).toEqual([["/items"], ["/request-new"], ["/requests"]]);
  });
});

describe("item lookup", () => {
  const items = [item(), item({ ingredientId: "i4", ingredientName: "Basil", ingredientCategory: "produce", baseUnit: "bunch", currentQty: 2 })];
  const catalogue = [{ ingredientId: "i1", ingredientName: "Gin", baseUnit: "L", ingredientCategory: "spirits" }, { ingredientId: "i3", ingredientName: "Gin syrup", baseUnit: "L", ingredientCategory: "spirits" }];

  const openFilters = () => fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));

  it("lists the items used here, searches the whole catalogue, and asks for what is missing", async () => {
    await makeStoreRoom({ items, catalogue });
    render(<Items />);
    expect(screen.getAllByRole("button", { name: /, on hand / }).map((b) => b.getAttribute("aria-label")?.split(",")[0])).toEqual(["Basil", "Gin"]);
    type("Search the catalogue", "gin");
    expect(screen.getByRole("button", { name: "Gin syrup, Spirits, on hand —, not used here" })).toBeTruthy();
    type("Search the catalogue", "yuzu");
    expect(screen.getByText('Nothing in the catalogue matches "yuzu".')).toBeTruthy();
    press("Not in the catalogue? Ask for it");
    expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/request-new", params: { name: "yuzu" } });
    press("Back");
    expect(routerMock.back).toHaveBeenCalled();
  });

  it("narrows lookup to items used here or not used here, resets, and keeps missing quantities hidden", async () => {
    await makeStoreRoom({ canSeeQty: false, items: [...items, item({ ingredientId: "i5", ingredientName: "Yuzu", activeInd: false })], catalogue });
    render(<Items />);
    openFilters();
    const names = () => screen.getAllByRole("button", { name: /, on hand / }).map((b) => b.getAttribute("aria-label")?.split(",")[0]);
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    expect(names()).toEqual(["Gin syrup", "Yuzu"]);
    expect(screen.getByRole("button", { name: /^Yuzu, .*, on hand —, not used here$/ })).toBeTruthy();
    type("Search the catalogue", "basil");
    expect(screen.getByText('No not used here items match "basil", but the catalogue has a match.')).toBeTruthy();
    expect(screen.queryByText(/Nothing in the catalogue matches/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all matches (Default)" }));
    expect(names()).toEqual(["Basil"]);
    expect((screen.getByLabelText("Search the catalogue") as HTMLInputElement).value).toBe("basil");
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    fireEvent.click(screen.getByRole("tab", { name: "Used here" }));
    expect(names()).toEqual(["Basil"]);
    fireEvent.click(screen.getByRole("tab", { name: "Default" }));
    type("Search the catalogue", "");
    expect(names()).toEqual(["Basil", "Gin"]);
  });

  it("shows only the low or only the critical items, and recovers from an empty level without offering a new item", async () => {
    await makeStoreRoom({ items: [item({ ingredientName: "Flour", currentQty: 4, parLevel: null, orgParLevel: 10 }), item({ ingredientId: "i4", ingredientName: "Sugar", currentQty: 9, parLevel: 10 })] });
    render(<Items />);
    const names = () => screen.queryAllByRole("button", { name: /, on hand / }).map((b) => b.getAttribute("aria-label")?.split(",")[0]);
    openFilters();
    fireEvent.click(screen.getByRole("tab", { name: "Low stock" }));
    expect(names()).toEqual(["Flour"]);
    expect(screen.getByRole("button", { name: "Low only" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Critical stock" }));
    expect(screen.getByRole("button", { name: "Critical only" })).toBeTruthy();
    expect(screen.getByText("No critical stock items to show, but the catalogue has items.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    press("Show all matches (Default)");
    expect(names()).toEqual(["Flour", "Sugar"]);
    expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
  });

  it("offers no level to someone who may not see quantities", async () => {
    await makeStoreRoom({ canSeeQty: false, items });
    render(<Items />);
    openFilters();
    expect(screen.queryByRole("tab", { name: /stock$/ })).toBeNull();
  });

  it("narrows lookup by category offline, keeps the query on reset, and discloses no hidden quantity", async () => {
    await makeStoreRoom({ canSeeQty: false, items, catalogue: [...catalogue, { ingredientId: "i4", ingredientName: "Basil", baseUnit: "bunch", ingredientCategory: "produce" }], readsFail: new ApiError("network") });
    render(<Items />);
    openFilters();
    const names = () => screen.getAllByRole("button", { name: /, on hand / }).map((b) => b.getAttribute("aria-label")?.split(",")[0]);
    expect(screen.getByText(/You're offline/)).toBeTruthy();
    type("Search the catalogue", "gin");
    fireEvent.click(screen.getByRole("tab", { name: "Spirits" }));
    expect(names()).toEqual(["Gin", "Gin syrup"]);
    expect(screen.getByRole("button", { name: "Gin syrup, Spirits, on hand —, not used here" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Produce" }));
    expect(screen.getByText('No Produce items match "gin", but the catalogue has a match.')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all matches (Default)" }));
    expect((screen.getByLabelText("Search the catalogue") as HTMLInputElement).value).toBe("gin");
    expect(names()).toEqual(["Gin", "Gin syrup"]);
    fireEvent.click(screen.getByRole("tab", { name: "Produce" }));
    fireEvent.click(screen.getByRole("tab", { name: "All categories" }));
    expect(names()).toEqual(["Gin", "Gin syrup"]);
    expect(screen.queryByText(/\d\s?(kg|L|bunch)\b/)).toBeNull();
    expect(screen.getByText(/You're offline/)).toBeTruthy();
  });

  it("narrows lookup by item type offline, keeps the query and category on type reset, and shows no hidden quantity", async () => {
    const typed = [{ ingredientId: "k", ingredientName: "Lime mix", baseUnit: "kg", ingredientCategory: "beverages", itemType: "KITCHEN_INGREDIENT" }, { ingredientId: "f", ingredientName: "Lime cups", baseUnit: "each", ingredientCategory: "beverages", itemType: "FOH_CONSUMABLE" }, { ingredientId: "b", ingredientName: "Lime peel", baseUnit: "kg", ingredientCategory: "beverages" }];
    await makeStoreRoom({ canSeeQty: false, catalogue: typed, readsFail: new ApiError("network") });
    render(<Items />);
    openFilters();
    const names = () => screen.getAllByRole("button", { name: /, on hand / }).map((b) => b.getAttribute("aria-label")?.split(",")[0]);
    type("Search the catalogue", "lime");
    fireEvent.click(screen.getByRole("tab", { name: "Beverages" }));
    expect(names().sort()).toEqual(["Lime cups", "Lime mix", "Lime peel"]);
    fireEvent.click(screen.getByRole("tab", { name: "FOH Consumable" }));
    expect(names()).toEqual(["Lime cups"]);
    fireEvent.click(screen.getByRole("tab", { name: "Kitchen Ingredient" }));
    expect(names()).toEqual(["Lime mix"]);
    type("Search the catalogue", "cups");
    expect(screen.getByText('No Kitchen Ingredient Beverages items match "cups", but the catalogue has a match.')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "All types" }));
    expect((screen.getByLabelText("Search the catalogue") as HTMLInputElement).value).toBe("cups");
    expect(names()).toEqual(["Lime cups"]);
    type("Search the catalogue", "lime");
    expect(names().sort()).toEqual(["Lime cups", "Lime mix", "Lime peel"]);
    expect(screen.getByRole("button", { name: "Lime mix, Beverages, on hand —, not used here" })).toBeTruthy();
    expect(screen.queryByText(/\d\s?kg\b/)).toBeNull();
  });

  it("scopes a blank-query empty state when only catalogue rows exist, hides the request, and recovers on type reset", async () => {
    const only = [{ ingredientId: "u", ingredientName: "Lime spare cups", baseUnit: "each", ingredientCategory: "beverages", itemType: "FOH_CONSUMABLE" }, { ingredientId: "n", ingredientName: "QA napkin", baseUnit: "each", ingredientCategory: "other", itemType: "OPERATIONAL_SUPPLY" }];
    await makeStoreRoom({ canSeeQty: false, catalogue: only, readsFail: new ApiError("network") });
    render(<Items />);
    expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
    openFilters();
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    fireEvent.click(screen.getByRole("tab", { name: "Beverages" }));
    fireEvent.click(screen.getByRole("tab", { name: "Operational Supply" }));
    expect(screen.getByRole("button", { name: "Filters (3)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all matches (Default)" }));
    expect(screen.getAllByRole("button", { name: /, on hand / })).toHaveLength(2);
    expect(screen.queryByText(/Every item in the catalogue is used here|No items are in use/)).toBeNull();
    // Recovered rows must not bring the new-item request back: the catalogue has these items.
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Default" }));
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    fireEvent.click(screen.getByRole("tab", { name: "Beverages" }));
    fireEvent.click(screen.getByRole("tab", { name: "Operational Supply" }));
    expect(screen.getByText("No Operational Supply Beverages not used here items to show, but the catalogue has items.")).toBeTruthy();
    expect(screen.queryByText(/Every item in the catalogue is used here/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "All types" }));
    expect(screen.getByRole("button", { name: "Lime spare cups, Beverages, on hand —, not used here" })).toBeTruthy();
    // Only the Beverages, not-used-here row returns: Default would hide it and All categories would add the napkin.
    expect(screen.getAllByRole("button", { name: /, on hand / })).toHaveLength(1);
  });

  it("keeps all 13 categories reachable in one swipeable row so the search hit stays near the top", async () => {
    const many = Array.from({ length: 13 }, (_, n) => item({ ingredientId: `c${n}`, ingredientName: n === 4 ? "Lime powder" : `Thing ${n}`, ingredientCategory: `cat_${String(n).padStart(2, "0")}` }));
    await makeStoreRoom({ items: many });
    render(<Items />);
    openFilters();
    const tabs = screen.getAllByRole("tab");
    // The three stock levels come first.
    expect(tabs.map((t) => t.getAttribute("aria-label")).slice(3, 7)).toEqual(["Default", "Used here", "Not used here", "All categories"]);
    expect(tabs).toHaveLength(3 + 3 + 14 + 2);
    const row = screen.getByRole("tab", { name: "All categories" }).parentElement!;
    // One row (a single tablist holds every category), set apart from the use selector by its own scroller.
    expect(row.contains(screen.getByRole("tab", { name: "Cat 12" }))).toBe(true);
    expect(row.contains(screen.getByRole("tab", { name: "Default" }))).toBe(false);
    expect(row.parentElement!.contains(screen.getByRole("tab", { name: "Default" }))).toBe(false);
    type("Search the catalogue", "powder");
    expect(screen.getAllByRole("button", { name: /, on hand / })).toHaveLength(1);
  });

  it("keeps the new-item request for a true catalogue miss under any filter", async () => {
    await makeStoreRoom({ items, catalogue });
    render(<Items />);
    openFilters();
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    type("Search the catalogue", "zzzz");
    expect(screen.getByText('Nothing in the catalogue matches "zzzz".')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not in the catalogue? Ask for it" })).toBeTruthy();
  });

  it("filters from the phone's copy with no signal", async () => {
    await makeStoreRoom({ items, catalogue, readsFail: new ApiError("network") });
    render(<Items />);
    openFilters();
    fireEvent.click(screen.getByRole("tab", { name: "Not used here" }));
    expect(screen.getByText(/You're offline/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gin syrup, Spirits, on hand —, not used here" })).toBeTruthy();
  });

  it("shows current storage areas in venue order on rows and labels, omits stale and absent ones, offline too", async () => {
    const lime = item({ ingredientId: "i7", ingredientName: "Lime powder", ingredientCategory: "dry_goods", baseUnit: "kg", currentQty: 2.5 });
    const rows = [lime, item({ ingredientId: "i8", ingredientName: "Lime zest" }), item({ ingredientId: "i9", ingredientName: "Lime leaf" })];
    const over = { canSeeQty: false, items: rows, areas: [{ storageAreaId: "z", areaName: "Z Prep Shelf" }, { storageAreaId: "a", areaName: "A Cold Room" }], assignments: { i7: ["a", "gone", "z"], i9: ["gone"] } } as NonNullable<Parameters<typeof makeStoreRoom>[0]>;
    await makeStoreRoom(over);
    render(<Items />);
    type("Search the catalogue", "lime");
    const label = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}, `) });
    const check = () => {
      expect(label("Lime powder").getAttribute("aria-label")).toBe("Lime powder, Dry Goods, on hand —, kept in Z Prep Shelf, A Cold Room");
      expect(within(label("Lime powder")).getByText("Z Prep Shelf")).toBeTruthy();
      expect(within(label("Lime powder")).getByText("· Dry Goods")).toBeTruthy();
      expect(within(label("Lime powder")).getByText("+1")).toBeTruthy();
      expect(within(label("Lime zest")).queryByText(/^\+\d/)).toBeNull();
      for (const n of ["Lime zest", "Lime leaf"]) expect(label(n).getAttribute("aria-label")).toBe(`${n}, Spirits, on hand —`);
      expect(screen.queryByText(/gone/)).toBeNull();
    };
    check();
    fireEvent.click(label("Lime powder"));
    expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/item/[ingredientId]", params: { ingredientId: "i7" } });
    over.readsFail = new ApiError("network");
    await storeRoom.stock.refresh();
    await waitFor(() => expect(screen.getByText(/You're offline/)).toBeTruthy());
    check();
  });

  it("shows an item's stock here against par, the server's flag, where it is kept and, for a manager, every location", async () => {
    signIn(["inventory:count", "inventory:manage", "inventory:cost"]);
    searchParams.current = { ingredientId: "i1" };
    await makeStoreRoom({ items, elsewhere: [{ storeLocationId: "L1", locationName: "Main Kitchen", currentQty: 1, parLevel: 6 }, { storeLocationId: "L2", locationName: "Bar", currentQty: null, parLevel: null }] });
    render(<ItemScreen />);
    expect(screen.getByText("Gin")).toBeTruthy();
    expect(screen.getByText("Critical, reorder now")).toBeTruthy();
    expect(screen.getByText("1 L")).toBeTruthy();
    expect(screen.getByText("6 L")).toBeTruthy();
    expect(screen.getByText("Back Bar")).toBeTruthy();
    expect(await screen.findByLabelText("Bar, on hand —, par —")).toBeTruthy();
  });

  it("shows a blind counter a dash for what is on hand, and no other locations", async () => {
    signIn(["inventory:count"]);
    searchParams.current = { ingredientId: "i1" };
    await makeStoreRoom({ canSeeQty: false, items });
    render(<ItemScreen />);
    const onHand = screen.getByText("On hand").parentElement!;
    expect(within(onHand).getByText("—")).toBeTruthy();
    expect(screen.queryByText("At every location")).toBeNull();
  });
});

describe("catalogue requests", () => {
  it("asks for a new item through the queue and lists it as waiting, then sent for review", async () => {
    searchParams.current = { name: "Yuzu juice" };
    const { outbox, request } = await makeStoreRoom();
    render(<RequestNew />);
    expect((screen.getByLabelText("Item name") as HTMLInputElement).value).toBe("Yuzu juice");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Type (optional)" })).getByRole("radio", { name: "Kitchen Ingredient" }));
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Category (optional)" })).getByRole("radio", { name: "Beverages" }));
    type("Unit it's counted in (optional)", "L");
    type("How many you have now (optional)", "2");
    press("Send request");
    await waitFor(() => expect(routerMock.replace).toHaveBeenCalledWith("/requests"));
    cleanup();
    render(<Requests />);
    expect(screen.getByLabelText("Yuzu juice, Waiting to send")).toBeTruthy();
    expect(screen.getByText(/Beverages · 2 L on hand/)).toBeTruthy();
    await outbox.drain();
    await waitFor(() => expect(screen.getByLabelText("Yuzu juice, Sent for review")).toBeTruthy());
    expect(request).toHaveBeenCalledWith("POST", "/api/inventory/catalog-requests", { body: { requestId: "00000000-0000-4000-8000-000000000001", storeLocationId: "L1", itemName: "Yuzu juice", itemType: "KITCHEN_INGREDIENT", category: "beverages", baseUnit: "L", countedQty: 2 } });
  });

  it("will not send a request with no name, and says why", async () => {
    await makeStoreRoom();
    render(<RequestNew />);
    press("Send request");
    expect(await screen.findByText("Give the item a name.")).toBeTruthy();
  });

  it("shows HQ's decision and its reason for a request it did not add", async () => {
    await makeStoreRoom({ mine: [{ requestId: "r2", storeLocationId: "L1", itemName: "Yuzu", itemType: "", category: null, baseUnit: null, countedQty: null, status: "REJECTED", reviewNotes: "Use the citrus juice we stock", createdIngredientId: null, createdDttm: new Date(NOW).toISOString(), updatedDttm: "" }] });
    render(<Requests />);
    await waitFor(() => expect(screen.getByLabelText("Yuzu, Not added")).toBeTruthy());
    expect(screen.getByText("HQ: Use the citrus juice we stock")).toBeTruthy();
  });

  it("says when there are no requests yet", async () => {
    await makeStoreRoom();
    render(<Requests />);
    expect(screen.getByText("You haven't asked for a new item yet.")).toBeTruthy();
  });
});

describe("tablet width", () => {
  it.each([
    ["an iPad (portrait)", 820, 1180],
    ["an iPad (landscape)", 1180, 820],
    ["a phone", 390, 844],
  ])("puts the stock screens in the app's 560 dp column, centred, on %s", async (_name, width, height) => {
    window.innerWidth = width;
    window.innerHeight = height;
    searchParams.current = { ingredientId: "i1" };
    await makeStoreRoom();
    for (const Screen of [StockHome, Items, ItemScreen, RequestNew, Requests]) {
      const { container, unmount } = render(<Screen />);
      const column = [...container.querySelectorAll("div")].find((d) => getComputedStyle(d).maxWidth === "560px");
      expect(column, "a 560 dp column").toBeTruthy();
      expect(getComputedStyle(column!).alignSelf).toBe("center");
      unmount();
    }
  });
});
