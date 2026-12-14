<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Rift icon" />

# Rift

**The fast terminal for coding agents.**
Vertical tabs that switch instantly, the status of every agent on its tab, and every session back exactly where you left it.

[![CI](https://github.com/o0Zz/Rift/actions/workflows/ci.yml/badge.svg)](https://github.com/o0Zz/Rift/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-informational)

[**Download**](https://github.com/o0Zz/Rift/releases/latest) · [Features](#features) · [Shortcuts](#keyboard-shortcuts) · [Build from source](#build-from-source)

<img src="docs/screenshots/rift-dark.png" alt="Rift: grouped vertical tabs with Claude Code status and context, file tree, terminal and git diff" />

</div>

## Why Rift

You run several coding agents at once (Claude Code, Codex, Gemini CLI, Copilot CLI), and you jump between them all day. Rift is built for exactly
that, and **speed beats features**: every feature has to keep switching tabs and opening tabs instant.

| Measured on Windows, 20 tabs × 10,000 lines of scrollback | |
|---|---|
| Switching tabs: main-thread work (p95) | **under 16 ms**, less than one frame |
| Switching tabs: key press → tab on screen | **about 30 ms** typical, under 50 ms (p95) |
| New tab | **instant**: a shell is already waiting in the current folder |
| Windows installer | **3.2 MB** |

The benchmark ships with the code (`npm run bench`: tab switching, and 8.7 MB of output printed without
freezing the window) and fails when a change goes over budget.

## Features

### Made for coding agents
- **Status on every tab**: the agent's icon with a badge: working, done, waiting for your permission, or
  interrupted (`Esc` / `Ctrl+C`).
- **Agents talk to each other**: turn on Rift's MCP server in Settings → Agents, and your agents can list the
  others, send one a message (typed as its next prompt once it is idle, never mid-turn) or start a new agent in a
  background tab. Every message shows in the Messages panel (`Ctrl+Shift+M`) and as counts on the tabs.
- **Usage at a glance** (Claude Code): each Claude tab shows how full its context window is, and the top bar your 5-hour and
  weekly plan usage (Pro/Max), with reset times on hover.
- **Notifications** when a session finishes or needs you while you are elsewhere. Click one to jump to its tab;
  the taskbar icon flashes too.
- **Never lose track**: `Ctrl+Shift+U` jumps to the next tab that needs you, the sidebar filters *Needs me* /
  *Working*, and the window title counts the sessions waiting for you.
- **Parallel agents without conflicts**: *New Claude Code in a worktree…* (or Codex, Gemini CLI, Copilot CLI)
  creates a branch and a git worktree next to the repo and starts the agent there, in one click.
- **Each tab resumes its own session.** Close Rift, reopen it: every tab comes back in its folder, and each
  agent session resumes where it was. Not the last one: the one that ran in that tab.
- **Paste screenshots into Claude Code**: `Alt+V` on Windows, `Ctrl+V` on macOS and Linux.
- **AI commit messages**: select files, click ✨ Generate, get a Conventional Commit written from the diff by
  the agent you use (its name is on the button's tooltip).
- Works with **Claude Code, Codex, Gemini CLI and GitHub Copilot CLI**. Context and plan usage, `Shift+Enter`
  and screenshot paste are Claude Code features.

### Tabs that stay out of your way
- **Vertical tabs** with **named groups**: color them, tint their background, collapse them, drag tabs between
  and around them.
- The tab shows what matters: the agent's conversation title, the **git branch** with its changes
  (`+12 −3`, commits ahead/behind), the folder.
- New tabs open **in the current tab's folder**, in its group.
- Instant switching with `Ctrl+PgUp` / `Ctrl+PgDn`. `F2` renames, menus work from the keyboard.
- **Your scrollback comes back** after a restart, colors included.
- Find in the scrollback, `Ctrl`+click links, zoom (`Ctrl`+wheel over a terminal, the files, git or prompts panel or a document resizes just that), `Shift+Enter` for a new line in Claude Code, drag a file
  from the files panel to type its path.

### Everything around the terminal
- **Files panel** with file-type icons, opened only when you want it. Delete a file or folder with the Delete key
  or its right-click menu: it goes to the Recycle Bin / Trash. Right-click a folder to open it in your file manager.
- **Open files right in the tab**: a click shows the file above your terminal, as a sub-tab. Edit code with syntax
  highlighting, save with `Ctrl+S`. Markdown opens in a reader made for reading: large text, clear headings,
  striped tables. One document at a time, or a new sub-tab per file (Settings).
- **Git panel**, one click away on the top right: changed files with their `+added −deleted` lines, colored diff,
  commit or discard exactly the files you check (or commit and push), pull (it shows how many commits are waiting),
  push, switch or create a branch, and a history with branches and tags: click a commit to see its author, full
  message and changes, Shift+click another one to see the changes of the whole range. Right-click any file, in the git panel or
  the files panel, for its own history. Drag the lists' bottom edge to resize them.
- **Prompts panel**: write your next prompts ahead of time, one list per repo. Click one to edit it (Enter saves,
  Shift+Enter for a new line); its ✓ Apply button, or dragging it onto the terminal, pastes it there (you press Enter) and it leaves the list. Drag prompts up or down to reorder them.
- **Terminals panel**: extra shells for the current tab (a dev server, logs), as many as you want. `+` in the top bar
  opens one in the tab's folder; other tabs show a \"Start a terminal here\" button in the same panel.
- Arrange the panels and the terminal like in VS Code, the same for every tab: drag a panel by its header or tab, and
  the spot under the cursor lights up. Drop it on a side of any panel to split it there, on its middle to make it a tab,
  or on the window's edge for a full side. Drag the lines between them to resize; Alt+arrows move the focus.
- **Settings**: dark, light or system theme, terminal font, tab size, and every shortcut can be rebound.
- **Open in Rift** from the Windows File Explorer right-click menu.
- **Auto-update** from GitHub Releases: downloads in the background, installs when you close Rift (or check now
  from Settings).
- **Your shells**: PowerShell, Command Prompt, Git Bash or WSL on Windows; your `$SHELL` and the others
  installed on macOS and Linux. Pick the default in Settings, or right-click `+` for a one-off. Your config
  stays untouched.

<div align="center">
<img src="docs/screenshots/rift-light.png" alt="Rift in light theme: README open in the Markdown reader, prompts panel" />
</div>

## Install

Download the latest version from [**Releases**](https://github.com/o0Zz/Rift/releases/latest):

| OS | File |
|---|---|
| Windows 10/11 | `Rift_x.y.z_x64-setup.exe` |
| macOS | `Rift_x.y.z_aarch64.dmg` (Apple Silicon) or `Rift_x.y.z_x64.dmg` (Intel): not signed yet, allow it once in *System Settings → Privacy & Security* |
| Linux | `.AppImage` (updates itself) or `.deb` |

Installed copies update themselves.

### Turn on the agent integrations
For each agent you use (Claude Code, Codex, Gemini CLI, Copilot CLI), Rift offers **Enable** on first launch: it
adds Rift's hooks to that agent's settings (`~/.claude/settings.json`, plus a status line for usage;
`~/.codex/hooks.json`; `~/.gemini/settings.json`; or its own `~/.copilot/hooks/rift.json`). The banner shows the
exact file before you click. Your other settings are kept, and a `.bak` copy is written. Sessions started after that get status icons, notifications and per-tab resume. Codex asks you
to trust new hooks once: type `/hooks` in Codex and approve Rift's. Without an agent, Rift is simply a fast
terminal.

## Keyboard shortcuts

| Action | Windows / Linux | macOS |
|---|---|---|
| New tab (in the current folder) | `Ctrl+Shift+T` | `Cmd+T` |
| Close tab | `Ctrl+Shift+W` | `Cmd+W` |
| Next / previous tab | `Ctrl+PgDn` / `Ctrl+PgUp`, `Ctrl+Tab` / `Ctrl+Shift+Tab` | `Cmd+Shift+]` / `Cmd+Shift+[`, `Cmd+Alt+→` / `Cmd+Alt+←`, `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Files panel | `Ctrl+Shift+E` | `Cmd+Shift+E` |
| Git panel | `Ctrl+Shift+G` | `Cmd+Shift+G` |
| Prompts panel | `Ctrl+Shift+O` | `Cmd+Shift+O` |
| Agent messages panel | `Ctrl+Shift+M` | `Cmd+Shift+M` |
| New terminal (in the current terminal's folder) | `Ctrl+Shift+K` | `Cmd+Shift+K` |
| Focus the pane on that side | `Alt+arrows` | `Ctrl+Alt+arrows` |
| Next tab that needs you | `Ctrl+Shift+U` | `Cmd+Shift+U` |
| Find in terminal | `Ctrl+Shift+F` | `Cmd+F` |
| Zoom in / out / reset (what has the focus; `Ctrl`+wheel: what is under the cursor) | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | `Cmd+=` / `Cmd+-` / `Cmd+0` |
| Rename tab | `F2` | `F2` |
| Refresh the files and git panels | `F5` (never reloads Rift) | `F5` |
| Settings | `Ctrl+,` | `Cmd+,` |
| Copy / paste | `Ctrl+C` (with a selection) / `Ctrl+V` | `Cmd+C` / `Cmd+V` |

All of them can be changed in Settings. On Windows and Linux, `Ctrl+T`, `Ctrl+W` and `Ctrl+F` are left to your
shell and your agents.

## Build from source

Requirements: [Node.js](https://nodejs.org) 22+, [Rust](https://rustup.rs) stable, and on Linux the
[Tauri system packages](https://tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev       # run with live reload
npm test                # frontend tests
cd src-tauri && cargo test
npm run tauri build     # installer for your OS
```

Rift is built with [Tauri 2](https://tauri.app) (Rust) and [xterm.js](https://xtermjs.org), with
[Solid](https://www.solidjs.com) for the UI. `CLAUDE.md` describes the architecture and the design decisions.

## License

[Apache License 2.0](LICENSE)
