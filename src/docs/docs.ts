import { batch } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import type { Tab } from "../tabs/Tab";
import type { Spot } from "./editor";
import { DocView } from "./DocView";
import { afterClose, isProgram, placeDoc } from "./place";

/** Whether `docs` may be closed: none has unsaved changes, or the user agrees to lose them. */
export function mayDiscard(docs: { dirty: boolean; name: string }[]): boolean {
  const unsaved = docs.filter((d) => d.dirty).map((d) => d.name);
  return !unsaved.length || confirm(`Discard unsaved changes to ${unsaved.join(", ")}?`);
}

/**
 * Documents: files opened from the files panel, shown in the tab instead of its terminal (top bar sub-tabs).
 * `host` is the element they mount in (the tabs' terminal area), `single` the "one document at a time" setting.
 */
export function createDocs(o: { host(): HTMLElement; active(): Tab | undefined; single(): boolean }) {
  // `fromLink`: reached by a link in a Markdown file, which anyone may have written: a file that is not text is
  // shown in the file manager, never opened (a link to an .exe would run it).
  function make(tab: Tab, path: string, fromLink = false): DocView {
    const doc: DocView = new DocView(o.host(), path, {
      // Not text (binary, too big): the default app opens it instead, unless opening it would run it.
      onNotText: () => {
        invoke(fromLink || isProgram(path) ? "fs_reveal" : "fs_open", { path });
        const i = tab.docs.indexOf(doc);
        if (i >= 0) close(tab, i, true);
      },
      onOpenFile: (p) => open(p, tab, true),
    });
    return doc;
  }

  /** Shows document `index` of the tab, or its terminal (-1). */
  function show(tab: Tab, index: number) {
    const front = tab === o.active();
    if (front) tab.shown.hide();
    tab.current = index;
    if (!front) return;
    tab.shown.show();
    tab.shown.focus();
  }

  /** `at`: the text to select (a search result), in the editor. */
  function open(path: string, tab = o.active(), fromLink = false, at?: Spot) {
    if (!tab) return;
    const { index, replace } = placeDoc(tab.docs, tab.current, path, o.single());
    if (index < tab.docs.length && !replace) {
      if (at) tab.docs[index].goTo(at);
      return show(tab, index);
    }
    const docs = [...tab.docs];
    const [old] = docs.splice(index, replace ? 1 : 0, make(tab, path, fromLink));
    old?.dispose();
    tab.docs = docs;
    if (at) docs[index].goTo(at);
    show(tab, index);
  }

  function close(tab: Tab, index: number, force = false) {
    const doc = tab.docs[index];
    if (!force && !mayDiscard([doc])) return;
    const shown = tab.current === index;
    batch(() => {
      tab.current = afterClose(tab.current, index);
      tab.docs = tab.docs.filter((d) => d !== doc);
    });
    doc.dispose();
    if (shown && tab === o.active()) {
      tab.shown.show();
      tab.shown.focus();
    }
  }

  return { make, show, open, close };
}
