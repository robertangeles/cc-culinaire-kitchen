import { expect } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { palettes } from "../src/theme";

export const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
export const css = (el: Element) => getComputedStyle(el);
/** Fill, text colour and opacity of a row and everything in it, the outline aside. */
const paint = (row: Element) => [row, ...row.querySelectorAll("*")].filter((el) => el.getAttribute("data-testid") !== "press-outline").map((el) => [css(el).backgroundColor, css(el).color, css(el).opacity]);

/** Holds a row: one inset outline, on this row, and nothing else repainted. Releasing removes it. */
export async function holdRow(row: HTMLElement, whileHeld?: () => void) {
  const idle = paint(row);
  expect(screen.queryByTestId("press-outline")).toBeNull();
  fireEvent.mouseDown(row);
  const outline = await screen.findByTestId("press-outline");
  expect(row.lastElementChild).toBe(outline);
  const s = css(outline);
  expect([s.position, s.top, s.right, s.bottom, s.left, s.borderTopWidth, s.borderTopColor, s.borderTopLeftRadius, s.pointerEvents]).toEqual(["absolute", "2px", "2px", "2px", "2px", "2px", rgb(palettes.light.accentText), "14px", "none"]);
  expect(paint(row)).toEqual(idle);
  whileHeld?.();
  fireEvent.mouseUp(row);
  await waitFor(() => expect(screen.queryByTestId("press-outline")).toBeNull());
}
