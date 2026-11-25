//! Registry access, thin and HKCU-only.
//!
//! Deliberately uses the Win32 registry API directly instead of shelling out
//! to `reg.exe` or PowerShell, which avoids shell-quoting hazards and silent
//! registry failures. Nothing here writes outside HKEY_CURRENT_USER.
//!
//! Every wide string is bound to a local before its pointer is taken. Inlining
//! `PCWSTR(wide(x).as_ptr())` happens to work — the temporary outlives the call
//! — but it reads like a dangling pointer and one day someone will "fix" it.

use std::iter::once;

use anyhow::{bail, Result};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, WIN32_ERROR,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegEnumKeyExW, RegOpenKeyExW,
    RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_BINARY,
    REG_DWORD, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
};

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(once(0)).collect()
}

fn from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

fn check(code: WIN32_ERROR, what: &str) -> Result<()> {
    if code == ERROR_SUCCESS {
        return Ok(());
    }
    bail!("{what} failed (win32 error {})", code.0);
}

pub struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

impl Key {
    /// Opens an existing key for reading, or nothing if it is not there.
    pub fn open(path: &str) -> Option<Key> {
        let path_w = wide(path);
        let mut handle = HKEY::default();
        let code = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path_w.as_ptr()),
                None,
                KEY_READ,
                &mut handle,
            )
        };
        (code == ERROR_SUCCESS).then_some(Key(handle))
    }

    pub fn create(path: &str) -> Result<Key> {
        let path_w = wide(path);
        let mut handle = HKEY::default();
        let code = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(path_w.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_WRITE,
                None,
                &mut handle,
                None,
            )
        };
        check(code, &format!("creating HKCU\\{path}"))?;
        Ok(Key(handle))
    }

    pub fn string(&self, name: &str) -> Option<String> {
        let name_w = wide(name);
        let mut size = 0u32;
        let code = unsafe {
            RegQueryValueExW(self.0, PCWSTR(name_w.as_ptr()), None, None, None, Some(&mut size))
        };
        if code != ERROR_SUCCESS || size == 0 {
            return None;
        }

        let mut buffer = vec![0u16; size as usize / 2 + 2];
        let mut size = (buffer.len() * 2) as u32;
        let code = unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(name_w.as_ptr()),
                None,
                None,
                Some(buffer.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        (code == ERROR_SUCCESS).then(|| from_wide(&buffer))
    }

    pub fn u32(&self, name: &str) -> Option<u32> {
        let name_w = wide(name);
        let mut kind = REG_VALUE_TYPE::default();
        let mut bytes = [0u8; 4];
        let mut size = bytes.len() as u32;
        let code = unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                Some(bytes.as_mut_ptr()),
                Some(&mut size),
            )
        };
        (code == ERROR_SUCCESS && kind == REG_DWORD && size == 4)
            .then(|| u32::from_le_bytes(bytes))
    }

    pub fn binary(&self, name: &str) -> Option<Vec<u8>> {
        let name_w = wide(name);
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        let code = unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                None,
                Some(&mut size),
            )
        };
        if code != ERROR_SUCCESS || size == 0 {
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        let mut read_size = size;
        let code = unsafe {
            RegQueryValueExW(
                self.0,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                Some(buffer.as_mut_ptr()),
                Some(&mut read_size),
            )
        };
        if code != ERROR_SUCCESS {
            return None;
        }
        buffer.truncate(read_size as usize);
        Some(buffer)
    }

    pub fn set_string(&self, name: &str, value: &str) -> Result<()> {
        let name_w = wide(name);
        let bytes: Vec<u8> = wide(value).iter().flat_map(|c| c.to_le_bytes()).collect();
        let code = unsafe {
            RegSetValueExW(self.0, PCWSTR(name_w.as_ptr()), None, REG_SZ, Some(&bytes))
        };
        check(code, &format!("writing value {name}"))
    }

    pub fn set_u32(&self, name: &str, value: u32) -> Result<()> {
        let name_w = wide(name);
        let bytes = value.to_le_bytes();
        let code = unsafe {
            RegSetValueExW(self.0, PCWSTR(name_w.as_ptr()), None, REG_DWORD, Some(&bytes))
        };
        check(code, &format!("writing value {name}"))
    }

    pub fn set_binary(&self, name: &str, bytes: &[u8]) -> Result<()> {
        let name_w = wide(name);
        let code = unsafe {
            RegSetValueExW(self.0, PCWSTR(name_w.as_ptr()), None, REG_BINARY, Some(bytes))
        };
        check(code, &format!("writing value {name}"))
    }

    pub fn subkeys(&self) -> Vec<String> {
        let mut names = Vec::new();
        for index in 0u32.. {
            let mut buffer = [0u16; 256];
            let mut len = buffer.len() as u32;
            let code = unsafe {
                RegEnumKeyExW(
                    self.0,
                    index,
                    Some(PWSTR(buffer.as_mut_ptr())),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if code == ERROR_NO_MORE_ITEMS || code != ERROR_SUCCESS {
                break;
            }
            names.push(String::from_utf16_lossy(&buffer[..len as usize]));
        }
        names
    }

    /// Removing something that is already gone is success, not an error — every
    /// caller here is an uninstall or a repair.
    pub fn delete_value(&self, name: &str) -> Result<()> {
        let name_w = wide(name);
        let code = unsafe { RegDeleteValueW(self.0, PCWSTR(name_w.as_ptr())) };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        check(code, &format!("deleting value {name}"))
    }
}

pub fn read_string(path: &str, name: &str) -> Option<String> {
    Key::open(path)?.string(name)
}

pub fn read_u32(path: &str, name: &str) -> Option<u32> {
    Key::open(path)?.u32(name)
}

pub fn delete_tree(path: &str) -> Result<()> {
    let path_w = wide(path);
    let code = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(path_w.as_ptr())) };
    if code == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    check(code, &format!("deleting HKCU\\{path}"))
}
