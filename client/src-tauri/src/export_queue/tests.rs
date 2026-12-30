//! 队列状态机、历史隔离和生产渲染进程回归。所有文件只存在于测试生命周期。
use super::*;
use std::path::Path;
struct Tmp(PathBuf);
impl Tmp {
    fn new() -> Self {
        let p = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("lychee-q-test-{}", Uuid::new_v4()));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn lease(&self) -> Arc<fs::File> {
        Arc::new(fs::File::create(self.0.join(format!("{}.lock", Uuid::new_v4()))).unwrap())
    }
    fn scope(&self) -> Scope {
        Scope {
            session: "current".into(),
            file: self.0.join("records.json"),
        }
    }
    fn new_items(&self, n: usize) -> Vec<Entry> {
        let batch = Uuid::new_v4();
        let paths = Arc::new(Paths {
            runtime: runtime(),
            tasks: self.0.clone(),
            cache: self.0.join("cache"),
            folder: PinnedObject::pin(&self.0, true).unwrap(),
        });
        let lease = self.lease();
        (0..n)
            .map(|index| {
                let name = format!("task-{index}");
                let output = self.0.join(format!("{batch}-{index}.mp4"));
                Entry::new(
                    batch,
                    "project",
                    &name,
                    output,
                    paths.clone(),
                    json!({"kind":"timeline","editing":{"captions":[{"text":"PRIVATE"}]}}),
                    lease.clone(),
                )
            })
            .collect()
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap()
    }
}
fn runtime() -> RuntimePaths {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    RuntimePaths {
        node: root.join("client/build/resources/bin/node"),
        ffmpeg: std::env::var_os("LIKEAI_FFMPEG").map(PathBuf::from),
        ffprobe: std::env::var_os("LIKEAI_FFPROBE").map(PathBuf::from),
        mlt_root: std::env::var_os("LIKEAI_MLT_ROOT").map(PathBuf::from),
        root,
        chromium: None,
        whisper_bin: None,
        whisper_model: None,
    }
}
#[test]
fn parallel_pause_promote_resume_and_cancel_are_task_scoped() {
    let temp = Tmp::new();
    let mut q = Ledger::open(temp.scope()).unwrap();
    let entries = temp.new_items(4);
    let ids = entries.iter().map(|e| e.row.id).collect::<Vec<_>>();
    q.add(entries).unwrap();
    let first = q.claim().unwrap();
    let second = q.claim().unwrap();
    assert_eq!(first.id, ids[0]);
    assert_eq!(second.id, ids[1]);
    assert_ne!(first.slot, second.slot);
    assert!(q.claim().is_none());
    q.control(Action::Pause, Some(first.id), None).unwrap();
    assert!(first.stop.load(Ordering::Acquire));
    assert!(!second.stop.load(Ordering::Acquire));
    q.finish(first.id, Err("cancelled".into()));
    assert_eq!(q.find(first.id).unwrap().row.status, Status::Paused);
    q.control(Action::First, Some(ids[3]), None).unwrap();
    let promoted = q.claim().unwrap();
    assert_eq!(promoted.id, ids[3]);
    q.control(Action::Cancel, Some(ids[2]), None).unwrap();
    assert_eq!(q.find(ids[2]).unwrap().row.status, Status::Cancelled);
    q.control(Action::Resume, Some(first.id), None).unwrap();
    q.control(Action::Serial, None, None).unwrap();
    q.finish(second.id, Err("媒体错误".into()));
    assert!(q.claim().is_none());
    q.control(Action::PauseAll, None, None).unwrap();
    q.finish(promoted.id, Err("媒体错误".into()));
    assert!(q.claim().is_none());
    q.control(Action::ResumeAll, None, None).unwrap();
    assert_eq!(q.claim().unwrap().id, first.id);
    q.control(Action::Cancel, Some(first.id), None).unwrap();
    q.finish(first.id, Err("cancelled".into()));
    assert_eq!(q.find(first.id).unwrap().row.status, Status::Cancelled);
    assert!(q
        .control(Action::Retry, Some(first.id), Some(temp.lease()))
        .is_err());
    q.control(Action::Retry, Some(second.id), Some(temp.lease()))
        .unwrap();
    assert_eq!(q.claim().unwrap().id, second.id);
}
#[test]
fn restart_recovers_only_history_never_jobs_or_authorizations() {
    let temp = Tmp::new();
    let mut q = Ledger::open(temp.scope()).unwrap();
    q.add(temp.new_items(3)).unwrap();
    let job = q.claim().unwrap();
    let dest = q.find(job.id).unwrap().path.clone();
    fs::write(&dest, b"movie").unwrap();
    q.finish(
        job.id,
        Ok(json!({"bytes":5,"verifiedSha256":crate::media_sha256(&dest).unwrap()})),
    );
    q.persist();
    let original = fs::read_to_string(temp.scope().file).unwrap();
    assert!(!original.contains("PRIVATE"));
    let mut restored = Ledger::open(temp.scope()).unwrap();
    assert!(!restored.busy());
    assert!(restored.claim().is_none());
    let snap = restored.snapshot();
    assert_eq!(snap.items.len(), 3);
    assert_eq!(
        snap.items
            .iter()
            .filter(|row| row.status == Status::Interrupted)
            .count(),
        2
    );
    assert!(snap.items.iter().all(|row| !row.retryable));
    assert!(!serde_json::to_string(&snap)
        .unwrap()
        .contains(temp.0.to_str().unwrap()));
    restored.control(Action::Clear, None, None).unwrap();
    assert!(restored.snapshot().items.is_empty());
    assert_eq!(fs::read(dest).unwrap(), b"movie");
}
#[test]
fn retries_dont_overwrite_and_clearing_history_keeps_live_items() {
    let temp = Tmp::new();
    let mut q = Ledger::open(temp.scope()).unwrap();
    q.add(temp.new_items(2)).unwrap();
    let j = q.claim().unwrap();
    q.finish(j.id, Err("测试错误".into()));
    let target = q.find(j.id).unwrap().path.clone();
    fs::write(&target, b"external").unwrap();
    assert!(q
        .control(Action::Retry, Some(j.id), Some(temp.lease()))
        .is_err());
    q.control(Action::Clear, None, None).unwrap();
    assert_eq!(q.snapshot().items.len(), 1);
    assert_eq!(fs::read(target).unwrap(), b"external");
}
// 本机可选的全流程验证。正式工程只读，唯一输出目录由本例独占。
#[cfg(target_os = "macos")]
#[test]
fn background_batch_exports_real_media_while_foreground_remains_free() {
    use std::collections::HashSet;
    use std::time::Instant;
    let temp = Tmp::new();
    let paths = runtime();
    if !paths.node.is_file() || paths.ffmpeg.is_none() {
        assert_ne!(
            std::env::var("LIKEAI_REQUIRE_MEDIA_TESTS").as_deref(),
            Ok("1"),
            "缺少本机媒体组件"
        );
        return;
    }
    let real = std::env::var_os("LYCHEECUT_QUEUE_FIXTURE").map(PathBuf::from);
    let input = temp.0.join("口播.mp4");
    let review = std::env::var_os("LYCHEECUT_QUEUE_JOB");
    let from_review = review.is_some() && real.is_some();
    if from_review {
        fs::copy(real.as_ref().unwrap(), &input).unwrap();
    } else {
        let mut ffmpeg = std::process::Command::new(paths.ffmpeg.as_ref().unwrap());
        ffmpeg.args(["-nostdin", "-v", "error"]);
        if let Some(path) = &real {
            ffmpeg.args(["-ss", "30", "-i"]).arg(path).args([
                "-t",
                "24",
                "-vf",
                "fps=30,format=yuv420p,setsar=1",
            ]);
        } else {
            ffmpeg.args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=320x180:r=30:d=3",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=770:duration=3:sample_rate=48000",
            ]);
        }
        assert!(ffmpeg
            .args([
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-x264-params",
                "colorprim=bt709:transfer=bt709:colormatrix=bt709",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "aac"
            ])
            .arg(&input)
            .status()
            .unwrap()
            .success());
    }
    let root = temp.0.join("space");
    fs::create_dir(&root).unwrap();
    let cfg = storage::StorageConfig::local_workspace(&root, true).unwrap();
    let tasks = storage::directory(&cfg, "tasks").unwrap();
    let cache = storage::directory(&cfg, "cache").unwrap();
    let folder = temp.0.join("成片");
    fs::create_dir(&folder).unwrap();
    let (w, h, frames) = if real.is_some() {
        (1920, 1080, 720)
    } else {
        (320, 180, 90)
    };
    let mut snapshot = json!({"kind":"timeline","schema_version":1,"timeline":{"version":1,"width":w,"height":h,"fps":30,"tracks":[{"id":"v1","kind":"video"}],"clips":[{"track":"v1","asset":"source","id":"shot","start":0,"in":0,"duration":frames,"volume_db":0,"fade_in":0,"fade_out":0}]},"assets":{"source":{"path":crate::clean_path(&input),"kind":"video"}},"subtitles":true,"editing":{"captions":[{"start":0.25,"end":2,"text":"测试原稿"}]},"output":{"path":""}});
    if let Some(job_path) = review.filter(|_| from_review) {
        snapshot = serde_json::from_slice(&fs::read(job_path).unwrap()).unwrap();
        let assets = snapshot["assets"].as_object_mut().unwrap();
        assert_eq!(assets.len(), 1);
        let asset = assets.values_mut().next().unwrap();
        assert_eq!(asset["sha256"], media_sha256(&input).unwrap());
        asset["path"] = json!(crate::clean_path(&input));
    }
    let unmodified = snapshot.clone();
    let mut items = Vec::new();
    for (label, width, height, profile) in [
        (
            "抖音",
            if real.is_some() { 1080 } else { 180 },
            if real.is_some() { 1920 } else { 320 },
            Value::Null,
        ),
        (
            "小红书",
            if real.is_some() { 1080 } else { 180 },
            if real.is_some() { 1440 } else { 240 },
            Value::Null,
        ),
        (
            "横版",
            w,
            h,
            json!({"kind":"video","codec":"hevc","container":"mp4","encoder":"auto","fps":25,"audio":"aac"}),
        ),
        ("配音", w, h, json!({"kind":"audio","codec":"wav"})),
        ("字幕", w, h, json!({"kind":"subtitles","format":"srt"})),
    ] {
        let mut job = snapshot.clone();
        job["delivery"] =
            json!({"width":width,"height":height,"x":0.5,"y":0.5,"start":0,"end":frames});
        if !profile.is_null() {
            job["delivery"]["profile"] = profile;
        }
        items.push(prepare::Input {
            job,
            label: label.into(),
        });
    }
    if real.is_none() {
        let mut job = snapshot.clone();
        job["timeline"]["clips"][0]["effects"] = json!({"opacity":50});
        job["delivery"] = json!({"width":160,"height":90,"x":0.5,"y":0.5,"start":0,"end":frames,
            "profile":{"kind":"video","codec":"prores4444","container":"mov","encoder":"cpu","fps":30,"audio":"pcm"}});
        items.push(prepare::Input {
            job,
            label: "透明母版".into(),
        });
    }
    let expected_count = items.len();
    let prepared = prepare::prepare(
        items,
        &cfg,
        &HashSet::new(),
        &HashSet::from([input.clone()]),
    )
    .unwrap();
    let files = Arc::new(Paths {
        runtime: paths,
        tasks: tasks.clone(),
        cache: cache.clone(),
        folder: PinnedObject::pin(&folder, true).unwrap(),
    });
    let batch = Uuid::new_v4();
    let lease = temp.lease();
    let mut entries = Vec::new();
    for task in prepared {
        let dest = prepare::destination(&folder, "实测", &task.label, Uuid::new_v4())
            .unwrap()
            .with_extension(&task.extension);
        entries.push(Entry::new(
            batch,
            "实测",
            &task.label,
            dest,
            files.clone(),
            task.job,
            lease.clone(),
        ));
    }
    let queue = Queue::default();
    let key = temp.scope();
    queue.with_book(&key, |q| q.add(entries)).unwrap();
    // 前台持有原来的独占渲染锁时，两路后台仍应能渲染，任务不争夺前台的回执。
    fs::write(
        cache.join("heavy.lock"),
        json!({"pid":std::process::id(),"created":ledger::now()}).to_string(),
    )
    .unwrap();
    let start = Instant::now();
    queue.schedule();
    snapshot["editing"]["captions"][0]["text"] = json!("排队后修改");
    let mut overlap = false;
    loop {
        let rows = queue.with_book(&key, |q| Ok(q.snapshot().items)).unwrap();
        let running = rows.iter().filter(|e| e.status == Status::Running).count();
        assert!(running <= 2);
        overlap |= running == 2
            && rows
                .iter()
                .filter(|e| e.status == Status::Running && e.stage.as_deref() != Some("prepare"))
                .count()
                == 2;
        if !rows.iter().any(|e| e.status.active()) {
            break;
        }
        if start.elapsed() > Duration::from_secs(200) {
            queue.shutdown();
            panic!("队列未结束");
        }
        thread::sleep(Duration::from_millis(25));
    }
    let saved = Ledger::open(key).unwrap();
    assert_eq!(saved.entries.len(), expected_count);
    assert!(!saved.busy());
    for e in saved.entries {
        eprintln!(
            "[queue] {} {:?} bytes={:?} elapsed={}ms",
            e.row.label,
            e.row.status,
            e.row.bytes,
            e.row.finished_at.unwrap() - e.row.created_at
        );
        assert_eq!(e.row.status, Status::Completed, "{:?}", e.row.message);
        assert_eq!(e.hash.unwrap(), media_sha256(&e.path).unwrap());
        if e.row.label == "字幕" {
            let rendered = fs::read_to_string(&e.path).unwrap();
            let captions = unmodified["editing"]["captions"].as_array().unwrap();
            for c in captions {
                assert!(rendered.contains(c["text"].as_str().unwrap()));
            }
            assert!(!rendered.contains("排队后修改"));
            eprintln!("[queue] {} saved captions matched", captions.len());
        } else {
            let data = std::process::Command::new(files.runtime.ffprobe.as_ref().unwrap())
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_name,codec_tag_string,pix_fmt,width,height,nb_frames,duration",
                    "-of",
                    "json",
                ])
                .arg(&e.path)
                .output()
                .unwrap();
            assert!(data.status.success());
            let meta: Value = serde_json::from_slice(&data.stdout).unwrap();
            let first = &meta["streams"][0];
            if e.row.label == "配音" {
                assert_eq!(first["codec_name"], "pcm_s24le");
            } else {
                let n = if e.row.label == "横版" {
                    frames * 25 / 30
                } else {
                    frames
                };
                assert_eq!(first["nb_frames"], n.to_string());
                if e.row.label == "横版" {
                    assert_eq!(first["codec_name"], "hevc");
                } else if e.row.label == "透明母版" {
                    assert_eq!(e.path.extension().unwrap(), "mov");
                    assert_eq!(first["codec_tag_string"], "ap4h");
                    assert!(first["pix_fmt"].as_str().unwrap().starts_with("yuva444p"));
                    assert_eq!(meta["streams"][1]["codec_name"], "pcm_s24le");
                    assert!(e.row.quality.is_some());
                    let alpha = std::process::Command::new(files.runtime.ffmpeg.as_ref().unwrap())
                        .args(["-v", "error", "-nostdin", "-i"])
                        .arg(&e.path)
                        .args([
                            "-vf",
                            "alphaextract,scale=1:1,format=gray",
                            "-frames:v",
                            "1",
                            "-f",
                            "rawvideo",
                            "pipe:1",
                        ])
                        .output()
                        .unwrap();
                    assert!(alpha.status.success());
                    assert!(matches!(alpha.stdout.as_slice(), [124..=131]));
                } else {
                    assert_eq!(
                        first["height"].as_i64().unwrap()
                            * if e.row.label == "抖音" { 9 } else { 3 },
                        first["width"].as_i64().unwrap()
                            * if e.row.label == "抖音" { 16 } else { 4 }
                    );
                }
            }
            eprintln!("[queue] {meta}");
        }
    }
    assert!(cache.join("heavy.lock").exists());
    assert_eq!(fs::read_dir(&tasks).unwrap().count(), 0);
    eprintln!(
        "[queue] parallel progress={} batch={}ms",
        overlap,
        start.elapsed().as_millis()
    );
    if real.is_some() {
        assert!(overlap);
    }
    if from_review {
        // 进程内切换到同一份已转写工程，在真实渲染进程里暂停第一段，随后重用分段。
        let paused_file = folder.join("resume.mp4");
        let mut paused_job = unmodified.clone();
        paused_job["output"] = json!({"path":crate::clean_path(&paused_file)});
        let stop = AtomicBool::new(false);
        let part = runner::render(
            &files.runtime,
            &paused_job,
            &tasks.join("pause"),
            &cache,
            0,
            &stop,
            |v| {
                if v["completed_chunks"].as_u64() == Some(1) {
                    stop.store(true, Ordering::Release);
                }
            },
        );
        assert!(part.is_err() && stop.load(Ordering::Acquire) && !paused_file.exists());
        let resumed = runner::render(
            &files.runtime,
            &paused_job,
            &tasks.join("resume"),
            &cache,
            0,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        assert!(resumed["reused_chunks"].as_u64().unwrap() > 0);
        assert_eq!(resumed["verifiedFrames"], frames);
        let cancel_file = folder.join("cancel.mov");
        let mut cancelled = unmodified;
        cancelled["output"] = json!({"path":crate::clean_path(&cancel_file)});
        cancelled["delivery"] = json!({"width":w,"height":h,"start":0,"end":frames,"x":0.5,"y":0.5,"profile":{"kind":"video","codec":"prores","container":"mov","fps":30,"audio":"pcm","encoder":"cpu"}});
        let abort = AtomicBool::new(false);
        let stopped = runner::render(
            &files.runtime,
            &cancelled,
            &tasks.join("cancel"),
            &cache,
            1,
            &abort,
            |v| {
                if v["stage"] == "delivery-encode" {
                    abort.store(true, Ordering::Release);
                }
            },
        );
        assert!(stopped.is_err() && abort.load(Ordering::Acquire) && !cancel_file.exists());
        assert_eq!(fs::read_dir(&tasks).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 6);
        eprintln!(
            "[queue] pause/resume verified frames={} reused={}/{}; cancel left no file",
            frames, resumed["reused_chunks"], resumed["total_chunks"]
        );
    }
}

#[test]
fn queue_capacity_never_blocks_completed_history_and_live_jobs_survive_trimming() {
    let tmp = Tmp::new();
    let mut q = Ledger::open(tmp.scope()).unwrap();
    q.add(tmp.new_items(24)).unwrap();
    q.add(tmp.new_items(24)).unwrap();
    assert!(q.add(tmp.new_items(1)).is_err());
    let known = tmp.0.join("history.mp4");
    fs::write(&known, b"record").unwrap();
    let records = (0..104)
        .map(|i| Entry::saved("前台", known.clone(), 6, Some("a".repeat(64)), i))
        .collect();
    q.add(records).unwrap();
    let items = q.snapshot().items;
    assert_eq!(items.len(), 148);
    assert_eq!(items.iter().filter(|r| r.status.active()).count(), 48);
    q.control(Action::Clear, None, None).unwrap();
    assert_eq!(q.snapshot().items.len(), 48);
    assert!(known.is_file());
}
#[test]
fn workspace_boundaries_block_cross_session_writes_and_retry_after_restart() {
    let tmp = Tmp::new();
    let q = Queue::default();
    let a = tmp.scope();
    let b = Scope {
        session: "new".into(),
        file: tmp.0.join("other.json"),
    };
    q.with_book(&a, |book| book.add(tmp.new_items(1))).unwrap();
    assert!(q.with_book(&b, |book| Ok(book.snapshot())).is_err());
    let id = q
        .with_book(&a, |book| {
            let task = book.claim().unwrap();
            book.finish(task.id, Err("错误".into()));
            Ok(task.id)
        })
        .unwrap();
    assert!(!q.busy());
    assert!(q
        .with_book(&b, |book| Ok(book.snapshot()))
        .unwrap()
        .items
        .is_empty());
    assert!(q
        .with_book(&b, |book| book.control(
            Action::Retry,
            Some(id),
            Some(tmp.lease())
        ))
        .is_err());
    let item = q
        .with_book(&a, |book| Ok(book.snapshot()))
        .unwrap()
        .items
        .pop()
        .unwrap();
    assert_eq!(item.status, Status::Failed);
    assert!(!item.retryable);
    assert!(q
        .with_book(&a, |book| book.control(
            Action::Retry,
            Some(id),
            Some(tmp.lease())
        ))
        .is_err());
}
#[test]
fn failed_job_does_not_stop_the_next_one_or_reuse_its_progress() {
    let tmp = Tmp::new();
    let mut q = Ledger::open(tmp.scope()).unwrap();
    q.add(tmp.new_items(2)).unwrap();
    let failed = q.claim().unwrap();
    let id = failed.id;
    q.find(id)
        .unwrap()
        .progress(&json!({"stage":"segment-render","percent":62,"backend":"cpu"}));
    q.finish(id, Err("测试失败".into()));
    let next = q.claim().unwrap();
    assert_ne!(next.id, id);
    q.control(Action::Retry, Some(id), Some(tmp.lease()))
        .unwrap();
    let retry = q.claim().unwrap();
    assert_eq!(retry.id, id);
    assert!(q.find(id).unwrap().row.percent.is_none());
    assert!(q.find(id).unwrap().row.message.is_none());
    assert!(q
        .control(Action::Retry, Some(id), Some(tmp.lease()))
        .is_err());
    assert!(!retry.stop.load(Ordering::Acquire));
}

fn quality_sample(score: u8) -> Value {
    json!({"version":1,"score":score,"frames":90,"fps":30,"offset":0,"checks":["picture"],
        "issues":[{"kind":"black_frames","severity":"warning","startFrame":89,"endFrame":90}],"truncated":false})
}

fn quality_receipt(path: &Path, score: u8) -> Value {
    json!({"type":"result","output_path":crate::clean_path(path),"bytes":5,"verifiedSha256":"a".repeat(64),"verifiedFrames":90,"quality":quality_sample(score)})
}

#[test]
fn queue_quality_stays_with_the_published_task_and_survives_restart() {
    let tmp = Tmp::new();
    let mut q = Ledger::open(tmp.scope()).unwrap();
    q.add(tmp.new_items(4)).unwrap();
    let first = q.claim().unwrap();
    let second = q.claim().unwrap();
    let a = q.find(first.id).unwrap().path.clone();
    let b = q.find(second.id).unwrap().path.clone();
    q.finish(second.id, Ok(quality_receipt(&b, 73)));
    q.finish(first.id, Ok(quality_receipt(&a, 90)));
    let third = q.claim().unwrap();
    q.finish(third.id, Ok(quality_receipt(&a, 20)));
    let failed = q.claim().unwrap();
    q.find(failed.id)
        .unwrap()
        .progress(&quality_receipt(&a, 30));
    q.finish(failed.id, Err("failed".into()));
    let mut saved = Ledger::open(tmp.scope()).unwrap();
    for (id, score) in [(first.id, 90), (second.id, 73)] {
        let row = serde_json::to_value(&saved.find(id).unwrap().row).unwrap();
        assert_eq!(row["quality"], quality_sample(score));
    }
    for id in [third.id, failed.id] {
        assert!(serde_json::to_value(&saved.find(id).unwrap().row)
            .unwrap()
            .get("quality")
            .is_none());
    }
    let snapshot = serde_json::to_string(&saved.snapshot()).unwrap();
    assert!(!snapshot.contains("PRIVATE") && !snapshot.contains(tmp.0.to_str().unwrap()));
}

#[test]
fn foreground_quality_uses_verified_frames_original_offset_and_video_only() {
    let tmp = Tmp::new();
    let path = tmp.0.join("cut.MOV");
    let job = json!({"kind":"timeline","output":{"path":crate::clean_path(&path)},"delivery":{"start":9,"end":117,"profile":{"kind":"video","fps":25}}});
    let mut event = quality_receipt(&path, 83);
    event["quality"]["fps"] = json!(25);
    event["quality"]["offset"] = json!(9);
    let quality = crate::export_quality::sanitize_result(&job, &mut event).unwrap();
    assert_eq!(serde_json::to_value(&quality).unwrap(), event["quality"]);
    for (key, bad) in [
        ("type", json!("error")),
        ("output_path", json!("wrong.mov")),
        ("verifiedFrames", json!(91)),
        ("verifiedSha256", json!("bad")),
        ("quality", quality_sample(83)),
    ] {
        let mut wrong = event.clone();
        wrong[key] = bad;
        assert!(crate::export_quality::sanitize_result(&job, &mut wrong).is_none());
        assert!(wrong.get("quality").is_none());
    }
    for key in ["offset", "fps", "text"] {
        let mut wrong = event.clone();
        wrong["quality"][key] = if key == "fps" { json!(30) } else { json!(0) };
        assert!(crate::export_quality::sanitize_result(&job, &mut wrong).is_none());
        assert!(wrong.get("quality").is_none());
    }
    for kind in ["audio", "subtitles"] {
        let mut other = job.clone();
        other["delivery"]["profile"]["kind"] = json!(kind);
        assert!(crate::export_quality::for_result(&other, &event).is_none());
    }
}

#[test]
fn invalid_or_legacy_quality_does_not_block_valid_history() {
    let tmp = Tmp::new();
    let path = tmp.0.join("old.mp4");
    let old =
        serde_json::to_value(Entry::saved("saved", path, 5, Some("a".repeat(64)), 1)).unwrap();
    assert!(old["row"].get("quality").is_none());
    let mut unknown = old.clone();
    unknown["row"]["quality"] = quality_sample(78);
    unknown["row"]["quality"]["issues"][0]["path"] = json!("PRIVATE");
    let mut failed = old.clone();
    failed["row"]["status"] = json!("failed");
    failed["row"]["quality"] = quality_sample(88);
    fs::write(
        tmp.scope().file,
        serde_json::to_vec(&[old, unknown, failed]).unwrap(),
    )
    .unwrap();
    let q = Ledger::open(tmp.scope()).unwrap();
    assert_eq!(q.entries.len(), 3);
    assert!(q.entries.iter().all(|e| e.row.quality.is_none()));
    assert!(!serde_json::to_string(&q.snapshot())
        .unwrap()
        .contains("PRIVATE"));
}

#[test]
fn history_byte_limit_preserves_live_tasks_and_latest_quality() {
    let tmp = Tmp::new();
    let mut q = Ledger::open(tmp.scope()).unwrap();
    q.add(tmp.new_items(1)).unwrap();
    let mut report = quality_sample(100);
    report["issues"] = json!(vec![report["issues"][0].clone(); 40]);
    let records = (0..100)
        .map(|i| {
            let mut entry = Entry::saved(
                "saved",
                tmp.0.join(format!("{i}.mp4")),
                5,
                Some("a".repeat(64)),
                i,
            );
            entry.row.quality = crate::export_quality::validated(&report, 90);
            entry.row.finished_at = Some(i);
            entry.row.project_name = "x".repeat(20000);
            entry
        })
        .collect();
    q.add(records).unwrap();
    assert!(q.busy());
    assert!(q.entries.len() < 101);
    assert!(fs::metadata(tmp.scope().file).unwrap().len() <= 2_000_000);
    let saved = Ledger::open(tmp.scope()).unwrap();
    assert!(saved
        .entries
        .iter()
        .any(|e| e.row.file_name == "99.mp4" && e.row.quality.is_some()));
    assert!(saved.entries.iter().all(|e| e.row.file_name != "0.mp4"));
}
