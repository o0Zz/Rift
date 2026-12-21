//! Git: branch from `.git/HEAD` (file reads only, cheap enough for every prompt) and, on demand,
//! status/diff through the `git` CLI (respects the user's config).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;

#[derive(Debug, PartialEq, Serialize)]
pub struct Head {
    /// Repository root (the folder containing `.git`).
    pub root: PathBuf,
    /// Branch name, or a short commit id when detached.
    pub branch: String,
}

/// Finds the repository containing `cwd` and its current branch, without running git.
pub fn head(cwd: &Path) -> Option<Head> {
    let root = cwd.ancestors().find(|d| d.join(".git").exists())?;
    let dot_git = root.join(".git");
    // Worktrees and submodules: `.git` is a file pointing to the real git dir.
    let git_dir = if dot_git.is_file() {
        let text = std::fs::read_to_string(&dot_git).ok()?;
        let target = PathBuf::from(text.trim().strip_prefix("gitdir:")?.trim());
        if target.is_absolute() {
            target
        } else {
            root.join(target)
        }
    } else {
        dot_git
    };
    let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    let branch = match head.strip_prefix("ref: refs/heads/") {
        Some(name) => name.to_string(),
        None => head.chars().take(7).collect(),
    };
    Some(Head {
        root: root.to_path_buf(),
        branch,
    })
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Change {
    pub path: String,
    /// One letter: M modified, A added, D deleted, R renamed, ? untracked, U conflict.
    pub status: String,
    /// Old path of a rename: committing the rename must include it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig: Option<String>,
    /// Lines added and deleted; None for a binary file (or an untracked one too big to count).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<Lines>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Lines {
    pub added: u32,
    pub deleted: u32,
}

/// `git diff --numstat -z` -> lines per path ("12\t3\tpath\0", a rename "12\t3\t\0old\0new\0"); binary files
/// ("-\t-") left out.
fn parse_numstat(text: &str) -> HashMap<String, Lines> {
    let mut lines = HashMap::new();
    let mut fields = text.split('\0');
    while let Some(field) = fields.next() {
        let mut parts = field.splitn(3, '\t');
        let (Some(added), Some(deleted), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let path = if path.is_empty() {
            fields.next(); // the old path of a rename
            fields.next().unwrap_or_default()
        } else {
            path
        };
        if let (Ok(added), Ok(deleted)) = (added.parse(), deleted.parse()) {
            lines.insert(path.to_string(), Lines { added, deleted });
        }
    }
    lines
}

/// Lines of a new file, counted here (git has no numstat for untracked files). None for a binary file or one
/// over 1 MB.
fn count_lines(path: &Path) -> Option<Lines> {
    if std::fs::metadata(path).ok()?.len() > 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    let breaks = bytes.iter().filter(|&&b| b == b'\n').count();
    let added = breaks + usize::from(bytes.last().is_some_and(|&b| b != b'\n'));
    Some(Lines {
        added: added as u32,
        deleted: 0,
    })
}

fn git(root: &Path, args: &[&str]) -> Result<std::process::Output> {
    git_with_input(root, args, None)
}

/// Longest a git command may run: push/pull can wait on a login or a host key nobody answers.
const GIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// Runs git without a console window. `input` is written to stdin (e.g. a pathspec list).
fn git_with_input(
    root: &Path,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<std::process::Output> {
    crate::process::output(
        command(root, args),
        input.unwrap_or_default(),
        GIT_TIMEOUT,
        "git",
    )
}

/// `git args` in `root`, never waiting on a terminal prompt nobody sees (push/pull): it fails, or the
/// credential helper's own window asks.
fn command(root: &Path, args: &[&str]) -> std::process::Command {
    let mut cmd = crate::process::command("git");
    cmd.current_dir(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    cmd
}

/// Runs git; a failure is an error holding what git said.
fn run(root: &Path, args: &[&str]) -> Result<std::process::Output> {
    check(git(root, args)?)
}

/// What git printed.
fn stdout(out: &std::process::Output) -> std::borrow::Cow<'_, str> {
    String::from_utf8_lossy(&out.stdout)
}

/// The paths of `files` (`(path, untracked)`) that are untracked, or those that are not.
fn paths(files: &[(String, bool)], untracked: bool) -> Vec<&str> {
    files
        .iter()
        .filter(|(_, u)| *u == untracked)
        .map(|(p, _)| p.as_str())
        .collect()
}

/// A `git diff` against HEAD, or against the index before the first commit (no HEAD yet).
fn diff_head(root: &Path, options: &[&str], paths: &[&str]) -> Result<std::process::Output> {
    let args = |base: &'static str| {
        [
            &["--no-optional-locks", "diff"][..],
            options,
            &[base, "--"],
            paths,
        ]
        .concat()
    };
    let out = git(root, &args("HEAD"))?;
    if out.status.success() {
        Ok(out)
    } else {
        git(root, &args("--cached"))
    }
}

fn check(out: std::process::Output) -> Result<std::process::Output> {
    if out.status.success() {
        return Ok(out);
    }
    bail!("{}", crate::process::failure_text(&out))
}

/// Runs git `args` on exactly `paths`, NUL-separated on stdin: no command-line length limit, any file name.
fn git_paths<'a>(
    root: &Path,
    args: &[&str],
    paths: impl IntoIterator<Item = &'a str>,
) -> Result<std::process::Output> {
    let mut spec = Vec::new();
    for path in paths {
        spec.extend_from_slice(path.as_bytes());
        spec.push(0);
    }
    let args = [args, &["--pathspec-from-file=-", "--pathspec-file-nul"][..]].concat();
    check(git_with_input(root, &args, Some(&spec))?)
}

/// Commits exactly the given files (`(path, untracked)`: new, modified, deleted, renamed — both sides of a
/// rename) with `message`. Other staged changes stay staged. Returns git's one-line summary of the new commit.
pub fn commit(root: &Path, files: &[(String, bool)], message: &str) -> Result<String> {
    if message.trim().is_empty() {
        bail!("Empty commit message");
    }
    if files.is_empty() {
        bail!("No file selected");
    }
    // New files must be added first; `commit --only` takes care of everything git already tracks.
    // --literal-pathspecs: `[id].tsx` is a file name, not a glob.
    let new_files = paths(files, true);
    if !new_files.is_empty() {
        git_paths(root, &["--literal-pathspecs", "add"], new_files)?;
    }
    let out = git_paths(
        root,
        &["--literal-pathspecs", "commit", "--only", "-m", message],
        files.iter().map(|(p, _)| p.as_str()),
    )?;
    let text = stdout(&out);
    Ok(text.lines().next().unwrap_or_default().to_string())
}

/// Throws away the changes of exactly the given files (`(path, untracked)`, both sides of a rename): a file HEAD
/// has goes back to it (index and working tree); one HEAD lacks (untracked, newly added, a rename's new name) is
/// unstaged and moved to the Recycle Bin / Trash, never deleted for good. Other files are left alone.
pub fn discard(root: &Path, files: &[(String, bool)]) -> Result<()> {
    if files.is_empty() {
        bail!("No file selected");
    }
    // In the index, not in HEAD: added, or the new side of a rename (--no-renames splits it into D + A).
    let out = run(
        root,
        &[
            "diff",
            "--cached",
            "--no-renames",
            "--name-only",
            "--diff-filter=A",
            "-z",
        ],
    )?;
    let text = stdout(&out);
    let added: std::collections::HashSet<&str> =
        text.split('\0').filter(|p| !p.is_empty()).collect();
    let staged_new: Vec<&str> = files
        .iter()
        .filter(|(p, _)| added.contains(p.as_str()))
        .map(|(p, _)| p.as_str())
        .collect();
    let tracked: Vec<&str> = files
        .iter()
        .filter(|(p, untracked)| !untracked && !added.contains(p.as_str()))
        .map(|(p, _)| p.as_str())
        .collect();
    let new: Vec<_> = files
        .iter()
        .filter(|(p, untracked)| *untracked || added.contains(p.as_str()))
        .map(|(p, _)| p)
        .collect();
    if !staged_new.is_empty() {
        // `rm --cached` works before the first commit too; -f: staged and edited again is fine here.
        git_paths(
            root,
            &["--literal-pathspecs", "rm", "--cached", "-f", "-q"],
            staged_new,
        )?;
    }
    if !tracked.is_empty() {
        git_paths(
            root,
            &[
                "--literal-pathspecs",
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
            ],
            tracked,
        )?;
    }
    for path in new {
        let file = root.join(path);
        if file.exists() {
            crate::files::trash(&file).with_context(|| format!("Move {path} to the trash"))?;
        }
    }
    Ok(())
}

/// What the tab shows next to its branch: lines changed against HEAD, commits ahead/behind upstream.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Stats {
    pub added: u32,
    pub deleted: u32,
    pub ahead: u32,
    pub behind: u32,
}

/// `git diff --shortstat`: " 3 files changed, 12 insertions(+), 3 deletions(-)" -> (12, 3).
fn parse_shortstat(text: &str) -> (u32, u32) {
    let count = |word: &str| {
        text.split(',')
            .find(|part| part.contains(word))
            .and_then(|part| part.split_whitespace().next()?.parse().ok())
            .unwrap_or(0)
    };
    (count("insertion"), count("deletion"))
}

/// `git status --porcelain=v2 --branch`: the "# branch.ab +1 -2" line -> (1, 2); none without upstream.
fn parse_ahead_behind(text: &str) -> (u32, u32) {
    text.lines()
        .find_map(|l| l.strip_prefix("# branch.ab "))
        .and_then(|ab| {
            let mut it = ab.split_whitespace();
            let ahead = it.next()?.trim_start_matches('+').parse().ok()?;
            let behind = it.next()?.trim_start_matches('-').parse().ok()?;
            Some((ahead, behind))
        })
        .unwrap_or((0, 0))
}

/// Both git commands run in parallel (~80 ms on Windows, mostly git's process start).
pub fn stats(root: &Path) -> Result<Stats> {
    let (status, diff) = std::thread::scope(|s| {
        let diff = s.spawn(|| {
            git(
                root,
                &["--no-optional-locks", "diff", "HEAD", "--shortstat"],
            )
        });
        let status = run(
            root,
            &[
                "--no-optional-locks",
                "status",
                "--porcelain=v2",
                "--branch",
                "--untracked-files=no",
            ],
        );
        (status, diff.join())
    });
    let status = status?;
    let diff = diff.map_err(|_| anyhow::anyhow!("git diff panicked"))??;
    let (added, deleted) = parse_shortstat(&stdout(&diff));
    let (ahead, behind) = parse_ahead_behind(&stdout(&status));
    Ok(Stats {
        added,
        deleted,
        ahead,
        behind,
    })
}

/// Creates a git worktree for `branch` next to the repository, in `<repo>.worktrees/<branch>`, so
/// parallel agents work on separate checkouts. Creates the branch from HEAD unless it exists.
/// Returns the worktree folder.
pub fn worktree_add(root: &Path, branch: &str) -> Result<PathBuf> {
    valid_branch(root, branch)?;
    let repo = root
        .file_name()
        .context("repository has no folder name")?
        .to_string_lossy();
    let parent = root.parent().context("repository has no parent folder")?;
    let path = parent
        .join(format!("{repo}.worktrees"))
        .join(branch.replace(['/', '\\'], "-"));
    if path.exists() {
        bail!("{} already exists", path.display());
    }
    let target = path.to_string_lossy().into_owned();
    let exists = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )?
    .status
    .success();
    if exists {
        run(root, &["worktree", "add", &target, branch])?;
    } else {
        run(root, &["worktree", "add", "-b", branch, &target])?;
    }
    Ok(path)
}

/// The commands typed in a new tab to clone `url` into its folder `name` and go in it: `git clone`, then
/// `cd`. They go through the user's shell (progress and credential prompts show in the tab), so both are
/// checked to need no quoting in any shell: no spaces, quotes, variables or separators, nothing taken for
/// an option (a leading `-`).
pub fn clone_commands(url: &str, name: &str) -> Result<[String; 2]> {
    let plain = |s: &str, extra: &str| {
        s.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c) || extra.contains(c))
    };
    if url.len() > 2048 || !plain(url, ":/@~+=") {
        bail!("Not a repository URL Rift can clone: {url}");
    }
    if name.len() > 255 || !plain(name, "") {
        bail!("Folder name: letters, digits, - . _ only, got {name}");
    }
    Ok([format!("git clone {url} {name}"), format!("cd {name}")])
}

/// Diff of several files, for an AI commit message: capped at `max` bytes. Tracked files in one git call
/// per hundred paths (a command line has a length limit), untracked ones one by one.
pub fn diff_many(root: &Path, changes: &[(String, bool)], max: usize) -> Result<String> {
    let mut all = String::new();
    for some in paths(changes, false).chunks(100) {
        all.push_str(&diff_tracked(root, some)?);
        if all.len() > max {
            return Ok(truncated(all, max));
        }
    }
    for path in paths(changes, true) {
        all.push_str(&diff(root, path, true)?);
        if all.len() > max {
            return Ok(truncated(all, max));
        }
    }
    Ok(all)
}

/// `text` cut to at most `max` bytes (on a character boundary), saying so.
fn truncated(mut text: String, max: usize) -> String {
    if text.len() > max {
        let cut = (0..=max)
            .rev()
            .find(|&i| text.is_char_boundary(i))
            .unwrap_or(0);
        text.truncate(cut);
        text.push_str("\n… (diff truncated)\n");
    }
    text
}

/// Changed files with their line counts. The numstat runs in parallel with the status: no extra wait.
pub fn status(root: &Path) -> Result<Vec<Change>> {
    let (out, numstat) = std::thread::scope(|s| {
        let numstat = s.spawn(|| diff_head(root, &["--numstat", "-z", "-M"], &[]));
        let out = run(
            root,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        );
        (out, numstat.join())
    });
    let out = out?;
    let text = stdout(&out);
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        let (xy, path) = entry.split_at(3.min(entry.len()));
        let (x, y) = (
            xy.chars().next().unwrap_or(' '),
            xy.chars().nth(1).unwrap_or(' '),
        );
        let orig = if x == 'R' || x == 'C' {
            fields.next().map(String::from) // the old path of a rename/copy
        } else {
            None
        };
        let status = match (x, y) {
            ('?', _) => '?',
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => 'U',
            (' ', y) => y,
            (x, _) => x,
        };
        changes.push(Change {
            path: path.to_string(),
            status: status.to_string(),
            orig,
            lines: None,
        });
    }
    let counts = numstat
        .ok()
        .and_then(Result::ok)
        .map(|out| parse_numstat(&stdout(&out)))
        .unwrap_or_default();
    // Many new files (an unignored build folder) would mean reading them all: only the first ones are counted.
    let mut untracked = 0;
    for change in &mut changes {
        change.lines = if change.status == "?" {
            untracked += 1;
            (untracked <= 200)
                .then(|| count_lines(&root.join(&change.path)))
                .flatten()
        } else {
            counts.get(&change.path).copied()
        };
    }
    Ok(changes)
}

const MAX_DIFF: usize = 512 * 1024;

fn capped_diff(out: &std::process::Output) -> String {
    truncated(stdout(out).into_owned(), MAX_DIFF)
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Branch {
    pub name: String,
    pub current: bool,
    /// A remote branch (`origin/x`) with no local branch of that name: switching to it creates one.
    pub remote: bool,
}

/// Local branches, then remote branches not checked out locally; each most recently committed first.
pub fn branches(root: &Path) -> Result<Vec<Branch>> {
    let out = run(
        root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(HEAD)%00%(symref)%00%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let text = stdout(&out);
    let mut local = Vec::new();
    let mut remote = Vec::new();
    for line in text.lines() {
        let mut f = line.split('\0');
        let (Some(head), Some(symref), Some(name)) = (f.next(), f.next(), f.next()) else {
            continue;
        };
        if let Some(name) = name.strip_prefix("refs/heads/") {
            local.push(Branch {
                name: name.to_string(),
                current: head == "*",
                remote: false,
            });
        } else if let Some(name) = name.strip_prefix("refs/remotes/") {
            // `origin/HEAD` only points at another remote branch.
            if symref.is_empty() {
                remote.push(name.to_string());
            }
        }
    }
    let is_local = |r: &str| {
        r.split_once('/')
            .is_some_and(|(_, n)| local.iter().any(|b| b.name == n))
    };
    let remote: Vec<_> = remote
        .into_iter()
        .filter(|r| !is_local(r))
        .map(|name| Branch {
            name,
            current: false,
            remote: true,
        })
        .collect();
    local.extend(remote);
    Ok(local)
}

fn valid_branch(root: &Path, name: &str) -> Result<()> {
    run(root, &["check-ref-format", "--branch", name]).context("invalid branch name")?;
    Ok(())
}

/// Switches to an existing local branch. Git refuses (and says why) if local changes would be lost.
pub fn switch(root: &Path, branch: &str) -> Result<()> {
    valid_branch(root, branch)?;
    run(root, &["switch", branch])?;
    Ok(())
}

/// Switches to remote branch `origin/x` through a new local branch `x` tracking it.
pub fn track(root: &Path, remote_branch: &str) -> Result<()> {
    valid_branch(root, remote_branch)?;
    run(root, &["switch", "--track", remote_branch])?;
    Ok(())
}

/// Creates `branch` from the current commit and switches to it (local changes come along).
pub fn create_branch(root: &Path, branch: &str) -> Result<()> {
    valid_branch(root, branch)?;
    run(root, &["switch", "-c", branch])?;
    Ok(())
}

/// Last line git printed (push/pull talk on stderr), as a short summary.
fn summary(out: &std::process::Output, fallback: &str) -> String {
    let text = format!("{}\n{}", stdout(out), String::from_utf8_lossy(&out.stderr));
    text.lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

/// `git push`; a branch without upstream is pushed to the first remote and tracks it from then on.
pub fn push(root: &Path) -> Result<String> {
    let has_upstream = git(root, &["rev-parse", "--abbrev-ref", "@{upstream}"])?
        .status
        .success();
    let out = if has_upstream {
        run(root, &["push"])?
    } else {
        let remotes = run(root, &["remote"])?;
        let remotes = stdout(&remotes);
        let remote = remotes.lines().next().context("no remote to push to")?;
        run(root, &["push", "-u", remote, "HEAD"])?
    };
    Ok(summary(&out, "Pushed"))
}

/// `git pull`: `rebase` = `--rebase --autostash` (local commits replayed on top, uncommitted changes set aside
/// and put back), else the user's own settings (merge or rebase). Git explains when it cannot. Then the
/// submodules move to the commits it brought, new ones cloned (`submodule update --init --recursive`).
pub fn pull(root: &Path, rebase: bool) -> Result<String> {
    let args: &[&str] = if rebase {
        &["pull", "--rebase", "--autostash"]
    } else {
        &["pull"]
    };
    let out = run(root, args)?;
    if root.join(".gitmodules").exists() {
        run(root, &["submodule", "update", "--init", "--recursive"])
            .map_err(|e| anyhow::anyhow!("Pulled, but the submodules were not updated: {e}"))?;
    }
    Ok(summary(&out, "Pulled"))
}

/// `git fetch` in the background, so "behind" counts what the remote has now. Must never ask anything:
/// no terminal or credential-manager prompt, ssh in batch mode (unless the user set their own ssh command).
pub fn fetch(root: &Path) -> Result<()> {
    let mut cmd = command(root, &["fetch", "--quiet"]);
    cmd.env("GCM_INTERACTIVE", "never");
    let own_ssh = std::env::var_os("GIT_SSH_COMMAND").is_some()
        || std::env::var_os("GIT_SSH").is_some()
        || git(root, &["config", "core.sshCommand"])?.status.success();
    if !own_ssh {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    check(crate::process::output(cmd, &[], GIT_TIMEOUT, "git")?)?;
    Ok(())
}

/// The open pull request of a branch, as its host reports it.
#[derive(Debug, PartialEq, Serialize)]
pub struct PullRequest {
    pub number: u64,
    pub url: String,
    pub draft: bool,
}

#[derive(Debug, PartialEq)]
enum Host {
    GitHub,
    AzureDevOps,
}

/// The host of a remote URL that Rift can ask about pull requests (https or ssh).
fn host_of(remote: &str) -> Option<Host> {
    let remote = remote.to_ascii_lowercase();
    if remote.contains("github.com") {
        Some(Host::GitHub)
    } else if remote.contains("dev.azure.com") || remote.contains(".visualstudio.com") {
        Some(Host::AzureDevOps)
    } else {
        None
    }
}

/// Longest a host CLI may take to list pull requests (`az` starts Python, ~2 s).
const PR_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// `branch`'s open pull request, asked of the host's CLI: `gh` (GitHub) or `az` (Azure DevOps), on `origin`, else
/// the first remote. None when there is none, the host is another one, or the CLI is missing, logged out or failing:
/// nothing to show, nothing to report. Never prompts.
pub fn pull_request(root: &Path, branch: &str) -> Option<PullRequest> {
    let remote = run(root, &["remote", "get-url", "origin"])
        .or_else(|_| {
            let remotes = run(root, &["remote"])?;
            let first = stdout(&remotes)
                .lines()
                .next()
                .unwrap_or_default()
                .to_string();
            run(root, &["remote", "get-url", &first])
        })
        .ok()?;
    let source = format!("refs/heads/{branch}");
    type Parse = fn(&str) -> Option<PullRequest>;
    let (program, args, parse): (&str, Vec<&str>, Parse) = match host_of(&stdout(&remote))? {
        Host::GitHub => (
            "gh",
            vec![
                "pr",
                "list",
                "--head",
                branch,
                "--state",
                "open",
                "--json",
                "number,url,isDraft",
                "--limit",
                "1",
            ],
            parse_gh,
        ),
        Host::AzureDevOps => (
            "az",
            vec![
                "repos",
                "pr",
                "list",
                "--detect",
                "true",
                "--source-branch",
                &source,
                "--status",
                "active",
                "--top",
                "1",
                "--output",
                "json",
            ],
            parse_az,
        ),
    };
    let mut cmd = crate::process::command(crate::process::find_program(program));
    cmd.current_dir(root)
        .args(&args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1");
    let out = crate::process::output(cmd, &[], PR_TIMEOUT, program).ok()?;
    if !out.status.success() {
        return None;
    }
    parse(&String::from_utf8_lossy(&out.stdout))
}

/// `gh pr list --json number,url,isDraft`: the first one.
fn parse_gh(json: &str) -> Option<PullRequest> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let pr = v.get(0)?;
    Some(PullRequest {
        number: pr["number"].as_u64()?,
        url: pr["url"].as_str()?.to_string(),
        draft: pr["isDraft"].as_bool().unwrap_or(false),
    })
}

/// `az repos pr list -o json`: the first one; its page is the repository's page + `/pullrequest/<id>`.
fn parse_az(json: &str) -> Option<PullRequest> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let pr = v.get(0)?;
    let number = pr["pullRequestId"].as_u64()?;
    let repo = pr["repository"]["webUrl"].as_str()?.trim_end_matches('/');
    Some(PullRequest {
        number,
        url: format!("{repo}/pullrequest/{number}"),
        draft: pr["isDraft"].as_bool().unwrap_or(false),
    })
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Commit {
    pub hash: String,
    pub short: String,
    pub author: String,
    pub email: String,
    /// Relative, e.g. "3 hours ago".
    pub date: String,
    /// Exact, e.g. "2026-11-09 14:03".
    pub when: String,
    pub subject: String,
    /// The message after the subject line (empty when there is none).
    pub body: String,
    /// Branches and tags pointing at this commit.
    pub refs: Vec<Ref>,
    /// How many commits it holds (itself and every ancestor): the first commit is 1. None in a history over
    /// `NUMBERED_MAX` commits.
    pub number: Option<usize>,
}

/// Up to this many commits, the history is numbered (its whole graph is read: ~1 MB per 10,000 commits).
const NUMBERED_MAX: usize = 50_000;

/// HEAD's commit graph, to number commits.
struct Graph {
    index: HashMap<String, usize>,
    parents: Vec<Vec<usize>>,
    /// Per commit, the last count that reached it (no set allocated per count).
    seen: Vec<usize>,
    counts: usize,
}

impl Graph {
    /// One `rev-list --parents HEAD`; None over `NUMBERED_MAX` commits or without commits.
    fn read(root: &Path) -> Option<Graph> {
        let limit = format!("-n{}", NUMBERED_MAX + 1);
        let out = git(root, &["rev-list", "--parents", &limit, "HEAD"]).ok()?;
        let text = stdout(&out);
        let lines: Vec<Vec<&str>> = text.lines().map(|l| l.split(' ').collect()).collect();
        if !out.status.success() || lines.len() > NUMBERED_MAX {
            return None;
        }
        let index: HashMap<String, usize> = lines
            .iter()
            .enumerate()
            .map(|(i, l)| (l[0].to_string(), i))
            .collect();
        // A shallow clone's missing parents are left out: its numbers count what it has.
        let parents = lines
            .iter()
            .map(|l| {
                l[1..]
                    .iter()
                    .filter_map(|p| index.get(*p).copied())
                    .collect()
            })
            .collect();
        let seen = vec![0; lines.len()];
        Some(Graph {
            index,
            parents,
            seen,
            counts: 0,
        })
    }

    /// The commits reachable from `hash`, itself included.
    fn number(&mut self, hash: &str) -> Option<usize> {
        let start = *self.index.get(hash)?;
        self.counts += 1;
        let mark = self.counts;
        self.seen[start] = mark;
        let mut stack = vec![start];
        let mut count = 0;
        while let Some(i) = stack.pop() {
            count += 1;
            for &p in &self.parents[i] {
                if self.seen[p] != mark {
                    self.seen[p] = mark;
                    stack.push(p);
                }
            }
        }
        Some(count)
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RefKind {
    /// The checked out branch, or "HEAD" when detached.
    Head,
    Branch,
    Remote,
    Tag,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Ref {
    pub name: String,
    pub kind: RefKind,
}

/// `%D` with `--decorate=full`: "HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1".
/// Only branches, remote branches and tags (no `origin/HEAD`, stash or notes).
fn parse_refs(text: &str) -> Vec<Ref> {
    text.split(", ")
        .filter_map(|item| {
            if item == "HEAD" {
                return Some(Ref {
                    name: "HEAD".into(),
                    kind: RefKind::Head,
                });
            }
            let (head, full) = match item.strip_prefix("HEAD -> ") {
                Some(rest) => (true, rest),
                None => (false, item.strip_prefix("tag: ").unwrap_or(item)),
            };
            let (kind, name) = if let Some(n) = full.strip_prefix("refs/heads/") {
                (if head { RefKind::Head } else { RefKind::Branch }, n)
            } else if let Some(n) = full.strip_prefix("refs/remotes/") {
                if n.ends_with("/HEAD") {
                    return None;
                }
                (RefKind::Remote, n)
            } else {
                (RefKind::Tag, full.strip_prefix("refs/tags/")?)
            };
            Some(Ref {
                name: name.into(),
                kind,
            })
        })
        .collect()
}

/// The last `max` commits of HEAD, or only those that changed `file` (renames followed);
/// empty for a repository without commits.
pub fn log(root: &Path, max: usize, file: Option<&str>) -> Result<Vec<Commit>> {
    let max = format!("-n{max}");
    let mut args = vec![
        "--literal-pathspecs",
        "log",
        &max,
        "--decorate=full",
        "--date=format:%Y-%m-%d %H:%M",
        "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%ar%x1f%ad%x1f%s%x1f%D%x1f%b%x1e",
    ];
    if let Some(file) = file {
        args.extend(["--follow", "--", file]);
    }
    // The graph is read beside the log.
    let (out, mut graph) = std::thread::scope(|s| {
        let graph = s.spawn(|| Graph::read(root));
        (git(root, &args), graph.join().ok().flatten())
    });
    let out = out?;
    if !out.status.success() {
        let has_head = git(root, &["rev-parse", "--verify", "--quiet", "HEAD"])?;
        return if has_head.status.success() {
            check(out).map(|_| Vec::new())
        } else {
            Ok(Vec::new())
        };
    }
    Ok(stdout(&out)
        .split('\x1e')
        .filter_map(|record| {
            let f: Vec<_> = record.trim_start_matches('\n').split('\x1f').collect();
            (f.len() == 9).then(|| Commit {
                number: graph.as_mut().and_then(|g| g.number(f[0])),
                hash: f[0].into(),
                short: f[1].into(),
                author: f[2].into(),
                email: f[3].into(),
                date: f[4].into(),
                when: f[5].into(),
                subject: f[6].into(),
                refs: parse_refs(f[7]),
                body: f[8].trim().into(),
            })
        })
        .collect())
}

fn valid_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || !rev.chars().all(|c| c.is_ascii_hexdigit()) {
        bail!("not a commit id: {rev}");
    }
    Ok(())
}

/// `git diff --name-status -z` -> changes ("R100\0old\0new" for a rename).
fn parse_name_status(text: &str) -> Vec<Change> {
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    let mut changes = Vec::new();
    while let Some(status) = fields.next() {
        let letter = status.chars().next().unwrap_or('M');
        let orig = if letter == 'R' || letter == 'C' {
            fields.next().map(String::from)
        } else {
            None
        };
        let Some(path) = fields.next() else { break };
        changes.push(Change {
            path: path.to_string(),
            status: letter.to_string(),
            orig,
            lines: None,
        });
    }
    changes
}

/// What a range starting at commit `oldest` is compared against, so that `oldest`'s own changes count:
/// its parent, or the empty tree for the first commit.
fn before(root: &Path, oldest: &str) -> Result<String> {
    valid_rev(oldest)?;
    let parent = git(
        root,
        &["rev-parse", "--verify", "--quiet", &format!("{oldest}^")],
    )?;
    Ok(if parent.status.success() {
        stdout(&parent).trim().to_string()
    } else {
        "4b825dc642cb6eb9a060e54bf8d69288fbee4904".into() // git's empty tree
    })
}

/// Runs the git command showing what commit `to` changed, or the commits after `base` up to `to` (see `before`),
/// with `options` and for `path` only if given. `show` also works for the first commit, which has no parent
/// to diff against. A merge is compared with its first parent (what the merge brought in, like GitHub): the
/// default combined diff lists cleanly merged files but shows no line of them.
fn compare(
    root: &Path,
    base: Option<&str>,
    to: &str,
    options: &[&str],
    path: Option<&str>,
) -> Result<std::process::Output> {
    let mut args = match base {
        Some(_) => vec!["diff"],
        None => vec!["show", "--format=", "--diff-merges=first-parent"],
    };
    args.extend(options);
    args.push("-M");
    args.extend(base);
    args.push(to);
    if let Some(path) = path {
        args.extend(["--", path]);
    }
    run(root, &args)
}

/// Files changed by commit `to` (`from` None), or by the commits `from` (oldest) to `to`, both included.
pub fn commit_files(root: &Path, from: Option<&str>, to: &str) -> Result<Vec<Change>> {
    valid_rev(to)?;
    let base = from.map(|from| before(root, from)).transpose()?;
    let base = base.as_deref();
    // Names and line counts: one git command each, in parallel.
    let (names, numstat) = std::thread::scope(|s| {
        let numstat = s.spawn(|| compare(root, base, to, &["--numstat", "-z"], None));
        let names = compare(root, base, to, &["--name-status", "-z"], None);
        (names, numstat.join())
    });
    let counts = numstat
        .ok()
        .and_then(Result::ok)
        .map(|out| parse_numstat(&stdout(&out)))
        .unwrap_or_default();
    let mut changes = parse_name_status(&stdout(&names?));
    for change in &mut changes {
        change.lines = counts.get(&change.path).copied();
    }
    Ok(changes)
}

/// Diff of one file in commit `to`, or over the commits `from` (oldest) to `to`, both included.
pub fn commit_diff(root: &Path, from: Option<&str>, to: &str, path: &str) -> Result<String> {
    valid_rev(to)?;
    let base = from.map(|from| before(root, from)).transpose()?;
    let out = compare(root, base.as_deref(), to, &["--no-color"], Some(path))?;
    Ok(capped_diff(&out))
}

/// Diff of one file against HEAD (staged + unstaged). Untracked files show as fully added.
pub fn diff(root: &Path, path: &str, untracked: bool) -> Result<String> {
    if !untracked {
        return diff_tracked(root, &[path]);
    }
    // --no-index exits with 1 when the files differ, which is always the case here.
    let out = git(
        root,
        &["diff", "--no-color", "--no-index", "--", "/dev/null", path],
    )?;
    Ok(capped_diff(&out))
}

/// Diff of tracked files against HEAD (against the index before the first commit).
fn diff_tracked(root: &Path, paths: &[&str]) -> Result<String> {
    Ok(capped_diff(&diff_head(root, &["--no-color"], paths)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, args: &[&str]) {
        assert!(git(root, args).unwrap().status.success(), "git {args:?}");
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        run(r, &["init", "-q", "-b", "main"]);
        run(r, &["config", "user.email", "t@t"]);
        run(r, &["config", "user.name", "t"]);
        std::fs::write(r.join("kept.txt"), "one\ntwo\n").unwrap();
        std::fs::write(r.join("gone.txt"), "x\n").unwrap();
        run(r, &["add", "."]);
        run(r, &["commit", "-q", "-m", "init"]);
        dir
    }

    #[test]
    fn clone_commands_need_no_quoting() {
        assert_eq!(
            clone_commands("https://github.com/o0Zz/Rift.git", "Rift").unwrap(),
            ["git clone https://github.com/o0Zz/Rift.git Rift", "cd Rift"]
        );
        assert!(clone_commands("git@github.com:o0Zz/Rift.git", "my_rift-2.x").is_ok());
        for url in [
            "",
            "--upload-pack=x",
            "https://x/a b",
            "https://x/a;calc",
            "https://x/$HOME",
            "https://x/a&b",
            "https://x/%PATH%",
            "https://x/\"a",
        ] {
            assert!(clone_commands(url, "a").is_err(), "{url}");
        }
        for name in [
            "", "-x", ".", "..", "a b", "a/b", "a\\b", "C:x", "$x", "a;b",
        ] {
            assert!(clone_commands("https://x/a", name).is_err(), "{name}");
        }
    }

    #[test]
    fn numbers_count_every_ancestor_across_merges() {
        let dir = repo();
        let r = dir.path();
        run(r, &["switch", "-q", "-c", "side"]);
        run(r, &["commit", "-q", "--allow-empty", "-m", "side 1"]);
        run(r, &["commit", "-q", "--allow-empty", "-m", "side 2"]);
        run(r, &["switch", "-q", "main"]);
        run(r, &["commit", "-q", "--allow-empty", "-m", "main 2"]);
        run(r, &["merge", "-q", "--no-ff", "-m", "merge", "side"]);
        let number = |subject: &str| {
            log(r, 10, None)
                .unwrap()
                .into_iter()
                .find(|c| c.subject == subject)
                .unwrap()
                .number
        };
        assert_eq!(number("init"), Some(1));
        assert_eq!(number("main 2"), Some(2));
        assert_eq!(number("side 2"), Some(3)); // init, side 1, side 2
        assert_eq!(number("merge"), Some(5));
        // A file's history keeps the numbers of the whole history.
        let file = log(r, 10, Some("kept.txt")).unwrap();
        assert_eq!(file[0].number, Some(1));
    }

    #[test]
    fn head_finds_root_and_branch_from_a_subfolder() {
        let dir = repo();
        let sub = dir.path().join("a").join("b");
        std::fs::create_dir_all(&sub).unwrap();
        let h = head(&sub).unwrap();
        assert_eq!(h.root, dir.path());
        assert_eq!(h.branch, "main");
        run(dir.path(), &["checkout", "-q", "-b", "feature/x"]);
        assert_eq!(head(&sub).unwrap().branch, "feature/x");
    }

    #[test]
    fn head_is_none_outside_a_repo() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(head(dir.path()), None);
    }

    #[test]
    fn status_and_diff_cover_modified_deleted_and_untracked() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "one\nTWO\n").unwrap();
        std::fs::remove_file(r.join("gone.txt")).unwrap();
        std::fs::create_dir(r.join("new dir")).unwrap();
        std::fs::write(r.join("new dir").join("é.txt"), "hello\n").unwrap();

        let mut changes = status(r).unwrap();
        changes.sort_by(|a, b| a.path.cmp(&b.path));
        let summary: Vec<_> = changes
            .iter()
            .map(|c| (c.path.as_str(), c.status.as_str()))
            .collect();
        assert_eq!(
            summary,
            [("gone.txt", "D"), ("kept.txt", "M"), ("new dir/é.txt", "?")]
        );

        let d = diff(r, "kept.txt", false).unwrap();
        assert!(d.contains("-two") && d.contains("+TWO"), "{d}");
        let d = diff(r, "new dir/é.txt", true).unwrap();
        assert!(d.contains("+hello"), "{d}");
    }

    fn line_counts(changes: &[Change]) -> Vec<(&str, Option<(u32, u32)>)> {
        let mut counts: Vec<_> = changes
            .iter()
            .map(|c| (c.path.as_str(), c.lines.map(|l| (l.added, l.deleted))))
            .collect();
        counts.sort();
        counts
    }

    #[test]
    fn status_counts_lines_per_file() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::remove_file(r.join("gone.txt")).unwrap();
        std::fs::write(r.join("new.txt"), "a\nb\nno newline at the end").unwrap();
        std::fs::write(r.join("blob.bin"), [0u8, 1, 2]).unwrap();
        assert_eq!(
            line_counts(&status(r).unwrap()),
            [
                ("blob.bin", None),
                ("gone.txt", Some((0, 1))),
                ("kept.txt", Some((2, 1))),
                ("new.txt", Some((3, 0))),
            ]
        );
    }

    #[test]
    fn status_counts_lines_of_a_rename_and_before_the_first_commit() {
        let dir = repo();
        let r = dir.path();
        run(r, &["mv", "kept.txt", "moved.txt"]);
        std::fs::write(r.join("moved.txt"), "one\ntwo\nthree\n").unwrap();
        run(r, &["add", "moved.txt"]);
        assert_eq!(
            line_counts(&status(r).unwrap()),
            [("moved.txt", Some((1, 0)))]
        );

        let fresh = tempfile::tempdir().unwrap();
        run(fresh.path(), &["init", "-q"]);
        std::fs::write(fresh.path().join("a.txt"), "x\ny\n").unwrap();
        run(fresh.path(), &["add", "a.txt"]);
        assert_eq!(
            line_counts(&status(fresh.path()).unwrap()),
            [("a.txt", Some((2, 0)))]
        );
    }

    #[test]
    fn commit_files_count_lines() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "one\n").unwrap();
        std::fs::write(r.join("new.txt"), "a\nb\n").unwrap();
        run(r, &["add", "."]);
        run(r, &["commit", "-q", "-m", "second"]);
        let head = String::from_utf8_lossy(&git(r, &["rev-parse", "HEAD"]).unwrap().stdout)
            .trim()
            .to_string();
        assert_eq!(
            line_counts(&commit_files(r, None, &head).unwrap()),
            [("kept.txt", Some((0, 1))), ("new.txt", Some((2, 0)))]
        );
    }

    fn committed_files(root: &Path) -> String {
        let out = git(root, &["show", "--name-status", "--format=%s", "HEAD"]).unwrap();
        stdout(&out).trim().replace('\t', " ")
    }

    #[test]
    fn commit_takes_only_the_selected_files() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "changed\n").unwrap();
        std::fs::remove_file(r.join("gone.txt")).unwrap();
        std::fs::write(r.join("[id].tsx"), "new\n").unwrap();
        std::fs::write(r.join("left out.txt"), "not now\n").unwrap();

        let files = [("kept.txt", false), ("gone.txt", false), ("[id].tsx", true)]
            .map(|(p, u)| (p.to_string(), u));
        let summary = commit(r, &files, "Pick some files").unwrap();
        assert!(summary.contains("Pick some files"), "{summary}");
        assert_eq!(
            committed_files(r),
            "Pick some files\n\nA [id].tsx\nD gone.txt\nM kept.txt"
        );
        // The unselected file is still pending.
        let left: Vec<_> = status(r).unwrap().into_iter().map(|c| c.path).collect();
        assert_eq!(left, ["left out.txt"]);
    }

    #[test]
    fn commit_keeps_other_staged_changes_staged() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "staged\n").unwrap();
        run(r, &["add", "kept.txt"]);
        std::fs::write(r.join("other.txt"), "x\n").unwrap();
        commit(r, &[("other.txt".into(), true)], "Only other").unwrap();
        assert_eq!(committed_files(r), "Only other\n\nA other.txt");
        let pending: Vec<_> = status(r)
            .unwrap()
            .into_iter()
            .map(|c| (c.path, c.status))
            .collect();
        assert_eq!(pending, [("kept.txt".to_string(), "M".to_string())]);
    }

    #[test]
    fn commit_includes_both_sides_of_a_rename() {
        let dir = repo();
        let r = dir.path();
        run(r, &["mv", "kept.txt", "renamed.txt"]);
        let change = status(r)
            .unwrap()
            .into_iter()
            .find(|c| c.status == "R")
            .unwrap();
        assert_eq!(change.orig.as_deref(), Some("kept.txt"));
        commit(
            r,
            &[(change.path, false), (change.orig.unwrap(), false)],
            "Rename",
        )
        .unwrap();
        assert!(status(r).unwrap().is_empty());
    }

    #[test]
    fn commit_rejects_empty_message_and_reports_git_errors() {
        let dir = repo();
        let r = dir.path();
        assert!(commit(r, &[("kept.txt".into(), false)], "  ").is_err());
        let err = commit(r, &[("does-not-exist.txt".into(), false)], "msg").unwrap_err();
        assert!(!err.to_string().is_empty());
    }

    #[test]
    fn discard_reverts_only_the_selected_files() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "changed\n").unwrap();
        run(r, &["add", "kept.txt"]); // staged too: both go back to HEAD
        std::fs::remove_file(r.join("gone.txt")).unwrap();
        std::fs::write(r.join("[id].tsx"), "new\n").unwrap();
        std::fs::write(r.join("added.txt"), "added\n").unwrap();
        run(r, &["add", "added.txt"]);
        std::fs::write(r.join("left out.txt"), "not now\n").unwrap();

        let files = [
            ("kept.txt", false),
            ("gone.txt", false),
            ("[id].tsx", true),
            ("added.txt", false),
        ]
        .map(|(p, u)| (p.to_string(), u));
        discard(r, &files).unwrap();
        // core.autocrlf may check it out with CRLF.
        let kept = std::fs::read_to_string(r.join("kept.txt")).unwrap();
        assert_eq!(kept.replace('\r', ""), "one\ntwo\n");
        assert!(r.join("gone.txt").exists());
        // New files are in the Recycle Bin / Trash, not deleted for good.
        assert!(!r.join("[id].tsx").exists() && !r.join("added.txt").exists());
        let left: Vec<_> = status(r).unwrap().into_iter().map(|c| c.path).collect();
        assert_eq!(left, ["left out.txt"]);
        assert!(discard(r, &[]).is_err());
    }

    #[test]
    fn discard_undoes_a_rename() {
        let dir = repo();
        let r = dir.path();
        run(r, &["mv", "kept.txt", "renamed.txt"]);
        let change = status(r)
            .unwrap()
            .into_iter()
            .find(|c| c.status == "R")
            .unwrap();
        discard(r, &[(change.path, false), (change.orig.unwrap(), false)]).unwrap();
        assert!(status(r).unwrap().is_empty());
        assert!(r.join("kept.txt").exists() && !r.join("renamed.txt").exists());
    }

    #[test]
    fn a_merge_shows_what_it_brought_in() {
        let dir = repo();
        let r = dir.path();
        run(r, &["checkout", "-q", "-b", "side"]);
        std::fs::write(
            r.join("kept.txt"),
            "one
two
three
",
        )
        .unwrap();
        run(r, &["commit", "-qam", "side"]);
        run(r, &["checkout", "-q", "main"]);
        std::fs::write(
            r.join("gone.txt"),
            "y
",
        )
        .unwrap();
        run(r, &["commit", "-qam", "main"]);
        run(r, &["merge", "-q", "--no-edit", "side"]);
        let head = git(r, &["rev-parse", "HEAD"]).unwrap();
        let head = stdout(&head).trim().to_string();
        let files: Vec<_> = commit_files(r, None, &head)
            .unwrap()
            .into_iter()
            .map(|c| (c.path, c.status))
            .collect();
        assert_eq!(files, [("kept.txt".to_string(), "M".to_string())]);
        let d = commit_diff(r, None, &head, "kept.txt").unwrap();
        assert!(d.contains("+three"), "{d}");
    }

    #[test]
    fn diff_many_is_capped() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "x\n".repeat(5000)).unwrap();
        std::fs::write(r.join("new.txt"), "y\n").unwrap();
        let d = diff_many(
            r,
            &[("kept.txt".into(), false), ("new.txt".into(), true)],
            1000,
        )
        .unwrap();
        assert!(
            d.len() < 1100 && d.ends_with("(diff truncated)\n"),
            "{}",
            d.len()
        );
    }

    #[test]
    fn diff_many_shows_every_file_tracked_or_not() {
        let dir = repo();
        let r = dir.path();
        for f in ["a.txt", "b.txt"] {
            std::fs::write(r.join(f), "one\n").unwrap();
        }
        run(r, &["add", "."]);
        run(r, &["commit", "-qm", "two files"]);
        std::fs::write(r.join("a.txt"), "one\nA\n").unwrap();
        std::fs::write(r.join("b.txt"), "one\nB\n").unwrap();
        std::fs::write(r.join("c d.txt"), "C\n").unwrap();
        let files = [("a.txt", false), ("b.txt", false), ("c d.txt", true)]
            .map(|(p, u)| (p.to_string(), u));
        let d = diff_many(r, &files, 60_000).unwrap();
        for added in ["+A", "+B", "+C"] {
            assert!(d.contains(added), "{added} missing in:\n{d}");
        }
    }

    #[test]
    fn worktree_add_creates_a_checkout_next_to_the_repo() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("app");
        std::fs::create_dir(&root).unwrap();
        run(&root, &["init", "-q", "-b", "main"]);
        run(&root, &["config", "user.email", "t@t"]);
        run(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        run(&root, &["add", "."]);
        run(&root, &["commit", "-q", "-m", "init"]);

        let wt = worktree_add(&root, "feature/login").unwrap();
        assert_eq!(
            wt,
            parent.path().join("app.worktrees").join("feature-login")
        );
        assert!(wt.join("a.txt").exists());
        assert_eq!(head(&wt).unwrap().branch, "feature/login");

        // An existing branch is checked out as is; the same folder twice is refused.
        run(&root, &["branch", "existing"]);
        assert_eq!(
            head(&worktree_add(&root, "existing").unwrap())
                .unwrap()
                .branch,
            "existing"
        );
        assert!(worktree_add(&root, "feature/login").is_err());
        assert!(worktree_add(&root, "bad..name").is_err());
    }

    #[test]
    fn parses_shortstat_and_ahead_behind() {
        assert_eq!(
            parse_shortstat(" 3 files changed, 12 insertions(+), 3 deletions(-)\n"),
            (12, 3)
        );
        assert_eq!(parse_shortstat(" 1 file changed, 1 insertion(+)"), (1, 0));
        assert_eq!(parse_shortstat(" 1 file changed, 2 deletions(-)"), (0, 2));
        assert_eq!(parse_shortstat(""), (0, 0));
        let status = "# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +4 -1\n";
        assert_eq!(parse_ahead_behind(status), (4, 1));
        assert_eq!(parse_ahead_behind("# branch.head main\n"), (0, 0)); // no upstream
    }

    #[test]
    fn stats_count_changed_lines_against_head() {
        let dir = repo();
        let r = dir.path();
        assert_eq!(stats(r).unwrap(), Stats::default());
        std::fs::write(r.join("kept.txt"), "one\nTWO\nthree\n").unwrap(); // 1 line changed, 1 added
        std::fs::remove_file(r.join("gone.txt")).unwrap(); // 1 line removed
        let s = stats(r).unwrap();
        assert_eq!((s.added, s.deleted), (2, 2));
        assert_eq!((s.ahead, s.behind), (0, 0));
    }

    #[test]
    fn branches_switch_and_create() {
        let dir = repo();
        let r = dir.path();
        run(r, &["branch", "other"]);
        let names: Vec<_> = branches(r)
            .unwrap()
            .into_iter()
            .map(|b| (b.name, b.current))
            .collect();
        assert!(names.contains(&("main".into(), true)), "{names:?}");
        assert!(names.contains(&("other".into(), false)), "{names:?}");

        switch(r, "other").unwrap();
        assert_eq!(head(r).unwrap().branch, "other");
        create_branch(r, "feature/new").unwrap();
        assert_eq!(head(r).unwrap().branch, "feature/new");
        assert!(create_branch(r, "feature/new").is_err(), "exists already");
        assert!(create_branch(r, "bad..name").is_err());
        assert!(switch(r, "nope").is_err());
        assert!(switch(r, "-f").is_err(), "never an option");
    }

    #[test]
    fn lists_remote_branches_not_checked_out_and_switches_to_them() {
        let origin = repo();
        run(origin.path(), &["branch", "feature/x"]);
        let parent = tempfile::tempdir().unwrap();
        let src = origin.path().to_str().unwrap();
        run(parent.path(), &["clone", "-q", src, "clone"]);
        let r = &parent.path().join("clone");
        let list = |r: &Path| {
            branches(r)
                .unwrap()
                .into_iter()
                .map(|b| (b.name, b.current, b.remote))
                .collect::<Vec<_>>()
        };
        // origin/main has a local main, origin/HEAD is only a pointer.
        assert_eq!(
            list(r),
            [
                ("main".into(), true, false),
                ("origin/feature/x".into(), false, true)
            ]
        );
        track(r, "origin/feature/x").unwrap();
        assert_eq!(head(r).unwrap().branch, "feature/x");
        assert!(list(r).iter().all(|b| !b.2), "now local: {:?}", list(r));
        assert!(track(r, "origin/nope").is_err());
        assert!(track(r, "-f").is_err(), "never an option");
    }

    #[test]
    fn switch_refuses_to_lose_local_changes() {
        let dir = repo();
        let r = dir.path();
        run(r, &["switch", "-q", "-c", "other"]);
        std::fs::write(r.join("kept.txt"), "on other\n").unwrap();
        run(r, &["commit", "-q", "-am", "other"]);
        std::fs::write(r.join("kept.txt"), "local edit\n").unwrap();
        let err = switch(r, "main").unwrap_err().to_string();
        assert!(err.contains("kept.txt"), "{err}");
        assert_eq!(head(r).unwrap().branch, "other");
    }

    #[test]
    fn push_sets_upstream_then_pull_brings_commits_back() {
        let parent = tempfile::tempdir().unwrap();
        let remote = parent.path().join("remote.git");
        let remote_arg = remote.to_string_lossy().into_owned();
        run(
            parent.path(),
            &["init", "-q", "--bare", "-b", "main", &remote_arg],
        );
        let dir = repo();
        let r = dir.path();
        run(r, &["remote", "add", "origin", &remote_arg]);

        push(r).unwrap(); // no upstream yet: -u origin HEAD
        std::fs::write(r.join("kept.txt"), "second\n").unwrap();
        run(r, &["commit", "-q", "-am", "second"]);
        push(r).unwrap(); // tracked now: plain push

        let other = parent.path().join("other");
        let other_arg = other.to_string_lossy().into_owned();
        run(parent.path(), &["clone", "-q", &remote_arg, &other_arg]);
        run(&other, &["config", "user.email", "t@t"]);
        run(&other, &["config", "user.name", "t"]);
        std::fs::write(other.join("kept.txt"), "third\n").unwrap();
        run(&other, &["commit", "-q", "-am", "third"]);
        push(&other).unwrap();

        assert_eq!(stats(r).unwrap().behind, 0); // not fetched yet
        fetch(r).unwrap();
        assert_eq!(stats(r).unwrap().behind, 1);

        pull(r, false).unwrap();
        assert_eq!(log(r, 1, None).unwrap()[0].subject, "third");
        assert_eq!(stats(r).unwrap().behind, 0);

        // Both sides move, with an uncommitted change here: rebased on top, no merge commit, change kept.
        std::fs::write(other.join("gone.txt"), "theirs\n").unwrap();
        run(&other, &["commit", "-q", "-am", "fourth"]);
        push(&other).unwrap();
        std::fs::write(r.join("new.txt"), "mine\n").unwrap();
        run(r, &["add", "new.txt"]);
        run(r, &["commit", "-q", "-m", "mine"]);
        std::fs::write(r.join("kept.txt"), "dirty\n").unwrap();
        pull(r, true).unwrap();
        let subjects: Vec<_> = log(r, 3, None)
            .unwrap()
            .into_iter()
            .map(|c| c.subject)
            .collect();
        assert_eq!(subjects, ["mine", "fourth", "third"]);
        assert!(
            std::fs::read_to_string(r.join("kept.txt"))
                .unwrap()
                .starts_with("dirty")
        );
    }

    #[test]
    fn pull_updates_submodules() {
        let sub = repo();
        let top = repo();
        let parent = tempfile::tempdir().unwrap();
        let (s, t) = (sub.path(), top.path());
        let sub_arg = s.to_string_lossy().into_owned();
        // Git refuses local paths for submodules unless allowed.
        let allow = ["-c", "protocol.file.allow=always"];
        run(
            t,
            &[&allow[..], &["submodule", "add", "-q", &sub_arg, "lib"]].concat(),
        );
        run(t, &["commit", "-q", "-m", "add lib"]);
        let clone = parent.path().join("clone");
        let clone_arg = clone.to_string_lossy().into_owned();
        let top_arg = t.to_string_lossy().into_owned();
        let args = [
            &allow[..],
            &["clone", "-q", "--recurse-submodules", &top_arg, &clone_arg],
        ]
        .concat();
        run(parent.path(), &args);
        // The fetch the update runs inside the submodule reads that repo's config.
        run(
            &clone.join("lib"),
            &["config", "protocol.file.allow", "always"],
        );

        std::fs::write(s.join("new.txt"), "new\n").unwrap();
        run(s, &["add", "."]);
        run(s, &["commit", "-q", "-m", "new"]);
        run(&t.join("lib"), &[&allow[..], &["pull", "-q"]].concat());
        run(t, &["commit", "-q", "-am", "bump lib"]);

        pull(&clone, false).unwrap();
        assert!(
            clone.join("lib/new.txt").exists(),
            "lib at the commit the pull brought"
        );
    }

    #[test]
    fn fetch_without_remote_succeeds_and_with_a_bad_one_fails() {
        let dir = repo();
        let r = dir.path();
        fetch(r).unwrap(); // nothing to fetch
        run(r, &["remote", "add", "origin", "/nowhere/remote.git"]);
        assert!(fetch(r).is_err());
    }

    #[test]
    fn push_without_remote_says_so() {
        let dir = repo();
        assert!(push(dir.path()).unwrap_err().to_string().contains("remote"));
    }

    #[test]
    fn log_gives_author_full_message_and_one_file_history() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "changed\n").unwrap();
        let message = "Edit kept\n\nWhy it changed.\nSecond line.";
        run(r, &["commit", "-q", "-am", message]);
        run(r, &["mv", "kept.txt", "renamed file.txt"]);
        run(r, &["commit", "-q", "-m", "Rename"]);
        std::fs::write(r.join("gone.txt"), "y\n").unwrap();
        run(r, &["commit", "-q", "-am", "Other file"]);

        let all = log(r, 10, None).unwrap();
        assert_eq!(all.len(), 4);
        let edit = &all[2];
        assert_eq!((edit.author.as_str(), edit.email.as_str()), ("t", "t@t"));
        assert_eq!(edit.body, "Why it changed.\nSecond line.");
        assert_eq!(all[0].body, "");
        assert_eq!(edit.when.len(), "2026-11-09 14:03".len());

        // Only the commits of that file, through its rename; a path with a space is taken literally.
        let subjects = |file| -> Vec<String> {
            let commits = log(r, 10, Some(file)).unwrap();
            commits.into_iter().map(|c| c.subject).collect()
        };
        assert_eq!(
            subjects("renamed file.txt"),
            ["Rename", "Edit kept", "init"]
        );
        assert_eq!(subjects("gone.txt"), ["Other file", "init"]);
        assert!(subjects("*.txt").is_empty(), "no glob");
    }

    #[test]
    fn log_lists_commits_newest_first() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "changed\n").unwrap();
        run(r, &["commit", "-q", "-am", "Second | with a pipe"]);
        let commits = log(r, 10, None).unwrap();
        let subjects: Vec<_> = commits.iter().map(|c| c.subject.as_str()).collect();
        assert_eq!(subjects, ["Second | with a pipe", "init"]);
        let numbers: Vec<_> = commits.iter().map(|c| c.number).collect();
        assert_eq!(numbers, [Some(2), Some(1)]);
        assert_eq!(commits[0].hash.len(), 40);
        assert!(commits[0].hash.starts_with(&commits[0].short));
        assert_eq!(log(r, 1, None).unwrap().len(), 1);

        run(r, &["tag", "v1.0.0", "HEAD~1"]);
        run(r, &["branch", "feature"]);
        run(r, &["update-ref", "refs/remotes/origin/main", "HEAD~1"]);
        run(
            r,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/main",
            ],
        );
        let at = |name: &str, kind| Ref {
            name: name.into(),
            kind,
        };
        let commits = log(r, 10, None).unwrap();
        assert_eq!(
            commits[0].refs,
            [at("main", RefKind::Head), at("feature", RefKind::Branch)]
        );
        assert_eq!(
            commits[1].refs,
            [
                at("v1.0.0", RefKind::Tag),
                at("origin/main", RefKind::Remote)
            ]
        );
        run(r, &["checkout", "-q", "--detach", "HEAD~1"]);
        assert_eq!(
            log(r, 1, None).unwrap()[0].refs[0],
            Ref {
                name: "HEAD".into(),
                kind: RefKind::Head
            }
        );

        let empty = tempfile::tempdir().unwrap();
        run(empty.path(), &["init", "-q"]);
        assert!(log(empty.path(), 10, None).unwrap().is_empty());
    }

    #[test]
    fn files_and_diffs_of_a_commit_and_between_two() {
        let dir = repo();
        let r = dir.path();
        std::fs::write(r.join("kept.txt"), "one\nTWO\n").unwrap();
        run(r, &["commit", "-q", "-am", "edit"]);
        run(r, &["mv", "gone.txt", "moved.txt"]);
        std::fs::write(r.join("new.txt"), "new\n").unwrap();
        run(r, &["add", "."]);
        run(r, &["commit", "-q", "-m", "move and add"]);
        let commits = log(r, 10, None).unwrap();
        let (last, edit, first) = (&commits[0].hash, &commits[1].hash, &commits[2].hash);
        let summary = |changes: Vec<Change>| -> Vec<(String, String, Option<String>)> {
            changes
                .into_iter()
                .map(|c| (c.status, c.path, c.orig))
                .collect()
        };

        assert_eq!(
            summary(commit_files(r, None, edit).unwrap()),
            [("M".into(), "kept.txt".into(), None)]
        );
        assert_eq!(
            summary(commit_files(r, None, first).unwrap()).len(),
            2,
            "the first commit has no parent"
        );
        // A range includes its oldest commit: from `edit` on, the edit, the rename and the new file.
        assert_eq!(
            summary(commit_files(r, Some(edit), last).unwrap()),
            [
                ("M".into(), "kept.txt".into(), None),
                ("R".into(), "moved.txt".into(), Some("gone.txt".into())),
                ("A".into(), "new.txt".into(), None),
            ]
        );
        // From the first commit (no parent): everything is new.
        let all: Vec<_> = summary(commit_files(r, Some(first), last).unwrap())
            .into_iter()
            .map(|(status, path, _)| (status, path))
            .collect();
        assert_eq!(
            all,
            [
                ("A".to_string(), "kept.txt".to_string()),
                ("A".into(), "moved.txt".into()),
                ("A".into(), "new.txt".into())
            ]
        );

        let d = commit_diff(r, None, edit, "kept.txt").unwrap();
        assert!(d.contains("-two") && d.contains("+TWO"), "{d}");
        let d = commit_diff(r, Some(edit), last, "kept.txt").unwrap();
        assert!(
            d.contains("-two") && d.contains("+TWO"),
            "the oldest commit counts: {d}"
        );
        let d = commit_diff(r, Some(first), last, "new.txt").unwrap();
        assert!(d.contains("+new"), "{d}");
        assert!(commit_files(r, None, "HEAD; rm -rf").is_err());
        assert!(commit_diff(r, Some("--output=x"), last, "a").is_err());
    }

    #[test]
    fn status_fails_cleanly_outside_a_repo() {
        let dir = tempfile::tempdir().unwrap();
        assert!(status(dir.path()).is_err());
    }

    #[test]
    fn pull_requests_are_asked_of_the_remotes_host() {
        assert_eq!(
            host_of("https://github.com/o0Zz/Rift.git"),
            Some(Host::GitHub)
        );
        assert_eq!(host_of("git@github.com:o0Zz/Rift.git"), Some(Host::GitHub));
        assert_eq!(
            host_of("https://org@dev.azure.com/org/Proj/_git/repo"),
            Some(Host::AzureDevOps)
        );
        assert_eq!(
            host_of("git@ssh.dev.azure.com:v3/org/Proj/repo"),
            Some(Host::AzureDevOps)
        );
        assert_eq!(
            host_of("https://org.visualstudio.com/Proj/_git/repo"),
            Some(Host::AzureDevOps)
        );
        assert_eq!(host_of("https://gitlab.com/a/b.git"), None);

        let gh = r#"[{"isDraft":true,"number":42,"url":"https://github.com/o/r/pull/42"}]"#;
        assert_eq!(
            parse_gh(gh),
            Some(PullRequest {
                number: 42,
                url: "https://github.com/o/r/pull/42".into(),
                draft: true
            })
        );
        assert_eq!(parse_gh("[]"), None);

        let az = r#"[{"pullRequestId":1234,"isDraft":false,"status":"active",
            "repository":{"name":"repo","webUrl":"https://dev.azure.com/org/Proj/_git/repo"}}]"#;
        assert_eq!(
            parse_az(az),
            Some(PullRequest {
                number: 1234,
                url: "https://dev.azure.com/org/Proj/_git/repo/pullrequest/1234".into(),
                draft: false
            })
        );
        assert_eq!(parse_az("[]"), None);
        assert_eq!(parse_az("not json"), None);
    }

    /// Asks GitHub for real (network, gh logged in): a scratch repo whose origin is a public repo with open pull
    /// requests, a branch of one of them, and one that has none.
    #[test]
    #[ignore]
    fn finds_a_real_open_pull_request() {
        let list = crate::process::run(
            "gh",
            &[
                "pr",
                "list",
                "-R",
                "tauri-apps/tauri",
                "--state",
                "open",
                "--json",
                "number,headRefName",
                "-L",
                "1",
            ],
            Path::new("."),
            "",
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&list).unwrap();
        let (number, branch) = (
            v[0]["number"].as_u64().unwrap(),
            v[0]["headRefName"].as_str().unwrap(),
        );
        let dir = tempfile::tempdir().unwrap();
        run(dir.path(), &["init", "-q"]);
        run(
            dir.path(),
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/tauri-apps/tauri.git",
            ],
        );
        let pr = pull_request(dir.path(), branch).unwrap();
        assert_eq!(pr.number, number);
        assert!(pr.url.ends_with(&format!("/pull/{number}")), "{}", pr.url);
        assert_eq!(pull_request(dir.path(), "rift-no-such-branch-0f3a"), None);
    }
}
