import { For, Show, type JSX } from "solid-js";

export type Ref = { name: string; kind: "head" | "branch" | "remote" | "tag" };
export type Commit = {
  hash: string;
  short: string;
  author: string;
  email: string;
  /** Relative ("3 hours ago"); `when` is the exact date. */
  date: string;
  when: string;
  subject: string;
  body: string;
  refs: Ref[];
  /** Commits it holds (itself and its ancestors): the first commit is 1; null in a very large history. */
  number: number | null;
};

/** The rows of the History list: a click picks a commit, Shift+click a range (`picked`: inside it). */
export function CommitRows(p: { log: Commit[]; picked(hash: string): boolean; onPick(hash: string, shift: boolean): void }) {
  return (
    <For each={p.log}>
      {(commit) => (
        <div
          class="git-commit"
          classList={{ active: p.picked(commit.hash) }}
          title={`${commit.short} · ${commit.author} · ${commit.date}\n${commit.subject}`}
          // Shift+click would also select the page's text.
          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
          onClick={(e) => p.onPick(commit.hash, e.shiftKey)}
        >
          <Show when={commit.number}>
            <span class="git-num">#{commit.number}</span>
          </Show>
          <span class="git-hash">{commit.short}</span>
          <For each={commit.refs}>{(ref) => <span class={`git-ref ${ref.kind}`}>{ref.name}</span>}</For>
          <span class="git-subject">{commit.subject}</span>
          <span class="git-when">{commit.date}</span>
        </div>
      )}
    </For>
  );
}

/** One picked commit: author, email, exact date and full message. */
export function CommitInfo(p: { commit: Commit; style: JSX.CSSProperties }) {
  return (
    <div class="git-commit-info" style={p.style}>
      <div class="git-commit-meta">
        <b>{p.commit.author}</b> &lt;{p.commit.email}&gt; · {p.commit.when} ({p.commit.date})
      </div>
      <div class="git-commit-msg">
        <b>{p.commit.subject}</b>
        <Show when={p.commit.body}>{"\n\n" + p.commit.body}</Show>
      </div>
    </div>
  );
}
