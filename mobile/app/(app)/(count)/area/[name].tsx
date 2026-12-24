import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, Alert, Platform, Pressable, ScrollView, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRoute, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { currentCountStore, useCount } from "../../../../src/count/CountProvider";
import { session as signIn, useSession } from "../../../../src/runtime/appContext";
import { SaveUnknownError } from "../../../../src/count/countStore";
import { buildAnswers, firstUncounted, reviewRows, submitCheck, type Answer, type SaveState, type SheetItem } from "../../../../src/count/countFlow";
import { limitMessage, parseEntry, press, type Key } from "../../../../src/count/keypad";
import { CardTransition } from "../../../../src/ui/CardTransition";
import { Keypad } from "../../../../src/ui/Keypad";
import { OfflineBanner } from "../../../../src/ui/Banner";
import { Button } from "../../../../src/ui/Button";
import { Column } from "../../../../src/ui/Column";
import { Text } from "../../../../src/ui/Text";
import { Surface, rowDivider } from "../../../../src/ui/Surface";
import { fontFamily, fontSize, size, space } from "../../../../src/theme";
import { useColors } from "../../../../src/ui/theme";

const SAVE_LABEL: Record<SaveState, string> = {
  saved_on_phone: "Saved on this phone",
  waiting_to_send: "Waiting to send",
  accepted: "Accepted",
  needs_attention: "Needs attention",
};

/** A count draft belongs to its ingredient, never to a list position: a refresh can move or remove rows. */
type Editor =
  | { mode: "review" }
  // `scope` is the stock take and claim the card was selected under. `stale` latches once they change.
  | { mode: "count"; item: SheetItem; scope: string; initial: string; stale?: { line: string | null }; removed?: boolean; changedFrom?: string; lost?: string };

/** Digits only belong to the unit they were counted in. A count with no unit matches nothing. */
const sameUnit = (answer: Answer, item: SheetItem) => answer.countedUnit !== "" && answer.countedUnit === item.countUnit;

/** A Save nobody can vouch for. `found` is what its read saw, current only while the outbox is as published `at` the ask. */
type Unsure = { rawQty: number; unit: string; found?: Answer; at?: unknown };

const NOT_SAVED = "That count wasn't saved. Try again.";

/** Whose kitchen is on the phone right now. Read when called: it changes before the screen redraws. */
const ownerNow = () => {
  const s = signIn.getSnapshot().state;
  return s.phase === "ready" ? `${s.user.userId}|${s.location.storeLocationId}` : "";
};

/** A route param as `useLocalSearchParams` reads it. */
const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Count one area item by item in shelf order, then review the whole area and submit it. */
export default function AreaCount() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { store, snap } = useCount();
  const router = useRouter();
  const c = useColors();
  useSession(); // redraw on an account or location change, which need not reach the count store

  // This editor belongs to the account, location, store and area it opened under. Once one differs, or the stock
  // take counts by category, it is retired for good, review list included.
  const [bound] = useState(() => ({ owner: ownerNow(), store, name }));
  const navigation = useNavigation();
  const { key: routeKey } = useRoute();
  // For callbacks: committed navigator state can be ahead of the last render. During a render it can be behind,
  // so the render's own `name` is checked as well.
  const movedArea = () => {
    const to = (navigation.getState()?.routes.find((r) => r.key === routeKey)?.params as { name?: string } | undefined)?.name;
    return to !== undefined && decoded(to) !== bound.name;
  };
  const left = useRef(false);
  const otherScope = () => {
    const take = bound.store.getSnapshot().session;
    left.current ||= ownerNow() !== bound.owner || currentCountStore() !== bound.store || name !== bound.name || movedArea()
      || (!!take && take.countMode !== "AREA");
    return left.current;
  };

  const items = snap.sheets.find((s) => s.categoryName === name)?.items ?? [];
  const answers = store.answers(name);
  /**
   * This phone's answer from this stock take and claim, the only kind that may fill the entry. Server lines
   * carry no claim number, so they are shown as words only. Read when called: a Save that outlives a refresh
   * must not fill in numbers from before it.
   */
  const inScope = (id: string) => {
    const { session, claims, entries } = store.getSnapshot();
    const mine = (entries[name] ?? []).filter((e) => e.command.sessionId === session?.sessionId && e.command.claimRevision === claims[name]?.claimRevision);
    return buildAnswers([], mine).get(id);
  };
  const prefill = (of: SheetItem) => {
    const saved = inScope(of.ingredientId);
    return saved && sameUnit(saved, of) ? String(saved.rawQty) : "";
  };

  // Read when called: a callback can run after the store has moved on and before the screen redraws.
  const scopeNow = () => `${store.getSnapshot().session?.sessionId}|${store.getSnapshot().claims[name]?.claimRevision}`;
  const [view, setView] = useState<Editor>(() => {
    const first = items[firstUncounted(items, answers)];
    return first ? { mode: "count", item: first, scope: scopeNow(), initial: prefill(first) } : { mode: "review" };
  });
  const [entry, setEntry] = useState(() => (view.mode === "count" ? view.initial : ""));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Refs, not `busy`: a second tap can arrive before the redraw. Each `view` object gets one Save.
  const shown = useRef(view);
  shown.current = view;
  const used = useRef<Editor | null>(null);
  // Save stays off for that ingredient and claim while this editor is mounted. `null`: nothing was written, so
  // only the card is held. Anything else is unresolved and holds Submit too.
  const unknown = useRef(new Map<string, Unsure | null>());
  const [, setReads] = useState(0);
  // Uncertain Saves whose outbox read has not landed while this editor was in view. Each return reads again.
  const reads = useRef(new Map<string, { scope: string; match: () => Promise<Answer | undefined> }>());
  const away = useRef(new Set<string>()); // marks set out of view: focus moves to their lines, so no live region
  const readEnded = useRef("");
  const lines = useRef<ComponentRef<typeof View>>(null);
  const markKey = (id: string) => `${scopeNow()}|${id}`;
  const unsure = (id: string) => unknown.current.get(markKey(id));
  /** The current row for an unresolved item, for the card, Review and Submit alike. It never proves the Save. */
  const rowFor = (id: string) => {
    const mark = unsure(id);
    return (mark?.found && mark.at === store.getSnapshot().entries[name] ? mark.found : undefined) ?? inScope(id);
  };
  const called = useRef(new Set<string>()); // ingredients this screen has called saveCount for
  const isStale = () => otherScope() || (view.mode === "count" && (!!view.stale || !store.getSnapshot().claims[name] || scopeNow() !== view.scope));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  /** Read when called. `inactive` is the right scope on a screen the chef has left. */
  const ownerState = () => (isStale() ? "changed" : mounted.current && navigation.isFocused() ? "own" : "inactive");
  /**
   * A callback from a replaced card, or one whose scope is gone, only redraws. A Discard prompt left open
   * stays retired even when the old session and claim come back. A screen out of view does nothing.
   */
  const guard = (action: () => void) => () => {
    const owner = shown.current !== view ? "changed" : ownerState();
    if (owner === "changed") setReads((n) => n + 1);
    else if (owner === "own") action();
  };

  /** Opens that item, or the review list when there is none. */
  const goTo = (next: SheetItem | undefined) => {
    const initial = next && !unknown.current.has(markKey(next.ingredientId)) ? prefill(next) : "";
    setView(next ? { mode: "count", item: next, scope: scopeNow(), initial } : { mode: "review" });
    setEntry(initial);
    setMessage(null);
  };
  /** Moves on after a Save, by the sheet and answers as they are now, not as they were at the tap. */
  const advance = (id: string) => {
    const rows = store.getSnapshot().sheets.find((s) => s.categoryName === name)?.items ?? [];
    const at = rows.findIndex((i) => i.ingredientId === id);
    goTo(at < 0 ? undefined : rows[at + 1]); // a removed item's old place is not trusted: Review
  };
  const index = view.mode === "count" ? items.findIndex((i) => i.ingredientId === view.item.ingredientId) : -1;
  const item = items[index];
  const mark = view.mode === "count" ? unsure(view.item.ingredientId) : undefined;
  const marked = mark !== undefined;
  const stale = isStale();
  // Latched, and the draft is dropped: a claim that comes back must not bring the old number with it.
  if (stale && view.mode === "count" && !view.stale) {
    const id = view.item.ingredientId;
    const unsent = view.lost !== undefined || (entry !== view.initial && parseEntry(entry) !== null);
    const line = called.current.has(id)
      ? `Check the count for ${view.item.ingredientName} before you rely on it.`
      : unsent ? `The number you typed for ${view.item.ingredientName} was not saved.` : null;
    setView({ mode: "count", item: view.item, scope: view.scope, initial: "", stale: { line } });
    setEntry("");
    setMessage(null);
  }
  // Latched: a later refresh that brings the item back must not put Save back under the chef's thumb.
  if (view.mode === "count" && !stale && !item && !view.removed && !busy) setView({ ...view, removed: true });
  const removed = view.mode === "count" && !stale && view.removed ? view.item : null;
  // A typed number that was not saved is never dropped silently: ask first.
  const typed = view.mode === "count" && entry !== view.initial && parseEntry(entry) !== null;
  // An unconfirmed card claims no draft: any "not saved" about it could be false.
  const draft = view.mode !== "count" || marked ? undefined : typed ? `${entry} ${view.item.countUnit}` : view.lost;
  const unsaved = draft !== undefined;
  // A new unit starts a blank entry. What was typed stays only as words, in its old unit.
  if (view.mode === "count" && !stale && item && !view.removed && !busy && item.countUnit !== view.item.countUnit) {
    setView({ mode: "count", item, scope: view.scope, initial: "", changedFrom: view.item.countUnit, lost: draft });
    setEntry("");
    setMessage(null);
  }
  // The recovery text focus last moved to. A closed prompt clears it, so focus moves again with the prompt gone.
  const focused = useRef("");
  const closed = (action: () => void) => () => {
    focused.current = "";
    guard(action)();
  };
  const leave = (action: () => void) =>
    guard(() => {
      if (!unsaved) return action();
      Alert.alert("Discard the number you typed?", "It has not been saved.", [
        { text: "Keep typing", style: "cancel", onPress: closed(() => {}) },
        { text: "Discard", style: "destructive", onPress: closed(action) },
      ]);
    })();
  const offline = snap.offline ? (
    <OfflineBanner text={unknown.current.size > 0 || message === NOT_SAVED ? "You're offline." : "You're offline. Counts are saved on this phone."} />
  ) : null;
  const gone = removed ? `${removed.ingredientName} is no longer on this sheet` : null;
  const lost = removed ? draft : undefined;
  useEffect(() => {
    if (gone && ownerState() === "own") AccessibilityInfo.announceForAccessibility(lost ? `${gone}. ${lost} was not saved.` : gone);
  }, [gone]);
  const recovery = useRef<ComponentRef<typeof View>>(null);
  const ended = !snap.session && snap.phase === "none" && !snap.offline;
  const checking = !left.current && !snap.session && !ended;
  // Once for "Checking" and once for the confirmed text. A screen out of view waits until it is back.
  const moveFocus = () => {
    const text = !stale ? "" : checking ? "checking" : "confirmed";
    if (!text || focused.current === text || !recovery.current || !navigation.isFocused()) return;
    focused.current = text;
    if (Platform.OS === "web") recovery.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(recovery.current, "focus");
  };
  useEffect(moveFocus);
  // A Save that succeeded out of view moves on when the chef is back, from the sheet as it is then.
  const saved = useRef<Extract<Editor, { mode: "count" }> | null>(null);
  /** Reads what the phone holds for that Save. Only the latest read, landing on the card's owner, counts. */
  const read = (key: string) => {
    const asked = reads.current.get(key);
    if (!asked) return;
    // The Save's own stock take and claim, whichever view is on screen: once either goes, its read is dropped.
    const lapsed = () => otherScope() || scopeNow() !== asked.scope;
    const drop = () => void reads.current.delete(key);
    if (lapsed()) return drop();
    const at: unknown = store.getSnapshot().entries[name];
    const mine = { ...asked };
    reads.current.set(key, mine);
    void mine.match().catch(() => undefined).then((found) => {
      if (reads.current.get(key) !== mine) return; // a later return has asked again
      if (lapsed()) drop();
      else {
        const owner = ownerState();
        if (owner === "inactive") return; // dropped: the next return reads again
        reads.current.delete(key);
        const was = unknown.current.get(key);
        if (owner === "own" && was) {
          unknown.current.set(key, { ...was, found, at });
          readEnded.current = key;
        }
      }
      setReads((n) => n + 1);
    });
  };
  useEffect(() => {
    const key = readEnded.current;
    readEnded.current = "";
    if (away.current.has(key) && view.mode === "count" && key === markKey(view.item.ingredientId) && lines.current) {
      if (Platform.OS === "web") lines.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(lines.current, "focus");
    }
  });
  const onReturn = useRef(() => {});
  onReturn.current = () => {
    moveFocus();
    if (reads.current.size > 0) {
      const now = ownerState();
      if (now === "own") [...reads.current.keys()].forEach(read);
      else if (now === "changed") setReads((n) => n + 1);
    }
    const done = saved.current;
    const owner = done && ownerState();
    if (!done || owner === "inactive") return;
    saved.current = null;
    setBusy(false);
    if (owner !== "own" || shown.current !== done) return;
    advance(done.item.ingredientId);
  };
  useFocusEffect(useCallback(() => onReturn.current(), []));

  // Ahead of every other view: nothing from the old card, no digits and no retry.
  if (stale) {
    const { session, claims, offline: cut } = snap;
    const other = left.current;
    const areas = "Go to areas to continue.";
    const [title, next] = other ? ["Counting has changed", areas]
      : !session
      ? ended ? ["This stock take is no longer open", "Go to areas to check for an open stock take."] : ["Checking the stock take", areas]
      : view.mode === "count" && !view.scope.startsWith(`${session.sessionId}|`) ? ["A new stock take is open", areas]
      : !claims[name] ? [`You no longer hold ${name}`, `Go to areas to see whether ${name} is available.`]
      : [`${name} was started again`, areas];
    const line = !other && (ended || session) && view.mode === "count" ? view.stale?.line : null;
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView contentContainerStyle={{ padding: space.xl }}>
          <Column style={{ gap: space.lg }}>
            {cut ? <OfflineBanner text="You're offline." /> : null}
            <View ref={recovery} accessible tabIndex={-1} style={{ gap: space.lg }}>
              <Text variant="title">{title}</Text>
              {line ? <Text variant="error">{line}</Text> : null}
              <Text>{next}</Text>
            </View>
            <Button label="Back to areas" onPress={() => router.back()} />
          </Column>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (removed) {
    const exit = guard(items.length ? () => goTo(undefined) : () => router.back());
    const way = items.length ? `review ${name}` : "go back to areas";
    // No digits or name in the prompt: it can outlive the scope they were typed in.
    const confirm = guard(() =>
      Alert.alert("Discard the number you typed?", "It has not been saved.", [
        { text: "Keep", style: "cancel", onPress: closed(() => {}) },
        { text: "Discard", style: "destructive", onPress: closed(exit) },
      ]));
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView contentContainerStyle={{ padding: space.xl }}>
          <Column style={{ gap: space.lg }}>
            <Text variant="title">{gone}</Text>
            {lost ? <Text variant="error">{lost} was not saved.</Text> : null}
            {lost ? <Text>Write it down if you still need it.</Text> : null}
            <Button label={lost ? `Discard ${lost} and ${way}` : items.length ? `Review ${name}` : "Back to areas"} onPress={lost ? confirm : exit} />
          </Column>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (items.length === 0) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, padding: space.xl }}>
        <Column style={{ gap: space.lg }}>
          <Text variant="title">{name}</Text>
          <Text>There is nothing on this area's sheet yet.</Text>
          <Button label="Back to areas" onPress={() => router.back()} />
        </Column>
      </SafeAreaView>
    );
  }

  if (view.mode === "review") {
    const seen = new Map(answers);
    for (const { ingredientId: id } of items) {
      if (!unsure(id)) continue;
      const row = rowFor(id);
      if (row) seen.set(id, row);
      else seen.delete(id);
    }
    const rows = reviewRows(items, seen);
    const check = submitCheck(rows.filter((r) => r.answer || !unsure(r.ingredientId)));
    // Queued and stuck rows have their own line below. The rest need one naming what holds Submit.
    const open = rows.filter((r) => unsure(r.ingredientId) && (!r.answer || r.answer.saveState === "accepted"));
    const drawn = scopeNow();
    const blockers = [
      check.gaps > 0 ? `Enter a count (0 if none) for ${check.gaps} shared ${check.gaps === 1 ? "item" : "items"}.` : null,
      check.needsAttention > 0 ? `${check.needsAttention} ${check.needsAttention === 1 ? "count needs" : "counts need"} attention.` : null,
      check.waiting > 0 ? `${check.waiting} ${check.waiting === 1 ? "count is" : "counts are"} still waiting to send.` : null,
    ].filter(Boolean);

    const submit = async () => {
      // This button belongs to the stock take and claim it was drawn under, with nothing left unresolved.
      if (isStale() || scopeNow() !== drawn || items.some((i) => unsure(i.ingredientId))) return setReads((n) => n + 1);
      setBusy(true);
      setMessage(null);
      const result = await store.submit(name);
      setBusy(false);
      if (isStale()) return; // the scope changed while this was submitting: say and move nothing
      if (result.ok) router.replace("/");
      else if (result.reason === "missing") setMessage(`${result.message}`);
      else if (result.reason === "blocked") setMessage("Finish the counts above first.");
      else setMessage(result.message);
    };

    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <ScrollView contentContainerStyle={{ padding: space.xl }}>
          <Column style={{ gap: space.md }}>
            <Text variant="title">Review {name}</Text>
            {offline}
            <Surface>
            {rows.map((r, i) => {
              const checkIt = !r.answer && !!unsure(r.ingredientId);
              const text = checkIt ? "Check the current count" : rowText(r.kind, r.answer, r.alsoIn);
              return (
              <Pressable
                key={r.ingredientId}
                accessibilityRole="button"
                accessibilityLabel={`${r.name}: ${text}`}
                onPress={() => goTo(items[i])}
                style={[{ minHeight: size.tap + 8, justifyContent: "center", paddingVertical: space.sm, paddingHorizontal: space.lg }, rowDivider(i, c.border)]}
              >
                <Text variant="heading">{r.name}</Text>
                <Text testID={checkIt ? `review-row-unresolved-${r.ingredientId}` : undefined} variant={checkIt || r.kind === "needs_attention" || r.kind === "shared_gap" ? "error" : "muted"}>{text}</Text>
              </Pressable>
              );
            })}
            </Surface>
            {blockers.map((b) => <Text key={b as string} variant="muted">{b}</Text>)}
            {open.length ? <Text testID="review-submit-reason-unresolved" variant="muted">Submit is off. Check the current count for {open.length === 1 ? open[0].name : `${open.length} items`}.</Text> : null}
            {message ? <Text variant="error" accessibilityLiveRegion="polite">{message}</Text> : null}
            <Button label={busy ? "Submitting…" : "Submit area"} disabled={!check.ok || busy || items.some((i) => unsure(i.ingredientId))} onPress={() => void submit()} />
            <Button kind="quiet" label="Back to areas" onPress={() => router.back()} />
          </Column>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // Only a Save still in flight gets here without its item.
  if (!item) return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, padding: space.xl }}><Text>Saving…</Text></SafeAreaView>;

  const row = mark ? rowFor(item.ingredientId) : undefined;
  const held = mark && row && row.rawQty === mark.rawQty && row.countedUnit === mark.unit
    ? `${item.ingredientName}: ${row.rawQty} ${row.countedUnit} · ${SAVE_LABEL[row.saveState]}`
    : mark && reads.current.has(markKey(item.ingredientId)) ? `Checking the count for ${item.ingredientName}.` : null;
  const scoped = inScope(item.ingredientId);
  const current = scoped ?? answers.get(item.ingredientId);
  const value = parseEntry(entry);
  const unit = view.item.countUnit;
  // Shown as words only: a count not proven to be from this claim, or in another unit.
  const earlier = current && (!scoped || !sameUnit(current, view.item) || message === NOT_SAVED) ? current : undefined;
  const check = `Check the current count for ${item.ingredientName} before you count it again.`;

  const onKey = (key: Key) => {
    setMessage(limitMessage(entry, key));
    setEntry(press(entry, key));
  };
  const save = async () => {
    // A repeat tap, or one from a card that has since been replaced, does nothing.
    if (marked || shown.current !== view || used.current === view) return;
    // The sheet may have changed since this button was drawn.
    const now = store.getSnapshot().sheets.find((s) => s.categoryName === name)?.items.find((i) => i.ingredientId === item.ingredientId);
    // saveCount reads the session and claim at call time: a stale tap would queue the old number under the new ones.
    const owner = ownerState();
    if (owner === "changed") return setReads((n) => n + 1);
    if (owner === "inactive" || value === null || now?.countUnit !== unit) return;
    used.current = view;
    const key = markKey(item.ingredientId);
    called.current.add(item.ingredientId);
    let failure: unknown;
    setBusy(true);
    try {
      await store.saveCount(name, { ingredientId: item.ingredientId, ingredientName: item.ingredientName, rawQty: value, countedUnit: unit });
    } catch (err) {
      failure = err ?? new Error();
    }
    const lost = failure instanceof SaveUnknownError;
    // Ownership first: only the editor that still owns the card may read the outbox about it.
    const after = ownerState();
    if (failure instanceof SaveUnknownError && after !== "changed") {
      unknown.current.set(key, { rawQty: value, unit });
      reads.current.set(key, { scope: view.scope, match: failure.match });
      if (after === "own") read(key);
      else away.current.add(key); // read when the chef is back
    } else if (after === "inactive" && failure) unknown.current.set(key, null); // nothing was written
    // Out of view: hold a success until the chef is back. A failure stays unresolved, so Save stays off.
    if (after === "inactive" && shown.current === view) {
      if (!failure) return void (saved.current = view); // still busy, so Save stays off
      setBusy(false);
      setEntry("");
      setMessage(null);
      return setView({ ...view, initial: "" });
    }
    setBusy(false);
    // The chef moved on, or the scope did, while this was saving: say and move nothing.
    if (shown.current !== view || after !== "own") return;
    if (!failure) {
      AccessibilityInfo.announceForAccessibility("Saved on this phone");
      return advance(item.ingredientId);
    }
    // Android reads the live region. iOS needs telling.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(lost ? check : NOT_SAVED);
    if (lost) setEntry("");
    setMessage(lost ? null : NOT_SAVED);
    setView(lost ? { ...view, initial: "" } : { ...view }); // a new card object, so a fresh tap can retry
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ padding: space.xl }} keyboardShouldPersistTaps="handled">
        <Column style={{ gap: space.lg }}>
          <Text variant="meta">{name} · item {index + 1} of {items.length}</Text>
          {offline}
          <CardTransition itemKey={item.ingredientId}>
            <Text variant="title" style={{ fontSize: fontSize.item }}>{item.ingredientName}</Text>
            {item.alsoIn.length > 0 ? <Text variant="meta">Also in {item.alsoIn.join(", ")}</Text> : null}
            <Text variant="meta">Count in {unit}</Text>
            {view.changedFrom !== undefined ? <Text variant="meta">Unit changed from {view.changedFrom || "an unknown unit"} to {unit}.</Text> : null}
            {view.lost && !marked ? <Text variant="error">Not saved: {view.lost}</Text> : null}
            {earlier && !marked ? (
              <Text variant={earlier.saveState === "needs_attention" ? "error" : "muted"}>
                {earlier.saveState === "needs_attention" ? "Earlier count" : "Saved earlier"}
                {earlier.countedUnit ? `: ${earlier.rawQty} ${earlier.countedUnit}` : " in an unknown unit"} · {SAVE_LABEL[earlier.saveState]}
              </Text>
            ) : null}
            <Text
              accessibilityLiveRegion="polite"
              accessibilityLabel={`${item.ingredientName}, ${unit}, ${marked || entry === "" ? "nothing typed" : entry}`}
              style={{ fontFamily: fontFamily.uiStrong, fontSize: fontSize.number, fontVariant: ["tabular-nums"] }}
            >
              {marked || entry === "" ? "–" : entry}
            </Text>
            {current && !earlier && !marked ? <Text variant={current.saveState === "needs_attention" ? "error" : "muted"}>{SAVE_LABEL[current.saveState]}</Text> : null}
          </CardTransition>
          {message ? <Text variant="error" accessibilityLiveRegion="polite">{message}</Text> : null}

          {marked ? (
            <View ref={lines} accessible tabIndex={-1} style={{ gap: space.lg }}>
              {held ? <Text variant="muted">{held}</Text> : null}
              <Text variant="error" accessibilityLiveRegion={away.current.has(markKey(item.ingredientId)) ? "none" : "polite"}>{check}</Text>
            </View>
          ) : <Keypad entry={entry} onKey={onKey} />}
          {!marked && (view.changedFrom !== undefined || earlier) ? (
            <Text>
              {value !== null
                ? `This saves ${entry} ${unit} to ${item.ingredientName}${value === 0 ? ": none here" : ""}.`
                : view.lost
                  ? `${view.lost} was not saved. Enter a count in ${unit}. Press 0 if none.`
                  : `Enter a count in ${unit} to save. Press 0 if none.`}
            </Text>
          ) : null}
          <Button label={busy ? "Saving…" : "Save and next"} disabled={value === null || busy || marked} onPress={() => void save()} />
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Button kind="quiet" label="Previous" disabled={index === 0} onPress={() => leave(() => goTo(items[index - 1]))} />
            <Button kind="quiet" label="Skip" onPress={() => leave(() => goTo(items[index + 1]))} />
            <Button kind="quiet" label="Review" onPress={() => leave(() => goTo(undefined))} />
          </View>

          {items.slice(index + 1, index + 3).map((next) => (
            <Pressable key={next.ingredientId} accessibilityRole="button" accessibilityLabel={`Jump to ${next.ingredientName}`} onPress={() => leave(() => goTo(next))} style={{ minHeight: size.tap, justifyContent: "center" }}>
              <Text variant="muted">{next.ingredientName}</Text>
            </Pressable>
          ))}
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}

function rowText(kind: "counted" | "not_counted" | "shared_gap" | "needs_attention", answer: Answer | undefined, alsoIn: string[]): string {
  if (kind === "counted" && answer) return `${answer.rawQty} ${answer.countedUnit} · ${SAVE_LABEL[answer.saveState]}`;
  if (kind === "needs_attention" && answer) return `${answer.rawQty} ${answer.countedUnit} · Needs attention`;
  if (kind === "shared_gap") return `Not counted here. Also in ${alsoIn.join(", ")}: enter 0 if none.`;
  return "Not counted";
}
