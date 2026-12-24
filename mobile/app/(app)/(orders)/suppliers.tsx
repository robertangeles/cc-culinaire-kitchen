import { Fragment, useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { Linking, RefreshControl, ScrollView, View, type TextInput } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { session, useSession } from "../../../src/runtime/appContext";
import { ListState } from "../../../src/orders/ListState";
import { useList, useOrders } from "../../../src/orders/OrdersProvider";
import { ApiError } from "../../../src/api/client";
import type { NewSupplier } from "../../../src/orders/ordersApi";
import { dialable, supplierFacts } from "../../../src/orders/orderView";
import { Button } from "../../../src/ui/Button";
import { Column } from "../../../src/ui/Column";
import { ScreenHeader } from "../../../src/ui/ScreenHeader";
import { Surface, rowDivider } from "../../../src/ui/Surface";
import { Text } from "../../../src/ui/Text";
import { TextField } from "../../../src/ui/TextField";
import { space } from "../../../src/theme";
import { useColors } from "../../../src/ui/theme";

/** More suppliers than this and the list gets a search, as the web's has. */
const SEARCH_FROM = 6;

const FIELDS = [
  { key: "supplierName", label: "Supplier name", maxLength: 200 },
  { key: "contactName", label: "Contact name (optional)", maxLength: 200 },
  { key: "contactPhone", label: "Phone (optional)", maxLength: 50, keyboardType: "phone-pad" },
  { key: "contactEmail", label: "Email (optional)", maxLength: 255, keyboardType: "email-address", autoCapitalize: "none", autoCorrect: false },
] as const;

const TAKEN = "A supplier with this name already exists.";

/** Online only: nothing typed here is kept on the phone or queued. */
function AddSupplier({ onSaved }: { /** The list is about to change: clear the search so the supplier is not filtered out. */ onSaved: () => void }) {
  const { api, suppliers } = useOrders();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = useRef<ComponentRef<typeof TextInput>>(null);
  const cancelled = useRef(false);
  // The name is what to correct: focusing it brings it, and the message under it, into view.
  useEffect(() => {
    if (!busy && error === TAKEN) name.current?.focus();
  }, [busy, error]);
  const giveBackFocus = (button: ComponentRef<typeof View> | null) => {
    if (button && cancelled.current) {
      cancelled.current = false;
      button.focus();
    }
  };
  if (!form) return <Button ref={giveBackFocus} label="Add supplier" onPress={() => { setForm({}); setError(null); }} />;
  const message = error ? <Text variant="error" accessibilityLiveRegion="polite">{error}</Text> : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    const filled = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    // While signing out the screen is still up: read nothing more for the person leaving.
    const reload = () => void (session.getSnapshot().busy || suppliers.refresh());
    try {
      // The list is retired when this sign-in or location goes, and the write goes with it.
      await api.createSupplier(filled as unknown as NewSupplier, suppliers.lease());
      setForm(null);
      onSaved();
      reload();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      if (code === "conflict") {
        onSaved();
        reload();
      }
      const lost = code === "network" || code === "timeout" || code === "server";
      setError(
        code === "conflict" ? TAKEN
        : code === "bad_request" ? "That wasn't accepted. Check the email address."
        : code === "network" ? "Saving needs a connection. The supplier may or may not be saved. Check the connection, then tap Save supplier again."
        : lost ? "We couldn't confirm the save. The supplier may or may not be saved. Tap Save supplier to try again."
        : (err as Error).message,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      {FIELDS.map(({ key, ...field }) => (
        <Fragment key={key}>
          <TextField {...field} {...(key === "supplierName" ? { ref: name, autoFocus: true } : null)} value={form[key] ?? ""} onChangeText={(v) => setForm((f) => ({ ...f, [key]: v }))} editable={!busy} />
          {key === "supplierName" && error === TAKEN ? message : null}
        </Fragment>
      ))}
      {error !== TAKEN ? message : null}
      <Button label={busy ? "Saving…" : "Save supplier"} disabled={busy || !form.supplierName?.trim()} onPress={() => void save()} />
      <Button kind="quiet" label="Cancel" disabled={busy} onPress={() => { cancelled.current = true; setForm(null); }} />
    </View>
  );
}

/** The organisation's suppliers, with their contacts and terms; a number opens the dialler. Kept on the phone, so a supplier can be called with no signal. */
export default function Suppliers() {
  const { state } = useSession();
  const { suppliers, rights } = useOrders();
  const snap = useList(suppliers);
  const router = useRouter();
  const c = useColors();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [callFailed, setCallFailed] = useState<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (rights.suppliers) void suppliers.refresh();
    }, [suppliers, rights.suppliers]),
  );
  if (state.phase !== "ready") return null;

  const q = query.trim().toLowerCase();
  const shown = [...snap.items].sort((a, b) => a.supplierName.localeCompare(b.supplierName)).filter((s) => !q || s.supplierName.toLowerCase().includes(q));
  const call = (name: string, number: string, written: string) =>
    void Linking.openURL(`tel:${number}`).then(
      () => setCallFailed(null),
      () => setCallFailed(`This phone can't make calls. ${name}'s number is ${written}.`),
    );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={{ padding: space.xl }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await suppliers.refresh(); setRefreshing(false); }} />}
      >
        <Column style={{ gap: space.lg }}>
          <ScreenHeader label={state.location.locationName} title="Suppliers" />
          {rights.suppliers ? (
            <>
              {rights.create ? <AddSupplier onSaved={() => setQuery("")} /> : null}
              {snap.items.length > SEARCH_FROM ? <TextField label="Find a supplier" value={query} onChangeText={setQuery} placeholder="Search suppliers" autoCorrect={false} /> : null}
              {callFailed ? <Text variant="error" accessibilityLiveRegion="polite">{callFailed}</Text> : null}
              <ListState list={suppliers} snap={snap} loading="Loading suppliers…" empty={{ title: "No suppliers yet", text: rights.create ? "Add the first one with Add supplier." : "Suppliers are added on the web, under Purchasing." }}>
                {shown.length === 0 ? (
                  <Text variant="muted">No supplier matches.</Text>
                ) : (
                  <Surface>
                    {shown.map((s, i) => {
                      const number = dialable(s.contactPhone);
                      return (
                        <View key={s.supplierId} style={[{ paddingVertical: space.md, paddingHorizontal: space.lg, gap: space.xs }, rowDivider(i, c.border)]}>
                          <Text variant="heading">{s.supplierName}</Text>
                          {s.contactName ? <Text>{s.contactName}</Text> : null}
                          {s.contactEmail ? <Text variant="meta" selectable>{s.contactEmail}</Text> : null}
                          {supplierFacts(s).length > 0 ? <Text variant="meta">{supplierFacts(s).join(" · ")}</Text> : null}
                          {s.notes ? <Text variant="muted">{s.notes}</Text> : null}
                          {number ? <Button kind="ghost" label={`Call ${s.supplierName}, ${s.contactPhone}`} onPress={() => call(s.supplierName, number, s.contactPhone!)} /> : <Text variant="meta">No phone number</Text>}
                        </View>
                      );
                    })}
                  </Surface>
                )}
              </ListState>
            </>
          ) : (
            <Text variant="muted">You don&apos;t have permission to see suppliers.</Text>
          )}
          <Button kind="quiet" label="Back to orders" onPress={() => router.back()} />
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}
