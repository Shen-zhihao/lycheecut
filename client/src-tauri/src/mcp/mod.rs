//! Mac 桌面支持固定启动配置和一次性配置，每次本地连接均须重新授权。授权数据只存在于桌面内存。
mod branding;
pub mod commands;
#[cfg(target_os = "macos")]
pub mod daemon;
pub mod headless;
mod pairing;
mod protocol;
mod transport;
pub mod update;
use crate::{project, storage};
use protocol::{Grant, Selection, DENIED, VERSION};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, MetadataExt},
            net::{UnixListener, UnixStream},
        },
    },
    path::PathBuf,
    sync::{Arc, Mutex, TryLockError},
    thread,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(1800);
const LOCAL_AGENT_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const PENDING: Duration = Duration::from_secs(300);
const INVALID: &str = "连接已失效，请重新开启只读共享。";
const PAIRING_EXPIRED: &str = "配对已过期，请重新生成配置。";
#[derive(Default)]
pub struct Connections(Mutex<Option<Arc<Session>>>);
struct Session {
    id: Uuid,
    workspace: String,
    project: update::ProjectVersion,
    deadline: Instant,
    state: Mutex<Phase>,
    peer: Mutex<Option<UnixStream>>,
    pending: Mutex<commands::Pending>,
    endpoint: Mutex<Option<Endpoint>>,
}
enum Phase {
    Listening,
    Pairing(u32, Option<String>),
    Preparing {
        grant: Grant,
        until: Instant,
        project: update::ProjectVersion,
    },
    Approved {
        grant: Grant,
        until: Instant,
        project: update::ProjectVersion,
        update: Option<update::UpdateKind>,
    },
    Closed,
}
impl Connections {
    fn find(&self, id: Uuid) -> Result<Arc<Session>, String> {
        self.0
            .lock()
            .map_err(crate::lock_error)?
            .as_ref()
            .filter(|s| s.id == id)
            .cloned()
            .ok_or_else(|| INVALID.into())
    }
    pub fn revoke(&self, expected: Option<Uuid>) {
        if let Ok(mut current) = self.0.lock() {
            if current
                .as_ref()
                .is_some_and(|s| expected.is_none() || expected == Some(s.id))
            {
                if let Some(old) = current.take() {
                    old.unpublish();
                    if let Ok(mut phase) = old.state.lock() {
                        *phase = Phase::Closed;
                        if let Ok(mut pending) = old.pending.lock() {
                            *pending = commands::Pending::default();
                        }
                        if let Ok(mut peer) = old.peer.lock() {
                            if let Some(stream) = peer.take() {
                                let _ = stream.shutdown(std::net::Shutdown::Both);
                            }
                        }
                    }
                }
            }
        }
    }
}
fn directory(id: Uuid) -> PathBuf {
    // 临时目录列表不包含配对随机值，端点名本身不能当作握手凭据。
    let digest = Sha256::digest(id.as_bytes());
    PathBuf::from("/private/tmp").join(format!("lycheecut-{digest:x}"))
}
struct Endpoint(PathBuf);
impl Drop for Endpoint {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        if let Some(dir) = self.0.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
}

// 读取内核报告的对端账号、进程和可执行文件。宿主提供的名称不参与授权。
fn peer(stream: &UnixStream) -> io::Result<i32> {
    let fd = stream.as_raw_fd();
    let (mut uid, mut gid, mut pid) = (0, 0, 0i32);
    let mut len = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: 所有缓冲区在调用期间有效，长度与对应的 C 类型一致。
    unsafe {
        if libc::getpeereid(fd, &mut uid, &mut gid) != 0
            || uid != libc::geteuid()
            || libc::getsockopt(
                fd,
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                (&mut pid as *mut i32).cast(),
                &mut len,
            ) != 0
            || pid <= 0
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    if !same_executable(pid) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(pid)
}

fn same_executable(pid: i32) -> bool {
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: 缓冲区在本次查询内有效，内核只写入给定长度。
    let size = unsafe { libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
    size > 0
        && std::env::current_exe()
            .and_then(|file| file.canonicalize())
            .is_ok_and(|file| path[..size as usize] == *file.as_os_str().as_bytes())
}

// 跨连接核对仅识别直接启动 stdio 的同一个本机宿主进程。不能信任客户端自报名称。
fn caller_key(pid: u32) -> Option<String> {
    fn process(pid: u32) -> Option<libc::proc_bsdinfo> {
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
        // SAFETY: 系统只向有效的 proc_bsdinfo 缓冲区写入，读取前校验完整长度。
        let read = unsafe {
            libc::proc_pidinfo(
                pid.try_into().ok()?,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        if read != size {
            return None;
        }
        // SAFETY: 返回的字节数与结构体长度完全相同。
        let result = unsafe { info.assume_init() };
        (result.pbi_pid == pid).then_some(result)
    }
    let parent = process(pid)?.pbi_ppid;
    if parent <= 1 {
        return None;
    }
    let info = process(parent)?;
    let identity = json!([
        parent,
        info.pbi_start_tvsec,
        info.pbi_start_tvusec,
        info.pbi_uid
    ]);
    Some(format!(
        "{:x}",
        Sha256::digest(identity.to_string().as_bytes())
    ))
}

#[tauri::command]
pub fn mcp_config(window: tauri::WebviewWindow) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    branding::desktop_config("--pair")
}

#[tauri::command]
pub fn mcp_session_active(
    window: tauri::WebviewWindow,
    connections: tauri::State<'_, Connections>,
    session_id: Uuid,
) -> bool {
    window.label() == "main"
        && connections.find(session_id).is_ok_and(|session| {
            !session.expired()
                && session
                    .state
                    .lock()
                    .is_ok_and(|phase| matches!(*phase, Phase::Listening) || session.connected())
        })
}

#[tauri::command]
pub fn open_mcp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    workspace_id: String,
    project_id: Option<String>,
    revision: Option<String>,
    session_id: Uuid,
    fixed: Option<bool>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let storage = app.state::<storage::StorageState>();
    let workspace = storage.lock()?;
    workspace.require_session(&workspace_id)?;
    project::require_revision(
        &app,
        &workspace.owner,
        project_id.as_deref(),
        revision.as_deref(),
    )?;
    let fixed = fixed.unwrap_or(false);
    let mut config = if fixed {
        branding::desktop_config("--pair")?
    } else {
        branding::desktop_config(&session_id.to_string())?
    };
    let endpoint = if fixed {
        pairing::publish(&app.config().identifier).map_err(|_| INVALID)?
    } else {
        let dir = directory(session_id);
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| INVALID)?;
        Endpoint(dir.join("ipc"))
    };
    let listener = UnixListener::bind(&endpoint.0).map_err(|_| INVALID)?;
    listener.set_nonblocking(true).map_err(|_| INVALID)?;
    let pairing_expires_at = (chrono::Utc::now()
        + chrono::Duration::from_std(PENDING).map_err(|_| INVALID)?)
    .to_rfc3339();
    let session = Arc::new(Session {
        id: session_id,
        workspace: workspace_id,
        project: update::ProjectVersion {
            id: project_id,
            revision,
        },
        deadline: Instant::now() + PENDING,
        pending: Mutex::new(commands::Pending::new(fixed)),
        endpoint: Mutex::new(Some(endpoint)),
        state: Mutex::new(Phase::Listening),
        peer: Mutex::new(None),
    });
    let connections = app.state::<Connections>();
    connections.revoke(None);
    *connections.0.lock().map_err(crate::lock_error)? = Some(session.clone());
    drop(workspace);
    thread::spawn(move || {
        let failed = serve(&app, &session, listener, fixed).is_err();
        app.state::<Connections>().revoke(Some(session_id));
        crate::local_media::disconnect(&app, session_id);
        let _ = window.emit_to(
            window.label(),
            &format!("mcp-{session_id}"),
            json!({"status":"closed","failed":failed}),
        );
    });
    config["pairingExpiresAt"] = json!(pairing_expires_at);
    Ok(config)
}
#[tauri::command]
pub fn approve_mcp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    pid: u32,
    selection: Selection,
    automation: Option<bool>,
    script: Option<bool>,
    history: Option<bool>,
    persistent: Option<bool>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let state = app.state::<storage::StorageState>();
    let workspace = state.lock()?;
    let session = app.state::<Connections>().find(session_id)?;
    workspace.require_session(&session.workspace)?;
    session.project.check(&app, &workspace.owner)?;
    let mut phase = session.state.lock().map_err(crate::lock_error)?;
    if let Some(error) = approval_error(
        &phase,
        session.deadline,
        Instant::now(),
        pid,
        selection.valid(),
    ) {
        return Err(error.into());
    }
    if !session.connected() {
        *phase = Phase::Closed;
        drop(phase);
        app.state::<Connections>().revoke(Some(session_id));
        return Err(INVALID.into());
    }
    let accepted = Instant::now();
    if accepted >= session.deadline {
        return Err(PAIRING_EXPIRED.into());
    }
    let ttl = if persistent == Some(true) {
        LOCAL_AGENT_TTL
    } else {
        TTL
    };
    let expires_at =
        (chrono::Utc::now() + chrono::Duration::from_std(ttl).map_err(|_| INVALID)?).to_rfc3339();
    let mut grant = Grant::new(selection, expires_at);
    grant.automation = automation == Some(true) && grant.selection.is_full();
    // 只有原生固定入口与桌面本机授权同时成立，才允许接受指定导出位置。
    session
        .pending
        .lock()
        .map_err(crate::lock_error)?
        .approve(persistent == Some(true) && grant.automation);
    grant.script = grant.automation && script == Some(true);
    grant.history = history == Some(true) && grant.selection.is_full();
    grant.read_only = !grant.automation && !grant.history;
    let snapshot = grant.id;
    let caller = match &*phase {
        Phase::Pairing(_, Some(original))
            if grant.automation && caller_key(pid).as_ref() == Some(original) =>
        {
            Some(original.clone())
        }
        _ => None,
    };
    *phase = Phase::accept_with_ttl(grant, accepted, session.project.clone(), ttl);
    Ok(json!({"snapshotId":snapshot,"caller":caller}))
}

impl Phase {
    fn accept(grant: Grant, accepted: Instant, project: update::ProjectVersion) -> Self {
        Self::accept_with_ttl(grant, accepted, project, TTL)
    }

    fn accept_with_ttl(
        grant: Grant,
        accepted: Instant,
        project: update::ProjectVersion,
        ttl: Duration,
    ) -> Self {
        let until = accepted + ttl;
        if grant.automation || grant.history {
            Self::Preparing {
                grant,
                until,
                project,
            }
        } else {
            Self::Approved {
                grant,
                until,
                project,
                update: None,
            }
        }
    }

    fn ready(&mut self, snapshot_id: Uuid, now: Instant) -> Result<(), String> {
        if !matches!(self, Self::Preparing{grant,until,..} if grant.id == snapshot_id && now < *until)
        {
            return Err(INVALID.into());
        }
        if let Self::Preparing {
            grant,
            until,
            project,
        } = std::mem::replace(self, Self::Closed)
        {
            *self = Self::Approved {
                grant,
                until,
                project,
                update: None,
            };
        }
        Ok(())
    }
}

#[tauri::command]
pub fn ready_mcp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    snapshot_id: Uuid,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    let storage = app.state::<storage::StorageState>();
    let workspace = storage.lock()?;
    let connections = app.state::<Connections>();
    let session = connections.find(session_id)?;
    workspace.require_session(&session.workspace)?;
    session.project.check(&app, &workspace.owner)?;
    let mut phase = session.state.lock().map_err(crate::lock_error)?;
    if !session.connected() {
        drop(phase);
        connections.revoke(Some(session_id));
        return Err(INVALID.into());
    }
    phase.ready(snapshot_id, Instant::now())
}

fn approval_error(
    phase: &Phase,
    deadline: Instant,
    now: Instant,
    pid: u32,
    valid: bool,
) -> Option<&'static str> {
    match phase {
        Phase::Pairing(peer, _) if now < deadline => {
            if *peer == pid && valid {
                None
            } else {
                Some(INVALID)
            }
        }
        Phase::Pairing(..) | Phase::Closed | Phase::Approved { .. } if now >= deadline => {
            Some(PAIRING_EXPIRED)
        }
        _ => Some(INVALID),
    }
}
#[tauri::command]
pub fn close_mcp(
    app: tauri::AppHandle,
    connections: tauri::State<'_, Connections>,
    session_id: Uuid,
) {
    connections.revoke(Some(session_id));
    crate::local_media::disconnect(&app, session_id);
}
fn prepare_desktop_stream(stream: &UnixStream) -> io::Result<()> {
    // macOS 会继承监听端的非阻塞标记。大于套接字缓冲区的审片回执需要
    // 在写超时内分段发送。读端仍通过 poll 和 MSG_DONTWAIT 处理取消与断线。
    stream.set_nonblocking(false)?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))
}

fn serve(
    app: &tauri::AppHandle,
    session: &Session,
    listener: UnixListener,
    fixed: bool,
) -> io::Result<()> {
    let (mut stream, pid) = loop {
        if session.expired() {
            return Ok(());
        }
        match listener.accept() {
            Ok((client, _)) => {
                if let Ok(pid) = peer(&client) {
                    break (client, pid as u32);
                }
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(120))
            }
            Err(e) => return Err(e),
        }
    };
    drop(listener);
    session.unpublish();
    prepare_desktop_stream(&stream)?;
    let mut incoming = transport::Lines::default();
    let mut paired = false;
    let mut channel_id = session.id;
    let mut active_wait: Option<ActiveWait> = None;
    while !session.expired() {
        if let Some(wait) = active_wait.as_ref() {
            let status = {
                let phase = session.state.lock().map_err(|_| io::ErrorKind::Other)?;
                connection_status(&phase, session.deadline)
            };
            if status != "awaiting_approval" || Instant::now() >= wait.deadline {
                let wait = active_wait.take().unwrap();
                let result =
                    protocol::tool_result(protocol::status_result(&wait.arguments, status));
                transport::Reply::Call {
                    session_id: channel_id,
                    id: wait.id,
                    result,
                }
                .write(&mut stream)?;
                continue;
            }
        }

        let timeout = active_wait
            .as_ref()
            .map_or(Duration::from_millis(250), |wait| {
                transport::remaining(wait.deadline).min(Duration::from_millis(50))
            });
        let mut descriptor = [transport::readable(stream.as_raw_fd())];
        transport::poll(&mut descriptor, Some(timeout))?;
        if descriptor[0].revents & (libc::POLLERR | libc::POLLNVAL) != 0 {
            break;
        }
        if descriptor[0].revents & (libc::POLLIN | libc::POLLHUP) == 0 {
            continue;
        }
        match incoming.read(stream.as_raw_fd(), true)? {
            transport::ReadState::Eof => break,
            transport::ReadState::WouldBlock => continue,
            transport::ReadState::Data => {}
        }
        while let Some(line) = incoming.next_with_limit(transport::INTERNAL_MAX_BYTES)? {
            if !paired {
                let request: Value =
                    serde_json::from_slice(&line).map_err(|_| io::ErrorKind::InvalidData)?;
                if fixed {
                    let Some(channel) = pairing::channel(&request, &app.config().identifier) else {
                        return Ok(());
                    };
                    channel_id = channel;
                } else if request["session"] != session.id.to_string()
                    || request["version"] != VERSION
                {
                    return Ok(());
                }
                {
                    let mut phase = session.state.lock().map_err(|_| io::ErrorKind::Other)?;
                    if !matches!(*phase, Phase::Listening) {
                        return Ok(());
                    }
                    *session.peer.lock().map_err(|_| io::ErrorKind::Other)? =
                        Some(stream.try_clone()?);
                    *phase = Phase::Pairing(pid, caller_key(pid));
                }
                let host: String = request["host"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .filter(|c| c.is_alphanumeric() || " ._-".contains(*c))
                    .take(64)
                    .collect();
                app.emit_to(
                    "main",
                    &format!("mcp-{}", session.id),
                    json!({"status":"pending", "pid":pid, "host":host}),
                )
                .map_err(|_| io::ErrorKind::Other)?;
                paired = true;
                continue;
            }

            let request: transport::Request =
                serde_json::from_slice(&line).map_err(|_| io::ErrorKind::InvalidData)?;
            match request {
                transport::Request::Call {
                    session_id,
                    id,
                    name,
                    arguments,
                } => {
                    if session_id != channel_id {
                        transport::Reply::Call {
                            session_id: channel_id,
                            id,
                            result: protocol::tool_result(Err(DENIED)),
                        }
                        .write(&mut stream)?;
                        continue;
                    }
                    if active_wait.is_some() {
                        transport::Reply::Call {
                            session_id: channel_id,
                            id,
                            result: protocol::tool_result(Err("not_ready")),
                        }
                        .write(&mut stream)?;
                        continue;
                    }
                    let request = json!({"name":name,"arguments":arguments});
                    match session.query(app, &request) {
                        Query::Complete(result) => transport::Reply::Call {
                            session_id: channel_id,
                            id,
                            result,
                        }
                        .write(&mut stream)?,
                        Query::Wait { arguments, wait } => {
                            active_wait = Some(ActiveWait {
                                id,
                                arguments,
                                deadline: Instant::now() + wait,
                            });
                        }
                    }
                }
                transport::Request::CancelWait {
                    session_id,
                    id,
                    wait_id,
                } => {
                    let cancelled = session_id == channel_id
                        && cancel_status_wait(session, &mut active_wait, wait_id)?;
                    transport::Reply::CancelWait {
                        session_id: channel_id,
                        id,
                        wait_id,
                        cancelled,
                    }
                    .write(&mut stream)?;
                }
            }
        }
    }
    Ok(())
}

struct ActiveWait {
    id: u64,
    arguments: Value,
    deadline: Instant,
}

enum Query {
    Complete(Value),
    Wait { arguments: Value, wait: Duration },
}

impl Session {
    fn unpublish(&self) {
        if let Ok(mut entry) = self.endpoint.lock() {
            entry.take();
        }
    }

    fn connected(&self) -> bool {
        self.peer.lock().is_ok_and(|stream| {
            stream
                .as_ref()
                .is_some_and(|peer| transport::connected(peer.as_raw_fd()))
        })
    }

    fn expired(&self) -> bool {
        let Ok(phase) = self.state.lock() else {
            return true;
        };
        match &*phase {
            Phase::Closed => true,
            Phase::Preparing { until, .. } | Phase::Approved { until, .. } => {
                Instant::now() >= *until
            }
            _ => Instant::now() >= self.deadline,
        }
    }
    fn query(&self, app: &tauri::AppHandle, request: &Value) -> Query {
        let state = app.state::<storage::StorageState>();
        let workspace = match state.gate.try_lock() {
            Ok(workspace) => workspace,
            Err(TryLockError::WouldBlock) => {
                // 保存和媒体复制可能较慢，等待本地文件锁会触发 stdio 超时并断开已批准的会话。
                let result = if request["name"] == "get_connection_status" {
                    let status = self.state.lock().ok().map_or("unavailable", |phase| {
                        connection_status(&phase, self.deadline)
                    });
                    protocol::status_result(&request["arguments"], status)
                } else {
                    Err("not_ready")
                };
                return Query::Complete(protocol::tool_result(result));
            }
            Err(TryLockError::Poisoned(_)) => {
                return Query::Complete(protocol::tool_result(Err(DENIED)))
            }
        };
        let Ok(mut phase) = self.state.lock() else {
            return Query::Complete(protocol::tool_result(Err(DENIED)));
        };
        let (version, updating) = match &*phase {
            Phase::Approved {
                project, update, ..
            } => (project, update.is_some()),
            _ => (&self.project, false),
        };
        if workspace.require_session(&self.workspace).is_err() {
            *phase = Phase::Closed;
            if request["name"] == "get_connection_status" {
                return Query::Complete(protocol::disconnected_result(
                    "get_connection_status",
                    &request["arguments"],
                ));
            }
            return Query::Complete(protocol::tool_result(Err("snapshot_stale")));
        }
        // 保存、外部文件变更或桌面自动保存可能让当前授权版本短暂落后。
        // 这表示需要刷新快照，不表示连接、工作区或授权已经失效。保留
        // Approved 让桌面完成 begin/finish_mcp_update，期间普通工具返回
        // snapshot_stale 或 not_ready，避免把可恢复的竞态升级成断连。
        if !updating && version.check(app, &workspace.owner).is_err() {
            return stale_project_query(&phase, request, self.deadline);
        }
        if request["name"] == "get_connection_status" {
            let wait = match protocol::status_wait(&request["arguments"]) {
                Ok(wait) => wait,
                Err(code) => return Query::Complete(protocol::tool_result(Err(code))),
            };
            let status = connection_status(&phase, self.deadline);
            if wait.is_zero() || status != "awaiting_approval" {
                return Query::Complete(protocol::tool_result(protocol::status_result(
                    &request["arguments"],
                    status,
                )));
            }
            drop(phase);
            drop(workspace);
            return Query::Wait {
                arguments: request["arguments"].clone(),
                wait,
            };
        }
        match &mut *phase {
            Phase::Approved {
                grant,
                until,
                update,
                ..
            } if Instant::now() < *until => {
                let name = request["name"].as_str().unwrap_or("");
                if update.is_some()
                    && !matches!(
                        name,
                        "get_capabilities"
                            | "get_job"
                            | "list_jobs"
                            | "get_operation"
                            | "get_operation_receipt"
                    )
                {
                    return Query::Complete(protocol::tool_result(Err("not_ready")));
                }
                if name == "get_operation_receipt" {
                    if !grant.allows(name) || !grant.selection.is_full() {
                        return Query::Complete(protocol::tool_result(Err(DENIED)));
                    }
                    drop(phase);
                    drop(workspace);
                    return Query::Complete(self.dispatch(app, request));
                }
                if protocol::is_edit(name) {
                    if let Err(code) = grant.check_snapshot(name, &request["arguments"]) {
                        return Query::Complete(protocol::tool_result(Err(code)));
                    }
                    drop(phase);
                    drop(workspace);
                    return Query::Complete(self.dispatch(app, request));
                }
                Query::Complete(protocol::tool_result(
                    grant.call(name, &request["arguments"]),
                ))
            }
            _ => Query::Complete(protocol::tool_result(Err(DENIED))),
        }
    }
}

fn connection_status(phase: &Phase, deadline: Instant) -> &'static str {
    connection_status_at(phase, deadline, Instant::now())
}

fn stale_project_query(phase: &Phase, request: &Value, deadline: Instant) -> Query {
    if request["name"] == "get_connection_status" {
        Query::Complete(protocol::tool_result(protocol::status_result(
            &request["arguments"],
            connection_status(phase, deadline),
        )))
    } else {
        Query::Complete(protocol::tool_result(Err("snapshot_stale")))
    }
}

fn connection_status_at(phase: &Phase, deadline: Instant, now: Instant) -> &'static str {
    match phase {
        Phase::Approved { until, .. } if now < *until => "approved",
        Phase::Preparing { until, .. } if now < *until => "awaiting_approval",
        Phase::Listening | Phase::Pairing(..) if now < deadline => "awaiting_approval",
        Phase::Listening | Phase::Pairing(..) => "unavailable",
        Phase::Closed | Phase::Preparing { .. } | Phase::Approved { .. } => "unavailable",
    }
}

fn cancel_status_wait(
    session: &Session,
    active_wait: &mut Option<ActiveWait>,
    wait_id: u64,
) -> io::Result<bool> {
    if !active_wait.as_ref().is_some_and(|wait| wait.id == wait_id) {
        return Ok(false);
    }
    let mut phase = session
        .state
        .lock()
        .map_err(|_| io::Error::other("MCP phase lock poisoned"))?;
    if active_wait
        .as_ref()
        .is_some_and(|wait| Instant::now() >= wait.deadline)
    {
        return Ok(false);
    }
    active_wait.take();
    if matches!(*phase, Phase::Pairing(..)) {
        *phase = Phase::Closed;
    }
    Ok(true)
}

fn connect(id: Uuid, host: &str) -> io::Result<UnixStream> {
    let dir = directory(id);
    let info = fs::symlink_metadata(&dir)?;
    // SAFETY: geteuid 无参数，仅用于核对当前账号。
    if !info.is_dir() || info.mode() & 0o077 != 0 || info.uid() != unsafe { libc::geteuid() } {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut stream = UnixStream::connect(dir.join("ipc"))?;
    peer(&stream)?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    writeln!(
        stream,
        "{}",
        json!({"version":VERSION,"session":id,"host":host})
    )?;
    Ok(stream)
}

mod stdio;
pub use stdio::stdio;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_review_and_following_reply_survive_a_slow_stdio_reader() {
        use std::io::{BufRead, BufReader};

        let endpoint = pairing::publish(&Uuid::new_v4().to_string()).unwrap();
        let listener = UnixListener::bind(&endpoint.0).unwrap();
        listener.set_nonblocking(true).unwrap();
        let client = UnixStream::connect(&endpoint.0).unwrap();
        let (mut stream, _) = listener.accept().unwrap();
        prepare_desktop_stream(&stream).unwrap();
        assert_eq!(
            stream.write_timeout().unwrap(),
            Some(Duration::from_secs(2))
        );
        let id = Uuid::new_v4();
        let item = json!({"index":1,"start":40,"end":80,"status":"preserved","outputFrame":40,
            "attempts":[{"start":46,"end":74,"tail":"clipped","head":"clear"}],"reason":"audio_content"});
        let result = protocol::tool_result(Ok(json!({"items":vec![item; 50],"total":50})));
        let status = protocol::tool_result(Ok(json!({"status":"approved"})));
        let expected = [result.clone(), status.clone()];
        let reader = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            let mut lines = BufReader::new(client).lines();
            for (i, result) in expected.into_iter().enumerate() {
                let line = lines.next().unwrap().unwrap();
                let expected = transport::Reply::Call {
                    session_id: id,
                    id: i as u64,
                    result,
                };
                assert_eq!(line, serde_json::to_string(&expected).unwrap());
            }
        });
        for (i, result) in [result, status].into_iter().enumerate() {
            transport::Reply::Call {
                session_id: id,
                id: i as u64,
                result,
            }
            .write(&mut stream)
            .unwrap();
        }
        reader.join().unwrap();
    }

    #[test]
    fn caller_is_stable_for_sibling_stdio_processes() {
        use std::process::Command;
        let mut first = Command::new("/bin/sleep").arg("2").spawn().unwrap();
        let mut second = Command::new("/bin/sleep").arg("2").spawn().unwrap();
        let one = caller_key(first.id());
        let two = caller_key(second.id());
        for child in [&mut first, &mut second] {
            let _ = child.kill();
            child.wait().unwrap();
        }
        assert!(one.is_some());
        assert_eq!(one, two);
        assert_eq!(caller_key(u32::MAX), None);
    }

    #[test]
    fn new_wrapper_process_cannot_restore_the_previous_callers_receipts() {
        use std::{
            io::{BufRead, BufReader},
            process::{Command, Stdio},
        };
        fn wrapped_key() -> String {
            let mut shell = Command::new("/bin/sh")
                .args(["-c", "sleep 5 & child=$!; echo $child; read done; kill $child; wait $child 2>/dev/null || true"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut line = String::new();
            BufReader::new(shell.stdout.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            let key = caller_key(line.trim().parse().unwrap());
            drop(shell.stdin.take());
            shell.wait().unwrap();
            key.unwrap()
        }
        assert_ne!(wrapped_key(), wrapped_key());
    }

    #[test]
    fn endpoint_name_is_not_the_pairing_value() {
        let id = Uuid::new_v4();
        assert!(!directory(id).to_string_lossy().contains(&id.to_string()));
        assert_ne!(directory(id), directory(Uuid::new_v4()));
    }

    #[test]
    fn expired_and_revoked_grants_cannot_resume() {
        let session = Arc::new(Session {
            id: Uuid::new_v4(),
            workspace: "offline".into(),
            project: update::ProjectVersion::default(),
            deadline: Instant::now() + PENDING,
            pending: Mutex::default(),
            endpoint: Mutex::new(None),
            state: Mutex::new(Phase::Listening),
            peer: Mutex::new(None),
        });
        let sessions = Connections(Mutex::new(Some(session.clone())));
        sessions.revoke(Some(Uuid::new_v4()));
        assert!(!session.expired());
        sessions.revoke(Some(session.id));
        assert!(session.expired());
        assert!(sessions.find(session.id).is_err());
        let expired = Session {
            id: Uuid::new_v4(),
            workspace: "offline".into(),
            project: update::ProjectVersion::default(),
            deadline: Instant::now(),
            pending: Mutex::default(),
            endpoint: Mutex::new(None),
            state: Mutex::new(Phase::Pairing(1, None)),
            peer: Mutex::new(None),
        };
        assert!(expired.expired());
    }

    #[test]
    fn connection_status_reports_only_pairing_phase() {
        assert_eq!(PENDING.as_secs(), 300);
        let deadline = Instant::now() + PENDING;
        assert_eq!(
            connection_status(&Phase::Listening, deadline),
            "awaiting_approval"
        );
        assert_eq!(
            connection_status(&Phase::Pairing(42, None), deadline),
            "awaiting_approval"
        );
        assert_eq!(
            connection_status(&Phase::Listening, Instant::now()),
            "unavailable"
        );
        assert_eq!(connection_status(&Phase::Closed, deadline), "unavailable");
    }

    #[test]
    fn saved_revision_mismatch_keeps_approved_phase_for_snapshot_refresh() {
        let accepted = Instant::now();
        let mut grant = Grant::new(full_selection(), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let mut phase = Phase::accept(grant, accepted, update::ProjectVersion::default());
        phase.ready(snapshot, accepted).unwrap();
        let status = stale_project_query(
            &phase,
            &json!({"name":"get_connection_status","arguments":{}}),
            accepted + PENDING,
        );
        let Query::Complete(status) = status else {
            panic!("stale status must complete immediately");
        };
        assert_eq!(status["structuredContent"]["status"], "approved");
        assert!(matches!(phase, Phase::Approved { .. }));
        let stale = stale_project_query(
            &phase,
            &json!({"name":"read_timeline","arguments":{}}),
            accepted + PENDING,
        );
        let Query::Complete(stale) = stale else {
            panic!("stale edit query must complete immediately");
        };
        assert_eq!(
            serde_json::from_str::<Value>(stale["content"][0]["text"].as_str().unwrap()).unwrap()
                ["code"],
            "snapshot_stale"
        );
        assert!(matches!(phase, Phase::Approved { .. }));
    }

    fn full_selection() -> Selection {
        serde_json::from_value(json!({
            "kind":"all",
            "fps":30,
            "durationFrames":60,
            "ranges":[{"startFrame":0,"endFrame":60}],
            "clips":[{"clipId":Uuid::new_v4(),"assetId":"22222222-2222-4222-8222-222222222222","track":1,"trackKind":"video","muted":false,"startFrame":0,"endFrame":60,"sourceStartFrame":0}],
            "assets":[{"assetId":"22222222-2222-4222-8222-222222222222","kind":"video","durationFrames":60,"hasAudio":true}]
        })).unwrap()
    }

    #[test]
    fn direct_export_needs_a_live_fixed_full_grant_and_the_current_project() {
        let mut grant = Grant::new(full_selection(), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let project = update::ProjectVersion {
            id: Some("project".into()),
            revision: Some("revision".into()),
        };
        let (reader, writer) = UnixStream::pair().unwrap();
        let session = Arc::new(Session {
            id: Uuid::new_v4(),
            workspace: "workspace".into(),
            project: project.clone(),
            peer: Mutex::new(Some(reader)),
            endpoint: Mutex::default(),
            deadline: Instant::now(),
            pending: Mutex::default(),
            state: Mutex::new(Phase::Approved {
                grant,
                project,
                until: Instant::now() + TTL,
                update: None,
            }),
        });
        let connections = Connections(Mutex::new(Some(session.clone())));
        let scope = json!({"sessionId":session.id,"workspaceId":"workspace","snapshotId":snapshot,
            "projectId":"project","revision":"revision","operationId":Uuid::new_v4(),"jobId":Uuid::new_v4()});
        let allowed = |value: &Value| {
            let scope: crate::mcp_export::Scope = serde_json::from_value(value.clone()).unwrap();
            connections
                .find(scope.session_id)
                .and_then(|session| session.with_export(&scope, |_| Ok(())))
                .is_ok()
        };
        for (fixed, local) in [(false, true), (true, false), (true, true)] {
            let mut pending = commands::Pending::new(fixed);
            pending.approve(local);
            *session.pending.lock().unwrap() = pending;
            assert_eq!(allowed(&scope), fixed && local);
        }
        for field in [
            "workspaceId",
            "sessionId",
            "snapshotId",
            "projectId",
            "revision",
        ] {
            let mut changed = scope.clone();
            changed[field] = json!(Uuid::new_v4());
            assert!(!allowed(&changed), "{field}");
        }
        let change = |edit, busy, ttl| {
            let mut phase = session.state.lock().unwrap();
            let Phase::Approved {
                grant,
                update,
                until,
                ..
            } = &mut *phase
            else {
                panic!()
            };
            *update = if busy {
                Some(update::UpdateKind::Edit)
            } else {
                None
            };
            grant.automation = edit;
            grant.history = true;
            *until = Instant::now() + ttl;
        };
        change(true, true, TTL);
        assert!(!allowed(&scope));
        change(false, false, TTL);
        assert!(!allowed(&scope));
        change(true, false, Duration::ZERO);
        assert!(!allowed(&scope));
        change(true, false, TTL);
        assert!(allowed(&scope));
        drop(writer);
        assert!(!allowed(&scope));
        connections.revoke(Some(session.id));
        assert!(!allowed(&scope));
    }

    #[test]
    fn approval_waits_for_the_current_handler_without_renewing_access() {
        let accepted = Instant::now();
        let deadline = accepted + Duration::from_millis(1);
        for (automation, history) in [(false, false), (true, false), (false, true), (true, true)] {
            let mut grant = Grant::new(full_selection(), String::new());
            grant.automation = automation;
            grant.history = history;
            grant.read_only = !automation && !history;
            let snapshot = grant.id;
            let mut phase = Phase::accept(grant, accepted, update::ProjectVersion::default());
            if automation || history {
                assert_eq!(
                    connection_status_at(&phase, deadline, deadline),
                    "awaiting_approval"
                );
                assert!(phase.ready(Uuid::new_v4(), deadline).is_err());
                assert!(phase.ready(snapshot, accepted + TTL).is_err());
                phase.ready(snapshot, deadline).unwrap();
            }
            assert_eq!(connection_status_at(&phase, deadline, deadline), "approved");
            assert!(phase.ready(snapshot, deadline).is_err());
            assert_eq!(
                connection_status_at(&phase, deadline, accepted + TTL),
                "unavailable"
            );
            assert!(Phase::Closed.ready(snapshot, deadline).is_err());
        }
    }

    #[test]
    fn cancellation_requires_the_current_wait_and_preserves_approved_access() {
        let session = Session {
            id: Uuid::new_v4(),
            workspace: "offline".into(),
            project: update::ProjectVersion::default(),
            deadline: Instant::now() + PENDING,
            pending: Mutex::default(),
            endpoint: Mutex::new(None),
            state: Mutex::new(Phase::Pairing(42, None)),
            peer: Mutex::new(None),
        };
        let mut waiting = Some(ActiveWait {
            id: 7,
            arguments: json!({"waitMs":30000}),
            deadline: Instant::now() + Duration::from_secs(35),
        });
        assert!(!cancel_status_wait(&session, &mut waiting, 8).unwrap());
        assert!(waiting.is_some());
        assert!(cancel_status_wait(&session, &mut waiting, 7).unwrap());
        assert!(waiting.is_none());
        assert!(matches!(*session.state.lock().unwrap(), Phase::Closed));

        let selection = full_selection();
        let approved = Session {
            state: Mutex::new(Phase::Approved {
                grant: Grant::new(selection, "2026-12-17T00:00:00Z".into()),
                until: Instant::now() + TTL,
                project: update::ProjectVersion::default(),
                update: None,
            }),
            ..session
        };
        let mut approved_wait = Some(ActiveWait {
            id: 9,
            arguments: json!({"waitMs":30000}),
            deadline: Instant::now() + Duration::from_secs(35),
        });
        assert!(cancel_status_wait(&approved, &mut approved_wait, 9).unwrap());
        assert!(matches!(
            *approved.state.lock().unwrap(),
            Phase::Approved { .. }
        ));
    }

    #[test]
    fn approval_uses_the_same_monotonic_deadline_it_reports() {
        let now = Instant::now();
        let deadline = now + Duration::from_secs(1);
        let before = deadline - Duration::from_nanos(1);
        let pairing = Phase::Pairing(42, None);
        assert_eq!(
            connection_status_at(&pairing, deadline, before),
            "awaiting_approval"
        );
        assert_eq!(
            connection_status_at(&pairing, deadline, deadline),
            "unavailable"
        );
        assert_eq!(approval_error(&pairing, deadline, before, 42, true), None);
        assert_eq!(
            approval_error(&pairing, deadline, deadline, 42, true),
            Some(PAIRING_EXPIRED)
        );
        assert_eq!(
            approval_error(&pairing, deadline, deadline, 42, false),
            Some(PAIRING_EXPIRED)
        );
        assert_eq!(
            approval_error(&pairing, deadline, before, 43, true),
            Some(INVALID)
        );
        assert_eq!(
            approval_error(&pairing, deadline, before, 42, false),
            Some(INVALID)
        );
        assert_eq!(
            approval_error(&Phase::Closed, deadline, before, 42, true),
            Some(INVALID)
        );
        assert_eq!(
            approval_error(&Phase::Closed, deadline, deadline, 42, true),
            Some(PAIRING_EXPIRED)
        );
    }

    #[test]
    fn local_agent_approval_keeps_the_connection_for_a_full_day() {
        let accepted = Instant::now();
        let mut grant = Grant::new(full_selection(), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let phase = Phase::accept_with_ttl(
            grant,
            accepted,
            update::ProjectVersion::default(),
            LOCAL_AGENT_TTL,
        );
        assert_eq!(
            connection_status_at(&phase, accepted + PENDING, accepted + TTL),
            "awaiting_approval"
        );
        assert!(matches!(&phase, Phase::Preparing { .. }));
        let mut approved = phase;
        approved.ready(snapshot, accepted).unwrap();
        assert_eq!(
            connection_status_at(&approved, accepted + PENDING, accepted + TTL),
            "approved"
        );
        assert_eq!(
            connection_status_at(&approved, accepted + PENDING, accepted + LOCAL_AGENT_TTL,),
            "unavailable"
        );
    }
}
