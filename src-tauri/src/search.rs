//! Search in files (the Search panel): every text file under a folder, skipping what git ignores, `.git`,
//! binaries and big files. Runs only when the user asks (Enter); a newer search stops an older one (`stop`).

use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use ignore::{WalkBuilder, WalkState};
use regex::{Regex, RegexBuilder};
use serde::Serialize;

pub const MAX_HITS: usize = 1000;
const MAX_FILE: u64 = 2_000_000;
/// Bytes of a line shown (minified files have huge lines): from its start, or from a little before its first
/// match when that is further in (the panel is narrow: the match must show).
const SHOWN: usize = 240;
const BEFORE: usize = 10;

/// One matching line.
#[derive(Serialize, Debug)]
pub struct Hit {
    pub line: usize,
    /// The line without its indent, cut around the first match ("…" where cut).
    pub text: String,
    /// Matches in `text`, as UTF-16 offsets (JavaScript string indexes).
    pub ranges: Vec<[usize; 2]>,
    /// The first match in the whole line, UTF-16 (where the editor puts the selection).
    pub col: usize,
    pub len: usize,
}

#[derive(Serialize, Debug)]
pub struct FileHits {
    pub path: String,
    pub hits: Vec<Hit>,
}

#[derive(Serialize, Debug)]
pub struct Found {
    /// Sorted by path, lines in order.
    pub files: Vec<FileHits>,
    /// Stopped at `MAX_HITS`.
    pub truncated: bool,
}

pub fn pattern(text: &str, case: bool, word: bool) -> Result<Regex, regex::Error> {
    let lit = regex::escape(text);
    let p = if word { format!(r"\b{lit}\b") } else { lit };
    RegexBuilder::new(&p).case_insensitive(!case).build()
}

pub fn search(root: &Path, re: &Regex, stop: &(dyn Fn() -> bool + Sync)) -> Found {
    let found = Mutex::new(Vec::new());
    let count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    WalkBuilder::new(root)
        .hidden(false) // .github, .claude...: only .git is skipped
        .filter_entry(|e| e.file_name() != ".git")
        .build_parallel()
        .run(|| {
            Box::new(|entry| {
                if stop() || truncated.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }
                let Ok(entry) = entry else {
                    return WalkState::Continue;
                };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return WalkState::Continue;
                }
                let hits = search_file(entry.path(), re, &count, &truncated);
                if !hits.is_empty() {
                    let path = entry.path().to_string_lossy().into_owned();
                    found.lock().unwrap().push(FileHits { path, hits });
                }
                WalkState::Continue
            })
        });
    let mut files = found.into_inner().unwrap();
    files.sort_by_key(|f| f.path.to_lowercase());
    Found {
        files,
        truncated: truncated.into_inner(),
    }
}

fn search_file(path: &Path, re: &Regex, count: &AtomicUsize, truncated: &AtomicBool) -> Vec<Hit> {
    if std::fs::metadata(path).map_or(true, |m| m.len() > MAX_FILE) {
        return Vec::new();
    }
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return Vec::new(); // binary
    }
    let text = String::from_utf8_lossy(&bytes);
    if !re.is_match(&text) {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for (i, line) in text.split('\n').enumerate() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let matches: Vec<_> = re.find_iter(line).map(|m| m.range()).collect();
        let Some(first) = matches.first().cloned() else {
            continue;
        };
        if count.fetch_add(1, Ordering::Relaxed) >= MAX_HITS {
            truncated.store(true, Ordering::Relaxed);
            break;
        }
        let u16s = |s: &str| s.encode_utf16().count();
        // A match may start inside the indent (text searched with its leading spaces): the line is shown
        // from there. Unclamped, the subtraction below wrapped and the search never ended.
        let indent = (line.len() - line.trim_start().len()).min(first.start);
        let mut start = if first.start - indent > BEFORE + 8 {
            first.start - BEFORE
        } else {
            indent
        };
        while !line.is_char_boundary(start) {
            start -= 1;
        }
        let mut end = (start + SHOWN).min(line.len());
        while !line.is_char_boundary(end) {
            end -= 1;
        }
        let lead = if start > indent { "…" } else { "" };
        let tail = if end < line.len() { "…" } else { "" };
        let at = |b: usize| u16s(lead) + u16s(&line[start..b.clamp(start, end)]);
        hits.push(Hit {
            line: i + 1,
            text: format!("{lead}{}{tail}", &line[start..end]),
            ranges: matches
                .iter()
                .filter(|m| m.start < end)
                .map(|m| [at(m.start), at(m.end)])
                .collect(),
            col: u16s(&line[..first.start]),
            len: u16s(&line[first.clone()]),
        });
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn run(root: &Path, text: &str, case: bool, word: bool) -> Found {
        search(root, &pattern(text, case, word).unwrap(), &|| false)
    }

    fn names(root: &Path, f: &Found) -> Vec<String> {
        let base = root.to_string_lossy().len() + 1;
        f.files
            .iter()
            .map(|f| f.path[base..].replace('\\', "/"))
            .collect()
    }

    #[test]
    fn finds_lines_in_text_files_and_skips_ignored_binary_and_git() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::process::Command::new("git")
            .arg("init")
            .arg("-q")
            .current_dir(r)
            .status()
            .unwrap();
        fs::create_dir_all(r.join("src/deep")).unwrap();
        fs::create_dir_all(r.join("target")).unwrap();
        fs::create_dir_all(r.join(".github")).unwrap();
        fs::write(r.join(".gitignore"), "target/\n").unwrap();
        fs::write(
            r.join("b.txt"),
            "nothing\r\n    let needle = 1;\r\nneedle and Needle\r\n",
        )
        .unwrap();
        fs::write(r.join("src/deep/a.rs"), "fn needle() {}\n").unwrap();
        fs::write(r.join(".github/ci.yml"), "needle: yes\n").unwrap();
        fs::write(r.join("target/out.txt"), "needle\n").unwrap();
        fs::write(r.join("bin.dat"), b"needle\0\x01").unwrap();
        fs::write(r.join(".git/needle"), "needle\n").unwrap();

        let f = run(r, "needle", false, false);
        assert_eq!(names(r, &f), [".github/ci.yml", "b.txt", "src/deep/a.rs"]);
        assert!(!f.truncated);
        let b = &f.files[1].hits;
        assert_eq!(b.len(), 2);
        assert_eq!(
            (b[0].line, b[0].text.as_str(), b[0].col, b[0].len),
            (2, "let needle = 1;", 8, 6)
        );
        assert_eq!(b[0].ranges, [[4, 10]]);
        assert_eq!((b[1].line, b[1].text.as_str()), (3, "needle and Needle"));
        assert_eq!(b[1].ranges, [[0, 6], [11, 17]]);
    }

    #[test]
    fn match_case_and_whole_word() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(r.join("a.txt"), "Needle\nneedles\nneedle\n").unwrap();
        let lines = |f: Found| {
            f.files
                .iter()
                .flat_map(|f| f.hits.iter().map(|h| h.line))
                .collect::<Vec<_>>()
        };
        assert_eq!(lines(run(r, "needle", false, false)), [1, 2, 3]);
        assert_eq!(lines(run(r, "needle", true, false)), [2, 3]);
        assert_eq!(lines(run(r, "needle", false, true)), [1, 3]);
        assert_eq!(lines(run(r, "a.b", false, false)), Vec::<usize>::new()); // literal, not a regex
    }

    #[test]
    fn a_match_that_starts_in_the_indent_is_shown_from_there() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(r.join("a.txt"), "        x = 1\n").unwrap();
        let h = &run(r, "  x", false, false).files[0].hits[0];
        assert_eq!(h.text, "  x = 1");
        assert_eq!(h.ranges, [[0, 3]]);
    }

    #[test]
    fn long_line_is_cut_around_the_match_in_utf16_offsets() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        let line = format!("{}é needle {}", "x".repeat(500), "y".repeat(500));
        fs::write(r.join("min.js"), &line).unwrap();
        let h = &run(r, "needle", false, false).files[0].hits[0];
        assert!(h.text.starts_with('…') && h.text.ends_with('…'));
        assert!(h.text.len() < 260);
        let shown: Vec<u16> = h.text.encode_utf16().collect();
        let [a, b] = h.ranges[0];
        assert_eq!(String::from_utf16(&shown[a..b]).unwrap(), "needle");
        assert_eq!((h.col, h.len), (502, 6)); // "é" is one UTF-16 unit
        assert!(h.text.find("needle").unwrap() < 25); // shown in a narrow panel

        // Near the start: the line from its start (indent dropped).
        fs::write(r.join("min.js"), "\tlet a = needle(1);").unwrap();
        let h = &run(r, "needle", false, false).files[0].hits[0];
        assert_eq!((h.text.as_str(), h.col), ("let a = needle(1);", 9));
    }

    #[test]
    fn stops_at_the_limit_or_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(r.join("many.txt"), "hit\n".repeat(MAX_HITS + 50)).unwrap();
        let f = run(r, "hit", false, false);
        assert!(f.truncated);
        assert_eq!(f.files[0].hits.len(), MAX_HITS);
        let stopped = search(r, &pattern("hit", false, false).unwrap(), &|| true);
        assert!(stopped.files.is_empty());
    }
}
