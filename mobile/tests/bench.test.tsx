// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { Alert } from "react-native";
import type { BenchMessage } from "@culinaire/shared/schemas/bench";
import { ApiError } from "../src/api/client";
import type { BenchApi, Room } from "../src/bench/benchApi";
import type { LiveSocket } from "../src/bench/benchLive";
import { BenchProvider } from "../src/bench/BenchProvider";
import { DM_REFUSED } from "../src/bench/benchStore";
import { routerMock, searchParams, sessionState } from "../testing/mocks";
import { css, holdRow, rgb } from "../testing/held";
import { palettes } from "../src/theme";

vi.mock("../src/runtime/appContext", async () => {
  const { sessionState } = await import("../testing/mocks");
  return { client: {}, useSession: () => sessionState.current };
});
vi.mock("../src/bench/nativeLive", () => ({ nativeSocket: () => null }));

import Bench from "../app/(app)/(bench)/index";
import BenchRoom from "../app/(app)/(bench)/bench-room";
import BenchBlocked from "../app/(app)/(bench)/bench-blocked";
import BenchReports from "../app/(app)/(bench)/bench-reports";

const main = { storeLocationId: "L1", organisationId: 5, locationName: "Main Kitchen", classification: "branch" };
const msg = (n: number, over: Partial<BenchMessage> = {}): BenchMessage => ({ messageId: `m${n}`, channelId: 2, dmThreadId: null, userId: 8, userName: "Bo Li", userPhotoPath: null, messageBody: `Message ${n}`, messageType: "text", recipeTitle: null, editedInd: false, createdDttm: new Date(Date.UTC(2026, 10, 20, 1, n)).toISOString(), reactions: [], ...over });

let api: { [K in keyof BenchApi]: ReturnType<typeof vi.fn> };
const report = { id: "r1", status: "open", reason: "harassment", note: "third time", createdAt: new Date().toISOString(), reporterName: "Cy", reportedUserId: 8, reportedUserName: "Bo Li", messageId: "m1", messageBody: "Message 1", messageGone: false, channelName: "Main Kitchen", actions: [] };
const blockNow = () => vi.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.text === "Block")?.onPress?.());
let rows: BenchMessage[];
let handlers: Map<string, ((p: unknown) => void)[]>;
let sent: [string, unknown][];
let socket: LiveSocket;
const arrive = (event: string, payload?: unknown) => act(async () => handlers.get(event)?.forEach((h) => h(payload)));
const settle = (ms = 0) => act(async () => { await (vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(ms) : new Promise((r) => setTimeout(r, ms))); });
const connect = async () => {
  socket.connected = true;
  await arrive("connect");
  await settle();
};
const signedIn = (roles: string[] = [], permissions: string[] = []) => (sessionState.current = { state: { phase: "ready", user: { userId: 7, userName: "Ana", userEmail: "a@x.test", mfaEnabled: false, roles, permissions }, location: main, locations: [main] }, busy: false });
const show = async (node: React.ReactNode) => {
  const view = render(<BenchProvider userId={7} api={api as unknown as BenchApi} socket={socket}>{node}</BenchProvider>);
  await settle();
  return view;
};
const room = async (params: Record<string, string> = { channel: "org_5" }) => {
  searchParams.current = params;
  const view = await show(<BenchRoom />);
  await connect();
  return view;
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const write = (text: string) => fireEvent.change(screen.getByLabelText("Your message"), { target: { value: text } });
const wide = (on: boolean) => {
  // What react-native-web measures the window by; jsdom lays nothing out.
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: on ? 820 : 390 });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: on ? 1180 : 844 });
  window.dispatchEvent(new Event("resize"));
};

beforeEach(() => {
  wide(false);
  signedIn();
  rows = [msg(1), msg(2, { userId: 7, userName: "Ana" })];
  handlers = new Map();
  sent = [];
  socket = { connected: false, active: true, on: (e, h) => void handlers.set(e, [...(handlers.get(e) ?? []), h as (p: unknown) => void]), connect: vi.fn(), disconnect: vi.fn(() => void (socket.connected = false)), volatile: { emit: (e, p) => void sent.push([e, p]) } };
  api = {
    whole: vi.fn((p) => p),
    channels: vi.fn(async () => [
      { channelId: 1, channelKey: "everyone", channelName: "Everyone", channelType: "global", channelBanner: null },
      { channelId: 2, channelKey: "org_5", channelName: "Main Kitchen", channelType: "organisation", channelBanner: null },
    ]),
    threads: vi.fn(async () => [{ dmThreadId: 3, otherUserId: 9, otherUserName: "Cy", otherUserPhotoPath: null, lastMessage: "See you at six", lastMessageAt: new Date(Date.UTC(2026, 10, 20, 1, 0)).toISOString() }]),
    openThread: vi.fn(async (id: number) => ({ dmThreadId: 4, otherUserId: id, otherUserName: "Bo Li", otherUserPhotoPath: null, lastMessage: null, lastMessageAt: "" })),
    messages: vi.fn(async (_r: Room) => rows),
    pins: vi.fn(async () => []),
    pin: vi.fn(async () => {}),
    unpin: vi.fn(async () => {}),
    search: vi.fn(async () => []),
    blocked: vi.fn(async () => [{ userId: 8, userName: "Bo Li", userPhotoPath: null }]),
    block: vi.fn(async () => {}),
    unblock: vi.fn(async () => {}),
    report: vi.fn(async () => {}),
    reports: vi.fn(async () => [report]),
    act: vi.fn(async () => {}),
  };
  routerMock.push.mockClear();
  routerMock.replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the Bench's list", () => {
  it("lists the channels and the direct messages and opens one as a screen of its own on a phone", async () => {
    await show(<Bench />);
    expect(screen.getByText("Main Kitchen")).toBeTruthy();
    expect(screen.getByText("See you at six")).toBeTruthy();
    press("Main Kitchen");
    expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/bench-room", params: { channel: "org_5" } });
    press("Cy");
    expect(routerMock.push).toHaveBeenLastCalledWith({ pathname: "/bench-room", params: { thread: "3" } });
  });

  it("marks a thread whose message came while it was not open", async () => {
    await show(<Bench />);
    await arrive("bench:dm:new", msg(9, { channelId: null, dmThreadId: 3, userId: 9, userName: "Cy", messageBody: "Running late" }));
    expect(screen.getByRole("button", { name: "Cy, new message" })).toBeTruthy();
    expect(screen.getByText("Running late")).toBeTruthy();
  });

  it("with no direct messages says how to start one; with no signal offers to try again", async () => {
    api.threads.mockResolvedValue([]);
    await show(<Bench />);
    expect(screen.getByText("No direct messages yet")).toBeTruthy();
    cleanup();
    api.channels.mockRejectedValueOnce(new ApiError("network"));
    await show(<Bench />);
    expect(screen.getByText("Can't reach the server. Check your signal and try again.")).toBeTruthy();
    press("Try again");
    await waitFor(() => expect(screen.getByText("Main Kitchen")).toBeTruthy());
  });

  it("connects when it is shown and disconnects when it goes away", async () => {
    const { unmount } = await show(<Bench />);
    expect(socket.connect).toHaveBeenCalled();
    unmount();
    expect(socket.disconnect).toHaveBeenCalled();
  });

  it("keeps the open room beside the list at iPad width", async () => {
    wide(true);
    await show(<Bench />);
    expect(screen.getByText("Choose a conversation")).toBeTruthy();
    press("Main Kitchen");
    await waitFor(() => expect(screen.getByText("Message 1")).toBeTruthy());
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(screen.getByText("See you at six")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to the Bench" })).toBeNull();
  });
});

describe("a kitchen's channel", () => {
  it("shows who wrote what under its day, joins the live room and says who is on the pass", async () => {
    await room();
    expect(screen.getByText("Message 1")).toBeTruthy();
    expect(sent).toContainEqual(["bench:join", { channelKey: "org_5" }]);
    await arrive("bench:presence:update", { channelKey: "org_5", users: [{ userId: 8, userName: "Bo Li", userPhotoPath: null }, { userId: 7, userName: "Ana", userPhotoPath: null }] });
    press("2 on the pass");
    expect(screen.getByText("Ana (you)")).toBeTruthy();
    press("Message Bo Li");
    await waitFor(() => expect(routerMock.replace).toHaveBeenCalledWith({ pathname: "/bench-room", params: { thread: "4" } }));
    expect(api.openThread).toHaveBeenCalledWith(8);
  });

  it("posts, shows it as sending, then as sent", async () => {
    vi.useFakeTimers();
    await room();
    write("  Fish is in  ");
    press("Send");
    expect(sent).toContainEqual(["bench:message", { channelKey: "org_5", body: "Fish is in", messageId: expect.any(String) }]);
    const { messageId } = sent.find(([e]) => e === "bench:message")![1] as { messageId: string };
    expect(screen.getByText("Sending…")).toBeTruthy();
    expect((screen.getByLabelText("Your message") as HTMLInputElement).value).toBe("");
    // The server stores the message before it broadcasts, so any read after the echo returns it.
    const stored = msg(3, { messageId, userId: 7, userName: "Ana", messageBody: "Fish is in" });
    rows = [...rows, stored];
    await arrive("bench:message:new", stored);
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(screen.getByText("Fish is in")).toBeTruthy();
    // Fake timers hold the second read (2,500 ms) back until now, so it runs after the echo. The room is entered twice (open, connect), so it is scheduled twice.
    const readsBeforeSecondRead = api.messages.mock.calls.length;
    await settle(2_500);
    expect(api.messages.mock.calls.length).toBeGreaterThan(readsBeforeSecondRead);
    expect(screen.getAllByText("Fish is in")).toHaveLength(1);
    expect(screen.queryByText("Sending…")).toBeNull();
  });

  it("without a connection says nothing is sent, and offers to try again only when it is back", async () => {
    await room();
    socket.connected = false;
    await arrive("disconnect");
    expect(screen.getByRole("alert").textContent).toMatch(/^Not connected/);
    write("Fish is in");
    press("Send");
    expect(screen.getByText("Not sent.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" }).getAttribute("aria-disabled")).toBe("true");
    await connect();
    expect(sent.filter(([e]) => e === "bench:message")).toEqual([]);
    press("Try again");
    await waitFor(() => expect(sent).toContainEqual(["bench:message", { channelKey: "org_5", body: "Fish is in", messageId: expect.any(String) }]));
  });

  it("shows who is writing, and tells the others when this person is", async () => {
    await room();
    await arrive("bench:typing", { channelKey: "org_5", userId: 8, userName: "Bo Li" });
    expect(screen.getByText("Bo Li is writing…")).toBeTruthy();
    write("F");
    expect(sent).toContainEqual(["bench:typing", { channelKey: "org_5" }]);
  });

  it("offers the people of the room after an @ and writes the name in", async () => {
    await room();
    write("Ask @b");
    press("Mention Bo Li");
    expect((screen.getByLabelText("Your message") as HTMLInputElement).value).toBe("Ask @Bo Li ");
  });

  it("reacts, and takes one's own reaction away again", async () => {
    await room();
    press(/^Bo Li, .*Message 1$/);
    press("React Fire");
    expect(sent).toContainEqual(["bench:reaction:add", { messageId: "m1", emoji: "fire" }]);
    // The server keeps the reaction, so every later read of the room (the second one comes 2.5 s after the join) returns it too.
    const reactions = [{ emoji: "fire", count: 1, userIds: [7] }];
    rows = rows.map((m) => (m.messageId === "m1" ? { ...m, reactions } : m));
    await arrive("bench:reaction:updated", { messageId: "m1", reactions });
    press("Fire, 1, yours");
    expect(sent).toContainEqual(["bench:reaction:remove", { messageId: "m1", emoji: "fire" }]);
  });

  it("edits and deletes one's own message only", async () => {
    await room();
    press(/^Bo Li, .*Message 1$/);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    press(/^Ana, .*Message 2$/);
    press("Edit");
    fireEvent.change(screen.getByLabelText("Edit your message"), { target: { value: "Better words" } });
    press("Save");
    expect(sent).toContainEqual(["bench:message:edit", { messageId: "m2", newBody: "Better words" }]);
    press(/^Ana, .*Message 2$/);
    const alert = vi.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.text === "Delete")?.onPress?.());
    press("Delete");
    expect(alert).toHaveBeenCalled();
    expect(sent).toContainEqual(["bench:message:delete", { messageId: "m2" }]);
  });

  it("an Administrator may delete anyone's", async () => {
    signedIn(["Administrator"]);
    await room();
    press(/^Bo Li, .*Message 1$/);
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("pins a message and lists what is pinned", async () => {
    await room();
    api.pins.mockResolvedValue([{ messageId: "m1", messageBody: "Message 1", userName: "Bo Li" }]);
    press(/^Bo Li, .*Message 1$/);
    press("Pin");
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith("org_5", "m1"));
    press("Pinned");
    await waitFor(() => expect(screen.getByRole("button", { name: "Unpin Bo Li's message" })).toBeTruthy());
    api.pins.mockResolvedValue([]);
    press("Unpin Bo Li's message");
    await waitFor(() => expect(screen.getByText("Nothing is pinned here.")).toBeTruthy());
    expect(api.unpin).toHaveBeenCalledWith("m1");
  });

  it("searches the channel on the server once typing pauses", async () => {
    await room();
    write("Half a thought");
    press("Search");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull(); // the composer makes room for the results
    api.search.mockResolvedValue([{ messageId: "m1", messageBody: "The turbot is in", userName: "Bo Li", createdDttm: msg(1).createdDttm }]);
    fireEvent.change(screen.getByLabelText("Search this channel"), { target: { value: "turbot" } });
    expect(api.search).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("The turbot is in")).toBeTruthy());
    expect(api.search).toHaveBeenCalledWith("org_5", "turbot");
    press("Search");
    expect((screen.getByLabelText("Your message") as HTMLInputElement).value).toBe("Half a thought");
  });

  it("someone removed from the kitchen keeps nothing on screen and has nowhere to write", async () => {
    await room();
    await arrive("bench:error", { code: "FORBIDDEN", error: "x" });
    expect(screen.getByText("You don't have access to this channel any more.")).toBeTruthy();
    expect(screen.queryByText("Message 1")).toBeNull();
    expect(screen.queryByLabelText("Your message")).toBeNull();
  });

  it("an empty room invites the first message", async () => {
    rows = [];
    await room();
    expect(screen.getByText("Start the conversation")).toBeTruthy();
  });
});

describe("Everyone", () => {
  beforeEach(() => {
    rows = [msg(1, { channelId: 1 })];
  });

  it("shows no list of who is online and offers no direct message to a stranger", async () => {
    await room({ channel: "everyone" });
    await arrive("bench:presence:update", { channelKey: "everyone", users: [{ userId: 8, userName: "Bo Li", userPhotoPath: null }] });
    expect(screen.queryByText(/on the pass/)).toBeNull();
    press(/^Bo Li, .*Message 1$/);
    expect(screen.queryByRole("button", { name: "Message Bo Li" })).toBeNull();
    expect(screen.getByRole("button", { name: "React Fire" })).toBeTruthy();
  });

  it("shows what is pinned, but pinning and unpinning are for administrators", async () => {
    api.pins.mockResolvedValue([{ messageId: "m1", messageBody: "Message 1", userName: "Bo Li" }]);
    await room({ channel: "everyone" });
    press(/^Bo Li, .*Message 1$/);
    expect(screen.queryByRole("button", { name: "Unpin" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    press("Pinned");
    await waitFor(() => expect(screen.getAllByText("Message 1").length).toBe(2));
    expect(screen.queryByRole("button", { name: "Unpin Bo Li's message" })).toBeNull();
  });

  it("an Administrator pins, and is told plainly when the server refuses", async () => {
    signedIn(["Administrator"]);
    api.pin.mockRejectedValueOnce(new ApiError("forbidden", "Only administrators can pin in Everyone", 403, undefined, "FORBIDDEN"));
    await room({ channel: "everyone" });
    press(/^Bo Li, .*Message 1$/);
    press("Pin");
    await waitFor(() => expect(screen.getByText("Only administrators can pin in Everyone.")).toBeTruthy());
  });
});

describe("direct messages", () => {
  it("writes to the other person, without reactions, pins or search (as the web)", async () => {
    rows = [msg(1, { channelId: null, dmThreadId: 3, userId: 9, userName: "Cy" })];
    await room({ thread: "3" });
    expect(screen.getAllByText("Cy").length).toBeGreaterThan(0);
    write("On my way");
    press("Send");
    expect(sent).toContainEqual(["bench:dm:send", { recipientId: 9, body: "On my way", messageId: expect.any(String) }]);
    press(/^Cy, .*Message 1$/);
    expect(screen.queryByRole("button", { name: "React Fire" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
  });
});

describe("reporting and blocking", () => {
  it("reports a message with a reason from the list and a note, and says it was sent", async () => {
    await room();
    press(/^Bo Li, .*Message 1$/);
    press("Report");
    expect(screen.getByText("Report Bo Li's message")).toBeTruthy();
    expect(screen.getByText("A moderator reads the reported message, who sent it and when, and nothing else from the conversation. Bo Li isn't told who sent the report.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send report" }) as HTMLButtonElement).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Harassment or bullying" }));
    fireEvent.change(screen.getByLabelText("Anything else the moderators should know (optional)"), { target: { value: " third time " } });
    press("Send report");
    await waitFor(() => expect(screen.getByText("Thanks for telling us. A moderator will look at it.")).toBeTruthy());
    expect(api.report).toHaveBeenCalledWith({ messageId: "m1", reason: "harassment", note: "third time" });
  });

  it("says why a report did not go through, and keeps the form", async () => {
    api.report.mockRejectedValueOnce(new ApiError("rate_limited", "You have sent a lot of reports today. Try again tomorrow.", 429, undefined, "RATE_LIMITED"));
    await room();
    press(/^Bo Li, .*Message 1$/);
    press("Report");
    fireEvent.click(screen.getByRole("radio", { name: "Spam or advertising" }));
    press("Send report");
    await waitFor(() => expect(screen.getByText("You have sent a lot of reports today. Try again tomorrow.")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Send report" })).toBeTruthy();
  });

  it("offers neither on one's own messages", async () => {
    await room();
    press(/^Ana, .*Message 2$/);
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Block" })).toBeNull();
  });

  it("blocks after asking, and the person's messages go at once", async () => {
    await room();
    press(/^Bo Li, .*Message 1$/);
    const alert = blockNow();
    press("Block");
    expect(alert.mock.calls[0][0]).toBe("Block Bo Li?");
    await waitFor(() => expect(screen.queryByText("Message 1")).toBeNull());
    expect(api.block).toHaveBeenCalledWith(8);
    // The messages go with the block itself; the notice is drawn once it has answered, a render later.
    expect(await screen.findByText("You blocked Bo Li. Unblock them under Blocked people.")).toBeTruthy();
  });

  it("offers both on the people in a kitchen's room, not on oneself", async () => {
    await room();
    await arrive("bench:presence:update", { channelKey: "org_5", users: [{ userId: 8, userName: "Bo Li", userPhotoPath: null }, { userId: 7, userName: "Ana", userPhotoPath: null }] });
    press("2 on the pass");
    expect(screen.getByRole("button", { name: "Block Bo Li" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Block Ana" })).toBeNull();
    press("Report Bo Li");
    expect(screen.getByText("Report Bo Li")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
    press("Send report");
    await waitFor(() => expect(api.report).toHaveBeenCalledWith({ userId: 8, reason: "other" }));
  });

  it("in a direct message offers both for the other person; once blocked there is nowhere to write", async () => {
    rows = [msg(1, { channelId: null, dmThreadId: 3, userId: 9, userName: "Cy" })];
    await room({ thread: "3" });
    blockNow();
    press("Block");
    await waitFor(() => expect(screen.queryByLabelText("Your message")).toBeNull());
    expect(api.block).toHaveBeenCalledWith(9);
    expect(screen.getAllByText("Cy").length).toBeGreaterThan(0);
  });

  it("a direct message the server refuses says so in one plain sentence", async () => {
    await room({ thread: "3" });
    write("hello");
    press("Send");
    await arrive("bench:error", { error: "x", code: "DM_NOT_ALLOWED" });
    expect(screen.getByText(DM_REFUSED)).toBeTruthy();
    expect(screen.getByText("Not sent.")).toBeTruthy();
  });
});

describe("the word filter", () => {
  // A made-up placeholder term only.
  const refuse = async (event: string) => {
    const { messageId } = sent.find(([e]) => e === event)![1] as { messageId: string };
    await arrive("bench:error", { error: "This message can't be posted.", code: "POST_NOT_ALLOWED", messageId });
  };

  it.each([["a kitchen's channel", { channel: "org_5" }, "bench:message"], ["a direct message", { thread: "3" }, "bench:dm:send"]] as const)(
    "in %s puts a refused post back in the composer with one plain sentence, never as sent or not sent",
    async (_, params, event) => {
      await room(params);
      write("hello zorp");
      press("Send");
      await refuse(event);
      expect((screen.getByLabelText("Your message") as HTMLInputElement).value).toBe("hello zorp");
      expect(screen.getByText("This message can't be posted.")).toBeTruthy();
      expect(screen.queryByText("Sending…")).toBeNull();
      expect(screen.queryByText("Not sent.")).toBeNull();
    },
  );

  it("keeps what was written meanwhile, after the refused post", async () => {
    await room();
    write("hello zorp");
    press("Send");
    write("and more");
    await refuse("bench:message");
    expect((screen.getByLabelText("Your message") as HTMLInputElement).value).toBe("hello zorp\nand more");
  });
});

describe("blocked people and reports", () => {
  it("the list leads to the blocked people, and to the reports for moderators only", async () => {
    await show(<Bench />);
    press("Blocked people");
    expect(routerMock.push).toHaveBeenCalledWith("/bench-blocked");
    expect(screen.queryByRole("button", { name: "Reports to review" })).toBeNull();
    cleanup();
    signedIn([], ["bench:moderate"]);
    await show(<Bench />);
    press("Reports to review");
    expect(routerMock.push).toHaveBeenLastCalledWith("/bench-reports");
  });

  it("lists the people blocked and unblocks one", async () => {
    await show(<BenchBlocked />);
    expect(screen.getByText("Bo Li")).toBeTruthy();
    press("Unblock Bo Li");
    await waitFor(() => expect(screen.getByText("Nobody is blocked")).toBeTruthy());
    expect(api.unblock).toHaveBeenCalledWith(8);
  });

  it("shows a moderator the open reports; hides a message after asking, or dismisses", async () => {
    signedIn([], ["bench:moderate"]);
    await show(<BenchReports />);
    expect(screen.getByText("Harassment or bullying")).toBeTruthy();
    expect(screen.getByText("“Message 1”")).toBeTruthy();
    expect(screen.getByText("Reported by Cy")).toBeTruthy();
    const alert = vi.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => void buttons?.find((b) => b.text === "Hide")?.onPress?.());
    // Inside act, so Dismiss is enabled again before it is pressed: react-native-web hands it that in an effect.
    await act(async () => press("Hide message"));
    expect(alert).toHaveBeenCalled();
    await waitFor(() => expect(api.act).toHaveBeenCalledWith("r1", "hide"));
    await waitFor(() => expect(api.reports).toHaveBeenCalledTimes(2));
    press("Dismiss");
    await waitFor(() => expect(api.act).toHaveBeenLastCalledWith("r1", "dismiss"));
    expect(api.reports.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("says when someone else closed the report first", async () => {
    signedIn(["Administrator"]);
    api.act.mockRejectedValueOnce(new ApiError("conflict", "x", 409, undefined, "INVALID_STATE"));
    await show(<BenchReports />);
    press("Dismiss");
    await waitFor(() => expect(screen.getByText("Someone already closed this report.")).toBeTruthy());
  });

  it("shows nothing of the reports to someone who is not a moderator", async () => {
    await show(<BenchReports />);
    expect(screen.getByText("Only moderators can review reports.")).toBeTruthy();
    expect(screen.queryByText("Reported by Cy")).toBeNull();
  });
});


describe("held and open rooms (#5321)", () => {
  const byName = (name: string) => screen.getByRole("button", { name });
  const bars = () => screen.queryAllByTestId("open-bar");
  /** react-native-web drops `accessibilityState`, so read what the row was given from React's own tree. */
  type Fiber = { memoizedProps?: { accessibilityState?: { selected?: boolean } }; return: Fiber };
  const selected = (el: HTMLElement) => {
    let fiber = (el as unknown as Record<string, Fiber>)[Object.keys(el).find((k) => k.startsWith("__reactFiber"))!];
    while (!fiber.memoizedProps?.accessibilityState) fiber = fiber.return;
    return fiber.memoizedProps.accessibilityState.selected;
  };

  it("held rooms and links draw the outline; a DM with no photo keeps its initial's look; nothing selected has no bar", async () => {
    await show(<Bench />);
    expect(bars()).toEqual([]);
    const dm = byName("Cy");
    const avatar = screen.getByLabelText("No profile picture");
    const look = () => [avatar, ...avatar.querySelectorAll("*")].map((el) => [css(el).backgroundColor, css(el).color]);
    const idle = look();
    expect(avatar.textContent).toBe("C");
    await holdRow(dm, () => expect(look()).toEqual(idle));
    await holdRow(byName("Main Kitchen"));
    await holdRow(byName("Blocked people"));
  });

  it("the open room alone has the bar, the page fill and selected, held or not", async () => {
    wide(true);
    await show(<Bench />);
    press("Main Kitchen");
    await waitFor(() => expect(bars()).toHaveLength(1));
    const openRoom = byName("Main Kitchen");
    const marked = () => {
      expect(openRoom.contains(bars()[0])).toBe(true);
      expect([css(bars()[0]).width, css(bars()[0]).backgroundColor, css(openRoom).backgroundColor]).toEqual(["4px", rgb(palettes.light.accentText), rgb(palettes.light.bg)]);
      expect([selected(openRoom), selected(byName("Everyone"))]).toEqual([true, false]);
    };
    marked();
    await holdRow(openRoom, marked);
    await holdRow(byName("Everyone"), () => expect(bars()).toHaveLength(1));
  });
});
