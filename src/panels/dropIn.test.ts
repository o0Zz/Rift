import { expect, it } from "vitest";
import { saveDropped, type Dropped, type Writer } from "./dropIn";

// Entries as File Explorer hands them to the page, without the browser.
const file = (name: string, text: string) =>
  ({ name, isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File([text], name)) }) as unknown as FileSystemEntry;
const broken = (name: string) =>
  ({ name, isFile: true, isDirectory: false, file: (_: unknown, ko: (e: Error) => void) => ko(new Error("unreadable")) }) as unknown as FileSystemEntry;
function folder(name: string, entries: FileSystemEntry[]): FileSystemEntry {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let at = 0;
      // Batches of 100, then an empty one, as Chromium does.
      return { readEntries: (ok: (b: FileSystemEntry[]) => void) => ok(entries.slice(at, (at += 100))) };
    },
  } as unknown as FileSystemEntry;
}

/** A writer into memory: path -> text, or null for a folder. Taken names get " (2)". */
function memory() {
  const disk = new Map<string, string | null>();
  const free = (dir: string, name: string) => (disk.has(`${dir}/${name}`) ? `${dir}/${name} (2)` : `${dir}/${name}`);
  const write: Writer = {
    file: async (dir, f) => {
      const path = free(dir, f.name);
      disk.set(path, await f.text());
      return path;
    },
    dir: async (dir, name) => {
      const path = free(dir, name);
      disk.set(path, null);
      return path;
    },
  };
  return { disk, write };
}

it("copies dropped files and folders with all they hold, past the first 100 entries of a folder", async () => {
  const { disk, write } = memory();
  const many = Array.from({ length: 150 }, (_, i) => file(`f${i}.txt`, `${i}`));
  const items: Dropped[] = [file("a.txt", "A"), folder("docs", [folder("sub", [file("b.md", "B")]), ...many]), new File(["mail"], "note.msg")];
  const { made, failed } = await saveDropped(items, "/root", write);
  expect(failed).toEqual([]);
  expect(made).toEqual(["/root/a.txt", "/root/docs", "/root/note.msg"]);
  expect(disk.get("/root/docs/sub/b.md")).toBe("B");
  expect(disk.get("/root/docs/f149.txt")).toBe("149");
  expect(disk.get("/root/note.msg")).toBe("mail");
  expect(disk.size).toBe(3 + 2 + 150);
});

it("reports a file it cannot read and still copies the others", async () => {
  const { disk, write } = memory();
  const { made, failed } = await saveDropped([broken("x.bin"), file("y.txt", "Y")], "/root", write);
  expect(made).toEqual(["/root/y.txt"]);
  expect(failed).toEqual(["x.bin: Error: unreadable"]);
  expect([...disk.keys()]).toEqual(["/root/y.txt"]);
});
