//! How Rift was launched: `rift <dir>` (Explorer's "Open in Rift", a second instance, a shortcut).

use std::path::{Path, PathBuf};

/// The folder to open from Rift's command line (`rift <dir>`), resolved against `cwd`.
/// On Windows, Explorer passes `"C:\"` for a drive, which arrives as `C:"`: the stray quote is dropped.
pub fn dir_arg(args: &[String], cwd: &Path) -> Option<PathBuf> {
    let arg = args.iter().skip(1).find(|a| !a.starts_with('-'))?;
    #[cfg(windows)]
    let arg = {
        let arg = arg.trim_end_matches('"');
        if arg.ends_with(':') {
            format!(r"{arg}\")
        } else {
            arg.to_string()
        }
    };
    let path = cwd.join(arg);
    path.is_dir().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn folder_argument() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let d = dir.path().to_string_lossy().to_string();
        assert_eq!(
            dir_arg(&args(&["rift", &d]), elsewhere.path()),
            Some(dir.path().into())
        );
        // Relative to the launching process's cwd.
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        assert_eq!(
            dir_arg(&args(&["rift", "sub"]), dir.path()),
            Some(dir.path().join("sub"))
        );
        // Nothing, flags, or not a folder.
        assert_eq!(dir_arg(&args(&["rift"]), dir.path()), None);
        assert_eq!(dir_arg(&args(&["rift", "--flag"]), dir.path()), None);
        assert_eq!(dir_arg(&args(&["rift", "missing"]), dir.path()), None);
    }

    #[cfg(windows)]
    #[test]
    fn drive_root_mangled_by_windows_quoting() {
        assert_eq!(
            dir_arg(&args(&["rift.exe", "C:\""]), Path::new("D:\\")),
            Some(PathBuf::from("C:\\"))
        );
    }
}
