# Rift Terminal

A fast terminal built around coding agents (Claude Code, Codex, Gemini CLI, Copilot CLI). Windows first (developed and hand-tested there), built and tested in CI for Linux and macOS. It exists because Warp lags when switching tabs.

## Performance comes first (hard requirement)

**Speed beats every feature.** A feature that makes Rift slower does not ship.

- Before building, estimate the cost on the budget below. If it can slow tab switch, new tab, typing, output or startup, or adds idle work, **say so up front and push back hard** (name the cost, propose a cheaper design or dropping it). Never implement it silently.
- If the user still wants it: cheapest version, `npm run bench`, report the numbers. Over budget = not done. Every change to tabs, terminal, panels or rendering runs the bench before it is committed.

| Action                               | Budget        |
|--------------------------------------|---------------|
| Tab switch: main-thread work p95     | < 16 ms (one frame) — `npm run bench` |
| Tab switch: key → rendered p95       | < 50 ms — `npm run bench` |
| Heavy output (8.7 MB): frame gap p95 | < 100 ms — `npm run bench` |
| New tab until prompt is usable       | < 150 ms (our part, shell startup excluded: < 30 ms) |
| Cold app start to first prompt       | < 500 ms      |
| Idle CPU with 10 tabs                | ~0 %          |

How we hold it:
- Each tab's terminal stays **mounted**; a switch only toggles `display`. Never recreate a terminal or replay scrollback. Hidden tabs receive PTY output but do not render.
- Nothing runs on a switch but showing the tab: panels, git, stats, session save come later, debounced. No polling, watchers or idle timers; no UI-thread work that scales with scrollback, repo size or tab count.
- One spare shell is pre-spawned so "new tab" just attaches it.
- `.topbar`/`.sidebar` `contain: layout paint style`, `.terms`/`.pane-group` `contain: strict`; the top bar updates one frame after the switch (`barTab` in rAF). Without them a switch cost ~4 ms more.
- Measured rejections (keep them): WebGL renderer (~54 vs ~15 ms p95 cycling 20 tabs, ~16 context cap); refitting while dragging a resizer (100+ ms/frame); resizing hidden tabs on their next switch (~149 ms p95: idle time instead, `resizeHiddenTabs`); live panels (user's choice); Monaco (CodeMirror instead).
- Known floor: xterm resumes a hidden terminal via IntersectionObserver, ~1 extra frame (20-27 ms p50 key → rendered). Next to attack if switching ever feels slow.

## Stack

- **Tauri 2** (Rust, system WebView). No Electron.
- **Rust**: PTY via `portable-pty` (ConPTY on Windows), git via the `git` CLI (user's config/hooks), state in the app data dir (`%APPDATA%\dev.rift.terminal\`: `session.json`, `settings.json`, `prompts.json`, `scrollback/`, `backups/`, `rift.log`).
- **Frontend**: TypeScript + Solid. Terminal: **xterm.js, DOM renderer**. Editor: CodeMirror 6 (lazy).
- **Shells** (`shell.rs`): default PowerShell 7, else Windows PowerShell; Unix `$SHELL` (fallback zsh / bash). Profiles (installed only): PowerShell 7, Windows PowerShell, cmd, Git Bash, WSL; Unix: login shell + `/etc/shells`. Default in Settings; right-click + for another; a new tab inherits the active tab's shell (`ui.shell`). The spare shell is only for the default shell.

## Architecture

```
src-tauri/src/
  pty.rs            spawn, resize, write (one writer thread per shell), spare shell (Tauri-free, tested on real shells)
  shell.rs          per-OS shells + integration (cwd reporting, startup command), user rc files untouched
  session.rs        what to restore: tabs (cwd, opaque ui) + agent session per tab
  scrollback.rs     per-tab history (`<id>.ans`) saved on close, shown again on restore
  hook.rs           `rift hook` client + server, one message per connection, in order
  mcp.rs            `rift mcp`: agents' MCP server (stdio), calls forwarded to the app on `<pipe>-mcp`
  transport.rs      what both use to reach the app: named pipe (Windows) / Unix socket, RIFT_TAB_ID + RIFT_PIPE
  agents/           AgentHarness trait + adapters (claude, codex, gemini, copilot); config.rs: hook files, one-shot runs
  git.rs            branch from .git/HEAD (no process); status/diff/stats/commit/worktree via git CLI
  process.rs        runs git and one-shots: no window, stdin + both outputs at once, killed with its children on timeout
  files.rs          the panels' file operations: one directory level per call (never recursive), text, rename, copy, trash
  state.rs          Rift's own files: atomic write, rolling backups, `JsonFile` (settings.json, prompts.json)
  log.rs            `rift.log`
  search.rs         Search panel: text in every file under a folder (ignore + regex crates), on Enter only
  editor.rs         external editor (Settings → General): detached, never waited for
  explorer_menu.rs  "Open in Rift" registry entries (HKCU)
  launch.rs         `rift.exe <dir>` parsing
  explorer_window.rs  Windows: brings forward a File Explorer window already on a folder (Shell COM)
  commands/         Tauri commands of the panels: fs.rs (files, search, documents, editor), git.rs
  lib.rs / main.rs  the other Tauri commands + setup / `rift hook|status <harness>`, `rift mcp`, else the app
src/
  App.tsx           wiring: restore, keys (one handler per action), agent status, panels, Enable banners
  paths.ts          file paths as text (pure: folderName, joinPath, parentDir, isUnder, repoPath...)
  platform.ts       IS_MAC, IS_WINDOWS
  tabs/             layout.ts (pure: order, moves, titles, filters), agent.ts (pure: status, interrupt and notify rules),
                    Tab.ts + Shell.ts (Solid signals), groups.ts, openers.ts (admin restart, clone, worktree), Sidebar,
                    TopBar, GitStats, icons, nav, usage.ts (status line numbers), session.ts (debounced save, histories),
                    gitWatch.ts
  terminal/         TermView.ts (one xterm per shell), refit.ts (hidden tabs in idle time), themes.ts, osc.ts,
                    paths.ts (printed paths, quoting)
  panels/           panes.ts (tree of splits, pure), PaneTree.tsx, Consoles.tsx (terminal panels), Explorer + fileOps.ts,
                    Search + searchHits.ts, GitPanel + GitHistory + gitOps.ts (pure), Prompts + promptLists.ts (pure) +
                    promptStore.ts, Messages, diff.ts, fileIcons.ts
  messages/         bus.ts (pure: queue, prompts, limits, arguments), messaging.ts (answers MCP calls, delivers)
  docs/             docs.ts (open/show/close in a tab), DocView.ts, place.ts (pure), editor.ts + markdown.ts (lazy)
  ui/               Menu, Resizer (+ resize.ts), Icon, PromptDialog, FindBar, Panel (PanelHead, Loaded), pick.ts (pure:
                    Shift/Ctrl row picking), plural.ts
  settings/         settings.ts (pure), look.ts (theme, fonts, scales as CSS variables), zoom.ts, SettingsPage.tsx
  update.ts, bench.ts
```

Frontend ↔ backend: Tauri commands, the PTY `Channel`, events (`pty-exit`, `agent-status`, `agent-usage`, `open-dir`, `mcp-call`). A module only when its feature is built; no abstraction until a second user exists, except `AgentHarness` (stated requirement). No migration or compatibility code: a saved shape that no longer fits falls back to defaults (`merge*` only validate).

## Decisions (keep them)

### Terminal
- `pty_open` takes a Tauri `Channel`; output = `InvokeResponseBody::Raw` bytes to `term.write(Uint8Array)`. Exit = `pty-exit`, from waiting on the child (ConPTY keeps the pipe open). `pty_write` only queues to the shell's writer thread: a shell that stops reading blocks nothing.
- New tabs open in the **active tab's folder**, after it, in its group. Spare shell waits in a folder (home at launch); `pty_prewarm(cwd)` once the active tab and folder are stable for 1 s; `pty_open` takes it only for the same folder (case/trailing-separator insensitive), default shell, no startup command; its output is replayed on attach.
- portable-pty loads any `conpty.dll` found by name; WezTerm puts an old one on `PATH` (it hung Rift at startup in `ClosePseudoConsole`): `lock_dll_search` (`SetDefaultDllDirectories`, first thing in `run`) limits DLL search to the app folder and System32. Commands that create or close a pseudo console (`pty_open`, `pty_close`, `shell_set_default`, `session_restore`) are `command(async)`, never on the main thread. `pty_write`/`pty_resize` stay sync (hot path).
- ConPTY sends `ESC[6n` at startup and blocks until answered; xterm answers; `TermView` queues input until `pty_open` returns. Tests answer by hand (`\x1b[1;1R`). An answer below the console's first size hangs it for good: a shell is created at its tab's size and the writer caps that first answer's row to it.
- Shell integration reports the cwd at every prompt (OSC 9;9 PowerShell/cmd, OSC 7 bash/zsh, Git Bash MSYS paths converted) through wrappers that source the user's rc files. Startup command via `RIFT_STARTUP`. WSL/others run plain.
- Shortcuts: capture-phase `keydown` (xterm never sees them), dispatched only through `settings.ts` `actionFor`. Windows/Linux new/close tab = Ctrl+Shift+T/W (Ctrl+T/W belong to the shell and agents); Find = Ctrl+F all the same (user's choice, taken from the shell's forward-char); macOS Cmd+T/W/F. A shortcut needs Ctrl, Alt or Cmd, or is F1-F12.
- The webview never reloads (it would restart every shell): F5 / Ctrl+R / Cmd+R blocked outside a terminal (`isReloadKey`). F5 = refresh files and git panels.
- Find Ctrl+F (search addon; in a document CodeMirror's own search: `onKey` lets it through). Links: Ctrl+click, http(s) only (`open_url`). Paths printed in a terminal are links too (`printedPaths`, a link provider: xterm asks only for the line under the mouse): Windows drive paths (`C:\x`, `i:/x`) and Git Bash `/c/x`, elsewhere `/x/y` (two parts or more, after a space, quote, `(`, `[` or `=`), and decoded file:// addresses (`fileUrlPath`, also for OSC 8 links); up to a space, `:line:col` dropped, one line (not across a wrap): Ctrl+click = a folder in the file manager, a file in the tab as from a Markdown link (`fromLink`: not text = revealed, never run). OSC 8 hyperlinks (agents print them) go through our `linkHandler` (`hyperlinkAction`), not xterm's (it opened on a plain click after its own confirm and `window.open`): Ctrl+click, a confirm showing the address unless Settings > General `confirmLinks` is off. Zoom (`zoomed`, `wheelSteps`): Ctrl+wheel resizes the area under the cursor (`data-zoom`), Ctrl+= / - / 0 the focused one (else terminals). Terminals = `fontSize` (default 12 px, one cell size for all); sidebar, files, git, prompts, docs = `scale` (0.6-2, CSS variables `--scale-*`, panel sizes in em, headers fixed). Applied live, saved 500 ms after the last step.
- Shift+Enter in an agent tab sends ESC+CR. Image paste: the agent reads the clipboard on its own key; a paste without text (Ctrl+V of a screenshot) sends the running agent's `AgentHarness::image_paste_key` (`agent_integrations`): Claude on Windows = Alt+V (`ESC v`), else Ctrl+V (0x16). Untested in other agents.
- Dragging a file from the files panel onto a terminal types its path (`quotePath`). No OS file-manager drops: Tauri's native drag-drop breaks HTML5 drag and drop on Windows (`dragDropEnabled: false`).

### Sidebar and attention
- Vertical tabs, one global array + `group` per tab; the **visual order** (`sidebarItems` / `visualOrder`) drives the sidebar and Ctrl+PgUp/PgDn: a group stands where its first tab is, groups and ungrouped tabs mix (empty groups last). Named groups (collapsible, draggable): `color` = dot + name, `background` = tints the block, wins over its tabs' colors. Activating a tab in a collapsed group expands it.
- Drag and drop (`Spot`, `moveTab`, `moveGroup`): upper half of a row = before it, lower half = after it (joins that tab's group); group header upper half = above the group, outside it, lower half = first in it (a tab) or after it (a group). A group never lands inside another; empty area = bottom, ungrouped.
- Title: user name > agent's terminal title > folder (a title ending in `.exe` is ignored). Icon: shell prompt or the agent's (harness id, from hooks). Under it: branch + git stats. Row size 36 / 44 / 52 px (`--tab-row`, no refit).
- Per-tab `ui` (name, color, group, shell, snap, docs) and `layout` (groups, panes, widths) are opaque to the backend.
- Badges: working = spinning magenta, done = green, blocked = yellow; unread dot + toast when done/blocked and not in front. `needsAttention` = blocked, or done and unread. Ctrl+Shift+U = next one (blocked first). Filter All / Needs me / Working; the active tab stays listed (`filteredTabs`: seeing it clears "needs me"). Title `Rift <version> — N waiting`; taskbar flashes in the background; a seen "done" fades after 3 s. Esc or Ctrl+C (no xterm selection) in a working/blocked agent tab: agents fire no hook on interrupt (`isInterruptKey`), so 1 s later `agent_running` asks the harness (`AgentHarness::running`; Claude: `status` in its undocumented `~/.claude/sessions/<pid>.json`, `busy`/`waiting` = still running: a copy of its own fullscreen selection, an overlay like /btw closed); stopped or unknown = `interrupted`, red "!" (`statusAfterInterrupt`), until the next hook.
- Closing with agents working/blocked asks first, so does closing a group with tabs. Window focus from Tauri `onFocusChanged` (`document.hasFocus()` is unreliable in WebView2).
- "New <agent> in a worktree…": `git_worktree_add` → `<repo>.worktrees/<branch>`, a tab there runs `AgentHarness::start_command`.
- "Restart as administrator" (tab menu, Windows): the same folder, name, group and shell in a new tab after it, its shell run by Windows' own sudo in the tab (`Shell::Admin`: `System32\sudo.exe --inline --preserve-env --chdir <cwd>`, never one on PATH). Needs sudo on and set to Inline (`sudo_state`: HKLM `...\CurrentVersion\Sudo` `Enabled` = 3, policy too), else a confirm opens Settings > For developers. The old tab closes at the new shell's first prompt (`replacing`): a refused UAC prompt keeps it. Shield on the row; not restored as admin. Not yet tried live (sudo was off on the dev machine).
- "Clone a repository…" (right-click +): `url [folder]` as with `git clone`; default next to the active tab's repo, else in its folder (`cloneBase`, `clonePlan`). A new tab in the parent types `git clone <url> <name>` then `cd <name>` through the user's shell (`Shell::and_then`: Windows PowerShell has no `&&`), so progress and credential prompts show there. URL and name are checked to need no quoting in any shell (`git::clone_commands`, `git_clone_check` before the tab opens).
- UI: SVG icons (`ui/Icon.tsx`, `currentColor`), never Unicode glyphs. Menus keyboard-usable, in a `Portal` (`contain: paint` clipped them); F2 renames. Focus returns to the terminal after a menu, rename or tab click. Text input via `ui/PromptDialog.tsx` (`window.prompt` is blocked in WebView2).

### Panels and top bar
- Panes (`panes.ts`, `PaneTree.tsx`): one tree of splits for every tab, saved as `layout.panes`. A split = row/column with flex weights (`sizes`), 1px handle between children; a leaf = a group of panels, tabs when several (`shown` undefined = closed, keeps its place). "main" (top bar, terminals, documents) is alone in its group; its `<main>` is built once and moved there, so terminals never remount. Panes render by id (`index`, `For` over ids): a move or resize never remounts siblings. Default [files + search | main | git + prompts + messages]; Ctrl+Shift+E / G / O / M show or hide, Ctrl+Shift+F shows search (a saved layout without it: it joins the files panel's group).
- Move by dragging a panel's header (outside its buttons) or tab; the spot under the cursor lights up like VS Code: a pane's outer quarter = beside it (`zoneAt`, `insert`: a sibling when the parent runs that way, else a new split), its middle = a tab (none on main), within 24 px of the window edge = a full side; `sameSpot` = no-op. No right-click menu (user's choice). Alt+arrows (Ctrl+Alt on macOS) focus the pane on that side (`nextPane`): main → its terminal or document, a terminal panel → its shell, else `[data-autofocus]` or the first input.
- A tab is a list of shells (`Tab.shells`, `tabs/Shell.ts`): its own at "main", one per terminal panel it started; none is special for agents (status, Shift+Enter, Esc, context, notifications, Find on the last focused one). Hooks report by pty id (`shellOf`). The sidebar shows the `lead` shell (blocked > done > working, else main); a panel shell's badge is also in its header. Only main is saved/restored and owns the tab's repo.
- Terminal panels (`Consoles.tsx`, `term:<n>`): the panel's place is the same for every tab, its shell is the active tab's (user's choice). A tab without one sees "Start a terminal here": a shell starts only on a click (or + / Ctrl+Shift+K, which fills such a panel first), never on a switch; a switch only toggles which terminal is displayed (`.pane-term` `contain: strict`). × ends this tab's shell; the panel leaves once no tab has one; a closed tab ends its shells. The "Start a terminal here" box stays in the panel, only its `display` changes: a lone `<Show>` in an element clears it whole when it hides (Solid sets `textContent`), which erased hand-added terminals (same reason for the `.contents` wrapper around the find bar). Bench case "cycle, tabs with a terminal panel": work p95 13.5-15 ms, near the budget. Not restored, no scrollback.
- **Not live**: panels load when shown, when the shown tab changes, or on ⟳/F5, following `panelTab` 150 ms behind the active tab. Commands async, stale answers dropped. The git panel reloads in place (checks and diff kept) when an agent in its repo finishes, when a prompt comes back in a terminal of its repo (`gitWatch.promptCameBack`, 300 ms after the last), after Pull (even failed), and on a switch to a tab of the same repo only if marked changed. Showing a repo, ⟳ and the branch menu also `git fetch` in the background (at most every 5 min per repo, ⟳ always) for the behind count on Pull: never on a timer. Lists use `Loaded`, which follows the value (a `<Show>` callback is built once and would keep the first state). GitPanel loads on `on(() => props.root)` only (a plain effect looped git).
- Explorer root = repo root, else cwd (`Tab.filesRoot`); its ".." row (double-click) picks the parent, right-click a folder → "Set as root" picks it (`filesDir`, not saved, reset when the main shell changes folder or by the terminal button in the header). Right-click a folder (or empty space: the root) → "Set as git root" pins the tab's git (panel, branch, stats, worktrees) to that repo (`gitDir`, saved in `ui`; `readHead` reads it instead of the cwd; the files panel then stays on the cwd); the folder chip in the git panel header unpins. Folders listed on first expand, cached until ⟳/F5 or an agent done in the shown folder (root and open folders re-read in place). Delete (macOS Cmd+Backspace) moves to Recycle Bin / Trash after a confirm (`fs_trash`, never permanent); documents under it close. F2 or "Rename…" turns the row's name into a text box (`RenameBox`: stem selected, Enter or blur renames, Escape cancels, its keys and clicks stay in it) (`fs_rename`: never over another file, a case-only change allowed; its documents close); in the files panel F2 is not the tab rename (`onKey` lets it through). Right-click a folder or empty space: open in the OS file manager (`fs_open`; Windows: a File Explorer window already on that folder comes forward instead, `explorer_window.rs` through Shell COM `ShellWindows`), Open in VS Code (`editor_open` with `code <dir>`: VS Code itself brings forward a window that has that folder open), Paste, New folder…, Set as git root (also a header button; `fs_mkdir`). Copy / paste go through the OS clipboard (`clipboard.rs`, arboard, opened on first use): Ctrl+C (Cmd) or "Copy" puts the file on it as a file list (pastes in File Explorer / Finder too); Ctrl+V or "Paste" into the selected folder (else the file's folder, else the root) copies the clipboard's files (`files::copy_into`, taken names numbered `a (2).txt`, never a folder into itself; an Explorer cut is copied too), else saves its image as `image.png` (`fs_paste`). Real-clipboard tests are `#[ignore]` (they overwrite it).
- Files panel keys, as in File Explorer (focus on the panel after a click): arrows move the selection (Right opens a folder / goes in, Left closes / goes to its parent), Home/End, Enter opens, typing selects by name (`typeAhead`, letters within 1 s, the same letter cycles). Rows are computed only on a key (`visibleRows`), never kept. Selection blue while the panel has focus, grey otherwise. Several rows as in File Explorer: Ctrl+click (Cmd) adds/removes one, Shift+click / Shift+arrows a range (`rowRange`, from the last plain click); Delete (one confirm), Copy, Copy paths and a drag onto a terminal (paths one per line in the drag data) act on all of them, a folder's picked contents dropped (`outermost`); right-click inside the selection = the batch menu, outside = that row alone. A click on empty space unselects (Ctrl+V then pastes into the root).
- Search (`Search.tsx`, `fs_search`, Ctrl+Shift+F / Cmd+Shift+F: shows the panel, focuses its box): the text (literal; match case, whole word) in every file under the files panel's root, run on Enter only (never on a switch; results stay, with the folder they came from, until the next search; a newer search stops the older one). Rust walks in parallel (`ignore`: .gitignore'd files skipped where git applies, hidden ones searched but `.git`), skips binaries (NUL in the first 8 KB) and files over 2 MB, stops at 1000 lines. Results per file (name, folder, count; a click folds), then each line: number + the line without its indent, from its start or 10 bytes before the match when further in (the panel is narrow), matches marked (UTF-16 ranges). A click opens the file in the tab with the match selected and the editor focused (`docs.open` `at` → `DocView.goTo`: Markdown leaves the reader). Whole `C:\Dev` (debug build): ~16 s; a repo: tens of ms.
- Double-click a file in the files panel = the program the OS associates with its extension (`fs_open`, as in File Explorer; it failing = the external editor). External editor (`editor_open`): right-click a file → "Open in external editor", Ctrl+Shift+N or the pencil in the top bar (empty document, active tab's folder; on a shown Markdown file the pencil edits it in Rift instead). Setting `editor` = program name on PATH (`.cmd` found) or full path; empty = Notepad++ if installed else Notepad / TextEdit (`open -t`) / `xdg-open`. The first click of a double-click still opens the file in the tab.
- Each tab knows its repo root + branch: `git_head` reads `.git/HEAD` at every prompt, when an agent finishes, on ⟳ (git panel, shown even outside a repo) and F5 (`readHead`): an agent's `git init` or checkout brings no prompt. Stats (`git_stats`, ~80 ms): 1.5 s after a prompt or agent status change (coalesced per tab) and after a commit, **never on a tab switch**. `onHeadChanged` re-reads branch + stats of every tab of the repo.
- Top bar (Warp-style): title, + (new terminal), prompts, messages (when on), git button (branch + `+added −deleted ↑ahead ↓behind`), Claude's 5h/7d plan usage.
- Git, all on a click: file lists with `+added −deleted` (`git diff --numstat` beside the status; untracked counted in Rust: first 200, ≤ 1 MB, not binary). Commit exactly the checked files (`git commit --only`, pathspecs on stdin with `--literal-pathspecs`); Commit & Push is the primary button. Discard (checked files or right-click one, confirm `discardQuestion`): `restore --source=HEAD --staged --worktree`, new files unstaged and moved to the Recycle Bin / Trash. Untracked files come unchecked (`keepChecked`: checking one is a choice); their right-click item reads "Delete (move to Recycle Bin)" and the confirm is a plain "Move x to the Recycle Bin?"; Changed files are picked as in File Explorer, apart from the commit checks: a click on a name (and its diff), Ctrl+click (Cmd) adds/removes one, Shift+click a range (`clickPick`); Delete (Cmd+Backspace) discards the picked files (`.git-files` keydown, not from a checkbox), right-click inside a multi-pick = one batch item. Branch menu (local branches, then remote ones not checked out: a click = `git switch --track`, `git_track`), Pull (`--rebase --autostash` by default, Settings > General `pullRebase` off = user's config; then `submodule update --init --recursive` when `.gitmodules` exists), Push (no upstream → `-u <first remote> HEAD`), history with branches and tags (`--decorate=full`; `#n` before the hash = commits it holds, itself and ancestors, from one `rev-list --parents HEAD` read beside the log, none over 50,000 commits; Shift+click = a range; a merge against its first parent); one picked commit shows author, email, exact date and full message (same `git log` call; two lines high, scrolls, resizable like the lists). Double-click a changed file (not deleted) or right-click → "Open" opens it in the tab like the files panel. Right-click a file in the panel, or "Show history" on any file of the files panel (in a repo: shows the git panel, `showHistory`, `repoPath`) = its history (`--follow`, `--literal-pathspecs`), a commit then opens that file's diff (`changeOf`, old name after a rename); × or another repo clears it. `GIT_TERMINAL_PROMPT=0`; any git command killed after 5 min. Commit ids checked hex.
- ✨ Generate: checked files' diff (capped 60 KB) → `one_shot` of the first agent used here (tooltip names it), Conventional Commits, no co-author (`COMMIT_PROMPT`), killed after 120 s with its children.
- Prompts: one list per repo (`promptKey`) in `prompts.json`, saved on each edit. ✓ (Apply) or a drag onto the terminal pastes it (bracketed, no Enter) and removes it. Drag in the list reorders (`movePrompt`; `moved` keeps dragend from removing it).

### Documents (files opened in a tab)
- A click in the files panel opens the file **in the tab** (`docs.ts`); the top bar becomes sub-tabs `Terminal | file × | ...` (same height: no refit). Setting: one document at a time (`placeDoc`: replaces the shown or last one, never an unsaved one) or a sub-tab each. Images (`isImage`: png, jpg, gif, webp, svg, bmp, ico, avif) show in the tab (`<img>` via the asset protocol, `?v=<mtime>` reloads them when changed; never read as text). Not text (binary, not UTF-8, > 5 MB) → default app; from a Markdown link → shown in the file manager, never opened (a link to an .exe would run it).
- `DocView` is like `TermView`: mounted for the tab's life, `display` toggle; reads the file once shown; re-checks the mtime 150 ms after being shown (changed outside, no unsaved edits → reloaded). No watcher. Switching to a document tab ≈ 1.5-1.9 ms.
- Editor (`editor.ts`, lazy ~114 KB gz, `@codemirror/language-data`): highlighting, search, undo, Ctrl+S; line endings kept; terminal font via CSS variables. No LSP/autocomplete.
- Markdown reader (`markdown.ts`, lazy, marked + **DOMPurify**: the page can call Rift's commands, so no scripts, handlers, forms or `style`); the top-bar pencil switches it to the editor and back (lit while editing). Links: http(s) → browser, relative → opened in Rift, never navigate the app. Relative images via the asset protocol.
- A file that does not exist (a link, a printed path) opens empty in the editor, tagged "new" in its sub-tab (`Text.missing`); Ctrl+S creates it and its missing folders (`write_text`). Closing it untouched creates nothing. A failed save is an alert.
- Unsaved changes: confirm before closing the document, its tab or Rift. Open documents saved per tab (`ui.docs`, `ui.doc`).

### Settings and themes
- Overlay (⚙ or Ctrl+,; Esc closes); shortcuts off while open. One page at a time, listed on the left: General (incl. check for updates), Appearance, Agents, Shortcuts (with a filter), Windows (only there); reopens on the last one. `settings.ts` is the single source (`ACTIONS`, `defaultKeys(mac)`, `mergeSettings`, `actionFor`, `bind`). Settings load before tabs restore. settings.json keeps only the shortcuts the user changed (`toSave`): a saved full keymap froze old defaults (v1.6.2: Ctrl+Shift+F stayed Find over the new Search); files saved before that need Shortcuts > Reset to defaults once.
- Every UI color is a CSS variable (`:root` dark, `[data-theme="light"]`). Terminal palettes in `terminal/themes.ts`. "System" follows `prefers-color-scheme` live.
- Theme/font apply live (`TermView.setLook`; the effect tracks only theme + font). A font change re-wraps the visible tab now, hidden ones in idle time.

### Session restore
- Frontend owns the tab list (`session_update`, 300 ms after the last change, at once before closing or updating: `session.flush`); hooks own the agent binding per pty. `SessionStore` writes tmp + rename, never before the first report, never after the freeze (`WindowEvent::Destroyed`).
- A restored tab binds its session at `pty_open` and runs the harness's `resume_command` in its cwd. `SessionEnded` unbinds only a matching id (`/clear`). Resume ids validated (UUID for Claude, `config::safe_id` for others).
- Scrollback: on close and before an update restart, each **shell** tab's last 2000 lines (with colors) to `scrollback/<snap>.ans` (tmp + rename), written back under a dim "── restored ──" line. Agent tabs skipped (resume redisplays). Orphans pruned; ids validated.
- Backups (`state::backup`, `backups/<stem>-<UTC time>.json`, newest 20 per file): settings/prompts before every changed save (identical = no write); session at each page load and before a write that changes tabs or groups (not `active`), at most once a minute, so a burst of closing tabs keeps the state before it. Restore them by hand.
- `session_restore` first resets the store (`restore`: the previous page's tabs are forgotten, so their agents' exit hooks cannot rewrite the file), then closes every tab shell (dev reloads would leak them). The file is read tab by tab: an unreadable tab or file is reported (`problem`, an alert after restore, histories not pruned), the copy is in `backups/`. `rift.log` (512 KB, then `.old`) notes page loads, shell exits, tab count drops and the freeze: rare events only, to tell what happened to lost tabs. Bench mode: fresh temp session/settings/prompts files. `RIFT_DATA_DIR` = isolated profile, no single instance (screenshots, experiments).

### Agent harness
- Everything agent-specific goes through `AgentHarness` (`agents/mod.rs`): `id`, `name`, `detected` (config folder exists: only those get Enable, a worktree entry and Generate), `parse_hook`, `resume_command`, `start_command`, `hooks_installed`, `install_hooks`, `setup` (what Enable writes, shown before the click), `one_shot`, `set_mcp`, `image_paste_key`. `Harnesses::new(home)` lists them. UI and session code never name an agent.
- Hooks: shells get `RIFT_TAB_ID` and `RIFT_PIPE` (`\\.\pipe\rift-<pid>`, or `$XDG_RUNTIME_DIR`/temp `rift-<pid>.sock`). `rift hook <harness>` forwards stdin + tab id; outside Rift a silent no-op; always exits 0, prints nothing. The server handles connections **in order** (status depends on it), drops a client silent for 2 s, survives a failed connection. ~11-25 ms per hook.
- Agent config files are written only on the user's Enable click: other settings and key order kept, Rift's own entries replaced, `.bak` + tmp + rename.
- Claude Code: **exec form** hooks (a shell form would go through Git Bash); `idle_prompt` notifications are not a block. Enable also sets `statusLine` to `rift status claude` (forward slashes, quoted only with a space: PowerShell would not run a quoted path) unless the user has one: it prints `ctx 34% · 5h 23% · 7d 41%` and forwards the JSON (`agent-usage`: context on the tab, plan limits in the top bar).
- Codex, Gemini CLI, Copilot CLI: built from their docs/source, never run live (event mappings in each adapter + tests). Codex runs new hooks only once trusted (`/hooks`; Rift never writes trust hashes). Gemini hooks never print nor exit 2 (= block). Copilot gets Rift's own file, rewritten whole, PascalCase events for Claude-shaped payloads. No status line for them. OpenCode not built (plugins in a shared server, API mid-rewrite).
- npm agents are `.cmd` shims on Windows: `config::program` searches PATH for `.exe`/`.cmd`/`.bat`; batch arguments escaped (tested through a node shim).

### Agent messaging (MCP)
- `rift mcp` is an MCP server each agent runs (stdio, JSON-RPC lines): `list_agents`, `send_message`, `start_agent`. A call goes over `<RIFT_PIPE>-mcp` (own channel: calls run side by side, hooks stay in order) tagged with `RIFT_TAB_ID`; Rust emits `mcp-call`, the frontend answers with `mcp_reply` (60 s timeout). Outside Rift: a tool error. Ids = pty ids.
- On/off = Settings → Agents, one button for every used agent (`mcp_set`, user's click only) → `set_mcp`: Claude via `claude mcp add/remove --scope user` (every running Claude rewrites ~/.claude.json); Codex `[mcp_servers.rift]` in config.toml with `env_vars` (Codex passes MCP servers few variables); Gemini `mcpServers` in settings.json; Copilot ~/.copilot/mcp-config.json. Off = calls refused at once, even by agents still running with it. Codex/Gemini/Copilot untested live.
- Never typed mid-turn: a message waits until the receiver is idle/done (hooks), then 1.5 s, then bracketed paste + Enter apart (`TermView.submit`, focus kept), headed `── Message from <name> (agent <id>) via Rift ──` with how to answer. Answers are new messages, never tool results.
- `start_agent`: a background tab after the caller, in its group, at the visible terminal's size (`newTab` `behind`), optional worktree; its task is queued like a message. At most 5 per agent; an agent started by an agent cannot start any (`startRefusal`).
- Seen in: the Messages panel (Ctrl+Shift+M; live log in memory, 500 entries; a name opens that tab), the prompt in the receiver's terminal, and a sidebar badge per tab: messages sent / received since the user last left the tab (`tally`, reset by `leave` after the switch), received highlighted while some wait; link icon "started by".

## Windows specifics
- Explorer menu (Settings → Windows): HKCU registry entries only (Windows 11: under "Show more options"; the top level needs MSIX). Tests use `HKCU\Software\RiftTest-*`.
- Single instance (off in bench mode): a second `rift.exe <dir>` forwards to the running Rift (`open-dir` → new tab). `dir_arg` fixes Explorer's drive-root quoting (`"C:\"` → `C:"`).

## Releases and CI
- Repo https://github.com/o0Zz/Rift (public). CI: `lint` on Linux (fmt, clippy, tsc, vitest) + `test` on windows/ubuntu/macos, then on master `installers` per OS. Rust compilation is the time (~150 s cold): never a second full compile per OS. The bench stays local (needs a visible window). Clippy runs on Linux only: check `#[cfg(windows)]` code by hand.
- Packaging: Windows NSIS; macOS one `.dmg` per arch (aarch64, x64: built side by side, a universal app compiled both in a row, ~11 min), **unsigned**; Linux AppImage (self-updates) + `.deb`. Release profile = thin LTO, default codegen units (fat LTO + 1 unit was the slowest build). Release jobs share their Rust cache with ci.yml's installers (`shared-key`): a tag's cache scope can read master's.
- Versioning: repo stays `0.0.0`; a tag `vX.Y.Z` builds `X.Y.Z`; a master build `X.Y.Z+N` = last tag + N commits (`git describe`, full-history checkout; `0.0.0+N` before any tag), shown as is; the updater compares X.Y.Z. First release v1.0.0 (2026-11-01): installers 3.2 MB (Windows), 7.7 MB (dmg), 5.0 MB (deb), 83 MB (AppImage).
- Release: `git tag vX.Y.Z && git push origin vX.Y.Z` → `release.yml` (tauri-action, every OS, one GitHub Release with `latest.json`). Release text = `# Changelog` + every commit since the previous tag (`notes` job), nothing else.
- Signing key `~/.tauri/rift.key` + `rift.key.password` (never in the repo), secrets `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)`, public key in tauri.conf.json. Losing it = installed copies cannot update.
- Updater (`update.ts`, not in dev/bench): at startup, every 6 h and from Settings, downloads in the background, "Restart now" or installs on close, after `session_freeze` and saving scrollback.

## Scope
- Done: tabs, spare shell, shell profiles, session + per-tab agent resume, scrollback restore, grouped vertical tabs, agent status + notifications + attention tools (4 agents), agent messaging (MCP), files / git / prompts / messages / terminal panels in a tree of splits, search in files, worktrees, documents in tabs (editor + Markdown reader), settings, Explorer menu, auto-update, benches.
- Next: multi-window, command palette (Ctrl+Shift+P), launch configurations, global hotkey, stage hunks, review comments sent to the tab's agent.
- Out of scope (cost speed or not the product): Warp blocks / rewritten input editor, built-in AI agent, Warp Drive / notebooks / sharing, cloud agents, IDE features (LSP, autocomplete, replace in files), accounts. Revisit only if asked.

## Conventions
- Rust: `cargo fmt`, `cargo clippy -- -D warnings`. Frontend: `tsc --noEmit`, vitest.
- Every feature ships with tests. Prefer end-to-end: real PTY, real git repo in a temp dir, real hook JSON through the pipe.
- Commits: **Conventional Commits**, one short subject line, optional brief body, no sign-off trailers.
- Dev loop: keep `npm run tauri dev` running (the user watches live). Tests and bench with `CARGO_TARGET_DIR=src-tauri/target/test` so they don't fight the running app over `rift.exe`.

## Commands
```
npm run tauri dev                 # run (Vite on :1420 + Rust app)
npm run tauri build               # package
cd src-tauri && cargo test        # backend tests (real shells)
npm test                          # frontend tests (vitest)
npm run typecheck                 # tsc --noEmit
npm run bench                     # tab switch + heavy output in the real WebView (window visible; fails over budget)
npx tauri icon src-tauri/icons/rift.svg   # regenerate icons; then delete icons/android, icons/ios, 64x64.png and
                                  # touch tauri.conf.json (icons are re-embedded only when it changes)
```
