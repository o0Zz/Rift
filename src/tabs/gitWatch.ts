import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import type { GitStats, Tab } from "./Tab";

/**
 * When the git panel reloads and the tabs' git stats refresh: on events (a prompt, an agent, a click), never on
 * a tab switch, a timer or a watcher. `panelShows(root)`: the git panel is open on that repo.
 */
export function createGitWatch(o: { panelShows(root: string): boolean }) {
  // Repos where files may have changed since the git panel loaded them: something ran there (`ran`).
  // Switching tabs reloads the panel only for those, so a switch where nothing happened costs nothing.
  const changed = new Set<string>();
  const [refresh, setRefresh] = createSignal(0); // bumped to reload the git panel in place
  const reload = () => setRefresh(refresh() + 1);

  // Git stats per tab (~80 ms of git in the background): after a prompt or an agent status change,
  // coalesced so that a burst of prompts costs one refresh per tab and 1.5 s.
  const statsPending = new WeakSet<Tab>();
  function stats(tab: Tab) {
    if (statsPending.has(tab)) return;
    statsPending.add(tab);
    setTimeout(async () => {
      statsPending.delete(tab);
      const root = tab.root;
      tab.stats = root ? await invoke<GitStats>("git_stats", { root }).catch(() => undefined) : undefined;
    }, 1500);
  }

  // Something ran in the repo: a command finished in a terminal (`git pull`, a build), an agent used a tool
  // (it may have committed) or finished. The panel reloads in place, once per burst and per repo, and only
  // while it is open on that repo.
  const bursts = new Map<string, number>();
  function ran(root: string | undefined) {
    if (!root) return;
    changed.add(root);
    clearTimeout(bursts.get(root));
    const end = setTimeout(() => {
      bursts.delete(root);
      if (o.panelShows(root) && changed.delete(root)) reload();
    }, 300);
    bursts.set(root, end);
  }

  return {
    /** Reloads the git panel when it changes. */
    refresh,
    reload,
    stats,
    ran,
    /** The panels now show a tab of `root`: another repo loads anyway, the same one only if it changed. */
    panelTabChanged(root: string | undefined, sameRepo: boolean) {
      if (root && changed.delete(root) && sameRepo && o.panelShows(root)) reload();
    },
    /** ⟳ / F5: reload now. */
    reloadNow(root: string | undefined) {
      if (root) changed.delete(root);
      reload();
    },
  };
}
