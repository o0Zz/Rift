import { describe, expect, it } from "vitest";
import { folderUnder, hitCount, segments } from "./searchHits";

describe("search hits", () => {
  it("cuts a line into plain and matched parts", () => {
    expect(segments("let needle = needle;", [[4, 10], [13, 19]])).toEqual([
      { text: "let ", hit: false },
      { text: "needle", hit: true },
      { text: " = ", hit: false },
      { text: "needle", hit: true },
      { text: ";", hit: false },
    ]);
    expect(segments("needle", [[0, 6]])).toEqual([{ text: "needle", hit: true }]);
    expect(segments("plain", [])).toEqual([{ text: "plain", hit: false }]);
  });

  it("names a file's folder under the searched root", () => {
    expect(folderUnder("C:\\repo", "C:\\repo\\src\\deep\\a.ts")).toBe("src/deep");
    expect(folderUnder("C:\\repo", "C:\\repo\\a.ts")).toBe("");
    expect(folderUnder("/home/me/repo", "/home/me/repo/src/a.ts")).toBe("src");
  });

  it("counts the matching lines", () => {
    const hit = { line: 1, text: "x", ranges: [] as [number, number][], col: 0, len: 1 };
    expect(hitCount({ files: [{ path: "a", hits: [hit, hit] }, { path: "b", hits: [hit] }], truncated: false })).toBe(3);
  });
});
