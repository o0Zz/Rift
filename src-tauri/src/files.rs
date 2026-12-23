//! File explorer backend: one directory level at a time, never a recursive walk; files read, written, renamed,
//! copied and trashed for the panels.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, PartialEq, Serialize)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
}

/// Lists `dir`: folders first, then files, each alphabetically (case-insensitive). `.git` is hidden.
pub fn list(dir: &Path) -> std::io::Result<Vec<Entry>> {
    let mut entries: Vec<Entry> = std::fs::read_dir(dir)?
        .filter_map(Result::ok)
        .filter(|e| e.file_name() != ".git")
        .map(|e| Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            // A link to a folder is a folder (asked only for links: the listing already knows the rest).
            dir: e
                .file_type()
                .is_ok_and(|t| t.is_dir() || (t.is_symlink() && e.path().is_dir())),
        })
        .collect();
    entries.sort_by_key(|e| (!e.dir, e.name.to_lowercase()));
    Ok(entries)
}

/// Bigger files open in the default app: the editor would hold them all in memory.
const MAX_TEXT: u64 = 5_000_000;

#[derive(Debug, PartialEq, Serialize)]
pub struct Text {
    pub text: String,
    /// Last modification (ms since the epoch), to notice changes made outside Rift.
    pub mtime: u64,
    /// No such file yet: shown empty, the first save creates it.
    pub missing: bool,
}

/// A text file to show in Rift, or None when it is not one (binary, not UTF-8, too big). A file that does
/// not exist is an empty, `missing` one.
pub fn read_text(path: &Path) -> std::io::Result<Option<Text>> {
    let meta = match std::fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Some(Text {
                text: String::new(),
                mtime: 0,
                missing: true,
            }));
        }
        meta => meta?,
    };
    if meta.len() > MAX_TEXT {
        return Ok(None);
    }
    let bytes = std::fs::read(path)?;
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return Ok(None);
    }
    Ok(String::from_utf8(bytes).ok().map(|text| Text {
        text,
        mtime: millis(&meta),
        missing: false,
    }))
}

/// Writes `text` as is (the caller keeps the file's line endings) and returns the new mtime. A new file's
/// missing folders are created.
pub fn write_text(path: &Path, text: &str) -> std::io::Result<u64> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, text)?;
    mtime(path)
}

pub fn mtime(path: &Path) -> std::io::Result<u64> {
    Ok(millis(&std::fs::metadata(path)?))
}

fn millis(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

/// Moves a file or folder to the Recycle Bin / Trash (never a permanent delete: a misclick can be undone).
pub fn trash(path: &Path) -> Result<(), trash::Error> {
    #[allow(unused_mut)]
    let mut trash = trash::TrashContext::default();
    // Finder (the default) needs automation rights and plays a sound; the file manager API needs neither.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        trash.set_delete_method(DeleteMethod::NsFileManager);
    }
    trash.delete(path)
}

/// `name` if `dir` has nothing by that name, else the first free `stem (2).ext`, `stem (3).ext`...
pub fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match Path::new(name).extension() {
        Some(ext) if !first.is_dir() => {
            let ext = ext.to_string_lossy();
            (&name[..name.len() - ext.len() - 1], format!(".{ext}"))
        }
        _ => (name, String::new()),
    };
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .unwrap()
}

/// Creates the folder `name` in `parent`; `name` is one plain name (no separator, not `.`/`..`).
pub fn make_dir(parent: &Path, name: &str) -> std::io::Result<PathBuf> {
    let path = parent.join(plain_name(name)?);
    std::fs::create_dir(&path)?;
    Ok(path)
}

fn plain_name(name: &str) -> std::io::Result<&str> {
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("Not a valid name: {name}"),
        ));
    }
    Ok(name)
}

/// Renames the file or folder `path` to `name` in the same folder. Never replaces another file (a rename on
/// Windows would); a change of case only is allowed.
pub fn rename(path: &Path, name: &str) -> std::io::Result<PathBuf> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "Cannot rename a drive")
    })?;
    let to = parent.join(plain_name(name)?);
    if to.exists() && to.canonicalize()? != path.canonicalize()? {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("{name} already exists"),
        ));
    }
    std::fs::rename(path, &to)?;
    Ok(to)
}

/// Copies files and folders (with their content) into `dir`, as a paste does: a name already there gets a
/// number (`free_name`). A folder is never pasted inside itself. Returns the copies.
pub fn copy_into(dir: &Path, sources: &[PathBuf]) -> std::io::Result<Vec<PathBuf>> {
    let target = dir.canonicalize()?;
    let mut made = Vec::new();
    for src in sources {
        let name = src.file_name().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "Cannot paste a drive")
        })?;
        let dest = free_name(dir, &name.to_string_lossy());
        if src.is_dir() {
            if target.starts_with(src.canonicalize()?) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    format!("Cannot paste {} inside itself", name.to_string_lossy()),
                ));
            }
            copy_dir(src, &dest)?;
        } else {
            std::fs::copy(src, &dest)?;
        }
        made.push(dest);
    }
    Ok(made)
}

fn copy_dir(src: &Path, dest: &Path) -> std::io::Result<()> {
    std::fs::create_dir(dest)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let to = dest.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            std::fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

/// A file dropped from another program (File Explorer, Teams...): its bytes, not its path, written into `dir` as
/// `name` (numbered if taken, never over another file). Returns the new file.
pub fn drop_file(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let path = free_name(dir, plain_name(name)?);
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?
        .write_all(data)?;
    Ok(path)
}

/// A folder dropped from another program: created empty in `dir` (numbered if taken), its files dropped in next.
pub fn drop_dir(dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    let path = free_name(dir, plain_name(name)?);
    std::fs::create_dir(&path)?;
    Ok(path)
}

/// Saves RGBA pixels as `image.png` in `dir` (numbered if taken).
pub fn save_png(dir: &Path, width: usize, height: usize, rgba: &[u8]) -> std::io::Result<PathBuf> {
    let path = free_name(dir, "image.png");
    image::save_buffer_with_format(
        &path,
        rgba,
        width as u32,
        height as u32,
        image::ExtendedColorType::Rgba8,
        image::ImageFormat::Png,
    )
    .map_err(std::io::Error::other)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pastes_files_and_folders_numbering_taken_names() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::write(src.join("sub").join("b.txt"), "b").unwrap();
        let file = tmp.path().join("a.tar.gz");
        std::fs::write(&file, "a").unwrap();
        let dest = tmp.path().join("dest");
        std::fs::create_dir(&dest).unwrap();

        let made = copy_into(&dest, &[file.clone(), src.clone()]).unwrap();
        assert_eq!(made, vec![dest.join("a.tar.gz"), dest.join("src")]);
        assert_eq!(
            std::fs::read_to_string(dest.join("src").join("sub").join("b.txt")).unwrap(),
            "b"
        );

        // Again: names are taken, so copies get a number; a file into its own folder too.
        let again = copy_into(&dest, &[file.clone(), src.clone()]).unwrap();
        assert_eq!(again, vec![dest.join("a.tar (2).gz"), dest.join("src (2)")]);
        let beside = copy_into(tmp.path(), &[file]).unwrap();
        assert_eq!(beside, vec![tmp.path().join("a.tar (2).gz")]);
        assert_eq!(std::fs::read_to_string(&beside[0]).unwrap(), "a");
    }

    #[test]
    fn a_folder_is_never_pasted_inside_itself() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        assert!(copy_into(&src.join("sub"), std::slice::from_ref(&src)).is_err());
        assert!(copy_into(&src, std::slice::from_ref(&src)).is_err());
        assert!(!src.join("sub").join("src").exists());
    }

    #[test]
    fn makes_a_folder_from_one_plain_name() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(make_dir(tmp.path(), "new").unwrap(), tmp.path().join("new"));
        assert!(tmp.path().join("new").is_dir());
        assert!(make_dir(tmp.path(), "new").is_err()); // already there
        for bad in ["", ".", "..", "a/b", "a\\b"] {
            assert!(make_dir(tmp.path(), bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn renames_in_place_never_over_another_file() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(tmp.path().join("b.txt"), "b").unwrap();

        assert!(rename(&a, "b.txt").is_err());
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("b.txt")).unwrap(),
            "b"
        );
        for bad in ["", "..", "sub/c.txt", "sub\\c.txt"] {
            assert!(rename(&a, bad).is_err(), "{bad}");
        }

        let c = rename(&a, "c.txt").unwrap();
        assert_eq!(c, tmp.path().join("c.txt"));
        assert_eq!(std::fs::read_to_string(&c).unwrap(), "a");
        assert!(!a.exists());

        // Case only (one file on Windows and macOS): allowed, the name changes.
        let upper = rename(&c, "C.txt").unwrap();
        let names: Vec<String> = list(tmp.path())
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert!(names.contains(&"C.txt".into()), "{names:?}");
        assert_eq!(std::fs::read_to_string(upper).unwrap(), "a");

        let dir = tmp.path().join("d");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("x"), "x").unwrap();
        let moved = rename(&dir, "e").unwrap();
        assert_eq!(std::fs::read_to_string(moved.join("x")).unwrap(), "x");
    }

    #[test]
    fn saves_pixels_as_a_png() {
        let tmp = tempfile::tempdir().unwrap();
        let rgba = [255, 0, 0, 255, 0, 255, 0, 128];
        let first = save_png(tmp.path(), 2, 1, &rgba).unwrap();
        let second = save_png(tmp.path(), 2, 1, &rgba).unwrap();
        assert_eq!(first, tmp.path().join("image.png"));
        assert_eq!(second, tmp.path().join("image (2).png"));
        let img = image::open(&first).unwrap().to_rgba8();
        assert_eq!(img.into_raw(), rgba);
    }

    #[test]
    fn trash_moves_files_and_folders_away() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("rift-trash-test.txt");
        let folder = dir.path().join("rift-trash-test");
        std::fs::write(&file, "x").unwrap();
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("inner.txt"), "y").unwrap();

        trash(&file).unwrap();
        trash(&folder).unwrap();
        assert!(!file.exists() && !folder.exists());
        assert!(trash(&file).is_err(), "nothing left to delete");
    }

    #[test]
    fn lists_folders_first_and_hides_git() {
        let dir = tempfile::tempdir().unwrap();
        for d in [".git", "src", "Docs"] {
            std::fs::create_dir(dir.path().join(d)).unwrap();
        }
        for f in ["b.txt", "A.md"] {
            std::fs::write(dir.path().join(f), "").unwrap();
        }
        let names: Vec<_> = list(dir.path())
            .unwrap()
            .into_iter()
            .map(|e| (e.name, e.dir))
            .collect();
        assert_eq!(
            names,
            [
                ("Docs".into(), true),
                ("src".into(), true),
                ("A.md".into(), false),
                ("b.txt".into(), false)
            ]
        );
    }

    #[test]
    fn reads_and_writes_text_keeping_line_endings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.cpp");
        std::fs::write(&path, "int a;\r\nint b; // é\r\n").unwrap();
        let read = read_text(&path).unwrap().unwrap();
        assert_eq!(read.text, "int a;\r\nint b; // é\r\n");
        assert!(read.mtime > 0);
        let mtime = write_text(&path, "x\r\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"x\r\n");
        assert_eq!(mtime, super::mtime(&path).unwrap());
    }

    #[test]
    fn binary_latin1_and_huge_files_are_not_text() {
        let dir = tempfile::tempdir().unwrap();
        let cases: [(&str, Vec<u8>); 3] = [
            ("a.png", b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec()),
            ("latin1.cs", b"// caf\xe9".to_vec()),
            ("huge.log", vec![b'x'; MAX_TEXT as usize + 1]),
        ];
        for (name, bytes) in cases {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(read_text(&path).unwrap(), None, "{name}");
        }
    }

    #[test]
    fn a_missing_file_reads_empty_and_its_first_save_creates_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new").join("deeper").join("notes.md");
        let read = read_text(&path).unwrap().unwrap();
        assert!(read.missing);
        assert_eq!((read.text.as_str(), read.mtime), ("", 0));
        write_text(&path, "# hi\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# hi\n");
        assert!(!read_text(&path).unwrap().unwrap().missing);
        // A folder cannot be read as text: still an error.
        assert!(read_text(dir.path()).is_err());
    }

    #[test]
    fn dropped_files_and_folders_never_replace_a_file() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("a.txt"), "old").unwrap();
        let a = drop_file(tmp.path(), "a.txt", b"new").unwrap();
        assert_eq!(a, tmp.path().join("a (2).txt"));
        assert_eq!(std::fs::read(tmp.path().join("a.txt")).unwrap(), b"old");
        assert_eq!(std::fs::read(&a).unwrap(), b"new");

        std::fs::create_dir(tmp.path().join("docs")).unwrap();
        let d = drop_dir(tmp.path(), "docs").unwrap();
        assert_eq!(d, tmp.path().join("docs (2)"));
        let inner = drop_file(&d, "b.bin", &[0, 1, 2]).unwrap();
        assert_eq!(std::fs::read(inner).unwrap(), [0, 1, 2]);

        // The files panel's "New file": empty, numbered without an extension.
        assert_eq!(
            drop_file(tmp.path(), "New file", b"").unwrap(),
            tmp.path().join("New file")
        );
        let second = drop_file(tmp.path(), "New file", b"").unwrap();
        assert_eq!(second, tmp.path().join("New file (2)"));
        assert_eq!(std::fs::read(second).unwrap(), b"");

        for bad in ["", ".", "..", "../x", "x/y", "x\\y"] {
            assert!(drop_file(tmp.path(), bad, b"x").is_err(), "{bad}");
            assert!(drop_dir(tmp.path(), bad).is_err(), "{bad}");
        }
    }
}
