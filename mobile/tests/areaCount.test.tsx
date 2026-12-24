// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Profiler, useSyncExternalStore } from "react";
import { barSheet, harness, makeHarness } from "./harness";
import { ApiError } from "../src/api/client";
import { navigationMock, reduceMotion, returnToScreen, routerMock, screenFocus, searchParams } from "../testing/mocks";

vi.mock("../src/count/CountProvider", async () => {
  const { harness } = await import("./harness");
  return {
    currentCountStore: () => harness.store,
    useCount: () => {
      const snap = useSyncExternalStore(harness.store.subscribe, harness.store.getSnapshot);
      return { store: harness.store, snap };
    },
  };
});

/** The signed-in chef and kitchen. `set` publishes them; with `held` the screen is not told. */
const signIn = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const at = (userId: number, storeLocationId: string) => ({ state: { phase: "ready", user: { userId }, location: { storeLocationId } } });
  let snapshot = at(1, "L1");
  return {
    getSnapshot: () => snapshot,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    set: (userId = 1, location = "L1", held = false) => {
      snapshot = at(userId, location);
      if (!held) listeners.forEach((l) => l());
    },
  };
});
vi.mock("../src/runtime/appContext", async () => {
  const { useSyncExternalStore } = await import("react");
  return { session: signIn, useSession: () => useSyncExternalStore(signIn.subscribe, signIn.getSnapshot) };
});

import AreaCount from "../app/(app)/(count)/area/[name]";

const key = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));
const type = (digits: string) => [...digits].forEach((d) => key(d));
/** Wait for the header that says which item is showing. (The faded "next" list also shows the next item's name.) */
const atItem = (n: number) => screen.findByText(`Bar · item ${n} of 2`);
const saveButton = () => screen.getByRole("button", { name: /Save and next|Saving/ });

beforeEach(() => {
  searchParams.current = { name: "Bar" };
  signIn.set();
});

describe("count screen", () => {
  it("shows the item, its unit, and which other area holds it", async () => {
    await makeHarness();
    render(<AreaCount />);
    expect(screen.getByText("Shiraz")).toBeTruthy();
    expect(screen.getByText("Count in kg")).toBeTruthy();
    expect(screen.getByText("Also in Stock Room")).toBeTruthy();
  });

  it("keeps the keypad in the centred 560 dp column, so it does not stretch across an iPad", async () => {
    await makeHarness();
    render(<AreaCount />);
    let column = screen.getByLabelText("Number keypad") as HTMLElement | null;
    while (column && parseFloat(getComputedStyle(column).maxWidth) !== 560) column = column.parentElement;
    expect(column && getComputedStyle(column).alignSelf).toBe("center");
  });

  it("types a number on the keypad and only enables Save once something is typed", async () => {
    await makeHarness();
    render(<AreaCount />);
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    type("42");
    expect(screen.getByLabelText("Shiraz, kg, 42")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("saves the count to the phone's outbox under the current claim and moves to the next item", async () => {
    const { outbox } = await makeHarness();
    render(<AreaCount />);
    type("42");
    fireEvent.click(saveButton());
    await atItem(2);
    const [entry] = await outbox.entriesFor("S1", "Bar");
    expect(entry.command).toMatchObject({ ingredientId: "i1", ingredientName: "Shiraz", rawQty: 42, countedUnit: "kg", claimRevision: 2 });
  });

  it('"0 - none here" on a blank entry records a deliberate zero', async () => {
    const { outbox } = await makeHarness();
    render(<AreaCount />);
    key("Zero, none here");
    expect(screen.getByLabelText("Shiraz, kg, 0")).toBeTruthy();
    fireEvent.click(saveButton());
    await atItem(2);
    expect((await outbox.entriesFor("S1", "Bar"))[0].command.rawQty).toBe(0);
  });

  it("refuses a digit past 99,999 and says why", async () => {
    await makeHarness();
    render(<AreaCount />);
    type("99999");
    key("1");
    expect(screen.getByText("The largest number is 99,999.")).toBeTruthy();
    expect(screen.getByLabelText("Shiraz, kg, 99999")).toBeTruthy();
  });

  it("Skip leaves an item uncounted and moves on; Previous comes back", async () => {
    const { outbox } = await makeHarness();
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await atItem(2);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await atItem(1);
    expect(await outbox.entriesFor("S1", "Bar")).toEqual([]);
  });

  it("shows how far a count has got: Saved on this phone, then Accepted once sent", async () => {
    const { outbox } = await makeHarness();
    render(<AreaCount />);
    type("5");
    fireEvent.click(saveButton());
    await atItem(2);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await atItem(1);
    await screen.findByText("Saved on this phone");
    await outbox.drain();
    await screen.findByText("Accepted");
  });
});

describe("card motion", () => {
  it("advances to the next item with motion on", async () => {
    await makeHarness();
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await atItem(2);
    expect(screen.getByText("Gin")).toBeTruthy();
  });

  it("advances just the same, with no animation, when the phone asks to reduce motion", async () => {
    reduceMotion.current = true;
    await makeHarness();
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await atItem(2);
    // No in-flight transform: the card is at rest the moment it appears.
    const card = screen.getByText("Count in L").closest("div[style*='transform']") as HTMLElement | null;
    expect(card?.style.opacity === "" || card?.style.opacity === "1").toBe(true);
  });
});

describe("a typed number is never dropped silently", () => {
  it("asks before Previous, Skip or Review throws away a number that was not saved, and keeps it on Keep typing", async () => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    await makeHarness();
    render(<AreaCount />);
    type("7");
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(alert).toHaveBeenCalledWith("Discard the number you typed?", "It has not been saved.", expect.any(Array));
    expect(screen.getByLabelText("Shiraz, kg, 7")).toBeTruthy(); // still there, still on item 1

    const buttons = alert.mock.calls[0][2] as Array<{ text: string; onPress?: () => void }>;
    buttons.find((b) => b.text === "Discard")!.onPress!();
    await atItem(2);
    alert.mockRestore();
  });

  it("does not ask when nothing unsaved is typed", async () => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    await makeHarness();
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await atItem(2);
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});

describe("review and submit", () => {
  async function countBoth() {
    const h = await makeHarness();
    render(<AreaCount />);
    key("Zero, none here"); // Shiraz is shared: a zero is a count
    fireEvent.click(saveButton());
    await atItem(2);
    type("3");
    fireEvent.click(saveButton());
    await screen.findByText("Review Bar");
    return h;
  }

  it("lists every item and holds Submit until the counts have reached the server", async () => {
    const { outbox } = await countBoth();
    const submit = screen.getByRole("button", { name: "Submit area" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("2 counts are still waiting to send.")).toBeTruthy();
    await outbox.drain();
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("flags a shared item with no count and says to enter 0 if none", async () => {
    await makeHarness();
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Skip" })); // skip Shiraz (shared)
    await atItem(2);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByText("Review Bar");
    expect(screen.getByText("Not counted here. Also in Stock Room: enter 0 if none.")).toBeTruthy();
    expect(screen.getByText("Enter a count (0 if none) for 1 shared item.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("submits with the claim revision and goes back to the areas list", async () => {
    const { outbox, api } = await countBoth();
    await outbox.drain();
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Submit area" }));
    await waitFor(() => expect(routerMock.replace).toHaveBeenCalledWith("/"));
    expect(api.submitArea).toHaveBeenCalledWith("S1", "Bar", 2);
  });

  it("shows the server's message when it says shared items are still missing", async () => {
    const missing = [{ ingredientId: "i1", ingredientName: "Shiraz", areaNames: ["Stock Room"] }];
    const { outbox } = await (async () => {
      const h = await makeHarness({ api: { submitArea: vi.fn(async () => ({ ok: false as const, missing, message: "Count these items in Bar before submitting: Shiraz" })) } });
      render(<AreaCount />);
      key("Zero, none here");
      fireEvent.click(saveButton());
      await atItem(2);
      type("3");
      fireEvent.click(saveButton());
      await screen.findByText("Review Bar");
      return h;
    })();
    await outbox.drain();
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Submit area" }));
    await screen.findByText("Count these items in Bar before submitting: Shiraz");
    expect(routerMock.replace).not.toHaveBeenCalled();
  });

  it("a review row jumps back to that item", async () => {
    await countBoth();
    const row = screen.getByRole("button", { name: /^Shiraz:/ });
    fireEvent.click(row);
    await atItem(1);
    expect(screen.getByLabelText("Shiraz, kg, 0")).toBeTruthy();
  });
});


describe("a sheet refresh while a count is typed", () => {
  const items = [...barSheet.items, { ingredientId: "i3", ingredientName: "Flour", countUnit: "kg", alsoIn: [] }];
  const [shiraz, gin, flour] = items;
  const sheet = (rows: typeof items) => [{ ...barSheet, items: rows }];
  const noSave = () => expect(screen.queryByRole("button", { name: "Save and next" })).toBeNull();

  /** Type 42 L on Gin (item 2 of 3), then let a refresh replace the sheet. A second refresh restores it. */
  async function typeThenRefresh(after: typeof items) {
    const countSheets = vi.fn().mockResolvedValueOnce(sheet(items)).mockResolvedValueOnce(sheet(after)).mockResolvedValue(sheet(items));
    const h = await makeHarness({ api: { countSheets } });
    const enqueue = vi.spyOn(h.outbox, "enqueue");
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Jump to Gin" }));
    type("42");
    await act(() => h.counts.refresh());
    return { ...h, enqueue };
  }

  it.each([
    ["unchanged", items, "Bar · item 2 of 3"],
    ["reordered", [gin, shiraz, flour], "Bar · item 1 of 3"],
  ])("keeps Gin and saves only Gin when the sheet is %s", async (_, after, progress) => {
    const { enqueue } = await typeThenRefresh(after);
    expect(screen.getByText(progress)).toBeTruthy();
    expect(screen.getByLabelText("Gin, L, 42")).toBeTruthy();
    await act(async () => void fireEvent.click(saveButton()));
    expect(enqueue.mock.calls).toEqual([[expect.objectContaining({ ingredientId: "i2", rawQty: 42, countedUnit: "L" }), expect.any(Function)]]);
  });

  it.each([
    ["another item takes its place", [shiraz, flour]],
    ["its place no longer exists", [shiraz]],
  ])("says Gin was removed and writes nothing when %s", async (_, after) => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const { counts, enqueue } = await typeThenRefresh(after);
    expect(screen.getByText("Gin is no longer on this sheet")).toBeTruthy();
    expect(screen.getByText("42 L was not saved.")).toBeTruthy();
    noSave();
    await act(() => counts.refresh()); // Gin coming back does not bring Save back.
    noSave();
    fireEvent.click(screen.getByRole("button", { name: "Discard 42 L and review Bar" }));
    const buttons = alert.mock.calls[0][2] as Array<{ text: string; onPress?: () => void }>;
    act(() => buttons.find((b) => b.text === "Discard")!.onPress!());
    expect(screen.getByText("Review Bar")).toBeTruthy();
    expect(enqueue).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});

describe("a count never changes unit", () => {
  const [shiraz, gin] = barSheet.items;
  const sheet = (unit: string) => [{ ...barSheet, items: [shiraz, { ...gin, countUnit: unit }] }];

  /** Open Gin on an L sheet, ready for `refresh()` to move it to ml. */
  async function openGin() {
    const h = await makeHarness({ api: { countSheets: vi.fn().mockResolvedValueOnce(sheet("L")).mockResolvedValue(sheet("ml")) } });
    const enqueue = vi.spyOn(h.outbox, "enqueue");
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Jump to Gin" }));
    return { ...h, enqueue, refresh: () => act(() => h.counts.refresh()) };
  }
  const blankMl = () => {
    expect(screen.getByLabelText("Gin, ml, nothing typed")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  };

  it("keeps a typed 42 L as words, leaves ml blank, writes nothing and asks before leaving", async () => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const { counts, enqueue } = await openGin();
    type("42");
    await act(() => counts.refresh());
    fireEvent.click(saveButton());
    blankMl();
    expect(screen.getByText("Unit changed from L to ml.")).toBeTruthy();
    expect(screen.getByText("Not saved: 42 L")).toBeTruthy();
    expect(screen.getByText("42 L was not saved. Enter a count in ml. Press 0 if none.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(alert).toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it("writes nothing on a tap when the sheet has moved on and the screen has not redrawn", async () => {
    const { counts, enqueue } = await openGin();
    type("42");
    counts.getSnapshot().sheets[0].items = sheet("ml")[0].items; // no listener is told
    await act(async () => void fireEvent.click(saveButton()));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([
    [["4", "2"], 42],
    [["Zero, none here"], 0],
  ])("queues one ml command after %j is entered", async (keys, rawQty) => {
    const { enqueue, refresh } = await openGin();
    type("42");
    await refresh();
    keys.forEach(key);
    expect(enqueue).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(saveButton()));
    expect(enqueue.mock.calls).toEqual([[expect.objectContaining({ ingredientId: "i2", rawQty, countedUnit: "ml" }), expect.any(Function)]]);
  });

  it("reopens a saved 7 L filled on L, and read-only with a blank entry on ml", async () => {
    const { enqueue, refresh } = await openGin();
    type("7");
    await act(async () => void fireEvent.click(saveButton()));
    enqueue.mockClear();
    const reopen = () => fireEvent.click(screen.getByRole("button", { name: /^Gin:/ }));
    reopen();
    expect(screen.getByLabelText("Gin, L, 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await refresh();
    reopen();
    blankMl();
    expect(screen.getByText("Saved earlier: 7 L · Saved on this phone")).toBeTruthy();
    expect(screen.getByText("Enter a count in ml to save. Press 0 if none.")).toBeTruthy();
    // The next item after a Save follows the same rule.
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    type("1");
    await act(async () => void fireEvent.click(saveButton()));
    blankMl();
    expect(enqueue.mock.calls).toEqual([[expect.objectContaining({ ingredientId: "i1" }), expect.any(Function)]]);
  });

  it("never fills the entry from a count with an unknown unit", async () => {
    await makeHarness({ api: { areaLines: vi.fn(async () => [{ ingredientId: "i2", rawQty: 7, countedUnit: "" }]) } });
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Jump to Gin" }));
    expect(screen.getByLabelText("Gin, L, nothing typed")).toBeTruthy();
    expect(screen.getByText("Saved earlier in an unknown unit · Accepted")).toBeTruthy();
  });

  it("does not refill a count saved under an earlier claim when Review reopens it", async () => {
    const { counts, api, outbox } = await makeHarness();
    const enqueue = vi.spyOn(outbox, "enqueue");
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Jump to Gin" }));
    type("7");
    await act(async () => void fireEvent.click(saveButton()));
    enqueue.mockClear();
    const session = counts.getSnapshot().session!;
    api.activeSession.mockResolvedValue({ ...session, categories: session.categories.map((c) => ({ ...c, claimRevision: 3 })) });
    await act(() => counts.refresh());
    fireEvent.click(screen.getByRole("button", { name: /^Gin:/ }));
    expect(screen.getByLabelText("Gin, L, nothing typed")).toBeTruthy();
    expect(screen.getByText("Saved earlier: 7 L · Saved on this phone")).toBeTruthy();
    await act(async () => void fireEvent.click(saveButton()));
    expect(enqueue).not.toHaveBeenCalled();
  });

  // A server line carries no claim number, so it cannot be proven to belong to this claim.
  it("never fills the entry from a server line kept across a claim change", async () => {
    const { counts, api, outbox } = await makeHarness({ api: { areaLines: vi.fn(async () => [{ ingredientId: "i2", rawQty: 7, countedUnit: "L" }]) } });
    const enqueue = vi.spyOn(outbox, "enqueue");
    render(<AreaCount />);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const session = counts.getSnapshot().session!;
    api.activeSession.mockResolvedValue({ ...session, categories: session.categories.map((c) => ({ ...c, claimRevision: 3 })) });
    await act(() => counts.refresh());
    fireEvent.click(screen.getByRole("button", { name: /^Gin:/ }));
    expect(screen.getByLabelText("Gin, L, nothing typed")).toBeTruthy();
    expect(screen.getByText("Saved earlier: 7 L · Accepted")).toBeTruthy();
    await act(async () => void fireEvent.click(saveButton()));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("does not fill the next item from the old stock take when it changes during a Save", async () => {
    const areaLines = vi.fn().mockResolvedValueOnce([{ ingredientId: "i2", rawQty: 7, countedUnit: "L" }]).mockResolvedValue([]);
    const { counts, api, outbox } = await makeHarness({ api: { areaLines } });
    // This phone's own S1 count: the only kind that can fill an entry, so the S2 check has something to refuse.
    await outbox.enqueue({ sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i2", ingredientName: "Gin", rawQty: 7, countedUnit: "L" });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const real = outbox.enqueue;
    vi.spyOn(outbox, "enqueue").mockImplementation(async (...args) => (await held, real(...args)));
    render(<AreaCount />);
    type("1");
    fireEvent.click(saveButton());
    api.activeSession.mockResolvedValue({ ...counts.getSnapshot().session!, sessionId: "S2" });
    await act(() => counts.refresh());
    await act(async () => release());
    expect(screen.getByText("A new stock take is open")).toBeTruthy();
    expect(screen.queryByLabelText(/^Gin, L/)).toBeNull();
  });
});

describe("one Save per card", () => {
  const fail = () => { throw new Error("disk full"); };
  const typeDecimal = (whole: string, fraction: string) => {
    type(whole);
    key("Decimal point");
    type(fraction);
  };
  async function holdWrites(over?: Parameters<typeof makeHarness>[0], onCommit = () => {}) {
    const { AccessibilityInfo } = await import("react-native");
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    const h = await makeHarness(over);
    const writes: Array<(error?: Error) => Promise<void>> = [];
    const real = h.outbox.enqueue;
    const enqueue = vi.spyOn(h.outbox, "enqueue").mockImplementation(async (...args) => {
      await new Promise<void>((resolve, reject) => writes.push((error) => act(async () => (error ? reject(error) : resolve()))));
      return real(...args);
    });
    const saveCount = vi.spyOn(h.counts, "saveCount");
    render(<Profiler id="count" onRender={onCommit}><AreaCount /></Profiler>);
    const tap = (times: number) =>
      act(() => {
        const button = saveButton(); // the one drawn before any tap, as a double tap would hit it
        for (let i = 0; i < times; i++) fireEvent.click(button);
      });
    return { ...h, real, writes, enqueue, saveCount, tap, advances: () => announce.mock.calls.length };
  }

  it.each([1, 2])("%i tap(s): one save, one enqueue, one advance, and Gin keeps 2.5 L", async (taps) => {
    const h = await holdWrites();
    typeDecimal("6", "125");
    await h.tap(taps);
    expect(h.advances()).toBe(0);
    await h.writes[0]();
    await atItem(2);
    typeDecimal("2", "5");
    for (const release of h.writes.slice(1)) await release();
    expect([h.saveCount.mock.calls.length, h.enqueue.mock.calls.length, h.advances()]).toEqual([1, 1, 1]);
    expect(screen.getByLabelText("Gin, L, 2.5")).toBeTruthy();
    expect((await h.outbox.entriesFor("S1", "Bar")).map((e) => [e.command.ingredientId, e.command.rawQty])).toEqual([["i1", 6.125]]);
  });

  const [red, gin] = barSheet.items;
  const tonic = { ...gin, ingredientId: "i3", ingredientName: "Tonic" };
  const soda = { ...gin, ingredientId: "i4", ingredientName: "Soda" };
  const four = [red, gin, tonic, soda];
  const ginSaved = "Gin: 42 L · Saved on this phone";
  const gap = "Shiraz: Not counted here. Also in Stock Room: enter 0 if none.";

  // Each case: the sheet that replaces `four` while Gin's Save is held, then what opens: an entry card's
  // label, the Review rows in order, or the empty sheet. Tonic holds an earlier 7 L on this phone.
  it.each([
    ["the next item removed", [red, gin, soda], "Soda, L, nothing typed"],
    ["the sheet reordered", [red, tonic, gin, soda], "Soda, L, nothing typed"],
    ["the next item kept in L", four, "Tonic, L, 7"],
    ["the next item now in ml", [red, gin, { ...tonic, countUnit: "ml" }, soda], "Tonic, ml, nothing typed"],
    ["every later item removed", [red, gin], [gap, ginSaved]],
    ["the saved item removed", [red, tonic, soda], [gap, "Tonic: 7 L · Saved on this phone", "Soda: Not counted"]],
    ["every item removed", [], null],
  ])("opens the next row from the sheet as it is after a held Save: %s", async (_, after, opens) => {
    const cards: string[] = [];
    const countSheets = vi.fn().mockResolvedValueOnce([{ ...barSheet, items: four }]).mockResolvedValue([{ ...barSheet, items: after }]);
    const h = await holdWrites({ api: { countSheets } }, () => void cards.push(document.body.textContent ?? ""));
    const earlier = { sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i3", ingredientName: "Tonic", rawQty: 7, countedUnit: "L" };
    await act(() => h.real(earlier));
    fireEvent.click(screen.getByRole("button", { name: "Jump to Gin" }));
    type("42");
    await h.tap(1);
    await act(() => h.counts.refresh());
    cards.length = 0;
    await h.writes[0]();

    if (opens === null) expect(screen.getByText("There is nothing on this area's sheet yet.")).toBeTruthy();
    else if (typeof opens === "string") expect(screen.getByLabelText(opens)).toBeTruthy();
    else expect(screen.getAllByRole("button", { name: /: / }).map((row) => row.getAttribute("aria-label"))).toEqual(opens);
    // No commit on the way shows a removed item, or claims a unit changed or a count was lost.
    expect(cards.filter((c) => /no longer on this sheet|Unit changed|[Nn]ot saved/.test(c))).toEqual([]);
    // The earlier count is words only, and only on a card in another unit. A removed or moved row is never opened.
    expect(screen.queryByText("Saved earlier: 7 L · Saved on this phone") !== null).toBe(opens === "Tonic, ml, nothing typed");
    if (opens === "Soda, L, nothing typed") expect(cards.filter((c) => c.includes("TonicCount in"))).toEqual([]);
    expect([h.saveCount.mock.calls.length, h.enqueue.mock.calls.length, h.advances()]).toEqual([1, 1, 1]);
    const rows = await h.outbox.entriesFor("S1", "Bar");
    expect(rows.map((e) => e.command)).toEqual([earlier, expect.objectContaining({ ingredientId: "i2", claimRevision: 2, rawQty: 42, countedUnit: "L" })]);
  });

  it("leaves Gin alone when the chef skips there before Shiraz settles", async () => {
    const h = await holdWrites();
    type("6");
    await h.tap(1);
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => buttons![1].onPress!());
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    typeDecimal("2", "5");
    await h.writes[0]();
    expect(screen.getByLabelText("Gin, L, 2.5")).toBeTruthy();
    expect(h.advances()).toBe(0);
    expect(saveButton().getAttribute("aria-disabled")).not.toBe("true");
    alert.mockRestore();
  });

  it("lets a fresh tap retry a failed write, and a later edit save again", async () => {
    const h = await holdWrites();
    h.api.activeSession.mockRejectedValue(new ApiError("network"));
    await act(() => h.counts.refresh());
    type("6");
    await h.tap(2);
    await h.writes[0](new Error("disk full"));
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(screen.getByText("That count wasn't saved. Try again.")).toBeTruthy();
    expect(screen.getByLabelText("Shiraz, kg, 6")).toBeTruthy();
    expect([h.saveCount.mock.calls.length, h.enqueue.mock.calls.length, h.advances()]).toEqual([1, 1, 0]);
    expect(await h.outbox.entriesFor("S1", "Bar")).toEqual([]);
    await h.tap(1);
    await h.writes[1]();
    await atItem(2);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    key("Delete");
    type("7");
    await h.tap(1);
    await h.writes[2](new Error("disk full"));
    expect(screen.getByText("Saved earlier: 6 kg · Saved on this phone")).toBeTruthy();
    await h.tap(1);
    await h.writes[3]();
    await atItem(2);
    expect([h.saveCount.mock.calls.length, h.advances()]).toEqual([4, 2]);
    expect((await h.outbox.entriesFor("S1", "Bar")).map((e) => e.command.rawQty)).toEqual([7]);
  });

  it("never offers a retry while the listener's reload is still pending", async () => {
    const h = await holdWrites();
    let release!: (pending: number) => void;
    vi.spyOn(h.outbox, "otherAccountPending")
      .mockReturnValueOnce(new Promise<number>((resolve) => (release = resolve)))
      .mockRejectedValueOnce(new Error("read failed"));
    type("6");
    await h.tap(1);
    await h.writes[0]();
    await atItem(2);
    await act(async () => release(0));
    expect(screen.queryByText("That count wasn't saved. Try again.")).toBeNull();
    expect([h.saveCount.mock.calls.length, h.enqueue.mock.calls.length, h.advances()]).toEqual([1, 1, 1]);
    key("Review");
    expect(screen.getByRole("button", { name: "Shiraz: 6 kg · Saved on this phone" })).toBeTruthy();
  });

  it("keeps Save off, across Review and back, when nobody can tell whether the count saved", async () => {
    const h = await holdWrites();
    const write = h.rows.set.bind(h.rows);
    const put = vi.spyOn(h.rows, "set").mockImplementationOnce((id, row) => {
      write(id, row); // on the phone, though the app is told the write failed
      throw new Error("disk full");
    });
    h.api.activeSession.mockRejectedValue(new ApiError("network"));
    await act(() => h.counts.refresh());
    type("6");
    await h.tap(1);
    await h.writes[0]();
    const check = "Check the current count for Shiraz before you count it again.";
    const held = () => {
      expect(screen.getByText(check)).toBeTruthy();
      expect(screen.getByText("Shiraz: 6 kg · Saved on this phone")).toBeTruthy(); // the row, apart from this attempt
      expect(screen.getByText("You're offline.")).toBeTruthy();
      expect(screen.getByLabelText("Shiraz, kg, nothing typed")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "6" })).toBeNull();
      expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    };
    held();
    key("Review"); // nothing asks to discard a number that may be saved
    expect(screen.getByText("You're offline.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Shiraz:/ }));
    held();
    await h.tap(1);
    expect([h.enqueue.mock.calls.length, put.mock.calls.length, h.rows.size, h.advances()]).toEqual([1, 1, 1, 0]);
  });

  const shiraz = { sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i1", ingredientName: "Shiraz", rawQty: 6, countedUnit: "kg" };

  it("turns Save off on a reopened card when the earlier write comes back unconfirmed", async () => {
    const h = await holdWrites();
    vi.spyOn(h.rows, "set").mockImplementationOnce(fail);
    type("6");
    await h.tap(1);
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => buttons![1].onPress!());
    key("Review");
    fireEvent.click(screen.getByRole("button", { name: /^Shiraz:/ }));
    type("7");
    await h.writes[0]();
    expect(screen.getByText("Check the current count for Shiraz before you count it again.")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    alert.mockRestore();
  });

  it("opens Review without a discard prompt when a Save after a unit change is unconfirmed", async () => {
    const h = await holdWrites();
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    key("Jump to Gin");
    type("42");
    h.api.countSheets.mockResolvedValue([{ ...barSheet, items: barSheet.items.map((i) => (i.ingredientId === "i2" ? { ...i, countUnit: "ml" } : i)) }]);
    await act(() => h.counts.refresh());
    type("7");
    vi.spyOn(h.rows, "set").mockImplementationOnce(fail);
    await h.tap(1);
    await h.writes[0]();
    key("Review");
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByText("Review Bar")).toBeTruthy();
    alert.mockRestore();
  });

  it("counts an identical re-save as saved when a listener throws after the write", async () => {
    const h = await holdWrites();
    await h.outbox.enqueueCommand("count.saveLine", shiraz); // round the held enqueue
    await h.counts.refresh();
    h.outbox.subscribe(() => {
      throw new Error("observer failed");
    });
    type("6"); // the same number again: the stored row does not change
    await h.tap(1);
    await h.writes.at(-1)!();
    await atItem(2);
    expect([h.enqueue.mock.calls.length, h.advances(), h.rows.size]).toEqual([1, 1, 1]);
  });

  async function overDiscarded() {
    const h = await holdWrites();
    await h.outbox.discard((await h.outbox.enqueueCommand("count.saveLine", shiraz))!.id);
    await h.counts.refresh();
    type("6");
    return { ...h, put: vi.spyOn(h.rows, "set") };
  }

  it("never calls a failed write saved because an older row matches", async () => {
    const h = await overDiscarded();
    h.put.mockImplementationOnce(fail);
    let finishRead = () => {};
    vi.spyOn(h.outbox, "entriesFor").mockReturnValueOnce(new Promise((resolve) => (finishRead = () => resolve([...h.rows.values()] as never))));
    await h.tap(1);
    await h.writes.at(-1)!();
    expect(screen.getByText("Check the current count for Shiraz before you count it again.")).toBeTruthy();
    expect(screen.getByText("Checking the count for Shiraz.")).toBeTruthy();
    await act(async () => finishRead());
    expect(screen.queryByText(/Checking the count|Shiraz: 6 kg/)).toBeNull(); // a thrown-away row is no match
    expect([h.enqueue.mock.calls.length, h.put.mock.calls.length, h.advances()]).toEqual([1, 1, 0]);
  });

  it("offers one fresh retry when the write never started", async () => {
    const h = await overDiscarded();
    await h.tap(2);
    vi.spyOn(h.rows, "values").mockImplementationOnce(fail); // the queue's first read, before it writes
    await h.writes.at(-1)!();
    expect(screen.getByText("That count wasn't saved. Try again.")).toBeTruthy();
    expect([h.enqueue.mock.calls.length, h.put.mock.calls.length, h.advances()]).toEqual([1, 0, 0]);
    await h.tap(1);
    await h.writes.at(-1)!();
    await atItem(2);
    expect([h.enqueue.mock.calls.length, h.put.mock.calls.length, h.advances()]).toEqual([2, 1, 1]);
  });
});

describe("a draft does not outlive its stock take or claim", () => {
  async function ginDraft() {
    const { AccessibilityInfo } = await import("react-native");
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    const h = await makeHarness({ getUserId: () => signIn.getSnapshot().state.user.userId });
    const saveCount = vi.spyOn(h.counts, "saveCount");
    // While `redraw.held`, the store moves on and the screen keeps its old render.
    const redraw = { held: false };
    const subscribe = h.counts.subscribe;
    h.counts.subscribe = (listener) => subscribe(() => void (redraw.held || listener()));
    const view = render(<AreaCount />);
    key("Jump to Gin");
    type("42");
    const session = h.counts.getSnapshot().session!;
    /** Downloads a changed stock take: a new session id, or new values on Bar's claim. */
    const publish = (sessionId: string, bar: object = {}) => {
      const categories = session.categories.map((c) => (c.categoryName === "Bar" ? { ...c, ...bar } : c));
      h.api.activeSession.mockResolvedValue({ ...session, sessionId, categories });
      return h.counts.refresh();
    };
    /** No old digits in the text, in any accessibility label or in anything spoken. */
    const noDigits = () => {
      const labels = [...document.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label"));
      expect([document.body.textContent, ...labels, ...announce.mock.calls].join(" ")).not.toContain("42");
    };
    return { ...h, view, saveCount, announce, publish, noDigits, redraw };
  }
  const lostClaim = { claimedByUserId: null, categoryStatus: "NOT_STARTED" };

  it.each([
    ["a new session", "S2", {}, "A new stock take is open"],
    ["a new claim", "S1", { claimRevision: 3 }, "Bar was started again"],
    ["a lost claim", "S1", lostClaim, "You no longer hold Bar"],
  ])("%s: a Save tap before the redraw writes nothing, and no old digits remain", async (_, id, bar, title) => {
    const h = await ginDraft();
    h.redraw.held = true;
    await act(() => h.publish(id, bar));
    expect(screen.getByLabelText("Gin, L, 42")).toBeTruthy(); // not redrawn yet
    fireEvent.click(saveButton());
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText("The number you typed for Gin was not saved.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Save|Skip|Review|Previous/ })).toBeNull();
    expect(screen.queryByLabelText("Number keypad")).toBeNull();
    h.noDigits();
    await act(() => h.publish("S1")); // the old scope coming back does not bring the card back
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    expect([h.saveCount.mock.calls.length, h.rows.size]).toEqual([0, 0]);
    key("Back to areas");
    expect(routerMock.back).toHaveBeenCalled();
    h.view.unmount();
    render(<AreaCount />); // a fresh selection starts blank
    expect(screen.getByLabelText("Shiraz, kg, nothing typed")).toBeTruthy();
  });

  it("queues one Save to the original scope when nothing changes", async () => {
    const h = await ginDraft();
    await act(async () => void fireEvent.click(saveButton()));
    expect([...h.rows.values()]).toEqual([expect.objectContaining({ userId: 1, command: expect.objectContaining({ sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i2", rawQty: 42, countedUnit: "L" }) })]);
  });

  it.each(["before", "after"])("says and moves nothing when a pending Save settles %s the recovery redraw", async (when) => {
    const h = await ginDraft();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const real = h.outbox.enqueue;
    vi.spyOn(h.outbox, "enqueue").mockImplementation(async (...args) => (await held, real(...args)));
    fireEvent.click(saveButton());
    const settle = async () => {
      release();
      await new Promise((done) => setTimeout(done));
    };
    h.redraw.held = when === "before";
    await act(() => h.publish("S2"));
    await act(settle);
    expect(screen.getByText("A new stock take is open")).toBeTruthy();
    expect(screen.getByText("Check the count for Gin before you rely on it.")).toBeTruthy();
    expect(h.announce).not.toHaveBeenCalled();
    expect([h.saveCount.mock.calls.length, h.rows.size]).toEqual([1, 1]);
  });

  it.each(["moving on", "a removed item"])("keeps the Discard for %s retired after the old claim comes back", async (from) => {
    const h = await ginDraft();
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    if (from === "a removed item") {
      h.api.countSheets.mockResolvedValue([{ ...barSheet, items: [barSheet.items[0]] }]);
      await act(() => h.counts.refresh());
      key("Discard 42 L and review Bar");
    } else key("Previous");
    const discard = (alert.mock.calls[0][2] as Array<{ onPress?: () => void }>)[1];
    h.announce.mockClear(); // only speech after the scope changes must be free of the old digits
    await act(() => h.publish("S1", { claimRevision: 3 }));
    await act(() => h.publish("S1"));
    await act(async () => discard.onPress!());
    expect(screen.getByText("Bar was started again")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Save|Submit/ })).toBeNull();
    expect([h.saveCount.mock.calls.length, h.rows.size]).toEqual([0, 0]);
    expect(routerMock.back).not.toHaveBeenCalled();
    h.noDigits();
    alert.mockRestore();
  });

  /** A Gin draft, ready to go through "Checking" to a new stock take. `moves` logs the text each focus request lands on. */
  async function focusWatch(os: "android" | "ios" | "web") {
    const { AccessibilityInfo, Alert, Platform } = await import("react-native");
    const native = AccessibilityInfo as unknown as { sendAccessibilityEvent?: unknown };
    const before = [Platform.OS, native.sendAccessibilityEvent] as const;
    const moves: string[] = [];
    Platform.OS = os;
    native.sendAccessibilityEvent = (node: HTMLElement) => void moves.push(node.textContent ?? "");
    const log = (e: FocusEvent) => void (os === "web" && (e.target as HTMLElement).tabIndex === -1 && moves.push((e.target as HTMLElement).textContent ?? ""));
    document.addEventListener("focusin", log);
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const h = await ginDraft();
    const real = h.counts.getSnapshot;
    let fake: ReturnType<typeof real> | null = null;
    h.counts.getSnapshot = () => fake ?? real();
    const checking = async () => {
      fake = { ...real(), session: null, phase: "loading", claims: {}, sheets: [] };
      await act(() => h.publish("S1"));
    };
    const confirm = async () => {
      await act(() => h.publish("S2")); // the store moves while the screen still reads "Checking"
      fake = null;
      await act(() => h.publish("S2"));
    };
    const done = () => {
      [Platform.OS, native.sendAccessibilityEvent] = before;
      document.removeEventListener("focusin", log);
      alert.mockRestore();
    };
    return { ...h, alert, moves, checking, confirm, done };
  }
  const CHECKING = "Checking the stock takeGo to areas to continue.";
  const CONFIRMED = "A new stock take is openThe number you typed for Gin was not saved.Go to areas to continue.";
  const comeBack = () => act(async () => ((screenFocus.current = true), returnToScreen()));

  it.each(["android", "ios", "web"] as const)("%s: focus moves once to Checking and once to the confirmed text", async (os) => {
    const h = await focusWatch(os);
    await h.checking();
    const back = screen.getByRole("button", { name: "Back to areas" });
    back.focus();
    await h.confirm();
    expect(h.moves).toEqual([CHECKING, CONFIRMED]);
    const group = screen.getByText("A new stock take is open").parentElement!;
    if (os === "web") expect(document.activeElement).toBe(group);
    expect(group.nextElementSibling).toBe(back);
    back.focus();
    await act(() => h.publish("S2"));
    await comeBack();
    expect(h.moves).toHaveLength(2);
    if (os === "web") expect(document.activeElement).toBe(back);
    expect(h.announce).not.toHaveBeenCalled();
    h.noDigits();
    h.done();
  });

  it("confirmed while out of view: focus waits for the return", async () => {
    const h = await focusWatch("android");
    await h.checking();
    screenFocus.current = false;
    await h.confirm();
    expect(h.moves).toEqual([CHECKING]);
    await comeBack();
    await comeBack();
    expect(h.moves).toEqual([CHECKING, CONFIRMED]);
    expect(h.announce).not.toHaveBeenCalled();
    h.done();
  });

  it.each([["Keep typing", false], ["Keep", true]] as const)("confirmed behind the %s prompt: focus moves again when it closes", async (_, removedItem) => {
    const h = await focusWatch("android");
    if (removedItem) {
      h.api.countSheets.mockResolvedValue([{ ...barSheet, items: [barSheet.items[0]] }]);
      await act(() => h.counts.refresh());
      key("Discard 42 L and review Bar");
    } else key("Previous");
    h.announce.mockClear();
    await h.checking();
    await h.confirm();
    h.moves.length = 0;
    await act(async () => (h.alert.mock.calls[0][2] as Array<{ onPress: () => void }>)[0].onPress());
    expect(h.moves).toEqual([CONFIRMED]);
    expect(h.announce).not.toHaveBeenCalled();
    h.done();
  });

  /** A Gin draft again, recording the text of every committed frame. */
  async function watched() {
    const h = await ginDraft();
    h.view.unmount();
    const frames: string[] = [];
    const screenNow = () => <Profiler id="count" onRender={() => void frames.push(document.body.textContent ?? "")}><AreaCount /></Profiler>;
    const view = render(screenNow());
    key("Jump to Gin");
    type("42");
    /** Only the recovery view, from the first frame after the change. */
    const retired = () => {
      expect(screen.getByText("Counting has changed")).toBeTruthy();
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Back to areas"]);
      expect(frames.join(" ")).not.toMatch(/Gin|Shiraz|Bar|42/);
      h.noDigits();
    };
    frames.length = 0;
    return { ...h, frames, retired, redraw: () => view.rerender(screenNow()) };
  }

  it.each<[string, (h: Awaited<ReturnType<typeof watched>>) => unknown]>([
    ["account", () => signIn.set(2)],
    ["location", () => signIn.set(1, "L2")],
    ["area", (h) => ((searchParams.current = { name: "Kitchen" }), h.redraw())],
    ["store", async (h) => (await makeHarness(), h.redraw())],
    ["counting mode", (h) => (h.api.activeSession.mockResolvedValue({ ...h.counts.getSnapshot().session!, countMode: "CATEGORY" }), h.counts.refresh())],
  ])("%s change: no old name or number in any frame, and the editor stays retired", async (_, change) => {
    const h = await watched();
    await act(async () => void (await change(h)));
    h.retired();
    await act(async () => signIn.set());
    searchParams.current = { name: "Bar" };
    h.redraw();
    h.retired();
    expect([h.saveCount.mock.calls.length, h.rows.size]).toEqual([0, 0]);
  });

  /** Counts reads of the card before Gin. Recovery hides a move, so this is how a test sees one. */
  function watchPrevious(h: Awaited<ReturnType<typeof watched>>) {
    let reads = 0;
    const previous = h.counts.getSnapshot().sheets.find((s) => s.categoryName === "Bar")!.items[0];
    Object.defineProperty(previous, "ingredientId", { enumerable: true, get: () => (reads++, "i1") });
    return () => reads;
  }

  it("control: with the same account and location, Discard reads the previous card and moves to it", async () => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const h = await watched();
    key("Previous");
    const reads = watchPrevious(h);
    let moved = 0;
    act(() => {
      (alert.mock.calls[0][2] as Array<{ onPress?: () => void }>)[1].onPress!();
      moved = reads(); // before the redraw, which reads the sheet too
    });
    expect(moved).toBeGreaterThan(0);
    expect(screen.getByText("Bar · item 1 of 2")).toBeTruthy();
    alert.mockRestore();
  });

  it.each([["account", 2, "L1"], ["location", 1, "L2"]] as const)("%s changed and not yet redrawn: old Save and Discard do nothing", async (_, user, location) => {
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    for (const stale of ["save", "discard"]) {
      signIn.set();
      const h = await watched();
      if (stale === "discard") key("Previous");
      signIn.set(user, location, true);
      expect(screen.getByLabelText("Gin, L, 42")).toBeTruthy(); // not redrawn yet
      h.frames.length = 0;
      const reads = watchPrevious(h);
      let moved = 0;
      act(() => {
        if (stale === "save") fireEvent.click(saveButton());
        else (alert.mock.calls[0][2] as Array<{ onPress?: () => void }>)[1].onPress!();
        moved = reads(); // before the redraw, which reads the sheet too
      });
      // Discard never reads the card it would move to. Save reads it while finding its own item.
      if (stale === "discard") expect(moved).toBe(0);
      h.retired();
      expect([h.saveCount.mock.calls.length, h.rows.size, routerMock.back.mock.calls.length]).toEqual([0, 0, 0]);
      cleanup();
    }
    alert.mockRestore();
  });

  it.each([["account", 2, "L1"], ["location", 1, "L2"]] as const)("%s changed while a Save waits in the queue: it stays with account 1, without speech or a next card", async (_, user, location) => {
    const h = await watched();
    // Account 2 already has its own count of this item.
    const command = { sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i2", ingredientName: "Gin", rawQty: 7, countedUnit: "L" };
    const theirs = { id: "theirs", userId: 2, type: "count.saveLine", version: 1, status: "SAVED_LOCAL" as const, command, attempts: 0, serverFailures: 0, nextAttemptAt: 0, createdAt: 1, updatedAt: 1 };
    h.rows.set(theirs.id, theirs);
    // An earlier queue job holds the lock: the Save is accepted and its write has not started.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(h.store, "list").mockImplementationOnce(async () => (await held, []));
    void h.outbox.discard("none");
    fireEvent.click(saveButton());
    signIn.set(user, location, true);
    h.frames.length = 0;
    await act(async () => (release(), new Promise((done) => setTimeout(done))));
    h.retired();
    expect(h.rows.get("theirs")).toEqual(theirs);
    expect([...h.rows.values()].filter((r) => r.id !== "theirs")).toEqual([expect.objectContaining({ userId: 1, command: { ...command, rawQty: 42 } })]);
    expect([h.saveCount.mock.calls.length, h.announce.mock.calls.length]).toEqual([1, 0]);
  });

  it.each(["before", "during"])("retires the review list too when the account changes %s a Submit", async (when) => {
    const h = await watched();
    key("Review");
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation((_, __, buttons) => buttons![1].onPress!());
    cleanup();
    render(<AreaCount />);
    for (const digit of ["1", "2"]) {
      type(digit);
      await act(async () => void fireEvent.click(saveButton()));
    }
    await act(() => h.outbox.drain());
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled")).not.toBe("true"));
    let release = () => {};
    h.api.submitArea.mockImplementation(() => new Promise((resolve) => (release = () => resolve({ ok: true }))));
    if (when === "before") signIn.set(2, "L1", true);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Submit area" })));
    if (when === "during") signIn.set(2, "L1", true);
    await act(async () => (release(), new Promise((done) => setTimeout(done))));
    expect(screen.getByText("Counting has changed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Submit|Shiraz/ })).toBeNull();
    expect([h.api.submitArea.mock.calls.length, routerMock.replace.mock.calls.length]).toEqual([when === "before" ? 0 : 1, 0]);
    alert.mockRestore();
  });

  it("keeps the draft and saves it when the same account and location are published again", async () => {
    const h = await watched();
    await act(async () => signIn.set());
    expect(screen.getByLabelText("Gin, L, 42")).toBeTruthy();
    await act(async () => void fireEvent.click(saveButton()));
    expect([...h.rows.values()].map((r) => r.command.rawQty)).toEqual([42]);
  });

  it("does not run Discard from a prompt left open across a claim change", async () => {
    const h = await ginDraft();
    const { Alert } = await import("react-native");
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    key("Previous");
    const discard = (alert.mock.calls[0][2] as Array<{ onPress?: () => void }>)[1];
    h.redraw.held = true;
    await act(() => h.publish("S1", { claimRevision: 3 }));
    await act(async () => discard.onPress!());
    expect(screen.getByText("Bar was started again")).toBeTruthy();
    h.noDigits();
    alert.mockRestore();
  });
});

describe("a callback reads who owns the card when it runs, before any redraw", () => {
  const blur = () => void (screenFocus.current = false);
  const moveRoute = () => void (searchParams.current = { name: "Kitchen" });
  const replaceStore = async () => void (await makeHarness());
  const [shiraz, gin] = barSheet.items;
  const flour = { ingredientId: "i3", ingredientName: "Flour", countUnit: "kg", alsoIn: [] };
  type Buttons = Array<{ onPress?: () => void }>;

  async function draft() {
    const { AccessibilityInfo, Alert } = await import("react-native");
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const h = await makeHarness();
    const saveCount = vi.spyOn(h.counts, "saveCount");
    render(<AreaCount />);
    return { ...h, saveCount, announce, prompt: () => alert.mock.calls.at(-1)![2] as Buttons };
  }
  const nothingMoved = () => expect([routerMock.back, routerMock.push, routerMock.replace].flatMap((f) => f.mock.calls)).toEqual([]);
  const recovered = () => expect(screen.getByText("Counting has changed")).toBeTruthy();

  it.each([["a committed move to another screen", blur], ["this route's area changing", moveRoute], ["a replaced store", replaceStore]])("Save after %s writes nothing", async (_, change) => {
    const h = await draft();
    const enqueue = vi.spyOn(h.outbox, "enqueue");
    type("42");
    await change();
    // Both stores are watched before the tap. Without a replacement these are the first store again.
    const now = { ...harness };
    const spies = [h.saveCount, enqueue, vi.spyOn(now.store, "saveCount"), vi.spyOn(now.outbox, "enqueue")];
    await act(async () => void fireEvent.click(saveButton()));
    expect(spies.map((s) => s.mock.calls.length)).toEqual([0, 0, 0, 0]);
    expect([h.rows.size, (await now.outbox.entriesFor("S1", "Bar")).length]).toEqual([0, 0]);
    nothingMoved();
    if (change !== blur) return recovered();
    screenFocus.current = true; // the control: back in view, the same button saves once
    await act(async () => void fireEvent.click(saveButton()));
    expect([h.saveCount.mock.calls.length, h.rows.size]).toEqual([1, 1]);
  });

  // Expo Router 58 does this: during the redraw for a new area, `getState()` still holds the old one.
  it("retires the card when the redraw knows the new area before navigator state does", async () => {
    await makeHarness();
    const view = render(<AreaCount />);
    vi.spyOn(navigationMock, "getState").mockReturnValue({ routes: [{ key: "screen", params: { name: "Bar" } }] });
    moveRoute();
    view.rerender(<AreaCount />);
    recovered();
    vi.restoreAllMocks();
  });

  it("a new editor on the replacement store saves there, and only there", async () => {
    const h = await draft();
    const next = await makeHarness();
    const saveCount = vi.spyOn(next.counts, "saveCount");
    cleanup();
    render(<AreaCount />);
    type("42");
    await act(async () => void fireEvent.click(saveButton()));
    expect([h.saveCount.mock.calls.length, h.rows.size, saveCount.mock.calls.length]).toEqual([0, 0, 1]);
    expect([...next.rows.values()].map((r) => r.command)).toMatchObject([{ sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i1", rawQty: 42, countedUnit: "kg" }]);
  });

  /** Tap Save with the queue's write held, so the test can change the owner and then fail it. */
  async function uncertainSave() {
    const h = await draft();
    let fail = () => {};
    const put = vi.spyOn(h.store, "put").mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = () => reject(new Error("disk full")))));
    const lookup = vi.spyOn(h.outbox, "entriesFor");
    type("6");
    fireEvent.click(saveButton());
    await waitFor(() => expect(put).toHaveBeenCalled());
    return { ...h, lookup, reject: () => act(async () => (fail(), new Promise((done) => setTimeout(done)))) };
  }

  it.each([["blurred", [blur]], ["blurred, store replaced", [blur, replaceStore]]])("an uncertain Save settling %s reads nothing and stays off", async (name, changes) => {
    const h = await uncertainSave();
    for (const change of changes) await change();
    await h.reject();
    expect(h.lookup).not.toHaveBeenCalled(); // nothing is read out of view
    if (name !== "blurred") return recovered();
    screenFocus.current = true;
    await act(async () => returnToScreen());
    expect(h.lookup).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Checking the count/)).toBeNull();
    expect(screen.getByText("Check the current count for Shiraz before you count it again.")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  });

  it.each([["still in view", 1], ["blurred", 0]])("a row found by the check, %s: shown %i time(s)", async (name, shown) => {
    const h = await uncertainSave();
    let find = () => {};
    const row = { command: { sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i1", rawQty: 6, countedUnit: "kg" }, status: "PENDING" };
    h.lookup.mockReturnValueOnce(new Promise((resolve) => (find = () => resolve([row] as never))));
    await h.reject();
    expect(screen.getByText("Checking the count for Shiraz.")).toBeTruthy();
    if (name === "blurred") blur();
    await act(async () => find());
    expect(screen.queryAllByText(/Shiraz: 6 kg/)).toHaveLength(shown);
    expect(screen.queryAllByText("Checking the count for Shiraz.")).toHaveLength(1 - shown); // dropped: still to be read
  });

  const stored = { sessionId: "S1", categoryName: "Bar", claimRevision: 2, ingredientId: "i1", ingredientName: "Shiraz", rawQty: 6, countedUnit: "kg" };
  const instruction = "Check the current count for Shiraz before you count it again.";

  /** Save Shiraz, leave, then let the write reject. `wrote` puts the row on the phone first. */
  async function rejectOutOfView(wrote: boolean) {
    const h = await uncertainSave();
    blur();
    await h.reject();
    if (wrote) await h.store.put({ id: "w1", type: "count.saveLine", command: stored, status: "SAVED_LOCAL", userId: 1, createdAt: 1, updatedAt: 1, attempts: 0 } as never);
    const back = () => act(async () => ((screenFocus.current = true), returnToScreen()));
    return { ...h, back };
  }

  // Columns: saveCount, real enqueue, count put, rows left, outbox reads made on return.
  it.each([
    ["committed", [1, 1, 1, 1, 0]],
    ["no write", [1, 1, 0, 0, 0]],
    ["unknown", [1, 1, 1, 1, 1]],
    ["unknown, row pruned", [1, 1, 1, 0, 1]],
  ])("%s: settles out of view, then on return says only what is proven", async (outcome, counts) => {
    const h = await draft();
    const fail = () => {
      throw new Error("disk full");
    };
    const real = h.outbox.enqueue;
    const enqueue = vi.spyOn(h.outbox, "enqueue");
    const put = vi.spyOn(h.store, "put");
    if (outcome === "committed") h.outbox.subscribe(fail); // throws after the write is confirmed
    if (outcome === "no write") enqueue.mockImplementationOnce((...args) => (vi.spyOn(h.rows, "values").mockImplementationOnce(fail), real(...args)));
    if (outcome.startsWith("unknown")) put.mockImplementationOnce(async (row) => (h.rows.set(row.id, { ...row }), fail()));
    type("6");
    fireEvent.click(saveButton());
    blur();
    await act(async () => new Promise((done) => setTimeout(done)));
    if (outcome.endsWith("pruned")) h.rows.clear();
    const lookup = vi.spyOn(h.outbox, "entriesFor");
    const { AccessibilityInfo, Platform } = await import("react-native");
    const native = AccessibilityInfo as unknown as { sendAccessibilityEvent?: unknown };
    const [os, send, focus] = [Platform.OS, native.sendAccessibilityEvent, vi.fn()];
    Platform.OS = "android"; // focus moves on a phone only
    native.sendAccessibilityEvent = focus;
    screenFocus.current = true;
    await act(async () => returnToScreen());
    [Platform.OS, native.sendAccessibilityEvent] = [os, send];
    expect(focus).toHaveBeenCalledTimes(outcome.startsWith("unknown") ? 1 : 0); // once, when the read ends
    expect([h.saveCount.mock.calls.length, enqueue.mock.calls.length, put.mock.calls.length, h.rows.size, lookup.mock.calls.length]).toEqual(counts);
    expect(h.announce).not.toHaveBeenCalled();
    if (outcome === "committed") return expect(screen.getByText("Bar · item 2 of 2")).toBeTruthy();
    const check = screen.getByText(instruction);
    expect(screen.queryByText(/Checking the count/)).toBeNull();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    if (outcome !== "unknown") return expect(screen.queryByText(/Shiraz: 6 kg/)).toBeNull();
    const row = screen.getByText("Shiraz: 6 kg · Saved on this phone");
    expect(row.parentElement).toBe(check.parentElement); // one group, the row first
    expect(row.nextElementSibling).toBe(check);
    expect(check.getAttribute("aria-live")).not.toBe("polite");
  });

  it("on web, moves focus to the group once when the return read ends, with no announcement", async () => {
    const h = await rejectOutOfView(true);
    await h.back();
    const check = screen.getByText(instruction);
    expect(document.activeElement).toBe(check.parentElement);
    expect(check.getAttribute("aria-live")).not.toBe("polite");
    (document.activeElement as HTMLElement).blur();
    await h.back(); // nothing left to read, so focus is not taken again
    expect(document.activeElement).toBe(document.body);
    expect(h.announce).not.toHaveBeenCalled();
  });

  /** A return read held open, then the Review list opened over it. */
  async function heldThenReview() {
    const h = await rejectOutOfView(true);
    let finish = () => {};
    h.lookup.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve([...h.rows.values()] as never))));
    await h.back();
    await act(async () => void fireEvent.click(screen.getByText("Review")));
    return { ...h, finish: () => act(async () => finish()) };
  }

  /** Changes the stock take or Shiraz's claim, and returns the way back. */
  async function rescope(h: Awaited<ReturnType<typeof heldThenReview>>, what: "stock take" | "claim") {
    const before = h.counts.getSnapshot().session!;
    const load = (sessionId: string, claimRevision: number) => {
      h.api.activeSession.mockResolvedValue({ ...before, sessionId, categories: [{ categoryName: "Bar", categoryStatus: "IN_PROGRESS", claimedByUserId: 1, claimRevision }] } as never);
      return act(() => h.counts.refresh());
    };
    await (what === "claim" ? load(before.sessionId, 3) : load("S2", 2));
    return () => load(before.sessionId, 2);
  }

  /** The card again under the Save's scope. */
  const openShiraz = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Shiraz/ })));
  // The refreshes published the row, so the card shows it as Review does. The dropped read adds nothing.
  const instructionWithRow = () => {
    expect(screen.getByText(instruction)).toBeTruthy();
    expect(screen.queryByText(/Checking the count/)).toBeNull();
    expect(screen.getByText("Shiraz: 6 kg · Saved on this phone")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  };

  it.each(["stock take", "claim"] as const)("in Review, a changed %s stops a pending read before it starts", async (what) => {
    const h = await heldThenReview();
    blur();
    await h.finish(); // lands out of view, so it stays pending
    const restore = await rescope(h, what);
    const reads = h.lookup.mock.calls.length; // the refreshes above read the outbox too
    await h.back();
    expect(h.lookup).toHaveBeenCalledTimes(reads);
    await restore();
    await openShiraz();
    instructionWithRow();
  });

  it.each(["stock take", "claim"] as const)("in Review, a changed %s drops the result of a held read", async (what) => {
    const h = await heldThenReview();
    const restore = await rescope(h, what);
    await h.finish();
    await restore();
    await openShiraz();
    instructionWithRow();
  });

  it("in Review under the same scope, a return reads again, writes nothing and keeps the row", async () => {
    const h = await heldThenReview();
    blur();
    await h.finish();
    const enqueue = vi.spyOn(h.outbox, "enqueue");
    await h.back();
    expect([h.lookup.mock.calls.length, enqueue.mock.calls.length, h.saveCount.mock.calls.length]).toEqual([2, 0, 1]);
    await openShiraz();
    expect(screen.getByText("Shiraz: 6 kg · Saved on this phone")).toBeTruthy();
  });

  it("drops a read that lands after a second departure and never applies it", async () => {
    const h = await rejectOutOfView(true);
    const finish: Array<(rows: never) => void> = [];
    h.lookup.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
    await h.back();
    blur();
    await h.back(); // a second read starts while the first is still held
    expect(finish).toHaveLength(2);
    await act(async () => finish[0]([...h.rows.values()] as never)); // the old result
    expect(screen.getByText("Checking the count for Shiraz.")).toBeTruthy();
    await act(async () => finish[1]([] as never));
    expect(screen.queryByText(/Checking the count|Shiraz: 6 kg/)).toBeNull();
    expect(screen.getByText(instruction)).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  });

  it("shows recovery, and no row, when the claim changes while the return read is held", async () => {
    const h = await rejectOutOfView(true);
    let finish = () => {};
    h.lookup.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve([...h.rows.values()] as never))));
    await h.back();
    h.api.activeSession.mockResolvedValue({ ...h.counts.getSnapshot().session, categories: [{ categoryName: "Bar", categoryStatus: "IN_PROGRESS", claimedByUserId: 1, claimRevision: 3 }] } as never);
    await act(() => h.counts.refresh());
    await act(async () => finish());
    expect(screen.getByText("Check the count for Shiraz before you rely on it.")).toBeTruthy();
    expect(screen.queryByText(/Shiraz: 6 kg|Checking/)).toBeNull();
  });

  it.each([["blurred", blur], ["another area", moveRoute], ["replaced store", replaceStore]])("Discard before moving on, %s: does not move", async (_, change) => {
    const h = await draft();
    key("Jump to Gin");
    type("42");
    key("Previous");
    await change();
    // Recovery hides a move, so count reads of the card Discard would move to, before any redraw.
    let reads = 0;
    Object.defineProperty(h.counts.getSnapshot().sheets[0].items[0], "ingredientId", { enumerable: true, get: () => (reads++, "i1") });
    let moved = 0;
    act(() => {
      h.prompt()[1].onPress!();
      moved = reads;
    });
    expect(moved).toBe(0);
    expect(screen.queryByText("Bar · item 1 of 2")).toBeNull();
    if (change !== blur) return recovered();
    screenFocus.current = true;
    act(() => h.prompt()[1].onPress!());
    expect(screen.getByText("Bar · item 1 of 2")).toBeTruthy();
  });

  it.each([["blurred", blur], ["another area", moveRoute], ["replaced store", replaceStore]])("Discard of the last removed item, %s: does not go back", async (_, change) => {
    const h = await draft();
    type("42");
    h.api.countSheets.mockResolvedValue([{ ...barSheet, items: [] }]);
    await act(() => h.counts.refresh());
    key("Discard 42 kg and go back to areas");
    await change();
    act(() => h.prompt()[1].onPress!());
    nothingMoved();
    if (change !== blur) return recovered();
    screenFocus.current = true;
    act(() => h.prompt()[1].onPress!());
    expect(routerMock.back).toHaveBeenCalledTimes(1);
  });

  it("Keep typing after the store is replaced shows recovery", async () => {
    const h = await draft();
    type("42");
    key("Skip");
    await replaceStore();
    act(() => h.prompt()[0].onPress!());
    recovered();
  });

  it("does not announce a removed item on a screen out of view", async () => {
    const h = await draft();
    blur();
    h.api.countSheets.mockResolvedValue([{ ...barSheet, items: [gin] }]);
    await act(() => h.counts.refresh());
    expect(screen.getByText("Shiraz is no longer on this sheet")).toBeTruthy();
    expect(h.announce).not.toHaveBeenCalled();
  });

  /** Save Shiraz, leave the screen while the write is held, then settle it. */
  async function settleOutOfView(error?: Error) {
    const h = await draft();
    let settle = () => {};
    const held = new Promise<void>((resolve, reject) => (settle = () => (error ? reject(error) : resolve())));
    const real = h.outbox.enqueue;
    vi.spyOn(h.outbox, "enqueue").mockImplementation(async (...args) => (await held, real(...args)));
    type("6");
    fireEvent.click(saveButton());
    blur();
    await act(async () => (settle(), new Promise((done) => setTimeout(done))));
    const back = () => act(() => ((screenFocus.current = true), returnToScreen()));
    expect(screen.getByText("Bar · item 1 of 2")).toBeTruthy();
    expect(h.announce).not.toHaveBeenCalled();
    return { ...h, back };
  }

  it("holds a success, then opens the row that now follows, once and without speech", async () => {
    const h = await settleOutOfView();
    h.api.countSheets.mockResolvedValue([{ ...barSheet, items: [shiraz, flour, gin] }]);
    await act(() => h.counts.refresh());
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    await h.back();
    expect(screen.getByLabelText("Flour, kg, nothing typed")).toBeTruthy();
    type("2");
    await h.back();
    expect(screen.getByLabelText("Flour, kg, 2")).toBeTruthy();
    expect([h.saveCount.mock.calls.length, h.rows.size, h.announce.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("after a failure out of view, asks for a check and offers no second Save", async () => {
    const h = await settleOutOfView(new Error("disk full"));
    await h.back();
    expect(screen.getByText("Check the current count for Shiraz before you count it again.")).toBeTruthy();
    expect(screen.queryByText("That count wasn't saved. Try again.")).toBeNull();
    expect(screen.getByLabelText("Shiraz, kg, nothing typed")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    expect([h.saveCount.mock.calls.length, h.announce.mock.calls.length]).toEqual([1, 0]);
  });
});

describe("an uncertain Save holds Review and Submit", () => {
  const reason = () => screen.queryByTestId("review-submit-reason-unresolved")?.textContent ?? null;
  const off = () => screen.getByRole("button", { name: "Submit area" }).getAttribute("aria-disabled") === "true";
  const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
  const ginRow = (text: string) => screen.getByRole("button", { name: `Gin: ${text}` });

  /** Saves Gin 42 L with the write kept and then rejected (`proven` skips that), then opens Review. Drain is held. */
  async function saveGin(read: "match" | "failed" | "none" | "held" | "proven", { shared = false, shiraz = true } = {}) {
    const h = await makeHarness({ api: {
      areaLines: vi.fn(async () => (shiraz ? [{ ingredientId: "i1", rawQty: 0, countedUnit: "kg" }] : [])),
      submitArea: vi.fn(async () => ({ ok: false as const, missing: [], message: "Stub refused." })),
    } });
    if (shared) {
      h.api.countSheets.mockResolvedValue([{ ...barSheet, items: barSheet.items.map((i) => ({ ...i, alsoIn: ["Stock Room"] })) }]);
      await h.counts.refresh();
    }
    const submit = vi.spyOn(h.counts, "submit");
    render(<AreaCount />);
    if (!shiraz) key("Skip");
    const put = vi.spyOn(h.store, "put");
    if (read !== "proven") put.mockImplementationOnce(async (row) => (h.rows.set(row.id, { ...row }), Promise.reject(new Error("disk full"))));
    const lookup = vi.spyOn(h.outbox, "entriesFor");
    if (read === "failed") lookup.mockRejectedValueOnce(new Error("read failed"));
    if (read === "none") lookup.mockResolvedValueOnce([]);
    if (read === "held") lookup.mockReturnValueOnce(new Promise(() => {}));
    type("42");
    await press("Save and next");
    if (read !== "proven") await press("Review");
    const calls = () => [submit.mock.calls.length, h.api.submitArea.mock.calls.length];
    return { ...h, put, calls };
  }

  it.each(["failed", "none", "held"] as const)("%s read: says to check, and Submit makes no call, before and after a late drain", async (read) => {
    const h = await saveGin(read);
    expect(ginRow("Check the current count").contains(screen.getByTestId("review-row-unresolved-i2"))).toBe(true);
    expect([reason(), off()]).toEqual(["Submit is off. Check the current count for Gin.", true]);
    await press("Submit area");
    await act(() => h.outbox.drain());
    expect(ginRow("42 L · Accepted")).toBeTruthy();
    expect([reason(), off()]).toEqual(["Submit is off. Check the current count for Gin.", true]);
    await press("Submit area");
    expect(h.calls()).toEqual([0, 0]);
  });

  it("a matching row shows its own state on card and Review, through a late drain, and stays unresolved", async () => {
    const h = await saveGin("match");
    expect(ginRow("42 L · Saved on this phone")).toBeTruthy();
    expect(screen.getByText("1 count is still waiting to send.")).toBeTruthy();
    expect([reason(), off()]).toEqual([null, true]);
    await press(/^Gin/);
    expect(screen.getByText("Gin: 42 L · Saved on this phone")).toBeTruthy();
    await act(() => h.outbox.drain());
    expect(screen.getByText("Gin: 42 L · Accepted")).toBeTruthy();
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    await press("Review");
    expect(ginRow("42 L · Accepted")).toBeTruthy();
    expect([reason(), off()]).toEqual(["Submit is off. Check the current count for Gin.", true]);
    await press("Submit area");
    expect([...h.calls(), h.put.mock.calls.length, h.rows.size, h.send.mock.calls.length]).toEqual([0, 0, 3, 1, 1]);
  });

  it("control: a proven Save is only waiting, and once sent Submit is pressed once", async () => {
    const h = await saveGin("proven");
    expect([reason(), off()]).toEqual([null, true]);
    await act(() => h.outbox.drain());
    expect([reason(), off()]).toEqual([null, false]);
    await press("Submit area");
    expect(h.calls()).toEqual([1, 1]);
  });

  it("control: a Gin never saved stays Not counted and Submit is pressed once", async () => {
    const h = await makeHarness({ api: { areaLines: vi.fn(async () => [{ ingredientId: "i1", rawQty: 0, countedUnit: "kg" }]) } });
    const submit = vi.spyOn(h.counts, "submit");
    render(<AreaCount />);
    await press("Review");
    expect(ginRow("Not counted")).toBeTruthy();
    await press("Submit area");
    expect([submit.mock.calls.length, h.api.submitArea.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([[true, []], [false, ["Enter a count (0 if none) for 1 shared item."]]])("a shared Gin is never asked for a 0 (Shiraz counted: %s)", async (shiraz, gaps) => {
    await saveGin("none", { shared: true, shiraz });
    expect(ginRow("Check the current count")).toBeTruthy();
    expect(screen.queryAllByText(/^Enter a count/).map((n) => n.textContent)).toEqual(gaps);
    expect([reason(), off()]).toEqual(["Submit is off. Check the current count for Gin.", true]);
  });

  it("a later claim carries no lock, and a Submit drawn under the earlier one makes no call", async () => {
    const h = await saveGin("none");
    await act(() => h.outbox.drain()); // an unsent row would hold Submit by itself
    const before = h.counts.getSnapshot();
    h.api.activeSession.mockResolvedValue({ ...before.session!, categories: [{ categoryName: "Bar", categoryStatus: "IN_PROGRESS", claimedByUserId: 1, claimRevision: 3 }] } as never);
    await act(() => h.counts.refresh());
    expect([reason(), off()]).toEqual([null, false]);
    const spy = vi.spyOn(h.counts, "getSnapshot").mockReturnValue({ ...h.counts.getSnapshot(), claims: { Bar: { claimRevision: 4 } } });
    await press("Submit area");
    spy.mockRestore();
    expect(h.calls()).toEqual([0, 0]);
  });
});
