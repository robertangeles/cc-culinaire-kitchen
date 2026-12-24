import type { ReactNode } from "react";
import { Pressable, StyleSheet, View, type PressableProps } from "react-native";
import { fontFamily, fontSize, radius, space } from "../theme";
import { Text } from "./Text";
import { useColors } from "./theme";

/** The first app's grouped list: rows sit on one rounded card, divided by hairlines. */
export function Surface({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={[styles.surface, { backgroundColor: c.surface, borderColor: c.border }]}>{children}</View>;
}

/** A tappable row in a card. Held, it draws an inset outline over itself: fill and text do not change. */
export function PressRow({ children, ...props }: Omit<PressableProps, "children"> & { children: ReactNode }) {
  const c = useColors();
  return (
    <Pressable {...props}>
      {({ pressed }) => (
        <>
          {children}
          {pressed ? <View testID="press-outline" style={[styles.outline, { borderColor: c.accentText }]} /> : null}
        </>
      )}
    </Pressable>
  );
}

/** A row's divider style: a hairline above every row but the first. */
export function rowDivider(index: number, border: string) {
  return index === 0 ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: border };
}

/** The first app's small pill (progress, status). Words, not colour alone. */
export function Chip({ label }: { label: string }) {
  const c = useColors();
  return (
    <View style={[styles.chip, { backgroundColor: c.surface, borderColor: c.border }]}>
      <Text style={{ fontFamily: fontFamily.uiStrong, fontSize: fontSize.body, color: c.textMuted }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  outline: { position: "absolute", top: 2, right: 2, bottom: 2, left: 2, borderWidth: 2, borderRadius: radius.button, pointerEvents: "none" },
  chip: { borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, paddingVertical: space.xs },
});
