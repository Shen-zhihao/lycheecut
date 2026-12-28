//! 固定 MCP 后台桥接。Agent 的 stdio 进程连接本模块，桌面编辑器由桥接按需发现。
use super::{peer, stdio};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    os::fd::AsRawFd,
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, MetadataExt},
        net::{UnixListener, UnixStream},
    },
    path::PathBuf,
    thread,
};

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
    Ok(PathBuf::from("/private/tmp").join(format!("lycheecut-mcp-daemon-{}", &hash[..32])))
}

fn check_dir(path: &std::path::Path) -> io::Result<()> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_dir() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn endpoint(identifier: &str) -> io::Result<(PathBuf, PathBuf)> {
    let dir = root(identifier)?;
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&dir)
        .or_else(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                Ok(())
            } else {
                Err(error)
            }
        })?;
    check_dir(&dir)?;
    Ok((dir.clone(), dir.join("daemon")))
}

pub(super) fn proxy_stdio(identifier: &str) -> io::Result<bool> {
    // 查询本机桥接时不要创建目录，未安装后台服务时由固定配置直接配对。
    let directory = root(identifier)?;
    match check_dir(&directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    }
    let stream = match UnixStream::connect(directory.join("daemon")) {
        Ok(stream) => stream,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            return Ok(false)
        }
        Err(error) => return Err(error),
    };
    let mut to_daemon = stream.try_clone()?;
    let writer = thread::spawn(move || {
        let mut input = io::stdin().lock();
        let _ = io::copy(&mut input, &mut to_daemon);
        let _ = to_daemon.shutdown(std::net::Shutdown::Write);
    });
    let mut from_daemon = stream;
    let mut output = io::stdout().lock();
    let _ = io::copy(&mut from_daemon, &mut output);
    let _ = writer.join();
    Ok(true)
}

pub fn run(identifier: &str) {
    let Ok((dir, path)) =
        endpoint(identifier).inspect_err(|error| eprintln!("MCP daemon endpoint failed: {error}"))
    else {
        return;
    };
    let _guard = DaemonEndpoint(dir);
    let _ = fs::remove_file(&path);
    let Ok(listener) =
        UnixListener::bind(&path).inspect_err(|error| eprintln!("MCP daemon bind failed: {error}"))
    else {
        return;
    };
    loop {
        let Ok((stream, _)) = listener.accept() else {
            break;
        };
        if peer(&stream).is_err() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
            continue;
        }
        let fd = stream.as_raw_fd();
        stdio::bridge(stdio::Mode::Fixed(identifier), fd, fd);
    }
}

struct DaemonEndpoint(PathBuf);
impl Drop for DaemonEndpoint {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("daemon"));
        let _ = fs::remove_dir(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn daemon_endpoint_is_install_and_user_specific() {
        let first = root("lycheecut").unwrap();
        let second = root("other").unwrap();
        assert_ne!(first, second);
        assert!(first.to_string_lossy().contains("lycheecut-mcp-daemon-"));
    }
}
