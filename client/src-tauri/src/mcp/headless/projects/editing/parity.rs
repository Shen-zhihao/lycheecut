//! 无界面请求只使用本次快照的临时编号。返回候选、审片和切点信息时剔除内部字段。
use super::*;
use std::collections::HashSet;

pub(super) fn resolve_clip(
    document: &Document,
    snapshot: Uuid,
    reference: &Value,
) -> Result<String, &'static str> {
    let value = reference.as_str().ok_or(INVALID)?;
    let (prefix, index) = value.rsplit_once('-').ok_or(INVALID)?;
    let n = index.parse::<usize>().map_err(|_| INVALID)?;
    if n.to_string() != index {
        return Err(INVALID);
    }
    if uuid(&json!(prefix))? != snapshot {
        return Err(STALE);
    }
    document.timeline()?["clips"]
        .get(n)
        .and_then(|clip| clip["id"].as_str())
        .map(str::to_owned)
        .ok_or(STALE)
}

pub(super) fn splits(active: &Active, args: &Value) -> Reply {
    fields(args, &["snapshotId", "operationId", "clipId", "frames"])?;
    let id = resolve_clip(&active.document, active.snapshot, &args["clipId"])?;
    let frames = args["frames"]
        .as_array()
        .filter(|rows| (1..=20).contains(&rows.len()))
        .ok_or(INVALID)?;
    let mut used = HashSet::new();
    for value in frames {
        let frame = value
            .as_u64()
            .filter(|frame| (1..108000).contains(frame))
            .ok_or(INVALID)?;
        if !used.insert(frame) {
            return Err(INVALID);
        }
    }
    Ok(json!({"clipId":id,"frames":frames}))
}

pub(super) fn changes(active: &Active, args: &Value) -> Reply {
    fields(args, &["snapshotId", "operationId", "changes"])?;
    let mut rows = args["changes"]
        .as_array()
        .filter(|rows| (1..=20).contains(&rows.len()))
        .cloned()
        .ok_or(INVALID)?;
    for item in &mut rows {
        let action = item["type"].as_str().ok_or(INVALID)?;
        match action {
            "caption" => {
                fields(item, &["type", "captionId", "text"])?;
                if !item["text"]
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= 500)
                {
                    return Err(INVALID);
                }
            }
            "cut" => fields(item, &["type", "captionId"])?,
            "overlay" | "volume" => {
                if action == "overlay" {
                    fields(item, &["type", "clipId", "captionId"])?;
                } else {
                    fields(item, &["type", "clipId", "volumeDb"])?;
                    if !item["volumeDb"]
                        .as_i64()
                        .is_some_and(|db| (-60..=12).contains(&db))
                    {
                        return Err(INVALID);
                    }
                }
                item["clipId"] = json!(resolve_clip(
                    &active.document,
                    active.snapshot,
                    &item["clipId"]
                )?);
            }
            "grade" | "title" | "transition" | "keyframe" => {
                let id = resolve_clip(&active.document, active.snapshot, &item["clipId"])?;
                match action {
                    "grade" => {
                        fields(item, &["type", "clipId", "look", "intensity"])?;
                        if !matches!(
                            item["look"].as_str(),
                            Some("neutral" | "cinema" | "warm" | "cool" | "mono")
                        ) || !item["intensity"].as_u64().is_some_and(|v| v <= 100)
                        {
                            return Err(INVALID);
                        }
                    }
                    "title" => {
                        fields(item, &["type", "clipId", "text", "preset"])?;
                        if !matches!(item["preset"].as_str(), Some("title" | "price" | "badge"))
                            || !item["text"].as_str().is_some_and(|text| {
                                !text.trim().is_empty()
                                    && text.chars().count() <= 60
                                    && !text.chars().any(char::is_control)
                            })
                        {
                            return Err(INVALID);
                        }
                    }
                    "transition" => {
                        fields(item, &["type", "clipId", "style", "frames"])?;
                        if !matches!(item["style"].as_str(), Some("dissolve" | "wipe" | "black"))
                            || !item["frames"]
                                .as_u64()
                                .is_some_and(|frames| (1..=60).contains(&frames))
                        {
                            return Err(INVALID);
                        }
                    }
                    _ => {
                        fields(item, &["type", "clipId", "channel", "frame", "value"])?;
                        let range = match item["channel"].as_str() {
                            Some("x" | "y") => -100.0..=100.0,
                            Some("rotation") => -360.0..=360.0,
                            Some("scale") => 10.0..=300.0,
                            Some("opacity") => 0.0..=100.0,
                            _ => return Err(INVALID),
                        };
                        let duration = active.document.timeline()?["clips"]
                            .as_array()
                            .and_then(|items| items.iter().find(|clip| clip["id"] == id))
                            .and_then(|clip| clip["duration"].as_u64())
                            .ok_or(STALE)?;
                        if !item["value"].as_f64().is_some_and(|v| range.contains(&v))
                            || !item["frame"]
                                .as_u64()
                                .is_some_and(|v| v < duration && v < 108000)
                        {
                            return Err(INVALID);
                        }
                    }
                }
                item["clipId"] = json!(id);
            }
            "cut_words" => {
                fields(item, &["type", "reason", "wordIds", "transcriptId"])?;
                if Some(uuid(&item["transcriptId"])?)
                    != active.editing.speech.as_ref().map(|(id, _)| *id)
                {
                    return Err(STALE);
                }
                if !matches!(
                    item["reason"].as_str(),
                    Some("filler" | "retake" | "repetition" | "tangent")
                ) || !item["wordIds"].as_array().is_some_and(|ids| {
                    (1..=100).contains(&ids.len()) && ids.iter().all(|id| ordinal(id, 'w', 5))
                }) {
                    return Err(INVALID);
                }
            }
            _ => return Err(INVALID),
        }
        if item.get("captionId").is_some_and(|id| !ordinal(id, 's', 4)) {
            return Err(INVALID);
        }
    }
    Ok(json!({"changes":rows}))
}
pub(super) fn ordinal(value: &Value, prefix: char, max: usize) -> bool {
    value
        .as_str()
        .and_then(|id| id.strip_prefix(prefix))
        .is_some_and(|n| {
            !n.is_empty()
                && n.len() <= max
                && !n.starts_with('0')
                && n.bytes().all(|b| b.is_ascii_digit())
        })
}

pub(super) fn changed_tracks(
    before: &Document,
    after: &Document,
) -> Result<Vec<String>, &'static str> {
    let original = before.timeline()?;
    let changed = after.timeline()?;
    let resized = original["width"] != changed["width"] || original["height"] != changed["height"];
    let original_tracks = original["tracks"].as_array().ok_or(VERIFY)?;
    let changed_tracks = changed["tracks"].as_array().ok_or(VERIFY)?;
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for tracks in [changed_tracks, original_tracks] {
        let (mut video, mut audio) = (0, 0);
        for row in tracks {
            let label = if row["kind"] == "video" {
                video += 1;
                format!("V{video}")
            } else {
                audio += 1;
                format!("A{audio}")
            };
            let id = row["id"].as_str().ok_or(VERIFY)?;
            if !seen.insert(id) {
                continue;
            }
            let same = original["clips"]
                .as_array()
                .ok_or(VERIFY)?
                .iter()
                .filter(|item| item["track"] == id)
                .eq(changed["clips"]
                    .as_array()
                    .ok_or(VERIFY)?
                    .iter()
                    .filter(|item| item["track"] == id));
            if original_tracks.iter().find(|track| track["id"] == id)
                != changed_tracks.iter().find(|track| track["id"] == id)
                || !same
                || (resized
                    && row["kind"] == "video"
                    && changed["clips"]
                        .as_array()
                        .is_some_and(|items| items.iter().any(|clip| clip["track"] == id)))
            {
                result.push(label);
            }
        }
    }
    fn master(timeline: &Value) -> Option<&Value> {
        timeline.get("master").filter(|master| {
            master
                .as_object()
                .is_some_and(|settings| !settings.is_empty())
        })
    }
    if master(original) != master(changed) {
        result.push("主输出".into());
    }
    fn rows(value: &Value) -> &[Value] {
        value.as_array().map(Vec::as_slice).unwrap_or_default()
    }
    if rows(&original["graphics"]) != rows(&changed["graphics"]) {
        result.push("图文".into());
    }
    // 旧工程可没有 editing，工作进程会补齐默认字幕样式。按实际显示设置比较。
    let initial = before.editing().unwrap_or(&Value::Null);
    let proposed = after.editing().unwrap_or(&Value::Null);
    let style_changed = match (
        queries::caption_style(before),
        queries::caption_style(after),
    ) {
        (Ok(left), Ok(right)) => left != right,
        _ => initial["caption_style"] != proposed["caption_style"],
    };
    let extra_style_changed = [("word_mode", "sentence"), ("highlight_color", "#FFD54A")]
        .iter()
        .any(|(key, default)| {
            initial["caption_style"][key].as_str().unwrap_or(default)
                != proposed["caption_style"][key].as_str().unwrap_or(default)
        });
    if before.captions() != after.captions()
        || before.subtitles() != after.subtitles()
        || (initial["caption_primary_enabled"] == false)
            != (proposed["caption_primary_enabled"] == false)
        || rows(&initial["caption_tracks"]) != rows(&proposed["caption_tracks"])
        || style_changed
        || extra_style_changed
    {
        result.push("字幕".into());
    }
    Ok(result)
}

// 检查结果与本次已核验的预览一起失效，不能对旧候选返回新视频的检测结果。
pub(super) fn visual_report(data: &Value, frames: u64) -> Result<Option<Value>, &'static str> {
    if data.is_null() {
        return Ok(None);
    }
    let rows = data["items"]
        .as_array()
        .filter(|list| list.len() <= 200)
        .ok_or(VERIFY)?;
    let mut findings = Vec::new();
    for row in rows {
        let kind = row["kind"]
            .as_str()
            .filter(|kind| {
                matches!(
                    *kind,
                    "black_frames" | "static_picture" | "scene_change" | "cut_jump" | "short_frame"
                )
            })
            .ok_or(VERIFY)?;
        let start = row["startFrame"].as_u64().ok_or(VERIFY)?;
        let end = row["endFrame"]
            .as_u64()
            .filter(|end| *end > start && *end <= frames)
            .ok_or(VERIFY)?;
        findings.push(json!({"kind":kind,"startFrame":start,"endFrame":end}));
    }
    let truncated = data["limitReached"].as_bool().ok_or(VERIFY)?;
    Ok(Some(json!({"items":findings,"limitReached":truncated})))
}

pub(super) fn scenes(editing: &mut Editing, args: &Value, grant: &Grant) -> Reply {
    valid_fields(args, &["snapshotId", "candidateId"], &["offset", "limit"])?;
    let (offset, limit) = pagination(args, 50)?;
    if !grant.preview {
        return Err("preview_not_granted");
    }
    let candidate = editing.current(args, grant)?;
    if candidate.document.burned_captions() && !grant.script {
        return Err("script_not_granted");
    }
    let preview = candidate.preview.as_ref().ok_or(BUSY)?;
    let report = candidate.visual.as_ref().ok_or(BUSY)?;
    if !preview.evidence.matches(&preview.data.movie()) {
        return Err(VERIFY);
    }
    let rows = report["items"].as_array().ok_or(VERIFY)?;
    let page: Vec<_> = rows.iter().skip(offset).take(limit).collect();
    Ok(
        json!({"status":"succeeded","candidateId":candidate.id,"frames":preview.evidence.frames,
  "items":page,"total":rows.len(),"nextOffset":(offset+page.len()<rows.len()).then_some(offset+page.len()),"limitReached":report["limitReached"]}),
    )
}

pub(super) fn review(
    active: &Active,
    args: &Value,
    grant: &Grant,
    config: &storage::StorageConfig,
    check: &impl Fn() -> Result<(), &'static str>,
) -> Reply {
    valid_fields(args, &["snapshotId"], &["offset", "limit"])?;
    let offset = match args.get("offset") {
        None => 0,
        Some(v) => v.as_u64().filter(|x| *x <= 100000).ok_or(INVALID)?,
    };
    let limit = match args.get("limit") {
        None => 50,
        Some(v) => v.as_u64().filter(|x| (1..=50).contains(x)).ok_or(INVALID)?,
    };
    let document = &active.document;
    let timeline = document.timeline()?;
    let mut assets = serde_json::Map::new();
    for clip in timeline["clips"].as_array().ok_or(BUSY)? {
        let slot = clip["asset"].as_str().ok_or(BUSY)?;
        let Some(asset) = document.assets().get(slot) else {
            return Err(BUSY);
        };
        let missing = document.missing(&asset.asset_id);
        assets.insert(slot.to_string(),json!({"kind":asset.kind,"duration":asset.duration,"has_audio":asset.has_audio,"asset_id":asset.asset_id,"missing":missing,"path":if missing{""}else{"local"}}));
    }
    let source = json!({"timeline":timeline,"editing":document.editing(),"assets":assets,"subtitles":document.subtitles(),
    "speech":active.editing.speech.as_ref().map(|(_,speech)|speech),
    "script":if grant.script {document.original_script()}else{""}});
    let output = Runtime::resolve(config)?.run(
        config,
        json!({"action":"review_video","args":{"offset":offset,"limit":limit},"source":source}),
        || check().is_ok(),
    )?;
    check()?;
    document.require_current(config, &grant.owner)?;
    let result = &output.data;
    let rows = result["items"]
        .as_array()
        .filter(|rows| rows.len() <= limit as usize)
        .ok_or(VERIFY)?;
    let kinds = [
        "short_clip",
        "missing_asset",
        "possible_repeat",
        "possible_filler",
        "possible_retake",
        "possible_tangent",
        "overlap",
        "no_captions",
        "no_speech",
        "unavailable",
        "missing_caption",
        "alignment_unchecked",
        "number_difference",
        "wording_difference",
        "script_number_difference",
        "script_wording_difference",
        "script_unchecked",
    ];
    let valid = |kind: &Value| kind.as_str().is_some_and(|kind| kinds.contains(&kind));
    for row in rows {
        valid_fields(row, &["kind", "startFrame"], &["endFrame"]).map_err(|_| VERIFY)?;
        if !valid(&row["kind"])
            || !row["startFrame"].is_u64()
            || row.get("endFrame").is_some_and(|x| !x.is_u64())
        {
            return Err(VERIFY);
        }
    }
    for key in ["checks", "unchecked"] {
        if !result[key]
            .as_array()
            .is_some_and(|items| items.len() <= 50 && items.iter().all(valid))
        {
            return Err(VERIFY);
        }
    }
    if result["status"] != "succeeded"
        || !result["total"].is_u64()
        || !result["compared"].is_u64()
        || !(result["nextOffset"].is_null() || result["nextOffset"].is_u64())
    {
        return Err(VERIFY);
    }
    Ok(
        json!({"status":"succeeded","items":rows,"checks":result["checks"],"unchecked":result["unchecked"],
  "total":result["total"],"nextOffset":result["nextOffset"],"compared":result["compared"]}),
    )
}

#[test]
fn timed_transcript_and_actual_silent_gap_produce_consistent_candidates() {
    use crate::mcp::headless::tests::{import_and_wait, import_case, media_result};
    let (root, source, mut grant, _) = import_case();
    let config = root.config();
    let file = source.0.join("phrase.mp4");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=96x64:r=30:d=4",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:r=48000:d=4",
            "-af",
            "volume=0:enable='between(t,0.92,3.08)'",
            "-c:v",
            "libx264",
            "-c:a",
            "aac"
        ])
        .arg(&file)
        .status()
        .unwrap()
        .success());
    let mut projects = Projects::default();
    macro_rules! call {
        ($name:expr,$args:expr) => {
            projects.dispatch($name, &$args, &grant, &config, || Ok(()))
        };
    }
    let first = call!(
        "create_project",
        json!({"name":"pause","operationId":Uuid::new_v4()})
    )
    .unwrap();
    let imported = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &first["snapshotId"],
        &[file],
    );
    let saved = call!(
        "request_save_project",
        json!({"operationId":Uuid::new_v4(),"snapshotId":imported["snapshotId"]})
    )
    .unwrap();
    let snapshot = &saved["snapshotId"];
    let context = json!({"snapshotId":snapshot});
    grant.processing = true;
    let runtime = Runtime::resolve(&config).unwrap();
    let allowed = projects.actions(&grant, &config);
    assert_eq!(
        allowed.contains(&"transcribe_media"),
        runtime.has_model("small") || runtime.has_model("medium")
    );
    if !runtime.has_model("small") {
        assert!(!allowed.contains(&"auto_edit"));
        let request = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4()});
        assert_eq!(call!("transcribe_media", request), Err(BUSY));
        assert!(call!("get_edit_context", json!({})).unwrap()["activeJobId"].is_null());
        assert_eq!(
            call!(
                "get_operation_receipt",
                json!({"operationId":request["operationId"]})
            ),
            Err(STALE)
        );
    }
    // 固定实录用于检验读取、授权和裁剪。此测试无需下载或调用语音模型。
    let transcript = Uuid::new_v4();
    let speech = json!({
        "captions":[{"id":"a","start":0,"end":1,"text":"前段"},{"id":"b","start":3,"end":4,"text":"后段"}],
        "words":[{"level":"token","start":0.1,"end":0.9,"text":"前段"},{"level":"token","start":3.1,"end":3.9,"text":"后段"}],
        "silence":[{"start":1,"end":3}],"unverified":[],"skipped":0
    });
    projects.active.as_mut().unwrap().editing.speech = Some((transcript, speech));
    let words = json!({"snapshotId":snapshot,"transcriptId":transcript});
    let timing = call!("read_word_timings", words).unwrap();
    assert_eq!(timing["total"], 2);
    assert!(timing["items"][0].get("text").is_none());
    assert_eq!(call!("read_script", context), Err("script_not_granted"));
    grant.script = true;
    let read = call!("read_script", context).unwrap();
    assert_eq!(read["items"][1]["text"], "后段");
    let hits = call!(
        "find_transcript",
        json!({"snapshotId":snapshot,"query":"后"})
    )
    .unwrap();
    assert_eq!(hits["items"][0]["captionId"], read["items"][1]["captionId"]);
    assert_eq!(
        call!("read_word_timings", words).unwrap()["items"][1]["text"],
        "后段"
    );
    let status = call!("get_project_status", context).unwrap();
    assert_eq!(status["durationFrames"], 120);
    call!("inspect_caption_settings", context).unwrap();
    let candidate = media_result(
        &mut projects,
        &grant,
        &config,
        "preview_transcript_edits",
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"transcriptId":transcript}),
    );
    assert_eq!(candidate["changes"], 2);
    let change = media_result(
        &mut projects,
        &grant,
        &config,
        "preview_timeline",
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"changes":[{"type":"caption","captionId":"s2","text":"结尾"}]}),
    );
    assert_eq!(change["changes"], 1);
    let clip_id = format!("{}-0", snapshot.as_str().unwrap());
    let invalid_visual = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"changes":[{"type":"keyframe","channel":"opacity","value":101,"frame":3,"clipId":clip_id}]});
    assert_eq!(call!("preview_timeline", invalid_visual), Err(INVALID));
    let visuals = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"changes":[
        {"type":"grade","clipId":clip_id,"look":"warm","intensity":70},
        {"type":"keyframe","clipId":clip_id,"frame":3,"channel":"scale","value":108},
        {"type":"title","clipId":clip_id,"preset":"badge","text":"临时图文"}
    ]});
    let graphic_result = media_result(&mut projects, &grant, &config, "preview_timeline", visuals);
    assert_eq!(graphic_result["changes"], 3);
    assert!(!graphic_result.to_string().contains("临时图文"));
    let gaps = call!("detect_pauses", context).unwrap();
    assert_eq!(gaps["total"], 1);
    let request = json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"operations":[{"type":"compress_pause","pauseId":gaps["items"][0]["pauseId"]}]});
    let manual = media_result(&mut projects, &grant, &config, "preview_edits", request);
    let automatic = media_result(
        &mut projects,
        &grant,
        &config,
        "auto_edit",
        json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot}),
    );
    assert_eq!(automatic["cuts"], json!([{"startFrame":36,"endFrame":84}]));
    assert_eq!(automatic["cuts"], manual["cuts"]);
    assert_eq!(automatic["frames"], 72);
    assert_eq!(call!("get_project_status", context).unwrap(), status);
    assert_eq!(call!("read_script", context).unwrap(), read);
    let copied=call!("duplicate_project",json!({"operationId":Uuid::new_v4(),"name":"saved only","projectId":saved["projectId"],"expectedRevision":saved["revision"]})).unwrap();
    assert_ne!(copied["projectId"], saved["projectId"]);
    assert_eq!(
        call!("read_script", json!({"snapshotId":copied["snapshotId"]})).unwrap()["total"],
        0
    );
}

#[test]
fn presets_are_unambiguous_and_legacy_times_remain_valid() {
    for (name, ms) in [("light", 400), ("standard", 200), ("aggressive", 100)] {
        assert_eq!(keep(&json!({"preset":name})), Ok(ms));
        assert_eq!(keep(&json!({"preset":name,"keepMs":ms})), Err(INVALID));
    }
    assert_eq!(keep(&json!({})), Ok(400));
    assert_eq!(keep(&json!({"keepMs":240})), Ok(240));
    assert_eq!(keep(&json!({"preset":"maximum"})), Err(INVALID));
}

#[test]
fn first_video_fits_once_and_preserves_explicit_canvas() {
    let mut doc = Document::blank("temporary", "untitled").unwrap();
    doc.fit_first_video(Some((3840, 2160))).unwrap();
    let dims = |doc: &Document| {
        let t = doc.timeline().unwrap();
        (t["width"].as_u64().unwrap(), t["height"].as_u64().unwrap())
    };
    assert_eq!(dims(&doc), (1920, 1080));
    doc.fit_first_video(Some((1080, 1920))).unwrap();
    assert_eq!(dims(&doc), (1920, 1080));
    let mut vertical = Document::blank("temporary", "portrait").unwrap();
    vertical.fit_first_video(Some((1080, 1920))).unwrap();
    assert_eq!(dims(&vertical), (1080, 1920));
    let mut preset = Document::blank("temporary", "square").unwrap();
    preset.set_canvas(1080, 1080).unwrap();
    preset.fit_first_video(Some((1920, 1080))).unwrap();
    assert_eq!(dims(&preset), (1080, 1080));
}
