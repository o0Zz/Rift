import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { addPrompt, editPrompt, mergePrompts, movePrompt, promptKey, removePrompt, type PromptLists } from "./promptLists";

/**
 * Prompts prepared in advance: one list per repo (`repo`: the one shown), in prompts.json, saved on each change
 * (a user action, never in the background).
 */
export function createPromptStore(repo: () => string | undefined) {
  const [lists, setLists] = createSignal<PromptLists>({});
  const key = () => promptKey(repo() ?? "");
  const change = (next: PromptLists) => {
    setLists(next);
    invoke("prompts_save", { value: next });
  };
  return {
    repo,
    load: () => invoke("prompts_load").then((saved) => setLists(mergePrompts(saved))),
    list: () => lists()[key()] ?? [],
    add: (text: string) => change(addPrompt(lists(), key(), text)),
    edit: (i: number, text: string) => change(editPrompt(lists(), key(), i, text)),
    remove: (i: number) => change(removePrompt(lists(), key(), i)),
    move: (from: number, to: number) => change(movePrompt(lists(), key(), from, to)),
  };
}
