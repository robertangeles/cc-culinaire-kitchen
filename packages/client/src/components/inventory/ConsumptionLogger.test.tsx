import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

/**
 * The "that's a move, not usage" guardrail.
 *
 * Background: stock carried to the bar is still sellable — it leaves the site
 * only when it sells or is wasted. Logging it as FOH usage deducts it once now
 * and again at the sale (double-deduction), and shows the difference as phantom
 * yield variance. The intercept catches that entry before it is written.
 *
 * The line the tests defend: it must fire for sellable stock (KITCHEN_INGREDIENT,
 * FOH_CONSUMABLE) and must NOT fire for OPERATIONAL_SUPPLY — napkins taken to
 * the floor genuinely are consumed, so FOH usage is right for them.
 */

const logConsumption = vi.fn(async () => ({}));

function item(overrides: Record<string, unknown> = {}) {
  return {
    ingredientId: "ing-1",
    ingredientName: "Shiraz",
    ingredientCategory: "spirits",
    itemType: "KITCHEN_INGREDIENT",
    baseUnit: "bottle",
    unitOverride: null,
    activeInd: true,
    currentQty: "24",
    ...overrides,
  };
}

let mockItems: ReturnType<typeof item>[] = [item()];

vi.mock("../../context/LocationContext.js", () => ({
  useLocation: () => ({ selectedLocationId: "loc-1" }),
}));

vi.mock("../../hooks/useMenuItems.js", () => ({
  useMenuItems: () => ({ items: [] }),
}));

vi.mock("../../hooks/useInventory.js", () => ({
  useLocationIngredients: () => ({
    items: mockItems,
    isLoading: false,
    refresh: vi.fn(),
  }),
  useConsumptionLog: () => ({
    logs: [],
    isLoading: false,
    logConsumption,
    editLog: vi.fn(),
    deleteLog: vi.fn(),
  }),
}));

const { default: ConsumptionLogger } = await import("./ConsumptionLogger.js");

/** Walk the operator flow: pick a reason, filter to the item, select it, enter qty. */
async function fillEntry(reasonLabel: string, itemName: string, qty = "4") {
  fireEvent.click(screen.getByRole("button", { name: reasonLabel }));

  const filter = screen.getByPlaceholderText("Filter items...");
  fireEvent.change(filter, { target: { value: itemName } });
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(itemName) }));

  const qtyInput = await screen.findByPlaceholderText("0.0");
  fireEvent.change(qtyInput, { target: { value: qty } });
}

/** The submit button reads "Transfer" (or "Logging..." mid-flight). */
function submit() {
  fireEvent.click(screen.getByRole("button", { name: /^transfer$/i }));
}

describe("ConsumptionLogger — move-not-usage guardrail", () => {
  beforeEach(() => {
    mockItems = [item()];
    logConsumption.mockClear();
  });
  afterEach(() => vi.clearAllMocks());

  it("intercepts FOH usage of a sellable kitchen ingredient", async () => {
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "Shiraz");

    submit();

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/that's a move, not usage/i)).toBeInTheDocument();
    // The whole point: nothing was written.
    expect(logConsumption).not.toHaveBeenCalled();
  });

  it("intercepts FOH usage of an FOH consumable", async () => {
    mockItems = [item({ itemType: "FOH_CONSUMABLE", ingredientName: "San Pellegrino" })];
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "San Pellegrino");

    submit();

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(logConsumption).not.toHaveBeenCalled();
  });

  it("does NOT intercept FOH usage of an operational supply — napkins really are consumed", async () => {
    mockItems = [item({ itemType: "OPERATIONAL_SUPPLY", ingredientName: "Napkins", baseUnit: "each" })];
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "Napkins");

    submit();

    await waitFor(() => expect(logConsumption).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does NOT intercept a non-FOH reason on sellable stock", async () => {
    render(<ConsumptionLogger />);
    await fillEntry("Kitchen", "Shiraz");

    submit();

    await waitFor(() => expect(logConsumption).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("'Log as usage anyway' is a real escape hatch — staff comps still get logged", async () => {
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "Shiraz");
    submit();
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: /log as usage anyway/i }));

    await waitFor(() => expect(logConsumption).toHaveBeenCalledTimes(1));
    expect(logConsumption).toHaveBeenCalledWith(
      expect.objectContaining({ ingredientId: "ing-1", reason: "foh_operations", quantity: 4 }),
    );
  });

  it("'Record as movement' hands the item and amount to the movement form", async () => {
    const onRecordMovement = vi.fn();
    render(<ConsumptionLogger onRecordMovement={onRecordMovement} />);
    await fillEntry("FOH", "Shiraz");
    submit();
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: /record as movement/i }));

    // The redirect is the point of the guardrail: it must carry the operator's
    // work across, and must NOT write the consumption log it just intercepted.
    expect(onRecordMovement).toHaveBeenCalledWith({
      item: expect.objectContaining({ ingredientId: "ing-1", ingredientName: "Shiraz" }),
      quantity: 4,
    });
    expect(logConsumption).not.toHaveBeenCalled();
  });

  it("offers no movement redirect when there's nowhere to send them", async () => {
    // No onRecordMovement prop: the warning still fires, but a button that
    // goes nowhere would be worse than no button.
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "Shiraz");
    submit();
    await screen.findByRole("dialog");

    expect(screen.queryByRole("button", { name: /record as movement/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /log as usage anyway/i })).toBeInTheDocument();
  });

  it("'Go back' dismisses without writing anything", async () => {
    render(<ConsumptionLogger />);
    await fillEntry("FOH", "Shiraz");
    submit();
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: /go back/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(logConsumption).not.toHaveBeenCalled();
  });

  it("lets usage be logged for an item whose quantity the server left out (no inventory:cost)", async () => {
    const { currentQty: _hidden, ...blind } = item();
    mockItems = [blind as ReturnType<typeof item>];
    render(<ConsumptionLogger />);
    await fillEntry("Kitchen", "Shiraz");

    submit();

    await waitFor(() => expect(logConsumption).toHaveBeenCalledWith(expect.objectContaining({ ingredientId: "ing-1", quantity: 4 })));
    expect(screen.queryByText("Out of stock")).toBeNull();
  });

  it("still blocks an item a holder of inventory:cost sees at zero", async () => {
    mockItems = [item({ currentQty: "0" })];
    render(<ConsumptionLogger />);
    fireEvent.click(screen.getByRole("button", { name: "Kitchen" }));
    fireEvent.change(screen.getByPlaceholderText("Filter items..."), { target: { value: "Shiraz" } });

    expect((await screen.findByRole("button", { name: /Shiraz/ })).hasAttribute("disabled")).toBe(true);
  });
});

describe("ConsumptionLogger — success flash timer", () => {
  const FLASH = /logged successfully/i;

  /** Same flow as fillEntry, synchronous so it works under fake timers. */
  function fillSync(qty = "4") {
    fireEvent.click(screen.getByRole("button", { name: "Kitchen" }));
    fireEvent.change(screen.getByPlaceholderText("Filter items..."), { target: { value: "Shiraz" } });
    fireEvent.click(screen.getByRole("button", { name: /Shiraz/ }));
    fireEvent.change(screen.getByPlaceholderText("0.0"), { target: { value: qty } });
  }

  async function saveOne() {
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(0);
    });
    // Let the 50 ms focus timers drain so only the success timer is left.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
    });
  }

  beforeEach(() => {
    mockItems = [item()];
    logConsumption.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("cancels the timer on unmount", async () => {
    const { unmount } = render(<ConsumptionLogger />);
    await saveOne();
    expect(screen.getByText(FLASH)).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("creates no timer when a save succeeds after unmount", async () => {
    let resolveSave!: (v: object) => void;
    logConsumption.mockImplementationOnce(() => new Promise((r) => { resolveSave = r; }));
    const { unmount } = render(<ConsumptionLogger />);
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(60);
    });
    expect(vi.getTimerCount()).toBe(0);

    unmount();
    await act(async () => {
      resolveSave({});
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a save that fails after unmount", async () => {
    let rejectSave!: (e: Error) => void;
    logConsumption.mockImplementationOnce(() => new Promise((_, rej) => { rejectSave = rej; }));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(<ConsumptionLogger />);
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(60);
    });

    unmount();
    await act(async () => {
      rejectSave(new Error("late failure"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(vi.getTimerCount()).toBe(0);
    expect(errSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("shows the message at 1499 ms and clears it at 1500 ms while mounted", async () => {
    render(<ConsumptionLogger />);
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(FLASH)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1499);
    });
    expect(screen.getByText(FLASH)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByText(FLASH)).not.toBeInTheDocument();
  });

  it("rapid repeated logs keep the latest message for its full 1500 ms", async () => {
    render(<ConsumptionLogger />);
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(FLASH)).toBeInTheDocument();

    // Second log at t=1000. The first timer would have fired at t=1500.
    fillSync();
    await act(async () => {
      submit();
      await vi.advanceTimersByTimeAsync(0);
    });

    // t=1000+1499 = 2499: still visible (first timer is long past).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1499);
    });
    expect(screen.getByText(FLASH)).toBeInTheDocument();

    // t=2500: cleared.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByText(FLASH)).not.toBeInTheDocument();
  });
});
