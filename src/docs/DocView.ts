import { createSignal } from "solid-js";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Editor, Spot } from "./editor";
import { dirOf } from "../paths";
import { isImage } from "./place";
import { folderName } from "../paths";

type Text = { text: string; mtime: number; missing: boolean };

const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

/**
 * One open file in a tab, shown instead of the terminal. Like `TermView` it stays mounted and switching only
 * toggles `display`. Nothing is read until it is first shown; the editor and the Markdown reader load then.
 */
export class DocView {
  readonly el = document.createElement("div");
  readonly name: string;
  readonly markdown: boolean;
  private dirtySig = createSignal(false);
  private editingSig = createSignal(false);
  private newSig = createSignal(false);
  private loaded?: Promise<void>;
  private text = "";
  private mtime = 0;
  private editor?: Editor;
  private timer = 0;
  /** Text to select once the editor is there (`goTo`). */
  private spot?: Spot;

  constructor(
    host: HTMLElement,
    readonly path: string,
    private events: { onNotText(): void; onOpenFile(path: string): void },
  ) {
    this.name = folderName(path);
    this.markdown = isMarkdown(path);
    this.editingSig[1](!this.markdown && !isImage(path));
    this.el.className = "doc";
    this.el.dataset.zoom = "docs";
    this.el.style.display = "none";
    this.el.addEventListener("click", (e) => this.onLink(e));
    host.appendChild(this.el);
  }

  get dirty() { return this.dirtySig[0](); }
  /** No such file yet (a link or path to a file to write): it opens empty in the editor, Ctrl+S creates it. */
  get isNew() { return this.newSig[0](); }
  /** Markdown files open in the reader; the editor otherwise. */
  get editing() { return this.editingSig[0](); }

  /**
   * Shows the document. Reading it (first time) or checking it for outside changes waits until it stays on
   * screen: a restore activates every tab in turn, and holding Ctrl+PgDn passes through many.
   */
  show() {
    this.el.style.display = "";
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        if (this.el.style.display === "none") return;
        if (!this.loaded) this.loaded = this.load();
        else this.reloadIfChanged();
      },
      this.loaded ? 150 : 0,
    );
  }

  hide() {
    this.el.style.display = "none";
  }

  focus() {
    if (this.editor) this.editor.focus();
    else this.el.focus();
  }

  /** Selects `at` in the editor (a search result); a Markdown file leaves the reader for it. */
  goTo(at: Spot) {
    if (isImage(this.path)) return; // an .svg found by the search: it stays an image (its text was never read)
    if (this.editor) return this.editor.select(at);
    this.spot = at;
    if (this.editing) return; // the editor comes with the first read
    this.editingSig[1](true);
    if (this.loaded) void this.loaded.then(() => this.render());
  }

  /** Reader ↔ editor (Markdown). Unsaved edits stay in the text the reader shows. */
  async toggleEdit() {
    this.takeText();
    this.editingSig[1](!this.editing);
    await this.render();
    this.focus();
  }

  private async save() {
    this.takeText();
    try {
      this.mtime = await invoke<number>("fs_write_text", { path: this.path, text: this.text });
    } catch (e) {
      return alert(`Could not save ${this.name}: ${e}`);
    }
    this.dirtySig[1](false);
    this.newSig[1](false);
  }

  dispose() {
    this.editor?.destroy();
    this.el.remove();
  }

  private async load() {
    if (isImage(this.path)) return this.showImage();
    const file = await invoke<Text | null>("fs_read_text", { path: this.path }).catch((e) => {
      this.el.textContent = String(e);
      return undefined;
    });
    if (file === null) return this.events.onNotText();
    if (!file) return;
    this.text = file.text;
    this.mtime = file.mtime;
    this.newSig[1](file.missing);
    if (file.missing) this.editingSig[1](true); // nothing to read yet, even in Markdown
    await this.render();
  }

  /** Changed outside Rift (an agent, git...): shown again, unless the user has unsaved edits here. */
  private async reloadIfChanged() {
    await this.loaded;
    const mtime = await invoke<number>("fs_mtime", { path: this.path }).catch(() => this.mtime);
    if (mtime === this.mtime || this.dirty) return;
    if (isImage(this.path)) return this.showImage();
    const file = await invoke<Text | null>("fs_read_text", { path: this.path }).catch(() => undefined);
    if (!file) return;
    this.text = file.text;
    this.mtime = file.mtime;
    this.newSig[1](file.missing);
    await this.render(true);
  }

  /** An image, through the asset protocol (an SVG in an <img> runs no script); the mtime busts the cache. */
  private async showImage() {
    this.mtime = await invoke<number>("fs_mtime", { path: this.path }).catch(() => 0);
    const box = document.createElement("div");
    box.className = "doc-image";
    const img = document.createElement("img");
    img.alt = this.name;
    img.onerror = () => (box.textContent = `Cannot show ${this.name}`);
    img.src = `${convertFileSrc(this.path)}?v=${this.mtime}`;
    box.appendChild(img);
    this.el.tabIndex = -1;
    this.el.replaceChildren(box);
  }

  private takeText() {
    if (this.editor) this.text = this.editor.text();
  }

  private async render(keepScroll = false) {
    const scroll = keepScroll ? this.scroller()?.scrollTop : 0;
    this.editor?.destroy();
    this.editor = undefined;
    this.el.replaceChildren();
    if (this.editing) {
      const { createEditor } = await import("./editor");
      this.editor = createEditor(this.el, this.text, {
        name: this.name,
        wrap: this.markdown, // prose: one paragraph per line
        onChange: () => this.dirtySig[1](true),
        onSave: () => void this.save(),
      });
      if (this.spot) {
        this.editor.select(this.spot);
        this.spot = undefined;
        if (this.el.style.display !== "none") this.editor.focus(); // as when it was already open (docs.show)
      }
    } else {
      const { localImage, renderMarkdown } = await import("./markdown");
      const page = document.createElement("article");
      page.className = "md";
      page.innerHTML = renderMarkdown(this.text);
      // Relative images load from disk next to the file (Tauri's asset protocol), not from the app's origin.
      for (const img of page.querySelectorAll("img")) {
        const file = localImage(img.getAttribute("src") ?? "", this.path);
        if (file) img.src = convertFileSrc(file);
      }
      this.el.tabIndex = -1;
      this.el.appendChild(page);
    }
    const scroller = this.scroller();
    if (scroller && scroll) scroller.scrollTop = scroll;
  }

  private scroller(): HTMLElement | undefined {
    return (this.el.querySelector(".cm-scroller") as HTMLElement) ?? (this.editing ? undefined : this.el);
  }

  /** Links in the reader: web links open in the browser, links to other files open here; never navigate the app. */
  private onLink(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) {
      invoke("open_url", { url: href });
    } else if (href.startsWith("#")) {
      this.el.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView();
    } else if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      this.events.onOpenFile(dirOf(this.path) + decodeURIComponent(href.split("#")[0]));
    }
  }
}
