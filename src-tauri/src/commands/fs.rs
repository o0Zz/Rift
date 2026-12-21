//! The files and search panels' commands, documents and the external editor. Async: off the main thread,
//! never delaying a tab switch.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::{clipboard, editor, err, files, search};
#[cfg(windows)]
use crate::{drag_out, explorer_window};

#[tauri::command]
pub async fn fs_list(dir: String) -> Result<Vec<files::Entry>, String> {
    files::list(dir.as_ref()).map_err(err)
}

/// The user's external editor (`editor`, "" = automatic) on `path`, or empty.
#[tauri::command]
pub async fn editor_open(
    editor: String,
    path: Option<String>,
    cwd: Option<String>,
) -> Result<(), String> {
    editor::open(
        &editor,
        path.as_deref().map(Path::new),
        cwd.as_deref().map(Path::new),
    )
    .map_err(err)
}

#[tauri::command]
pub async fn fs_open(path: String) -> Result<(), String> {
    // A folder already shown in File Explorer: that window comes forward instead of a new one.
    #[cfg(windows)]
    if Path::new(&path).is_dir() && explorer_window::show(path.as_ref()) {
        return Ok(());
    }
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(err)
}

/// A file to show in a document tab; None = not text (open it in the default app instead).
#[tauri::command]
pub async fn fs_read_text(path: String) -> Result<Option<files::Text>, String> {
    files::read_text(path.as_ref()).map_err(err)
}

#[tauri::command]
pub async fn fs_write_text(path: String, text: String) -> Result<u64, String> {
    files::write_text(path.as_ref(), &text).map_err(err)
}

#[tauri::command]
pub async fn fs_mtime(path: String) -> Result<u64, String> {
    files::mtime(path.as_ref()).map_err(err)
}

#[tauri::command]
pub async fn fs_is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
pub async fn fs_reveal(path: String) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(err)
}

#[tauri::command]
pub async fn fs_trash(path: String) -> Result<(), String> {
    files::trash(path.as_ref()).map_err(err)
}

#[tauri::command]
pub async fn fs_mkdir(parent: String, name: String) -> Result<String, String> {
    files::make_dir(parent.as_ref(), &name)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err)
}

#[tauri::command]
pub async fn fs_rename(path: String, name: String) -> Result<String, String> {
    files::rename(path.as_ref(), &name)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err)
}

/// The Search panel: `text` in every file under `root` (see `search.rs`). A newer search stops this one.
#[tauri::command]
pub async fn fs_search(
    root: String,
    text: String,
    case: bool,
    word: bool,
) -> Result<search::Found, String> {
    static LATEST: AtomicU64 = AtomicU64::new(0);
    let mine = LATEST.fetch_add(1, Ordering::SeqCst) + 1;
    let re = search::pattern(&text, case, word).map_err(err)?;
    Ok(search::search(root.as_ref(), &re, &|| {
        LATEST.load(Ordering::SeqCst) != mine
    }))
}

/// Puts files on the OS clipboard (File Explorer / Finder can paste them).
#[tauri::command]
pub async fn fs_copy(paths: Vec<String>) -> Result<(), String> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    clipboard::copy_files(&paths)
}

/// Pastes the clipboard's files (copies) or image (a PNG) into `dir`; returns what was created.
#[tauri::command]
pub async fn fs_paste(dir: String) -> Result<Vec<String>, String> {
    let content = clipboard::read()?.ok_or("Nothing to paste: copy files or an image first")?;
    let made = clipboard::paste_into(dir.as_ref(), content).map_err(err)?;
    Ok(made
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// Writes a file dropped on the files panel from another program: the request's body is its bytes, the `dir` and
/// `name` headers (URI-encoded) where it goes. Returns the new file.
#[tauri::command]
pub async fn fs_drop_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("No file content".into());
    };
    let header = |key: &str| {
        let value = request.headers().get(key).and_then(|v| v.to_str().ok());
        let value = value.ok_or_else(|| format!("No {key}"))?;
        Ok::<_, String>(
            percent_encoding::percent_decode_str(value)
                .decode_utf8_lossy()
                .into_owned(),
        )
    };
    let made = files::drop_file(header("dir")?.as_ref(), &header("name")?, data).map_err(err)?;
    Ok(made.to_string_lossy().into_owned())
}

/// Creates a folder dropped on the files panel from another program (numbered if taken); its files come next.
#[tauri::command]
pub async fn fs_drop_dir(dir: String, name: String) -> Result<String, String> {
    let made = files::drop_dir(dir.as_ref(), &name).map_err(err)?;
    Ok(made.to_string_lossy().into_owned())
}

/// Drags files from the files panel out to other programs (File Explorer, Teams...) as copies, Windows only.
/// Resolves once they are dropped (true) or the drag is abandoned (false).
#[tauri::command]
pub async fn fs_drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(err)?.0 as isize;
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let (done, result) = tokio::sync::oneshot::channel();
        // The shell's drag loop needs the window's thread (OLE is set up there) and blocks it until the drop.
        window
            .run_on_main_thread(move || {
                let _ = done.send(drag_out::drag(hwnd, &paths).map_err(err));
            })
            .map_err(err)?;
        result.await.map_err(err)?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, paths);
        Err("Dragging files out of Rift works on Windows only".into())
    }
}
