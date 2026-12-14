/** "1 file", "3 files". */
export const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
