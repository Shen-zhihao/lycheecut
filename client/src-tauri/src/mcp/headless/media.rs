use super::access::{bundled_tool, resources, Grant};
use crate::{
    local_media::grant::{self, PinnedObject},
    movie_receipt, storage,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    os::unix::{
        fs::{DirBuilderExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use uuid::Uuid;

const FAILED: &str = "media_failed";
const VERIFY: &str = "verification_failed";
const DENIED: &str = "permission_denied";
// Base64 后为 30,000 字节，正文和 structuredContent 各写一份，另给请求 ID、元数据和换行留空间。
const PREVIEW_CHUNK_BYTES: u64 = 22_500;
const TOOL_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

pub(super) struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) struct Product {
    pub data: Value,
    work: Scratch,
}

impl Product {
    pub fn movie(&self) -> PathBuf {
        self.work.0.join("movie.mp4")
    }

    pub fn evidence(&self) -> Result<Evidence, &'static str> {
        let frames = self.data["frames"]
            .as_u64()
            .filter(|frames| *frames > 0 && *frames <= 432000)
            .ok_or(VERIFY)?;
        let samples = self.data["audioSamples"]
            .as_u64()
            .filter(|samples| *samples > 0 && samples.abs_diff(frames * 1600) <= 1920)
            .ok_or(VERIFY)?;
        let digest = self.data["digest"]
            .as_str()
            .filter(|raw| raw.len() == 64 && raw.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .ok_or(VERIFY)?;
        if self.data["fullDecode"] != true {
            return Err(VERIFY);
        }
        Ok(Evidence {
            frames,
            samples,
            digest: digest.to_owned(),
            subtitles: self.data["subtitles"].as_bool().ok_or(VERIFY)?,
        })
    }
}

#[derive(PartialEq, Eq)]
pub(super) struct Evidence {
    pub frames: u64,
    pub samples: u64,
    pub subtitles: bool,
    pub digest: String,
}

impl Evidence {
    pub fn matches(&self, file: &Path) -> bool {
        movie_receipt::matches_movie(file, &self.digest).unwrap_or(false)
    }
    pub fn public(&self) -> Value {
        json!({"frames":self.frames,"audioSamples":self.samples,"subtitles":self.subtitles,"fullDecode":true})
    }
}

pub(super) struct Preview {
    pub stamp: grant::FileStamp,
    pub id: Uuid,
    pub data: Product,
    pub evidence: Evidence,
}

impl Preview {
    pub fn local_file(&self) -> Result<Value, &'static str> {
        let path = self.data.movie();
        let file = grant::open_storage_file(&path).map_err(|_| VERIFY)?;
        if grant::storage_stamp(&file).map_err(|_| VERIFY)? != self.stamp
            || !self.evidence.matches(&path)
        {
            return Err(VERIFY);
        }
        let bytes = file.metadata().map_err(|_| VERIFY)?.len();
        Ok(json!({"path":path,"mimeType":"video/mp4","bytes":bytes,"expiresInSeconds":7200}))
    }

    pub fn read(&self, offset: u64) -> Result<Value, &'static str> {
        let path = self.data.movie();
        let mut file = grant::open_storage_file(&path).map_err(|_| VERIFY)?;
        if grant::storage_stamp(&file).map_err(|_| VERIFY)? != self.stamp {
            return Err(VERIFY);
        }
        let length = file.metadata().map_err(|_| VERIFY)?.len();
        if offset >= length {
            return Err("invalid_input");
        }
        file.seek(SeekFrom::Start(offset)).map_err(|_| VERIFY)?;
        let mut buffer = vec![0; (length - offset).min(PREVIEW_CHUNK_BYTES) as usize];
        file.read_exact(&mut buffer).map_err(|_| VERIFY)?;
        let next = offset + buffer.len() as u64;
        if grant::storage_stamp(&file).map_err(|_| VERIFY)? != self.stamp
            || (next == length && !self.evidence.matches(&path))
        {
            return Err(VERIFY);
        }
        Ok(
            json!({"previewId":self.id,"mimeType":"video/mp4","bytes":length,"data":STANDARD.encode(buffer),"nextOffset":(next<length).then_some(next)}),
        )
    }
}

pub(super) fn output_folder(
    path: &Path,
    access: &Grant,
    config: &storage::StorageConfig,
) -> Result<fs::File, &'static str> {
    checked_folder(
        path,
        access.output.as_ref().ok_or("output_not_granted")?,
        config,
    )
}

pub(super) fn checked_folder(
    path: &Path,
    output: &grant::ObjectId,
    config: &storage::StorageConfig,
) -> Result<fs::File, &'static str> {
    if !path.is_absolute()
        || path.extension().and_then(|name| name.to_str()) != Some("mp4")
        || path.file_name().is_none()
    {
        return Err("invalid_input");
    }
    let directory = path.parent().ok_or("invalid_input")?;
    if config.roots().any(|root| path.starts_with(root)) {
        return Err("output_in_workspace");
    }
    let pinned = PinnedObject::pin(directory, true).map_err(|_| "output_unavailable")?;
    if output != pinned.identity() {
        return Err("output_directory_mismatch");
    }
    let opened = grant::open_storage_file(directory).map_err(|_| "output_unavailable")?;
    if grant::storage_identity_file(&opened).map_err(|_| "output_unavailable")?
        != *pinned.identity()
    {
        return Err("output_directory_changed");
    }
    pinned.check().map_err(|_| "output_directory_changed")?;
    Ok(opened)
}

pub(super) fn publish(
    product: &Product,
    path: &Path,
    access: &Grant,
    config: &storage::StorageConfig,
) -> Result<Evidence, &'static str> {
    publish_to(
        product,
        path,
        access.output.as_ref().ok_or("output_not_granted")?,
        config,
        || Ok(()),
    )
}

pub(super) fn publish_to<Guard>(
    product: &Product,
    path: &Path,
    output: &grant::ObjectId,
    config: &storage::StorageConfig,
    check: impl FnOnce() -> Result<Guard, &'static str>,
) -> Result<Evidence, &'static str> {
    let evidence = product.evidence()?;
    if !evidence.matches(&product.movie()) {
        return Err(VERIFY);
    }
    let file = grant::open_storage_file(&product.movie()).map_err(|_| VERIFY)?;
    let directory = checked_folder(path, output, config)?;
    let guard = check()?;
    grant::publish_file(&file, &directory, path.file_name().ok_or(DENIED)?).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "output_exists"
        } else {
            "export_failed"
        }
    })?;
    drop(guard);
    if !evidence.matches(path) {
        return Err("operation_unconfirmed");
    }
    Ok(evidence)
}

pub(super) struct Runtime {
    root: PathBuf,
    node: PathBuf,
    worker: PathBuf,
    ffmpeg: PathBuf,
    model: PathBuf,
}

impl Runtime {
    pub fn resolve(config: &storage::StorageConfig) -> Result<Self, &'static str> {
        let root = resources()?.canonicalize().map_err(|_| "not_ready")?;
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let dev = cfg!(debug_assertions);
        let worker = if dev {
            repo.join("packages/renderer/headlessEdit.cjs")
        } else {
            root.join("packages/renderer/headlessEdit.cjs")
        };
        let mut ffmpeg = root.join("bin/ffmpeg");
        if dev {
            let local = repo.join("runtime/toolchain/ffmpeg/osxexperts-9.1-arm64/bin/ffmpeg");
            if cfg!(target_arch = "aarch64") && local.is_file() {
                ffmpeg = local;
            }
        }
        let mut model =
            Path::new(&config.active_root).join("cache/media-prepared/whisper/ggml-small-q5_1.bin");
        if dev && !model.is_file() {
            model = repo.join("runtime/toolchain/whisper/v1.9.6/models/ggml-small-q5_1.bin");
        }
        let node = root.join("bin/node");
        if !worker.is_file()
            || !node.is_file()
            || !ffmpeg.is_file()
            || !root.join("bin/ffprobe").is_file()
        {
            return Err("not_ready");
        }
        Ok(Self {
            root,
            node,
            worker,
            ffmpeg,
            model,
        })
    }
    pub fn transcription(&self) -> bool {
        self.model.is_file() && self.root.join("whisper/bin/whisper-cli").is_file()
    }
    pub fn rendering(&self) -> bool {
        self.rendering_for(false)
    }

    pub fn rendering_for(&self, subtitles: bool) -> bool {
        // 与实际工作进程使用同一组工具和最小环境，不能把宿主 PATH 当作已随包提供的能力。
        let executable = |path: &Path| {
            path.metadata()
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        };
        let Some(renderer) = self.worker.parent() else {
            return false;
        };
        if !executable(&self.node)
            || !executable(&self.ffmpeg)
            || !executable(&self.root.join("bin/ffprobe"))
            || !self.root.join("resource-manifest.json").is_file()
            || !renderer.join("timeline-run.cjs").is_file()
            || !renderer.join("clipRender.cjs").is_file()
            || !renderer.join("wholeReview.cjs").is_file()
            || (subtitles
                && !renderer
                    .join("../templates/_shared/fonts/NotoSansSC-Variable.ttf")
                    .is_file())
        {
            return false;
        }
        let supports = |list: &str, names: &[&str]| {
            let Ok(output) = Command::new(&self.ffmpeg)
                .args(["-nostdin", "-hide_banner", list])
                .env_clear()
                .env("PATH", TOOL_PATH)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output()
            else {
                return false;
            };
            let entries = String::from_utf8_lossy(&output.stdout);
            output.status.success()
                && names.iter().all(|name| {
                    entries
                        .lines()
                        .any(|line| line.split_whitespace().nth(1) == Some(*name))
                })
        };
        let mlt = ["bin/melt", "melt", "Contents/MacOS/melt"]
            .iter()
            .any(|name| executable(&self.root.join("mlt").join(name)));
        // 核验始终需要 FFmpeg 解码；仅烧录字幕时要求 libass。
        let mut filters = vec!["scale"];
        if subtitles {
            filters.push("ass");
        }
        if !mlt {
            filters.extend([
                "color",
                "overlay",
                "fps",
                "trim",
                "tpad",
                "aresample",
                "apad",
                "atrim",
                "adelay",
                "amix",
                "alimiter",
            ]);
        }
        supports("-filters", &filters)
            && if !mlt {
                supports("-encoders", &["libx264", "aac"])
            } else {
                !subtitles || supports("-encoders", &["libx264"])
            }
    }

    pub fn run(
        self,
        config: &storage::StorageConfig,
        input: Value,
        live: impl Fn() -> bool,
    ) -> Result<Product, &'static str> {
        if !live() {
            return Err(DENIED);
        }
        let cache = storage::directory(config, "cache").map_err(|_| FAILED)?;
        let path = cache.join(format!("headless-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| FAILED)?;
        let work = Scratch(path.canonicalize().map_err(|_| FAILED)?);
        let node = bundled_tool("node")?;
        if self.node.canonicalize().ok() != node.canonicalize().ok() {
            return Err("not_ready");
        }
        let mut child = Command::new(node)
            .arg(&self.worker)
            .env_clear()
            .env("PATH", TOOL_PATH)
            .env("LIKEAI_WORK_DIR", &work.0)
            .env("LIKEAI_MEDIA_CACHE_DIR", work.0.join("cache"))
            .env("HOME", &work.0)
            .env("XDG_CACHE_HOME", work.0.join("cache"))
            .env("LIKEAI_FFMPEG", self.ffmpeg)
            .env("LIKEAI_FFPROBE", self.root.join("bin/ffprobe"))
            .env("LIKEAI_MLT_ROOT", self.root.join("mlt"))
            .env(
                "LIKEAI_WHISPER_BIN",
                self.root.join("whisper/bin/whisper-cli"),
            )
            .env("LIKEAI_WHISPER_MODEL", self.model)
            .env("TMPDIR", &work.0)
            .current_dir(&work.0)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| FAILED)?;
        let mut stdin = child.stdin.take().ok_or(FAILED)?;
        let stdout = child.stdout.take().ok_or(FAILED)?;
        let writer = thread::spawn(move || {
            serde_json::to_writer(&mut stdin, &input).is_ok() && stdin.flush().is_ok()
        });
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            stdout.take(16 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
            Ok::<_, std::io::Error>(bytes)
        });
        let start = Instant::now();
        let success = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.success(),
                Ok(None) if live() && start.elapsed() < Duration::from_secs(7200) => {
                    thread::sleep(Duration::from_millis(100))
                }
                _ => {
                    unsafe {
                        libc::killpg(child.id() as i32, libc::SIGKILL);
                    }
                    let _ = child.wait();
                    break false;
                }
            }
        };
        let written = writer.join().unwrap_or(false);
        let bytes = reader.join().map_err(|_| FAILED)?.map_err(|_| FAILED)?;
        if !success || !written || bytes.len() > 16 * 1024 * 1024 || !live() {
            return Err(FAILED);
        }
        let data: Value = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
        if !data.is_object() {
            return Err(FAILED);
        }
        if let Some(reason) = data["error"].as_str() {
            return Err(match reason {
                "no_changes" => "no_changes",
                "no_speech" => "no_speech",
                "not_ready" => "not_ready",
                "invalid_input" => "invalid_input",
                "snapshot_stale" => "snapshot_stale",
                _ => FAILED,
            });
        }
        Ok(Product { data, work })
    }
}

pub(super) struct Worker {
    pub operation: Uuid,
    pub job: Uuid,
    pub action: String,
    pub args: Value,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<Result<Product, &'static str>>>,
}

impl Worker {
    pub fn start(
        action: &str,
        operation: Uuid,
        args: &Value,
        config: storage::StorageConfig,
        input: Value,
        check: impl Fn() -> Result<(), &'static str> + Send + 'static,
    ) -> Result<Self, &'static str> {
        let runtime = Runtime::resolve(&config)?;
        if matches!(action, "render_preview" | "request_export") {
            let source = &input["source"];
            let subtitles = source["subtitles"] == true
                && source["editing"]["captions"]
                    .as_array()
                    .is_some_and(|rows| !rows.is_empty());
            if !runtime.rendering_for(subtitles) {
                return Err("not_ready");
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let handle = thread::Builder::new()
            .name("headless-edit".into())
            .spawn(move || {
                runtime.run(&config, input, || {
                    !cancelled.load(Ordering::Acquire) && check().is_ok()
                })
            })
            .map_err(|_| FAILED)?;
        Ok(Self {
            operation,
            job: Uuid::new_v4(),
            action: action.into(),
            args: args.clone(),
            stop,
            handle: Some(handle),
        })
    }
    pub fn ready(&self) -> bool {
        self.handle.as_ref().is_some_and(JoinHandle::is_finished)
    }
    pub fn finish(&mut self) -> Result<Product, &'static str> {
        self.handle
            .take()
            .ok_or(FAILED)?
            .join()
            .map_err(|_| FAILED)?
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.handle.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::protocol::{self, Bridge};

    #[test]
    fn preview_chunk_fits_wire_limit_and_round_trips() {
        let directory = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("preview-wire-{}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let data = Product {
            data: Value::Null,
            work: Scratch(directory),
        };
        let bytes: Vec<u8> = (0..2 * PREVIEW_CHUNK_BYTES + 1).map(|i| i as u8).collect();
        fs::write(data.movie(), &bytes).unwrap();
        let preview = Preview {
            stamp: grant::storage_stamp(&grant::open_storage_file(&data.movie()).unwrap()).unwrap(),
            id: Uuid::new_v4(),
            evidence: Evidence {
                frames: 1,
                samples: 1600,
                subtitles: false,
                digest: crate::media_sha256(&data.movie()).unwrap(),
            },
            data,
        };

        // 合法的最长请求 ID，每个控制字符经过 JSON 转义需要 6 字节。
        let rpc_id = json!("\u{0001}".repeat(protocol::MAX_ID_BYTES));
        let mut joined = Vec::new();
        for part in 0..3 {
            let offset = part * PREVIEW_CHUNK_BYTES;
            let page = preview.read(offset).unwrap();
            assert_eq!(preview.read(offset).unwrap(), page);
            let reply = protocol::tool_result(Ok(page.clone()));
            let packet = Bridge::completion(rpc_id.clone(), reply);
            let wire_bytes = serde_json::to_vec(&packet).unwrap().len() + 1;
            eprintln!(
                "read_preview offset={offset}, wire={wire_bytes}/{}",
                protocol::MAX_BYTES
            );
            assert!(wire_bytes <= protocol::MAX_BYTES);
            // 超限时 completion 会换成一个短错误包，不能只检查最终字节数。
            assert_eq!(packet["result"]["isError"], false);
            assert_eq!(packet["result"]["structuredContent"], page);
            let text = packet["result"]["content"][0]["text"].as_str().unwrap();
            assert_eq!(serde_json::from_str::<Value>(text).unwrap(), page);
            let chunk = STANDARD.decode(page["data"].as_str().unwrap()).unwrap();
            joined.extend_from_slice(&chunk);
            assert_eq!(page["bytes"], bytes.len());
            if part < 2 {
                assert_eq!(chunk.len() as u64, PREVIEW_CHUNK_BYTES);
                assert_eq!(page["nextOffset"], joined.len());
            } else {
                assert_eq!(chunk.len(), 1);
                assert!(page["nextOffset"].is_null());
            }
        }
        assert!(joined == bytes);
        assert_eq!(
            preview.read(bytes.len() as u64).unwrap_err(),
            "invalid_input"
        );
    }
}
