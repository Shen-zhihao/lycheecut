use super::Grant;
use crate::{
    mcp::{pairing, peer, transport, Endpoint},
    project, storage, workspace_windows,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    os::{
        fd::AsRawFd,
        unix::net::{UnixListener, UnixStream},
    },
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

const DENIED: &str = "permission_denied";
const BUSY: &str = "not_ready";
const UNKNOWN: &str = "operation_unconfirmed";
const WAIT: Duration = Duration::from_secs(25);

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub operation_id: Uuid,
    pub project_id: Uuid,
    pub revision: String,
    pub generation: Uuid,
}

impl Request {
    pub fn verify(
        &self,
        grant: &Grant,
        config: &storage::StorageConfig,
        owner: &str,
    ) -> Result<(), &'static str> {
        if !grant.desktop
            || !grant.edit
            || self.generation != grant.generation
            || !grant.matches(owner, config)
            || self.operation_id.is_nil()
        {
            return Err(DENIED);
        }
        project::check_desktop_target(config, owner, &self.project_id.to_string(), &self.revision)
    }
}

fn namespace(identifier: &str) -> String {
    format!("{identifier}.desktop-handoff")
}

fn connect(key: &str) -> io::Result<UnixStream> {
    let (path, pid) = pairing::discover(key)?;
    let stream = UnixStream::connect(path)?;
    if peer(&stream)? != pid {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(stream)
}

fn launch(operation: Uuid) -> io::Result<()> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let mut command = if let Some(bundle) = exe
        .ancestors()
        .nth(3)
        .filter(|path| path.extension().is_some_and(|ext| ext == "app"))
    {
        let mut open = Command::new("/usr/bin/open");
        open.arg(bundle).arg("--args");
        open
    } else if cfg!(debug_assertions) {
        Command::new(exe)
    } else {
        return Err(io::ErrorKind::NotFound.into());
    };
    let mut child = command
        .arg("--mcp-handoff")
        .arg(operation.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn channel(
    mut discover: impl FnMut() -> io::Result<UnixStream>,
    start: impl FnOnce() -> io::Result<()>,
    check: &impl Fn() -> Result<(), &'static str>,
) -> Result<UnixStream, &'static str> {
    check()?;
    match discover() {
        Ok(stream) => return Ok(stream),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(BUSY),
    }
    check()?;
    start().map_err(|_| BUSY)?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        check()?;
        match discover() {
            Ok(stream) => return Ok(stream),
            Err(error) if error.kind() == io::ErrorKind::NotFound && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(150))
            }
            Err(_) => return Err(BUSY),
        }
    }
}

pub(super) fn open(
    identifier: &str,
    request: Request,
    check: impl Fn() -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    let key = namespace(identifier);
    let mut stream = channel(|| connect(&key), || launch(request.operation_id), &check)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|_| BUSY)?;
    stream
        .set_read_timeout(Some(WAIT + Duration::from_secs(2)))
        .map_err(|_| BUSY)?;
    check()?;
    writeln!(
        stream,
        "{}",
        serde_json::to_string(&request).map_err(|_| BUSY)?
    )
    .map_err(|_| UNKNOWN)?;
    let mut answer = String::new();
    BufReader::new(stream.take(512))
        .read_line(&mut answer)
        .map_err(|_| UNKNOWN)?;
    let reply: Value = serde_json::from_str(&answer).map_err(|_| UNKNOWN)?;
    if reply["operationId"] != request.operation_id.to_string() {
        return Err(UNKNOWN);
    }
    match reply["status"].as_str() {
        Some("opened") => Ok(()),
        Some("blocked") => Err("desktop_busy"),
        Some("denied") => Err(DENIED),
        Some("stale") => Err("snapshot_stale"),
        _ => Err(UNKNOWN),
    }
}

struct Pending {
    request: Request,
    workspace: Option<String>,
    checked: bool,
    until: Instant,
    peer: UnixStream,
    reply: mpsc::Sender<&'static str>,
}
#[derive(Default)]
struct Inbox {
    pending: Mutex<Option<Pending>>,
    endpoint: Mutex<Option<Endpoint>>,
}

pub(crate) fn listen(app: &AppHandle) {
    app.manage(Inbox::default());
    let key = namespace(&app.config().identifier);
    let Ok(endpoint) = pairing::publish(&key) else {
        return;
    };
    let Ok(listener) = UnixListener::bind(&endpoint.0) else {
        return;
    };
    let inbox = app.state::<Inbox>();
    let Ok(mut address) = inbox.endpoint.lock() else {
        return;
    };
    *address = Some(endpoint);
    drop(address);
    let app = app.clone();
    thread::spawn(move || {
        for connection in listener.incoming() {
            let Ok(mut stream) = connection else {
                break;
            };
            if app
                .state::<Inbox>()
                .endpoint
                .lock()
                .is_ok_and(|value| value.is_none())
            {
                break;
            }
            if peer(&stream).is_err() {
                continue;
            }
            let _ = serve(&app, &mut stream);
        }
    });
}

pub(crate) fn shutdown(app: &AppHandle) {
    let inbox = app.state::<Inbox>();
    if let Ok(mut pending) = inbox.pending.lock() {
        pending.take();
    }
    let endpoint = inbox.endpoint.lock().ok().and_then(|mut slot| slot.take());
    if let Some(endpoint) = endpoint {
        let _ = UnixStream::connect(&endpoint.0);
    }
}

fn serve(app: &AppHandle, stream: &mut UnixStream) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let mut line = String::new();
    BufReader::new((&*stream).take(1024)).read_line(&mut line)?;
    let request: Request = serde_json::from_str(&line)?;
    let operation = request.operation_id;
    // 已打开的访客窗口保留当前工作区，直接告知调用方授权不匹配。
    {
        let state = app.state::<storage::StorageState>();
        let workspace = state.lock().map_err(|_| io::ErrorKind::Other)?;
        if !workspace.id.is_empty() && workspace.require_signed_in().is_err() {
            return writeln!(
                stream,
                "{}",
                json!({"operationId":operation,"status":"denied"})
            );
        }
    }
    let (sender, receiver) = mpsc::channel();
    let inbox = app.state::<Inbox>();
    *inbox.pending.lock().map_err(|_| io::ErrorKind::Other)? = Some(Pending {
        request,
        workspace: None,
        checked: false,
        until: Instant::now() + WAIT,
        peer: stream.try_clone()?,
        reply: sender,
    });
    let _ = app.emit_to(
        tauri::EventTarget::webview_window("main"),
        "desktop-project-request",
        (),
    );
    let status = receiver.recv_timeout(WAIT).unwrap_or("unknown");
    inbox
        .pending
        .lock()
        .map_err(|_| io::ErrorKind::Other)?
        .take();
    writeln!(
        stream,
        "{}",
        json!({"operationId":operation,"status":status})
    )
}

fn validate(app: &AppHandle, pending: &Pending, workspace_id: &str) -> Result<(), &'static str> {
    if pending.until <= Instant::now() || !transport::connected(pending.peer.as_raw_fd()) {
        return Err("unknown");
    }
    let state = app.state::<storage::StorageState>();
    let workspace = state.lock().map_err(|_| "blocked")?;
    workspace
        .require_session(workspace_id)
        .map_err(|_| "denied")?;
    let grant = Grant::read().map_err(|_| "denied")?.ok_or("denied")?;
    let _lease = storage::operation_lease(app).map_err(|_| "blocked")?;
    let config = storage::config(app).map_err(|_| "blocked")?;
    pending
        .request
        .verify(&grant, &config, &workspace.owner)
        .map_err(|reason| if reason == DENIED { "denied" } else { "stale" })
}

// 普通图形启动仍然直接进入访客工作区。命令行参数仅标识本次唤起，不能作为授权依据。
fn startup_owner(app: &AppHandle, inbox: &Inbox) -> Result<Value, String> {
    let mut arguments = std::env::args_os().skip(1);
    if arguments.next().as_deref() != Some(std::ffi::OsStr::new("--mcp-handoff")) {
        return Ok(Value::Null);
    }
    let Some(operation) = arguments
        .next()
        .and_then(|value| value.to_str().and_then(|s| Uuid::parse_str(s).ok()))
        .filter(|id| !id.is_nil())
    else {
        return Ok(Value::Null);
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    // 套接字先开始监听，发起进程可能尚未送达请求。
    loop {
        {
            let mut slot = inbox.pending.lock().map_err(crate::lock_error)?;
            if let Some(pending) = slot.as_ref() {
                let state = app.state::<storage::StorageState>();
                if pending.request.operation_id != operation
                    || pending.workspace.is_some()
                    || !state.lock()?.id.is_empty()
                    || pending.until <= Instant::now()
                    || !transport::connected(pending.peer.as_raw_fd())
                {
                    return Ok(Value::Null);
                }
                let _lease = storage::operation_lease(app)?;
                let config = storage::config(app)?;
                let grant = Grant::read().map_err(|_| DENIED)?;
                if let Some(grant) =
                    grant.filter(|g| pending.request.verify(g, &config, &g.owner).is_ok())
                {
                    return Ok(json!(grant.owner));
                }
                let _ = pending.reply.send("denied");
                slot.take();
                return Ok(Value::Null);
            }
        }
        if Instant::now() >= deadline {
            return Ok(Value::Null);
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[tauri::command]
pub(crate) async fn desktop_handoff(
    window: WebviewWindow,
    workspace_id: String,
    action: String,
    operation_id: Option<Uuid>,
    target: Option<String>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(DENIED.into());
    }
    tauri::async_runtime::spawn_blocking(move||{
        let app=window.app_handle();
        let inbox=app.state::<Inbox>();
        if action=="startup" && workspace_id.is_empty() && operation_id.is_none() && target.is_none(){
            return startup_owner(app,&inbox);
        }
        let mut slot=inbox.pending.lock().map_err(crate::lock_error)?;
        let Some(pending)=slot.as_mut() else{return Ok(Value::Null);};
        let claim=action=="claim";
        if claim {
            if pending.workspace.is_some(){return Ok(Value::Null);}
        }else if operation_id!=Some(pending.request.operation_id) || pending.workspace.as_deref()!=Some(&workspace_id){
            return Err(DENIED.to_string());
        }
        if action=="reject"{
            let _=pending.reply.send("blocked");
            slot.take();
            return Ok(Value::Null);
        }
        if let Err(status)=validate(app,pending,&workspace_id){
            let _=pending.reply.send(status);
            slot.take();
            return Ok(Value::Null);
        }
        match action.as_str(){
            "claim"=>{
                pending.workspace=Some(workspace_id);
                let request=&pending.request;
                Ok(json!({"operationId":request.operation_id,"id":request.project_id,"revision":request.revision}))
            }
            "check"=>{pending.checked=true;Ok(json!(true))}
            "loaded" if pending.checked=>{
                let target=target.as_deref().ok_or(BUSY)?;
                let current=slot.take().ok_or(BUSY)?;
                drop(slot);
                let status=if workspace_windows::focus_editor(&window,target).is_ok(){"opened"}else{"unknown"};
                let _=current.reply.send(status);
                Ok(json!(status=="opened"))
            }
            _=>Err(DENIED.into())
        }
    }).await.map_err(|_|"未能核对桌面交接。".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn running_desktop_is_reused_and_cold_launch_only_runs_once() {
        let (left, right) = UnixStream::pair().unwrap();
        let _existing = channel(|| left.try_clone(), || panic!(), &|| Ok(())).unwrap();
        let started = Cell::new(false);
        let _cold = channel(
            || {
                if started.get() {
                    right.try_clone()
                } else {
                    Err(io::ErrorKind::NotFound.into())
                }
            },
            || {
                assert!(!started.replace(true));
                Ok(())
            },
            &|| Ok(()),
        )
        .unwrap();
        assert!(started.get());
        assert!(channel(|| panic!(), || panic!(), &|| Err(DENIED)).is_err());
        assert!(channel(
            || Err(io::ErrorKind::AlreadyExists.into()),
            || panic!(),
            &|| Ok(())
        )
        .is_err());
    }
}
