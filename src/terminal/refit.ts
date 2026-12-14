import type { TermView } from "./TermView";

type HasView = { view: TermView };

/**
 * Refits the terminals after their area changed size. `order`: the tabs in sidebar order; `panelViews`: the
 * terminal panels' terminals.
 */
export function createRefit(o: { active(): HasView | undefined; order(): HasView[]; panelViews(): TermView[] }) {
  // Re-wrapping a terminal's scrollback to a new width costs ~100+ ms. After a width change (panel toggle,
  // window resize), hidden tabs are resized in idle time, nearest first, instead of on their next switch.
  let idleJob = 0;
  function resizeHiddenTabs() {
    cancelIdleCallback(idleJob);
    const cur = o.active();
    if (!cur) return;
    const { cols, rows } = cur.view.term;
    const order = o.order();
    const at = order.indexOf(cur);
    const pending = order
      .filter((t) => t !== cur)
      .sort((a, b) => Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at));
    const step = () => {
      pending.shift()?.view.resizeTo(cols, rows);
      if (pending.length) idleJob = requestIdleCallback(step);
    };
    idleJob = requestIdleCallback(step);
  }

  /** The terminals' area changed size: the visible ones refit now, hidden tabs in idle time. */
  return function refitAll() {
    o.active()?.view.refit();
    for (const v of o.panelViews()) v.refit();
    resizeHiddenTabs();
  }
}
