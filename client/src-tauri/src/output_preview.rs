//! 本机成片的预览地址只在签发它的工作区内有效，不能从请求中指定磁盘路径。
use crate::{clean_path, storage::StorageState, AppState};
use http_range::HttpRange;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
use tauri::{
    http::{Method, Request, Response, StatusCode},
    Manager,
};

pub fn preview_key(session: &str, path: &Path) -> String {
    let mut hash = Sha256::new();
    hash.update(session.as_bytes());
    hash.update(clean_path(path).as_bytes());
    format!("{:x}.mp4", hash.finalize())
}

fn preview_path(session: &str, files: &HashSet<PathBuf>, key: &str) -> Option<PathBuf> {
    if session.is_empty() {
        return None;
    }
    files
        .iter()
        .find(|file| preview_key(session, file) == key)
        .cloned()
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

fn read_video(request: &Request<Vec<u8>>, path: &Path) -> Option<Response<Vec<u8>>> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if size == 0 {
        return None;
    }
    let response = Response::builder()
        .header("Accept-Ranges", "bytes")
        .header("Content-Type", "video/mp4")
        .header("Cache-Control", "private, no-store");
    if request.method() == Method::HEAD {
        return response
            .header("Content-Length", size)
            .body(Vec::new())
            .ok();
    }
    if request.method() != Method::GET {
        return Some(empty(StatusCode::METHOD_NOT_ALLOWED));
    }
    // WebView 按单段 Range 播放和跳转，避免在一次 IPC 响应里装入整个影片。
    const MAX_CHUNK: u64 = 2 * 1024 * 1024;
    let requested = request.headers().get("range");
    let range = match requested {
        None => HttpRange {
            start: 0,
            length: size,
        },
        Some(value) => match HttpRange::parse_bytes(value.as_bytes(), size).as_deref() {
            Ok([range]) if range.length > 0 => *range,
            _ => {
                return response
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{size}"))
                    .body(Vec::new())
                    .ok()
            }
        },
    };
    let length = range.length.min(MAX_CHUNK);
    let response = if requested.is_some() || length < size {
        response.status(StatusCode::PARTIAL_CONTENT).header(
            "Content-Range",
            format!("bytes {}-{}/{size}", range.start, range.start + length - 1),
        )
    } else {
        response
    };
    file.seek(SeekFrom::Start(range.start)).ok()?;
    let mut bytes = vec![0; length as usize];
    file.read_exact(&mut bytes).ok()?;
    response.header("Content-Length", length).body(bytes).ok()
}

pub fn serve(app: &tauri::AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let storage = app.state::<StorageState>();
    let media = app.state::<AppState>();
    let key = request.uri().path().trim_start_matches('/');
    let current = || {
        let workspace = storage.gate.lock().ok()?;
        let files = media.completed.lock().ok()?;
        preview_path(&workspace.id, &files, key)
    };
    let Some(file) = current() else {
        return empty(StatusCode::NOT_FOUND);
    };
    // 文件读取期间允许换号。响应前再核对归属，旧会话的迟到片段直接丢弃。
    let response = read_video(&request, &file);
    if current().as_ref() != Some(&file) {
        return empty(StatusCode::NOT_FOUND);
    }
    response.unwrap_or_else(|| empty(StatusCode::NOT_FOUND))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_is_bound_to_the_active_login_and_completed_file() {
        let file = PathBuf::from("甲的成片.mp4");
        let completed = HashSet::from([file.clone()]);
        let key = preview_key("alice", &file);
        assert_eq!(preview_path("alice", &completed, &key), Some(file.clone()));
        for session in ["", "bob", "alice-after-login"] {
            assert_eq!(preview_path(session, &completed, &key), None);
        }
        assert_eq!(preview_path("alice", &HashSet::new(), &key), None);
        assert_eq!(preview_path("alice", &completed, "甲的成片.mp4"), None);
        assert_eq!(
            preview_path(
                "alice-after-login",
                &completed,
                &preview_key("alice-after-login", &file)
            ),
            Some(file)
        );
    }
    #[test]
    fn media_request_respects_seeks_and_does_not_cache() {
        let file = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::write(&file, b"12345678").unwrap();
        let request = |range: &str| {
            Request::builder()
                .header("range", range)
                .body(Vec::new())
                .unwrap()
        };
        let part = read_video(&request("bytes=2-4"), &file).unwrap();
        assert_eq!(part.status(), 206);
        assert_eq!(part.headers()["content-range"], "bytes 2-4/8");
        assert_eq!(part.headers()["cache-control"], "private, no-store");
        assert_eq!(part.body(), b"345");
        assert_eq!(
            read_video(&request("bytes=-2"), &file).unwrap().body(),
            b"78"
        );
        assert_eq!(
            read_video(&request("bytes=8-"), &file).unwrap().status(),
            416
        );
        let head = read_video(&Request::head("/").body(Vec::new()).unwrap(), &file).unwrap();
        assert_eq!(head.headers()["content-length"], "8");
        assert!(head.body().is_empty());
        std::fs::remove_file(file).unwrap();
    }
}
