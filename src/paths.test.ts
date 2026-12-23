import { describe, expect, it } from "vitest";
import { folderName, inRepo, isUnder, parentDir, repoPath, sameDir, sameFile } from "./paths";

it("names a folder by its last part, a drive root by its letter", () => {
  expect(folderName("C:\\dev\\rift\\")).toBe("rift");
  expect(folderName("/home/me/x")).toBe("x");
  expect(folderName("C:\\")).toBe("C:");
});

it("finds the files a deletion takes with it", () => {
  expect(isUnder("C:\\repo\\src\\a.ts", "C:\\repo\\src")).toBe(true);
  expect(isUnder("C:\\repo\\src", "C:\\repo\\src")).toBe(true);
  expect(isUnder("C:\\repo\\src2\\a.ts", "C:\\repo\\src")).toBe(false);
  expect(isUnder("C:\\repo\\src\\a.ts", "C:/repo/src/")).toBe(true);
  expect(isUnder("/home/me/a.md", "/home/me/a.md")).toBe(true);
});

it("ignores case where the file system does (Windows, macOS), not on Linux", () => {
  expect(isUnder("c:\\repo\\SRC\\a.ts", "C:\\Repo\\src", true)).toBe(true);
  expect(isUnder("/home/me/Docs/a.md", "/home/me/docs", false)).toBe(false);
  expect(isUnder("/home/me/docs/a.md", "/home/me/docs", false)).toBe(true);
});

it("knows the same folder written another way", () => {
  expect(sameDir("C:\\Dev\\rift\\", "c:/dev/Rift", true)).toBe(true);
  expect(sameDir("C:\\Dev\\rift", "C:\\Dev\\rift\\src", true)).toBe(false);
  expect(sameDir("/home/me/Docs", "/home/me/docs", false)).toBe(false);
});

it("names a file as git does in its repo", () => {
  expect(repoPath("C:\\Repo", "C:\\Repo\\src\\a.ts", true)).toBe("src/a.ts");
  expect(repoPath("C:\\Repo\\", "c:\\repo\\README.md", true)).toBe("README.md");
  expect(repoPath("/home/me/repo", "/home/me/repo/src/a b.ts", false)).toBe("src/a b.ts");
  expect(repoPath("/home/me/repo", "/home/me/other/a.ts", false)).toBeUndefined();
  expect(repoPath("/home/me/repo", "/home/me/repo", false)).toBeUndefined();
});

it("goes up one folder, never above a root", () => {
  expect(parentDir("C:\\Dev\\oozz")).toBe("C:\\Dev");
  expect(parentDir("C:\\Dev\\")).toBe("C:\\");
  expect(parentDir("C:\\")).toBe(undefined);
  expect(parentDir("/home/me")).toBe("/home");
  expect(parentDir("/home")).toBe("/");
  expect(parentDir("/")).toBe(undefined);
});

it("turns a path git names into one in the repo, with the repo's separators", () => {
  expect(inRepo("C:\\dev\\rift\\", "src/a.ts")).toBe("C:\\dev\\rift\\src\\a.ts");
  expect(inRepo("/home/me/rift", "src/a.ts")).toBe("/home/me/rift/src/a.ts");
});

describe("sameFile", () => {
  it("ignores case and separators", () => {
    expect(sameFile("C:\\Repo\\README.md", "c:/repo/readme.md")).toBe(true);
    expect(sameFile("a.md", "b.md")).toBe(false);
  });
});
