// The OS Rift runs on. Pure functions take it as a parameter with these as defaults, so tests pick their own.

export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
export const IS_WINDOWS = typeof navigator !== "undefined" && /Win/i.test(navigator.platform);
