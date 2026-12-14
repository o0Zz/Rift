import { batch, createSignal } from "solid-js";
import { plural } from "../ui/plural";
import { moveGroup, moveTab, type Group, type Spot } from "./layout";
import type { Tab } from "./Tab";

/** The sidebar's groups and what the user does with them: new, rename or recolor, move, delete, close. */
export function createGroups(o: { tabs(): Tab[]; setTabs(tabs: Tab[]): void; closeTab(tab: Tab): void }) {
  const [groups, setGroups] = createSignal<Group[]>([]);

  function move(tab: Tab, spot: Spot<Tab>) {
    const r = moveTab(o.tabs(), groups(), tab, spot);
    batch(() => {
      tab.group = r.group;
      o.setTabs(r.tabs);
    });
  }

  function updateGroup(id: string, patch: Partial<Group>) {
    setGroups(groups().map((g) => (g.id === id ? { ...g, ...patch } : g)));
  }

  function newGroup(tab: Tab) {
    const id = `g${Date.now()}`;
    batch(() => {
      setGroups([...groups(), { id, name: `Group ${groups().length + 1}`, collapsed: false }]);
      tab.group = id; // the group stands where the tab is
    });
  }

  function deleteGroup(id: string) {
    batch(() => {
      for (const t of o.tabs()) if (t.group === id) t.group = undefined;
      setGroups(groups().filter((g) => g.id !== id));
    });
  }

  /**
   * Closes every tab of the group, then the group (the window closes if no tab is left, as for a last tab).
   * Asks first when the group has tabs.
   */
  function closeGroup(id: string) {
    const closing = o.tabs().filter((t) => t.group === id);
    const name = groups().find((g) => g.id === id)?.name;
    if (closing.length && !confirm(`Close the group “${name}” and its ${plural(closing.length, "tab")}?`)) return;
    for (const t of closing) o.closeTab(t);
    setGroups(groups().filter((g) => g.id !== id));
  }

  return {
    groups,
    setGroups,
    move,
    moveGroup: (id: string, spot: Spot<Tab>) => o.setTabs(moveGroup(o.tabs(), groups(), id, spot)),
    update: updateGroup,
    create: newGroup,
    remove: deleteGroup,
    close: closeGroup,
  };
}
