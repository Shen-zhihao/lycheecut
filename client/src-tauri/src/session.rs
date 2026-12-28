//! The login session is an OS credential, independent of the installation and work directory.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

const TARGET: &str = "com.likeai.lycheecut.login.v1";
const LIMIT: usize = 2560;
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LoginSession {
    pub(crate) base: String,
    pub(crate) token: String,
    pub(crate) expires_at: String,
}

fn encode(value: &LoginSession) -> Result<Vec<u8>, String> {
    if !(value.base.starts_with("https://") || value.base.starts_with("http://"))
        || value.base.len() > 512
        || value.token.is_empty()
        || value.token.len() > 1024
        || value.expires_at.is_empty()
        || value.expires_at.len() > 64
        || [&value.base, &value.token, &value.expires_at]
            .iter()
            .any(|v| v.chars().any(char::is_control))
    {
        return Err("登录会话格式无效。".into());
    }
    let bytes = serde_json::to_vec(value).map_err(|_| "无法保存登录状态。")?;
    if bytes.len() > LIMIT {
        return Err("登录会话过大。".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn load_login_session() -> Result<Option<LoginSession>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = LOCK.lock().map_err(|_| "登录状态暂不可用。")?;
        let Some(bytes) = platform::read()? else {
            return Ok(None);
        };
        let value: LoginSession =
            serde_json::from_slice(&bytes).map_err(|_| "保存的登录状态无法读取，请重新登录。")?;
        encode(&value)?;
        Ok(Some(value))
    })
    .await
    .map_err(|_| "无法读取登录状态。")?
}

#[tauri::command]
pub async fn save_login_session(session: LoginSession) -> Result<(), String> {
    let bytes = encode(&session)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|_| "登录状态暂不可用。")?;
        platform::write(&bytes)
    })
    .await
    .map_err(|_| "无法保存登录状态。")?
}

#[tauri::command]
pub async fn clear_login_session() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = LOCK.lock().map_err(|_| "登录状态暂不可用。")?;
        platform::delete()
    })
    .await
    .map_err(|_| "无法清除登录状态。")?
}

#[cfg(windows)]
mod platform {
    use super::{LIMIT, TARGET};
    use std::{ffi::c_void, ptr};
    // Win32 CREDENTIALW layout; FILETIME is two DWORDs (not a u64 with 8-byte alignment).
    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target: *mut u16,
        comment: *mut u16,
        written: [u32; 2],
        size: u32,
        blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut c_void,
        alias: *mut u16,
        user: *mut u16,
    }
    #[link(name = "Advapi32")]
    extern "system" {
        fn CredReadW(
            target: *const u16,
            kind: u32,
            flags: u32,
            credential: *mut *mut Credential,
        ) -> i32;
        fn CredWriteW(credential: *const Credential, flags: u32) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }
    fn target() -> Vec<u16> {
        TARGET.encode_utf16().chain(Some(0)).collect()
    }
    fn not_found() -> bool {
        std::io::Error::last_os_error().raw_os_error() == Some(1168)
    }
    pub fn read() -> Result<Option<Vec<u8>>, String> {
        let target = target();
        let mut credential = ptr::null_mut();
        unsafe {
            if CredReadW(target.as_ptr(), 1, 0, &mut credential) == 0 {
                return if not_found() {
                    Ok(None)
                } else {
                    Err("无法读取系统保存的登录状态。".into())
                };
            }
            if credential.is_null() {
                return Err("系统登录状态无效。".into());
            }
            let c = &*credential;
            let value = if c.size > 0 && c.size as usize <= LIMIT && !c.blob.is_null() {
                Ok(Some(
                    std::slice::from_raw_parts(c.blob, c.size as usize).to_vec(),
                ))
            } else {
                Err("系统登录状态无效，请重新登录。".into())
            };
            CredFree(credential.cast());
            value
        }
    }
    pub fn write(bytes: &[u8]) -> Result<(), String> {
        let mut target = target();
        let mut user: Vec<u16> = "LycheeCut".encode_utf16().chain(Some(0)).collect();
        let credential = Credential {
            flags: 0,
            kind: 1,
            target: target.as_mut_ptr(),
            comment: ptr::null_mut(),
            written: [0, 0],
            size: bytes.len() as u32,
            blob: bytes.as_ptr() as *mut u8,
            persist: 2,
            attribute_count: 0,
            attributes: ptr::null_mut(),
            alias: ptr::null_mut(),
            user: user.as_mut_ptr(),
        };
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err("无法将登录状态保存到 Windows 凭据管理器。".into());
        }
        Ok(())
    }
    pub fn delete() -> Result<(), String> {
        if unsafe { CredDeleteW(target().as_ptr(), 1, 0) } == 0 && !not_found() {
            return Err("无法清除系统保存的登录状态。".into());
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod platform {
    use super::{LIMIT, TARGET};
    use std::{
        ffi::{c_char, c_void},
        ptr,
    };
    const ACCOUNT: &[u8] = b"login-session";
    const NOT_FOUND: i32 = -25300;
    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecKeychainSetUserInteractionAllowed(state: u8) -> i32;
        fn SecKeychainFindGenericPassword(
            keychain: *const c_void,
            service_len: u32,
            service: *const c_char,
            account_len: u32,
            account: *const c_char,
            length: *mut u32,
            data: *mut *mut c_void,
            item: *mut *mut c_void,
        ) -> i32;
        fn SecKeychainAddGenericPassword(
            keychain: *const c_void,
            service_len: u32,
            service: *const c_char,
            account_len: u32,
            account: *const c_char,
            length: u32,
            data: *const c_void,
            item: *mut *mut c_void,
        ) -> i32;
        fn SecKeychainItemModifyAttributesAndData(
            item: *const c_void,
            attributes: *const c_void,
            length: u32,
            data: *const c_void,
        ) -> i32;
        fn SecKeychainItemFreeContent(attributes: *mut c_void, data: *mut c_void) -> i32;
        fn SecKeychainItemDelete(item: *const c_void) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: *const c_void);
    }
    pub(crate) fn disable_stdio_prompts() -> Result<(), &'static str> {
        if unsafe { SecKeychainSetUserInteractionAllowed(0) } != 0 {
            return Err("identity_unavailable");
        }
        Ok(())
    }
    unsafe fn find(
        account: &[u8],
        length: *mut u32,
        data: *mut *mut c_void,
        item: *mut *mut c_void,
    ) -> i32 {
        SecKeychainFindGenericPassword(
            ptr::null(),
            TARGET.len() as u32,
            TARGET.as_ptr().cast(),
            account.len() as u32,
            account.as_ptr().cast(),
            length,
            data,
            item,
        )
    }
    pub fn read() -> Result<Option<Vec<u8>>, String> {
        read_item(ACCOUNT)
    }
    pub(crate) fn read_item(account: &[u8]) -> Result<Option<Vec<u8>>, String> {
        let mut length = 0;
        let mut data = ptr::null_mut();
        let status = unsafe { find(account, &mut length, &mut data, ptr::null_mut()) };
        if status == NOT_FOUND {
            return Ok(None);
        }
        if status != 0 {
            return Err("无法读取钥匙串中的登录状态。".into());
        }
        let result = if length > 0 && length as usize <= LIMIT && !data.is_null() {
            Ok(Some(
                unsafe { std::slice::from_raw_parts(data.cast::<u8>(), length as usize) }.to_vec(),
            ))
        } else {
            Err("保存的登录状态无效，请重新登录。".into())
        };
        unsafe {
            SecKeychainItemFreeContent(ptr::null_mut(), data);
        }
        result
    }
    pub fn write(bytes: &[u8]) -> Result<(), String> {
        write_item(ACCOUNT, bytes)
    }
    pub(crate) fn write_item(account: &[u8], bytes: &[u8]) -> Result<(), String> {
        let mut item = ptr::null_mut();
        let found = unsafe { find(account, ptr::null_mut(), ptr::null_mut(), &mut item) };
        let status = unsafe {
            if found == NOT_FOUND {
                SecKeychainAddGenericPassword(
                    ptr::null(),
                    TARGET.len() as u32,
                    TARGET.as_ptr().cast(),
                    account.len() as u32,
                    account.as_ptr().cast(),
                    bytes.len() as u32,
                    bytes.as_ptr().cast(),
                    ptr::null_mut(),
                )
            } else if found == 0 && !item.is_null() {
                let result = SecKeychainItemModifyAttributesAndData(
                    item,
                    ptr::null(),
                    bytes.len() as u32,
                    bytes.as_ptr().cast(),
                );
                CFRelease(item);
                result
            } else {
                if found == 0 {
                    -1
                } else {
                    found
                }
            }
        };
        if status != 0 {
            return Err("无法将登录状态保存到钥匙串。".into());
        }
        Ok(())
    }
    pub fn delete() -> Result<(), String> {
        delete_item(ACCOUNT)
    }
    pub(crate) fn delete_item(account: &[u8]) -> Result<(), String> {
        let mut item = ptr::null_mut();
        let found = unsafe { find(account, ptr::null_mut(), ptr::null_mut(), &mut item) };
        if found == NOT_FOUND {
            return Ok(());
        }
        if found != 0 || item.is_null() {
            return Err("无法读取钥匙串登录记录。".into());
        }
        let status = unsafe {
            let result = SecKeychainItemDelete(item);
            CFRelease(item);
            result
        };
        if status != 0 {
            return Err("无法清除钥匙串登录记录。".into());
        }
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    pub fn read() -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    pub fn write(_: &[u8]) -> Result<(), String> {
        Err("当前平台尚不支持保存登录状态。".into())
    }
    pub fn delete() -> Result<(), String> {
        Ok(())
    }
}
