// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Alert } from "react-native";
import { useSyncExternalStore } from "react";
import { harness, makeHarness } from "./harness";
import { appleConfig, authApiMock, googleConfig, routerMock, sessionMock, sessionState } from "../testing/mocks";
import { css, holdRow, rgb } from "../testing/held";
import { palettes } from "../src/theme";

vi.mock("../src/count/CountProvider", async () => {
  const { harness } = await import("./harness");
  return {
    useCount: () => {
      const snap = useSyncExternalStore(harness.store.subscribe, harness.store.getSnapshot);
      return { store: harness.store, snap };
    },
  };
});
vi.mock("../src/runtime/appContext", async () => {
  const { sessionMock, sessionState } = await import("../testing/mocks");
  return { session: sessionMock, authApi: authApiMock, get googleEnabled() { return googleConfig.enabled; }, get appleEnabled() { return appleConfig.enabled; }, useSession: () => sessionState.current };
});
// The native Apple button is a native view: here it is a plain button that keeps the label Apple's own button speaks.
vi.mock("expo-apple-authentication", async () => {
  const { createElement } = await import("react");
  return {
    AppleAuthenticationButtonType: { CONTINUE: 1 },
    AppleAuthenticationButtonStyle: { BLACK: 2, WHITE: 0 },
    AppleAuthenticationButton: ({ onPress }: { onPress: () => void }) => createElement("button", { onClick: onPress }, "Continue with Apple"),
  };
});
vi.mock("../src/runtime/appOutbox", async () => {
  const { harness } = await import("./harness");
  return { get outbox() { return harness.outbox; }, runner: { kick: vi.fn() } };
});

import Areas from "../app/(app)/(count)/index";
import Attention from "../app/(app)/(count)/attention";
import SignIn from "../app/sign-in";
import Mfa from "../app/mfa";
import ForgotPassword from "../app/forgot-password";
import CheckEmail from "../app/check-email";
import { searchParams } from "../testing/mocks";
import ChooseLocation from "../app/location";
import Account from "../app/(app)/account";

const chef = { userId: 1, userName: "Chef", userEmail: "c@x.test", mfaEnabled: false, roles: [], permissions: ["inventory:count"] };
const main = { storeLocationId: "L1", organisationId: 1, locationName: "Main Kitchen", classification: "branch" };
const signedIn = () => (sessionState.current = { state: { phase: "ready", user: chef, location: main, locations: [main] }, busy: false });

beforeEach(() => {
  signedIn();
});

describe("areas list", () => {
  it("shows each area with its progress and which areas share items", async () => {
    await makeHarness();
    render(<Areas />);
    // Titled by what it is, like every other tab, with the location under it (it was titled with the location name alone).
    expect(screen.getByRole("heading").textContent).toBe("Count");
    expect(screen.getByText("Main Kitchen")).toBeTruthy();
    expect(screen.getByText("Bar")).toBeTruthy();
    expect(screen.getAllByText("0 of 2").length).toBe(1);
    expect(screen.getByText("Shares items with Stock Room")).toBeTruthy();
    expect(screen.getByText("0 of 1")).toBeTruthy(); // Kitchen
  });

  it("lists areas in shelf order, whatever order the server returns its rows in (it changes as rows are updated)", async () => {
    const cat = (name: string, over = {}) => ({ categoryId: `c-${name}`, categoryName: name, categoryStatus: "NOT_STARTED", claimedByUserId: null, claimedByUserName: null, claimRevision: 0, ...over });
    // The server answers Kitchen first; the count sheets (shelf order) are Bar then Kitchen.
    await makeHarness({ session: { categories: [cat("Kitchen"), cat("Bar", { categoryStatus: "IN_PROGRESS", claimedByUserId: 1, claimedByUserName: "Chef", claimRevision: 2 })] } });
    render(<Areas />);
    const labels = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? "").filter((l) => /counted/.test(l));
    expect(labels.map((l) => l.split(",")[0])).toEqual(["Bar", "Kitchen"]);
  });

  it("opens an area this chef holds without asking the server again", async () => {
    const { api } = await makeHarness();
    render(<Areas />);
    fireEvent.click(screen.getByRole("button", { name: /^Bar,/ }));
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/area/[name]", params: { name: "Bar" } }));
    expect(api.claimArea).not.toHaveBeenCalled();
  });

  it("claims a free area online and opens it", async () => {
    const { api } = await makeHarness();
    render(<Areas />);
    fireEvent.click(screen.getByRole("button", { name: /^Kitchen,/ }));
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/area/[name]", params: { name: "Kitchen" } }));
    expect(api.claimArea).toHaveBeenCalledWith("S1", "Kitchen");
  });

  it.each([
    ["held", "Another chef is counting that area."],
    ["submitted", "That area was already sent for review."],
  ])("explains an area that is %s", async (status, sentence) => {
    await makeHarness({ api: { claimArea: vi.fn(async () => ({ status })) } });
    render(<Areas />);
    fireEvent.click(screen.getByRole("button", { name: /^Kitchen,/ }));
    await screen.findByText(sentence);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it("says to connect when a free area can't be claimed without signal", async () => {
    const { ApiError } = await import("../src/api/client");
    await makeHarness({ api: { claimArea: vi.fn(async () => { throw new ApiError("network"); }) } });
    render(<Areas />);
    fireEvent.click(screen.getByRole("button", { name: /^Kitchen,/ }));
    await screen.findByText("Connect to start counting this area.");
  });

  it("shows the offline banner and a needs-attention link when counts are stuck", async () => {
    const { ApiError } = await import("../src/api/client");
    const { outbox, counts, api } = await makeHarness({ sendFails: new ApiError("bad_request", "Cannot count: category is SUBMITTED", 400) });
    await counts.saveCount("Bar", { ingredientId: "i2", ingredientName: "Gin", rawQty: 2, countedUnit: "L" });
    await outbox.drain();
    api.activeSession.mockRejectedValueOnce(new ApiError("network"));
    await counts.refresh();
    render(<Areas />);
    expect(screen.getByText(/You're offline/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "1 count needs attention" }));
    expect(routerMock.push).toHaveBeenCalledWith("/attention");
  });

  it("tells the chef when another account's counts are waiting on this phone", async () => {
    const { rows, counts } = await makeHarness();
    // Left by someone who signed out with a count unsent.
    rows.set("theirs", { id: "theirs", userId: 99, type: "count.saveLine", version: 1, serverFailures: 0, status: "SAVED_LOCAL", attempts: 0, nextAttemptAt: 0, createdAt: 1, updatedAt: 1, command: { sessionId: "S1", categoryName: "Bar", ingredientId: "i1", ingredientName: "Shiraz", rawQty: 1, countedUnit: "kg", claimRevision: 1 } });
    await counts.refresh();
    render(<Areas />);
    expect(screen.getByText(/1 count from another account is waiting on this phone/)).toBeTruthy();
  });

  it("says when no stock take is open", async () => {
    await makeHarness({ api: { activeSession: vi.fn(async () => null) } });
    render(<Areas />);
    expect(screen.getByText("No stock take is open. Ask your manager to open one on the web.")).toBeTruthy();
  });

  it("keeps the list in the centred 560 dp column on an iPad, as every other tab does", async () => {
    await makeHarness();
    render(<Areas />);
    // The title sits in the header block, which sits in the column.
    const column = screen.getByRole("heading").parentElement?.parentElement as HTMLElement;
    expect(parseFloat(getComputedStyle(column).maxWidth)).toBe(560);
    expect(getComputedStyle(column).alignSelf).toBe("center");
  });
});

describe("needs attention", () => {
  async function stuck(message: string, status = 400, code: "bad_request" | "forbidden" = "bad_request") {
    const { ApiError } = await import("../src/api/client");
    const h = await makeHarness({ sendFails: new ApiError(code, message, status) });
    await h.counts.saveCount("Bar", { ingredientId: "i1", ingredientName: "Shiraz", rawQty: 6, countedUnit: "kg" });
    await h.outbox.drain();
    await h.counts.refresh();
    return h;
  }

  it("keeps the number the chef typed and says in one sentence what happened", async () => {
    await stuck("Cannot count: category is SUBMITTED");
    render(<Attention />);
    expect(screen.getByText("You counted 6 kg.")).toBeTruthy();
    expect(screen.getByText(/This area was already sent for review/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enter it again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Discard this count" })).toBeTruthy();
  });

  it("offers Enter it again when the claim changed, and goes to that area", async () => {
    await stuck("This count was queued under an earlier claim; recount under the current claim", 403, "forbidden");
    render(<Attention />);
    fireEvent.click(screen.getByRole("button", { name: "Enter it again" }));
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/area/[name]", params: { name: "Bar" } }));
  });

  it("asks before discarding, naming the item and quantity, and keeps a record when confirmed", async () => {
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    const { outbox } = await stuck("Cannot count: category is SUBMITTED");
    render(<Attention />);
    fireEvent.click(screen.getByRole("button", { name: "Discard this count" }));
    expect(alert).toHaveBeenCalledWith("Discard 6 kg of Shiraz?", expect.any(String), expect.any(Array));

    const buttons = alert.mock.calls[0][2] as Array<{ text: string; onPress?: () => void }>;
    buttons.find((b) => b.text === "Discard")!.onPress!();
    await waitFor(async () => expect((await outbox.entriesFor("S1", "Bar"))[0].status).toBe("DISCARDED"));
    alert.mockRestore();
  });

  it("does not offer Enter it again for a count from a stock take that is no longer open", async () => {
    const { ApiError } = await import("../src/api/client");
    const h = await makeHarness({ sendFails: new ApiError("forbidden", "This count was queued under an earlier claim; recount under the current claim", 403) });
    await h.outbox.enqueue({ sessionId: "OLD-SESSION", categoryName: "Cellar", ingredientId: "x", ingredientName: "Rum", rawQty: 2, countedUnit: "kg", claimRevision: 1 });
    await h.outbox.drain();
    await h.counts.refresh();
    render(<Attention />);
    // The area in copper capitals over the item's name, in the centred 560 dp column like every other screen.
    expect(screen.getByText("Cellar")).toBeTruthy();
    let column = screen.getByText("Rum") as HTMLElement;
    while (parseFloat(getComputedStyle(column).maxWidth) !== 560) column = column.parentElement as HTMLElement;
    expect(screen.queryByRole("button", { name: "Enter it again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Discard this count" })).toBeTruthy();
  });

  it("says so when nothing is stuck", async () => {
    await makeHarness();
    render(<Attention />);
    expect(screen.getByText("Nothing needs attention.")).toBeTruthy();
  });
});

describe("sign-in screens", () => {
  it("disables Sign in until both fields are filled, then signs in with the trimmed email", () => {
    sessionState.current = { state: { phase: "signedOut" }, busy: false };
    render(<SignIn />);
    const button = () => screen.getByRole("button", { name: "Sign in" });
    expect(button().getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " c@x.test " } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    expect(button().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(button());
    expect(sessionMock.signIn).toHaveBeenCalledWith("c@x.test", "pw");
  });

  it("shows the plain sentence for a failed sign-in and 'Signing in…' while busy", () => {
    sessionState.current = { state: { phase: "signedOut", error: "Email or password is wrong." }, busy: false };
    const { unmount } = render(<SignIn />);
    expect(screen.getByText("Email or password is wrong.")).toBeTruthy();
    unmount();
    sessionState.current = { state: { phase: "signedOut" }, busy: true };
    render(<SignIn />);
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeTruthy();
  });

  it("takes only six digits for the code and verifies", () => {
    sessionState.current = { state: { phase: "mfa", mfaSessionToken: "M" }, busy: false };
    render(<Mfa />);
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "12a34567" } });
    expect((screen.getByLabelText("Code") as HTMLInputElement).value).toBe("123456");
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(sessionMock.submitCode).toHaveBeenCalledWith("123456");
  });

  it("marks the current location and lets the chef cancel a change", () => {
    const other = { ...main, storeLocationId: "L2", locationName: "Second Kitchen" };
    sessionState.current = { state: { phase: "chooseLocation", user: chef, locations: [main, other], current: main }, busy: false };
    render(<ChooseLocation />);
    expect(screen.getByRole("button", { name: "Main Kitchen, current location" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(sessionMock.cancelChangeLocation).toHaveBeenCalled();
  });

  it("has no Cancel on the first sign-in picker", () => {
    sessionState.current = { state: { phase: "chooseLocation", user: chef, locations: [main] }, busy: false };
    render(<ChooseLocation />);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("lists the locations and chooses the tapped one", () => {
    const other = { ...main, storeLocationId: "L2", locationName: "Second Kitchen" };
    sessionState.current = { state: { phase: "chooseLocation", user: chef, locations: [main, other] }, busy: false };
    render(<ChooseLocation />);
    fireEvent.click(screen.getByRole("button", { name: "Second Kitchen" }));
    expect(sessionMock.chooseLocation).toHaveBeenCalledWith("L2");
    expect(harness).toBeTruthy();
  });
});

describe("registration and password help", () => {
  beforeEach(() => {
    sessionState.current = { state: { phase: "signedOut" }, busy: false };
    authApiMock.register.mockReset();
    authApiMock.forgotPassword.mockReset();
    authApiMock.resendVerification.mockReset();
    routerMock.push.mockReset();
  });

  it("switches to Register, asks for a name too, and sends the account to the check-your-email screen", async () => {
    authApiMock.register.mockResolvedValue({ autoVerified: false });
    render(<SignIn />);
    expect(screen.queryByLabelText("Name")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Register" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Chef Ana " } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " ana@x.test " } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Str0ng!pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(authApiMock.register).toHaveBeenCalledWith("Chef Ana", "ana@x.test", "Str0ng!pass"));
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/check-email", params: { kind: "verify", email: "ana@x.test" } }));
  });

  it("shows the server's reason when registration is refused and stays on the form", async () => {
    authApiMock.register.mockRejectedValue(Object.assign(new Error("That email is already registered."), { code: "conflict" }));
    render(<SignIn />);
    fireEvent.click(screen.getByRole("tab", { name: "Register" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ana@x.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "Str0ng!pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("That email is already registered.")).toBeTruthy();
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it("keeps Create account off until name, email and password are all filled", () => {
    render(<SignIn />);
    fireEvent.click(screen.getByRole("tab", { name: "Register" }));
    expect(screen.getByRole("button", { name: "Create account" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("sends a reset email from Forgot password and moves on without saying whether the account exists", async () => {
    authApiMock.forgotPassword.mockResolvedValue(undefined);
    render(<ForgotPassword />);
    expect(screen.getByRole("button", { name: "Send reset link" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " ana@x.test " } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await waitFor(() => expect(authApiMock.forgotPassword).toHaveBeenCalledWith("ana@x.test"));
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith({ pathname: "/check-email", params: { kind: "reset", email: "ana@x.test" } }));
  });

  it("says plainly when the reset email could not be requested, and stays put", async () => {
    authApiMock.forgotPassword.mockRejectedValue(Object.assign(new Error("Can't reach the server. Try again."), { code: "network" }));
    render(<ForgotPassword />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ana@x.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText("Can't reach the server. Try again.")).toBeTruthy();
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it("after registering, says where the email went and can send it again", async () => {
    searchParams.current = { kind: "verify", email: "ana@x.test" };
    authApiMock.resendVerification.mockResolvedValue(undefined);
    render(<CheckEmail />);
    expect(screen.getByText(/ana@x\.test/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send it again" }));
    await waitFor(() => expect(authApiMock.resendVerification).toHaveBeenCalledWith("ana@x.test"));
    expect(await screen.findByText("Sent again.")).toBeTruthy();
  });

  it("after a reset request, explains the browser step and offers no resend", () => {
    searchParams.current = { kind: "reset", email: "ana@x.test" };
    render(<CheckEmail />);
    expect(screen.getByText(/reset your password/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(routerMock.replace).toHaveBeenCalledWith("/sign-in");
  });
});

describe("continue with Google", () => {
  beforeEach(() => {
    sessionState.current = { state: { phase: "signedOut" }, busy: false };
    sessionMock.signInWithGoogle.mockReset();
  });

  it("offers the button only when this build has a Google client ID, and starts Google sign-in on tap", () => {
    googleConfig.enabled = false;
    const { unmount } = render(<SignIn />);
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    unmount();
    googleConfig.enabled = true;
    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(sessionMock.signInWithGoogle).toHaveBeenCalled();
    googleConfig.enabled = false;
  });
});

describe("continue with Apple", () => {
  beforeEach(() => {
    sessionState.current = { state: { phase: "signedOut" }, busy: false };
    sessionMock.signInWithApple.mockReset();
    appleConfig.enabled = false;
    googleConfig.enabled = false;
  });

  it("is offered on iPhone and iPad only: Android builds never show it", () => {
    const { unmount } = render(<SignIn />);
    expect(screen.queryByRole("button", { name: "Continue with Apple" })).toBeNull();
    unmount();
    appleConfig.enabled = true;
    render(<SignIn />);
    expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeTruthy();
  });

  it("starts Apple sign-in on tap", () => {
    appleConfig.enabled = true;
    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Apple" }));
    expect(sessionMock.signInWithApple).toHaveBeenCalledTimes(1);
  });

  it("ignores taps while a sign-in is already running", () => {
    appleConfig.enabled = true;
    sessionState.current = { state: { phase: "signedOut" }, busy: true };
    render(<SignIn />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Apple" }));
    expect(sessionMock.signInWithApple).not.toHaveBeenCalled();
  });

  it("sits above the Google button, both under one OR divider, so Apple is at least as prominent (App Store rule 4.8)", () => {
    appleConfig.enabled = true;
    googleConfig.enabled = true;
    render(<SignIn />);
    expect(screen.getAllByText("OR")).toHaveLength(1);
    const apple = screen.getByRole("button", { name: "Continue with Apple" });
    const google = screen.getByRole("button", { name: "Continue with Google" });
    expect(apple.compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the reason when Apple sign-in fails", () => {
    appleConfig.enabled = true;
    sessionState.current = { state: { phase: "signedOut", error: "Apple sign-in didn't work. Try again." }, busy: false };
    render(<SignIn />);
    expect(screen.getByText("Apple sign-in didn't work. Try again.")).toBeTruthy();
  });
});

describe("account tab", () => {
  it("starts at the top of the page, as the module tabs do, and so does the location picker, while sign-in stays centred; all keep the 560 dp column", () => {
    const { unmount } = render(<Account />);
    const column = screen.getByText("Main Kitchen").parentElement!.parentElement!.parentElement as HTMLElement;
    expect(parseFloat(getComputedStyle(column).maxWidth)).toBe(560);
    expect(getComputedStyle(column.parentElement as HTMLElement).justifyContent).toBe("flex-start");
    unmount();

    // Change location is opened from Account, so it starts where Account does.
    sessionState.current = { state: { phase: "chooseLocation", user: chef, locations: [main], current: main }, busy: false };
    const picker = render(<ChooseLocation />);
    let el = screen.getByRole("button", { name: "Main Kitchen, current location" }) as HTMLElement;
    while (parseFloat(getComputedStyle(el).maxWidth) !== 560) el = el.parentElement as HTMLElement;
    expect(getComputedStyle(el.parentElement as HTMLElement).justifyContent).toBe("flex-start");
    picker.unmount();

    sessionState.current = { state: { phase: "signedOut" }, busy: false };
    render(<SignIn />);
    el = screen.getByLabelText("Email") as HTMLElement;
    while (parseFloat(getComputedStyle(el).maxWidth) !== 560) el = el.parentElement as HTMLElement;
    expect(getComputedStyle(el.parentElement as HTMLElement).justifyContent).toBe("center");
  });

  it("shows who is signed in and where, and signs out", () => {
    render(<Account />);
    expect(screen.getByText("Chef")).toBeTruthy();
    expect(screen.getByText("c@x.test")).toBeTruthy();
    expect(screen.getByText("Main Kitchen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(sessionMock.signOut).toHaveBeenCalled();
  });

  it("offers Change location only to an account with more than one location", () => {
    const { unmount } = render(<Account />);
    expect(screen.queryByRole("button", { name: "Change location" })).toBeNull();
    unmount();

    const other = { ...main, storeLocationId: "L2", locationName: "Second Kitchen" };
    sessionState.current = { state: { phase: "ready", user: chef, location: main, locations: [main, other] }, busy: false };
    render(<Account />);
    fireEvent.click(screen.getByRole("button", { name: "Change location" }));
    expect(sessionMock.changeLocation).toHaveBeenCalled();
  });
});

describe("shared card (#5321)", () => {
  it("fills with surface, keeps its border, and an Account row held only draws the outline", async () => {
    await makeHarness(); // Account reads the outbox: without this the test passes only after another one set it.
    render(<Account />);
    const row = screen.getByRole("button", { name: "My details" });
    const card = css(row.parentElement as HTMLElement);
    expect([card.backgroundColor, card.borderTopColor, card.borderTopLeftRadius]).toEqual([rgb(palettes.light.surface), rgb(palettes.light.border), "16px"]);
    await holdRow(row);
  });
});
