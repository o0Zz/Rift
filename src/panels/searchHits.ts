// Search panel results (`fs_search`, search.rs). Pure: unit-tested in searchHits.test.ts.

/** One matching line: `text` is cut around the match, `ranges` are the matches in it, `col`/`len` the first one in the whole line. */
export type Hit = { line: number; text: string; ranges: [number, number][]; col: number; len: number };
export type FileHits = { path: string; hits: Hit[] };
export type Found = { files: FileHits[]; truncated: boolean };

/** A hit's text cut into plain and matched parts, in order. */
export function segments(text: string, ranges: [number, number][]): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (from < at) continue;
    if (from > at) out.push({ text: text.slice(at, from), hit: false });
    out.push({ text: text.slice(from, to), hit: true });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** The folder of `path` under `root`, with "/" ("" = the root itself). */
export function folderUnder(root: string, path: string): string {
  const rel = path.slice(root.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
  const cut = rel.lastIndexOf("/");
  return cut < 0 ? "" : rel.slice(0, cut);
}

export const hitCount = (f: Found) => f.files.reduce((n, file) => n + file.hits.length, 0);
