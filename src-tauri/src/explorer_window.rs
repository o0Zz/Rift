//! Windows: "Open in File Explorer" brings forward a File Explorer window that already shows the folder
//! (explorer.exe would open another one each time).

use std::path::Path;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::{
    Folder2, IShellFolderViewDual, IShellWindows, IWebBrowser2, ShellWindows,
};
use windows::Win32::UI::WindowsAndMessaging::{
    IsIconic, SW_RESTORE, SetForegroundWindow, ShowWindow,
};
use windows::core::Interface;

/// Shows the File Explorer window open on `dir`; false = there is none.
pub fn show(dir: &Path) -> bool {
    let dir = dir.to_path_buf();
    // A thread of its own: COM set up there and torn down after, never on a shared worker.
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return false;
        }
        let shown = window_on(&dir).is_some_and(|hwnd| {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd).as_bool()
        });
        CoUninitialize();
        shown
    })
    .join()
    .unwrap_or(false)
}

unsafe fn window_on(dir: &Path) -> Option<HWND> {
    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL).ok()?;
        for i in 0..windows.Count().ok()? {
            let Ok(browser) = windows
                .Item(&VARIANT::from(i))
                .and_then(|w| w.cast::<IWebBrowser2>())
            else {
                continue;
            };
            // Explorer windows only (Internet Explorer ones have no folder view).
            let folder = browser
                .Document()
                .and_then(|d| d.cast::<IShellFolderViewDual>())
                .and_then(|v| v.Folder())
                .and_then(|f| f.cast::<Folder2>())
                .and_then(|f| f.Self_())
                .and_then(|item| item.Path());
            if folder.is_ok_and(|p| same_dir(&p.to_string(), dir)) {
                return browser.HWND().ok().map(|h| HWND(h.0 as _));
            }
        }
        None
    }
}

/// Windows paths: case, separators and a trailing one do not matter.
fn same_dir(a: &str, b: &Path) -> bool {
    let norm = |s: &str| s.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    norm(a) == norm(&b.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_dir_ignores_case_and_separators() {
        assert!(same_dir(r"C:\Dev\Rift", Path::new("c:/dev/rift/")));
        assert!(same_dir(r"C:\", Path::new("C:")));
        assert!(!same_dir(r"C:\Dev\Rift", Path::new(r"C:\Dev\Rift2")));
    }

    #[test]
    fn no_window_on_a_folder_nobody_opened() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!show(dir.path()));
    }
}
