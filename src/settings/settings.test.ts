import { describe, expect, it } from "vitest";
import {
  actionFor,
  bind,
  comboOf,
  DEFAULT_KEYS,
  DEFAULTS,
  defaultKeys,
  isReloadKey,
  isValidShortcut,
  mergeSettings,
  resolveTheme,
  toggledTheme,
  toSave,
  wheelSteps,
  zoomed,
} from "./settings";

const key = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key,
  ctrlKey: mods.ctrl ?? true,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: false,
});

describe("comboOf", () => {
  it("names key presses", () => {
    expect(comboOf(key("t", { shift: true }))).toBe("Ctrl+Shift+T");
    expect(comboOf(key("PageDown"))).toBe("Ctrl+PageDown");
    expect(comboOf(key(","))).toBe("Ctrl+,");
    expect(comboOf(key(" ", { ctrl: false, alt: true }))).toBe("Alt+Space");
    expect(comboOf(key("Control"))).toBeUndefined();
  });
});

describe("actionFor with the default keys", () => {
  it("maps the default shortcuts", () => {
    expect(actionFor(key("PageDown"), DEFAULT_KEYS)).toBe("nextTab");
    expect(actionFor(key("Tab"), DEFAULT_KEYS)).toBe("nextTab");
    expect(actionFor(key("Tab", { shift: true }), DEFAULT_KEYS)).toBe("prevTab");
    expect(actionFor(key("PageUp"), DEFAULT_KEYS)).toBe("prevTab");
    expect(actionFor(key("T", { shift: true }), DEFAULT_KEYS)).toBe("newTab");
    expect(actionFor(key("W", { shift: true }), DEFAULT_KEYS)).toBe("closeTab");
    expect(actionFor(key("E", { shift: true }), DEFAULT_KEYS)).toBe("toggleFiles");
    expect(actionFor(key("G", { shift: true }), DEFAULT_KEYS)).toBe("toggleGit");
    expect(actionFor(key("O", { shift: true }), DEFAULT_KEYS)).toBe("togglePrompts");
    expect(actionFor(key("J", { shift: true }), DEFAULT_KEYS)).toBeUndefined();
    expect(actionFor(key("K", { shift: true }), DEFAULT_KEYS)).toBe("newTerminal");
    expect(actionFor(key(","), DEFAULT_KEYS)).toBe("settings");
    expect(actionFor({ key: "ArrowLeft", ctrlKey: false, shiftKey: false, altKey: true, metaKey: false }, DEFAULT_KEYS)).toBe("focusLeft");
    expect(actionFor({ key: "ArrowDown", ctrlKey: false, shiftKey: false, altKey: true, metaKey: false }, DEFAULT_KEYS)).toBe("focusDown");
    expect(actionFor(key("U", { shift: true }), DEFAULT_KEYS)).toBe("nextAttention");
    expect(actionFor(key("F", { shift: true }), DEFAULT_KEYS)).toBe("search");
    expect(actionFor(key("f"), DEFAULT_KEYS)).toBe("find");
    expect(actionFor(key("="), DEFAULT_KEYS)).toBe("zoomIn");
    expect(actionFor(key("+"), DEFAULT_KEYS)).toBe("zoomIn"); // numeric keypad
    expect(actionFor(key("-"), DEFAULT_KEYS)).toBe("zoomOut");
    expect(actionFor(key("0"), DEFAULT_KEYS)).toBe("zoomReset");
    expect(actionFor({ key: "F2", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }, DEFAULT_KEYS)).toBe("renameTab");
    expect(actionFor({ key: "F5", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }, DEFAULT_KEYS)).toBe("refreshPanels");
  });

  it("leaves shell keys alone", () => {
    for (const k of ["w", "t", "c", "v", "r", "u"]) expect(actionFor(key(k), DEFAULT_KEYS)).toBeUndefined();
    expect(actionFor(key("PageDown", { ctrl: false }), DEFAULT_KEYS)).toBeUndefined();
    expect(actionFor(key("PageDown", { alt: true }), DEFAULT_KEYS)).toBeUndefined();
  });
});

describe("bind", () => {
  it("adds a shortcut and takes it away from another action", () => {
    const r = bind(DEFAULT_KEYS, "toggleGit", "Ctrl+Shift+E");
    expect(r.takenFrom).toBe("toggleFiles");
    expect(r.keys.toggleFiles).toEqual([]);
    expect(r.keys.toggleGit).toEqual(["Ctrl+Shift+G", "Ctrl+Shift+E"]);
    expect(actionFor(key("E", { shift: true }), r.keys)).toBe("toggleGit");
  });

  it("does not duplicate an existing binding", () => {
    expect(bind(DEFAULT_KEYS, "newTab", "ctrl+shift+t").keys.newTab).toEqual(["Ctrl+Shift+T"]);
  });
});

describe("macOS", () => {
  const cmd = (k: string, shift = false) => ({ key: k, ctrlKey: false, shiftKey: shift, altKey: false, metaKey: true });
  const mac = defaultKeys(true);

  it("names the Meta key Cmd, first", () => {
    expect(comboOf(cmd("t"), true)).toBe("Cmd+T");
    expect(comboOf({ ...cmd("p", true), ctrlKey: true }, true)).toBe("Cmd+Ctrl+Shift+P");
    expect(comboOf(cmd("t"), false)).toBe("Win+T");
  });

  it("uses native Cmd shortcuts and leaves Ctrl to the shell", () => {
    expect(actionFor(cmd("t"), mac, true)).toBe("newTab");
    expect(actionFor(cmd("w"), mac, true)).toBe("closeTab");
    expect(actionFor(cmd("f"), mac, true)).toBe("find");
    expect(actionFor(cmd("F", true), mac, true)).toBe("search");
    expect(actionFor(cmd("}", true), mac, true)).toBe("nextTab");
    expect(actionFor(cmd(","), mac, true)).toBe("settings");
    expect(actionFor({ key: "c", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }, mac, true)).toBeUndefined();
  });

  it("covers every action on both platforms", () => {
    for (const keys of [mac, defaultKeys(false)]) {
      for (const combos of Object.values(keys)) expect(combos.length).toBeGreaterThan(0);
    }
  });
});

it("recognizes the webview's reload keys", () => {
  const k = (key: string, mods: Partial<Record<"ctrlKey" | "shiftKey" | "metaKey", boolean>> = {}) => ({
    key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods,
  });
  expect(isReloadKey(k("F5"), false)).toBe(true);
  expect(isReloadKey(k("F5", { ctrlKey: true }), false)).toBe(true);
  expect(isReloadKey(k("r", { ctrlKey: true }), false)).toBe(true);
  expect(isReloadKey(k("R", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
  expect(isReloadKey(k("r", { metaKey: true }), true)).toBe(true);
  expect(isReloadKey(k("r", { ctrlKey: true }), true)).toBe(false); // macOS: Ctrl+R is the shell's
  expect(isReloadKey(k("r"), false)).toBe(false);
});

it("rejects shortcuts that would steal typing", () => {
  expect(isValidShortcut("Ctrl+Shift+T")).toBe(true);
  expect(isValidShortcut("Alt+1")).toBe(true);
  expect(isValidShortcut("Shift+T")).toBe(false);
  expect(isValidShortcut("T")).toBe(false);
  expect(isValidShortcut("Cmd+T")).toBe(true);
  expect(isValidShortcut("F2")).toBe(true); // function keys type nothing
  expect(isValidShortcut("Shift+F5")).toBe(true);
  expect(isValidShortcut("F13")).toBe(false);
});

describe("toSave", () => {
  it("keeps only the shortcuts the user changed, so new defaults reach everyone else", () => {
    const mine = { ...DEFAULT_KEYS, newTab: ["Ctrl+Alt+T"], openEditor: [] };
    const saved = toSave({ ...DEFAULTS, fontSize: 14, keys: mine });
    expect(saved.keys).toEqual({ newTab: ["Ctrl+Alt+T"], openEditor: [] });
    expect(saved.fontSize).toBe(14);
    // Read back (through JSON, as from the file): the same settings.
    expect(mergeSettings(JSON.parse(JSON.stringify(saved)))).toEqual({ ...DEFAULTS, fontSize: 14, keys: mine });
    expect(toSave(DEFAULTS).keys).toEqual({});
  });
});

describe("mergeSettings", () => {
  it("falls back to defaults for missing or invalid values", () => {
    expect(mergeSettings(null)).toEqual(DEFAULTS);
    expect(DEFAULTS.fontSize).toBe(12);
    const s = mergeSettings({ theme: "neon", fontSize: 200, fontFamily: " ", docs: "x", editor: 3, confirmLinks: "no", pullRebase: 1, tabSize: "huge", keys: { newTab: "oops" } });
    expect(s).toEqual(DEFAULTS);
  });

  it("keeps valid saved values, including an action with no shortcut", () => {
    const s = mergeSettings({
      theme: "light",
      fontSize: 12,
      docs: "tabs",
      editor: " notepad++ ",
      confirmLinks: false,
      pullRebase: false,
      tabSize: "large",
      keys: { newTab: ["Alt+N"], closeTab: [] },
    });
    expect(s.theme).toBe("light");
    expect(s.tabSize).toBe("large");
    expect(s.docs).toBe("tabs");
    expect(s.editor).toBe("notepad++");
    expect(s.confirmLinks).toBe(false);
    expect(s.pullRebase).toBe(false);
    expect(s.fontSize).toBe(12);
    expect(s.keys.newTab).toEqual(["Alt+N"]);
    expect(s.keys.closeTab).toEqual([]);
    expect(s.keys.nextTab).toEqual(DEFAULT_KEYS.nextTab);
  });
});

it("resolves the system theme", () => {
  expect(resolveTheme("system", true)).toBe("dark");
  expect(resolveTheme("system", false)).toBe("light");
  expect(resolveTheme("light", true)).toBe("light");
});

it("toggles to the other theme than the one shown, the system's included", () => {
  expect(toggledTheme("dark", false)).toBe("light");
  expect(toggledTheme("light", true)).toBe("dark");
  expect(toggledTheme("system", true)).toBe("light");
  expect(toggledTheme("system", false)).toBe("dark");
});


describe("zoom", () => {
  it("steps the terminal font, or one panel's scale, within limits; 0 goes back to normal", () => {
    const s = DEFAULTS;
    expect(zoomed(s, "terminal", 1).fontSize).toBe(13);
    expect(zoomed(s, "terminal", -1).fontSize).toBe(11);
    expect(zoomed({ ...s, fontSize: 32 }, "terminal", 1).fontSize).toBe(32);
    expect(zoomed({ ...s, fontSize: 20 }, "terminal", 0).fontSize).toBe(12);
    const git = zoomed(zoomed(s, "git", 1), "git", 1);
    expect(git.scale).toEqual({ sidebar: 1, files: 1, git: 1.2, prompts: 1, docs: 1 });
    expect(zoomed(git, "git", 0).scale.git).toBe(1);
    expect(zoomed(s, "sidebar", 1).scale).toEqual({ sidebar: 1.1, files: 1, git: 1, prompts: 1, docs: 1 });
    let small = s;
    for (let i = 0; i < 10; i++) small = zoomed(small, "docs", -1);
    expect(small.scale.docs).toBe(0.6);
    expect(zoomed(small, "docs", -1)).toBe(small); // at the limit: unchanged, nothing to save
  });

  it("keeps a valid saved scale, drops a bad one", () => {
    const s = mergeSettings({ scale: { files: 1.5, git: 9, prompts: "big" } });
    expect(s.scale).toEqual({ sidebar: 1, files: 1.5, git: 1, prompts: 1, docs: 1 });
  });

  it("turns wheel distance into whole steps, up = bigger, the rest kept for the next event", () => {
    expect(wheelSteps(0, -100, 0)).toEqual({ steps: 1, pending: 0 }); // one mouse notch up
    expect(wheelSteps(0, 100, 0)).toEqual({ steps: -1, pending: 0 });
    expect(wheelSteps(0, -3, 1)).toEqual({ steps: 1, pending: 20 }); // lines (Firefox-style): 3 x 40 px
    const a = wheelSteps(0, -60, 0); // a touchpad pinch, in small amounts
    expect(a.steps).toBe(0);
    expect(wheelSteps(a.pending, -60, 0)).toEqual({ steps: 1, pending: 20 });
  });
});
