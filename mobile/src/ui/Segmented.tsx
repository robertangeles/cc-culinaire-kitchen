import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { fontFamily, space } from "../theme";
import { Text } from "./Text";
import { useColors } from "./theme";

/** The first app's two-way pill (Sign in | Register): the chosen side is solid ink. Each side is a tab for a screen reader. */
export function Segmented<T extends string>({ options, value, onChange, stacked = false, scroll = false }: { options: { value: T; label: string }[]; value: T; onChange: (next: T) => void; stacked?: boolean; scroll?: boolean }) {
  const c = useColors();
  const pill = (
    <View accessibilityRole="tablist" style={[styles.pill, stacked && styles.stack, scroll && styles.scrollPill, { backgroundColor: c.field, borderColor: c.border }]}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable key={o.value} accessibilityRole="tab" accessibilityLabel={o.label} accessibilityState={{ selected }} hitSlop={{ top: 6, bottom: 6 }} onPress={() => onChange(o.value)} style={[styles.item, stacked && styles.stackItem, selected && { backgroundColor: c.text }]}>
            <Text style={{ fontFamily: fontFamily.uiStrong, fontSize: 14, color: selected ? c.bg : c.text }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  // Many choices: one swipeable row, so the list of choices never pushes the content below it off screen.
  return scroll ? <ScrollView horizontal showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled">{pill}</ScrollView> : pill;
}

const styles = StyleSheet.create({
  pill: { flexDirection: "row", alignSelf: "center", borderWidth: 1, borderRadius: 999, padding: 3, gap: 2 },
  item: { minHeight: 44, paddingHorizontal: space.xl, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  // Three or more choices: one per row, full width up to a cap, so no label runs off a 320 px screen or wraps at large text.
  stack: { flexDirection: "column", alignSelf: "center", maxWidth: 480, width: "100%", borderRadius: 24 },
  scrollPill: { alignSelf: "flex-start" },
  stackItem: { paddingHorizontal: space.lg, paddingVertical: space.sm },
});
