//! 只读取主窗口当前工作区内已授权的托管源素材。
use crate::{
    clean_path,
    local_media::grant,
    storage::{self, StorageConfig, StorageState},
    workspace_account::WorkspaceAccount,
};
use http_range::HttpRange;
use std::{
    ffi::OsStr,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::MutexGuard,
};
use tauri::{
    http::{header, Method, Request, Response, StatusCode, Uri},
    Manager,
};

const MAX_STREAM_CHUNK: u64 = 2 * 1024 * 1024;
const MAX_STILL_BYTES: u64 = 16 * 1024 * 1024;
const UNAVAILABLE: &str = "源素材无法读取，请检查工作区或重新导入素材。";

fn source_path(uri: &Uri) -> Option<(&str, &str)> {
    if uri.query().is_some() {
        return None;
    }
    let (workspace_id, asset_id) = uri.path().strip_prefix("/source/")?.split_once('/')?;
    let workspace = uuid::Uuid::parse_str(workspace_id).ok()?;
    (workspace_id == workspace.to_string() && storage::valid_media_id(asset_id))
        .then_some((workspace_id, asset_id))
}

fn authorize<'a>(
    storage: &'a StorageState,
    webview_label: &str,
    workspace_id: &str,
    asset_id: &str,
) -> Option<MutexGuard<'a, WorkspaceAccount>> {
    if webview_label != "main" || !storage::valid_media_id(asset_id) {
        return None;
    }
    let session = storage.gate.lock().ok()?;
    session.require_session(workspace_id).ok()?;
    storage
        .media_ids
        .lock()
        .ok()?
        .contains(asset_id)
        .then_some(session)
}

fn open_source_file(config: &StorageConfig, asset_id: &str) -> Option<File> {
    let path = storage::resolve_media(config, asset_id).ok()?;
    let directory = path.parent()?;
    let resolved = clean_path(&path);
    if !config
        .roots()
        .any(|root| resolved == clean_path(&Path::new(root).join("media").join(asset_id)))
    {
        return None;
    }
    // 持有 media 目录句柄打开已校验的文件名，拒绝链接与重解析点。
    let folder = grant::open_storage_file(directory).ok()?;
    let identity = grant::storage_identity_file(&folder).ok()?;
    let file = grant::managed_child(&folder, OsStr::new(asset_id), false).ok()?;
    if !file.metadata().ok()?.is_file() || grant::storage_identity_path(directory).ok()? != identity
    {
        return None;
    }
    grant::storage_identity_file(&file).ok()?;
    Some(file)
}

fn with_source<T>(
    app: &tauri::AppHandle,
    webview_label: &str,
    workspace_id: &str,
    asset_id: &str,
    read: impl FnOnce(File) -> Option<T>,
) -> Option<T> {
    let storage = app.state::<StorageState>();
    let (file, _media_lease) = {
        let _session = authorize(&storage, webview_label, workspace_id, asset_id)?;
        let _operation = storage::operation_lease(app).ok()?;
        let lease = storage::media_lease(app, true).ok()?;
        let config = storage::config(app).ok()?;
        (open_source_file(&config, asset_id)?, lease)
    };
    let result = read(file)?;
    // 用户能在读取期间切换工作区，旧工作区的响应不能继续送入 WebView。
    let _session = authorize(&storage, webview_label, workspace_id, asset_id)?;
    Some(result)
}

fn stream_type(asset_id: &str) -> Option<&'static str> {
    Some(match asset_id.split_once('.')?.1 {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "aac" => "audio/aac",
        _ => return None,
    })
}

fn response() -> tauri::http::response::Builder {
    Response::builder()
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

fn read_stream(
    request: &Request<Vec<u8>>,
    mut file: File,
    mime: &str,
) -> Option<Response<Vec<u8>>> {
    let size = file.metadata().ok()?.len();
    if size == 0 {
        return None;
    }
    let reply = response()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes");
    match *request.method() {
        Method::HEAD => {
            return reply
                .header(header::CONTENT_LENGTH, size)
                .body(Vec::new())
                .ok()
        }
        Method::GET => (),
        _ => {
            return reply
                .status(StatusCode::METHOD_NOT_ALLOWED)
                .header(header::ALLOW, "GET, HEAD")
                .body(Vec::new())
                .ok()
        }
    }
    let mut requested = request.headers().get_all(header::RANGE).iter();
    let header = requested.next();
    let range = match header {
        None => HttpRange {
            start: 0,
            length: size,
        },
        Some(value) => match HttpRange::parse_bytes(value.as_bytes(), size).as_deref() {
            Ok([range])
                if range.length > 0
                    && !value.as_bytes().contains(&b',')
                    && requested.next().is_none() =>
            {
                *range
            }
            _ => {
                return reply
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                    .body(Vec::new())
                    .ok()
            }
        },
    };
    let length = range.length.min(MAX_STREAM_CHUNK);
    let reply = if header.is_some() || length < size {
        reply.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{size}", range.start, range.start + length - 1),
        )
    } else {
        reply
    };
    file.seek(SeekFrom::Start(range.start)).ok()?;
    let mut bytes = vec![0; length as usize];
    file.read_exact(&mut bytes).ok()?;
    reply
        .header(header::CONTENT_LENGTH, length)
        .body(bytes)
        .ok()
}

pub(crate) fn serve(
    app: &tauri::AppHandle,
    webview_label: &str,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let found = source_path(request.uri()).and_then(|(workspace_id, asset_id)| {
        let mime = stream_type(asset_id)?;
        with_source(app, webview_label, workspace_id, asset_id, |file| {
            read_stream(&request, file, mime)
        })
    });
    if let Some(mut data) = found {
        // 让主窗口在本机画布读取已经授权的音视频帧。绝不将其他网页的来源回填。
        if let Some(origin) = request.headers().get(header::ORIGIN) {
            let expected = if tauri::is_dev() {
                app.config()
                    .build
                    .dev_url
                    .as_ref()
                    .map(|url| url.origin().ascii_serialization())
            } else if cfg!(windows) {
                app.config()
                    .app
                    .windows
                    .iter()
                    .find(|window| window.label == "main")
                    .map(|window| {
                        if window.use_https_scheme {
                            "https://tauri.localhost".to_string()
                        } else {
                            "http://tauri.localhost".to_string()
                        }
                    })
            } else {
                Some("tauri://localhost".to_string())
            };
            if expected
                .as_deref()
                .is_some_and(|value| origin.as_bytes() == value.as_bytes())
            {
                data.headers_mut()
                    .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
                data.headers_mut().insert(
                    header::VARY,
                    tauri::http::HeaderValue::from_static("Origin"),
                );
            }
        }
        return data;
    }
    {
        response()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .expect("valid source monitor response")
    }
}

fn read_still(file: File) -> Option<Vec<u8>> {
    let size = file.metadata().ok()?.len();
    if size == 0 || size > MAX_STILL_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == size).then_some(bytes)
}

#[tauri::command]
pub(crate) async fn read_source_monitor_image(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    workspace_id: String,
    asset_id: String,
) -> Result<tauri::ipc::Response, String> {
    if !matches!(
        asset_id.split_once('.').map(|(_, ext)| ext),
        Some("png" | "jpg" | "jpeg" | "webp")
    ) {
        return Err(UNAVAILABLE.into());
    }
    let webview_label = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        with_source(&app, &webview_label, &workspace_id, &asset_id, read_still)
            .map(tauri::ipc::Response::new)
            .ok_or_else(|| UNAVAILABLE.to_owned())
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}
