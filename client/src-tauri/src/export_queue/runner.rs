//! 主窗口的后台多轨渲染。每次执行只拥有自己的子进程和临时目录。
use crate::{delivery_profile, local_media::grant, media_sha256, RuntimePaths};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const FAILED: &str = "后台导出失败，请检查素材、保存位置和磁盘空间。";
const CANCELLED: &str = "后台导出已取消。";
const INVALID_OUTPUT: &str = "导出文件与完成回执不一致，请检查保存位置。";
const POLL: Duration = Duration::from_millis(60);
const STOP_GRACE: Duration = Duration::from_secs(6);

struct TaskDir<'a> {
    path: &'a Path,
    identity: grant::ObjectId,
}

impl<'a> TaskDir<'a> {
    fn create(path: &'a Path) -> Result<Self, String> {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        // 父目录已经由队列核对。绝不复用已有目录，也不写前台续渲的 owner。
        builder.create(path).map_err(|_| "无法创建后台导出目录。")?;
        let identity = grant::storage_identity_path(path).map_err(|_| {
            let _ = fs::remove_dir(path);
            "无法核对后台导出目录。"
        })?;
        Ok(Self { path, identity })
    }
}

impl Drop for TaskDir<'_> {
    fn drop(&mut self) {
        if grant::storage_identity_path(self.path).as_ref() == Ok(&self.identity) {
            let _ = fs::remove_dir_all(self.path);
        }
    }
}

fn command(runtime: &RuntimePaths, task: &Path, cache: &Path, slot: usize) -> Command {
    let mut cmd = Command::new(&runtime.node);
    let temp = task.join("tmp");
    cmd.current_dir(&runtime.root)
        .arg(runtime.root.join("packages/renderer/cli.cjs"))
        .arg("--job")
        .arg(task.join("job.json"))
        .arg("--background-export")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("LYCHEECUT_COMPONENT_DIR")
        .env_remove("LYCHEECUT_SPEECH_DIR")
        .env("TEMP", &temp)
        .env("TMP", &temp)
        .env("TMPDIR", &temp)
        .env("LIKEAI_MEDIA_EXECUTION", "local")
        .env("LIKEAI_WORK_DIR", task.join("work"))
        .env("LIKEAI_MEDIA_CACHE_DIR", cache)
        .env("LIKEAI_EXPORT_QUEUE_SLOT", slot.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (key, path) in [
        ("LIKEAI_FFMPEG", &runtime.ffmpeg),
        ("LIKEAI_FFPROBE", &runtime.ffprobe),
        ("LIKEAI_MLT_ROOT", &runtime.mlt_root),
        ("LIKEAI_WHISPER_BIN", &runtime.whisper_bin),
        ("LIKEAI_WHISPER_MODEL", &runtime.whisper_model),
    ] {
        if let Some(path) = path {
            cmd.env(key, path);
        } else if key == "LIKEAI_MLT_ROOT"
            || (cfg!(target_os = "macos")
                && !cfg!(debug_assertions)
                && key.starts_with("LIKEAI_WHISPER_"))
        {
            cmd.env_remove(key);
        }
    }
    if let Some(path) = &runtime.chromium {
        cmd.env("PLAYWRIGHT_BROWSERS_PATH", path)
            .env(
                "LIKEAI_RESOURCE_MANIFEST",
                runtime.root.join("resource-manifest.json"),
            )
            .env_remove("LIKEAI_CHROMIUM_EXECUTABLE");
    } else {
        cmd.env_remove("LIKEAI_RESOURCE_MANIFEST");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            // SAFETY: 仅终止本次单独创建且尚未回收的进程组，包含其 FFmpeg 和 MLT 子进程。
            unsafe {
                libc::killpg(self.0.id() as i32, libc::SIGKILL);
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let _ = Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{}", self.0.id())])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if let Some(root) = std::env::var_os("SystemRoot") {
                if let Ok(mut kill) = Command::new(Path::new(&root).join("System32/taskkill.exe"))
                    .args(["/PID", &self.0.id().to_string(), "/T", "/F"])
                    .creation_flags(0x08000000)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                {
                    let deadline = Instant::now() + Duration::from_secs(1);
                    while Instant::now() < deadline && matches!(kill.try_wait(), Ok(None)) {
                        thread::sleep(POLL);
                    }
                    let _ = kill.kill();
                    let _ = kill.wait();
                }
            }
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Worker {
    // 独立观察取消信号，即使 CLI 在等缓存锁、长时间没有 stdout，也只发一次取消。
    fn wait(mut self, stop: &AtomicBool, reader: mpsc::Receiver<()>) -> Result<bool, String> {
        let mut deadline = None;
        loop {
            if let Some(status) = self.0.try_wait().map_err(|_| FAILED)? {
                return Ok(status.success());
            }
            if let Some(until) = deadline {
                if Instant::now() >= until {
                    return Err(CANCELLED.into());
                }
            } else if stop.load(Ordering::Acquire) {
                if let Some(mut input) = self.0.stdin.take() {
                    let _ = input
                        .write_all(b"{\"type\":\"cancel\"}\n")
                        .and_then(|_| input.flush());
                }
                deadline = Some(Instant::now() + STOP_GRACE);
            }
            if matches!(
                reader.recv_timeout(POLL),
                Err(mpsc::RecvTimeoutError::Disconnected)
            ) {
                return Err(FAILED.into());
            }
        }
    }
}

fn read_events(output: impl Read, mut progress: impl FnMut(Value)) -> Result<Value, String> {
    let mut reader = BufReader::new(output);
    let mut line = Vec::new();
    let mut terminal = None;
    loop {
        line.clear();
        let count = reader
            .by_ref()
            .take(1_000_001)
            .read_until(b'\n', &mut line)
            .map_err(|_| FAILED)?;
        if count == 0 {
            break;
        }
        if count > 1_000_000 || terminal.is_some() {
            return Err(FAILED.into());
        }
        let value: Value = serde_json::from_slice(&line).map_err(|_| FAILED)?;
        match value["type"].as_str() {
            Some("progress") => progress(value),
            Some("result" | "error" | "cancelled") => terminal = Some(value),
            _ => return Err(FAILED.into()),
        }
    }
    terminal.ok_or_else(|| FAILED.into())
}

fn verified_result(
    path: &str,
    event: Value,
    success: bool,
    stopped: bool,
) -> Result<Value, String> {
    if !success || event["type"] != "result" {
        return Err(if stopped || event["type"] == "cancelled" {
            CANCELLED
        } else {
            FAILED
        }
        .into());
    }
    // 最后一次取消可能与原子发布交错。正常退出后只认当前文件的路径、字节数和摘要。
    let expected = event["verifiedSha256"].as_str().ok_or(INVALID_OUTPUT)?;
    if !delivery_profile::matches_publication(
        path,
        event["output_path"].as_str(),
        event["bytes"].as_u64(),
    ) || expected.len() != 64
        || !expected.bytes().all(|byte| byte.is_ascii_hexdigit())
        || media_sha256(Path::new(path)).map_err(|_| INVALID_OUTPUT)? != expected
    {
        return Err(INVALID_OUTPUT.into());
    }
    Ok(event)
}

pub(super) fn render(
    runtime: &RuntimePaths,
    job: &Value,
    task_dir: &Path,
    cache: &Path,
    slot: usize,
    stop: &AtomicBool,
    progress: impl FnMut(Value),
) -> Result<Value, String> {
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED.into());
    }
    let output = job["output"]["path"].as_str().ok_or(INVALID_OUTPUT)?;
    let path = Path::new(output);
    if slot > 1
        || job["kind"] != "timeline"
        || !task_dir.is_absolute()
        || !path.is_absolute()
        || path.starts_with(task_dir)
    {
        return Err("后台导出任务无效。".into());
    }
    if !matches!(fs::symlink_metadata(path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        return Err("请使用未被占用的输出文件名。".into());
    }
    let _task = TaskDir::create(task_dir)?;
    fs::create_dir(task_dir.join("tmp")).map_err(|_| FAILED)?;
    fs::create_dir(task_dir.join("work")).map_err(|_| FAILED)?;
    let data = serde_json::to_vec(job).map_err(|_| FAILED)?;
    fs::File::create_new(task_dir.join("job.json"))
        .and_then(|mut file| file.write_all(&data))
        .map_err(|_| FAILED)?;
    drop(data);
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED.into());
    }
    let mut worker = Worker(
        command(runtime, task_dir, cache, slot)
            .spawn()
            .map_err(|_| "无法启动后台导出组件。")?,
    );
    let stdout = worker.0.stdout.take().ok_or(FAILED)?;
    thread::scope(|scope| {
        // 读取失败或进度回调提前退出会断开通道，监控线程负责终止并回收本次进程。
        let (alive, reader) = mpsc::channel();
        let handle = thread::Builder::new()
            .spawn_scoped(scope, move || worker.wait(stop, reader))
            .map_err(|_| FAILED)?;
        let event = read_events(stdout, progress).map_err(|_| {
            if stop.load(Ordering::Acquire) {
                CANCELLED
            } else {
                FAILED
            }
        })?;
        let success = handle.join().map_err(|_| FAILED)??;
        drop(alive);
        verified_result(output, event, success, stop.load(Ordering::Acquire))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .canonicalize()
                .unwrap()
                .join(format!("lychee-runner-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn events_isolate_progress_and_require_one_terminal_record() {
        let mut events = Vec::new();
        let output =
            b"{\"type\":\"progress\",\"stage\":\"prepare\"}\n{\"type\":\"result\",\"bytes\":5}\n";
        let event = read_events(&output[..], |value| events.push(value)).unwrap();
        assert_eq!(events, vec![json!({"type":"progress","stage":"prepare"})]);
        assert_eq!(event, json!({"type":"result","bytes":5}));
        for bad in [
            "",
            "not-json",
            "{\"type\":\"result\"}\n{\"type\":\"error\"}",
            "{\"type\":\"result\"}\n{\"type\":\"result\"}",
        ] {
            assert!(read_events(bad.as_bytes(), |_| panic!()).is_err());
        }
        let oversized = json!({"type":"progress", "stage":"x".repeat(1_000_000)}).to_string();
        assert!(read_events(oversized.as_bytes(), |_| panic!()).is_err());
    }

    #[test]
    fn late_cancel_keeps_verified_publication_but_not_a_false_receipt() {
        let temp = Temp::new();
        let output = temp.0.join("成片 1.mp4");
        fs::write(&output, b"movie").unwrap();
        let path = crate::clean_path(&output);
        let receipt = json!({"type":"result", "output_path":path,"bytes":5,
            "verifiedSha256":crate::media_sha256(&output).unwrap()});
        assert_eq!(
            verified_result(&path, receipt.clone(), true, true).unwrap(),
            receipt
        );
        assert!(verified_result(&path, receipt.clone(), false, false).is_err());
        for (key, value) in [
            ("bytes", json!(4)),
            ("output_path", json!("different.mp4")),
            ("verifiedSha256", Value::Null),
            ("type", json!("error")),
        ] {
            let mut wrong = receipt.clone();
            wrong[key] = value;
            assert!(verified_result(&path, wrong, true, false).is_err());
        }
        fs::write(&output, b"other").unwrap();
        assert!(verified_result(&path, receipt.clone(), true, true).is_err());
        fs::remove_file(&output).unwrap();
        assert!(verified_result(&path, receipt, true, false).is_err());
    }

    #[test]
    fn launch_failure_cleans_only_its_own_task_and_never_overwrites() {
        let temp = Temp::new();
        let cache = temp.0.join("cache");
        fs::create_dir(&cache).unwrap();
        let task = temp.0.join("task");
        let output = temp.0.join("file.mp4");
        let runtime = crate::RuntimePaths {
            root: temp.0.clone(),
            node: temp.0.join("missing-node"),
            ffmpeg: None,
            ffprobe: None,
            chromium: None,
            mlt_root: None,
            whisper_bin: None,
            whisper_model: None,
        };
        let job = json!({"kind":"timeline","schema_version":1,"timeline":{},"output":{"path":crate::clean_path(&output)}});
        let cmd = command(&runtime, &task, &cache, 1);
        let env: std::collections::HashMap<_, _> = cmd.get_envs().collect();
        for (key, path) in [
            ("LIKEAI_WORK_DIR", task.join("work")),
            ("LIKEAI_MEDIA_CACHE_DIR", cache.clone()),
            ("TMPDIR", task.join("tmp")),
        ] {
            assert_eq!(env[std::ffi::OsStr::new(key)], Some(path.as_os_str()));
        }
        assert_eq!(
            env[std::ffi::OsStr::new("LIKEAI_EXPORT_QUEUE_SLOT")],
            Some(std::ffi::OsStr::new("1"))
        );
        assert!(cmd.get_args().any(|arg| arg == "--background-export"));
        let run = |slot, stop| {
            render(
                &runtime,
                &job,
                &task,
                &cache,
                slot,
                &AtomicBool::new(stop),
                |_| panic!(),
            )
        };
        assert!(run(2, false).is_err());
        assert!(run(1, true).is_err());
        assert!(run(0, false).is_err());
        assert!(!task.exists());
        assert!(cache.is_dir());
        fs::create_dir(&task).unwrap();
        fs::write(task.join("job.json"), b"other").unwrap();
        assert!(run(0, false).is_err());
        assert_eq!(fs::read(task.join("job.json")).unwrap(), b"other");
        fs::remove_dir_all(&task).unwrap();
        fs::write(&output, b"keep").unwrap();
        assert!(run(0, false).is_err());
        assert_eq!(fs::read(&output).unwrap(), b"keep");
        assert!(!task.exists());
    }
}
