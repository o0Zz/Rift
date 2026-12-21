//! Windows: dragging files from the files panel out to other programs (File Explorer, Teams, Outlook...). The
//! drag is the shell's own: the data object File Explorer hands out for those files, its drag image, copy only.

use std::path::PathBuf;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::IDataObject;
use windows::Win32::System::Ole::{DROPEFFECT, DROPEFFECT_COPY, IDropSource};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, ILCreateFromPathW, ILFree, SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
};
use windows::core::HSTRING;

/// The shell's data object for `paths`, as File Explorer would drag them. Needs COM on the calling thread.
pub fn data_object(paths: &[PathBuf]) -> windows::core::Result<IDataObject> {
    unsafe {
        let ids: Vec<*const ITEMIDLIST> = paths
            .iter()
            .map(|p| ILCreateFromPathW(&HSTRING::from(p.as_path())) as *const _)
            .collect();
        let data = if ids.iter().any(|id| id.is_null()) {
            Err(windows::core::Error::from_thread())
        } else {
            SHCreateShellItemArrayFromIDLists(&ids)
                .and_then(|items| items.BindToHandler(None, &BHID_DataObject))
        };
        for id in ids.into_iter().filter(|id| !id.is_null()) {
            ILFree(Some(id));
        }
        data
    }
}

/// Drags `paths` out of `window` until the mouse button is released (a modal loop: call it on the main thread,
/// where the window's OLE is set up, while the button is still down). Returns whether they were dropped somewhere.
pub fn drag(window: isize, paths: &[PathBuf]) -> windows::core::Result<bool> {
    let data = data_object(paths)?;
    let effect: DROPEFFECT = unsafe {
        SHDoDragDrop(
            Some(HWND(window as _)),
            &data,
            None::<&IDropSource>,
            DROPEFFECT_COPY,
        )?
    };
    Ok(effect != DROPEFFECT(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use windows::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, CoInitializeEx, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Ole::{CF_HDROP, ReleaseStgMedium};
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    /// What a program receiving the drop reads: the file list (CF_HDROP) of the data object.
    fn dropped_paths(data: &IDataObject) -> Vec<PathBuf> {
        unsafe {
            let format = FORMATETC {
                cfFormat: CF_HDROP.0,
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            };
            let mut medium = data.GetData(&format).unwrap();
            let drop = HDROP(medium.u.hGlobal.0);
            let paths = (0..DragQueryFileW(drop, u32::MAX, None))
                .map(|i| {
                    let mut buf = vec![0u16; DragQueryFileW(drop, i, None) as usize + 1];
                    let n = DragQueryFileW(drop, i, Some(&mut buf)) as usize;
                    PathBuf::from(String::from_utf16_lossy(&buf[..n]))
                })
                .collect();
            ReleaseStgMedium(&mut medium);
            paths
        }
    }

    #[test]
    fn other_programs_receive_the_dragged_files() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("caf\u{e9} \u{e9}.bin");
        std::fs::write(&file, [0, 1]).unwrap();
        let folder = tmp.path().join("docs");
        std::fs::create_dir(&folder).unwrap();
        let data = data_object(&[file.clone(), folder.clone()]).unwrap();
        let same = |a: &Path, b: &Path| a.canonicalize().unwrap() == b.canonicalize().unwrap();
        let got = dropped_paths(&data);
        assert_eq!(got.len(), 2, "{got:?}");
        assert!(same(&got[0], &file) && same(&got[1], &folder), "{got:?}");
        assert!(data_object(&[tmp.path().join("missing.txt")]).is_err());
    }
}
