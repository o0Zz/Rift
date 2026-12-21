//! The git panel's commands, the tab's branch and stats, worktrees and clones. Async: off the main thread,
//! never delaying a tab switch.

use tauri::State;

use crate::agents::{self, Harnesses};
use crate::{err, git};

#[tauri::command]
pub async fn git_head(cwd: String) -> Option<git::Head> {
    git::head(cwd.as_ref())
}

#[tauri::command]
pub async fn git_status(root: String) -> Result<Vec<git::Change>, String> {
    git::status(root.as_ref()).map_err(err)
}

#[tauri::command]
pub async fn git_commit(
    root: String,
    files: Vec<(String, bool)>,
    message: String,
) -> Result<String, String> {
    git::commit(root.as_ref(), &files, &message).map_err(err)
}

#[tauri::command]
pub async fn git_discard(root: String, files: Vec<(String, bool)>) -> Result<(), String> {
    git::discard(root.as_ref(), &files).map_err(err)
}

/// AI commit message for the selected files, written by the first agent used on this machine.
#[tauri::command]
pub async fn commit_message(
    harnesses: State<'_, Harnesses>,
    root: String,
    files: Vec<(String, bool)>,
) -> Result<String, String> {
    let diff = git::diff_many(root.as_ref(), &files, 60_000).map_err(err)?;
    if diff.trim().is_empty() {
        return Err("Nothing to describe: the selected files have no diff".into());
    }
    let agent = harnesses.for_one_shot().ok_or("no agent configured")?;
    agent
        .one_shot(root.as_ref(), agents::COMMIT_PROMPT, &diff)
        .map_err(err)
}

#[tauri::command]
pub async fn git_diff(root: String, path: String, untracked: bool) -> Result<String, String> {
    git::diff(root.as_ref(), &path, untracked).map_err(err)
}

#[tauri::command]
pub async fn git_branches(root: String) -> Result<Vec<git::Branch>, String> {
    git::branches(root.as_ref()).map_err(err)
}

#[tauri::command]
pub async fn git_switch(root: String, branch: String) -> Result<(), String> {
    git::switch(root.as_ref(), branch.trim()).map_err(err)
}

#[tauri::command]
pub async fn git_track(root: String, branch: String) -> Result<(), String> {
    git::track(root.as_ref(), branch.trim()).map_err(err)
}

#[tauri::command]
pub async fn git_create_branch(root: String, branch: String) -> Result<(), String> {
    git::create_branch(root.as_ref(), branch.trim()).map_err(err)
}

#[tauri::command]
pub async fn git_push(root: String) -> Result<String, String> {
    git::push(root.as_ref()).map_err(err)
}

/// Background fetch while the git panel is shown (throttled by the frontend): keeps "behind" true.
#[tauri::command]
pub async fn git_fetch(root: String) -> Result<(), String> {
    git::fetch(root.as_ref()).map_err(err)
}

/// The branch's open pull request (GitHub via `gh`, Azure DevOps via `az`); None when none or unknown.
#[tauri::command]
pub async fn git_pull_request(root: String, branch: String) -> Option<git::PullRequest> {
    git::pull_request(root.as_ref(), &branch)
}

#[tauri::command]
pub async fn git_pull(root: String, rebase: bool) -> Result<String, String> {
    git::pull(root.as_ref(), rebase).map_err(err)
}

/// History panel: the last 200 commits (enough to browse; no paging until someone needs it),
/// or those of one file.
#[tauri::command]
pub async fn git_log(root: String, file: Option<String>) -> Result<Vec<git::Commit>, String> {
    git::log(root.as_ref(), 200, file.as_deref()).map_err(err)
}

#[tauri::command]
pub async fn git_commit_files(
    root: String,
    from: Option<String>,
    to: String,
) -> Result<Vec<git::Change>, String> {
    git::commit_files(root.as_ref(), from.as_deref(), &to).map_err(err)
}

#[tauri::command]
pub async fn git_commit_diff(
    root: String,
    from: Option<String>,
    to: String,
    path: String,
) -> Result<String, String> {
    git::commit_diff(root.as_ref(), from.as_deref(), &to, &path).map_err(err)
}

/// Lines changed and commits ahead/behind, shown on the tab and on the git button. Background only.
#[tauri::command]
pub async fn git_stats(root: String) -> Result<git::Stats, String> {
    git::stats(root.as_ref()).map_err(err)
}

/// Why `url` cannot be cloned into folder `name` by a new tab (`pty_open`'s `clone`), checked before the tab
/// opens; None = it can.
#[tauri::command]
pub fn git_clone_check(url: String, name: String) -> Option<String> {
    git::clone_commands(&url, &name)
        .err()
        .map(|e| e.to_string())
}

/// New git worktree (and branch) next to the repository, for a parallel agent. Returns its folder.
#[tauri::command]
pub async fn git_worktree_add(root: String, branch: String) -> Result<String, String> {
    git::worktree_add(root.as_ref(), branch.trim())
        .map(|p| p.display().to_string())
        .map_err(err)
}
