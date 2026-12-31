//! Windows 本机 MCP 桌面桥。安装权限和选区由编辑窗口绑定，命令始终属于发出时的会话。
#[path = "mcp/branding.rs"]
mod branding;
#[path = "mcp/desktop_grant.rs"]
mod desktop_grant;
mod export_peer;
pub(crate) use export_peer::ExportPeer;

use crate::{install_settings, mcp_export, storage::StorageState};
use desktop_grant::{
    is_edit, status_result, tool_result, tools, tools_offset, tools_page, Grant, Selection, DENIED,
    INVALID, MAX_BYTES, MAX_ID_BYTES,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    os::windows::io::{FromRawHandle, RawHandle},
    sync::{mpsc, Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{
    webview::cookie::time::{format_description::well_known::Rfc3339, OffsetDateTime},
    Emitter, Manager,
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{
        CreateFileW, FILE_GENERIC_READ, FILE_GENERIC_WRITE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    },
    System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    },
};

const PIPE_PREFIX: &str = r"\\.\pipe\LycheeCut-MCP-";
const BUILD: &str = env!("CARGO_PKG_VERSION");
const LOCAL_AGENT_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const REPLY_TIMEOUT: Duration = Duration::from_secs(35);
const EXPIRED: &str = "Windows MCP 编辑授权已失效，请重新核对当前工程。";
const DISCONNECTED: &str = "Windows MCP 后台任务未连接。";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Permissions {
    edit: bool,
    history: bool,
    script: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    token: Uuid,
    session_id: Uuid,
    snapshot_id: Uuid,
    workspace_id: String,
    project_id: Option<String>,
    revision: Option<String>,
    permissions: Permissions,
    expires: SystemTime,
}

impl Scope {
    fn live(&self) -> bool {
        self.expires
            .duration_since(SystemTime::now())
            .is_ok_and(|remaining| !remaining.is_zero() && remaining <= LOCAL_AGENT_TTL)
    }

    fn same_session(&self, previous: &Self) -> bool {
        self.session_id == previous.session_id
            && self.workspace_id == previous.workspace_id
            && self.project_id == previous.project_id
            && self.permissions == previous.permissions
    }

    fn same_grant(&self, previous: &Self) -> bool {
        self.token == previous.token
            && self.same_session(previous)
            && self.expires == previous.expires
    }

    fn permits_edit(&self, workspace: &str, session: Uuid, snapshot: Uuid) -> bool {
        self.live()
            && self.permissions.edit
            && self.workspace_id == workspace
            && self.session_id == session
            && self.snapshot_id == snapshot
    }

    fn grant(&self, selection: Selection) -> Option<Grant> {
        if !self.live()
            || self.token.is_nil()
            || self.session_id.is_nil()
            || self.snapshot_id.is_nil()
            || self.workspace_id.is_empty()
            || self.project_id.is_some() != self.revision.is_some()
            || !selection.valid()
            || !selection.is_full()
        {
            return None;
        }
        let expires = OffsetDateTime::from(self.expires).format(&Rfc3339).ok()?;
        let mut grant = Grant::new(selection, expires);
        grant.id = self.snapshot_id;
        // 安装器的“读取和写入工程”开关控制工程数据；仅历史授权不能顺带读取选区。
        grant.read_only = false;
        grant.automation = self.permissions.edit;
        grant.script = grant.automation && self.permissions.script;
        grant.history = self.permissions.history;
        Some(grant)
    }
}

struct EditorControl {
    connection: Uuid,
    writer: File,
    scope: Scope,
    exports: mcp_export::Requests,
}

impl EditorControl {
    fn observe_export(&mut self, call: Uuid, request: &Value, client: Option<Value>) -> bool {
        if !self.scope.permissions.edit
            || request["arguments"]["snapshotId"]
                .as_str()
                .and_then(|value| Uuid::parse_str(value).ok())
                != Some(self.scope.snapshot_id)
        {
            return false;
        }
        let Some(peer) = client
            .and_then(|value| serde_json::from_value(value).ok())
            .and_then(|pid| export_peer::authenticated(&self.writer, pid))
        else {
            return false;
        };
        if mcp_export::observe(
            Some(&mut self.exports),
            call,
            request,
            Instant::now() + REPLY_TIMEOUT,
        )
        .is_err()
        {
            return false;
        }
        self.exports.bind_peer(call, peer);
        true
    }
}

fn editor_control() -> &'static Mutex<Option<EditorControl>> {
    static CONTROL: OnceLock<Mutex<Option<EditorControl>>> = OnceLock::new();
    CONTROL.get_or_init(|| Mutex::new(None))
}

pub(crate) fn with_export<T>(
    _app: &tauri::AppHandle,
    export: &mcp_export::Scope,
    action: impl FnOnce(&mut mcp_export::Requests) -> Result<T, String>,
) -> Result<T, String> {
    let mut current = editor_control().lock().map_err(|_| EXPIRED)?;
    let entry = current.as_mut().ok_or(EXPIRED)?;
    let scope = &entry.scope;
    if !scope.permits_edit(&export.workspace_id, export.session_id, export.snapshot_id)
        || scope.project_id != export.project_id
        || scope.revision != export.revision
    {
        return Err(EXPIRED.into());
    }
    action(&mut entry.exports)
}

fn with_media_scope(
    workspace: &str,
    session_id: Uuid,
    snapshot_id: Uuid,
    check: impl FnOnce(&Scope) -> bool,
) -> Result<(), String> {
    let current = editor_control().lock().map_err(|_| EXPIRED)?;
    let scope = &current.as_ref().ok_or(EXPIRED)?.scope;
    if scope.permits_edit(workspace, session_id, snapshot_id) && check(scope) {
        Ok(())
    } else {
        Err(EXPIRED.into())
    }
}

pub(crate) fn check_media_selection(
    workspace: &str,
    session_id: Uuid,
    snapshot_id: Uuid,
) -> Result<(), String> {
    with_media_scope(workspace, session_id, snapshot_id, |_| true)
}

pub(crate) fn check_scope(
    session_id: Uuid,
    snapshot_id: Uuid,
    workspace: &str,
    project_id: Option<&str>,
    revision: Option<&str>,
) -> Result<(), String> {
    with_media_scope(workspace, session_id, snapshot_id, |scope| {
        scope.project_id.as_deref() == project_id && scope.revision.as_deref() == revision
    })
}

struct Binding {
    scope: Scope,
    grant: Grant,
    writer: Arc<Mutex<File>>,
    pending: HashMap<Uuid, mpsc::SyncSender<Value>>,
}

type SharedBinding = Arc<Mutex<Option<Binding>>>;

fn pipe_name(identifier: &str, channel: &str) -> Vec<u16> {
    let mut digest = Sha256::new();
    digest.update(identifier.as_bytes());
    digest.update([0]);
    digest.update(channel.as_bytes());
    digest.update([0]);
    digest.update(BUILD.as_bytes());
    digest.update([0]);
    digest.update(
        std::env::current_exe()
            .ok()
            .and_then(|p| p.canonicalize().ok())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    format!("{PIPE_PREFIX}{:x}", digest.finalize())
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect()
}
fn file_from_handle(handle: RawHandle) -> io::Result<File> {
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the named pipe handle is owned by this process and transferred once.
    Ok(unsafe { File::from_raw_handle(handle) })
}
fn pipe_server(identifier: &str, channel: &str) -> io::Result<File> {
    let name = pipe_name(identifier, channel);
    // SAFETY: all pointers reference stable buffers for the duration of the call.
    let handle = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            if channel == "agent" { 32 } else { 1 },
            64 * 1024,
            64 * 1024,
            0,
            std::ptr::null(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    file_from_handle(handle)
}
fn accept(server: File) -> io::Result<File> {
    use std::os::windows::io::AsRawHandle;
    // SAFETY: server 在同步等待期间独占管道句柄。
    let connected = unsafe { ConnectNamedPipe(server.as_raw_handle(), std::ptr::null_mut()) };
    if connected == 0 && unsafe { GetLastError() } != ERROR_PIPE_CONNECTED {
        return Err(io::Error::last_os_error());
    }
    Ok(server)
}
fn connect(identifier: &str, channel: &str) -> io::Result<File> {
    let name = pipe_name(identifier, channel);
    // SAFETY: the pipe name is NUL terminated and all other handles are null.
    let handle = unsafe {
        CreateFileW(
            name.as_ptr(),
            FILE_GENERIC_READ | FILE_GENERIC_WRITE,
            0,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        )
    };
    file_from_handle(handle)
}
#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ControlFrame {
    Bind {
        scope: Scope,
        selection: Selection,
    },
    Reply {
        token: Uuid,
        call_id: Uuid,
        result: Value,
    },
    Unbind,
}

fn send(stream: &mut impl Write, frame: &impl Serialize) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(frame)?;
    bytes.push(b'\n');
    stream.write_all(&bytes)
}

fn missing_reply(name: &str) -> Value {
    let read_only = tools()
        .iter()
        .any(|tool| tool["name"] == name && tool["annotations"]["readOnlyHint"] == true);
    tool_result(Err(if read_only && name != "verify_export" {
        "not_ready"
    } else {
        "operation_unconfirmed"
    }))
}

fn editor_result(name: &str, mut result: Value, grant: &Grant) -> Value {
    if !grant.allows(name) {
        return tool_result(Err(DENIED));
    }
    if let Some(code) = result.get("code") {
        return tool_result(Err(code.as_str().unwrap_or(DENIED)));
    }
    let Some(fields) = result.as_object_mut() else {
        return tool_result(Err(INVALID));
    };
    if name == "get_operation_receipt" || fields.get("historical") == Some(&Value::Bool(true)) {
        if !grant.history || fields.get("historical") != Some(&Value::Bool(true)) {
            return tool_result(Err(DENIED));
        }
        fields.retain(|key, _| {
            matches!(
                key.as_str(),
                "operationId" | "name" | "status" | "historical"
            )
        });
    }
    if !grant.script && name == "read_word_timings" {
        fields.retain(|key, _| matches!(key.as_str(), "status" | "items" | "total" | "nextOffset"));
        let Some(rows) = fields.get_mut("items").and_then(Value::as_array_mut) else {
            return tool_result(Err(INVALID));
        };
        for row in rows {
            let Some(fields) = row.as_object_mut() else {
                return tool_result(Err(INVALID));
            };
            fields.retain(|field, _| {
                matches!(
                    field.as_str(),
                    "wordId" | "startFrame" | "endFrame" | "level"
                )
            });
        }
    }
    tool_result(Ok(result))
}

fn call_result(name: &str, args: &Value, binding: &SharedBinding, client: &File) -> Value {
    let call_id = Uuid::new_v4();
    let (sender, receiver) = mpsc::sync_channel(1);
    let (writer, scope) = {
        let Ok(mut state) = binding.lock() else {
            return tool_result(Err(DENIED));
        };
        let Some(current) = state.as_mut().filter(|entry| entry.scope.live()) else {
            return if name == "get_connection_status" {
                tool_result(status_result(args, "unavailable"))
            } else {
                tool_result(Err(DENIED))
            };
        };
        if !is_edit(name) {
            return tool_result(current.grant.call(name, args));
        }
        if let Err(code) = current.grant.check_snapshot(name, args) {
            return tool_result(Err(code));
        }
        current.pending.insert(call_id, sender);
        (Arc::clone(&current.writer), current.scope.clone())
    };

    // 不持有绑定锁等待编辑器，否则刷新快照和投递回执会相互阻塞。
    let mut frame = json!({"kind":"command","callId":call_id,"token":scope.token,
        "sessionId":scope.session_id,"snapshotId":scope.snapshot_id,
        "request":{"name":name,"arguments":args}});
    if name == "request_export" && args.get("outputPath").is_some() {
        frame["exportClient"] = json!(export_peer::client_id(client));
    }
    let sent = writer
        .lock()
        .is_ok_and(|mut stream| send(&mut *stream, &frame).is_ok());
    drop(writer);
    let result = if sent {
        receiver.recv_timeout(REPLY_TIMEOUT).ok()
    } else {
        None
    };
    let Ok(mut state) = binding.lock() else {
        return missing_reply(name);
    };
    let Some(current) = state
        .as_mut()
        .filter(|entry| entry.scope.same_grant(&scope))
    else {
        return missing_reply(name);
    };
    current.pending.remove(&call_id);
    if !sent {
        *state = None;
        return missing_reply(name);
    }
    // 超时与投递可能同时到达。锁内再取一次，既不遗留 sender，也不漏掉已送达的回执。
    match result.or_else(|| receiver.try_recv().ok()) {
        Some(reply) if current.scope.live() => editor_result(name, reply, &current.grant),
        _ => missing_reply(name),
    }
}

fn receive_control(
    current: &mut Option<Binding>,
    frame: ControlFrame,
    writer: &Arc<Mutex<File>>,
) -> bool {
    match frame {
        ControlFrame::Unbind => {
            *current = None;
            return false;
        }
        ControlFrame::Bind { scope, selection } => {
            let Some(grant) = scope.grant(selection) else {
                *current = None;
                return false;
            };
            // 同一授权内的写操作可以先更新快照再回执。换代时旧等待者立即收到断开结果。
            let pending = current
                .as_mut()
                .filter(|old| scope.same_grant(&old.scope))
                .map(|old| std::mem::take(&mut old.pending))
                .unwrap_or_default();
            *current = Some(Binding {
                scope,
                grant,
                writer: Arc::clone(writer),
                pending,
            });
        }
        ControlFrame::Reply {
            token,
            call_id,
            result,
        } => {
            if let Some(sender) = current
                .as_mut()
                .filter(|entry| entry.scope.token == token)
                .and_then(|entry| entry.pending.remove(&call_id))
            {
                let _ = sender.send(result);
            }
        }
    }
    true
}

fn serve_control(stream: File, binding: SharedBinding) {
    let Ok(reader) = stream.try_clone() else {
        return;
    };
    let writer = Arc::new(Mutex::new(stream));
    for line in BufReader::new(reader).lines() {
        let Ok(line) = line else { break };
        let Ok(frame) = serde_json::from_str::<ControlFrame>(&line) else {
            break;
        };
        let Ok(mut current) = binding.lock() else {
            break;
        };
        if !receive_control(&mut current, frame, &writer) {
            break;
        }
    }
    if let Ok(mut current) = binding.lock() {
        *current = None;
    }
}

fn serve_agent(mut stream: File, binding: SharedBinding) {
    let Ok(reader) = stream.try_clone() else {
        return;
    };
    serve_requests(&reader, &mut stream, |name, arguments| {
        call_result(name, arguments, &binding, &reader)
    });
}
fn serve_requests(
    reader: impl Read,
    mut stream: impl Write,
    mut call: impl FnMut(&str, &Value) -> Value,
) {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::new();
    let mut initialized = false;
    let mut ready = false;
    loop {
        line.clear();
        let Ok(bytes) = reader
            .by_ref()
            .take(MAX_BYTES as u64 + 1)
            .read_until(b'\n', &mut line)
        else {
            break;
        };
        if bytes == 0 || bytes > MAX_BYTES {
            break;
        }
        let Ok(request) = serde_json::from_slice::<Value>(&line) else {
            if send(
                &mut stream,
                &json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            )
            .is_err()
            {
                break;
            }
            continue;
        };
        let method = request["method"].as_str().unwrap_or("");
        let Some(id) = request.get("id") else {
            if request["jsonrpc"] == "2.0" && method == "notifications/initialized" && initialized {
                ready = true;
            }
            continue;
        };
        let params = &request["params"];
        let error = |code: i32, message: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
        let success = |value: Value| json!({"jsonrpc":"2.0","id":id,"result":value});
        let mut response = match method {
            _ if request["jsonrpc"] != "2.0"
                || !(id.is_i64() || id.as_str().is_some_and(|s| s.len() <= MAX_ID_BYTES)) =>
            {
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid request"}})
            }
            "initialize" if !initialized => {
                if params["clientInfo"]["name"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > 256)
                    || !params["clientInfo"]["version"].is_string()
                    || !params["capabilities"].is_object()
                    || !params["protocolVersion"].is_string()
                {
                    error(-32602, "Invalid initialization")
                } else {
                    initialized = true;
                    success(
                        json!({"protocolVersion":desktop_grant::negotiated_version(&params["protocolVersion"]),"capabilities":{"tools":{"listChanged":false}},
                        "serverInfo":branding::server_info(branding::server_name())}),
                    )
                }
            }
            "ping" => success(json!({})),
            _ if !ready => error(-32600, "Not initialized"),
            "tools/list" => match tools_offset(params, tools().len()) {
                Err(message) => error(-32602, message),
                Ok(offset) => match tools_page(tools(), offset) {
                    Some(page) => success(page),
                    None => error(-32603, "Tool definition exceeds message limit"),
                },
            },
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or("");
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                if !tools().iter().any(|tool| tool["name"] == name) {
                    error(-32602, "Unknown tool")
                } else if !arguments.is_object() {
                    error(-32602, "Invalid arguments")
                } else {
                    let mut result = if crate::agent_connections::allowed(name) {
                        call(name, &arguments)
                    } else if name == "get_connection_status" {
                        tool_result(status_result(&arguments, "unavailable"))
                    } else {
                        tool_result(Err(DENIED))
                    };
                    if !crate::agent_connections::live() {
                        break;
                    }
                    crate::agent_connections::scope_result(&mut result);
                    success(result)
                }
            }
            _ => error(-32601, "Method not found"),
        };
        if response.to_string().len() + 1 > MAX_BYTES {
            response = success(tool_result(Err("result_too_large")));
        }
        if send(&mut stream, &response).is_err() {
            break;
        }
    }
}

fn close_control(control: &mut Option<EditorControl>) {
    if let Some(mut entry) = control.take() {
        let _ = send(&mut entry.writer, &ControlFrame::Unbind);
    }
}

fn read_commands(app: tauri::AppHandle, reader: File, connection: Uuid) {
    for line in BufReader::new(reader).lines() {
        let Ok(line) = line else { break };
        let Ok(mut frame) = serde_json::from_str::<Value>(&line) else {
            break;
        };
        if frame["kind"] != "command" {
            break;
        }
        let Ok(call_id) = serde_json::from_value::<Uuid>(frame["callId"].clone()) else {
            break;
        };
        let Ok(mut current) = editor_control().lock() else {
            break;
        };
        let Some(entry) = current
            .as_mut()
            .filter(|entry| entry.connection == connection)
        else {
            return;
        };
        let scope = &entry.scope;
        if frame["token"] != json!(scope.token) {
            continue;
        }
        if !scope.live() {
            break;
        }
        let stale = frame["snapshotId"] != json!(scope.snapshot_id)
            || frame["sessionId"] != json!(scope.session_id);
        // 管道代次仅在原生层使用。前端按外层会话和快照核对，历史查询的参数仍只有 operationId。
        let Some(object) = frame.as_object_mut() else {
            break;
        };
        object.remove("token");
        let client = object.remove("exportClient");
        let error = if stale {
            "snapshot_stale"
        } else if frame["request"]["name"] == "request_export"
            && frame["request"]["arguments"].get("outputPath").is_some()
            && !entry.observe_export(call_id, &frame["request"], client)
        {
            DENIED
        } else if app.emit_to("main", "mcp-windows-command", frame).is_err() {
            entry.exports.discard(call_id);
            "not_ready"
        } else {
            continue;
        };
        if send(
            &mut entry.writer,
            &ControlFrame::Reply {
                token: entry.scope.token,
                call_id,
                result: json!({"code":error}),
            },
        )
        .is_err()
        {
            break;
        }
    }
    // 老管道读线程退出不能撤销后来连接的工程。
    if let Ok(mut current) = editor_control().lock() {
        if current
            .as_ref()
            .is_some_and(|entry| entry.connection == connection)
        {
            close_control(&mut current);
        }
    }
}

#[tauri::command]
pub fn mcp_config(window: tauri::WebviewWindow) -> Result<Value, String> {
    if window.label() != "main"
        || !install_settings::get_install_preferences(window.app_handle().clone())?.mcp_enabled
    {
        return Err(DENIED.into());
    }
    branding::desktop_config("--pair")
}

#[tauri::command]
pub fn bind_mcp_windows(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    workspace_id: String,
    project_id: Option<String>,
    revision: Option<String>,
    snapshot_id: Uuid,
    selection: Selection,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅允许主编辑窗口绑定 MCP。".into());
    }
    let prefs = match install_settings::get_install_preferences(app.clone()) {
        Ok(prefs) if prefs.mcp_enabled => prefs,
        _ => {
            disconnect_editor();
            return Err("请先在本机启用 MCP 连接。".into());
        }
    };
    app.state::<StorageState>()
        .lock()?
        .require_session(&workspace_id)?;
    if session_id.is_nil()
        || snapshot_id.is_nil()
        || project_id.is_some() != revision.is_some()
        || !selection.valid()
        || !selection.is_full()
    {
        return Err("请重新核对 MCP 会话和工程选区。".into());
    }

    let mut current = editor_control().lock().map_err(|_| DISCONNECTED)?;
    let mut scope = Scope {
        token: Uuid::new_v4(),
        session_id,
        snapshot_id,
        workspace_id,
        project_id,
        revision,
        permissions: Permissions {
            edit: prefs.mcp_edit,
            history: prefs.mcp_history,
            script: prefs.mcp_edit && prefs.mcp_script,
        },
        expires: SystemTime::now() + LOCAL_AGENT_TTL,
    };
    if let Some(entry) = current.as_mut() {
        if scope.same_session(&entry.scope) && entry.scope.live() {
            scope.token = entry.scope.token;
            scope.expires = entry.scope.expires;
        }
        let frame = ControlFrame::Bind {
            scope: scope.clone(),
            selection,
        };
        if send(&mut entry.writer, &frame).is_err() {
            *current = None;
            return Err(DISCONNECTED.into());
        }
        if !scope.same_grant(&entry.scope) || scope.snapshot_id != entry.scope.snapshot_id {
            entry.exports = mcp_export::Requests::default();
        }
        entry.scope = scope;
        return Ok(());
    }

    let mut writer = connect(&app.config().identifier, "control").map_err(|_| DISCONNECTED)?;
    let reader = writer.try_clone().map_err(|_| DISCONNECTED)?;
    let connection = Uuid::new_v4();
    send(
        &mut writer,
        &ControlFrame::Bind {
            scope: scope.clone(),
            selection,
        },
    )
    .map_err(|_| DISCONNECTED)?;
    *current = Some(EditorControl {
        connection,
        writer,
        scope,
        exports: mcp_export::Requests::default(),
    });
    thread::spawn(move || read_commands(app, reader, connection));
    Ok(())
}

#[tauri::command]
pub fn unbind_mcp_windows(window: tauri::WebviewWindow, session_id: Uuid) -> Result<(), String> {
    if window.label() != "main" {
        return Err(EXPIRED.into());
    }
    let mut current = editor_control().lock().map_err(|_| DISCONNECTED)?;
    if current
        .as_ref()
        .is_some_and(|entry| entry.scope.session_id == session_id)
    {
        close_control(&mut current);
    }
    Ok(())
}

pub(crate) fn disconnect_editor() {
    if let Ok(mut current) = editor_control().lock() {
        close_control(&mut current);
    }
}

#[tauri::command]
pub fn reply_mcp_windows(
    window: tauri::WebviewWindow,
    call_id: Uuid,
    result: Value,
) -> Result<(), String> {
    if window.label() != "main" || !result.is_object() {
        return Err("Windows MCP 回执无效。".into());
    }
    let mut current = editor_control().lock().map_err(|_| DISCONNECTED)?;
    let entry = current
        .as_mut()
        .filter(|entry| entry.scope.live())
        .ok_or(EXPIRED)?;
    let accepted = mcp_export::accepted_job(&result);
    let reply = ControlFrame::Reply {
        token: entry.scope.token,
        call_id,
        result,
    };
    if send(&mut entry.writer, &reply).is_err() {
        *current = None;
        return Err(DISCONNECTED.into());
    }
    entry.exports.confirm(call_id, accepted, Instant::now());
    Ok(())
}

pub fn run_daemon(identifier: &str) {
    // 计划任务已占用唯一的 control 管道时，桌面进程只复用现有服务。
    let Ok(first) = pipe_server(identifier, "control") else {
        return;
    };
    let binding = Arc::new(Mutex::new(None));
    let control_binding = Arc::clone(&binding);
    let control_identifier = identifier.to_owned();
    thread::spawn(move || {
        let mut server = first;
        loop {
            if let Ok(stream) = accept(server) {
                serve_control(stream, Arc::clone(&control_binding));
            }
            let Ok(next) = pipe_server(&control_identifier, "control") else {
                break;
            };
            server = next;
        }
    });
    while let Ok(stream) = pipe_server(identifier, "agent").and_then(accept) {
        let shared = Arc::clone(&binding);
        thread::spawn(move || serve_agent(stream, shared));
    }
}

// 注册入口由本机进程完成握手和分页。仅在已授权客户端请求连接状态时寻找桌面。
fn exchange(pipe: &mut BufReader<File>, method: &str, params: Value) -> io::Result<Value> {
    send(
        pipe.get_mut(),
        &json!({"jsonrpc":"2.0","method":method,"id":1,"params":params}),
    )?;
    let mut bytes = Vec::new();
    pipe.by_ref()
        .take(MAX_BYTES as u64 + 1)
        .read_until(b'\n', &mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut response: Value = serde_json::from_slice(&bytes)?;
    if response["id"] != 1 || !response["result"].is_object() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(response["result"].take())
}
fn managed_pipe(identifier: &str) -> io::Result<BufReader<File>> {
    let mut stream = BufReader::new(connect(identifier, "agent")?);
    exchange(
        &mut stream,
        "initialize",
        json!({"protocolVersion":desktop_grant::VERSION,"capabilities":{},"clientInfo":{"name":"LycheeCut","version":BUILD}}),
    )?;
    send(
        stream.get_mut(),
        &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )?;
    Ok(stream)
}
fn managed_stdio(identifier: &str) {
    use crate::agent_connections::{start, Route};
    if !matches!(
        start(identifier),
        Ok(Route::Desktop { .. } | Route::Pending)
    ) {
        return;
    }
    let mut pipe = None;
    serve_requests(
        io::stdin().lock(),
        io::stdout().lock(),
        |name, arguments| {
            if pipe.is_none() && name == "get_connection_status" {
                pipe = managed_pipe(identifier).ok();
            }
            if let Some(stream) = pipe.as_mut() {
                match exchange(
                    stream,
                    "tools/call",
                    json!({"name":name,"arguments":arguments}),
                ) {
                    Ok(result) => return result,
                    Err(_) => {
                        pipe = None;
                        return missing_reply(name);
                    }
                }
            }
            if name == "get_connection_status" {
                tool_result(status_result(arguments, "unavailable"))
            } else {
                tool_result(Err(DENIED))
            }
        },
    );
}
fn desktop_mode(mut arguments: impl Iterator<Item = std::ffi::OsString>) -> bool {
    arguments.next().is_none_or(|mode| mode == "--pair") && arguments.next().is_none()
}

pub fn run_stdio(identifier: &str) {
    if std::env::args_os()
        .skip(2)
        .eq([std::ffi::OsString::from("--agent")])
    {
        return managed_stdio(identifier);
    }
    if std::env::var_os("LYCHEECUT_AGENT_KEY").is_some() {
        return;
    }
    if !desktop_mode(std::env::args_os().skip(2)) {
        eprintln!("Windows 仅支持桌面 MCP 连接（--stdio --pair），不支持 --headless 或其他模式。");
        std::process::exit(2);
    }
    let Ok(mut pipe) = connect(identifier, "agent") else {
        return;
    };
    let mut to_pipe = pipe.try_clone().ok();
    let writer = thread::spawn(move || {
        if let Some(mut to_pipe) = to_pipe.take() {
            let _ = io::copy(&mut io::stdin().lock(), &mut to_pipe);
        }
    });
    let _ = io::copy(&mut pipe, &mut io::stdout().lock());
    let _ = writer.join();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope() -> Scope {
        Scope {
            token: Uuid::new_v4(),
            session_id: Uuid::new_v4(),
            snapshot_id: Uuid::new_v4(),
            workspace_id: "workspace".into(),
            project_id: Some("project".into()),
            revision: Some("revision".into()),
            permissions: Permissions {
                edit: true,
                history: false,
                script: false,
            },
            expires: SystemTime::now() + LOCAL_AGENT_TTL,
        }
    }

    fn selection() -> Selection {
        let asset = Uuid::new_v4();
        serde_json::from_value(json!({
            "kind":"all","fps":30,"durationFrames":150,"ranges":[{"startFrame":0,"endFrame":150}],
            "assets":[{"assetId":asset,"kind":"audio","durationFrames":180,"hasAudio":true}],
            "clips":[{"clipId":Uuid::new_v4(),"assetId":asset,"track":1,"trackKind":"audio",
              "muted":false,"startFrame":60,"endFrame":150,"sourceStartFrame":9}]
        }))
        .unwrap()
    }

    #[test]
    fn windows_mode_never_falls_back_from_headless() {
        let accepts = |args: &[&str]| desktop_mode(args.iter().map(std::ffi::OsString::from));
        assert!(accepts(&[]) && accepts(&["--pair"]));
        assert!(!accepts(&["--headless"]));
        assert!(!accepts(&["--pair", "--headless"]));
        assert!(!accepts(&["other"]));
    }

    #[test]
    fn refresh_keeps_reply_generation_but_revokes_old_write_scope() {
        let old = scope();
        let mut current = old.clone();
        current.snapshot_id = Uuid::new_v4();
        current.revision = Some("next".into());
        assert!(current.same_grant(&old));
        assert!(current.permits_edit("workspace", old.session_id, current.snapshot_id));
        assert!(!current.permits_edit("workspace", old.session_id, old.snapshot_id));
        assert!(!current.permits_edit("other", old.session_id, current.snapshot_id));
        assert!(!current.permits_edit("workspace", Uuid::new_v4(), current.snapshot_id));
        current.permissions.edit = false;
        assert!(!current.same_grant(&old));
        assert!(!current.permits_edit("workspace", old.session_id, current.snapshot_id));
        let mut expired = old.clone();
        expired.expires = SystemTime::UNIX_EPOCH;
        assert!(!expired.permits_edit("workspace", old.session_id, old.snapshot_id));
        assert!(expired.grant(selection()).is_none());
        let mut other = old.clone();
        other.token = Uuid::new_v4();
        assert!(!other.same_grant(&old));
        other = old.clone();
        other.project_id = Some("other".into());
        assert!(!other.same_grant(&old));
    }

    #[test]
    fn bound_selection_and_script_redaction_use_native_policy() {
        let scope = scope();
        let encoded = serde_json::to_vec(&ControlFrame::Bind {
            scope: scope.clone(),
            selection: selection(),
        })
        .unwrap();
        let ControlFrame::Bind {
            scope: received,
            selection,
        } = serde_json::from_slice(&encoded).unwrap()
        else {
            unreachable!()
        };
        assert!(received.same_grant(&scope));
        let mut grant = received.grant(selection).unwrap();
        let context = grant.call("get_edit_context", &json!({})).unwrap();
        assert_eq!(context["snapshotId"], json!(scope.snapshot_id));
        assert_eq!(context["durationFrames"], 150);
        let args = json!({"snapshotId":scope.snapshot_id,"startFrame":90,"endFrame":105});
        let page = grant.call("read_timeline", &args).unwrap();
        assert_eq!(page["items"][0]["sourceStartFrame"], 39);
        assert_eq!(
            grant.call("list_assets", &args).unwrap()["items"][0]["kind"],
            "audio"
        );
        assert!(grant.allows("get_project_status"));
        assert!(!grant.allows("read_script"));
        assert!(!grant.allows("get_operation_receipt"));
        let data = json!({"status":"succeeded","total":1,"nextOffset":null,"items":[{
            "wordId":"w1","text":"不可公开","protected":"negation","captionId":"s1","startFrame":0,"endFrame":10,"level":"token"
        }]});
        let reply = editor_result("read_word_timings", data, &grant);
        assert_eq!(
            reply["structuredContent"]["items"][0],
            json!({"wordId":"w1","startFrame":0,"endFrame":10,"level":"token"})
        );
        assert!(!reply.to_string().contains("不可公开"));
    }

    #[test]
    fn refresh_preserves_pending_reply_but_new_grant_cannot_complete_it() {
        // 只持有当前测试程序的只读句柄。控制帧和回执都在内存中传递，不连接管道。
        let writer = Arc::new(Mutex::new(
            File::open(std::env::current_exe().unwrap()).unwrap(),
        ));
        let mut current = None;
        let mut scope = scope();
        let bind = |scope: &Scope| ControlFrame::Bind {
            scope: scope.clone(),
            selection: selection(),
        };
        assert!(receive_control(&mut current, bind(&scope), &writer));
        let call = Uuid::new_v4();
        let (sender, receiver) = mpsc::sync_channel(1);
        current.as_mut().unwrap().pending.insert(call, sender);
        scope.snapshot_id = Uuid::new_v4();
        assert!(receive_control(&mut current, bind(&scope), &writer));
        let reply = |token| ControlFrame::Reply {
            token,
            call_id: call,
            result: json!({"status":"succeeded"}),
        };
        assert!(receive_control(
            &mut current,
            reply(Uuid::new_v4()),
            &writer
        ));
        assert!(matches!(
            receiver.try_recv(),
            Err(mpsc::TryRecvError::Empty)
        ));
        assert!(receive_control(&mut current, reply(scope.token), &writer));
        assert_eq!(receiver.try_recv().unwrap()["status"], "succeeded");
        let (sender, cancelled) = mpsc::sync_channel(1);
        current.as_mut().unwrap().pending.insert(call, sender);
        scope.token = Uuid::new_v4();
        scope.permissions.edit = false;
        assert!(receive_control(&mut current, bind(&scope), &writer));
        assert!(matches!(
            cancelled.try_recv(),
            Err(mpsc::TryRecvError::Disconnected)
        ));
        assert!(current.as_ref().unwrap().pending.is_empty());
        assert!(!receive_control(
            &mut current,
            ControlFrame::Unbind,
            &writer
        ));
        assert!(current.is_none());
    }

    #[test]
    fn history_alone_cannot_read_or_edit_the_current_project() {
        let mut current = scope();
        current.permissions = Permissions {
            edit: false,
            script: true,
            history: true,
        };
        let mut grant = current.grant(selection()).unwrap();
        let capabilities = grant.call("get_capabilities", &json!({})).unwrap();
        let actions = capabilities["actions"].as_array().unwrap();
        assert_eq!(actions.len(), 3);
        assert!(grant.allows("get_operation_receipt"));
        for action in [
            "get_project_status",
            "get_edit_context",
            "read_script",
            "request_save_project",
            "list_assets",
            "read_timeline",
        ] {
            assert!(!grant.allows(action), "{action}");
        }
        let row = json!({"operationId":Uuid::new_v4(),"name":"request_save_project","historical":true,"status":"succeeded","text":"私有字段"});
        assert!(!editor_result("get_operation_receipt", row, &grant)
            .to_string()
            .contains("私有字段"));
    }
}
