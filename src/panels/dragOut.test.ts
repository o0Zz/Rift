import { expect, it } from "vitest";
import { ownDrop } from "./dragOut";

it("knows its own drag dropped back on a terminal by the files' names", () => {
  const paths = ["C:\\repo\\a.txt", "C:\\repo\\docs"];
  expect(ownDrop(["a.txt", "docs"], paths)).toEqual(paths);
  expect(ownDrop(["docs", "a.txt"], paths)).toEqual(paths);
  // Files from another program, or only some of them: not ours.
  expect(ownDrop(["b.txt", "docs"], paths)).toBeUndefined();
  expect(ownDrop(["a.txt"], paths)).toBeUndefined();
  expect(ownDrop([], [])).toBeUndefined();
});
