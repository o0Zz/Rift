import { describe, expect, it } from "vitest";
import { isInterruptKey, lead, shouldNotify, statusAfterInterrupt, type Status } from "./agent";

describe("shouldNotify", () => {
  it("notifies done/blocked only when the tab is not in front", () => {
    expect(shouldNotify("done", false)).toBe(true);
    expect(shouldNotify("blocked", false)).toBe(true);
    expect(shouldNotify("done", true)).toBe(false);
    expect(shouldNotify("working", false)).toBe(false);
    expect(shouldNotify(undefined, false)).toBe(false);
  });
});

describe("interrupts", () => {
  const key = (key: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) => ({
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });

  it("takes Esc and Ctrl+C as an interrupt, not a copy or another key", () => {
    expect(isInterruptKey(key("Escape"), false)).toBe(true);
    expect(isInterruptKey(key("Escape"), true)).toBe(true);
    expect(isInterruptKey(key("c", { ctrlKey: true }), false)).toBe(true);
    expect(isInterruptKey(key("C", { ctrlKey: true }), false)).toBe(true); // Caps Lock
    expect(isInterruptKey(key("c", { ctrlKey: true }), true)).toBe(false); // copies the selection
    expect(isInterruptKey(key("c", { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isInterruptKey(key("c", { metaKey: true }), false)).toBe(false); // Cmd+C copies on macOS
    expect(isInterruptKey(key("c"), false)).toBe(false);
    expect(isInterruptKey(key("Escape", { shiftKey: true }), false)).toBe(false);
    expect(isInterruptKey(key("Escape", { ctrlKey: true }), false)).toBe(false);
  });

  it("marks a stopped working or blocked agent interrupted, leaves the rest", () => {
    for (const running of [false, null]) {
      expect(statusAfterInterrupt("working", running)).toBe("interrupted");
      expect(statusAfterInterrupt("blocked", running)).toBe("interrupted");
      expect(statusAfterInterrupt("done", running)).toBe("done"); // its turn ended meanwhile
      expect(statusAfterInterrupt("idle", running)).toBe("idle");
      expect(statusAfterInterrupt(undefined, running)).toBeUndefined();
    }
  });

  it("leaves an agent that still runs after the key as it is (a copy, an overlay closed)", () => {
    expect(statusAfterInterrupt("working", true)).toBe("working");
    expect(statusAfterInterrupt("blocked", true)).toBe("blocked");
  });

  it("ranks an interrupted shell below a working one in the sidebar", () => {
    const s = (name: string, status?: Status) => ({ name, status });
    expect(lead([s("main", "interrupted"), s("a", "working")]).name).toBe("a");
    expect(lead([s("main"), s("a", "interrupted")]).name).toBe("a");
  });
});

describe("lead", () => {
  const s = (name: string, status?: Status) => ({ name, status });

  it("is the first shell when none runs an agent", () => {
    expect(lead([s("main"), s("term:1")]).name).toBe("main");
  });

  it("is the most urgent shell: blocked, then done, then working", () => {
    expect(lead([s("main", "working"), s("a", "done"), s("b", "blocked")]).name).toBe("b");
    expect(lead([s("main", "working"), s("a", "done")]).name).toBe("a");
    expect(lead([s("main"), s("a", "working")]).name).toBe("a");
    expect(lead([s("main", "idle"), s("a")]).name).toBe("main");
  });

  it("keeps the first of equally urgent shells", () => {
    expect(lead([s("main", "working"), s("a", "working")]).name).toBe("main");
  });
});
