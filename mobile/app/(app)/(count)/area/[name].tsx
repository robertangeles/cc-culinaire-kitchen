import { useEffect, useState } from "react";
import { AccessibilityInfo, Alert, Pressable, ScrollView, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCount } from "../../../../src/count/CountProvider";
import { firstUncounted, reviewRows, submitCheck, type Answer, type SaveState, type SheetItem } from "../../../../src/count/countFlow";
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
type Editor = { mode: "review" } | { mode: "count"; item: SheetItem; initial: string; removed?: boolean };

/** Count one area item by item in shelf order, then review the whole area and submit it. */
export default function AreaCount() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { store, snap } = useCount();
  const router = useRouter();
  const c = useColors();

  const items = snap.sheets.find((s) => s.categoryName === name)?.items ?? [];
  const answers = store.answers(name);
  const prefill = (id: string) => (answers.get(id) ? String(answers.get(id)!.rawQty) : "");

  const [view, setView] = useState<Editor>(() => {
    const first = items[firstUncounted(items, answers)];
    return first ? { mode: "count", item: first, initial: prefill(first.ingredientId) } : { mode: "review" };
  });
  const [entry, setEntry] = useState(() => (view.mode === "count" ? view.initial : ""));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Opens that item, or the review list when there is none. */
  const goTo = (next: SheetItem | undefined) => {
    const initial = next ? prefill(next.ingredientId) : "";
    setView(next ? { mode: "count", item: next, initial } : { mode: "review" });
    setEntry(initial);
    setMessage(null);
  };
  const index = view.mode === "count" ? items.findIndex((i) => i.ingredientId === view.item.ingredientId) : -1;
  const item = items[index];
  // Latched: a later refresh that brings the item back must not put Save back under the chef's thumb.
  if (view.mode === "count" && !item && !view.removed && !busy) setView({ ...view, removed: true });
  const removed = view.mode === "count" && view.removed ? view.item : null;
  // A typed number that was not saved is never dropped silently: ask first.
  const unsaved = view.mode === "count" && entry !== view.initial && parseEntry(entry) !== null;
  const leave = (action: () => void) => {
    if (!unsaved) return action();
    Alert.alert("Discard the number you typed?", "It has not been saved.", [
      { text: "Keep typing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: action },
    ]);
  };
  const gone = removed ? `${removed.ingredientName} is no longer on this sheet` : null;
  const lost = removed && unsaved ? `${entry} ${removed.countUnit}` : null;
  useEffect(() => {
    if (gone) AccessibilityInfo.announceForAccessibility(lost ? `${gone}. ${lost} was not saved.` : gone);
  }, [gone]);

  if (removed) {
    const exit = items.length ? () => goTo(undefined) : () => router.back();
    const way = items.length ? `review ${name}` : "go back to areas";
    const confirm = () =>
      Alert.alert(`Discard ${lost} for ${removed.ingredientName}?`, "It has not been saved.", [
        { text: "Keep", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: exit },
      ]);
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
    const rows = reviewRows(items, answers);
    const check = submitCheck(rows);
    const blockers = [
      check.gaps > 0 ? `Enter a count (0 if none) for ${check.gaps} shared ${check.gaps === 1 ? "item" : "items"}.` : null,
      check.needsAttention > 0 ? `${check.needsAttention} ${check.needsAttention === 1 ? "count needs" : "counts need"} attention.` : null,
      check.waiting > 0 ? `${check.waiting} ${check.waiting === 1 ? "count is" : "counts are"} still waiting to send.` : null,
    ].filter(Boolean);

    const submit = async () => {
      setBusy(true);
      setMessage(null);
      const result = await store.submit(name);
      setBusy(false);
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
            {snap.offline ? <OfflineBanner text="You're offline. Counts are saved on this phone." /> : null}
            <Surface>
            {rows.map((r, i) => (
              <Pressable
                key={r.ingredientId}
                accessibilityRole="button"
                accessibilityLabel={`${r.name}: ${rowText(r.kind, r.answer, r.alsoIn)}`}
                onPress={() => goTo(items[i])}
                style={[{ minHeight: size.tap + 8, justifyContent: "center", paddingVertical: space.sm, paddingHorizontal: space.lg }, rowDivider(i, c.border)]}
              >
                <Text variant="heading">{r.name}</Text>
                <Text variant={r.kind === "needs_attention" || r.kind === "shared_gap" ? "error" : "muted"}>{rowText(r.kind, r.answer, r.alsoIn)}</Text>
              </Pressable>
            ))}
            </Surface>
            {blockers.map((b) => <Text key={b as string} variant="muted">{b}</Text>)}
            {message ? <Text variant="error" accessibilityLiveRegion="polite">{message}</Text> : null}
            <Button label={busy ? "Submitting…" : "Submit area"} disabled={!check.ok || busy} onPress={() => void submit()} />
            <Button kind="quiet" label="Back to areas" onPress={() => router.back()} />
          </Column>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // Only a Save still in flight gets here without its item.
  if (!item) return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, padding: space.xl }}><Text>Saving…</Text></SafeAreaView>;

  const current = answers.get(item.ingredientId);
  const value = parseEntry(entry);

  const onKey = (key: Key) => {
    setMessage(limitMessage(entry, key));
    setEntry(press(entry, key));
  };
  const save = async () => {
    if (value === null) return;
    const next = items[index + 1];
    setBusy(true);
    try {
      await store.saveCount(name, { ingredientId: item.ingredientId, ingredientName: item.ingredientName, rawQty: value, countedUnit: item.countUnit });
      AccessibilityInfo.announceForAccessibility("Saved on this phone");
      goTo(next);
    } catch {
      setMessage("That count wasn't saved. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ padding: space.xl }} keyboardShouldPersistTaps="handled">
        <Column style={{ gap: space.lg }}>
          <Text variant="meta">{name} · item {index + 1} of {items.length}</Text>
          {snap.offline ? <OfflineBanner text="You're offline. Counts are saved on this phone." /> : null}
          <CardTransition itemKey={item.ingredientId}>
            <Text variant="title" style={{ fontSize: fontSize.item }}>{item.ingredientName}</Text>
            {item.alsoIn.length > 0 ? <Text variant="meta">Also in {item.alsoIn.join(", ")}</Text> : null}
            <Text variant="meta">Count in {item.countUnit}</Text>
            <Text
              accessibilityLiveRegion="polite"
              accessibilityLabel={`${item.ingredientName}, ${item.countUnit}, ${entry === "" ? "nothing typed" : entry}`}
              style={{ fontFamily: fontFamily.uiStrong, fontSize: fontSize.number, fontVariant: ["tabular-nums"] }}
            >
              {entry === "" ? "–" : entry}
            </Text>
            {current ? <Text variant={current.saveState === "needs_attention" ? "error" : "muted"}>{SAVE_LABEL[current.saveState]}</Text> : null}
          </CardTransition>
          {message ? <Text variant="error" accessibilityLiveRegion="polite">{message}</Text> : null}

          <Keypad entry={entry} onKey={onKey} />
          <Button label={busy ? "Saving…" : "Save and next"} disabled={value === null || busy} onPress={() => void save()} />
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
