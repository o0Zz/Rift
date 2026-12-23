// File paths as text, Windows (`C:\a\b`) or Unix (`/a/b`). Pure: unit-tested in paths.test.ts.

import { IS_MAC, IS_WINDOWS } from "./platform";

/** The last part of a path: a folder's or a file's name. */
export function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path
  );
}

/** The folder part of a path, with its trailing separator ("" for a bare name). Either separator. */
export const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** Same file? Paths compare without case and with either separator (Windows). */
export function sameFile(a: string, b: string) {
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

/** `path` as git names it in the repo at `root` ("src/a.ts"); undefined when it is outside. */
export function repoPath(root: string, path: string, ignoreCase = IS_WINDOWS || IS_MAC): string | undefined {
  if (!isUnder(path, root, ignoreCase)) return undefined;
  const rel = path.replace(/\\/g, "/").slice(root.replace(/\\/g, "/").replace(/\/+$/, "").length + 1);
  return rel || undefined;
}

/** The folder holding `dir` (the files panel's ".."); undefined at a drive or file system root. */
export function parentDir(dir: string): string | undefined {
  const s = dir.replace(/[\\/]+$/, "");
  const cut = Math.max(s.lastIndexOf("\\"), s.lastIndexOf("/"));
  if (cut < 0) return undefined;
  const parent = s.slice(0, cut);
  if (parent === "") return "/";
  return /^[A-Za-z]:$/.test(parent) ? parent + "\\" : parent;
}

/**
 * `path` is `target` or inside it (a deleted folder takes its files with it). Windows and macOS file systems
 * ignore case: `C:\Repo\src` holds `c:\repo\SRC\a.ts`.
 */
export function isUnder(path: string, target: string, ignoreCase = IS_WINDOWS || IS_MAC): boolean {
  const p = normDir(path, ignoreCase);
  const t = normDir(target, ignoreCase);
  return p === t || p.startsWith(t + "/");
}

/** The same folder, whatever the separators, a trailing one or (Windows, macOS) the case. */
export const sameDir = (a: string, b: string, ignoreCase = IS_WINDOWS || IS_MAC) =>
  normDir(a, ignoreCase) === normDir(b, ignoreCase);

function normDir(path: string, ignoreCase: boolean) {
  const s = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return ignoreCase ? s.toLowerCase() : s;
}

/** Joins with the folder's own separator: `\\` for Windows paths, `/` otherwise. */
export const joinPath = (dir: string, name: string) =>
  `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${name}`;

/** A file git names (`a/b.txt`, from the repo root) as a path in `root`, with root's separators. */
export const inRepo = (root: string, file: string) => joinPath(root, root.includes("\\") ? file.replace(/\//g, "\\") : file);

/** Percent-decoded, or as it is when it does not decode (`100%.png`). */
export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
