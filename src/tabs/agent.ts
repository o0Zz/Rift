// Agents in a tab: their status and the rules around it. Pure: unit-tested in agent.test.ts.

/** A coding agent Rift knows (harness id + display name). */
export type Agent = { id: string; name: string };

/** `interrupted`: the user stopped the agent (Esc, Ctrl+C); shown until the agent moves on. */
export type Status = "idle" | "working" | "done" | "blocked" | "interrupted";

/**
 * Whether a status change deserves attention (desktop notification + unread dot):
 * only when the user is not already looking at that tab.
 */
export function shouldNotify(status: Status | undefined, tabVisible: boolean): boolean {
  return (status === "done" || status === "blocked") && !tabVisible;
}

/**
 * Esc or Ctrl+C (without a selection to copy) interrupts a working agent or dismisses its question. Agents
 * report no hook for that: the terminal watches the keys.
 */
export function isInterruptKey(
  e: {
    key: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
  },
  hasSelection: boolean,
): boolean {
  if (e.altKey || e.shiftKey || e.metaKey) return false;
  if (e.key === "Escape") return !e.ctrlKey;
  return e.ctrlKey && e.key.toLowerCase() === "c" && !hasSelection;
}

/** Time for an agent to stop after Esc / Ctrl+C before asking it whether it still runs (`agent_running`). */
export const INTERRUPT_CHECK_MS = 1000;

/**
 * The status once an interrupt key had time to act. `running` is the agent's own account (`null` = it tells
 * nothing): still at work = the key copied a selection the agent made itself, or closed an overlay.
 */
export function statusAfterInterrupt(status: Status | undefined, running: boolean | null): Status | undefined {
  if (running) return status;
  return status === "working" || status === "blocked" ? "interrupted" : status;
}

const URGENCY: Record<Status, number> = {
  idle: 1,
  interrupted: 2,
  working: 3,
  done: 4,
  blocked: 5,
};

/**
 * The shell a tab shows in the sidebar (status, agent icon, title): the most urgent of its shells
 * (blocked, then done, then working), else the first.
 */
export function lead<T extends { status?: Status }>(shells: T[]): T {
  const rank = (s: T) => (s.status ? URGENCY[s.status] : 0);
  return shells.reduce((best, s) => (rank(s) > rank(best) ? s : best));
}

/** A tab needs the user: its agent waits for an answer, or finished and the user has not looked yet. */
export function needsAttention(t: { status?: Status; unread: boolean }): boolean {
  return t.status === "blocked" || (t.status === "done" && t.unread);
}
