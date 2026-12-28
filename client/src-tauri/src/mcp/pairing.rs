//! 固定配置只标识安装位置。每次主动等待创建独立入口，领取后立即下线。
use super::{peer, Endpoint, VERSION};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, FileTypeExt, MetadataExt},
        net::UnixStream,
    },
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

const BUILD: &str = env!("CARGO_PKG_VERSION");

fn root(identifier: &str) -> io::Result<PathBuf> {
    let mut digest = Sha256::new();
    // SAFETY: geteuid 仅返回当前系统用户编号。
    digest.update(unsafe { libc::geteuid() }.to_le_bytes());
    digest.update(identifier.as_bytes());
    digest.update([0]);
    digest.update(BUILD.as_bytes());
    digest.update([0]);
    digest.update(
        std::env::current_exe()?
            .canonicalize()?
            .as_os_str()
            .as_bytes(),
    );
    let hash = format!("{:x}", digest.finalize());
    Ok(PathBuf::from("/private/tmp").join(format!("lycheecut-pair-{}", &hash[..32])))
}

fn check_dir(path: &Path) -> io::Result<()> {
    let info = fs::symlink_metadata(path)?;
    // SAFETY: 不跟随符号链接，仅使用当前账号的私有目录。
    if !info.is_dir() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub(super) fn publish(identifier: &str) -> io::Result<Endpoint> {
    let dir = root(identifier)?;
    match fs::DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    check_dir(&dir)?;
    // 新一轮不沿用上轮路径，避免迟到的连接被转交。随机后缀与会话编号无关。
    let name = format!(
        "{}-{:016x}",
        std::process::id(),
        Uuid::new_v4().as_u128() as u64
    );
    Ok(Endpoint(dir.join(name)))
}

pub(super) fn discover(identifier: &str) -> io::Result<(PathBuf, i32)> {
    let dir = root(identifier)?;
    check_dir(&dir)?;
    let mut found = None;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some((pid, nonce)) = name.to_str().and_then(|name| name.split_once('-')) else {
            continue;
        };
        let Ok(pid) = pid.parse::<i32>() else {
            continue;
        };
        if pid <= 0
            || nonce.len() != 16
            || !nonce.bytes().all(|value| value.is_ascii_hexdigit())
            || !entry.file_type()?.is_socket()
        {
            continue;
        }
        // 忽略异常退出留下的旧入口。不连接其它窗口来探测它们的状态。
        if !super::same_executable(pid) {
            continue;
        }
        if found.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        found = Some((entry.path(), pid));
    }
    found.ok_or_else(|| io::ErrorKind::NotFound.into())
}

// 本机桥接生成新的随机通道号。仅经已核对的套接字绑定本次桌面会话，宿主看不到它。
pub(super) fn connect(identifier: &str, host: &str) -> io::Result<(Uuid, UnixStream)> {
    let (path, pid) = discover(identifier)?;
    let mut stream = UnixStream::connect(path)?;
    if peer(&stream)? != pid {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let channel = Uuid::new_v4();
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    writeln!(
        stream,
        "{}",
        json!({"channel":channel,"version":VERSION,"build":BUILD,"identifier":identifier,"host":host})
    )?;
    Ok((channel, stream))
}

pub(super) fn channel(request: &Value, identifier: &str) -> Option<Uuid> {
    if request["version"] != VERSION
        || request["build"] != BUILD
        || request["identifier"] != identifier
        || request.get("session").is_some()
        || !request["host"]
            .as_str()
            .is_some_and(|host| !host.is_empty() && host.len() <= 256)
    {
        return None;
    }
    Uuid::parse_str(request["channel"].as_str()?)
        .ok()
        .filter(|id| !id.is_nil())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn only_one_waiting_instance_of_the_same_installation_can_be_selected() {
        let identifier = Uuid::new_v4().to_string();
        let other = Uuid::new_v4().to_string();
        assert!(discover(&identifier).is_err());
        let first = publish(&identifier).unwrap();
        let listener = UnixListener::bind(&first.0).unwrap();
        let isolated = publish(&other).unwrap();
        let _isolated = UnixListener::bind(&isolated.0).unwrap();
        assert_eq!(discover(&identifier).unwrap().0, first.0);
        let second = publish(&identifier).unwrap();
        let other_listener = UnixListener::bind(&second.0).unwrap();
        assert_eq!(
            discover(&identifier).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        drop(other_listener);
        drop(second);
        assert_eq!(discover(&identifier).unwrap().0, first.0);
        drop(listener);
        drop(first);
        assert!(discover(&identifier).is_err());
    }

    #[test]
    fn channel_is_private_and_bound_to_the_application_and_build() {
        let id = Uuid::new_v4();
        let mut hello =
            json!({"channel":id,"version":VERSION,"host":"test","build":BUILD,"identifier":"qa"});
        assert_eq!(channel(&hello, "qa"), Some(id));
        assert_eq!(channel(&hello, "other"), None);
        hello["build"] = json!("old");
        assert_eq!(channel(&hello, "qa"), None);
        assert_eq!(
            channel(&json!({"session":id,"version":VERSION}), "qa"),
            None
        );
    }
}
