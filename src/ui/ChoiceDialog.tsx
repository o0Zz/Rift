import { For, onMount } from "solid-js";

/** A small modal with a question and one button per answer: the first is focused, Escape or a click outside cancels. */
export function ChoiceDialog(props: {
  title: string;
  hint?: string;
  choices: { label: string; primary?: boolean; onClick(): void }[];
  onCancel(): void;
}) {
  let actions!: HTMLDivElement;
  onMount(() => actions.querySelector("button")?.focus());

  return (
    <div
      class="settings-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") props.onCancel();
      }}
    >
      <div class="dialog">
        <div class="dialog-title">{props.title}</div>
        {props.hint && <div class="dialog-hint">{props.hint}</div>}
        <div class="dialog-actions" ref={actions}>
          <For each={props.choices}>
            {(c) => (
              <button classList={{ primary: c.primary }} onClick={() => c.onClick()}>
                {c.label}
              </button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
