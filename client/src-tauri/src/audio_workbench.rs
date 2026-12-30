//! 音频工作台只接受本会话的工程素材编号。媒体路径、工作目录和导出位置由原生端决定。
use crate::{
    clean_path, local_media::grant, runtime_paths, storage, templates,
    workspace_account::WorkspaceAccount,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::OsString,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

type AudioResult<T> = Result<T, &'static str>;
const MAX_INPUT: usize = 32 * 1024 * 1024;
const MAX_OUTPUT: usize = 32 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(25);

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Meters,
    Loudness,
    Sync,
    Export,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: Uuid,
    workspace_id: String,
    mode: Mode,
    timeline: Value,
    assets: BTreeMap<String, String>,
    automation: Value,
    clip_ids: Vec<String>,
    track_id: Option<String>,
}

fn parse_request(value: Value) -> AudioResult<Request> {
    let request: Request = serde_json::from_value(value).map_err(|_| "invalid")?;
    let timeline = &request.timeline;
    let tracks = timeline["tracks"].as_array().ok_or("invalid")?;
    let clips = timeline["clips"].as_array().ok_or("invalid")?;
    let kinds = timeline["mediaKinds"].as_object().ok_or("invalid")?;
    let nested = timeline["nested"]
        .as_array()
        .is_some_and(|references| !references.is_empty());
    if nested {
        if !matches!(request.mode, Mode::Meters | Mode::Export) {
            return Err("invalid");
        }
        let mut root = timeline.clone();
        root.as_object_mut().ok_or("invalid")?.remove("mediaKinds");
        let refs: serde_json::Map<String, Value> = kinds
            .iter()
            .map(|(slot, kind)| (slot.clone(), json!({"kind":kind})))
            .collect();
        crate::project::sequences::validate_job(
            &json!({"timeline":root,"assets":refs,"editing":{"automation":request.automation}}),
        )
        .map_err(|_| "invalid")?;
    } else if timeline.get("sequenceSources").is_some()
        || timeline
            .get("nested")
            .is_some_and(|value| !value.is_array())
    {
        return Err("invalid");
    }
    let fps = match timeline.get("fps") {
        None => 30,
        Some(value) => value
            .as_u64()
            .filter(|fps| matches!(fps, 24 | 25 | 30 | 50 | 60))
            .ok_or("invalid")?,
    };
    if request.id.is_nil()
        || request.workspace_id.is_empty()
        || timeline["version"] != 1
        || !(1..=24).contains(&tracks.len())
        || clips.len() > 1000
        || (!nested && clips.is_empty())
        || request.assets.len() != kinds.len()
        || (!nested && kinds.len() > clips.len())
        || !request.automation.is_object()
        || !path_free(timeline)
        || !path_free(&request.automation)
    {
        return Err("invalid");
    }
    for (slot, id) in &request.assets {
        if !templates::valid_slot(slot)
            || !storage::valid_media_id(id)
            || !matches!(
                kinds.get(slot).and_then(Value::as_str),
                Some("audio" | "video" | "image")
            )
        {
            return Err("invalid");
        }
    }
    let mut track_ids = HashSet::new();
    for track in tracks {
        if !track_ids.insert(identifier(&track["id"])?) {
            return Err("invalid");
        }
    }
    let mut bus_ids = HashSet::new();
    if let Some(value) = timeline["master"].get("buses") {
        let buses = value
            .as_array()
            .filter(|items| items.len() <= 8)
            .ok_or("invalid")?;
        for bus in buses {
            let id = identifier(&bus["id"])?;
            if !id.starts_with("bus_")
                || !(5..=52).contains(&id.len())
                || !bus_ids.insert(id)
                || track_ids.contains(id)
                || bus.get("busId").is_some()
                || bus.get("buses").is_some()
            {
                return Err("invalid");
            }
        }
    }
    for track in tracks {
        if let Some(value) = track.get("busId") {
            if !bus_ids.contains(identifier(value)?) {
                return Err("invalid");
            }
        }
    }
    let mut clips_in_scope = HashSet::new();
    let mut used = HashSet::new();
    for clip in clips {
        let slot = clip["asset"].as_str().ok_or("invalid")?;
        let start = clip["start"].as_u64().ok_or("invalid")?;
        let duration = clip["duration"].as_u64().ok_or("invalid")?;
        if !request.assets.contains_key(slot)
            || duration == 0
            || start
                .checked_add(duration)
                .is_none_or(|end| end > 7200 * fps)
            || !track_ids.contains(identifier(&clip["track"])?)
            || !clips_in_scope.insert(identifier(&clip["id"])?)
        {
            return Err("invalid");
        }
        if kinds[slot] != "image" {
            let source_in = clip["in"].as_u64().ok_or("invalid")?;
            let source_duration = clip
                .get("sourceDuration")
                .unwrap_or(&clip["duration"])
                .as_u64()
                .ok_or("invalid")?;
            if source_duration == 0
                || source_in
                    .checked_add(source_duration)
                    .is_none_or(|end| end > 3600 * fps)
            {
                return Err("invalid");
            }
        }
        used.insert(slot);
    }
    if (!nested && used.len() != request.assets.len())
        || request.track_id.as_deref().is_some_and(|id| {
            request.mode != Mode::Export || (!track_ids.contains(id) && !bus_ids.contains(id))
        })
    {
        return Err("invalid");
    }
    match request.mode {
        Mode::Sync | Mode::Loudness => {
            if (request.mode == Mode::Sync && clips.len() != 2)
                || request.clip_ids.len() != clips.len()
                || !request
                    .clip_ids
                    .iter()
                    .all(|id| clips_in_scope.remove(id.as_str()))
            {
                return Err("invalid");
            }
        }
        Mode::Meters | Mode::Export if !request.clip_ids.is_empty() => return Err("invalid"),
        _ => {}
    }
    Ok(request)
}

fn identifier(value: &Value) -> AudioResult<&str> {
    value
        .as_str()
        .filter(|id| {
            (1..=80).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or("invalid")
}

// 混音参数原样交给渲染器校验，但不能夹带文件引用、工作目录或输出地址。
fn path_free(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().all(path_free),
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            !matches!(
                key.as_str(),
                "path" | "filePath" | "url" | "output" | "work" | "assets" | "__proto__"
            ) && path_free(value)
        }),
        Value::String(text) => !text.contains(['/', '\\', '\0', ':']),
        _ => true,
    }
}

// 只在解析素材、交付结果和发布文件时持有会话锁。处理期间持有共享媒体租约。
fn authorize<'a>(
    state: &'a storage::StorageState,
    request: &Request,
) -> AudioResult<MutexGuard<'a, WorkspaceAccount>> {
    let workspace = state.gate.lock().map_err(|_| "busy")?;
    workspace
        .require_session(&request.workspace_id)
        .map_err(|_| "invalid")?;
    let allowed = state.media_ids.lock().map_err(|_| "busy")?;
    if request.assets.values().any(|id| !allowed.contains(id)) {
        return Err("offline");
    }
    Ok(workspace)
}

struct Active {
    meter: bool,
    stopped: Arc<AtomicBool>,
}

#[derive(Default, Clone)]
pub struct Jobs(Arc<Mutex<HashMap<Uuid, Active>>>);

struct Job {
    jobs: Jobs,
    id: Uuid,
    stopped: Arc<AtomicBool>,
}

impl Jobs {
    fn reserve(&self, id: Uuid, mode: Mode) -> AudioResult<Job> {
        let mut jobs = self.0.lock().map_err(|_| "busy")?;
        let meter = mode == Mode::Meters;
        if jobs.contains_key(&id) || jobs.values().any(|job| job.meter == meter) {
            return Err("busy");
        }
        let stopped = Arc::new(AtomicBool::new(false));
        jobs.insert(
            id,
            Active {
                meter,
                stopped: stopped.clone(),
            },
        );
        Ok(Job {
            jobs: self.clone(),
            id,
            stopped,
        })
    }

    fn cancel(&self, id: Option<Uuid>) {
        let jobs = self.0.lock().unwrap_or_else(|error| error.into_inner());
        for (key, job) in jobs.iter() {
            if id.is_none_or(|id| id == *key) {
                job.stopped.store(true, Ordering::Release);
            }
        }
    }

    pub fn stop(&self) {
        self.cancel(None);
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline && self.0.lock().is_ok_and(|jobs| !jobs.is_empty()) {
            thread::sleep(POLL);
        }
    }
}

impl Job {
    fn check(&self) -> AudioResult<()> {
        if self.stopped.load(Ordering::Acquire) {
            Err("cancelled")
        } else {
            Ok(())
        }
    }

    // 取消与最终发布串行；复核通过前不交付结果，也不创建最终文件。
    fn finish(
        &self,
        state: &storage::StorageState,
        request: &Request,
        staged: Option<&Staged<'_>>,
    ) -> AudioResult<()> {
        let _workspace = authorize(state, request)?;
        let _active = self.jobs.0.lock().map_err(|_| "failed")?;
        self.check()?;
        if let Some(file) = staged {
            file.publish()?;
        }
        Ok(())
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        self.jobs
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.id);
    }
}

#[tauri::command]
pub fn cancel_audio_workbench(state: tauri::State<'_, Jobs>, id: String) -> AudioResult<()> {
    let id = Uuid::parse_str(&id).map_err(|_| "invalid")?;
    state.cancel(Some(id));
    Ok(())
}

fn read_output(output: impl Read) -> AudioResult<Vec<u8>> {
    let mut bytes = Vec::new();
    output
        .take(MAX_OUTPUT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "failed")?;
    if bytes.len() > MAX_OUTPUT {
        return Err("failed");
    }
    Ok(bytes)
}

fn decode(bytes: &[u8], success: bool) -> AudioResult<Value> {
    let mut reply: Value = serde_json::from_slice(bytes).map_err(|_| "failed")?;
    if reply["ok"] == true && success {
        return reply.get_mut("result").map(Value::take).ok_or("failed");
    }
    if reply["ok"] == false {
        for code in [
            "invalid",
            "offline",
            "silent",
            "mismatch",
            "ambiguous",
            "short",
            "unsupported",
            "busy",
            "cancelled",
        ] {
            if reply["error"] == code {
                return Err(code);
            }
        }
    }
    Err("failed")
}

// 工作进程的执行期限与工程时长分开，取消后只留短暂清理时间。
const TASK_TIMEOUT: Duration = Duration::from_secs(1800);
const STOP_GRACE: Duration = Duration::from_secs(2);

struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            // SAFETY: 启动时为此次任务单独建组，子进程未被回收，组号仍属于本任务。
            unsafe {
                libc::killpg(self.0.id() as i32, libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(root) = std::env::var_os("SystemRoot") {
                if let Ok(mut stop) =
                    Command::new(PathBuf::from(root).join("System32/taskkill.exe"))
                        .args(["/PID", &self.0.id().to_string(), "/T", "/F"])
                        .creation_flags(0x08000000)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn()
                {
                    let deadline = Instant::now() + Duration::from_secs(1);
                    while Instant::now() < deadline && matches!(stop.try_wait(), Ok(None)) {
                        thread::sleep(POLL);
                    }
                    let _ = stop.kill();
                    let _ = stop.wait();
                }
            }
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn execute(
    command: &mut Command,
    payload: Value,
    check: impl Fn() -> AudioResult<()>,
    timeout: Duration,
) -> AudioResult<Value> {
    let mut input = serde_json::to_vec(&payload).map_err(|_| "invalid")?;
    if input.len() > MAX_INPUT {
        return Err("invalid");
    }
    input.push(b'\n');
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08004000);
    }
    check()?;
    let mut child = Worker(command.spawn().map_err(|_| "failed")?);
    let mut stdin = child.0.stdin.take().ok_or("failed")?;
    let stdout = child.0.stdout.take().ok_or("failed")?;
    let started = Instant::now();
    // 两条管道独立工作，即使大请求遇到不读 stdin 的子进程，也能按时终止。
    let (cancel, signal) = mpsc::channel::<()>();
    let (answer, output) = mpsc::sync_channel(1);
    let io_failed = Arc::new(AtomicBool::new(false));
    let failed = io_failed.clone();
    thread::Builder::new()
        .spawn(move || {
            if stdin.write_all(&input).and_then(|_| stdin.flush()).is_err() {
                failed.store(true, Ordering::Release);
            } else if signal.recv().is_ok() {
                let _ = stdin.write_all(b"{\"cancel\":true}\n");
            }
        })
        .map_err(|_| "failed")?;
    let failed = io_failed.clone();
    thread::Builder::new()
        .spawn(move || {
            let bytes = read_output(stdout);
            if bytes.is_err() {
                failed.store(true, Ordering::Release);
            }
            let _ = answer.send(bytes);
        })
        .map_err(|_| "failed")?;

    let mut stopping: Option<(Instant, &'static str)> = None;
    let status = loop {
        if let Some(status) = child.0.try_wait().map_err(|_| "failed")? {
            break status;
        }
        if let Some((when, reason)) = stopping {
            if when.elapsed() >= STOP_GRACE {
                return Err(reason);
            }
        } else {
            let reason = check().err().or_else(|| {
                (started.elapsed() >= timeout || io_failed.load(Ordering::Acquire))
                    .then_some("failed")
            });
            if let Some(reason) = reason {
                let _ = cancel.send(());
                stopping = Some((Instant::now(), reason));
            }
        }
        thread::sleep(POLL);
    };
    drop(cancel);
    if let Some((_, reason)) = stopping {
        return Err(reason);
    }
    check()?;
    let bytes = output.recv_timeout(STOP_GRACE).map_err(|_| "failed")??;
    if io_failed.load(Ordering::Acquire) {
        return Err("failed");
    }
    decode(&bytes, status.success())
}

struct Work {
    path: PathBuf,
    identity: grant::ObjectId,
}

impl Work {
    fn create(parent: &Path) -> AudioResult<Self> {
        let path = parent.join(format!("audio-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|_| "failed")?;
        match grant::storage_identity_path(&path) {
            Ok(identity) => Ok(Self { path, identity }),
            Err(_) => {
                let _ = fs::remove_dir(&path);
                Err("failed")
            }
        }
    }

    fn output(&self) -> PathBuf {
        self.path.join("file.wav")
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        if grant::storage_identity_path(&self.path).as_ref() == Ok(&self.identity) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

fn run_node(
    runtime: crate::RuntimePaths,
    request: &Request,
    assets: BTreeMap<String, Value>,
    work: &Work,
    check: impl Fn() -> AudioResult<()>,
) -> AudioResult<Value> {
    let mut command = Command::new(runtime.node);
    command
        .arg(runtime.root.join("packages/renderer/audio-workbench.cjs"))
        .current_dir(&work.path)
        .env_clear()
        .env(
            "LIKEAI_FFMPEG",
            runtime.ffmpeg.unwrap_or_else(|| "ffmpeg".into()),
        )
        .env(
            "LIKEAI_FFPROBE",
            runtime.ffprobe.unwrap_or_else(|| "ffprobe".into()),
        )
        .env("LIKEAI_MEDIA_EXECUTION", "local")
        .env("TEMP", &work.path)
        .env("TMP", &work.path)
        .env("TMPDIR", &work.path);
    for key in ["PATH", "SystemRoot", "WINDIR"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    let mut payload = json!({
        "mode":request.mode,"timeline":request.timeline,"assets":assets,
        "automation":request.automation,"clipIds":request.clip_ids,
        "trackId":request.track_id,"work":clean_path(&work.path)
    });
    if request.mode == Mode::Export {
        payload["output"] = json!(clean_path(&work.output()));
    }
    execute(&mut command, payload, check, TASK_TIMEOUT)
}

struct Destination {
    parent: File,
    pin: grant::PinnedObject,
    name: OsString,
}

impl Destination {
    fn open(mut path: PathBuf) -> AudioResult<Self> {
        if !path.is_absolute() || path.to_str().is_none() {
            return Err("invalid");
        }
        crate::check_output_name(&path).map_err(|_| "invalid")?;
        if path.extension().is_none() {
            path.set_extension("wav");
        }
        crate::check_output_name(&path).map_err(|_| "invalid")?;
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
        {
            return Err("invalid");
        }
        let name = path.file_name().ok_or("invalid")?.to_os_string();
        let directory = path
            .parent()
            .ok_or("invalid")?
            .canonicalize()
            .map_err(|_| "failed")?;
        let directory = PathBuf::from(clean_path(&directory));
        let pin = grant::PinnedObject::pin(&directory, true).map_err(|_| "unsupported")?;
        let parent = grant::open_storage_file(&directory).map_err(|_| "failed")?;
        if grant::storage_identity_file(&parent).as_ref() != Ok(pin.identity()) {
            return Err("failed");
        }
        match fs::symlink_metadata(directory.join(&name)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err("invalid"),
        }
        Ok(Self { parent, pin, name })
    }
}

fn choose_output(
    app: &tauri::AppHandle,
    check: impl Fn() -> AudioResult<()>,
) -> AudioResult<Option<Destination>> {
    check()?;
    let (sender, receiver) = mpsc::sync_channel(1);
    app.dialog()
        .file()
        .set_title("导出 WAV 音频")
        .set_file_name(format!(
            "lycheecut-{}.wav",
            &Uuid::new_v4().to_string()[..8]
        ))
        .add_filter("WAV 音频", &["wav"])
        .save_file(move |answer| {
            let path = answer
                .map(|file| file.into_path().map_err(|_| "invalid"))
                .transpose();
            let _ = sender.send(path);
        });
    let started = Instant::now();
    loop {
        check()?;
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(path) => return path?.map(Destination::open).transpose(),
            Err(mpsc::RecvTimeoutError::Timeout)
                if started.elapsed() < Duration::from_secs(600) => {}
            _ => return Err("failed"),
        }
    }
}

// 先在用户选定的目录中准备独占副本。跨盘导出也只在复核后原子发布，不覆盖同名目标。
struct Staged<'a> {
    destination: &'a Destination,
    file: File,
    name: OsString,
    identity: grant::ObjectId,
}

impl Drop for Staged<'_> {
    fn drop(&mut self) {
        grant::managed_remove(
            &self.destination.parent,
            &self.name,
            &self.file,
            &self.identity,
        );
    }
}

impl<'a> Staged<'a> {
    fn copy(
        work: &Work,
        destination: &'a Destination,
        check: impl Fn() -> AudioResult<()>,
    ) -> AudioResult<Self> {
        check()?;
        if grant::storage_identity_path(&work.path).as_ref() != Ok(&work.identity) {
            return Err("failed");
        }
        let output = PathBuf::from(clean_path(&work.output()));
        let pin = grant::PinnedObject::pin(&output, false).map_err(|_| "failed")?;
        let mut source = grant::open_storage_file(&output).map_err(|_| "failed")?;
        if grant::storage_identity_file(&source).as_ref() != Ok(pin.identity()) {
            return Err("failed");
        }
        let stamp = grant::storage_stamp(&source).map_err(|_| "failed")?;
        if !source.metadata().is_ok_and(|meta| meta.is_file()) || stamp.size <= 44 {
            return Err("failed");
        }
        let mut header = [0; 12];
        source.read_exact(&mut header).map_err(|_| "failed")?;
        if !matches!(&header[..4], b"RIFF" | b"RF64") || &header[8..] != b"WAVE" {
            return Err("failed");
        }
        destination.pin.check().map_err(|_| "failed")?;
        let name = OsString::from(format!(".lycheecut-{}.part", Uuid::new_v4()));
        let file = grant::managed_child(&destination.parent, &name, true).map_err(|_| "failed")?;
        let identity = grant::storage_identity_file(&file).map_err(|_| "failed")?;
        let mut stage = Self {
            destination,
            file,
            name,
            identity,
        };
        stage.file.write_all(&header).map_err(|_| "failed")?;
        let mut remaining = stamp.size - header.len() as u64;
        let mut buffer = vec![0; 1024 * 1024];
        while remaining > 0 {
            check()?;
            let size = remaining.min(buffer.len() as u64) as usize;
            source
                .read_exact(&mut buffer[..size])
                .map_err(|_| "failed")?;
            stage
                .file
                .write_all(&buffer[..size])
                .map_err(|_| "failed")?;
            remaining -= size as u64;
        }
        stage.file.sync_all().map_err(|_| "failed")?;
        check()?;
        pin.check().map_err(|_| "failed")?;
        if grant::storage_stamp(&source).as_ref() != Ok(&stamp)
            || !stage
                .file
                .metadata()
                .is_ok_and(|meta| meta.len() == stamp.size)
        {
            return Err("failed");
        }
        Ok(stage)
    }

    fn publish(&self) -> AudioResult<()> {
        let destination = self.destination;
        destination.pin.check().map_err(|_| "failed")?;
        grant::publish_file(&self.file, &destination.parent, &destination.name).map_err(|error| {
            match error.kind() {
                std::io::ErrorKind::AlreadyExists => "invalid",
                std::io::ErrorKind::Unsupported => "unsupported",
                _ => "failed",
            }
        })
    }
}

fn run(app: &tauri::AppHandle, request: &Request, job: &Job) -> AudioResult<Value> {
    let state = app.state::<storage::StorageState>();
    let check = || {
        job.check()?;
        if let Ok(workspace) = state.gate.try_lock() {
            workspace
                .require_session(&request.workspace_id)
                .map_err(|_| "cancelled")?;
        }
        Ok(())
    };
    let destination = if request.mode == Mode::Export {
        drop(authorize(&state, request)?);
        let Some(destination) = choose_output(app, check)? else {
            return Ok(Value::Bool(false));
        };
        Some(destination)
    } else {
        None
    };
    job.check()?;
    let (assets, _media, work) = {
        let _workspace = authorize(&state, request)?;
        let _operation = storage::operation_lease(app).map_err(|_| "busy")?;
        let lease = storage::media_lease(app, true).map_err(|_| "busy")?;
        let config = storage::config(app).map_err(|_| "offline")?;
        let mut assets = BTreeMap::new();
        for (slot, id) in &request.assets {
            let path = storage::resolve_media(&config, id).map_err(|_| "offline")?;
            if path.to_str().is_none() {
                return Err("offline");
            }
            assets.insert(
                slot.clone(),
                json!({"asset_id":id,"path":clean_path(&path)}),
            );
        }
        let staging = storage::directory(&config, "staging").map_err(|_| "failed")?;
        (assets, lease, Work::create(&staging)?)
    };
    let runtime = runtime_paths(app).map_err(|_| "failed")?;
    let result = run_node(runtime, request, assets, &work, check)?;
    check()?;
    let staged = match destination.as_ref() {
        Some(target) if result == true => Some(Staged::copy(&work, target, check)?),
        Some(_) => return Err("failed"),
        None => None,
    };
    job.finish(&state, request, staged.as_ref())?;
    Ok(result)
}

#[tauri::command]
pub async fn audio_workbench(app: tauri::AppHandle, request: Value) -> AudioResult<Value> {
    let request = parse_request(request)?;
    let job = app.state::<Jobs>().reserve(request.id, request.mode)?;
    tauri::async_runtime::spawn_blocking(move || run(&app, &request, &job))
        .await
        .map_err(|_| "failed")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn scratch() -> Work {
        Work::create(&std::env::temp_dir().canonicalize().unwrap()).unwrap()
    }

    // 合成一秒双声道检测信号，不读取本机工程或录音设备。
    fn wave() -> Vec<u8> {
        let mut data = Vec::new();
        data.extend(b"RIFF");
        data.extend(192036u32.to_le_bytes());
        data.extend(b"WAVEfmt ");
        data.extend(16u32.to_le_bytes());
        data.extend(1u16.to_le_bytes());
        data.extend(2u16.to_le_bytes());
        data.extend(48000u32.to_le_bytes());
        data.extend(192000u32.to_le_bytes());
        data.extend(4u16.to_le_bytes());
        data.extend(16u16.to_le_bytes());
        data.extend(b"data");
        data.extend(192000u32.to_le_bytes());
        let mut seed = 16u32;
        for _ in 0..48000 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let value = ((seed >> 16) as i16) / 4;
            data.extend(value.to_le_bytes());
            data.extend((value / 2).to_le_bytes());
        }
        data
    }

    #[test]
    fn publish_wav_without_overwriting_or_leaving_scratch() {
        let root = scratch();
        let target = root.path.join("mix.wav");
        let source = wave();
        {
            let work = Work::create(&root.path).unwrap();
            assert!(!work.output().exists());
            fs::write(work.output(), &source).unwrap();
            let destination = Destination::open(root.path.join("mix")).unwrap();
            let staged = Staged::copy(&work, &destination, || Ok(())).unwrap();
            assert!(!target.exists());
            staged.publish().unwrap();
            assert_eq!(fs::read(&target).unwrap(), source);
            assert!(Destination::open(target.clone()).is_err());
            assert!(Destination::open(root.path.join("mix.mp4")).is_err());
        }
        assert_eq!(fs::read_dir(&root.path).unwrap().count(), 1);
    }

    #[test]
    fn publication_loses_the_race_to_a_user_file() {
        let root = scratch();
        let target = root.path.join("selected.wav");
        {
            let work = Work::create(&root.path).unwrap();
            fs::write(work.output(), wave()).unwrap();
            let destination = Destination::open(target.clone()).unwrap();
            let staged = Staged::copy(&work, &destination, || Ok(())).unwrap();
            fs::write(&target, b"existing").unwrap();
            assert!(staged.publish().is_err());
        }
        assert_eq!(fs::read(&target).unwrap(), b"existing");
        assert_eq!(fs::read_dir(&root.path).unwrap().count(), 1);
    }

    #[test]
    fn revocation_and_late_cancel_prevent_publication() {
        let root = scratch();
        let target = root.path.join("revoked.wav");
        let mut input = request();
        input["mode"] = json!("export");
        let request = parse_request(input).unwrap();
        let state = storage::StorageState::default();
        state.gate.lock().unwrap().id = request.workspace_id.clone();
        let id = request.assets["voice"].clone();
        state.media_ids.lock().unwrap().insert(id.clone());
        let jobs = Jobs::default();
        let job = jobs.reserve(request.id, request.mode).unwrap();
        {
            let work = Work::create(&root.path).unwrap();
            fs::write(work.output(), wave()).unwrap();
            let destination = Destination::open(target.clone()).unwrap();
            let staged = Staged::copy(&work, &destination, || Ok(())).unwrap();
            state.gate.lock().unwrap().id = "new-session".into();
            assert_eq!(job.finish(&state, &request, Some(&staged)), Err("invalid"));
            state.gate.lock().unwrap().id = request.workspace_id.clone();
            state.media_ids.lock().unwrap().remove(&id);
            assert_eq!(job.finish(&state, &request, Some(&staged)), Err("offline"));
            state.media_ids.lock().unwrap().insert(id);
            jobs.cancel(Some(request.id));
            assert_eq!(
                job.finish(&state, &request, Some(&staged)),
                Err("cancelled")
            );
        }
        assert!(!target.exists());
        assert_eq!(fs::read_dir(&root.path).unwrap().count(), 0);
    }

    #[test]
    fn cancellation_and_invalid_audio_remove_partial_files() {
        let root = scratch();
        let target = root.path.join("selected.wav");
        {
            let work = Work::create(&root.path).unwrap();
            let destination = Destination::open(target.clone()).unwrap();
            fs::write(work.output(), [1; 64]).unwrap();
            assert!(Staged::copy(&work, &destination, || Ok(())).is_err());
            fs::write(work.output(), wave()).unwrap();
            let seen = Cell::new(false);
            let result = Staged::copy(&work, &destination, || {
                if seen.replace(true) {
                    Err("cancelled")
                } else {
                    Ok(())
                }
            });
            assert_eq!(result.err(), Some("cancelled"));
            assert!(!target.exists());
        }
        assert_eq!(fs::read_dir(&root.path).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn reject_symbolic_links_and_changed_output_folders() {
        let root = scratch();
        let work = Work::create(&root.path).unwrap();
        let folder = root.path.join("exports");
        fs::create_dir(&folder).unwrap();
        let destination = Destination::open(folder.join("selected.wav")).unwrap();
        let other = root.path.join("original.wav");
        fs::write(&other, wave()).unwrap();
        std::os::unix::fs::symlink(&other, work.output()).unwrap();
        assert!(Staged::copy(&work, &destination, || Ok(())).is_err());
        fs::remove_file(work.output()).unwrap();
        fs::hard_link(&other, work.output()).unwrap();
        assert!(Staged::copy(&work, &destination, || Ok(())).is_err());
        fs::remove_file(work.output()).unwrap();
        fs::write(work.output(), wave()).unwrap();
        let staged = Staged::copy(&work, &destination, || Ok(())).unwrap();
        fs::rename(&folder, root.path.join("old")).unwrap();
        fs::create_dir(&folder).unwrap();
        assert!(staged.publish().is_err());
        assert!(!folder.join("selected.wav").exists());
        assert_eq!(fs::read(other).unwrap(), wave());
    }

    #[test]
    fn process_receives_cancel_as_second_line_and_cannot_return_late_success() {
        let work = scratch();
        let mut command = Command::new("node");
        command.current_dir(&work.path).arg("-e").arg(
            r#"
          const fs = require('node:fs');
          require('node:readline').createInterface({input:process.stdin}).on('line', line => {
            const value = JSON.parse(line);
            if (value.start) fs.writeFileSync('started', '1');
            if (value.cancel) {
              fs.writeFileSync('cancelled', line);
              process.stdout.write('{"ok":true,"result":true}');
              process.stdin.destroy();
            }
          });
        "#,
        );
        let result = execute(
            &mut command,
            json!({"start":true}),
            || {
                if work.path.join("started").exists() {
                    Err("cancelled")
                } else {
                    Ok(())
                }
            },
            Duration::from_secs(8),
        );
        assert_eq!(result, Err("cancelled"));
        assert_eq!(
            fs::read_to_string(work.path.join("cancelled")).unwrap(),
            r#"{"cancel":true}"#
        );
    }

    #[test]
    fn timeout_even_when_worker_does_not_read_request() {
        let work = scratch();
        let mut command = Command::new("node");
        command
            .current_dir(&work.path)
            .args(["-e", "setInterval(() => {}, 1000)"]);
        let start = Instant::now();
        let result = execute(
            &mut command,
            json!({"data":"x".repeat(4*1024*1024)}),
            || Ok(()),
            Duration::from_millis(200),
        );
        assert_eq!(result, Err("failed"));
        assert!(start.elapsed() < Duration::from_secs(8));
    }

    #[test]
    #[ignore = "需要完整渲染器源码、本机 Node、FFmpeg 和 FFprobe"]
    fn synthetic_wave_through_all_worker_modes() {
        let source = scratch();
        let path = source.path.join("signal.wav");
        fs::write(&path, wave()).unwrap();
        for (mode, fps) in [30, 25]
            .into_iter()
            .flat_map(|fps| ["meters", "loudness", "sync", "export"].map(|mode| (mode, fps)))
        {
            let runtime = crate::RuntimePaths {
                root: Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../..")
                    .canonicalize()
                    .unwrap(),
                node: "node".into(),
                ffmpeg: None,
                ffprobe: None,
                chromium: None,
                mlt_root: None,
                whisper_bin: None,
                whisper_model: None,
            };
            let work = scratch();
            let mut input = request();
            input["mode"] = json!(mode);
            input["timeline"]["fps"] = json!(fps);
            let clip = &mut input["timeline"]["clips"][0];
            clip["duration"] = json!(fps);
            clip["volume_db"] = json!(0);
            clip["fade_in"] = json!(0);
            clip["fade_out"] = json!(0);
            if mode == "loudness" {
                input["clipIds"] = json!(["first"]);
            } else if mode == "sync" {
                let mut second = clip.clone();
                second["id"] = json!("second");
                second["start"] = json!(fps);
                input["clipIds"] = json!(["first", "second"]);
                input["timeline"]["clips"]
                    .as_array_mut()
                    .unwrap()
                    .push(second);
            }
            let request = parse_request(input).unwrap();
            let assets = BTreeMap::from([(
                "voice".into(),
                json!({
                    "path":clean_path(&path), "asset_id":request.assets["voice"]
                }),
            )]);
            let result = run_node(runtime, &request, assets, &work, || Ok(()))
                .unwrap_or_else(|code| panic!("{mode}: {code}"));
            match request.mode {
                Mode::Meters => {
                    assert_eq!(result["rate"], 20);
                    let master = result["channels"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|row| row["id"].is_null())
                        .unwrap();
                    assert_eq!(master["peaks"].as_array().unwrap().len(), 40);
                    assert!(master["peaks"][0].as_f64().unwrap() > 0.0);
                }
                Mode::Loudness => {
                    assert_eq!(result[0]["id"], "first");
                    assert!(
                        result[0]["integrated"].is_number() && result[0]["truePeak"].is_number()
                    );
                }
                Mode::Sync => {
                    assert_eq!(result["offsetFrames"], 0);
                    assert_eq!(result["matchedFrames"], fps);
                    assert!(result["confidence"].as_f64().unwrap() > 0.99);
                }
                Mode::Export => {
                    assert_eq!(result, true);
                    let target =
                        Destination::open(source.path.join(format!("result-{fps}.wav"))).unwrap();
                    let staged = Staged::copy(&work, &target, || Ok(())).unwrap();
                    staged.publish().unwrap();
                    assert_eq!(
                        fs::read(source.path.join(format!("result-{fps}.wav"))).unwrap(),
                        fs::read(work.output()).unwrap()
                    );
                }
            }
        }
        assert_eq!(fs::read(path).unwrap(), wave());
    }

    fn request() -> Value {
        json!({
            "id":Uuid::new_v4(), "workspaceId":"test-session", "mode":"meters",
            "timeline":{
                "version":1, "width":1280, "height":720, "fps":30,
                "tracks":[{"id":"a1","kind":"audio","pan":10,"muted":false}],
                "clips":[{"id":"first","track":"a1","asset":"voice","start":0,"duration":30,"in":0}],
                "mediaKinds":{"voice":"audio"}, "master":{"limiterDb":-1}
            },
            "assets":{"voice":format!("{}.wav", "a".repeat(64))},
            "automation":{"version":1,"points":[]}, "clipIds":[], "trackId":null
        })
    }

    #[test]
    fn workbench_accepts_project_rates_and_capacity_but_not_one_frame_over() {
        let mut value = request();
        value["timeline"].as_object_mut().unwrap().remove("fps");
        assert!(parse_request(value.clone()).is_ok());
        for invalid in [
            json!(null),
            json!("30"),
            json!(30.0),
            json!(29.97),
            json!(48),
        ] {
            value["timeline"]["fps"] = invalid;
            assert!(parse_request(value.clone()).is_err());
        }
        for fps in [24, 25, 30, 50, 60] {
            value["timeline"]["fps"] = json!(fps);
            value["timeline"]["clips"][0]["start"] = json!(7200 * fps - 30);
            assert!(parse_request(value.clone()).is_ok());
            value["timeline"]["clips"][0]["start"] = json!(7200 * fps - 29);
            assert!(parse_request(value.clone()).is_err());
            value["timeline"]["clips"][0]["start"] = json!(0);
            value["timeline"]["clips"][0]["in"] = json!(3600 * fps - 29);
            assert!(parse_request(value.clone()).is_err());
            value["timeline"]["clips"][0]["sourceDuration"] = json!(29);
            assert!(parse_request(value.clone()).is_ok());
            value = request();
        }
        let mut value = request();
        let mut tracks = vec![value["timeline"]["tracks"][0].clone()];
        tracks.extend((2..=24).map(|i| json!({"id": format!("a{i}"), "kind":"audio"})));
        value["timeline"]["tracks"] = Value::Array(tracks);
        let clips = (0..1000).map(|i| json!({"id":format!("c{i}"),"asset":"voice","track":"a1","in":0,"duration":30,"start":i*30})).collect();
        value["timeline"]["clips"] = Value::Array(clips);
        assert!(parse_request(value.clone()).is_ok());
        let mut extra = value.clone();
        extra["timeline"]["tracks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"a25","kind":"audio"}));
        assert!(parse_request(extra).is_err());
        value["timeline"]["clips"].as_array_mut().unwrap().push(
            json!({"id":"more","asset":"voice","track":"a1","in":0,"duration":30,"start":30000}),
        );
        assert!(parse_request(value).is_err());
    }

    #[test]
    fn authorization_requires_current_workspace_and_every_asset() {
        let state = storage::StorageState::default();
        let request = parse_request(request()).unwrap();
        let id = request.assets["voice"].clone();
        state.media_ids.lock().unwrap().insert(id.clone());
        assert_eq!(authorize(&state, &request).err(), Some("invalid"));
        state.gate.lock().unwrap().id = request.workspace_id.clone();
        assert!(authorize(&state, &request).is_ok());
        state.media_ids.lock().unwrap().remove(&id);
        assert_eq!(authorize(&state, &request).err(), Some("offline"));
    }

    #[test]
    fn meter_and_user_slots_are_limited_and_cancel_by_id_only() {
        let jobs = Jobs::default();
        let meter_id = Uuid::new_v4();
        let meter = jobs.reserve(meter_id, Mode::Meters).unwrap();
        assert_eq!(jobs.reserve(meter_id, Mode::Sync).err(), Some("busy"));
        let user = jobs.reserve(Uuid::new_v4(), Mode::Loudness).unwrap();
        assert_eq!(
            jobs.reserve(Uuid::new_v4(), Mode::Meters).err(),
            Some("busy")
        );
        assert_eq!(
            jobs.reserve(Uuid::new_v4(), Mode::Export).err(),
            Some("busy")
        );
        jobs.cancel(Some(Uuid::new_v4()));
        assert!(meter.check().is_ok());
        jobs.cancel(Some(meter_id));
        assert_eq!(meter.check(), Err("cancelled"));
        assert!(user.check().is_ok());
        drop(meter);
        let replacement = jobs.reserve(Uuid::new_v4(), Mode::Meters).unwrap();
        jobs.cancel(None);
        assert_eq!(user.check(), Err("cancelled"));
        assert_eq!(replacement.check(), Err("cancelled"));
    }

    #[test]
    fn responses_are_bounded_and_errors_have_no_diagnostics() {
        assert_eq!(
            decode(br#"{"ok":true,"result":{"rate":20}}"#, true),
            Ok(json!({"rate":20}))
        );
        for code in [
            "invalid",
            "offline",
            "silent",
            "mismatch",
            "ambiguous",
            "short",
            "unsupported",
            "failed",
            "busy",
            "cancelled",
        ] {
            let reply = json!({"ok":false,"error":code}).to_string();
            assert_eq!(decode(reply.as_bytes(), false), Err(code));
        }
        for reply in [
            r#"{"ok":false,"error":"/private/input.wav"}"#,
            r#"{"ok":true}"#,
            r#"{"ok":true,"result":true} {}"#,
            "bad json",
        ] {
            assert_eq!(decode(reply.as_bytes(), true), Err("failed"));
        }
        assert_eq!(
            decode(br#"{"ok":true,"result":true}"#, false),
            Err("failed")
        );
        assert!(read_output(std::io::repeat(b' ').take(MAX_OUTPUT as u64 + 1)).is_err());
    }

    #[test]
    fn request_never_accepts_paths_or_unbound_assets() {
        let input = request();
        let valid = parse_request(input.clone()).unwrap();
        assert_eq!(valid.timeline, input["timeline"]);
        assert_eq!(valid.automation, input["automation"]);
        for (pointer, value) in [
            ("/assets/voice", json!("/private/source.wav")),
            ("/assets/voice", json!({"path":"/fixture"})),
            ("/timeline/mediaKinds", json!({"other":"audio"})),
            ("/timeline/mediaKinds/voice", json!("unknown")),
            ("/timeline/clips/0/asset", json!("unbound")),
            ("/timeline/clips/0/track", json!("unknown")),
            ("/timeline/clips/0/id", json!("../output")),
            ("/automation", json!({"path":"/tmp/input"})),
            ("/id", json!(Uuid::nil())),
        ] {
            let mut bad = input.clone();
            *bad.pointer_mut(pointer).unwrap() = value;
            assert_eq!(parse_request(bad).unwrap_err(), "invalid", "{pointer}");
        }
        for field in ["output", "path", "work"] {
            let mut bad = input.clone();
            bad[field] = json!("custom");
            assert_eq!(parse_request(bad).unwrap_err(), "invalid");
            let mut bad = input.clone();
            bad["timeline"]["clips"][0][field] = json!("custom");
            assert_eq!(parse_request(bad).unwrap_err(), "invalid");
        }
    }

    #[test]
    fn nested_mix_binds_only_declared_source_slots() {
        let mut input = request();
        let mut child = input["timeline"].clone();
        child.as_object_mut().unwrap().remove("mediaKinds");
        let clip = &mut child["clips"][0];
        clip["fade_in"] = json!(0);
        clip["fade_out"] = json!(0);
        clip["volume_db"] = json!(0);
        input["timeline"]["clips"] = json!([]);
        input["timeline"]["nested"] = json!([{"id":"first","sourceId":"scene","start":0,"in":0,"duration":15},{"id":"second","sourceId":"scene","start":15,"in":15,"duration":15}]);
        input["timeline"]["sequenceSources"] = json!({"scene":{"timeline":child,"editing":{"automation":{"version":1,"points":[{"at":0,"speed":1,"gain":1}]}},"subtitles":false}});
        assert!(parse_request(input.clone()).is_ok());
        for (key, value) in [
            ("asset", json!("missing")),
            ("path", json!("/private/file")),
        ] {
            let mut bad = input.clone();
            bad["timeline"]["sequenceSources"]["scene"]["timeline"]["clips"][0][key] = value;
            assert!(parse_request(bad).is_err());
        }
        input["timeline"]["nested"][0]["sourceId"] = json!("other");
        assert!(parse_request(input).is_err());
    }

    #[test]
    fn mix_bus_is_export_only_and_cannot_be_a_clip_owner() {
        let mut input = request();
        input["mode"] = json!("export");
        input["trackId"] = json!("bus_voice");
        input["timeline"]["tracks"][0]["busId"] = json!("bus_voice");
        input["timeline"]["master"]["buses"] = json!([{"id":"bus_voice","name":"对白"}]);
        assert!(parse_request(input.clone()).is_ok());
        for (pointer, value) in [
            ("/timeline/master/buses", json!([])),
            (
                "/timeline/master/buses",
                json!([{"id":"bus_voice"},{"id":"bus_voice"}]),
            ),
            ("/timeline/tracks/0/busId", json!("bus_unknown")),
            ("/mode", json!("meters")),
            ("/timeline/clips/0/track", json!("bus_voice")),
        ] {
            let mut invalid = input.clone();
            *invalid.pointer_mut(pointer).unwrap() = value;
            assert!(parse_request(invalid).is_err());
        }
    }

    #[test]
    fn scopes_modes_and_targets() {
        for (mode, ids, track, accepted) in [
            ("meters", json!([]), Value::Null, true),
            ("meters", json!(["first"]), Value::Null, false),
            ("loudness", json!(["first"]), Value::Null, true),
            ("loudness", json!([]), Value::Null, false),
            ("sync", json!(["first", "first"]), Value::Null, false),
            ("sync", json!(["first", "missing"]), Value::Null, false),
            ("export", json!([]), json!("a1"), true),
            ("export", json!([]), Value::Null, true),
            ("export", json!([]), json!("unknown"), false),
            ("export", json!(["first"]), Value::Null, false),
        ] {
            let mut input = request();
            input["mode"] = json!(mode);
            input["clipIds"] = ids;
            input["trackId"] = track;
            assert_eq!(parse_request(input).is_ok(), accepted, "{mode}");
        }
        let mut input = request();
        let second = input["timeline"]["clips"][0].clone();
        input["timeline"]["clips"]
            .as_array_mut()
            .unwrap()
            .push(second);
        input["timeline"]["clips"][1]["id"] = json!("second");
        input["mode"] = json!("sync");
        input["clipIds"] = json!(["second", "first"]);
        assert_eq!(parse_request(input).unwrap().clip_ids, ["second", "first"]);
    }
}
