import type { Palette } from "./theme";

/**
 * Option A colour tokens (Creative Director spec v0.1, t_44b08310 section 1). Not used unless the device
 * theme choice is "optionA" (see themeChoice.ts). Values are proposals until QA scripts the ratios.
 *
 * Option A has no gradient, so `buttonFrom` is the solid `action` fill and `buttonTo` the `actionPressed` fill.
 * The existing key names stay so every screen keeps working. The new keys are only read by re-skinned screens.
 */
export interface OptionAPalette extends Palette {
  /** Primary button fill. Same value as `buttonFrom`. */
  action: string;
  /** Pressed primary button fill. Same value as `buttonTo`. */
  actionPressed: string;
  /** Row separators. Decorative. */
  divider: string;
  /** Input, chip and unselected control boundary (3:1). */
  borderStrong: string;
  /** Ink on a `danger` fill. */
  onDanger: string;
}

export const optionAPalettes: Record<"light" | "dark", OptionAPalette> = {
  light: {
    bg: "#FBF9F5",
    surface: "#FFFFFF",
    field: "#FFFFFF",
    border: "#D3CCBE",
    divider: "#E6E0D3",
    borderStrong: "#8A8375",
    text: "#14181C",
    textMuted: "#5A5F66",
    accentText: "#8A4F22",
    action: "#8A4F22",
    actionPressed: "#6F3F1A",
    buttonFrom: "#8A4F22",
    buttonTo: "#6F3F1A",
    buttonText: "#FFFFFF",
    success: "#3F5B3A",
    warningFill: "#D9A441",
    onWarning: "#14181C",
    danger: "#BA4726",
    onDanger: "#FFFFFF",
  },
  dark: {
    bg: "#101418",
    surface: "#1B2027",
    field: "#101418",
    border: "#2A2F36",
    divider: "#2A2F36",
    borderStrong: "#6B7078",
    text: "#EDE6D7",
    textMuted: "#9A9DA3",
    accentText: "#D89868",
    action: "#D89868",
    actionPressed: "#BE7F4F",
    buttonFrom: "#D89868",
    buttonTo: "#BE7F4F",
    buttonText: "#101418",
    success: "#8FA68A",
    warningFill: "#D9A441",
    onWarning: "#101418",
    danger: "#E0775A",
    onDanger: "#101418",
  },
};
