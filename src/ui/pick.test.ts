import { expect, it } from "vitest";
import { clickHow, clickPick, rowRange } from "./pick";

it("reads a click: Shift a range, Ctrl (Cmd on macOS) a toggle, else one row", () => {
  const e = (m: Partial<Record<"shiftKey" | "ctrlKey" | "metaKey", boolean>>) => ({ shiftKey: false, ctrlKey: false, metaKey: false, ...m });
  expect(clickHow(e({}), false)).toBe("one");
  expect(clickHow(e({ shiftKey: true, ctrlKey: true }), false)).toBe("range");
  expect(clickHow(e({ ctrlKey: true }), false)).toBe("toggle");
  expect(clickHow(e({ ctrlKey: true }), true)).toBe("one");
  expect(clickHow(e({ metaKey: true }), true)).toBe("toggle");
});

it("selects a range from the anchor to the clicked row, the clicked one last", () => {
  const rows = ["a", "b", "c", "d"].map((name) => ({ name, dir: false, path: `/r/${name}`, parent: "/r" }));
  const paths = (anchor: string | undefined, to: string) => rowRange(rows, anchor, to).map((r) => r.name);
  expect(paths("/r/b", "/r/d")).toEqual(["b", "c", "d"]);
  expect(paths("/r/d", "/r/b")).toEqual(["d", "c", "b"]);
  expect(paths("/r/c", "/r/c")).toEqual(["c"]);
  expect(paths(undefined, "/r/c")).toEqual(["c"]);
  expect(paths("/r/gone", "/r/a")).toEqual(["a"]);
  expect(paths("/r/a", "/r/gone")).toEqual([]);
});

it("picks rows on a click: alone, Ctrl adds or takes out, Shift takes the range from the anchor", () => {
  const rows = ["a", "b", "c", "d"].map((path) => ({ path }));
  const pick = (picked: string[], anchor: string | undefined, path: string, how: "range" | "toggle" | "one") =>
    clickPick(rows, picked.map((path) => ({ path })), anchor, path, how).map((r) => r.path);
  expect(pick(["a", "b"], "a", "c", "one")).toEqual(["c"]);
  expect(pick(["a"], "a", "c", "toggle")).toEqual(["a", "c"]);
  expect(pick(["a", "c"], "c", "a", "toggle")).toEqual(["c"]);
  expect(pick(["b"], "b", "d", "range")).toEqual(["b", "c", "d"]);
  expect(pick(["a"], "a", "gone", "one")).toEqual(["a"]);
});
