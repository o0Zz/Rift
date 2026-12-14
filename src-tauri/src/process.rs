//! Running a program from the GUI: no console window, stdin written while both outputs are read (a big payload
//! never deadlocks), killed with what it started when it does not finish in time.

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};

/// A command that opens no console window.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing from the GUI app
    }
    cmd
}

/// Finds `name` on PATH. On Windows npm installs agents as `.cmd` shims, which `Command` does not look for.
pub fn find_program(name: &str) -> PathBuf {
    if cfg!(windows)
        && let Some(paths) = std::env::var_os("PATH")
    {
        for dir in std::env::split_paths(&paths) {
            for ext in ["exe", "cmd", "bat"] {
                let candidate = dir.join(format!("{name}.{ext}"));
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }
    PathBuf::from(name)
}

/// Runs `cmd` with `input` on stdin and returns its output; after `timeout` it is killed and this fails.
/// `what` names the program in errors.
pub fn output(mut cmd: Command, input: &[u8], timeout: Duration, what: &str) -> Result<Output> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("could not run `{what}` (is it installed and on PATH?)"))?;
    let mut stdin = child.stdin.take().unwrap();
    let input = input.to_vec();
    let writer = std::thread::spawn(move || stdin.write_all(&input)); // dropped after: the program sees EOF
    fn read_all(mut r: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = r.read_to_end(&mut buf);
            buf
        })
    }
    let stdout = read_all(child.stdout.take().unwrap());
    let stderr = read_all(child.stderr.take().unwrap());
    let deadline = Instant::now() + timeout;
    // Short waits first: most runs (git status, diff) end within milliseconds.
    let mut wait = Duration::from_millis(1);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            kill_tree(&mut child);
            bail!(
                "{what} did not answer in {} s (waiting for a login or an approval?)",
                timeout.as_secs()
            );
        }
        std::thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_millis(50));
    };
    let _ = writer.join();
    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

/// What a failed program said: its stderr, else its stdout (some report errors there), trimmed.
pub fn failure_text(out: &Output) -> String {
    let err = String::from_utf8_lossy(&out.stderr);
    let text = if err.trim().is_empty() {
        String::from_utf8_lossy(&out.stdout)
    } else {
        err
    };
    text.trim().to_string()
}

/// Kills `child` and, on Windows, what it started (`taskkill /T`): killing an npm `.cmd` shim alone leaves
/// its node process running.
fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    let _ = command("taskkill")
        .args(["/T", "/F", "/PID", &child.id().to_string()])
        .output();
    let _ = child.kill();
    let _ = child.wait();
}

/// How long a one-shot agent run may take (e.g. stuck on a login or an approval).
const RUN_TIMEOUT: Duration = Duration::from_secs(120);

/// Runs `name args` in `cwd` without a window, `input` on stdin; its stdout, trimmed.
pub fn run(name: &str, args: &[&str], cwd: &Path, input: &str) -> Result<String> {
    run_for(name, args, cwd, input, RUN_TIMEOUT)
}

/// `run`, killed (with its children: npm shims start node) after `timeout`.
fn run_for(
    name: &str,
    args: &[&str],
    cwd: &Path,
    input: &str,
    timeout: std::time::Duration,
) -> Result<String> {
    let mut cmd = command(find_program(name));
    cmd.current_dir(cwd).args(args);
    let out = output(cmd, input.as_bytes(), timeout, name)?;
    if !out.status.success() {
        bail!("{name} failed: {}", failure_text(&out));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_that_never_answers_is_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let start = std::time::Instant::now();
        let timeout = std::time::Duration::from_secs(1);
        let err = if cfg!(windows) {
            run_for("ping", &["-n", "30", "127.0.0.1"], dir.path(), "", timeout)
        } else {
            run_for("sleep", &["30"], dir.path(), "", timeout)
        }
        .unwrap_err()
        .to_string();
        assert!(err.contains("did not answer in 1 s"), "{err}");
        assert!(start.elapsed() < std::time::Duration::from_secs(10));
    }

    /// npm installs Codex and Gemini as `.cmd` shims running node: the commit prompt (backticks, `!`, quotes,
    /// parentheses) must reach the agent unchanged through cmd.exe.
    #[cfg(windows)]
    #[test]
    fn prompt_reaches_an_npm_cmd_shim_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let shim = dir.path().join("agent.cmd");
        std::fs::write(
            &shim,
            "@node -e \"process.stdout.write(JSON.stringify(process.argv.slice(1)))\" -- %*\r\n",
        )
        .unwrap();
        let prompt = format!(
            "{} 100% \"quoted\" ^caret %PATH% & | < >",
            crate::agents::COMMIT_PROMPT
        );
        let out = run(shim.to_str().unwrap(), &["-p", &prompt], dir.path(), "").unwrap();
        let args: Vec<String> = serde_json::from_str(&out).unwrap();
        assert_eq!(args, ["-p", prompt.as_str()]);
    }

    #[test]
    fn runs_a_program_with_stdin() {
        let dir = tempfile::tempdir().unwrap();
        let out = if cfg!(windows) {
            run("findstr", &["x"], dir.path(), "axb\nnope\n").unwrap()
        } else {
            run("grep", &["x"], dir.path(), "axb\nnope\n").unwrap()
        };
        assert_eq!(out, "axb");
        assert!(
            run("rift-no-such-agent", &[], dir.path(), "")
                .unwrap_err()
                .to_string()
                .contains("rift-no-such-agent")
        );
    }
}
