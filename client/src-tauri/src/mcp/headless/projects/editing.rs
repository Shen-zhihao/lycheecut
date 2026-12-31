//! 候选、审查和媒体回执均绑定当前工程与快照。
use super::*;
use crate::mcp::headless::media::{self, Evidence, Preview, Product, Runtime, Worker};
use std::time::{Duration, Instant};

const VERIFY: &str = "verification_failed";
fn quality_score(issues: &[Value]) -> u64 {
    let mut groups = std::collections::HashMap::new();
    for issue in issues {
        let count = groups
            .entry(issue["kind"].as_str().unwrap_or_default())
            .or_insert(0u64);
        *count = (*count + if issue["severity"] == "warning" { 8 } else { 3 }).min(25);
    }
    100u64.saturating_sub(groups.values().sum())
}
const CANDIDATE_TTL: Duration = Duration::from_secs(2 * 60 * 60);
mod montage;
mod parity;
mod queries;
mod semantic;
mod story;
mod vision;

struct Candidate {
    montage: Option<montage::Mapping>,
    // 仅摘要可以读取选镜依据。任务回执和审阅结果共用 summary。
    story_shots: Option<Vec<story::Shot>>,
    read_until: u64,
    read_all: bool,
    id: Uuid,
    expires: Instant,
    document: Document,
    summary: Value,
    affected_tracks: Vec<String>,
    visual: Option<Value>,
    preview: Option<Preview>,
    reviewed: bool,
}

pub(super) fn require_story_access(grant: &Grant) -> Result<(), &'static str> {
    if !grant.edit {
        return Err("edit_not_granted");
    }
    if !grant.processing {
        return Err("processing_not_granted");
    }
    if !grant.script {
        return Err("script_not_granted");
    }
    if !grant.preview {
        return Err("preview_not_granted");
    }
    Ok(())
}

impl Candidate {
    fn require_access(&self, grant: &Grant) -> Result<(), &'static str> {
        if self.story_shots.is_some() {
            require_story_access(grant)?;
        }
        Ok(())
    }
}

struct Output {
    reused: bool,
    id: Uuid,
    path: PathBuf,
    evidence: Evidence,
}
#[derive(Default)]
pub(super) struct Editing {
    approved: Option<(Instant, Preview)>,
    report: Option<montage::Report>,
    speech: Option<(Uuid, Value)>,
    vision: vision::SceneState,
    gaps: Option<(u64, Vec<(Uuid, Value)>)>,
    candidate: Option<Candidate>,
    output: Option<Output>,
}

fn valid_fields(args: &Value, required: &[&str], optional: &[&str]) -> Result<(), &'static str> {
    let map = args.as_object().ok_or(INVALID)?;
    if required.iter().any(|key| !map.contains_key(*key))
        || map
            .keys()
            .any(|key| !required.contains(&key.as_str()) && !optional.contains(&key.as_str()))
    {
        return Err(INVALID);
    }
    Ok(())
}

fn pagination(args: &Value, maximum: usize) -> Result<(usize, usize), &'static str> {
    let number = |key: &str, default: usize| match args.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_u64()
            .filter(|value| *value <= 2000)
            .map(|value| value as usize)
            .ok_or(INVALID),
    };
    let limit = number("limit", maximum)?;
    if limit == 0 || limit > maximum {
        return Err(INVALID);
    }
    Ok((number("offset", 0)?, limit))
}

fn keep(args: &Value) -> Result<u64, &'static str> {
    if let Some(preset) = args.get("preset") {
        if args.get("keepMs").is_some() {
            return Err(INVALID);
        }
        return match preset.as_str() {
            Some("light") => Ok(400),
            Some("standard") => Ok(200),
            Some("aggressive") => Ok(100),
            _ => Err(INVALID),
        };
    }
    match args.get("keepMs") {
        Some(value) => value
            .as_u64()
            .filter(|value| (34..=3000).contains(value))
            .ok_or(INVALID),
        None => Ok(400),
    }
}

impl Editing {
    pub(super) fn for_save(&mut self) -> Self {
        Self {
            approved: self
                .approved
                .take()
                .filter(|(expiry, _)| Instant::now() < *expiry),
            ..Self::default()
        }
    }
    fn current(&mut self, args: &Value, grant: &Grant) -> Result<&mut Candidate, &'static str> {
        let id = uuid(&args["candidateId"])?;
        if self
            .candidate
            .as_ref()
            .is_some_and(|candidate| Instant::now() >= candidate.expires)
        {
            self.candidate = None;
        }
        let candidate = self
            .candidate
            .as_mut()
            .filter(|candidate| candidate.id == id)
            .ok_or(STALE)?;
        candidate.require_access(grant)?;
        Ok(candidate)
    }
}

impl Active {
    // 卡片列出此刻可以发起的操作。渲染、复核、确认依次由候选状态决定。
    pub(super) fn workflows(&self, available: &[&str]) -> Value {
        let mut items = Vec::new();
        let mut offer = |id: &str,
                         label: &str,
                         description: &str,
                         required: &str,
                         actions: &[&str]| {
            if actions.iter().all(|name| available.contains(name)) {
                items.push(json!({"id":id,"label":label,"description":description,"requiredContext":required,"actions":actions}));
            }
        };
        if available.contains(&"detect_pauses") {
            offer(
                "cleanup-pauses",
                "清理停顿",
                "检测停顿并按所选区间生成试听候选。",
                "hasVideo",
                &["detect_pauses", "preview_edits"],
            );
        }
        if !self.document.captions().is_empty() || self.editing.speech.is_some() {
            offer(
                "caption-proofread",
                "字幕校对",
                "查找错字，用 caption 逐句改字并保留原时码。",
                "hasCaptions",
                &["read_script", "find_transcript", "preview_timeline"],
            );
            offer(
                "short-version",
                "剪成短版",
                "用 cut 选择要删去的整句，先核对原速主轨和音画。",
                "hasCaptions",
                &["read_script", "preview_timeline"],
            );
        }
        offer(
            "filler-cleanup",
            "口头禅清理",
            "核对可靠词时码，用 cut_words 逐处预演删减。",
            "hasWordTimings",
            &["read_word_timings", "preview_timeline"],
        );
        offer(
            "split-clip",
            "分割片段",
            "查看片段边界，按时间线绝对帧试切原速片段。",
            "hasVideo",
            &["read_timeline", "preview_splits"],
        );
        offer(
            "story-edit",
            "高光与空镜",
            "先分析授权画面，再用当前快照的索引任务号预演高光粗剪。已有主画面时也可按文稿或描述配空镜。",
            "hasVideo",
            &["analyze_scenes", "preview_story_edit"],
        );
        if self.document.timeline().is_ok_and(|timeline| {
            timeline["clips"]
                .as_array()
                .is_some_and(|clips| !clips.is_empty())
        }) {
            offer(
                "story-finish",
                "成片收尾",
                "用 finish 预演包装、调色、混音或画幅重构，按需指定一项或多项。",
                "hasVideo",
                &["preview_story_edit"],
            );
        }
        offer(
            "review-video",
            "审片",
            "核对工程中的镜头、字幕、实录疑点和未检查项。",
            "hasVideo",
            &["review_video"],
        );
        offer(
            "preview-review",
            "预览复核",
            "核查已渲染候选中的异常画面并查看预览。",
            "hasPreview",
            &["get_candidate_summary", "detect_scene_cuts", "read_preview"],
        );
        json!({"snapshotId":self.snapshot,"items":items})
    }

    fn accept_media(
        &mut self,
        action: &str,
        args: &Value,
        product: Product,
        config: &storage::StorageConfig,
        grant: &Grant,
        check: &impl Fn() -> Result<(), &'static str>,
    ) -> Reply {
        self.document.require_current(config, &grant.owner)?;
        match action {
            "inspect_source" | "review_montage" => {
                return self.editing.accept_report(action, args, product, grant)
            }
            "transcribe_media" => {
                let speech = &product.data["speech"];
                let count = speech["captions"]
                    .as_array()
                    .filter(|items| !items.is_empty())
                    .ok_or("transcription_failed")?
                    .len();
                let id = Uuid::new_v4();
                self.editing.speech = Some((id, speech.clone()));
                self.editing.gaps = None;
                self.editing.candidate = None;
                Ok(json!({"transcriptId":id,"captionCount":count}))
            }
            "render_preview" => {
                let candidate = self.editing.current(args, grant)?;
                let evidence = product.evidence()?;
                if candidate.summary["frames"] != evidence.frames
                    || !evidence.matches(&product.movie())
                    || evidence.subtitles != candidate.document.burned_captions()
                {
                    return Err(VERIFY);
                }
                let id = Uuid::new_v4();
                let mut info = evidence.public();
                info["previewId"] = json!(id);
                info["candidateId"] = json!(candidate.id);
                let preview = Preview {
                    stamp: crate::local_media::grant::storage_stamp(
                        &crate::local_media::grant::open_storage_file(&product.movie())
                            .map_err(|_| VERIFY)?,
                    )
                    .map_err(|_| VERIFY)?,
                    id,
                    data: product,
                    evidence,
                };
                info["localFile"] = preview.local_file()?;
                candidate.visual =
                    parity::visual_report(&preview.data.data["visual"], preview.evidence.frames)?;
                candidate.preview = Some(preview);
                candidate.reviewed = false;
                candidate.read_until = 0;
                candidate.read_all = false;
                Ok(info)
            }
            "request_export" => {
                if self.dirty {
                    return Err(BUSY);
                }
                if self.document.burned_captions() && !grant.script {
                    return Err("script_not_granted");
                }
                let path = PathBuf::from(args["outputPath"].as_str().ok_or(INVALID)?);
                let requested = args
                    .get("subtitles")
                    .and_then(Value::as_bool)
                    .unwrap_or_else(|| self.document.burned_captions());
                if product.data["subtitles"] != requested {
                    return Err(VERIFY);
                }
                let evidence = media::publish(&product, &path, grant, config, || {
                    self.document.require_current(config, &grant.owner)?;
                    check()
                })?;
                let id = Uuid::new_v4();
                let mut info = evidence.public();
                info["outputId"] = json!(id);
                let reused = product.data["reusedPreview"] == true;
                info["reusedPreview"] = json!(reused);
                self.editing.output = Some(Output {
                    id,
                    path,
                    evidence,
                    reused,
                });
                Ok(info)
            }
            "verify_export" => {
                let output = self.editing.output.as_ref().ok_or(STALE)?;
                if output.id != uuid(&args["outputId"])?
                    || product.evidence()? != output.evidence
                    || !output.evidence.matches(&output.path)
                {
                    return Err(VERIFY);
                }
                let mut info = output.evidence.public();
                info["reusedPreview"] = json!(output.reused);
                info["outputId"] = json!(output.id);
                if let Some(report) = crate::export_quality::validated(
                    &product.data["quality"],
                    output.evidence.frames,
                ) {
                    if let Ok(mut report) = serde_json::to_value(report) {
                        if report["fps"] == 30 && report["offset"] == 0 {
                            let mut removed = false;
                            if !grant.script {
                                if let Some(checks) = report["checks"].as_array_mut() {
                                    let before = checks.len();
                                    checks.retain(|v| v != "captions" && v != "cuts");
                                    removed |= before != checks.len();
                                }
                                if let Some(issues) = report["issues"].as_array_mut() {
                                    let before = issues.len();
                                    issues.retain(|v| {
                                        v["kind"].as_str().is_some_and(|s| {
                                            !s.starts_with("caption_") && s != "cut_speech"
                                        })
                                    });
                                    removed |= before != issues.len();
                                }
                            }
                            if let Some(issues) = report["issues"].as_array_mut() {
                                let truncated = issues.len() > 8;
                                let score = if removed {
                                    Some(quality_score(issues))
                                } else {
                                    None
                                };
                                issues.truncate(8);
                                if truncated {
                                    report["truncated"] = json!(true);
                                }
                                if let Some(score) = score {
                                    report["score"] = json!(score);
                                }
                            }
                            info["quality"] = report;
                        }
                    }
                }
                Ok(info)
            }
            _ => {
                let (document, story_shots) = if action == "preview_story_edit" {
                    require_story_access(grant)?;
                    let (document, shots) = story::candidate(self, args, &product.data, config)?;
                    check()?;
                    self.document.require_current(config, &grant.owner)?;
                    (document, Some(shots))
                } else {
                    (self.document.candidate(&product.data)?, None)
                };
                let id = Uuid::new_v4();
                let summary = json!({"candidateId":id,"frames":product.data["frames"].as_u64().ok_or(VERIFY)?,
                    "sourceFrames":product.data["sourceFrames"].as_u64().ok_or(VERIFY)?,
                    "changes":product.data["changes"].as_u64().ok_or(VERIFY)?,
                    "preserved":product.data["preserved"].as_u64().unwrap_or(0),
                    "cuts":product.data["cuts"].as_array().cloned().unwrap_or_default()});
                let mut review = summary.clone();
                if action == "auto_edit" && args["semantic"] == true && grant.script {
                    review["semanticReview"] = semantic::validated_review(&product.data, &summary)?;
                }
                self.editing.candidate = Some(Candidate {
                    montage: None,
                    story_shots,
                    read_until: 0,
                    read_all: false,
                    id,
                    expires: Instant::now() + CANDIDATE_TTL,
                    summary: review,
                    affected_tracks: if matches!(
                        action,
                        "preview_caption_style" | "preview_transcript_edits"
                    ) {
                        vec!["字幕".into()]
                    } else {
                        parity::changed_tracks(&self.document, &document)?
                    },
                    document,
                    visual: None,
                    preview: None,
                    reviewed: false,
                });
                Ok(summary)
            }
        }
    }
}

pub(super) fn inspect_item(active: &mut Active, args: &Value, grant: &Grant) -> Reply {
    queries::query(active, "inspect_item", args, grant)
}

impl Projects {
    pub(super) fn edit_actions(
        &self,
        grant: &Grant,
        config: &storage::StorageConfig,
        actions: &mut Vec<&'static str>,
    ) {
        let Some(active) = self.active.as_ref() else {
            return;
        };
        if self.pending.is_none()
            && self.worker.is_none()
            && active.sources.is_some()
            && grant.source.is_some()
        {
            actions.push("list_sources");
        }
        if !grant.processing {
            return;
        }
        if self.worker.is_some() {
            actions.retain(|action| {
                matches!(
                    *action,
                    "list_projects"
                        | "get_project_operation"
                        | "get_operation_receipt"
                        | "get_edit_context"
                        | "get_project_status"
                        | "get_job"
                        | "get_operation"
                        | "list_jobs"
                )
            });
            actions.push("cancel_job");
            return;
        }
        if self.pending.is_some() || !active.staged.is_empty() || active.conflict.is_some() {
            return;
        }
        let has_clips = active
            .document
            .timeline()
            .ok()
            .and_then(|t| t["clips"].as_array())
            .is_some_and(|rows| !rows.is_empty());
        if active.sources.is_none() {
            actions.push("inspect_caption_settings");
            if grant.script {
                actions.extend(["read_script", "find_transcript"]);
            }
            if active.editing.speech.is_some() {
                actions.push("read_word_timings");
            }
        }
        if let Some(candidate) = active
            .editing
            .candidate
            .as_ref()
            .filter(|c| Instant::now() < c.expires && c.require_access(grant).is_ok())
        {
            actions.extend(["get_candidate_summary", "review_edit"]);
            if candidate.montage.is_some() {
                actions.push("read_montage");
            }
            if grant.preview
                && candidate.preview.is_some()
                && (!candidate.document.burned_captions() || grant.script)
            {
                actions.push("read_preview");
                if candidate.visual.is_some() {
                    actions.push("detect_scene_cuts");
                }
                if candidate.reviewed
                    && (candidate.montage.is_none() || candidate.read_all)
                    && self.receipts.len() < 99
                {
                    actions.push("request_apply_edits");
                }
            }
        }
        let Ok(runtime) = Runtime::resolve(config) else {
            return;
        };
        if active.sources.is_none() && grant.preview {
            if has_clips
                || active
                    .document
                    .assets()
                    .keys()
                    .any(|slot| slot.starts_with("lib_"))
            {
                actions.push("analyze_scenes");
            }
            if active.editing.vision.index.is_some() {
                actions.extend(["search_assets", "read_scene_results"]);
            }
            if has_clips {
                actions.extend(["preview_subject", "preview_reframe"]);
            }
            if grant.script && (has_clips || active.editing.vision.index.is_some()) {
                actions.push("preview_story_edit");
            }
        }
        if active.sources.is_some() && grant.source.is_some() {
            actions.push("inspect_source");
            if grant.preview && runtime.rendering() {
                actions.push("preview_montage");
            }
        }
        if active.editing.report.is_some() {
            actions.push("read_evidence");
        }
        if active.editing.output.is_some() {
            actions.push("review_montage");
        }
        if active.sources.is_none() && has_clips {
            actions.push("review_video");
            actions.push("preview_splits");
            if runtime.transcription() || runtime.has_model("medium") {
                actions.push("transcribe_media");
            }
            if grant.script {
                actions.push("preview_timeline");
            }
            if active.editing.speech.is_some() {
                actions.push("preview_transcript_edits");
            }
            actions.push("preview_caption_style");
            let has_captions =
                !active.document.captions().is_empty() || active.editing.speech.is_some();
            if has_captions {
                actions.push("detect_pauses");
            }
            if runtime.rendering() {
                if has_captions {
                    actions.push("preview_edits");
                }
                if has_captions || runtime.transcription() {
                    actions.push("auto_edit");
                }
                if grant.output.is_some()
                    && !active.dirty
                    && (!active.document.burned_captions() || runtime.rendering_for(true))
                    && (!active.document.burned_captions() || grant.script)
                {
                    actions.push("request_export");
                    if active.editing.output.is_some() {
                        actions.push("verify_export");
                    }
                }
            }
        }
        if let Some(candidate) = active
            .editing
            .candidate
            .as_ref()
            .filter(|c| Instant::now() < c.expires && c.require_access(grant).is_ok())
        {
            if candidate.preview.is_some() && active.editing.output.is_none() {
                actions.push("review_montage");
            }
            if grant.preview
                && runtime.rendering_for(candidate.document.burned_captions())
                && (!candidate.document.burned_captions() || grant.script)
            {
                actions.push("render_preview");
            }
        }
    }

    pub(super) fn finish_media(
        &mut self,
        config: &storage::StorageConfig,
        grant: &Grant,
        check: &impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        if let Some(active) = self.active.as_mut() {
            let now = Instant::now();
            let editing = &mut active.editing;
            if editing
                .candidate
                .as_ref()
                .is_some_and(|candidate| now >= candidate.expires)
            {
                editing.candidate = None;
            }
            if editing
                .approved
                .as_ref()
                .is_some_and(|(deadline, _)| now >= *deadline)
            {
                editing.approved = None;
            }
        }
        if !self.worker.as_ref().is_some_and(Worker::ready) {
            return Ok(());
        }
        let mut worker = self.worker.take().ok_or(BUSY)?;
        let result = worker.finish().and_then(|product| {
            check()?;
            let active = self.active.as_mut().ok_or(STALE)?;
            if matches!(worker.action.as_str(), "analyze_scenes" | "search_assets") {
                active.document.require_current(config, &grant.owner)?;
                return vision::accept(
                    active,
                    worker.job,
                    &worker.action,
                    &worker.args,
                    product.data,
                    grant,
                );
            }
            active.accept_media(&worker.action, &worker.args, product, config, grant, check)
        });
        let mut payload = match result {
            Ok(mut data) => {
                data["status"] = json!("succeeded");
                data
            }
            Err(code) => json!({"status":"failed","reason":code}),
        };
        payload["name"] = json!(worker.action);
        payload["operationId"] = json!(worker.operation);
        payload["jobId"] = json!(worker.job);
        self.receipts
            .get_mut(&worker.operation)
            .ok_or(STALE)?
            .result = Ok(payload);
        Ok(())
    }

    pub(super) fn cancel_media(&mut self, args: &Value) -> Reply {
        fields(args, &["snapshotId", "jobId"])?;
        self.current(args)?;
        let job = uuid(&args["jobId"])?;
        let worker = self
            .worker
            .as_ref()
            .filter(|worker| worker.job == job)
            .ok_or(STALE)?;
        let operation = worker.operation;
        let payload =
            json!({"name":worker.action,"operationId":operation,"jobId":job,"status":"cancelled"});
        self.worker = None;
        self.receipts.get_mut(&operation).ok_or(STALE)?.result = Ok(payload.clone());
        Ok(payload)
    }

    pub(super) fn edit(
        &mut self,
        name: &str,
        args: &Value,
        grant: &Grant,
        config: &storage::StorageConfig,
        check: impl Fn() -> Result<(), &'static str> + Send + Sync + 'static,
    ) -> Reply {
        if !grant.processing && name != "list_sources" {
            return Err("processing_not_granted");
        }
        if self.pending.is_some() {
            return Err(BUSY);
        }
        if args.get("operationId").is_some() {
            if let Some(result) = self.replay(uuid(&args["operationId"])?, name, args) {
                return result;
            }
        }
        self.current(args)?;
        let active = self.active.as_mut().ok_or(STALE)?;
        if !active.staged.is_empty() || active.conflict.is_some() {
            return Err(BUSY);
        }
        active.document.require_current(config, &grant.owner)?;
        if active.sources.is_none() {
            match name {
                "read_script"
                | "inspect_caption_settings"
                | "find_transcript"
                | "read_word_timings" => return queries::query(active, name, args, grant),
                "review_video" => return parity::review(active, args, grant, config, &check),
                _ => {}
            }
        } else if !matches!(
            name,
            "list_sources"
                | "read_evidence"
                | "read_montage"
                | "review_edit"
                | "read_preview"
                | "inspect_source"
                | "review_montage"
                | "preview_montage"
                | "render_preview"
                | "request_apply_edits"
                | "get_candidate_summary"
                | "detect_scene_cuts"
        ) {
            return Err(BUSY);
        }
        if name == "read_scene_results" {
            return vision::page(&active.editing.vision, args, grant);
        }
        if name == "get_candidate_summary" {
            return queries::query(active, name, args, grant);
        }
        if name == "detect_scene_cuts" {
            return parity::scenes(&mut active.editing, args, grant);
        }
        let mut vision_source = None;
        let edit_options = match name {
            "preview_story_edit" => {
                let (options, source) = story::prepare(active, args, config)?;
                vision_source = Some(source);
                Some(options)
            }
            "preview_subject" | "preview_reframe" | "analyze_scenes" | "search_assets" => {
                let (options, source) = vision::prepare(active, name, args, grant, config)?;
                vision_source = source;
                Some(options)
            }
            "preview_splits" => Some(parity::splits(active, args)?),
            "preview_timeline" => {
                if !grant.script {
                    return Err("script_not_granted");
                }
                Some(parity::changes(active, args)?)
            }
            _ => None,
        };
        let editing = &mut active.editing;
        match name {
            "list_sources" => {
                if grant.source.is_none() {
                    return Err("source_not_granted");
                }
                let items = active.sources.as_ref().ok_or(STALE)?.catalog()?;
                return montage::page(args, &items, 20);
            }
            "read_evidence" => return editing.read_report(args, grant, active.sources.as_ref()),
            "read_montage" => {
                if grant.source.is_none() {
                    return Err("source_not_granted");
                }
                let candidate = editing.current(args, grant)?;
                let mapping = candidate.montage.as_ref().ok_or(STALE)?;
                return mapping.read(args);
            }
            "review_edit" => {
                fields(args, &["snapshotId", "candidateId"])?;
                let candidate = editing.current(args, grant)?;
                let ready = candidate
                    .preview
                    .as_ref()
                    .is_some_and(|preview| preview.evidence.matches(&preview.data.movie()));
                let ready = ready && (candidate.montage.is_none() || candidate.read_all);
                candidate.reviewed = ready;
                let mut result = candidate.summary.clone();
                result["review"] = json!("requires_human_review");
                result["canRequestApply"] = json!(ready);
                result["previewId"] = json!(candidate.preview.as_ref().map(|preview| preview.id));
                return Ok(result);
            }
            "read_preview" => {
                fields(args, &["snapshotId", "candidateId", "previewId", "offset"])?;
                let candidate = editing.current(args, grant)?;
                if !grant.preview {
                    return Err("preview_not_granted");
                }
                if candidate.document.burned_captions() && !grant.script {
                    return Err("script_not_granted");
                }
                let id = uuid(&args["previewId"])?;
                let preview = candidate
                    .preview
                    .as_ref()
                    .filter(|preview| preview.id == id)
                    .ok_or(STALE)?;
                let offset = args["offset"].as_u64().ok_or(INVALID)?;
                let reply = preview.read(offset)?;
                if offset == candidate.read_until {
                    if let Some(next) = reply["nextOffset"].as_u64() {
                        candidate.read_until = next
                    } else {
                        candidate.read_all = true
                    }
                }
                return Ok(reply);
            }
            "detect_pauses" => {
                valid_fields(
                    args,
                    &["snapshotId"],
                    &["keepMs", "preset", "limit", "offset"],
                )?;
                let (offset, limit) = pagination(args, 50)?;
                let keep_ms = keep(args)?;
                if !editing
                    .gaps
                    .as_ref()
                    .is_some_and(|(value, _)| *value == keep_ms)
                {
                    let mut source = active.document.source(config)?;
                    if let Some((_, speech)) = &editing.speech {
                        source["speech"] = speech.clone();
                    }
                    let product = Runtime::resolve(config)?.run(
                        config,
                        json!({"action":name,"args":{"keepMs":keep_ms},"source":source}),
                        || check().is_ok(),
                    )?;
                    let entries = product.data["gaps"]
                        .as_array()
                        .ok_or(INVALID)?
                        .iter()
                        .map(|row| (Uuid::new_v4(), row.clone()))
                        .collect();
                    editing.gaps = Some((keep_ms, entries));
                }
                let (_, gaps) = editing.gaps.as_ref().ok_or(BUSY)?;
                let items:Vec<_>=gaps.iter().skip(offset).take(limit).map(|(id,row)|json!({"pauseId":id,"startFrame":row["startFrame"],"endFrame":row["endFrame"]})).collect();
                return Ok(
                    json!({"items":items,"total":gaps.len(),"nextOffset":(offset+limit<gaps.len()).then_some(offset+limit)}),
                );
            }
            _ => {}
        }
        let operation = uuid(&args["operationId"])?;
        if self.receipts.len() >= 100 {
            return Err("capacity_exceeded");
        }
        let project = active.project_id;
        let common = ["snapshotId", "operationId"];
        let mut options = json!({});
        let mut document = &active.document;
        let mut supplied = None;
        let mut subtitles = None;
        let mut reuse = None;
        match name {
            "preview_montage" => {
                if grant.source.is_none() {
                    return Err("source_not_granted");
                }
                if !grant.preview {
                    return Err("preview_not_granted");
                }
                if self.receipts.len() > 95 {
                    return Err("capacity_exceeded");
                }
                let candidate =
                    montage::assemble(document, active.sources.as_ref().ok_or(STALE)?, args)?;
                let result = json!({"operationId":operation,"name":name,"jobId":Uuid::new_v4(),"candidateId":candidate.id,"status":"succeeded","frames":candidate.summary["frames"]});
                editing.candidate = Some(candidate);
                editing.report = None;
                self.receipts.insert(
                    operation,
                    Receipt {
                        name: name.into(),
                        arguments: args.clone(),
                        project: Some(project),
                        result: Ok(result.clone()),
                    },
                );
                return Ok(result);
            }
            "inspect_source" | "review_montage" => {
                if self.receipts.len() >= 98 && active.sources.is_some() {
                    return Err("capacity_exceeded");
                }
                let input = editing.prepare_inspection(
                    name,
                    args,
                    grant,
                    active.sources.as_ref(),
                    config,
                    document,
                )?;
                supplied = Some(input.0);
                options = input.1;
            }
            "transcribe_media" => {
                valid_fields(args, &common, &["model", "language", "terms", "dialect"])?;
                let model = args
                    .get("model")
                    .map_or(Some("small"), Value::as_str)
                    .filter(|m| matches!(*m, "small" | "medium"))
                    .ok_or(INVALID)?;
                let language = args
                    .get("language")
                    .map_or(Some("auto"), Value::as_str)
                    .filter(|l| matches!(*l, "auto" | "zh" | "en"))
                    .ok_or(INVALID)?;
                if !Runtime::resolve(config)?.has_model(model) {
                    return Err(BUSY);
                }
                options = json!({"model":model,"language":language});
                if let Some(value) = args.get("terms") {
                    if !grant.script {
                        return Err("script_not_granted");
                    }
                    let terms = value
                        .as_array()
                        .filter(|v| (1..=24).contains(&v.len()))
                        .ok_or(INVALID)?;
                    let mut seen = std::collections::HashSet::new();
                    for term in terms {
                        let text = term
                            .as_str()
                            .filter(|text| {
                                !text.is_empty()
                                    && text.trim() == *text
                                    && text.chars().count() <= 24
                                    && !text.chars().any(char::is_control)
                            })
                            .ok_or(INVALID)?;
                        if !seen.insert(text) {
                            return Err(INVALID);
                        }
                    }
                    options["terms"] = value.clone();
                }
                if let Some(value) = args.get("dialect") {
                    if !grant.script {
                        return Err("script_not_granted");
                    }
                    let dialect = value
                        .as_str()
                        .filter(|text| {
                            !text.is_empty()
                                && text.trim() == *text
                                && text.chars().count() <= 24
                                && !text.chars().any(char::is_control)
                        })
                        .ok_or(INVALID)?;
                    options["dialect"] = json!(dialect);
                }
            }
            "auto_edit" => {
                valid_fields(
                    args,
                    &common,
                    &[
                        "keepMs",
                        "preset",
                        "subtitles",
                        "corrections",
                        "semantic",
                        "semanticPlan",
                    ],
                )?;
                options["keepMs"] = json!(keep(args)?);
                if let Some(value) = args.get("semantic") {
                    let semantic = value.as_bool().ok_or(INVALID)?;
                    if semantic && !grant.script {
                        return Err("script_not_granted");
                    }
                    options["semantic"] = json!(semantic);
                }
                if let Some(plan) = args.get("semanticPlan") {
                    if !grant.script {
                        return Err("script_not_granted");
                    }
                    if args["semantic"] != true {
                        return Err(INVALID);
                    }
                    semantic::validate_plan(plan, editing.speech.as_ref().map(|(id, _)| *id))?;
                    options["semanticPlan"] = plan.clone();
                }
            }
            "preview_edits" => {
                valid_fields(
                    args,
                    &["snapshotId", "operationId", "operations"],
                    &["keepMs", "preset", "subtitles", "corrections"],
                )?;
                let keep_ms = keep(args)?;
                let (_, entries) = editing
                    .gaps
                    .as_ref()
                    .filter(|(value, _)| *value == keep_ms)
                    .ok_or(STALE)?;
                let rows = args["operations"]
                    .as_array()
                    .filter(|rows| !rows.is_empty() && rows.len() <= 100)
                    .ok_or(INVALID)?;
                let mut indices = Vec::new();
                for row in rows {
                    fields(row, &["type", "pauseId"])?;
                    if row["type"] != "compress_pause" {
                        return Err(INVALID);
                    }
                    let id = uuid(&row["pauseId"])?;
                    let index = entries
                        .iter()
                        .find(|(key, _)| *key == id)
                        .and_then(|(_, gap)| gap["index"].as_u64())
                        .ok_or(STALE)?;
                    if indices.contains(&index) {
                        return Err(INVALID);
                    }
                    indices.push(index);
                }
                options = json!({"indices":indices,"keepMs":keep_ms});
            }
            "preview_timeline" | "preview_splits" | "analyze_scenes" | "search_assets"
            | "preview_subject" | "preview_reframe" | "preview_story_edit" => {
                supplied = vision_source;
                options = edit_options.ok_or(INVALID)?;
            }
            "preview_caption_style" => {
                valid_fields(args, &common, &["style", "visible"])?;
                if args.get("style").is_none() && args.get("visible").is_none() {
                    return Err(INVALID);
                }
                if let Some(value) = args.get("visible") {
                    options["visible"] = json!(value.as_bool().ok_or(INVALID)?);
                }
                if let Some(value) = args.get("style") {
                    options["style"] = value.clone();
                }
            }
            "preview_transcript_edits" => {
                valid_fields(
                    args,
                    &["snapshotId", "operationId", "transcriptId"],
                    &["style", "corrections"],
                )?;
                if Some(uuid(&args["transcriptId"])?) != editing.speech.as_ref().map(|(id, _)| *id)
                {
                    return Err(STALE);
                }
                if let Some(value) = args.get("style") {
                    options["style"] = value.clone();
                }
            }
            "render_preview" => {
                fields(args, &["snapshotId", "operationId", "candidateId"])?;
                let candidate = editing.current(args, grant)?;
                if !grant.preview {
                    return Err("preview_not_granted");
                }
                if candidate.document.burned_captions() && !grant.script {
                    return Err("script_not_granted");
                }
                candidate.preview = None;
                candidate.visual = None;
                candidate.reviewed = false;
                candidate.read_all = false;
                candidate.read_until = 0;
                document = &candidate.document;
                if candidate.montage.is_some() {
                    if grant.source.is_none() {
                        return Err("source_not_granted");
                    }
                    supplied = Some(
                        document
                            .source_with(config, Some(active.sources.as_ref().ok_or(STALE)?))?,
                    );
                }
            }
            "request_apply_edits" => {
                fields(
                    args,
                    &[
                        "snapshotId",
                        "operationId",
                        "candidateId",
                        "previewId",
                        "userConfirmed",
                    ],
                )?;
                if self.receipts.len() >= 99 {
                    return Err("capacity_exceeded");
                }
                let candidate = editing.current(args, grant)?;
                let preview_id = uuid(&args["previewId"])?;
                let preview = candidate
                    .preview
                    .as_ref()
                    .filter(|preview| preview.id == preview_id)
                    .ok_or(STALE)?;
                if !grant.preview {
                    return Err("preview_not_granted");
                }
                if candidate.document.burned_captions() && !grant.script {
                    return Err("script_not_granted");
                }
                if !candidate.reviewed || args["userConfirmed"] != true {
                    return Err("confirmation_required");
                }
                if !preview.evidence.matches(&preview.data.movie()) {
                    return Err(VERIFY);
                }
                if let Some(mapping) = &candidate.montage {
                    if grant.source.is_none() {
                        return Err("source_not_granted");
                    }
                    if !candidate.read_all {
                        return Err("confirmation_required");
                    }
                    mapping.verify(active.sources.as_ref().ok_or(STALE)?)?;
                } else {
                    candidate.document.verify_media(config)?;
                }
                check()?;
                if Instant::now() >= candidate.expires {
                    return Err(STALE);
                }
                if let Some(mapping) = &candidate.montage {
                    let mut batch = active.sources.take().ok_or(STALE)?;
                    batch.retain_sources(&mapping.ids);
                    active.staged.push(batch);
                }
                active.document = candidate.document.clone();
                active.dirty = true;
                active.snapshot = Uuid::new_v4();
                active.editing = Editing {
                    approved: candidate
                        .preview
                        .take()
                        .map(|preview| (candidate.expires, preview)),
                    ..Editing::default()
                };
                let payload = json!({"name":name,"operationId":operation,"jobId":Uuid::new_v4(),"status":"succeeded","snapshotId":active.snapshot});
                self.receipts.insert(
                    operation,
                    Receipt {
                        name: name.into(),
                        arguments: args.clone(),
                        project: Some(project),
                        result: Ok(payload.clone()),
                    },
                );
                return Ok(payload);
            }
            "request_export" => {
                valid_fields(
                    args,
                    &["snapshotId", "operationId", "outputPath"],
                    &["subtitles"],
                )?;
                if self.receipts.len() >= 99 {
                    return Err("capacity_exceeded");
                }
                if active.dirty {
                    return Err(BUSY);
                }
                if document.burned_captions() && !grant.script {
                    return Err("script_not_granted");
                }
                let path = PathBuf::from(args["outputPath"].as_str().ok_or(INVALID)?);
                media::output_folder(&path, grant, config)?;
                if path.try_exists().map_err(|_| "output_unavailable")? {
                    return Err("output_exists");
                }
                let requested = match args.get("subtitles") {
                    Some(v) => v.as_bool().ok_or(INVALID)?,
                    None => document.burned_captions(),
                };
                if requested && !grant.script {
                    return Err("script_not_granted");
                }
                if requested && !document.visible_caption_tracks() {
                    return Err(BUSY);
                }
                subtitles = Some(requested);
                if grant.preview
                    && editing.approved.as_ref().is_some_and(|(expires, p)| {
                        Instant::now() < *expires && p.evidence.subtitles == requested
                    })
                {
                    reuse = editing.approved.take();
                }
            }
            "verify_export" => {
                fields(args, &["snapshotId", "operationId", "outputId"])?;
                let id = uuid(&args["outputId"])?;
                let output = editing
                    .output
                    .as_ref()
                    .filter(|output| output.id == id)
                    .ok_or(STALE)?;
                media::output_folder(&output.path, grant, config)?;
                if !output.evidence.matches(&output.path) {
                    return Err(VERIFY);
                }
                if output.evidence.subtitles && !grant.script {
                    return Err("script_not_granted");
                }
                subtitles = Some(output.evidence.subtitles);
                options = json!({"movie":output.path,"digest":output.evidence.digest});
            }
            _ => return Err(INVALID),
        }
        let mut source = match supplied {
            Some(value) => value,
            None => document.source(config)?,
        };
        if let Some((_, speech)) = &editing.speech {
            if !matches!(
                name,
                "analyze_scenes"
                    | "search_assets"
                    | "preview_subject"
                    | "preview_reframe"
                    | "preview_story_edit"
            ) {
                source["speech"] = speech.clone();
            }
        }
        if let Some(visible) = subtitles {
            source["subtitles"] = json!(visible);
        }
        if matches!(name, "auto_edit" | "preview_edits") {
            if let Some(preset) = args.get("preset") {
                options["preset"] = preset.clone();
            }
            if let Some(visible) = args.get("subtitles") {
                if visible.as_bool().ok_or(INVALID)? && !grant.script {
                    return Err("script_not_granted");
                }
                options["subtitles"] = visible.clone();
            }
        }
        if let Some(rules) = args.get("corrections") {
            if !grant.script {
                return Err("script_not_granted");
            }
            let entries = rules
                .as_array()
                .filter(|a| (1..=20).contains(&a.len()))
                .ok_or(INVALID)?;
            for correction in entries {
                fields(correction, &["captionId", "from", "to"])?;
                if !parity::ordinal(&correction["captionId"], 's', 4)
                    || correction["from"] == correction["to"]
                    || ["from", "to"].iter().any(|key| {
                        !correction[*key].as_str().is_some_and(|text| {
                            text.trim() == text
                                && !text.is_empty()
                                && text.chars().count() <= 64
                                && !text.chars().any(char::is_control)
                        })
                    })
                {
                    return Err(INVALID);
                }
            }
            options["corrections"] = rules.clone();
        }
        let input = json!({"action":name,"source":source,"args":options});
        let worker = if let Some((expires, preview)) = reuse {
            let original = active.document.clone();
            let cfg = config.clone();
            Worker::launch(name, operation, args, move |cancelled| {
                check()?;
                original.verify_media(&cfg)?;
                preview.local_file()?;
                if cancelled.load(std::sync::atomic::Ordering::Acquire) || Instant::now() >= expires
                {
                    return Err(STALE);
                }
                check()?;
                let mut product = preview.data;
                product.data["reusedPreview"] = json!(true);
                Ok(product)
            })?
        } else {
            Worker::start(name, operation, args, grant, config.clone(), input, check)?
        };
        let payload =
            json!({"operationId":operation,"jobId":worker.job,"name":name,"status":"running"});
        self.receipts.insert(
            operation,
            Receipt {
                name: name.into(),
                arguments: args.clone(),
                project: Some(project),
                result: Ok(payload.clone()),
            },
        );
        self.worker = Some(worker);
        Ok(payload)
    }
}
