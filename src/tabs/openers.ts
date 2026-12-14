import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import type { Agent } from "./agent";
import { cloneBase, clonePlan } from "./clone";
import type { NewTabOptions, Tab } from "./Tab";

/**
 * Tabs opened for a purpose, from the tab menu and the + menu: the same tab as administrator, a clone, an agent
 * in a new worktree. `worktreeFrom` and `cloning` are their dialogs, shown while set.
 */
export function createOpeners(o: {
  active(): Tab | undefined;
  activate(tab: Tab): void;
  newTab(opts: NewTabOptions): Promise<Tab>;
}) {
  const [worktreeFrom, setWorktreeFrom] = createSignal<{ tab: Tab; agent: Agent }>();
  const [cloning, setCloning] = createSignal(false);

  /**
   * The same tab (folder, name, group, shell) with its shell run as administrator by Windows' sudo, inline: the
   * new tab opens after it and the old one closes at the new shell's first prompt, so a refused UAC prompt
   * (the new shell exits) leaves the old tab as it was.
   */
  async function restartAsAdmin(tab: Tab) {
    const state = await invoke<string>("sudo_state");
    if (state === "missing") return alert("Running a tab as administrator needs sudo for Windows (Windows 11 24H2 or later).");
    if (state === "off") {
      const open = confirm(
        "Rift runs a tab as administrator with Windows' own sudo, inside the tab.\n\n" +
          'Turn it on once in Settings > System > For developers: "Enable sudo", then set ' +
          '"Configure how sudo runs applications" to "Inline".\n\nOpen those settings now?',
      );
      if (open) invoke("sudo_settings");
      return;
    }
    o.activate(tab);
    o.newTab({ cwd: tab.cwd, name: tab.name, group: tab.group, shell: tab.shell, admin: true, replaces: tab });
  }

  /** "url [folder]" from the clone dialog: a new tab in the folder that receives the clone, cloning then going in. */
  async function cloneRepo(input: string) {
    const base = cloneBase(o.active() ?? {});
    const plan = base ? clonePlan(input, base) : undefined;
    const problem = !plan
      ? "Type a repository URL, and the folder to clone into if the URL does not name one."
      : await invoke<string | null>("git_clone_check", { url: plan.url, name: plan.name });
    if (problem || !plan) return alert(problem);
    try {
      await invoke("fs_list", { dir: plan.parent });
    } catch {
      return alert(`${plan.parent} does not exist.`);
    }
    setCloning(false);
    o.newTab({ cwd: plan.parent, clone: { url: plan.url, name: plan.name } });
  }

  /** A new branch in its own worktree next to the repo; resolves to the worktree's folder. */
  const addWorktree = (root: string | undefined, branch: string) => invoke<string>("git_worktree_add", { root, branch });

  /** A parallel agent: new branch + git worktree next to the repo, opened in a tab running a new `agent`. */
  async function newWorktree(from: Tab, agent: Agent, branch: string) {
    setWorktreeFrom(undefined);
    if (!from.root) return;
    try {
      const dir = await addWorktree(from.root, branch);
      o.newTab({ cwd: dir, name: branch, group: from.group, startAgent: agent.id });
    } catch (e) {
      alert(`Could not create the worktree: ${e}`);
      o.active()?.shown.focus();
    }
  }

  return { worktreeFrom, setWorktreeFrom, cloning, setCloning, restartAsAdmin, cloneRepo, addWorktree, newWorktree };
}
