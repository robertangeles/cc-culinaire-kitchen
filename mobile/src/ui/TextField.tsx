import { useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { Platform, StyleSheet, TextInput, View, type TextInputProps } from "react-native";
import { fontFamily, fontSize, radius, size, space, type Palette } from "../theme";
import { Text } from "./Text";
import { useColors } from "./theme";

/** A field's cursor, handles and selection in copper: the system's own are teal on Android and blue on iOS (where the tint is also the cursor, so it stays solid). */
export const caret = (c: Palette) => ({ cursorColor: c.accentText, selectionHandleColor: c.accentText, selectionColor: Platform.OS === "ios" ? c.accentText : `${c.accentText}55` });

/**
 * A labelled field in the first app's style: small copper capitals over a sunk paper field whose border turns copper on focus,
 * with an optional control at the right (the SHOW toggle). At least 56dp tall. The label is also what a screen reader announces.
 */
export function TextField({ label, trailing, ...input }: TextInputProps & { label: string; trailing?: ReactNode; ref?: Ref<ComponentRef<typeof TextInput>> }) {
  const c = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.wrap}>
      <Text variant="label">{label}</Text>
      <View style={[styles.row, { backgroundColor: c.field, borderColor: focused ? c.buttonFrom : c.border }]}>
        <TextInput
          {...caret(c)}
          accessibilityLabel={label}
          placeholderTextColor={c.textMuted}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[styles.input, { color: c.text }]}
        />
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.xs },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: size.tap, borderWidth: 1, borderRadius: radius.banner, paddingHorizontal: space.lg },
  // minWidth 0: at large text a web input keeps its own width, past the phone's edge, and focusing it scrolls the page sideways.
  input: { flex: 1, minWidth: 0, minHeight: size.tap, fontFamily: fontFamily.ui, fontSize: fontSize.body, paddingVertical: 0 },
});
