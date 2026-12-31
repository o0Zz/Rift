import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({ added: 1, deleted: 0 })) }));
import { createGitWatch } from "./gitWatch";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const watch = (shows = "C:/repo") => createGitWatch({ panelShows: (root) => root === shows });

it("reloads the panel once per burst of commands or agent tools in its repo", () => {
  const git = watch();
  git.ran("C:/repo");
  git.ran("C:/repo");
  vi.advanceTimersByTime(299);
  expect(git.refresh()).toBe(0);
  vi.advanceTimersByTime(1);
  expect(git.refresh()).toBe(1);
});

it("does not reload for something run in another repo, but remembers it changed", () => {
  const git = watch();
  git.ran("C:/other");
  vi.advanceTimersByTime(300);
  expect(git.refresh()).toBe(0);
  // The panels move to that repo's tab: another repo loads anyway (not a reload in place).
  git.panelTabChanged("C:/other", false);
  expect(git.refresh()).toBe(0);
});

it("on a switch back to the same repo, reloads only if something changed it", () => {
  const git = watch();
  git.panelTabChanged("C:/repo", true);
  expect(git.refresh()).toBe(0);
  git.ran("C:/repo"); // marks the repo, no reload before the burst ends
  expect(git.refresh()).toBe(0);
  git.panelTabChanged("C:/repo", true);
  expect(git.refresh()).toBe(1);
  git.panelTabChanged("C:/repo", true); // already reloaded
  expect(git.refresh()).toBe(1);
});

it("keeps the bursts of two repos apart", () => {
  const git = watch();
  git.ran("C:/repo");
  vi.advanceTimersByTime(200);
  git.ran("C:/other"); // must not put off, or drop, the shown repo's reload
  vi.advanceTimersByTime(100);
  expect(git.refresh()).toBe(1);
  vi.advanceTimersByTime(300);
  expect(git.refresh()).toBe(1);
});

it("refreshes a tab's stats once per burst, 1.5 s later", async () => {
  const git = watch();
  const tab = { root: "C:/repo", stats: undefined } as unknown as Parameters<typeof git.stats>[0];
  git.stats(tab);
  git.stats(tab);
  await vi.advanceTimersByTimeAsync(1500);
  const { invoke } = await import("@tauri-apps/api/core");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(tab.stats).toEqual({ added: 1, deleted: 0 });
});
