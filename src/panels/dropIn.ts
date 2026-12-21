// Files dropped on the files panel from another program (File Explorer, Teams...). The page gets their content, not
// their path, so Rift writes copies, folders with what they hold, through the injected `Writer`.

/** One dropped thing: a file or folder from File Explorer (an entry), or a file with none (an Outlook attachment). */
export type Dropped = FileSystemEntry | File;

export type Writer = {
  /** Writes `file` into `dir` (numbered if taken); returns its path. */
  file(dir: string, file: File): Promise<string>;
  /** Creates the folder `name` in `dir` (numbered if taken); returns its path. */
  dir(dir: string, name: string): Promise<string>;
};

/** The drop's files and folders. Only during the drop event: the browser empties `items` after it. */
export function droppedItems(data: DataTransfer): Dropped[] {
  const out: Dropped[] = [];
  for (let i = 0; i < data.items.length; i++) {
    const item = data.items[i];
    if (item.kind !== "file") continue;
    const it = item.webkitGetAsEntry() ?? item.getAsFile();
    if (it) out.push(it);
  }
  return out;
}

/** Copies `items` into `dir`. Returns the copies made at the top level, and what failed (the others still go). */
export async function saveDropped(items: Dropped[], dir: string, write: Writer): Promise<{ made: string[]; failed: string[] }> {
  const made: string[] = [];
  const failed: string[] = [];
  for (const item of items) {
    try {
      made.push(await save(item, dir, write));
    } catch (e) {
      failed.push(`${item.name}: ${e}`);
    }
  }
  return { made, failed };
}

async function save(item: Dropped, dir: string, write: Writer): Promise<string> {
  if (!("isFile" in item)) return write.file(dir, item);
  if (item.isFile) return write.file(dir, await new Promise<File>((ok, ko) => (item as FileSystemFileEntry).file(ok, ko)));
  const made = await write.dir(dir, item.name);
  for (const child of await children(item as FileSystemDirectoryEntry)) await save(child, made, write);
  return made;
}

/** A folder's entries: `readEntries` hands them out in batches (100 in Chromium) until an empty one. */
async function children(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok, ko) => reader.readEntries(ok, ko));
    if (!batch.length) return all;
    all.push(...batch);
  }
}
