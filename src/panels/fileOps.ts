// File actions of the files panel. Pure: unit-tested in fileOps.test.ts.

import { IS_MAC, IS_WINDOWS } from "../platform";
import { isUnder, joinPath } from "../paths";

/** Where a deleted file goes (it is never deleted for good). */
export const TRASH_NAME = IS_WINDOWS ? "Recycle Bin" : "Trash";

/** The OS's file manager, as its users call it. */
export function fileManagerName(windows = IS_WINDOWS, mac = IS_MAC): string {
  return windows ? "File Explorer" : mac ? "Finder" : "file manager";
}
export const FILE_MANAGER = fileManagerName();

/** Delete (Suppr) deletes the selected file; Cmd+Backspace too on macOS, as in Finder. */
export function isDeleteKey(e: { key: string; metaKey: boolean }, mac = IS_MAC): boolean {
  return e.key === "Delete" || (mac && e.metaKey && e.key === "Backspace");
}

/** Ctrl+C / Ctrl+V (Cmd on macOS) in the files panel: copy the selected file, paste into its folder. */
export function clipboardKey(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  mac = IS_MAC,
): "copy" | "paste" | undefined {
  if ((mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return undefined;
  const key = e.key.toLowerCase();
  return key === "c" ? "copy" : key === "v" ? "paste" : undefined;
}

export type Entry = { name: string; dir: boolean };
export type Row = Entry & { path: string; parent: string };

/**
 * The rows of the files panel, top to bottom: `root`'s entries, an open folder's entries under it. Only what is
 * listed (`listings`; a string is an error) and open (`expanded`) counts: read on a key press, never kept.
 */
export function visibleRows(root: string, listings: Map<string, Entry[] | string>, expanded: Set<string>): Row[] {
  const rows: Row[] = [];
  const walk = (dir: string) => {
    const list = listings.get(dir);
    if (!Array.isArray(list)) return;
    for (const e of list) {
      const path = joinPath(dir, e.name);
      rows.push({ ...e, path, parent: dir });
      if (e.dir && expanded.has(path)) walk(path);
    }
  };
  walk(root);
  return rows;
}

/** What a batch acts on: the picked items minus those inside another picked folder (it takes them along). */
export function outermost<T extends { path: string }>(items: T[], ignoreCase = IS_WINDOWS || IS_MAC): T[] {
  return items.filter((it) => !items.some((o) => o !== it && o.path !== it.path && isUnder(it.path, o.path, ignoreCase)));
}

/**
 * Type to select, as in File Explorer: the row whose name starts with `typed` (any case), searching down from the
 * selected one (`from`, -1 for none) and wrapping. Still matching, the selection stays; the same letter again
 * moves to the next name starting with it. -1 when no name matches.
 */
export function typeAhead(names: string[], from: number, typed: string): number {
  const t = typed.toLowerCase();
  if (!t) return -1;
  const starts = (i: number, p: string) => names[i].toLowerCase().startsWith(p);
  if (t.length > 1 && from >= 0 && starts(from, t)) return from;
  const repeated = [...t].every((c) => c === t[0]);
  const prefix = repeated ? t[0] : t;
  const first = repeated ? from + 1 : Math.max(from, 0);
  for (let i = 0; i < names.length; i++) {
    const j = (first + i) % names.length;
    if (starts(j, prefix)) return j;
  }
  return -1;
}
