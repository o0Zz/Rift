import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import { createMenu, type MenuItem } from "../ui/Menu";
import { folderName } from "../paths";
import { fileBadge } from "./fileIcons";
import { Icon } from "../ui/Icon";
import { Loaded, PanelHead } from "../ui/Panel";
import { PATH_DRAG_TYPE } from "../terminal/TermView";
import { PromptDialog } from "../ui/PromptDialog";
import { isUnder, joinPath as join, parentDir } from "../paths";
import { clickHow, rowRange } from "../ui/pick";
import { clipboardKey, FILE_MANAGER, isDeleteKey, outermost, TRASH_NAME, typeAhead, visibleRows, type Entry } from "./fileOps";
import { droppedItems, saveDropped, type Dropped, type Writer } from "./dropIn";
import { dragOut, draggingOut } from "./dragOut";
import { IS_WINDOWS } from "../platform";

type Pick = { path: string; parent: string };

export function FileIcon(p: { name: string; dir: boolean; open: boolean }) {
  if (p.dir) {
    return (
      <svg class="file-icon" viewBox="0 0 16 16" width="16" height="16">
        <path
          d={p.open ? "M1.5 4h5l1.5 1.5h6.5v1H4.5L2 13H1.5z M4.5 7h11l-2.5 6.5H2z" : "M1.5 3h5l1.5 1.5h6.5v9h-13z"}
          fill="var(--folder-icon)"
        />
      </svg>
    );
  }
  const badge = fileBadge(p.name);
  return badge ? (
    <span class="file-badge" classList={{ long: badge.label.length > 2 }} style={{ color: badge.color }}>
      {badge.label}
    </span>
  ) : (
    <svg class="file-icon" viewBox="0 0 16 16" width="16" height="16">
      <path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3" fill="none" stroke="var(--file-icon)" stroke-width="1" />
    </svg>
  );
}

/**
 * A row's name being edited, as in File Explorer: the name is selected up to its extension; Enter or a click
 * elsewhere keeps the new name (`onDone`), Escape the old one. Keys and clicks stay in the box.
 */
function RenameBox(p: { name: string; onDone(name: string): void }) {
  let done = false;
  const finish = (name: string) => {
    if (done) return;
    done = true;
    p.onDone(name.trim());
  };
  return (
    <input
      class="tree-rename"
      value={p.name}
      spellcheck={false}
      ref={(el) =>
        queueMicrotask(() => {
          el.focus();
          const dot = p.name.lastIndexOf(".");
          el.setSelectionRange(0, dot > 0 ? dot : p.name.length);
        })
      }
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") finish(p.name);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      onClick={(e) => e.stopPropagation()}
      onDblClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    />
  );
}

/**
 * File tree of the tab's repo (or folder). Each folder is listed once, when first expanded (cached until ⟳).
 * A click opens a file in the tab (`onOpenFile`), a double-click in the program its extension is associated with (`onRunFile`); a click
 * selects it: focus stays here, so Delete moves it to the trash and F2 renames it (`onDeleted` closes its documents either way). Keys as in
 * File Explorer: arrows move the selection (Right/Left open/close a folder), Enter opens, typing a name selects it.
 * Several rows as in File Explorer too: Ctrl+click (Cmd on macOS) adds or removes one, Shift+click / Shift+arrows
 * a range; Delete, Copy, Copy path and a drag onto a terminal then act on all of them.
 */
export function Explorer(props: {
  root?: string;
  refresh?: number;
  onOpenFile(path: string): void;
  /** In the external editor (right-click). */
  onEditFile(path: string): void;
  /** In the program the OS associates with it (double-click). */
  onRunFile(path: string): void;
  onDeleted(path: string): void;
  /** Its git history; only in a repo. */
  onHistory?(path: string): void;
  /** Show this folder instead (".." or "Set as root"); undefined = back to the terminal's folder. */
  onRoot(dir: string | undefined): void;
  /** The root was picked by hand: offers the way back. */
  picked?: boolean;
  /** The tab's git panel follows this folder's repo. */
  onUseForGit(dir: string): void;
  onClose(): void;
}) {
  const [listings, setListings] = createSignal(new Map<string, Entry[] | string>());
  const [expanded, setExpanded] = createSignal(new Set<string>());
  /** The selected rows, in the order picked; the last one has the focus (keys, F2, Ctrl+V). */
  const [picked, setPicked] = createSignal<Pick[]>([]);
  const selected = (): Pick | undefined => picked()[picked().length - 1];
  const pickedPaths = createMemo(() => new Set(picked().map((p) => p.path)));
  /** Where a Shift range starts: the last row clicked or moved to without Shift. */
  let anchor: string | undefined;
  // Another root: rows picked in the old one are out of sight, and Delete or a paste must not reach them.
  createEffect(on(() => props.root, () => (setPicked([]), (anchor = undefined)), { defer: true }));
  const menu = createMenu();
  let body!: HTMLDivElement;

  async function load(dir: string) {
    const result = await invoke<Entry[]>("fs_list", { dir }).catch((e) => String(e));
    setListings(new Map(listings()).set(dir, result));
  }

  createEffect(() => {
    const root = props.root;
    if (root && !listings().has(root)) load(root);
  });

  function toggle(dir: string) {
    const next = new Set(expanded());
    if (next.delete(dir)) return setExpanded(next);
    setExpanded(next.add(dir));
    if (!listings().has(dir)) load(dir);
  }

  /** Re-reads the root and open folders in place (no "…" meanwhile); closed ones are read again when opened. */
  function refresh() {
    const root = props.root;
    setListings(new Map([...listings()].filter(([dir]) => dir === root || expanded().has(dir))));
    if (root) load(root);
    for (const dir of expanded()) load(dir);
  }
  createEffect(on(() => props.refresh, refresh, { defer: true }));

  /** The selection when `path` is in it, else just that row (a right-click or drag outside the selection). */
  const batchFor = (path: string): Pick[] => (pickedPaths().has(path) ? picked() : picked().filter((p) => p.path === path));

  async function remove(items: Pick[]) {
    const top = outermost(items);
    if (!top.length) return;
    const what = top.length === 1 ? folderName(top[0].path) : `${top.length} items`;
    if (!confirm(`Move ${what} to the ${TRASH_NAME}?`)) return;
    const gone: string[] = [];
    const failed: string[] = [];
    for (const { path } of top) {
      try {
        await invoke("fs_trash", { path });
        gone.push(path);
      } catch (e) {
        failed.push(`${folderName(path)}: ${e}`);
      }
    }
    setPicked([]);
    setExpanded(new Set([...expanded()].filter((dir) => !gone.some((path) => isUnder(dir, path)))));
    for (const parent of new Set(top.map((t) => t.parent))) load(parent);
    for (const path of gone) props.onDeleted(path);
    if (failed.length) alert(`Could not delete:\n${failed.join("\n")}`);
  }

  /** Lists `dir` again, opened, and selects `path` in it. */
  async function showIn(dir: string, path: string) {
    if (dir !== props.root) setExpanded(new Set(expanded()).add(dir));
    await load(dir);
    select({ path, parent: dir });
  }

  /** Where Ctrl+V pastes: the selected folder, else the selected file's folder, else the root. */
  function pasteDir(): string | undefined {
    const sel = selected();
    if (!sel) return props.root;
    const list = listings().get(sel.parent);
    const dir = Array.isArray(list) && list.some((e) => e.dir && join(sel.parent, e.name) === sel.path);
    return dir ? sel.path : sel.parent;
  }

  /** On the OS clipboard as files: pastes here or in File Explorer / Finder. */
  const copy = (items: Pick[]) =>
    invoke("fs_copy", { paths: outermost(items).map((p) => p.path) }).catch((e) => alert(`Could not copy: ${e}`));
  const copyPaths = (items: Pick[]) => navigator.clipboard.writeText(items.map((p) => p.path).join("\n"));

  /** The clipboard's files (copied here or in the file manager), or its image as a PNG. */
  async function paste(dir: string) {
    let made: string[];
    try {
      made = await invoke<string[]>("fs_paste", { dir });
    } catch (e) {
      return alert(`Could not paste: ${e}`);
    }
    if (made.length) await showIn(dir, made[0]);
  }

  /** Files dropped from another program (File Explorer, Teams...): copied, as a paste. */
  const writer: Writer = {
    file: async (dir, file) =>
      invoke<string>("fs_drop_file", await file.arrayBuffer(), {
        headers: { dir: encodeURIComponent(dir), name: encodeURIComponent(file.name) },
      }),
    dir: (dir, name) => invoke<string>("fs_drop_dir", { dir, name }),
  };
  async function dropIn(items: Dropped[], dir: string) {
    const { made, failed } = await saveDropped(items, dir, writer);
    if (made.length) await showIn(dir, made[0]);
    if (failed.length) alert(`Could not copy:\n${failed.join("\n")}`);
  }
  /** The folder a drop lands in, lit while dragging: the folder under the mouse, a file's folder, else the root. */
  const [dropOn, setDropOn] = createSignal<string>();
  const dropTarget = (e: DragEvent) => (e.target as Element).closest<HTMLElement>("[data-drop]")?.dataset.drop ?? props.root;
  /** Files from another program: Rift's own drag out (`draggingOut`) is not dropped back here. */
  const draggingFiles = (e: DragEvent) => !draggingOut() && !!e.dataTransfer?.types.includes("Files");

  const [naming, setNaming] = createSignal<string>();
  async function makeDir(parent: string, name: string) {
    setNaming(undefined);
    try {
      await showIn(parent, await invoke<string>("fs_mkdir", { parent, name }));
    } catch (e) {
      alert(`Could not create ${name}: ${e}`);
    }
    body.focus({ preventScroll: true });
  }

  /** The row being renamed: its name becomes a text box (Enter or leaving it renames, Escape cancels). */
  const [renaming, setRenaming] = createSignal<string>();

  /** An empty "New file" (numbered if taken), its name then edited in place. */
  async function newFile(dir: string) {
    try {
      const path = await writer.file(dir, new File([], "New file"));
      await showIn(dir, path);
      setRenaming(path);
    } catch (e) {
      alert(`Could not create a file: ${e}`);
    }
  }
  async function rename(path: string, parent: string, name: string) {
    setRenaming(undefined);
    if (!name || name === folderName(path)) return body.focus({ preventScroll: true });
    try {
      const to = await invoke<string>("fs_rename", { path, name });
      setExpanded(new Set([...expanded()].filter((dir) => !isUnder(dir, path))));
      props.onDeleted(path);
      await showIn(parent, to);
    } catch (e) {
      alert(`Could not rename ${folderName(path)}: ${e}`);
    }
    body.focus({ preventScroll: true });
  }

  const folderItems = (dir: string): MenuItem[] => [
    { label: "Paste", icon: "paste", run: () => paste(dir) },
    { label: "New file", icon: "newFile", run: () => newFile(dir) },
    { label: "New folder…", icon: "newFolder", run: () => setNaming(dir) },
  ];

  // Type to select: letters typed within a second of each other make one name.
  let typed = "";
  let typedAt = 0;

  function select(row: Pick) {
    setPicked([{ path: row.path, parent: row.parent }]);
    anchor = row.path;
    reveal(row.path);
  }
  const reveal = (path: string) => body.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" });

  /** Shift+click / Shift+arrow: the rows from the anchor to `path`. */
  function selectRange(path: string) {
    const root = props.root;
    if (!root) return;
    const range = rowRange(visibleRows(root, listings(), expanded()), anchor, path);
    setPicked(range.map((r) => ({ path: r.path, parent: r.parent })));
    anchor ??= path;
    reveal(path);
  }

  /** Ctrl+click (Cmd on macOS): adds the row, or takes it out. */
  function toggleRow(row: Pick) {
    anchor = row.path;
    if (pickedPaths().has(row.path)) setPicked(picked().filter((p) => p.path !== row.path));
    else setPicked([...picked(), row]);
  }


  function onKey(e: KeyboardEvent) {
    const sel = selected();
    if (sel && isDeleteKey(e)) {
      e.preventDefault();
      return remove(picked());
    }
    if (sel && e.key === "F2" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      return setRenaming(sel.path);
    }
    const clip = clipboardKey(e);
    if (clip) {
      e.preventDefault();
      if (clip === "copy") return sel && copy(picked());
      const dir = pasteDir();
      return dir && paste(dir);
    }
    const root = props.root;
    if (!root || e.ctrlKey || e.altKey || e.metaKey) return;
    const rows = visibleRows(root, listings(), expanded());
    const i = rows.findIndex((r) => r.path === sel?.path);
    const row = rows[i];
    const go = (j: number) => {
      const to = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (!to) return;
      if (e.shiftKey && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) selectRange(to.path);
      else select(to);
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? 0 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(rows.length - 1);
    else if (e.key === "ArrowRight" && row?.dir) {
      if (!expanded().has(row.path)) toggle(row.path);
      else if (rows[i + 1]?.parent === row.path) go(i + 1);
    } else if (e.key === "ArrowLeft" && row) {
      if (row.dir && expanded().has(row.path)) toggle(row.path);
      else if (rows.some((r) => r.path === row.parent)) go(rows.findIndex((r) => r.path === row.parent));
    } else if (e.key === "Enter" && row) {
      if (row.dir) toggle(row.path);
      else {
        props.onOpenFile(row.path);
        body.focus({ preventScroll: true });
      }
    } else if (e.key.length === 1 && (e.key !== " " || typed)) {
      typed = e.timeStamp - typedAt < 1000 ? typed + e.key : e.key;
      typedAt = e.timeStamp;
      const j = typeAhead(rows.map((r) => r.name), i, typed);
      if (j >= 0) go(j);
    } else return;
    e.preventDefault();
  }

  /** Opening a folder (`fs_open`) shows it in the OS's file manager. */
  const openInFileManager = (dir: string): MenuItem => ({
    label: `Open in ${FILE_MANAGER}`,
    icon: "external",
    run: () => invoke("fs_open", { path: dir }),
  });

  /** `code <dir>`: VS Code brings forward the window that already has this folder open, else opens one. */
  const openInVsCode = (dir: string): MenuItem => ({
    label: "Open in VS Code",
    icon: "external",
    run: () =>
      invoke("editor_open", { editor: "code", path: dir, cwd: dir }).catch((e) =>
        alert(`Could not start VS Code (is \`code\` on PATH?): ${e}`),
      ),
  });

  /** The tab's git (panel, branch, stats) follows this folder's repo instead of the terminal's. */
  const setGitRoot = (dir: string): MenuItem => ({ label: "Set as git root", icon: "branch", run: () => props.onUseForGit(dir) });

  function fileMenu(e: MouseEvent, path: string, parent: string, dir: boolean) {
    if (pickedPaths().has(path) && picked().length > 1) {
      const items = picked();
      return menu.open(e, [
        { label: `Copy ${items.length} items`, icon: "copy", run: () => copy(items) },
        { label: "Copy paths", icon: "copy", run: () => copyPaths(items) },
        "separator",
        { label: `Delete ${items.length} items (move to ${TRASH_NAME})`, icon: "trash", run: () => remove(items) },
      ]);
    }
    select({ path, parent });
    menu.open(e, [
      ...(dir
        ? [
            openInFileManager(path),
            openInVsCode(path),
            ...folderItems(path),
            { label: "Set as root", icon: "folder", run: () => props.onRoot(path) } as const,
            setGitRoot(path),
          ]
        : [
            { label: "Open", icon: "file", run: () => props.onOpenFile(path) },
            { label: "Open in external editor", icon: "edit", run: () => props.onEditFile(path) },
            { label: "Open with default app", icon: "external", run: () => invoke("fs_open", { path }) },
            ...(props.onHistory ? [{ label: "Show history", icon: "history", run: () => props.onHistory!(path) } as const] : []),
          ] satisfies MenuItem[]),
      { label: `Reveal in ${FILE_MANAGER}`, icon: "folder", run: () => invoke("fs_reveal", { path }) },
      { label: "Rename… (F2)", icon: "edit", run: () => setRenaming(path) },
      { label: "Copy", icon: "copy", run: () => copy([{ path, parent }]) },
      ...(dir ? [] : [{ label: "Paste", icon: "paste", run: () => paste(parent) } as const]),
      { label: "Copy path", icon: "copy", run: () => navigator.clipboard.writeText(path) },
      "separator",
      { label: `Delete (move to ${TRASH_NAME})`, icon: "trash", run: () => remove([{ path, parent }]) },
    ]);
  }

  function Folder(p: { dir: string; depth: number }) {
    const entries = () => listings().get(p.dir);
    return (
      <Loaded value={entries()} fallback={<div class="tree-note" style={{ "padding-left": `${p.depth * 12 + 22}px` }}>…</div>}>
        {(list) => (
          <For each={list()}>
            {(entry) => {
              const path = join(p.dir, entry.name);
              const open = () => expanded().has(path);
              return (
                <>
                  <div
                    class="tree-row"
                    classList={{ selected: pickedPaths().has(path), "drop-target": entry.dir && dropOn() === path }}
                    style={{ "padding-left": `${p.depth * 12 + 8}px` }}
                    title={path}
                    draggable={renaming() !== path}
                    onDragStart={(e) => {
                      // Windows: the shell's own drag, out to other programs and onto Rift's terminals.
                      if (IS_WINDOWS) {
                        e.preventDefault();
                        const batch = outermost(batchFor(path));
                        return dragOut(batch.length ? batch.map((p) => p.path) : [path]);
                      }
                      const paths = batchFor(path).map((p) => p.path).join("\n") || path;
                      e.dataTransfer!.setData(PATH_DRAG_TYPE, paths);
                      e.dataTransfer!.setData("text/plain", paths);
                      e.dataTransfer!.effectAllowed = "copy";
                    }}
                    data-path={path}
                    data-drop={entry.dir ? path : p.dir}
                    onClick={(e) => {
                      const how = clickHow(e);
                      if (how === "range") selectRange(path);
                      else if (how === "toggle") toggleRow({ path, parent: p.dir });
                      else {
                        select({ path, parent: p.dir });
                        if (entry.dir) toggle(path);
                        else props.onOpenFile(path);
                      }
                      body.focus({ preventScroll: true });
                    }}
                    onDblClick={() => !entry.dir && props.onRunFile(path)}
                    onContextMenu={(e) => fileMenu(e, path, p.dir, entry.dir)}
                  >
                    <span class="tree-chev">{entry.dir && <Icon name={open() ? "down" : "right"} size={12} />}</span>
                    <FileIcon name={entry.name} dir={entry.dir} open={open()} />
                    <Show when={renaming() === path} fallback={<span classList={{ "tree-dir": entry.dir }}>{entry.name}</span>}>
                      <RenameBox name={entry.name} onDone={(name) => rename(path, p.dir, name)} />
                    </Show>
                  </div>
                  <Show when={entry.dir && open()}>
                    <Folder dir={path} depth={p.depth + 1} />
                  </Show>
                </>
              );
            }}
          </For>
        )}
      </Loaded>
    );
  }

  return (
    <aside class="panel explorer" data-zoom="files" onContextMenu={(e) => e.preventDefault()}>
      <PanelHead
        title={props.root ? folderName(props.root) : "Files"}
        tip={props.root}
        closeTip="Close (Ctrl+Shift+E)"
        onClose={() => props.onClose()}
      >
        <Show when={props.picked}>
          <button class="icon-btn" title="Back to the terminal's folder" onClick={() => props.onRoot(undefined)}>
            <Icon name="terminal" />
          </button>
        </Show>
        <Show when={props.root}>
          {(root) => (
            <button class="icon-btn" title="New folder" onClick={() => setNaming(root())}>
              <Icon name="newFolder" />
            </button>
          )}
        </Show>
        <button class="icon-btn" title="Refresh" onClick={refresh}>
          <Icon name="refresh" />
        </button>
      </PanelHead>
      <div
        class="panel-body"
        classList={{ "drop-target": !!dropOn() && dropOn() === props.root }}
        ref={body}
        tabIndex={-1}
        // A click on empty space unselects, as in File Explorer: Ctrl+V then pastes into the root.
        onClick={(e) => {
          if ((e.target as Element).closest(".tree-row")) return;
          setPicked([]);
          anchor = undefined;
        }}
        onContextMenu={(e) => {
          const root = props.root;
          if (root && !(e.target as Element).closest(".tree-row")) menu.open(e, [openInFileManager(root), openInVsCode(root), ...folderItems(root), setGitRoot(root)]);
        }}
        onKeyDown={onKey}
        onDragOver={(e) => {
          const dir = draggingFiles(e) && dropTarget(e);
          if (!dir) return;
          e.preventDefault();
          e.dataTransfer!.dropEffect = "copy";
          setDropOn(dir);
        }}
        onDragLeave={(e) => !body.contains(e.relatedTarget as Node) && setDropOn(undefined)}
        onDrop={(e) => {
          const dir = draggingFiles(e) && dropTarget(e);
          setDropOn(undefined);
          if (!dir) return;
          e.preventDefault();
          dropIn(droppedItems(e.dataTransfer!), dir);
        }}
      >
        <Show when={props.root} fallback={<div class="tree-note">No folder</div>}>
          {(root) => (
            <>
              <Show when={parentDir(root())}>
                {(up) => (
                  <div class="tree-row" style={{ "padding-left": "8px" }} title={`${up()} (double-click)`} onDblClick={() => props.onRoot(up())}>
                    <span class="tree-chev">
                      <Icon name="up" size={12} />
                    </span>
                    <span class="tree-dir">..</span>
                  </div>
                )}
              </Show>
              <Folder dir={root()} depth={0} />
            </>
          )}
        </Show>
      </div>
      <Show when={naming()}>
        {(parent) => (
          <Portal>
            <PromptDialog
              title="New folder"
              placeholder="Folder name"
              hint={`In ${parent()}`}
              confirm="Create"
              onSubmit={(name) => makeDir(parent(), name)}
              onCancel={() => {
                setNaming(undefined);
                body.focus({ preventScroll: true });
              }}
            />
          </Portal>
        )}
      </Show>
      <menu.Menu />
    </aside>
  );
}
