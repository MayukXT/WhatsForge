//! The Win32 bits that do not belong to any one feature: elevation, single
//! instance, the folder picker, Start Menu shortcuts, process lookup.

use std::mem::size_of;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Result};
use windows::core::{Interface, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, HANDLE, HWND, WAIT_OBJECT_0};
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWM_WINDOW_CORNER_PREFERENCE,
    DWMWCP_ROUND,
};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::Win32::System::Threading::{
    CreateEventW, CreateMutexW, GetCurrentProcess, GetExitCodeProcess, OpenEventW,
    OpenProcess, OpenProcessToken, SetEvent, TerminateProcess, WaitForSingleObject,
    EVENT_MODIFY_STATE, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FileOpenDialog, FileSaveDialog, IFileDialog, IShellItem, IShellLinkW,
    SHCreateItemFromParsingName, ShellExecuteExW, ShellLink, FOS_FORCEFILESYSTEM,
    FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SEE_MASK_NOASYNC,
    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, MB_ICONERROR, MB_OK, SW_HIDE, SW_SHOWNORMAL,
};

use crate::reg::wide;

/// Windows reports this when someone dismisses a UAC prompt. It is a decision,
/// not a fault, and the interface says so rather than showing an error code.
const HRESULT_CANCELLED: i32 = -2147023673; // 0x800704C7

pub fn is_elevated() -> bool {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

pub enum Elevation {
    Done,
    /// The UAC prompt was dismissed.
    Cancelled,
    Failed(String),
}

/// Runs ourselves elevated for one narrow job and waits for it.
pub fn run_elevated(exe: &Path, args: &str) -> Elevation {
    let verb = wide("runas");
    let file = wide(&exe.display().to_string());
    let params = wide(args);

    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };

    unsafe {
        if let Err(err) = ShellExecuteExW(&mut info) {
            return if err.code().0 == HRESULT_CANCELLED {
                Elevation::Cancelled
            } else {
                Elevation::Failed(err.message())
            };
        }

        if info.hProcess.is_invalid() {
            return Elevation::Failed("the elevated helper did not start".into());
        }

        let waited = WaitForSingleObject(info.hProcess, 120_000);
        let mut code = 0u32;
        let read = GetExitCodeProcess(info.hProcess, &mut code).is_ok();
        let _ = CloseHandle(info.hProcess);

        if waited != WAIT_OBJECT_0 {
            return Elevation::Failed("the elevated step did not finish in time".into());
        }
        if !read {
            return Elevation::Failed("could not read the elevated step's result".into());
        }
        match code {
            0 => Elevation::Done,
            other => Elevation::Failed(format!("the elevated step failed (code {other})")),
        }
    }
}

/// A held named mutex. Dropping it releases the claim.
pub struct Instance(HANDLE);

impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Ensures only one resident loader attaches to the page, preventing duplicate listeners.
pub fn claim(name: &str) -> Option<Instance> {
    let name_w = wide(name);
    unsafe {
        let handle = CreateMutexW(None, true, PCWSTR(name_w.as_ptr())).ok()?;
        if windows::Win32::Foundation::GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(handle);
            return None;
        }
        Some(Instance(handle))
    }
}

pub fn is_claimed(name: &str) -> bool {
    let name_w = wide(name);
    unsafe {
        match CreateMutexW(None, false, PCWSTR(name_w.as_ptr())) {
            Ok(handle) => {
                let taken = windows::Win32::Foundation::GetLastError() == ERROR_ALREADY_EXISTS;
                let _ = CloseHandle(handle);
                taken
            }
            Err(_) => false,
        }
    }
}

/// Asks a running loader to exit. Returns false when nothing was listening.
pub fn signal(event: &str) -> bool {
    let name_w = wide(event);
    unsafe {
        match OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(name_w.as_ptr())) {
            Ok(handle) => {
                let ok = SetEvent(handle).is_ok();
                let _ = CloseHandle(handle);
                ok
            }
            Err(_) => false,
        }
    }
}

/// Terminates a wedged process by PID and waits briefly for kernel cleanup.
pub fn terminate_pid(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) else {
            return false;
        };
        let ok = TerminateProcess(handle, 1).is_ok();
        if ok {
            let _ = WaitForSingleObject(handle, 5_000);
        }
        let _ = CloseHandle(handle);
        ok
    }
}

/// Blocks the calling thread until someone signals `event`.
pub fn wait_for_signal(event: &str) -> Result<()> {
    let name_w = wide(event);
    unsafe {
        let handle = CreateEventW(None, true, false, PCWSTR(name_w.as_ptr()))
            .map_err(|e| anyhow!("could not create the quit event: {}", e.message()))?;
        WaitForSingleObject(handle, u32::MAX);
        let _ = CloseHandle(handle);
    }
    Ok(())
}

pub fn process_running(image: &str) -> bool {
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return false;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = false;
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|c| *c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                if name.eq_ignore_ascii_case(image) {
                    found = true;
                    break;
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

/// COM apartment for the calling thread. Safe to call more than once.
pub fn com_init() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
}

pub fn pick_folder(owner: HWND, title: &str, start: &Path) -> Option<PathBuf> {
    com_init();
    let title_w = wide(title);
    unsafe {
        let dialog: IFileDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        dialog
            .SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
            .ok()?;
        dialog.SetTitle(PCWSTR(title_w.as_ptr())).ok()?;

        // A missing start folder is normal on a first install; walk up until one
        // exists rather than dumping the user in "This PC".
        let mut probe: Option<&Path> = Some(start);
        while let Some(dir) = probe {
            if dir.exists() {
                let path_w = wide(&dir.display().to_string());
                if let Ok(item) =
                    SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(path_w.as_ptr()), None)
                {
                    let _ = dialog.SetFolder(&item);
                }
                break;
            }
            probe = dir.parent();
        }

        if dialog.Show(Some(owner)).is_err() {
            return None; // dismissed
        }
        let item = dialog.GetResult().ok()?;
        let raw: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let picked = raw.to_string().ok()?;
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.as_ptr().cast()));
        Some(PathBuf::from(picked))
    }
}

pub fn pick_save_file(
    title: &str,
    default_name: &str,
    filter_name: &str,
    filter_spec: &str,
    default_ext: &str,
) -> Option<PathBuf> {
    com_init();
    let title_w = wide(title);
    let name_w = wide(default_name);
    let fname_w = wide(filter_name);
    let fspec_w = wide(filter_spec);
    let ext_w = wide(default_ext);
    unsafe {
        let dialog: IFileDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let _ = dialog.SetOptions(FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_OVERWRITEPROMPT);
        let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
        let _ = dialog.SetFileName(PCWSTR(name_w.as_ptr()));
        let _ = dialog.SetDefaultExtension(PCWSTR(ext_w.as_ptr()));
        let filters = [COMDLG_FILTERSPEC {
            pszName: PCWSTR(fname_w.as_ptr()),
            pszSpec: PCWSTR(fspec_w.as_ptr()),
        }];
        let _ = dialog.SetFileTypes(&filters);
        if dialog.Show(None).is_err() {
            return None;
        }
        let item = dialog.GetResult().ok()?;
        let raw: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let picked = raw.to_string().ok()?;
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.as_ptr().cast()));
        Some(PathBuf::from(picked))
    }
}

pub fn pick_open_file(title: &str, filter_name: &str, filter_spec: &str) -> Option<PathBuf> {
    com_init();
    let title_w = wide(title);
    let fname_w = wide(filter_name);
    let fspec_w = wide(filter_spec);
    unsafe {
        let dialog: IFileDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let _ = dialog.SetOptions(FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
        let _ = dialog.SetTitle(PCWSTR(title_w.as_ptr()));
        let filters = [COMDLG_FILTERSPEC {
            pszName: PCWSTR(fname_w.as_ptr()),
            pszSpec: PCWSTR(fspec_w.as_ptr()),
        }];
        let _ = dialog.SetFileTypes(&filters);
        if dialog.Show(None).is_err() {
            return None;
        }
        let item = dialog.GetResult().ok()?;
        let raw: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let picked = raw.to_string().ok()?;
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.as_ptr().cast()));
        Some(PathBuf::from(picked))
    }
}

pub fn create_shortcut(
    lnk: &Path,
    target: &Path,
    args: &str,
    description: &str,
    icon: &Path,
) -> Result<()> {
    com_init();
    let target_w = wide(&target.display().to_string());
    let args_w = wide(args);
    let desc_w = wide(description);
    let icon_w = wide(&icon.display().to_string());
    let dir_w = wide(&target.parent().unwrap_or(target).display().to_string());
    let lnk_w = wide(&lnk.display().to_string());

    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| anyhow!("could not create a shortcut: {}", e.message()))?;
        link.SetPath(PCWSTR(target_w.as_ptr()))?;
        if !args.is_empty() {
            link.SetArguments(PCWSTR(args_w.as_ptr()))?;
        }
        link.SetDescription(PCWSTR(desc_w.as_ptr()))?;
        link.SetWorkingDirectory(PCWSTR(dir_w.as_ptr()))?;
        link.SetIconLocation(PCWSTR(icon_w.as_ptr()), 0)?;

        let file: IPersistFile = link.cast()?;
        file.Save(PCWSTR(lnk_w.as_ptr()), true)
            .map_err(|e| anyhow!("could not save {}: {}", lnk.display(), e.message()))?;
    }
    Ok(())
}

/// Opens a file, folder or URL with whatever the shell thinks owns it.
pub fn shell_open(target: &str) -> Result<()> {
    let verb = wide("open");
    let file = wide(target);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }
        .map_err(|e| anyhow!("could not open {target}: {}", e.message()))
}

/// Win11 draws undecorated windows with square corners unless asked otherwise.
pub fn round_corners(hwnd: HWND) {
    let preference = DWMWCP_ROUND;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&preference as *const DWM_WINDOW_CORNER_PREFERENCE).cast(),
            size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );
    }
}

/// A GUI-subsystem binary has no console, so `--doctor` borrows the one that
/// launched it. Without this the report goes nowhere and looks like a crash.
pub fn attach_console() {
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

pub fn error_box(title: &str, text: &str) {
    let title_w = wide(title);
    let text_w = wide(text);
    unsafe {
        MessageBoxW(
            None,
            PCWSTR(text_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            MB_OK | MB_ICONERROR,
        );
    }
}

/// `2026-08-25 02:14:07`, local time, for log lines.
pub fn timestamp() -> String {
    let t = unsafe { GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    )
}

pub fn bail_unless_elevated(what: &str) -> Result<()> {
    if is_elevated() {
        return Ok(());
    }
    bail!("{what} needs administrator rights — run this through the installer, not directly");
}
