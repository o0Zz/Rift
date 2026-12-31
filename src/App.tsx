import { batch, createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { onAction, sendNotification } from "@tauri-apps/plugin-notification";
import { TermView } from "./terminal/TermView";
import { createRefit } from "./terminal/refit";
import { neighbour } from "./tabs/nav";
import { actionFor, DEFAULTS, isReloadKey, mergeSettings, toSave, toggledTheme, type Action, type Settings } from "./settings/settings";
import { createLook } from "./settings/look";
import { createZoom } from "./settings/zoom";
import { SettingsPage } from "./settings/SettingsPage";
import { startUpdates, type Updater } from "./update";
import { IS_WINDOWS } from "./platform";
import { displayTitle, nextNeedingAttention, tabIn, visualOrder, type TabFilter } from "./tabs/layout";
import { INTERRUPT_CHECK_MS, needsAttention, shouldNotify, statusAfterInterrupt, type Status } from "./tabs/agent";
import { createGroups } from "./tabs/groups";
import { createOpeners } from "./tabs/openers";
import { Tab, type NewTabOptions } from "./tabs/Tab";
import { Shell } from "./tabs/Shell";
import { createSessionSave, saveHistories, type Restored, type SavedTab } from "./tabs/session";
import { createGitWatch } from "./tabs/gitWatch";
import { TopBar } from "./tabs/TopBar";
import { createDocs, mayDiscard } from "./docs/docs";
import { Sidebar } from "./tabs/Sidebar";
import type { Limit, Limits } from "./tabs/usage";
import { Explorer } from "./panels/Explorer";
import { folderName, isUnder, repoPath } from "./paths";
import { cloneBase } from "./tabs/clone";
import { GitPanel } from "./panels/GitPanel";
import { Prompts } from "./panels/Prompts";
import { Messages } from "./panels/Messages";
import { Search } from "./panels/Search";
import { createMessaging, type McpCall } from "./messages/messaging";
import { createPromptStore } from "./panels/promptStore";
import { Resizer } from "./ui/Resizer";
import { Panes, paneBeside } from "./panels/PaneTree";
import { createConsoles } from "./panels/Consoles";
import { DEFAULT_PANES, index, isGroup, isShown, isTerminal, MAIN, mergePanes, show as showPanel, toggle, type Pane, type PanelId } from "./panels/panes";
import { FindBar } from "./ui/FindBar";
import { plural } from "./ui/plural";
import { ChoiceDialog } from "./ui/ChoiceDialog";
import { PromptDialog } from "./ui/PromptDialog";
import "./App.css";

type Integration = {
  id: string;
  name: string;
  detected: boolean;
  installed: boolean;
  setup: string;
  /** Sent for a Ctrl+V of an image in a shell running this agent. */
  image_paste_key: string;
};
/** An agent used here, and whether it runs Rift's MCP server (agent messaging). */
type McpAgent = { id: string; name: string; installed: boolean };
type AgentStatus = { pty: number; harness: string; status: Status | null; message: string | null };
type AgentUsage = { pty: number; context: number | null } & { [K in keyof Limits]: Limit | null };

function App() {
  let host!: HTMLDivElement;
  let panesEl!: HTMLDivElement;
  const [tabs, setTabs] = createSignal<Tab[]>([]);
  const grouping = createGroups({ tabs, setTabs, closeTab: (tab) => closeTab(tab) });
  const { groups, setGroups } = grouping;
  const [active, setActive] = createSignal<Tab>();
  const [missing, setMissing] = createSignal<Integration[]>([]);
  const [agents, setAgents] = createSignal<Integration[]>([]);
  const [shells, setShells] = createSignal<{ id: string; name: string }[]>([]);
  invoke<{ id: string; name: string }[]>("shell_profiles").then(setShells);
  const [update, setUpdate] = createSignal<{ version: string; restart: () => Promise<void> }>();
  // Plan limits from the latest status line (they are per account, not per tab).
  const [limits, setLimits] = createSignal<Limits>({});
  // From Tauri's window events: document.hasFocus() is not reliable in WebView2.
  const [windowFocused, setWindowFocused] = createSignal(true);
  const [settings, setSettings] = createSignal<Settings>(DEFAULTS);
  // The default shell (settings) is the backend's: spare shells start with it.
  createEffect(on(() => settings().shell, (id) => invoke("shell_set_default", { id: id || null }), { defer: true }));
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [finding, setFinding] = createSignal(false);
  // Ctrl+Shift+F: the Search panel shows and its box takes the focus; text selected then (one line) is searched.
  const [searchAsk, setSearchAsk] = createSignal<{ text: string }>();
  // The last shell the user typed in: Find searches it (a terminal panel's shell, or the tab's own).
  let focusedShell: Shell | undefined;
  const [filter, setFilter] = createSignal<TabFilter>("all");
  const [renameRequest, setRenameRequest] = createSignal<{ tab: Tab }>();
  // The top bar follows the active tab one frame later: the switch frame only shows the new terminal.
  const [barTab, setBarTab] = createSignal<Tab>();
  createEffect(() => {
    const tab = active();
    requestAnimationFrame(() => setBarTab(tab));
  });
  /** A tab restarting as administrator (new tab → old one): the old one closes once the new shell is up. */
  const replacing = new WeakMap<Tab, Tab>();
  let updater: Updater | undefined;

  // Window title: version, plus how many tabs need the user ("Rift 1.2.3+4 — 2 waiting").
  const [version, setVersion] = createSignal("");
  getVersion().then(setVersion);
  createEffect(() => {
    if (!version()) return;
    const waiting = tabs().filter(needsAttention).length;
    getCurrentWindow().setTitle(`Rift ${version()}${waiting ? ` — ${waiting} waiting` : ""}`);
  });
  const { theme, systemIsDark, look } = createLook(settings);
  // Live: theme/font changes reach every terminal. A font change alters the cell size, so the
  // visible tab refits now and hidden ones in idle time (same path as a panel resize).
  // Tracks only the three values (editing a shortcut or adding a tab must not re-render every terminal).
  createEffect(
    on(
      [theme, () => settings().fontSize, () => settings().fontFamily],
      () => {
        const l = look();
        for (const t of tabs()) t.view.setLook(l);
        for (const v of consoles.views()) v.setLook(l);
        refitAll();
      },
      { defer: true },
    ),
  );

  const saveSettings = () => invoke("settings_save", { value: toSave(settings()) });
  function changeSettings(s: Settings) {
    setSettings(s);
    saveSettings();
  }

  // Panels in one tree of splits, the same for every tab; the tab's own terminal is one of its leaves ("main").
  const [panes, setLayout] = createSignal<Pane>(DEFAULT_PANES);
  // Full screen (F11): the tab's terminal and documents alone in the window, itself full screen. Not a layout:
  // nothing of it is saved, and any change to the layout (a panel asked for) leaves it.
  const [fullScreen, setFullScreen] = createSignal(false);
  const setPanes = (next: Pane) => batch(() => (setFullScreen(false), setLayout(next)));
  const seen = (): Pane => (fullScreen() ? { id: MAIN, panels: ["main"], shown: "main" } : panes());
  const shown = (id: PanelId) => isShown(seen(), id);
  createEffect(
    on(
      fullScreen,
      (full) => {
        getCurrentWindow().setFullscreen(full);
        active()?.shown.focus(); // its pane was built again around it
      },
      { defer: true },
    ),
  );
  const [tabsWidth, setTabsWidth] = createSignal(240);
  // Prompts prepared in advance, for the repo (else the folder) the panels show.
  const prompts = createPromptStore(() => panelTab()?.root ?? panelTab()?.cwd);
  // While a panel edge is dragged the terminal is not re-wrapped (100+ ms each): only on release.
  let dragging = false;
  const onDragging = (d: boolean) => {
    dragging = d;
    if (!d) refitAll();
  };
  // The tab the side panels show. Follows the active tab only once it stays put for a moment,
  // so holding Ctrl+PgDn never makes the panels load each tab it passes.
  const [panelTab, setPanelTab] = createSignal<Tab>();
  let panelTimer = 0;
  createEffect(() => {
    const tab = active();
    clearTimeout(panelTimer);
    panelTimer = setTimeout(() => {
      const root = tab?.root;
      const same = root === panelTab()?.root;
      setPanelTab(tab);
      git.panelTabChanged(root, same);
    }, 150);
  });
  const git = createGitWatch({ panelShows: (root) => shown("git") && panelTab()?.root === root });
  const [filesRefresh, setFilesRefresh] = createSignal(0); // bumped to reload the files panel (F5, an agent done)
  // Keep the spare shell in the active tab's folder, so a new tab there (which opens in the same
  // folder) is instant. Only once the tab and its folder stay put: each move costs a shell start.
  let prewarmTimer = 0;
  createEffect(() => {
    const cwd = active()?.cwd;
    clearTimeout(prewarmTimer);
    prewarmTimer = setTimeout(() => invoke("pty_prewarm", { cwd: cwd ?? null }), 1000);
  });
  const session = createSessionSave({ tabs, active, groups, panes, tabsWidth });
  /** Before Rift closes or restarts for an update: the session and every shell tab's history, on disk. */
  const saveAll = () => session.flush().then(() => saveHistories(tabs()));

  /** A finished agent the user has now seen goes back to the plain agent icon after a moment. */
  function fadeDoneWhenSeen(tab: Tab) {
    for (const shell of tab.shells) {
      if (shell.status !== "done") continue;
      setTimeout(() => {
        if (shell.status === "done" && active() === tab && windowFocused()) shell.status = "idle";
      }, 3000);
    }
  }

  function activate(tab: Tab) {
    const t0 = performance.now();
    const left = active();
    if (left && left !== tab) {
      left.shown.hide();
      // Its message counts restart from zero, after the switch (nothing but showing the tab runs on it).
      setTimeout(() => messaging.leave(left));
    }
    tab.shown.show();
    setActive(tab);
    tab.unread = false;
    fadeDoneWhenSeen(tab);
    const g = groups().find((g) => g.id === tab.group);
    if (g?.collapsed) grouping.update(g.id, { collapsed: false });
    if (import.meta.env.DEV) {
      requestAnimationFrame(() => console.debug(`tab switch ${(performance.now() - t0).toFixed(1)} ms`));
    }
  }

  /** A shell's folder, from its prompt: also catches `git checkout` (same cwd, new branch). */
  function onShellCwd(tab: Tab, shell: Shell, cwd: string) {
    // Its first prompt: the elevated shell runs (UAC accepted), the tab it replaces goes.
    const old = shell === tab.main && replacing.get(tab);
    if (old) {
      replacing.delete(tab);
      if (tabs().includes(old)) closeTab(old);
    }
    if (shell === tab.main && shell.cwd !== cwd) tab.filesDir = undefined; // the files panel follows it again
    shell.cwd = cwd;
    readHead(tab, shell === tab.main ? undefined : cwd).then((head) => {
      git.ran(head?.root);
      git.stats(tab);
    });
  }

  /**
   * The tab's repo root and branch, from its pinned git folder or else its main shell's folder (`.git/HEAD`, no
   * process); `cwd` = another shell's.
   */
  function readHead(tab: Tab, cwd?: string) {
    const main = !cwd;
    return invoke<{ root: string; branch: string } | null>("git_head", { cwd: cwd ?? tab.gitDir ?? tab.cwd }).then((head) => {
      if (main) batch(() => ((tab.root = head?.root), (tab.branch = head?.branch)));
      return head;
    });
  }

  /** Every shell of a tab (its own or in a terminal panel) gets the same terminal: agent keys, folder, title. */
  function buildShell(tab: Tab, shell: Shell, el: HTMLElement): Shell {
    shell.view = new TermView(
      el,
      {
        onTitle: (v) => (shell.title = v),
        onCwd: (cwd) => onShellCwd(tab, shell, cwd),
        isAgent: () => !!shell.agent,
        imagePasteKey: () => agents().find((a) => a.id === shell.agent)?.image_paste_key ?? "\x16",
        onInterrupt: () => {
          if (shell.status !== "working" && shell.status !== "blocked") return;
          setTimeout(async () => {
            const running = await invoke<boolean | null>("agent_running", { pty: shell.view.ptyId });
            shell.status = statusAfterInterrupt(shell.status, running);
          }, INTERRUPT_CHECK_MS);
        },
        confirmLinks: () => settings().confirmLinks,
        // Anything may print a path: a folder opens in the file manager, a file in the tab like a Markdown link
        // (not text = shown in the file manager, never run).
        openPath: async (path) => {
          if (await invoke<boolean>("fs_is_dir", { path })) invoke("fs_open", { path });
          else docs.open(path, tab, true);
        },
      },
      look(),
    );
    shell.view.el.addEventListener("focusin", () => (focusedShell = shell));
    return shell;
  }

  /** The tab and shell running pty `pty`. */
  function shellOf(pty: unknown): { tab: Tab; shell: Shell } | undefined {
    for (const tab of tabs()) {
      const shell = tab.shells.find((s) => s.view.ptyId === pty);
      if (shell) return { tab, shell };
    }
  }

  /**
   * New tabs open right after the active one, in its group, its folder and with its shell. A `saved` tab is
   * restored as it was. With `opts.behind`, the new tab opens after that tab and stays in the background
   * (started by an agent).
   */
  function newTab(
    saved?: SavedTab,
    opts: NewTabOptions = {},
  ): Promise<Tab> {
    const tab = new Tab();
    // The tab it is opened from, which it takes after.
    const from = saved || opts.alone ? undefined : active();
    const cwd = saved ? saved.cwd : (opts.cwd ?? from?.cwd);
    tab.main.title = saved?.title ?? "shell";
    tab.name = saved?.ui?.name ?? opts.name;
    tab.color = saved?.ui?.color;
    tab.group = saved ? saved.ui?.group : (opts.group ?? from?.group);
    // Like the folder, a new tab keeps the shell of the tab it was opened from.
    tab.shell = saved ? saved.ui?.shell : (opts.shell ?? from?.shell);
    tab.gitDir = saved?.ui?.gitDir;
    if (saved?.ui?.snap) tab.snap = saved.ui.snap;
    // Restored documents are read only when first shown.
    if (saved?.ui?.docs?.length) {
      tab.docs = saved.ui.docs.map((path) => docs.make(tab, path));
      tab.current = Math.min(saved.ui.doc ?? -1, tab.docs.length - 1);
    }
    tab.admin = opts.admin;
    buildShell(tab, tab.main, host);
    if (cwd) onShellCwd(tab, tab.main, cwd);
    if (opts.replaces) replacing.set(tab, opts.replaces);
    if (tab.current >= 0) tab.view.hide(); // a restored document is shown instead

    const list = [...tabs()];
    const after = list.indexOf((opts.behind ?? from)!);
    list.splice(after < 0 ? list.length : after + 1, 0, tab);
    if (opts.behind) {
      // Hidden, it cannot measure itself: it takes the visible terminal's size, so its shell starts at it.
      tab.view.hide();
      const shown = active()?.view.term;
      if (shown) tab.view.resizeTo(shown.cols, shown.rows);
      setTabs(list);
    } else {
      setTabs(list);
      activate(tab);
    }
    // A restored shell tab shows its previous history first. Not agent tabs: resuming redisplays the session.
    const history =
      saved?.ui?.snap && !saved.agent
        ? invoke<string | null>("scrollback_load", { id: saved.ui.snap }).catch(() => null)
        : Promise.resolve(null);
    return history
      .then((h) => h && tab.view.restoreSnapshot(h))
      .then(() =>
        tab.view.start(cwd, { agent: saved?.agent, startAgent: opts.startAgent, shell: tab.shell, clone: opts.clone, admin: opts.admin }),
      )
      .then(session.save) // the pty id is not reactive
      .catch((e) => void (tab.main.title = `error: ${e}`))
      .then(() => tab);
  }

  // "Open in Rift" on a folder a tab is already in: that tab is shown and the user picks it or a new one.
  const [openAsk, setOpenAsk] = createSignal<{ dir: string; tab: Tab }>();
  function openHere(dir: string) {
    const there = tabIn(visualOrder(tabs(), groups()), active(), dir);
    if (!there) return void newTab(undefined, { cwd: dir, alone: true });
    activate(there);
    setOpenAsk({ dir, tab: there });
  }

  async function restore() {
    const saved = await invoke<Restored>("session_restore");
    setGroups(saved.layout?.groups ?? []);
    setPanes(mergePanes(saved.layout?.panes));
    if (saved.layout?.widths?.tabs) setTabsWidth(saved.layout.widths.tabs);
    const starts = batch(() => (saved.tabs.length ? saved.tabs : [undefined]).map(newTab));
    const list = tabs();
    activate(list[Math.min(saved.active, list.length - 1)]);
    await Promise.all(starts);
    session.restored();
    // Some tabs were not restored: their histories stay, and the user hears about it (backups hold the file).
    if (saved.problem) alert(`Rift could not restore every tab: ${saved.problem}`);
    else invoke("scrollback_prune", { keep: tabs().map((t) => t.snap) });
    // Launched from Explorer's "Open in Rift": that folder opens as a new tab, after the restored ones.
    const dir = await invoke<string | null>("startup_dir");
    if (dir) openHere(dir);
  }

  function closeTab(tab: Tab, force = false) {
    const order = visualOrder(tabs(), groups());
    const i = order.indexOf(tab);
    if (i < 0) return;
    if (!force && !mayDiscard(tab.docs)) return;
    tab.docs.forEach((d) => d.dispose());
    consoles.dropTab(tab);
    tab.view.dispose();
    const rest = order.filter((t) => t !== tab);
    setTabs(tabs().filter((t) => t !== tab));
    if (rest.length === 0) {
      getCurrentWindow().close();
    } else if (active() === tab) {
      activate(rest[Math.min(i, rest.length - 1)]);
    }
  }

  const docs = createDocs({ host: () => host, active, single: () => settings().docs === "single" });

  /** The external editor (Settings → General) on `path`, or empty, in the active tab's folder. */
  function openEditor(path?: string) {
    invoke("editor_open", { editor: settings().editor, path, cwd: active()?.cwd }).catch((e) =>
      alert(`Could not open the editor: ${e}`),
    );
  }

  function step(dir: 1 | -1) {
    const order = visualOrder(tabs(), groups());
    const cur = active();
    if (order.length < 2 || !cur) return;
    activate(order[neighbour(order.indexOf(cur), order.length, dir)]);
  }

  const openers = createOpeners({ active, activate, newTab: (opts) => newTab(undefined, opts) });
  const refitAll = createRefit({ active, order: () => visualOrder(tabs(), groups()), panelViews: () => consoles.views() });

  function togglePanel(id: PanelId) {
    setPanes(toggle(panes(), id));
  }

  // "Show history" in the files panel: the git panel shows that file's commits (a new object re-asks the same file).
  const [historyAsk, setHistoryAsk] = createSignal<{ file: string }>();
  function showHistory(path: string) {
    const root = panelTab()?.root;
    const file = root && repoPath(root, path);
    if (!file) return;
    setPanes(showPanel(panes(), "git"));
    setHistoryAsk({ file });
  }

  /** The tab's git (panel, branch, stats) follows `dir` instead of its terminal's folder; undefined = the terminal's. */
  async function pinGit(tab: Tab, dir: string | undefined) {
    if (dir && !(await invoke("git_head", { cwd: dir }))) return alert(`${dir} is not in a git repository.`);
    tab.gitDir = dir;
    await readHead(tab);
    git.stats(tab);
  }

  let sizes: ResizeObserver | undefined; // refits the terminals when their area changes size
  const consoles = createConsoles({
    panes,
    setPanes,
    tabs,
    active,
    create: (tab, place, el) => buildShell(tab, new Shell(place), el),
    look,
    sizes: () => sizes,
  });
  const panelName = (id: PanelId) =>
    isTerminal(id) ? `Terminal ${id.slice(5)}` : ({ explorer: "Files", search: "Search", git: "Git", prompts: "Prompts", messages: "Messages", main: "Terminal" } as const)[id];

  // Agent messaging: whether its MCP server is in the agents' configs (Settings), and the messages themselves.
  const [mcp, setMcp] = createSignal<McpAgent[]>();
  const messagingOn = () => (mcp() ? mcp()!.some((a) => a.installed) : undefined);
  const refreshMcp = () => invoke<McpAgent[]>("mcp_status").then(setMcp);
  async function setMessaging(on: boolean) {
    try {
      await invoke("mcp_set", { on });
    } finally {
      await refreshMcp();
    }
  }
  const messaging = createMessaging({
    enabled: () => !!messagingOn(),
    tabs,
    shellOf,
    agents,
    startAgent: (from, o) =>
      newTab(undefined, { cwd: o.cwd, name: o.name, group: from.group, startAgent: o.agent, shell: from.shell, behind: from }),
    worktree: (from, branch) => openers.addWorktree(from.root, branch),
  });

  // Folders an agent finished in while the files panel showed another one: its kept listing is re-read when it
  // shows them again.
  const staleFiles = new Set<string>();
  createEffect(
    on(
      () => shown("explorer") && panelTab()?.filesRoot,
      (root) => root && staleFiles.delete(root) && setFilesRefresh(filesRefresh() + 1),
      { defer: true },
    ),
  );

  function onAgentStatus({ pty, harness, status, message }: AgentStatus) {
    const hit = shellOf(pty);
    if (!hit) return;
    const { tab, shell } = hit;
    batch(() => {
      shell.status = status ?? undefined;
      shell.agent = status ? harness : undefined;
      if (!status) shell.context = undefined;
    });
    messaging.statusChanged(pty);
    git.stats(tab); // an agent at work changes files
    // It may have run `git init` or switched branches: no prompt came back to show it.
    if (shell.status === "done" && tab.cwd) readHead(tab);
    // In the repo the git panel shows (any tab): it reloads to show the agent's changes, a commit included.
    git.ran(tab.root);
    // Same for the files panel when it shows the agent's folder: it may have created or deleted files.
    if (shell.status === "done" && tab.filesRoot) {
      if (tab.filesRoot === panelTab()?.filesRoot && shown("explorer")) setFilesRefresh(filesRefresh() + 1);
      else staleFiles.add(tab.filesRoot);
    }
    // A terminal panel's shell is in front only while its panel is shown.
    const visible = active() === tab && windowFocused() && (shell.place === "main" || shown(shell.place));
    if (visible) fadeDoneWhenSeen(tab);
    if (!shouldNotify(shell.status, visible)) return;
    tab.unread = true;
    if (!windowFocused()) getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
    const title = displayTitle({ name: tab.name, title: shell.title, cwd: shell.cwd, status: shell.status });
    sendNotification({
      id: ++notificationId,
      title: `${shell.status === "done" ? "✓" : "■"} ${title}`,
      body: shell.status === "done" ? "Agent finished" : message || "Agent needs your input",
      extra: { pty }, // brought back by a click (onAction) to open this shell
    });
  }

  let notificationId = 0;

  /** A click on a notification: bring Rift to the front on the shell it was about. */
  async function openNotifiedTab(pty: unknown) {
    const win = getCurrentWindow();
    await win.unminimize();
    await win.show();
    await win.setFocus();
    showShell(pty);
  }

  /** Brings the shell running pty `pty` in front: its tab, and its terminal panel if it is in one. */
  function showShell(pty: unknown) {
    const hit = shellOf(pty);
    if (!hit) return;
    activate(hit.tab);
    if (hit.shell.place !== "main") consoles.reveal(hit.shell.place);
  }

  async function checkIntegrations() {
    // Only the agents used on this machine (their config folder exists) are offered.
    const used = (await invoke<Integration[]>("agent_integrations")).filter((i) => i.detected);
    setAgents(used);
    setMissing(used.filter((i) => !i.installed));
  }

  async function enable(id: string) {
    try {
      await invoke("agent_install", { id });
      await checkIntegrations();
    } catch (e) {
      alert(`Could not enable integration: ${e}`);
    }
  }

  const zoomFocused = createZoom({ settings, setSettings, save: saveSettings });

  // One handler per shortcut action (a missing one does not compile).
  const shortcuts: Record<Action, () => void> = {
    newTab: () => newTab(),
    closeTab: () => active() && closeTab(active()!),
    nextTab: () => step(1),
    prevTab: () => step(-1),
    toggleFiles: () => togglePanel("explorer"),
    toggleGit: () => togglePanel("git"),
    togglePrompts: () => togglePanel("prompts"),
    toggleMessages: () => togglePanel("messages"),
    newTerminal: () => consoles.open(),
    openEditor: () => openEditor(),
    focusLeft: () => focusPane("left"),
    focusRight: () => focusPane("right"),
    focusUp: () => focusPane("up"),
    focusDown: () => focusPane("down"),
    settings: () => setSettingsOpen(true),
    find: () => setFinding(true),
    search: () => {
      setPanes(showPanel(panes(), "search"));
      // xterm draws its own selection: the page's one is empty in a terminal.
      const inTerminal = active() && document.activeElement?.closest(".xterm");
      const text = (inTerminal ? findTarget().term.getSelection() : String(getSelection())).trim();
      setSearchAsk({ text: text.includes("\n") ? "" : text });
    },
    renameTab: () => active() && setRenameRequest({ tab: active()! }),
    zoomIn: () => zoomFocused(1),
    zoomOut: () => zoomFocused(-1),
    zoomReset: () => zoomFocused(0),
    fullScreen: () => setFullScreen(!fullScreen()),
    refreshPanels: () => {
      const tab = panelTab();
      if (tab?.cwd) readHead(tab);
      git.reloadNow(tab?.root);
      setFilesRefresh(filesRefresh() + 1);
    },
    nextAttention: () => {
      const next = nextNeedingAttention(visualOrder(tabs(), groups()), active());
      if (next) activate(next);
    },
  };

  function onKey(e: KeyboardEvent) {
    // Never reload the app (it would restart every shell). A terminal still gets the key: xterm reads it anyway.
    if (isReloadKey(e)) e.preventDefault();
    if (settingsOpen()) return; // the settings page owns the keyboard (shortcut recording, Esc)
    const action = actionFor(e, settings().keys);
    if (!action) return;
    // In the files panel, F2 renames the selected file (as in File Explorer), not the tab.
    if (action === "renameTab" && e.key === "F2" && (e.target as Element).closest?.(".explorer")) return;
    // In a document, Find is the editor's own (CodeMirror's search).
    if (action === "find" && (e.target as Element).closest?.(".doc")) return;
    // Capture phase: handled before xterm sees the key.
    e.preventDefault();
    e.stopPropagation();
    shortcuts[action]();
  }

  onMount(() => {
    window.addEventListener("keydown", onKey, true);
    // A file dropped where nothing takes it (only the files panel does) would open in place of Rift, ending every shell.
    const refuseFiles = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuseFiles);
    window.addEventListener("drop", refuseFiles);
    const win = getCurrentWindow();
    win.isFocused().then(setWindowFocused);
    const unlisten = [
      win.onFocusChanged(({ payload: focused }) => {
        setWindowFocused(focused);
        if (focused && active()) {
          active()!.unread = false;
          fadeDoneWhenSeen(active()!);
        }
      }),
      listen<number>("pty-exit", (e) => {
        const hit = shellOf(e.payload);
        if (!hit) return;
        // The tab's own shell ends the tab; a terminal panel's shell only leaves its panel.
        // Unsaved documents: asked first, and the tab stays (its shell gone) when the user keeps them.
        if (hit.shell.place === "main") closeTab(hit.tab);
        else consoles.close(hit.shell.place, hit.tab);
      }),
      listen<AgentStatus>("agent-status", (e) => onAgentStatus(e.payload)),
      listen<McpCall>("mcp-call", (e) => messaging.call(e.payload)),
      listen<AgentUsage>("agent-usage", ({ payload: u }) => {
        const hit = shellOf(u.pty);
        if (hit) hit.shell.context = u.context ?? undefined;
        // API-key sessions have no plan limits: keep what a subscription session last reported.
        if (u.fiveHour || u.sevenDay) setLimits({ fiveHour: u.fiveHour ?? undefined, sevenDay: u.sevenDay ?? undefined });
      }),
      // Another `rift.exe <dir>` was launched (Explorer menu): single-instance forwards the folder here.
      listen<string>("open-dir", (e) => openHere(e.payload)),
    ];
    // Closing while agents work or wait would kill them: ask first. Then install a downloaded update.
    const mayClose = () => {
      const busy = tabs()
        .flatMap((t) => t.shells)
        .filter((s) => s.status === "working" || s.status === "blocked").length;
      if (busy && !confirm(`${plural(busy, "agent")} still working or waiting for you. Close Rift anyway?`)) return false;
      return mayDiscard(tabs().flatMap((t) => t.docs));
    };
    const closeRequests = win.onCloseRequested(async (event) => {
      if (!mayClose()) {
        event.preventDefault();
        return;
      }
      await saveAll();
      await updater?.installIfReady();
    });
    // Registered at startup: notifications shown before a listener exists report no click.
    const notificationClicks = onAction((e) => openNotifiedTab(e.notification?.extra?.pty));
    let frame = 0;
    const resize = (sizes = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      if (dragging) return;
      frame = requestAnimationFrame(refitAll);
    }));
    resize.observe(host);
    // Settings first: restored terminals are created with the right theme and font.
    invoke("settings_load")
      .then((saved) => setSettings(mergeSettings(saved)))
      .finally(restore);
    checkIntegrations();
    refreshMcp();
    prompts.load();
    invoke<string[] | null>("bench_dirs").then(async (dirs) => {
      if (!dirs) {
        // Not in dev (would offer the latest release over local work), the bench, nor an isolated profile.
        if (!import.meta.env.DEV && (await invoke<boolean>("updates_allowed"))) updater = startUpdates((version, restart) => setUpdate({
            version,
            // "Restart now" asks what closing the window asks.
            restart: async () => {
              if (!mayClose()) return;
              await saveAll();
              await restart().catch((e) => alert(`Could not install the update: ${e}`));
            },
          }));
        return;
      }
      const bench = await import("./bench");
      bench.run({
        // Alternate between the bench repos so every switch changes repo (worst case for the panels).
        newTab: () => newTab(undefined, dirs.length ? { cwd: dirs[tabs().length % dirs.length], alone: true } : {}),
        views: () => tabs().map((t) => t.view),
        activate: (i) => activate(tabs()[i]),
        setPanels: (open) => {
          for (const id of ["explorer", "git"] as const) if (shown(id) !== open) togglePanel(id);
        },
        openDoc: (i, file) => docs.open(`${dirs[0]}/${file}`, tabs()[i]),
        showsDoc: (i) => tabs()[i].current >= 0,
        openConsoles: async (count) => {
          for (const tab of tabs().slice(0, count)) {
            activate(tab);
            consoles.open();
            await new Promise((r) => setTimeout(r, 300)); // its shell starts
          }
        },
        consoleOf: (i) => consoles.viewOf(tabs()[i]),
      });
    });
    onCleanup(() => {
      window.removeEventListener("keydown", onKey, true);
      unlisten.forEach((u) => u.then((f) => f()));
      notificationClicks.then((l) => l.unregister());
      closeRequests.then((f) => f());
      resize.disconnect();
    });
  });

  function renderPanel(id: PanelId) {
    if (id === "main") return mainEl;
    if (id === "explorer") {
      return (
        <Explorer
          root={panelTab()?.filesRoot}
          refresh={filesRefresh()}
          picked={!!panelTab()?.filesDir}
          onRoot={(dir) => panelTab() && (panelTab()!.filesDir = dir)}
          onUseForGit={(dir) => panelTab() && pinGit(panelTab()!, dir)}
          onOpenFile={(path) => docs.open(path)}
          onEditFile={openEditor}
          onRunFile={(path) => invoke("fs_open", { path }).catch(() => openEditor(path))}
          onHistory={panelTab()?.root ? showHistory : undefined}
          onDeleted={(path) => {
            // Its documents close (asking first about unsaved changes); the git panel shows the deletion.
            for (const tab of tabs()) {
              for (let i = tab.docs.length - 1; i >= 0; i--) if (isUnder(tab.docs[i].path, path)) docs.close(tab, i);
            }
            if (shown("git")) git.reload();
          }}
          onClose={() => togglePanel("explorer")}
        />
      );
    }
    if (id === "search") {
      return (
        <Search
          root={panelTab()?.filesRoot}
          ask={searchAsk()}
          onAsked={() => setSearchAsk(undefined)}
          onOpen={(path, hit) => docs.open(path, undefined, false, hit)}
          onClose={() => togglePanel("search")}
        />
      );
    }
    if (id === "prompts") {
      return (
        <Prompts
          repo={prompts.repo()}
          prompts={prompts.list()}
          onAdd={prompts.add}
          onEdit={prompts.edit}
          onRemove={prompts.remove}
          onMove={prompts.move}
          onSend={(i) => {
            const tab = active();
            const text = prompts.list()[i];
            if (!tab || !text) return;
            if (tab.current >= 0) docs.show(tab, -1);
            tab.view.paste(text);
            prompts.remove(i);
          }}
          onClose={() => togglePanel("prompts")}
        />
      );
    }
    if (id === "messages") {
      return (
        <Messages
          entries={messaging.entries()}
          enabled={messagingOn()}
          onOpen={showShell}
          onClear={messaging.clear}
          onClose={() => togglePanel("messages")}
        />
      );
    }
    if (id === "git") {
      return (
        <GitPanel
          root={panelTab()?.root}
          branch={panelTab()?.branch}
          pinned={panelTab()?.gitDir}
          onUnpin={() => panelTab() && pinGit(panelTab()!, undefined)}
          behind={panelTab()?.stats?.behind}
          agent={agents()[0]?.name}
          pullRebase={settings().pullRebase}
          refresh={git.refresh()}
          onRecheck={() => panelTab()?.cwd && readHead(panelTab()!)}
          showHistory={historyAsk()}
          onHistoryShown={() => setHistoryAsk(undefined)}
          onClose={() => togglePanel("git")}
          onOpenFile={(path) => docs.open(path)}
          onHeadChanged={() => {
            // A switch, commit, pull or push: every tab of this repo shows the new branch and stats.
            const root = panelTab()?.root;
            for (const tab of tabs()) {
              if (!root || tab.root !== root || !tab.cwd) continue;
              readHead(tab);
              git.stats(tab);
            }
          }}
        />
      );
    }
    return consoles.render(id, panelName(id));
  }

  /** What Find searches: the active tab's shell the user last typed in, else its own terminal. */
  function findTarget(): TermView {
    const tab = active()!;
    return focusedShell && tab.shells.includes(focusedShell) ? focusedShell.view : tab.view;
  }

  /** Alt+arrow: focus the pane beside the focused one (the tab's terminal, a panel, a terminal panel). */
  function focusPane(dir: "left" | "right" | "up" | "down") {
    const to = paneBeside(panesEl, dir);
    if (!to) return;
    const group = index(panes()).get(to.dataset.pane!);
    const id = group && isGroup(group) ? group.shown : undefined;
    if (id === "main") active()?.shown.focus();
    else if (id && isTerminal(id)) consoles.view(id)?.focus();
    else (to.querySelector<HTMLElement>("[data-autofocus]") ?? to.querySelector<HTMLElement>("textarea, input, [tabindex]:not([tabindex='-1']), button"))?.focus();
  }

  // The tab's terminal, documents and top bar: one element for the window's life (terminals are never remounted),
  // placed in the group that holds "main".
  const mainEl = (
    <main class="main">
      <TopBar
        tab={barTab()}
        limits={limits()}
        promptsShown={shown("prompts")}
        messages={messagingOn() ? shown("messages") : undefined}
        onToggleMessages={() => togglePanel("messages")}
        gitShown={shown("git")}
        onShowDoc={docs.show}
        onCloseDoc={docs.close}
        onNewTerminal={() => consoles.open()}
        onOpenEditor={() => openEditor()}
        onTogglePrompts={() => togglePanel("prompts")}
        onToggleGit={() => togglePanel("git")}
      />
      <Show when={update()}>
        {(u) => (
          <div class="banner">
            <span>
              Rift <b>{u().version}</b> is ready. It installs when you close Rift, or now:
            </span>
            <button onClick={() => u().restart()}>Restart now</button>
          </div>
        )}
      </Show>
      <For each={missing()}>
        {(i) => (
          <div class="banner">
            <span>
              Enable <b>{i.name}</b> integration: tab status icons, notifications and each tab's session restored
              on restart. {i.setup} Your other settings are kept; a .bak copy is written.
            </span>
            <button onClick={() => enable(i.id)}>Enable</button>
            <button onClick={() => setMissing(missing().filter((m) => m !== i))}>Not now</button>
          </div>
        )}
      </For>
      <div class="terms" ref={host} data-zoom="terminal">
        {/* Own wrapper: a <Show> alone in an element clears all of it when it hides (Solid sets textContent),
            which would erase every tab's terminal. */}
        <div class="contents">
          <Show when={finding() && active()}>
            <FindBar
              find={(text, backwards) => findTarget().find(text, backwards)}
              onClose={() => (findTarget().endFind(), setFinding(false))}
            />
          </Show>
        </div>
      </div>
    </main>
  ) as HTMLElement;

  return (
    <div class="app" classList={{ "full-screen": fullScreen() }}>
      <div class="sidebar-col" style={{ width: `${tabsWidth()}px` }}>
        <Sidebar
          tabs={tabs()}
          groups={groups()}
          active={active()}
          onActivate={activate}
          onClose={closeTab}
          onNewTab={(shell) => newTab(undefined, shell ? { shell } : {})}
          shells={shells()}
          onMoveTab={grouping.move}
          onMoveGroup={grouping.moveGroup}
          onNewGroup={grouping.create}
          onUpdateGroup={grouping.update}
          onDeleteGroup={grouping.remove}
          onCloseGroup={grouping.close}
          filesShown={shown("explorer")}
          onToggleFiles={() => togglePanel("explorer")}
          onOpenSettings={() => setSettingsOpen(true)}
          dark={theme() === "dark"}
          onToggleTheme={() =>
            changeSettings({ ...settings(), theme: toggledTheme(settings().theme, systemIsDark()) })
          }
          filter={filter()}
          onFilter={setFilter}
          agents={agents()}
          onNewWorktree={(tab, agent) => openers.setWorktreeFrom({ tab, agent })}
          onRestartAsAdmin={IS_WINDOWS ? openers.restartAsAdmin : undefined}
          onClone={() => openers.setCloning(true)}
          messages={messaging.counts}
          rename={renameRequest()}
          onFocusTerminal={() => active()?.shown.focus()}
        />
        <Resizer edge="right" size={tabsWidth()} min={160} max={480} onResize={setTabsWidth} onDragging={onDragging} />
      </div>
      <Show when={openers.worktreeFrom()}>
        {(from) => (
          <PromptDialog
            title={`New ${from().agent.name} in a worktree`}
            placeholder="Branch name, e.g. feature/login"
            hint={`A new branch from the current commit, checked out next to the repo in ${folderName(from().tab.root ?? "")}.worktrees/, with a new agent session.`}
            confirm="Create"
            onSubmit={(branch) => openers.newWorktree(from().tab, from().agent, branch)}
            onCancel={() => (openers.setWorktreeFrom(undefined), active()?.shown.focus())}
          />
        )}
      </Show>
      <Show when={openAsk()}>
        {(ask) => (
          <ChoiceDialog
            title="You already have a tab open here"
            hint={`"${displayTitle(ask().tab)}" is in ${ask().tab.cwd}. Use this tab or open a new one?`}
            choices={[
              { label: "Use this tab", primary: true, onClick: () => (openAsk()?.tab.shown.focus(), setOpenAsk(undefined)) },
              { label: "Open a new tab", onClick: () => (newTab(undefined, { cwd: ask().dir, alone: true }), setOpenAsk(undefined)) },
            ]}
            onCancel={() => (setOpenAsk(undefined), active()?.shown.focus())}
          />
        )}
      </Show>
      <Show when={openers.cloning()}>
        <PromptDialog
          title="Clone a repository"
          placeholder="https://github.com/user/repo.git"
          hint={`Into ${cloneBase(active() ?? {}) ?? "your home folder"}, in a new tab that then stands in the clone. To clone elsewhere, add a folder after the URL, as with git clone.`}
          confirm="Clone"
          onSubmit={openers.cloneRepo}
          onCancel={() => (openers.setCloning(false), active()?.shown.focus())}
        />
      </Show>
      <Show when={settingsOpen()}>
        <SettingsPage
          settings={settings()}
          onChange={changeSettings}
          onClose={() => (setSettingsOpen(false), active()?.shown.focus())}
          onCheckUpdate={updater && updater.checkNow}
          mcp={mcp()}
          onMessaging={setMessaging}
        />
      </Show>
      <Panes root={seen()} onChange={setPanes} name={panelName} render={renderPanel} onDragging={onDragging} ref={(el) => (panesEl = el)} />
    </div>
  );
}

export default App;
