import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useStock } from "../../../src/stock/StockProvider";
import { areasOf, categoryChoices, categoryLabel, findItems, itemTypeChoices, itemTypeLabel, qtyText, type StockLevel, type UseFilter } from "../../../src/stock/stockView";
import { Segmented } from "../../../src/ui/Segmented";
import { OfflineBanner } from "../../../src/ui/Banner";
import { Button } from "../../../src/ui/Button";
import { Column } from "../../../src/ui/Column";
import { Text } from "../../../src/ui/Text";
import { TextField } from "../../../src/ui/TextField";
import { Surface, rowDivider } from "../../../src/ui/Surface";
import { fontFamily, size, space } from "../../../src/theme";
import { useColors } from "../../../src/ui/theme";

/** Look up an item in the catalogue: the items used here, or a search of the whole catalogue. Read from the phone, so it works with no signal. */
export default function Items() {
  const { store, snap } = useStock();
  const router = useRouter();
  const c = useColors();
  const [query, setQuery] = useState("");
  const [use, setUse] = useState<UseFilter>("default");
  const [category, setCategory] = useState("");
  const [itemType, setItemType] = useState("");
  const [sheet, setSheet] = useState(false);
  const [level, setLevel] = useState<StockLevel>("");
  // Quantities hidden from this person: no level choice, and a choice made before is dropped, not kept for later.
  if (!store.canSeeQty && level) setLevel("");
  const stockLevel = store.canSeeQty ? level : "";
  const activeFilters = (stockLevel ? 1 : 0) + (use !== "default" ? 1 : 0) + (category ? 1 : 0) + (itemType ? 1 : 0);
  const types = itemTypeChoices(snap.items);
  const found = findItems(snap.items, query, use, category, itemType, stockLevel);
  // The filters hid every row, yet the whole catalogue has a match: this is not a catalogue miss, so no new-item request.
  const filteredOut = found.length === 0 && (stockLevel !== "" || ((use !== "default" || category !== "" || itemType !== "") && (query.trim() !== "" || category !== "" || itemType !== ""))) && (findItems(snap.items, query, "here").length > 0 || findItems(snap.items, query, "not-here").length > 0);
  // Offer a new-item request only when the catalogue has no match for the query under any filter.
  const catalogueHasMatch = findItems(snap.items, query, "here").length > 0 || findItems(snap.items, query, "not-here").length > 0;
  const filterText = [stockLevel && `${stockLevel} stock`, itemType && itemTypeLabel(itemType), category && categoryLabel(category), use === "here" ? "used here" : use === "not-here" ? "not used here" : ""].filter(Boolean).join(" ");

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView contentContainerStyle={{ padding: space.xl }} keyboardShouldPersistTaps="handled">
        <Column style={{ gap: space.lg }}>
          <Text variant="title">Look up an item</Text>
          {snap.offline ? <OfflineBanner text="You're offline. This is the catalogue as last downloaded." /> : null}
          <TextField label="Search the catalogue" value={query} onChangeText={setQuery} placeholder="Item name" autoCorrect={false} returnKeyType="search" />
          <Button kind="ghost" label={stockLevel ? (stockLevel === "low" ? "Low only" : "Critical only") : activeFilters ? `Filters (${activeFilters})` : "Filters"} onPress={() => setSheet(true)} />
          {found.length === 0 ? (
            <Surface>
              <View style={{ padding: space.lg, gap: space.md }}>
                <Text variant="muted">{filteredOut ? (query.trim() ? `No ${filterText} items match "${query.trim()}", but the catalogue has a match.` : `No ${filterText} items to show, but the catalogue has items.`) : query.trim() ? `Nothing in the catalogue matches "${query.trim()}".` : snap.items.length === 0 ? "The catalogue has not been downloaded to this phone yet." : use === "not-here" ? "Every item in the catalogue is used here." : "No items are in use at this location yet."}</Text>
                {filteredOut ? <Button kind="quiet" label="Show all matches (Default)" onPress={() => { setUse(query.trim() || snap.items.some((i) => i.activeInd) ? "default" : "not-here"); setCategory(""); setItemType(""); setLevel(""); }} /> : null}
              </View>
            </Surface>
          ) : (
            <Surface>
              {found.map((item, index) => {
                const kept = areasOf(item.ingredientId, snap.assignments, snap.areas);
                return (
                <Pressable
                  key={item.ingredientId}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.ingredientName}, ${categoryLabel(item.ingredientCategory)}, on hand ${qtyText(item.currentQty, item.baseUnit)}${item.activeInd ? "" : ", not used here"}${kept.length ? `, kept in ${kept.join(", ")}` : ""}`}
                  onPress={() => router.push({ pathname: "/item/[ingredientId]", params: { ingredientId: item.ingredientId } })}
                  style={[{ minHeight: size.tap, paddingVertical: space.md, paddingHorizontal: space.lg, gap: 2 }, rowDivider(index, c.border)]}
                >
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.md }}>
                    <Text variant="heading" style={{ flexShrink: 1 }}>{item.ingredientName}</Text>
                    <Text style={{ fontFamily: fontFamily.uiStrong }}>{qtyText(item.currentQty, item.baseUnit)}</Text>
                  </View>
                  {/* One line at every text size. Order: first area, count of the others, then category. The category shrinks first (flexShrink 100), then the area ellipsises, the count stays. The full list is on the item screen and in the label. */}
                  {kept.length ? (
                    <View style={{ flexDirection: "row", gap: space.sm }}>
                      <Text variant="meta" numberOfLines={1} style={{ flexShrink: 1 }}>{kept[0]}</Text>
                      {kept.length > 1 ? <Text variant="meta">{`+${kept.length - 1}`}</Text> : null}
                      <Text variant="meta" numberOfLines={1} style={{ flexShrink: 100 }}>{`· ${categoryLabel(item.ingredientCategory)}${item.activeInd ? "" : " · not used here"}`}</Text>
                    </View>
                  ) : (
                    <Text variant="meta">{`${categoryLabel(item.ingredientCategory)}${item.activeInd ? "" : " · not used here"}`}</Text>
                  )}
                </Pressable>
                );
              })}
            </Surface>
          )}
          {catalogueHasMatch ? null : <Button kind="quiet" label="Not in the catalogue? Ask for it" onPress={() => router.push({ pathname: "/request-new", params: { name: query.trim() } })} />}
          <Button kind="quiet" label="Back" onPress={() => router.back()} />
        </Column>
      </ScrollView>
      <Modal visible={sheet} transparent animationType="slide" onRequestClose={() => setSheet(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.4)" }}>
          <SafeAreaView style={{ backgroundColor: c.bg, maxHeight: "90%" }}>
            <ScrollView contentContainerStyle={{ padding: space.xl }}>
              <Column style={{ gap: space.lg }}>
                <Text variant="title">Filters</Text>
                {store.canSeeQty ? <Segmented<StockLevel> options={[{ value: "", label: "All stock" }, { value: "low", label: "Low stock" }, { value: "critical", label: "Critical stock" }]} value={level} onChange={setLevel} stacked /> : null}
                <Segmented<UseFilter> options={[{ value: "default", label: "Default" }, { value: "here", label: "Used here" }, { value: "not-here", label: "Not used here" }]} value={use} onChange={setUse} scroll />
                {snap.items.length > 0 ? <Segmented<string> options={[{ value: "", label: "All categories" }, ...categoryChoices(snap.items)]} value={category} onChange={setCategory} scroll /> : null}
                {types.length > 0 ? <Segmented<string> options={[{ value: "", label: "All types" }, ...types]} value={itemType} onChange={setItemType} scroll /> : null}
                <Button label="Done" onPress={() => setSheet(false)} />
              </Column>
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
