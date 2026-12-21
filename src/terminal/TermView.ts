import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Channel, invoke } from "@tauri-apps/api/core";
import "@xterm/xterm/css/xterm.css";
import { cwdFromOsc7, cwdFromOsc9, hyperlinkAction } from "./osc";
import { fileUrlPath, quotePath, rowPaths, type Row } from "./paths";
import { IS_MAC } from "../platform";
import { draggingOut, ownDrop } from "../panels/dragOut";
import { isInterruptKey } from "../tabs/agent";

export type AgentSession = { harness: string; session_id: string };

/** Visual settings, applied at creation and live from the settings page. */
export type TermLook = { theme: ITheme; fontSize: number; fontFamily: string };

/** Drag type of a path dragged from Rift's files panel; dropped on a terminal, it is typed in. */
export const PATH_DRAG_TYPE = "application/x-rift-path";
export const PROMPT_DRAG_TYPE = "application/x-rift-prompt";

type TermEvents = {
  onTitle(title: string): void;
  /** The folder, at every prompt (OSC 9;9 from PowerShell and cmd, OSC 7 from bash/zsh). */
  onCwd(cwd: string): void;
  /** Whether an agent (Claude...) runs in this tab: Shift+Enter then inserts a new line. */
  isAgent(): boolean;
  /** What a paste without text (an image) sends: the running agent's image paste key (Ctrl+V by default). */
  imagePasteKey(): string;
  /** Esc or Ctrl+C pressed: an agent may be interrupted (no hook reports it; `agent_running` tells). */
  onInterrupt(): void;
  /** Ask before opening a printed hyperlink (setting `confirmLinks`). */
  confirmLinks(): boolean;
  /** Ctrl+click on a path printed in the terminal, or a file:// link. */
  openPath(path: string): void;
};

/** The key that makes a click open a link: Ctrl, Cmd on macOS (Ctrl+click is its right click). */
const linkKey = (e: MouseEvent) => (IS_MAC ? e.metaKey : e.ctrlKey);

/** How a shell starts (`TermView.start`). */
export type StartOptions = {
  agent?: AgentSession;
  startAgent?: string;
  shell?: string;
  clone?: { url: string; name: string };
  admin?: boolean;
};

/**
 * One tab's terminal. Stays mounted for the tab's lifetime: switching tabs only hides/shows it.
 * Uses xterm's DOM renderer on purpose: WebGL context creation made tab switching 3-4x slower (npm run bench).
 */
export class TermView {
  readonly el = document.createElement("div");
  ptyId = -1;
  // Resolves once the shell is attached. Input waits on it: the spare shell's replayed startup
  // output asks for the cursor position before pty_open returns, and that answer must not be lost.
  private pty: Promise<number>;
  private attached!: (id: number) => void;
  readonly term: Terminal;
  private fit = new FitAddon();
  private search = new SearchAddon();
  private serializer = new SerializeAddon();

  constructor(host: HTMLElement, events: TermEvents, look: TermLook) {
    this.term = new Terminal({
      scrollback: 10000,
      ...look,
      // OSC 8 hyperlinks (agents print them). xterm's own handler opened them on a plain click after a confirm.
      linkHandler: {
        activate: (e, uri) => {
          // A file:// link opens like a printed path (never run): no question.
          const path = fileUrlPath(uri);
          if (path) return linkKey(e) && events.openPath(path);
          const action = hyperlinkAction(linkKey(e), uri, events.confirmLinks());
          if (action === "ignore") return;
          if (action === "ask" && !confirm(`Open this link in the browser?\n\n${uri}`)) return;
          invoke("open_url", { url: uri });
        },
      },
    });
    this.pty = new Promise((resolve) => (this.attached = resolve));
    this.el.className = "term";
    host.appendChild(this.el);
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(this.serializer);
    // Ctrl+click opens a link, like VS Code and Windows Terminal: a plain click must not open pages by accident.
    this.term.loadAddon(new WebLinksAddon((e, url) => linkKey(e) && invoke("open_url", { url })));
    // Printed paths (`C:\x\y.ts`, `/var/x`, file://), the same way. xterm asks only for the line under the mouse;
    // the rows around it for a path wrapped onto two rows.
    this.term.registerLinkProvider({
      provideLinks: (y, done) => {
        const row = (i: number): Row => {
          const line = this.term.buffer.active.getLine(i - 1);
          return { text: line?.translateToString(true) ?? "", wrapped: !!line?.isWrapped };
        };
        done(
          rowPaths([row(y - 1), row(y), row(y + 1)], this.term.cols).map((p) => ({
            range: { start: { x: p.start.col + 1, y: y + p.start.row }, end: { x: p.end.col + 1, y: y + p.end.row } },
            text: p.path,
            activate: (e) => linkKey(e) && events.openPath(p.path),
          })),
        );
      },
    });
    this.term.open(this.el);
    this.term.onTitleChange(events.onTitle);
    // Folder reports: OSC 9;9 from PowerShell, OSC 7 from bash/zsh.
    for (const [code, parse] of [
      [9, cwdFromOsc9],
      [7, cwdFromOsc7],
    ] as const) {
      this.term.parser.registerOscHandler(code, (data) => {
        const cwd = parse(data);
        if (cwd) events.onCwd(cwd);
        return cwd !== undefined;
      });
    }
    // Full-screen apps (vim, Claude Code with "tui": "fullscreen") draw on the alternate screen, which has no
    // scrollback: the scrollbar would only show a full, useless thumb. Hidden there; the app scrolls itself.
    this.term.buffer.onBufferChange((b) => this.el.classList.toggle("alt-screen", b.type === "alternate"));
    this.term.onData((data) => this.write(data));
    this.term.onResize(({ cols, rows }) => this.pty.then((id) => invoke("pty_resize", { id, cols, rows })));
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      if (isInterruptKey(e, this.term.hasSelection())) events.onInterrupt();
      // Agents (Claude Code) take Esc+Enter as "new line"; a plain Enter would send the prompt.
      if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && events.isAgent()) {
        this.write("\x1b\r");
        return false;
      }
      if (!e.ctrlKey || e.shiftKey || e.altKey) return true;
      const key = e.key.toLowerCase(); // "C" with Caps Lock on
      if (key === "c" && this.term.hasSelection()) {
        navigator.clipboard.writeText(this.term.getSelection());
        this.term.clearSelection();
        return false;
      }
      // Let the browser fire its paste event, which xterm turns into input. On macOS Cmd+V pastes: Ctrl+V goes
      // to the shell like any other key.
      return key !== "v" || IS_MAC;
    });
    // A paste without text (an image): send the agent's image paste key, then it reads the clipboard itself
    // (Claude Code: Alt+V on Windows, Ctrl+V elsewhere; from its harness).
    this.el.addEventListener(
      "paste",
      (e) => {
        if (!e.clipboardData?.getData("text/plain")) this.write(events.imagePasteKey());
      },
      true,
    );
    // Paths dragged from the files panel (one per line; on Windows its drag out to other programs, `ownDrop`) are typed
    // in at the cursor (quoted when needed); a prompt from the prompts panel is pasted as is.
    this.el.addEventListener("dragover", (e) => {
      const types = e.dataTransfer?.types ?? [];
      if (types.includes(PATH_DRAG_TYPE) || types.includes(PROMPT_DRAG_TYPE) || (draggingOut() && types.includes("Files")))
        e.preventDefault();
    });
    this.el.addEventListener("drop", (e) => {
      const files = [...(e.dataTransfer?.files ?? [])].map((f) => f.name);
      const path = ownDrop(files)?.join("\n") || e.dataTransfer?.getData(PATH_DRAG_TYPE);
      const text = path ? path.split("\n").map(quotePath).join(" ") + " " : e.dataTransfer?.getData(PROMPT_DRAG_TYPE);
      if (!text) return;
      e.preventDefault();
      this.paste(text);
    });
  }

  /** Pastes `text` into the shell or agent (bracketed paste when enabled), without pressing Enter. */
  paste(text: string) {
    this.term.paste(text);
    this.term.focus();
  }

  /** Types `text` as the agent's next prompt and sends it, without taking the focus (agent messaging). */
  submit(text: string) {
    this.term.paste(text);
    // Enter apart from the paste: an agent reading the paste and Enter in one chunk may take Enter as a newline.
    setTimeout(() => this.write("\r"), 200);
  }

  private write(data: string) {
    this.pty.then((id) => invoke("pty_write", { id, data }));
  }

  /**
   * Opens the shell in `cwd`. With `agent`, the shell starts by resuming that agent session;
   * with `startAgent` (harness id), by starting a new one; with `clone`, by cloning that repository into
   * `cwd`/`name` and going in it. `admin`: as administrator (Windows sudo).
   */
  async start(cwd?: string, o: StartOptions = {}) {
    this.fit.fit();
    const onData = new Channel<ArrayBuffer>();
    onData.onmessage = (buf) => this.term.write(new Uint8Array(buf));
    this.ptyId = await invoke<number>("pty_open", {
      cwd,
      ...o,
      cols: this.term.cols,
      rows: this.term.rows,
      onData,
    });
    this.attached(this.ptyId);
  }

  /** Finds `text` in the scrollback; returns whether it was found. */
  find(text: string, backwards = false): boolean {
    return backwards ? this.search.findPrevious(text) : this.search.findNext(text);
  }

  /** The last lines of the terminal, colors included, to show again after a restart. */
  snapshot(lines = 2000): string {
    return this.serializer.serialize({ scrollback: lines });
  }

  /** Writes a saved history back, before the shell's own output. */
  restoreSnapshot(data: string) {
    this.term.write(`${data}\r\n\x1b[2m── restored ──\x1b[0m\r\n`);
  }

  focus() {
    this.term.focus();
  }

  endFind() {
    this.search.clearDecorations();
    this.term.clearSelection();
    this.term.focus();
  }

  show() {
    this.el.style.display = "";
    this.fit.fit(); // no-op unless the window was resized while hidden
    this.term.focus();
  }

  hide() {
    this.el.style.display = "none";
  }

  refit() {
    this.fit.fit();
  }

  /** Theme and font. A font change alters the cell size: the caller refits and resizes hidden tabs. */
  setLook(look: TermLook) {
    this.term.options.theme = look.theme;
    this.term.options.fontSize = look.fontSize;
    this.term.options.fontFamily = look.fontFamily;
  }

  /** For hidden tabs (they cannot measure themselves): take the visible tab's size. */
  resizeTo(cols: number, rows: number) {
    if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
  }

  dispose() {
    // Through the promise: a tab closed while its shell still opens closes it once it is there.
    this.pty.then((id) => invoke("pty_close", { id }));
    this.term.dispose();
    this.el.remove();
  }
}
