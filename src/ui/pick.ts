// Picking rows of a list as in File Explorer. Pure: unit-tested in pick.test.ts.

import { IS_MAC } from "../platform";

export type PickHow = "range" | "toggle" | "one";

/** What a click does to the selection: Shift = a range, Ctrl (Cmd on macOS) = adds or takes out, else that row alone. */
export function clickHow(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, mac = IS_MAC): PickHow {
  return e.shiftKey ? "range" : (mac ? e.metaKey : e.ctrlKey) ? "toggle" : "one";
}

/**
 * Shift+click / Shift+arrow, as in File Explorer: the rows from `anchor` to `to` in screen order, `to` last (it
 * becomes the focused one). Just `to` when the anchor is not shown.
 */
export function rowRange<T extends { path: string }>(rows: T[], anchor: string | undefined, to: string): T[] {
  const a = rows.findIndex((r) => r.path === anchor);
  const b = rows.findIndex((r) => r.path === to);
  if (b < 0) return [];
  if (a < 0) return [rows[b]];
  return a <= b ? rows.slice(a, b + 1) : rows.slice(b, a + 1).reverse();
}

/** A click on row `path` of a list, as in File Explorer: Shift = the range from `anchor`, Ctrl (Cmd) = adds or
 * takes out that row, else that row alone. */
export function clickPick<T extends { path: string }>(
  rows: T[],
  picked: T[],
  anchor: string | undefined,
  path: string,
  how: PickHow,
): T[] {
  if (how === "range") return rowRange(rows, anchor, path);
  const row = rows.find((r) => r.path === path);
  if (!row) return picked;
  if (how === "one") return [row];
  return picked.some((p) => p.path === path) ? picked.filter((p) => p.path !== path) : [...picked, row];
}
