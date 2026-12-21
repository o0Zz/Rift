// Files dragged from the files panel out to other programs (File Explorer, Teams...), Windows only: the shell's own
// drag (`fs_drag_out`), as copies. A drop back on one of Rift's terminals arrives as files from outside, without
// their paths: it types the paths remembered here.

import { invoke } from "@tauri-apps/api/core";
import { folderName } from "../paths";

let active = false;
let last: string[] = [];

/** Starts the drag; the mouse button must still be down (call it from `dragstart`). */
export function dragOut(paths: string[]) {
  last = paths;
  active = true;
  invoke("fs_drag_out", { paths })
    .catch((e) => alert(`Could not drag: ${e}`))
    .finally(() => (active = false));
}

/** Rift's own drag is under way: a drag of files is ours, not another program's. */
export const draggingOut = () => active;

/** The paths of Rift's last drag out when the dropped files (`names`) are those, else undefined. */
export function ownDrop(names: string[], paths = last): string[] | undefined {
  const key = (list: string[]) => [...list].sort().join("\n");
  return names.length && key(names) === key(paths.map(folderName)) ? paths : undefined;
}
