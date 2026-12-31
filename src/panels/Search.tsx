import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { folderName } from "../paths";
import { PanelHead } from "../ui/Panel";
import { Icon } from "../ui/Icon";
import { plural } from "../ui/plural";
import { FileIcon } from "./Explorer";
import { folderUnder, hitCount, segments, type Found, type Hit } from "./searchHits";

/**
 * Search in files: the text in every file under the files panel's root (search.rs), run on Enter or once the typing stops. A result
 * shows its file and the whole line; a click opens the file in the tab with the match selected. Results stay
 * (with the folder they came from) until the next search: a tab switch never searches.
 */
export function Search(props: {
  root: string | undefined;
  /** Changes when Ctrl+Shift+F asks for the search box; `text` (what was selected then) is searched at once. */
  ask: { text: string } | undefined;
  /** The request was taken: the panel, built again each time it is shown, must not find it again. */
  onAsked(): void;
  onOpen(path: string, hit: Hit): void;
  onClose(): void;
}) {
  let input!: HTMLInputElement;
  const [text, setText] = createSignal("");
  const [matchCase, setMatchCase] = createSignal(false);
  const [word, setWord] = createSignal(false);
  const [found, setFound] = createSignal<{ root: string; text: string; result: Found | string }>();
  const [busy, setBusy] = createSignal(false);
  const [folded, setFolded] = createSignal(new Set<string>());
  let latest = 0;
  let typing: number | undefined;
  onCleanup(() => clearTimeout(typing));

  // Once shown (the panel may be appearing in this same update).
  createEffect(
    on(
      () => props.ask,
      (ask) => {
        if (!ask) return;
        props.onAsked();
        if (ask.text) (setText(ask.text), run());
        requestAnimationFrame(() => (input.focus(), input.select()));
      },
    ),
  );

  async function run() {
    clearTimeout(typing);
    const root = props.root;
    const query = text();
    if (!root || !query) return;
    const mine = ++latest;
    setBusy(true);
    const result = await invoke<Found>("fs_search", { root, text: query, case: matchCase(), word: word() }).catch(String);
    if (mine !== latest) return; // a newer search
    setBusy(false);
    setFolded(new Set<string>());
    setFound({ root, text: query, result });
  }

  const error = () => (typeof found()?.result === "string" ? (found()!.result as string) : undefined);
  const result = () => {
    const r = found()?.result;
    return r && typeof r !== "string" ? r : undefined;
  };

  const option = (on: () => boolean, set: (v: boolean) => void) => () => {
    set(!on());
    if (found()) run();
  };

  const fold = (path: string) => {
    const next = new Set(folded());
    if (!next.delete(path)) next.add(path);
    setFolded(next);
  };

  return (
    // Zoomed with the files panel (same text scale).
    <aside class="panel search" data-zoom="files">
      <PanelHead title="Search" tip="Search in files" closeTip="Close" onClose={() => props.onClose()} />
      <div class="search-box">
        <input
          ref={input}
          data-autofocus
          spellcheck={false}
          placeholder={props.root ? `Search in ${folderName(props.root)}` : "No folder"}
          title={props.root ? `Searches every file in ${props.root}, except what git ignores` : undefined}
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            clearTimeout(typing);
            // One letter matches about every line: Enter still searches it.
            if (text().length > 1) typing = setTimeout(run, 400);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") run();
            if (e.key === "Escape") (clearTimeout(typing), latest++, setBusy(false), setText(""), setFound(undefined)); // a running search too
          }}
        />
        <button class="icon-btn search-opt" classList={{ on: matchCase() }} title="Match case" onClick={option(matchCase, setMatchCase)}>
          Aa
        </button>
        <button class="icon-btn search-opt" classList={{ on: word() }} title="Whole word" onClick={option(word, setWord)}>
          <u>ab</u>
        </button>
      </div>
      <Show when={busy()}>
        <div class="tree-note">Searching…</div>
      </Show>
      <Show when={!busy() && error()}>{(e) => <div class="tree-note error">{e()}</div>}</Show>
      <Show when={!busy() && result()}>
        {(r) => (
          <>
            <div class="tree-note search-summary" title={found()!.root}>
              {r().files.length
                ? `${plural(hitCount(r()), "line")} in ${plural(r().files.length, "file")}${r().truncated ? " (the first 1000)" : ""}`
                : `No results in ${folderName(found()!.root)}`}
            </div>
            <div class="panel-body search-results">
              <For each={r().files}>
                {(file) => (
                  <>
                    <div class="tree-row search-file" title={file.path} onClick={() => fold(file.path)}>
                      <span class="tree-chev">
                        <Icon name={folded().has(file.path) ? "right" : "down"} size={12} />
                      </span>
                      <FileIcon name={folderName(file.path)} dir={false} open={false} />
                      <span class="search-name">{folderName(file.path)}</span>
                      <span class="search-dir">{folderUnder(found()!.root, file.path)}</span>
                      <span class="search-count">{file.hits.length}</span>
                    </div>
                    <Show when={!folded().has(file.path)}>
                      <For each={file.hits}>
                        {(hit) => (
                          <div class="tree-row search-hit" title={hit.text} onClick={() => props.onOpen(file.path, hit)}>
                            <span class="search-line">{hit.line}</span>
                            <span class="search-text">
                              <For each={segments(hit.text, hit.ranges)}>{(s) => (s.hit ? <mark>{s.text}</mark> : s.text)}</For>
                            </span>
                          </div>
                        )}
                      </For>
                    </Show>
                  </>
                )}
              </For>
            </div>
          </>
        )}
      </Show>
    </aside>
  );
}
