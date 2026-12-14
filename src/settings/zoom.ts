import { onCleanup } from "solid-js";
import { wheelSteps, zoomed, type Settings, type ZoomArea } from "./settings";

/**
 * Zoom: Ctrl+wheel resizes the area under the cursor (`data-zoom`), the returned function the focused one by
 * `step` (0 = reset). Applied live through the settings, saved (`save`) once the zooming stops.
 */
export function createZoom(o: { settings(): Settings; setSettings(s: Settings): void; save(): void }) {
  /** The area an element belongs to (`data-zoom`); outside any (sidebar, top bar), none. */
  const zoomArea = (el: EventTarget | null) =>
    ((el as Element | null)?.closest?.("[data-zoom]") as HTMLElement | null)?.dataset.zoom as ZoomArea | undefined;

  // Applied live, saved once the zooming stops: a wheel spin would otherwise write settings.json per notch.
  let zoomSave = 0;
  function zoom(area: ZoomArea, step: number) {
    const next = zoomed(o.settings(), area, step);
    if (next === o.settings()) return;
    o.setSettings(next);
    clearTimeout(zoomSave);
    zoomSave = setTimeout(o.save, 500);
  }

  // Ctrl+wheel (also a touchpad pinch) resizes what is under the cursor, never the whole page.
  let wheelPending = 0;
  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation(); // xterm would scroll
    const area = zoomArea(e.target);
    const r = wheelSteps(wheelPending, e.deltaY, e.deltaMode);
    wheelPending = r.pending;
    if (area && r.steps) zoom(area, Math.sign(r.steps));
  }
  document.addEventListener("wheel", onWheel, { capture: true, passive: false });
  onCleanup(() => document.removeEventListener("wheel", onWheel, { capture: true }));

  // Ctrl+= / - / 0: the focused area; the terminal when the focus is nowhere in particular.
  return (step: number) => zoom(zoomArea(document.activeElement) ?? "terminal", step);
}
