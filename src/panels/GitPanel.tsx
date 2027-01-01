import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import {
  changeOf,
  commitFiles as files,
  commitLines,
  commitRange,
  discardQuestion,
  fetchDue,
  inRange,
  keepChecked,
  pickCommits,
  stepTo,
  type Change,
} from "./gitOps";
import { diffLineClass } from "./diff";
import { CommitInfo, CommitRows, type Commit } from "./GitHistory";
import { inRepo } from "../paths";
import { clickHow, clickPick } from "../ui/pick";
import { clipboardKey, isDeleteKey, TRASH_NAME } from "./fileOps";
import { folderName } from "../paths";
import { Icon } from "../ui/Icon";
import { createMenu } from "../ui/Menu";
import { Loaded, PanelHead } from "../ui/Panel";
import { plural } from "../ui/plural";
import { PromptDialog } from "../ui/PromptDialog";
import { Resizer } from "../ui/Resizer";

type Branch = { name: string; current: boolean; remote: boolean };
/** An open pull request of the shown branch (`git_pull_request`). */
type PullRequest = { number: number; url: string; draft: boolean };
type Busy = "commit" | "generate" | "push" | "pull" | "branch" | "discard";

/** Last background fetch per repo, for the whole app (the panel is built again each time it is shown). */
const fetched = new Map<string, number>();
/** Pull requests found per repo + branch (null = none) and when each was last asked for, kept the same way. */
const prs = new Map<string, PullRequest | null>();
const prAsked = new Map<string, number>();

/**
 * Branch (switch / create), pull and push, changed files with their diff and commit of the checked files;
 * History: the last commits; a click shows one commit's author, message and changes, Shift+click those of a
 * range of commits. Right-click a file: its own history (renames followed) until the filter is cleared; a changed
 * file (not deleted): double-click or "Open" opens it in the tab.
 * Not live: loads when shown, when the shown repo changes, after an action, on ⟳, or when `refresh` changes
 * (an agent in its repo finished, or a command did in a terminal there). Never on a timer or a watcher.
 * Showing a repo, ⟳ and the branch menu also fetch in the background (at most every 5 min per repo, ⟳ always),
 * so Pull shows how many commits the remote has.
 */
export function GitPanel(props: {
  root?: string;
  branch?: string;
  /** Folder the tab's git follows instead of its terminal's ("Set as git root"); `onUnpin` goes back. */
  pinned?: string;
  onUnpin(): void;
  /** Commits the upstream has that we do not (badge on Pull). */
  behind?: number;
  refresh?: number;
  /** ⟳: re-reads the tab's repo and branch (a `git init` or a checkout by an agent brings no prompt). */
  onRecheck(): void;
  /** Asked from the files panel: History of this file (path from the repo root). A new object each time. */
  showHistory?: { file: string };
  /** That request was taken: the panel, built again each time it is shown, must not find it again. */
  onHistoryShown(): void;
  /** Pull with `--rebase --autostash` (setting), else the user's git config. */
  pullRebase: boolean;
  /** The agent Generate sends the diff to (the first one used on this machine). */
  agent?: string;
  onClose(): void;
  /** Opens a changed file in the tab (double-click or "Open"). */
  onOpenFile(path: string): void;
  /** Branch, commits or upstream changed: the tabs of this repo re-read their branch and stats. */
  onHeadChanged?(): void;
}) {
  const [view, setView] = createSignal<"changes" | "history">("changes");
  // Heights of the commit list, its message and the file list, once dragged (until then CSS sizes them).
  const [logHeight, setLogHeight] = createSignal<number>();
  const [infoHeight, setInfoHeight] = createSignal<number>();
  const [filesHeight, setFilesHeight] = createSignal<number>();
  const sized = (h: number | undefined) => (h === undefined ? {} : { height: `${h}px`, "max-height": "none" });
  const handle = (set: (h: number) => void) => <Resizer edge="bottom" min={40} max={window.innerHeight * 0.7} onResize={set} />;
  // A reload that finds the same list draws nothing again (an agent's tools reload the panel while it is read).
  const same = { equals: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) };
  const [changes, setChanges] = createSignal<Change[] | string | undefined>(undefined, same);
  const [checked, setChecked] = createSignal(new Set<string>());
  const [selected, setSelected] = createSignal<Change>();
  /** Changed files picked for a batch (Ctrl/Shift+click), as in File Explorer; apart from the commit checks. */
  const [rows, setRows] = createSignal<Change[]>([]);
  const rowPaths = createMemo(() => new Set(rows().map((r) => r.path)));
  /** Where a Shift range starts: the last file clicked without Shift. */
  let anchor: string | undefined;
  const [diff, setDiff] = createSignal<string>();
  const [message, setMessage] = createSignal("");
  const [busy, setBusy] = createSignal<Busy>();
  const [note, setNote] = createSignal<{ text: string; error?: boolean }>();
  const [commits, setCommits] = createSignal<Commit[] | string | undefined>(undefined, same);
  const [picks, setPicks] = createSignal<string[]>([]);
  const [commitChanges, setCommitChanges] = createSignal<Change[] | string>();
  const [naming, setNaming] = createSignal(false);
  /** History of this file only (path from the repo root); undefined = the whole repo. */
  const [historyFile, setHistoryFile] = createSignal<string>();
  const menu = createMenu();
  // One counter per kind of request: an answer for a state already left is dropped, and a click on a file
  // never drops the list being reloaded.
  let statusRequest = 0;
  let diffRequest = 0;
  let logRequest = 0;
  let filesRequest = 0;

  const list = () => (Array.isArray(changes()) ? (changes() as Change[]) : []);
  const picked = () => list().filter((c) => checked().has(c.path));
  // Read by every commit row (its highlight): mapped once per log, not once per row.
  const order = createMemo(() => {
    const log = commits();
    return Array.isArray(log) ? log.map((c) => c.hash) : [];
  });
  const range = () => commitRange(order(), picks());
  const short = (hash?: string) => hash?.slice(0, 7);
  /** The commit whose details show: one picked, not a range. */
  const picked1 = () => {
    const r = range();
    const log = commits();
    return r && !r.from && Array.isArray(log) ? log.find((c) => c.hash === r.to) : undefined;
  };
  const clearDiff = () => {
    diffRequest++;
    setSelected(undefined);
    setDiff(undefined);
  };

  /** `keep`: same repo, newer state. The list, checks and open diff stay put instead of starting over. */
  async function load(root: string, keep = false) {
    const id = ++statusRequest;
    const before = list();
    if (!keep) {
      setChanges(undefined);
      clearDiff();
    }
    const result = await invoke<Change[]>("git_status", { root }).catch((e) => String(e));
    if (id !== statusRequest) return;
    setChanges(result);
    const now = Array.isArray(result) ? result : [];
    setChecked(keep ? keepChecked(checked(), before, now) : keepChecked(new Set(), [], now));
    setRows(keep ? now.filter((c) => rowPaths().has(c.path)) : []);
    if (!keep || view() !== "changes") return;
    // The file shown now: one clicked while git answered stays.
    const still = now.find((c) => c.path === selected()?.path);
    if (still) show(still, true);
    else clearDiff();
  }

  /** `keep`: in place, the picked commits and their files stay. */
  async function loadLog(root: string, keep = false) {
    const id = ++logRequest;
    if (!keep) {
      filesRequest++;
      setCommits(undefined);
      setPicks([]);
      setCommitChanges(undefined);
    }
    const result = await invoke<Commit[]>("git_log", { root, file: historyFile() }).catch((e) => String(e));
    if (id === logRequest) setCommits(result);
  }

  /** History of one file, or of the whole repo again (`undefined`). */
  function historyOf(file?: string) {
    setHistoryFile(file);
    setView("history");
    clearDiff();
    if (props.root) loadLog(props.root);
  }

  /** `keep`: a reload in place (see `load`). */
  function reload(keep = false) {
    const root = props.root;
    if (!root) return;
    load(root, keep);
    if (view() === "history") loadLog(root, keep);
  }

  /** Updates the remote-tracking branches; then this repo's tabs re-read their stats (behind). Errors stay quiet. */
  async function fetchRemote(root: string, force = false) {
    if (!fetchDue(fetched, root, Date.now(), force)) return;
    const ok = await invoke("git_fetch", { root }).then(() => true, () => false);
    if (ok && root === props.root) props.onHeadChanged?.();
  }

  /**
   * The branch's open pull request, asked of the host's CLI (`gh` / `az`, ~0.6-3 s, in the background) when the panel
   * shows another repo or branch, at most every 5 min each, and on ⟳. Answers kept per repo + branch (null = none).
   */
  const [pr, setPr] = createSignal<PullRequest>();
  async function lookForPr(force = false) {
    const { root, branch } = props;
    if (!root || !branch) return setPr(undefined);
    const key = `${root}|${branch}`;
    setPr(prs.get(key) ?? undefined);
    if (!fetchDue(prAsked, key, Date.now(), force)) return;
    const found = await invoke<PullRequest | null>("git_pull_request", { root, branch }).catch(() => null);
    prs.set(key, found);
    if (props.root === root && props.branch === branch) setPr(found ?? undefined);
  }
  createEffect(on(() => [props.root, props.branch], () => lookForPr()));

  /** After a commit, pull, discard or branch change: this panel and the repo's tabs show the new state. */
  function headMoved() {
    reload();
    props.onHeadChanged?.();
  }

  /** The diff of a changed file, or of a file of the picked commit(s). */
  /** `keep`: the diff shown stays until the new one is read (the same text draws nothing again). */
  async function show(change: Change, keep = false) {
    const id = ++diffRequest;
    setSelected(change);
    if (!keep) setDiff(undefined);
    const r = range();
    const text = await (view() === "history" && r
      ? invoke<string>("git_commit_diff", { root: props.root, from: r.from, to: r.to, path: change.path })
      : invoke<string>("git_diff", { root: props.root, path: change.path, untracked: change.status === "?" })
    ).catch((e) => String(e));
    if (id === diffRequest) setDiff(text);
  }

  async function pick(hash: string, shift: boolean) {
    setPicks(pickCommits(picks(), hash, shift));
    clearDiff();
    const r = range();
    setCommitChanges(undefined);
    const id = ++filesRequest;
    if (!r) return;
    const result = await invoke<Change[]>("git_commit_files", { root: props.root, from: r.from, to: r.to }).catch(
      (e) => String(e),
    );
    if (id !== filesRequest) return;
    setCommitChanges(result);
    // In a file's history, its diff in that commit is what one came for.
    const file = historyFile();
    const own = file && Array.isArray(result) ? changeOf(result, file) : undefined;
    if (own) show(own);
  }

  function setMode(next: "changes" | "history") {
    if (view() === next) return;
    setView(next);
    clearDiff();
    if (next === "history" && props.root) loadLog(props.root);
  }

  function toggle(path: string) {
    const next = new Set(checked());
    if (!next.delete(path)) next.add(path);
    setChecked(next);
  }

  const allChecked = () => list().length > 0 && picked().length === list().length;
  const toggleAll = () => setChecked(new Set(allChecked() ? [] : list().map((c) => c.path)));

  /** Runs one git action with its busy state; its answer (or error) shows under the header. */
  async function act(kind: Busy, run: () => Promise<string | void>) {
    setBusy(kind);
    setNote(undefined);
    try {
      const text = await run();
      if (text) setNote({ text });
      return true;
    } catch (e) {
      setNote({ text: String(e), error: true });
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  const generate = () =>
    act("generate", async () => {
      // Up to two minutes: the panel may show another repo by then, whose message is not this one.
      const root = props.root;
      const text = await invoke<string>("commit_message", { root, files: files(picked()) });
      if (props.root === root) setMessage(text);
    });

  async function commit(andPush = false) {
    if (!canCommit()) return;
    const root = props.root; // the panel may show another repo once the commit (its hooks) is done
    const done = await act("commit", async () => {
      const summary = await invoke<string>("git_commit", { root, files: files(picked()), message: message() });
      setMessage("");
      return summary;
    });
    if (!done) return;
    headMoved();
    if (andPush) push(root);
  }

  async function push(root = props.root) {
    if (await act("push", () => invoke<string>("git_push", { root }))) props.onHeadChanged?.();
  }

  async function pull() {
    // Even a failed pull changes the repo: a conflict leaves a merge in progress and files to resolve.
    await act("pull", () => invoke<string>("git_pull", { root: props.root, rebase: props.pullRebase }));
    headMoved();
  }

  /** Back to HEAD: the checked files, or the one right-clicked. Asks first (tracked changes cannot be undone). */
  async function discard(changes: Change[]) {
    if (busy() || !changes.length || !confirm(discardQuestion(changes, TRASH_NAME))) return;
    await act("discard", () => invoke<void>("git_discard", { root: props.root, files: files(changes) }));
    // Even a partial failure changed some files.
    headMoved();
  }

  /** A pending change's file as it is now, in the tab (as from the files panel); a deleted one has none. */
  const canOpen = (change: Change, pending?: boolean) => !!pending && !!props.root && change.status !== "D";
  const openFile = (change: Change) => props.root && props.onOpenFile(inRepo(props.root, change.path));

  /** The picked changed files, in list order. */
  const batch = () => list().filter((c) => rowPaths().has(c.path));

  /** A click on a file's name: its diff; a pending one is also picked (Ctrl adds, Shift a range). */
  function clickFile(e: MouseEvent, change: Change, pending?: boolean) {
    if (pending) {
      const how = clickHow(e);
      setRows(clickPick(list(), rows(), anchor, change.path, how));
      if (how !== "range" || !anchor) anchor = change.path;
    }
    show(change);
  }

  /** Up / Down in a list that has the focus (after a click): `step` shows the row above or below, kept in view. */
  function arrows(e: KeyboardEvent, step: (down: boolean) => void) {
    const box = e.currentTarget as HTMLElement;
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.target !== box || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    step(e.key === "ArrowDown");
    box.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }

  /** The file above or below the shown one, with its diff; a pending one is picked as by a click. */
  function stepFile(items: Change[], down: boolean, pending?: boolean) {
    const to = stepTo(items, items.findIndex((c) => c.path === selected()?.path), down);
    if (!to) return;
    if (pending) {
      setRows([to]);
      anchor = to.path;
    }
    show(to);
  }

  /** The commit above or below the last picked one; with Shift, the range up to it. */
  function stepCommit(down: boolean, shift: boolean) {
    const log = commits();
    if (!Array.isArray(log)) return;
    const to = stepTo(log, log.findIndex((c) => c.hash === picks()[picks().length - 1]), down);
    if (to) pick(to.hash, shift);
  }

  /** `pending`: a change not committed yet, which can also be discarded or opened. */
  function fileMenu(e: MouseEvent, change: Change, pending?: boolean) {
    const items = batch();
    if (pending && rowPaths().has(change.path) && items.length > 1) {
      const label = items.every((c) => c.status === "?")
        ? `Delete ${items.length} files (move to ${TRASH_NAME})`
        : `Discard changes to ${items.length} files…`;
      return menu.open(e, [{ label, run: () => discard(items) }]);
    }
    if (pending) {
      setRows([change]);
      anchor = change.path;
    }
    menu.open(e, [
      ...(canOpen(change, pending) ? [{ label: "Open", run: () => openFile(change) }] : []),
      { label: "Show history of this file", run: () => historyOf(change.path) },
      ...(pending
        ? [{ label: change.status === "?" ? `Delete (move to ${TRASH_NAME})` : "Discard changes…", run: () => discard([change]) }]
        : []),
    ]);
  }

  async function changeBranch(command: "git_switch" | "git_track" | "git_create_branch", branch: string) {
    setNaming(false);
    if (!(await act("branch", () => invoke<void>(command, { root: props.root, branch })))) return;
    setNote({ text: `On branch ${command === "git_track" ? branch.slice(branch.indexOf("/") + 1) : branch}` });
    headMoved();
  }

  async function branchMenu(e: MouseEvent) {
    if (props.root) fetchRemote(props.root);
    const branches = await invoke<Branch[]>("git_branches", { root: props.root }).catch((err) => {
      setNote({ text: String(err), error: true });
      return [] as Branch[];
    });
    // Remote branches not checked out here: a click creates the local branch tracking it.
    const remote = branches.filter((b) => b.remote).slice(0, 20);
    // The click's position is still readable after the await.
    menu.open(e, [
      { label: "New branch…", run: () => setNaming(true) },
      "separator",
      // Most recent first; a long list would not fit on screen.
      ...branches
        .filter((b) => !b.remote)
        .slice(0, 20)
        .map((b) => ({
          label: b.current ? `${b.name} (current)` : b.name,
          run: () => !b.current && changeBranch("git_switch", b.name),
        })),
      ...(remote.length ? ["separator" as const] : []),
      ...remote.map((b) => ({ label: b.name, run: () => changeBranch("git_track", b.name) })),
    ]);
  }

  const canCommit = () => !busy() && picked().length > 0 && message().trim() !== "";

  // Tracks the root only: load() reads the list it replaces, which must not loop back here.
  createEffect(
    on(
      () => props.root,
      (root) => {
        setNote(undefined);
        setHistoryFile(undefined); // a path of the previous repo
        reload();
        if (root) fetchRemote(root);
      },
    ),
  );
  createEffect(on(() => props.refresh, () => reload(true), { defer: true }));
  // Not deferred: the panel may have just been shown for it. After the root effect, which clears the filter.
  // Taken once: the panel is built again each time it is shown.
  createEffect(on(() => props.showHistory, (ask) => ask && (props.onHistoryShown(), historyOf(ask.file))));

  const FileRow = (p: { change: Change; check?: boolean }) => (
    <div
      class="git-file"
      classList={{ active: p.check ? rowPaths().has(p.change.path) : selected()?.path === p.change.path }}
      title={p.change.path}
      onContextMenu={(e) => fileMenu(e, p.change, p.check)}
    >
      <Show when={p.check}>
        <input type="checkbox" checked={checked().has(p.change.path)} onChange={() => toggle(p.change.path)} />
      </Show>
      <span class={`git-status s-${p.change.status === "?" ? "u" : p.change.status}`}>
        {p.change.status === "?" ? "U" : p.change.status}
      </span>
      <span class="git-lines">
        <Show when={p.change.lines}>
          {(l) => (
            <>
              <span class="stat-add">+{l().added}</span> <span class="stat-del">−{l().deleted}</span>
            </>
          )}
        </Show>
      </span>
      <span
        class="git-path"
        // Shift+click would also select the page's text.
        onMouseDown={(e) => e.shiftKey && e.preventDefault()}
        onClick={(e) => clickFile(e, p.change, p.check)}
        onDblClick={() => canOpen(p.change, p.check) && openFile(p.change)}
      >
        <bdo dir="ltr">{p.change.path}</bdo>
      </span>
    </div>
  );

  return (
    <aside class="panel git" data-zoom="git">
      <PanelHead
        title={
          <Show when={props.branch} fallback="Git">
            <button class="branch branch-btn" title="Switch or create a branch" disabled={!!busy()} onClick={branchMenu}>
              <Icon name="branch" size={14} /> {props.branch} <Icon name="down" size={12} />
            </button>
          </Show>
        }
        closeTip="Close (Ctrl+Shift+G)"
        onClose={() => props.onClose()}
      >
        <Show when={pr()}>
          {(p) => (
            <button
              class="branch-btn pr-chip"
              title={`${p().draft ? "Draft pull request" : "Pull request"} open for this branch: ${p().url}`}
              onClick={() => invoke("open_url", { url: p().url })}
            >
              <Icon name="pr" size={14} /> #{p().number}
              {p().draft ? " draft" : ""}
            </button>
          )}
        </Show>
        <Show when={props.pinned}>
          {(dir) => (
            <button class="branch-btn git-pin" title={`Pinned to ${dir()}. Click to follow the terminal's folder again.`} onClick={() => props.onUnpin()}>
              <Icon name="folder" size={14} /> {folderName(dir())} <Icon name="close" size={10} />
            </button>
          )}
        </Show>
        <Show when={props.root}>
          <button
            class="icon-btn pull-btn"
            title={props.behind ? `Pull (${plural(props.behind, "commit")} behind)` : "Pull"}
            disabled={!!busy()}
            onClick={pull}
          >
            <Icon name="pull" />
            <Show when={props.behind}>
              <span class="pull-badge">{props.behind! > 99 ? "99+" : props.behind}</span>
            </Show>
          </button>
          <button class="icon-btn" title="Push" disabled={!!busy()} onClick={() => push()}>
            <Icon name="push" />
          </button>
        </Show>
        <button
          class="icon-btn"
          title="Refresh (and fetch)"
          onClick={() => {
            props.onRecheck();
            reload();
            if (props.root) fetchRemote(props.root, true);
            lookForPr(true);
          }}
        >
          <Icon name="refresh" />
        </button>
      </PanelHead>
      <Show when={props.root} fallback={<div class="tree-note">Not a git repository</div>}>
        <div class="git-views">
          <div class="segmented">
            <button classList={{ on: view() === "changes" }} onClick={() => setMode("changes")}>
              Changes
            </button>
            <button classList={{ on: view() === "history" }} onClick={() => setMode("history")}>
              History
            </button>
          </div>
          <Show when={busy() === "push" || busy() === "pull" || busy() === "branch"}>
            <span class="git-busy">{busy() === "push" ? "Pushing…" : busy() === "pull" ? "Pulling…" : "Switching…"}</span>
          </Show>
        </div>
        <Show when={note()}>
          {(n) => <div class="commit-note git-note" classList={{ error: n().error }}>{n().text}</div>}
        </Show>
        <Show
          when={view() === "history"}
          fallback={
            <>
            <div
              class="git-files"
              style={sized(filesHeight())}
              tabIndex={-1}
              onKeyDown={(e) => {
                arrows(e, (down) => stepFile(list(), down, true));
                // Delete on the picked files, as in File Explorer; not from a checkbox.
                const items = batch();
                if (e.target !== e.currentTarget || !items.length || !isDeleteKey(e)) return;
                e.preventDefault();
                discard(items);
              }}
            >
              <Loaded value={changes()}>
                {() => (
                  <Show when={list().length} fallback={<div class="tree-note">No changes</div>}>
                    <label class="git-file all">
                      <input type="checkbox" checked={allChecked()} onChange={toggleAll} />
                      <span>
                        {picked().length} of {list().length} files selected
                      </span>
                      <button
                        class="icon-btn git-discard"
                        title="Discard the changes to the selected files"
                        disabled={!!busy() || picked().length === 0}
                        onClick={(e) => {
                          e.preventDefault(); // inside the label: would also toggle every checkbox
                          discard(picked());
                        }}
                      >
                        <Icon name="discard" />
                      </button>
                    </label>
                    <For each={list()}>{(change) => <FileRow change={change} check />}</For>
                  </Show>
                )}
              </Loaded>
            </div>
            {handle(setFilesHeight)}
            </>
          }
        >
          <Show when={historyFile()}>
            {(file) => (
              <div class="git-file all git-filter" title={file()}>
                <span>
                  History of <bdo dir="ltr">{file()}</bdo>
                </span>
                <button class="icon-btn" title="Back to the whole history" onClick={() => historyOf(undefined)}>
                  <Icon name="close" size={12} />
                </button>
              </div>
            )}
          </Show>
          <div
            class="git-files git-log"
            style={sized(logHeight())}
            tabIndex={-1}
            onKeyDown={(e) => {
              arrows(e, (down) => stepCommit(down, e.shiftKey));
              // Ctrl+C (Cmd) copies the picked commits, unless some text is selected (the browser copies that).
              const log = commits();
              if (clipboardKey(e) !== "copy" || !Array.isArray(log) || !picks().length || String(getSelection() ?? "")) return;
              e.preventDefault();
              navigator.clipboard.writeText(commitLines(log, picks()));
            }}
          >
            <Loaded value={commits()}>
              {(log) => (
                <Show when={log().length} fallback={<div class="tree-note">No commits yet</div>}>
                  <CommitRows log={log()} picked={(hash) => inRange(order(), picks(), hash)} onPick={pick} />
                </Show>
              )}
            </Loaded>
          </div>
          {handle(setLogHeight)}
          <Show when={range()}>
            {(r) => (
              <>
              <Show when={picked1()}>
                {(c) => (
                  <>
                  <CommitInfo commit={c()} style={sized(infoHeight())} />
                  {handle(setInfoHeight)}
                  </>
                )}
              </Show>
              <div
                class="git-files"
                style={sized(filesHeight())}
                tabIndex={-1}
                onKeyDown={(e) => {
                  const files = commitChanges();
                  if (Array.isArray(files)) arrows(e, (down) => stepFile(files, down));
                }}
              >
                <div class="git-file all">
                  {r().from
                    ? `${r().count} commits, ${short(r().from)} to ${short(r().to)}`
                    : `Changes in ${short(r().to)}`}
                </div>
                <Loaded value={commitChanges()}>
                  {(c) => <For each={c()}>{(change) => <FileRow change={change} />}</For>}
                </Loaded>
              </div>
              {handle(setFilesHeight)}
              </>
            )}
          </Show>
        </Show>
        <div class="diff">
          <Show
            when={selected()}
            fallback={
              <div class="tree-note">
                {view() === "history" && !picks().length
                  ? "Click a commit to see its changes; Shift+click another one for the whole range"
                  : "Click a file to see its diff"}
              </div>
            }
          >
            <Show when={diff() !== undefined} fallback={<div class="tree-note">Loading…</div>}>
              <For each={diff()!.split("\n")}>{(line) => <div class={`diff-line ${diffLineClass(line)}`}>{line || " "}</div>}</For>
            </Show>
          </Show>
        </div>
        <Show when={view() === "changes"}>
          <div class="commit-box">
            <textarea
              placeholder="Commit message (Ctrl+Enter to commit)"
              value={message()}
              onInput={(e) => setMessage(e.currentTarget.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && e.ctrlKey) commit();
              }}
            />
            <div class="commit-actions">
              <button
                disabled={!!busy() || picked().length === 0}
                onClick={generate}
                title={`Write the message from the diff of the selected files${props.agent ? ` (sent to ${props.agent})` : ""}`}
              >
                <Icon name="sparkle" size={14} /> {busy() === "generate" ? "Generating…" : "Generate"}
              </button>
              <button class="primary" disabled={!canCommit()} onClick={() => commit(true)} title="Commit, then push">
                Commit & Push
              </button>
              <button disabled={!canCommit()} onClick={() => commit()}>
                {busy() === "commit" ? "Committing…" : `Commit ${plural(picked().length, "file")}`}
              </button>
            </div>
          </div>
        </Show>
        <Show when={naming()}>
          {/* Out of the pane (`contain: strict`), which would keep the dialog inside itself. */}
          <Portal>
          <PromptDialog
            title="New branch"
            placeholder="Branch name, e.g. feature/login"
            hint={`Created from the current commit (${props.branch}) and checked out; local changes come along.`}
            confirm="Create"
            onSubmit={(name) => changeBranch("git_create_branch", name)}
            onCancel={() => setNaming(false)}
          />
          </Portal>
        </Show>
      </Show>
      <menu.Menu />
    </aside>
  );
}
