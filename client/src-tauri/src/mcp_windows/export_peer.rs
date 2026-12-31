//! 指定位置只接受本账号下同一可执行文件建立的固定连接。进程号只从命名管道取得。
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::PathBuf,
};
use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_TIMEOUT},
    Security::{
        EqualSid, GetTokenInformation, TokenUser, SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER,
    },
    System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
};

// 当前项目的 windows-sys 未启用 Threading，只声明进程查询和等待所需的系统接口。
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> HANDLE;
    fn QueryFullProcessImageNameW(
        process: HANDLE,
        flags: u32,
        path: *mut u16,
        size: *mut u32,
    ) -> i32;
    fn WaitForSingleObject(process: HANDLE, milliseconds: u32) -> u32;
}
#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: HANDLE, access: u32, token: *mut HANDLE) -> i32;
}

pub(crate) struct ExportPeer(OwnedHandle);

pub(super) fn client_id(pipe: &File) -> Option<u32> {
    let mut pid = 0;
    // SAFETY: 管道和输出参数在调用期间有效。
    (unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } != 0).then_some(pid)
}

pub(super) fn authenticated(pipe: &File, client: u32) -> Option<ExportPeer> {
    let mut server = 0;
    // SAFETY: 管道和输出参数在调用期间有效。
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server) } == 0 {
        return None;
    }
    ExportPeer::open(server)?;
    ExportPeer::open(client)
}

fn token_user(process: HANDLE, buffer: &mut [usize]) -> Option<&TOKEN_USER> {
    let mut token = std::ptr::null_mut();
    let mut length = 0;
    // SAFETY: 进程由调用者持有。令牌句柄只接管一次，用户信息和 SID 一起保存在对齐的缓冲中。
    unsafe {
        if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let token = OwnedHandle::from_raw_handle(token);
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buffer.as_mut_ptr().cast(),
            std::mem::size_of_val(buffer) as u32,
            &mut length,
        ) == 0
        {
            return None;
        }
        Some(&*buffer.as_ptr().cast::<TOKEN_USER>())
    }
}

impl ExportPeer {
    fn open(pid: u32) -> Option<Self> {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const SYNCHRONIZE: u32 = 0x100000;
        // SAFETY: 仅查询进程身份和退出状态。成功返回的独占句柄由 OwnedHandle 关闭。
        let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
        if raw.is_null() {
            return None;
        }
        let process = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        // SAFETY: 缓冲容量以 UTF-16 码元给出，成功后只读返回的长度。
        if unsafe { QueryFullProcessImageNameW(raw, 0, path.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        let executable = PathBuf::from(OsString::from_wide(&path[..len as usize]));
        if executable.canonicalize().ok()? != std::env::current_exe().ok()?.canonicalize().ok()? {
            return None;
        }
        const WORDS: usize =
            (size_of::<TOKEN_USER>() + SECURITY_MAX_SID_SIZE as usize).div_ceil(size_of::<usize>());
        let mut agent = [0usize; WORDS];
        let mut editor = [0usize; WORDS];
        let user = token_user(raw, &mut agent)?;
        let current = token_user(-1isize as HANDLE, &mut editor)?;
        // SAFETY: 两个令牌的用户 SID 始终由上面的缓冲持有。
        if unsafe { EqualSid(user.User.Sid, current.User.Sid) } == 0 {
            return None;
        }
        let peer = Self(process);
        peer.live().then_some(peer)
    }

    pub(crate) fn live(&self) -> bool {
        // SAFETY: 已持有原始进程的同步句柄，PID 复用不会延续本次授权。
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == WAIT_TIMEOUT }
    }
}

#[cfg(test)]
#[test]
fn only_live_local_peers_are_accepted() {
    assert!(ExportPeer::open(std::process::id()).unwrap().live());
    assert!(ExportPeer::open(0).is_none());
}
