import { expect, it } from "vitest";
import { clipboardKey, fileManagerName, isDeleteKey, outermost, typeAhead, visibleRows, type Entry } from "./fileOps";

it("deletes on Delete, and on Cmd+Backspace on macOS only", () => {
  expect(isDeleteKey({ key: "Delete", metaKey: false }, false)).toBe(true);
  expect(isDeleteKey({ key: "Backspace", metaKey: true }, true)).toBe(true);
  expect(isDeleteKey({ key: "Backspace", metaKey: true }, false)).toBe(false);
  expect(isDeleteKey({ key: "Backspace", metaKey: false }, true)).toBe(false);
});

it("copies and pastes on Ctrl+C / Ctrl+V, Cmd on macOS, nothing with another modifier", () => {
  const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }>) => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  });
  expect(clipboardKey(k("c", { ctrlKey: true }), false)).toBe("copy");
  expect(clipboardKey(k("V", { ctrlKey: true }), false)).toBe("paste");
  expect(clipboardKey(k("v", { metaKey: true }), true)).toBe("paste");
  expect(clipboardKey(k("v", { ctrlKey: true }), true)).toBeUndefined();
  expect(clipboardKey(k("v", { metaKey: true }), false)).toBeUndefined();
  expect(clipboardKey(k("c", { ctrlKey: true, shiftKey: true }), false)).toBeUndefined();
  expect(clipboardKey(k("c", {}), false)).toBeUndefined();
  expect(clipboardKey(k("x", { ctrlKey: true }), false)).toBeUndefined();
});

it("names the file manager of each OS", () => {
  expect(fileManagerName(true, false)).toBe("File Explorer");
  expect(fileManagerName(false, true)).toBe("Finder");
  expect(fileManagerName(false, false)).toBe("file manager");
});

it("lists the rows shown, open folders' entries under them", () => {
  const listings = new Map<string, Entry[] | string>([
    ["C:\\r", [{ name: "src", dir: true }, { name: "lib", dir: true }, { name: "a.md", dir: false }]],
    ["C:\\r\\src", [{ name: "x.ts", dir: false }]],
    ["C:\\r\\lib", "denied"],
  ]);
  const rows = visibleRows("C:\\r", listings, new Set(["C:\\r\\src", "C:\\r\\lib"]));
  expect(rows.map((r) => r.path)).toEqual(["C:\\r\\src", "C:\\r\\src\\x.ts", "C:\\r\\lib", "C:\\r\\a.md"]);
  expect(rows[1].parent).toBe("C:\\r\\src");
  expect(visibleRows("C:\\r", listings, new Set()).map((r) => r.name)).toEqual(["src", "lib", "a.md"]);
  expect(visibleRows("/r", new Map([["/r", [{ name: "a", dir: false }]]]), new Set())[0].path).toBe("/r/a");
});

it("selects by typing, as File Explorer does", () => {
  const names = ["App.tsx", "bench.ts", "Button.tsx", "build", "index.ts"];
  expect(typeAhead(names, -1, "b")).toBe(1);
  expect(typeAhead(names, 1, "b")).toBe(2); // the same letter again: the next one
  expect(typeAhead(names, 3, "b")).toBe(1); // wraps
  expect(typeAhead(names, 1, "bu")).toBe(2);
  expect(typeAhead(names, 2, "bui")).toBe(3);
  expect(typeAhead(names, 2, "bu")).toBe(2); // still matching: stays
  expect(typeAhead(names, 2, "bb")).toBe(3);
  expect(typeAhead(names, 0, "z")).toBe(-1);
});

it("acts on a picked folder once, not again on what it holds", () => {
  const items = ["C:\\r\\src", "c:\\r\\SRC\\a.ts", "C:\\r\\srcx", "C:\\r\\b.md"].map((path) => ({ path }));
  expect(outermost(items, true).map((i) => i.path)).toEqual(["C:\\r\\src", "C:\\r\\srcx", "C:\\r\\b.md"]);
  expect(outermost([{ path: "/r/src" }, { path: "/r/SRC/a" }], false)).toHaveLength(2);
});
