//! 无界面剪辑的工程选择、导入、提交及当前授权代次的任务回执。
use super::jobs::Pending;
use super::Grant;
use crate::local_media::import::background::Batch;
use crate::{project::background::Document, storage};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use uuid::Uuid;
mod editing;

const INVALID: &str = "invalid_input";
const STALE: &str = "snapshot_stale";
const BUSY: &str = "not_ready";
type Reply = Result<Value, &'static str>;

struct Reference {
    id: String,
    revision: String,
    version: Uuid,
}

struct Active {
    sources: Option<Batch>,
    editing: editing::Editing,
    staged: Vec<Batch>,
    document: Document,
    project_id: Uuid,
    revision: Uuid,
    snapshot: Uuid,
    dirty: bool,
    conflict: Option<Uuid>,
}

struct Receipt {
    name: String,
    arguments: Value,
    project: Option<Uuid>,
    result: Reply,
}

#[derive(Default)]
pub(super) struct Projects {
    worker: Option<super::media::Worker>,
    pending: Option<Pending>,
    references: HashMap<Uuid, Reference>,
    active: Option<Active>,
    receipts: HashMap<Uuid, Receipt>,
}

fn fields(args: &Value, keys: &[&str]) -> Result<(), &'static str> {
    let map = args.as_object().ok_or(INVALID)?;
    if keys.len() != map.len() || keys.iter().any(|key| !map.contains_key(*key)) {
        return Err(INVALID);
    }
    Ok(())
}

fn uuid(value: &Value) -> Result<Uuid, &'static str> {
    let raw = value.as_str().ok_or(INVALID)?;
    let id = Uuid::parse_str(raw).map_err(|_| INVALID)?;
    if id.is_nil() || !id.to_string().eq_ignore_ascii_case(raw) {
        return Err(INVALID);
    }
    Ok(id)
}

fn title(args: &Value) -> Result<&str, &'static str> {
    args["name"]
        .as_str()
        .map(str::trim)
        .filter(|title| {
            !title.is_empty()
                && title.chars().count() <= 120
                && !title.chars().any(char::is_control)
        })
        .ok_or(INVALID)
}

// 工具结果同时含结构化正文和转义后的文本，预留请求 ID 和协议外壳，只在条目之间分页。
fn fit_page<T: serde::Serialize>(items: &mut Vec<T>) -> Result<(), &'static str> {
    use crate::mcp::protocol::{MAX_BYTES, MAX_ID_BYTES};
    let mut bytes = 512 + 6 * MAX_ID_BYTES;
    let fit = items
        .iter()
        .take_while(|item| {
            let data = json!(item).to_string();
            bytes += data.len() + Value::String(data).to_string().len() + 2;
            bytes < MAX_BYTES
        })
        .count();
    if fit == 0 && !items.is_empty() {
        return Err("result_too_large");
    }
    items.truncate(fit);
    Ok(())
}

impl Active {
    // 列表与画面分析必须按同一顺序签发引用。模板私有槽位不参与素材库共享。
    fn shared_assets(
        &self,
        include_library: bool,
    ) -> Result<Vec<(&str, &crate::project::ProjectAsset)>, &'static str> {
        let mut seen = std::collections::HashSet::new();
        let mut assets = Vec::new();
        for clip in self.document.timeline()?["clips"].as_array().ok_or(BUSY)? {
            let slot = clip["asset"].as_str().ok_or(BUSY)?;
            let asset = self.document.assets().get(slot).ok_or(BUSY)?;
            if seen.insert(&asset.asset_id) {
                assets.push((slot, asset));
            }
        }
        if include_library {
            for (slot, asset) in self.document.assets() {
                if slot.starts_with("lib_") && seen.insert(&asset.asset_id) {
                    if assets.len() >= 100 {
                        return Err("capacity_exceeded");
                    }
                    assets.push((slot, asset));
                }
            }
        }
        Ok(assets)
    }

    fn read(&self, name: &str, args: &Value) -> Reply {
        let timeline = self.document.timeline()?;
        let clips = timeline["clips"].as_array().ok_or(BUSY)?;
        let mut items = Vec::new();
        let mut references = HashMap::new();
        let assets: Vec<Value> = self
            .shared_assets(name != "read_timeline")?
            .into_iter()
            .enumerate()
            .map(|(index, (_, asset))| {
                let key = format!("{}-{index}", self.snapshot);
                references.insert(&asset.asset_id, key.clone());
                json!({
                    "assetId":key,"kind":asset.kind,"duration":asset.duration,
                    "hasAudio":asset.has_audio,"missing":self.document.missing(&asset.asset_id)
                })
            })
            .collect();
        let tracks = timeline["tracks"].as_array().ok_or(BUSY)?;
        let solo = tracks.iter().any(|row| row["solo"] == true);
        for (index, clip) in clips.iter().enumerate() {
            let asset = self
                .document
                .assets()
                .get(clip["asset"].as_str().ok_or(BUSY)?)
                .ok_or(BUSY)?;
            let asset_id = references.get(&asset.asset_id).ok_or(BUSY)?;
            let track = tracks
                .iter()
                .position(|track| track["id"] == clip["track"])
                .ok_or(BUSY)?;
            let start = clip["start"].as_u64().ok_or(BUSY)?;
            let end = start + clip["duration"].as_u64().ok_or(BUSY)?;
            let row = &tracks[track];
            let source_end = clip["in"].as_u64().ok_or(BUSY)?
                + clip["sourceDuration"].as_u64().unwrap_or(end - start);
            let muted = timeline["master"]["muted"] == true
                || timeline["master"]["buses"].as_array().is_some_and(|buses| {
                    buses
                        .iter()
                        .any(|bus| bus["id"] == row["busId"] && bus["muted"] == true)
                })
                || row["muted"] == true
                || (solo && row["solo"] != true)
                || clip["audioMuted"] == true
                || clip["audioDetached"] == true
                || clip["disabled"] == true;
            items.push(json!({"clipId":format!("{}-{index}",self.snapshot),"assetId":asset_id,"track":track,
                "trackKind":row["kind"],"muted":muted,"disabled":clip["disabled"]==true,
                "startFrame":start,"endFrame":end,"sourceStartFrame":clip["in"],"sourceEndFrame":source_end}));
        }
        if name == "inspect_asset" {
            fields(args, &["snapshotId", "assetId"])?;
            return assets
                .into_iter()
                .find(|item| item["assetId"] == args["assetId"])
                .ok_or(STALE);
        }
        fields(args, &["snapshotId"])?;
        Ok(json!({"items":if name=="read_timeline"{items}else{assets}}))
    }
}

impl Projects {
    fn can_switch(&self) -> bool {
        self.pending.is_none()
            && self.worker.is_none()
            && !self
                .active
                .as_ref()
                .is_some_and(|project| project.dirty || project.sources.is_some())
    }

    pub fn actions(&self, grant: &Grant, config: &storage::StorageConfig) -> Vec<&'static str> {
        let mut actions = vec!["list_projects"];
        if !grant.edit {
            return actions;
        }
        actions.extend(["get_project_operation", "get_operation_receipt"]);
        if self.pending.is_none()
            && self.worker.is_none()
            && self.receipts.len() < 100
            && !self
                .active
                .as_ref()
                .is_some_and(|a| a.sources.is_some() || a.conflict.is_some())
        {
            actions.push("request_project_action");
        }
        if self.can_switch() {
            actions.push("open_project");
            if self.receipts.len() < 100 {
                actions.extend(["create_project", "duplicate_project"]);
                if grant.desktop {
                    actions.push("open_in_desktop");
                }
            }
        }
        if let Some(active) = &self.active {
            actions.extend([
                "get_edit_context",
                "list_edit_workflows",
                "get_project_status",
                "get_job",
                "get_operation",
                "list_jobs",
                "read_timeline",
                "list_assets",
                "inspect_asset",
                "inspect_item",
            ]);
            if self.pending.is_some() {
                actions.push("cancel_job");
            } else if self.receipts.len() < 100 && active.sources.is_none() {
                if active.conflict.is_some() {
                    actions.push("save_draft_copy");
                } else {
                    actions.push("request_save_project");
                    if grant.source.is_some() && self.receipts.len() < 99 {
                        actions.extend(["request_import_media", "request_local_media_import"]);
                    }
                }
            }
        }
        self.edit_actions(grant, config, &mut actions);
        let remaining = 100usize.saturating_sub(self.receipts.len());
        actions.retain(|action| match *action {
            "preview_montage" => remaining >= 5,
            "inspect_source" | "review_montage"
                if self.active.as_ref().is_some_and(|a| a.sources.is_some()) =>
            {
                remaining >= 3
            }
            "request_apply_edits" | "request_export" => remaining >= 2,
            "inspect_source"
            | "review_montage"
            | "transcribe_media"
            | "preview_splits"
            | "analyze_scenes"
            | "search_assets"
            | "preview_subject"
            | "preview_reframe"
            | "preview_story_edit"
            | "preview_caption_style"
            | "preview_timeline"
            | "preview_transcript_edits"
            | "auto_edit"
            | "preview_edits"
            | "render_preview"
            | "verify_export" => remaining > 0,
            "request_project_action" if !self.can_switch() => remaining >= 2,
            _ => true,
        });
        actions
    }

    pub(super) fn invalidate_grant(&mut self) {
        // 先停止旧任务，再释放暂存素材、候选和工程。仅保留受理过的操作号及其额度。
        self.worker = None;
        self.pending = None;
        self.active = None;
        self.references.clear();
        for receipt in self.receipts.values_mut() {
            *receipt = Receipt {
                name: String::new(),
                arguments: Value::Null,
                project: None,
                result: Err(STALE),
            };
        }
    }

    pub fn reset_references(&mut self) {
        self.references.retain(|key, _| {
            self.active
                .as_ref()
                .is_some_and(|active| active.project_id == *key)
        });
    }

    pub fn reference(&mut self, id: &str, revision: &str) -> (Uuid, Uuid) {
        if let Some((key, saved)) = self
            .references
            .iter()
            .find(|(_, saved)| saved.id == id && saved.revision == revision)
        {
            return (*key, saved.version);
        }
        let key = Uuid::new_v4();
        let version = Uuid::new_v4();
        self.references.insert(
            key,
            Reference {
                id: id.into(),
                revision: revision.into(),
                version,
            },
        );
        (key, version)
    }

    pub fn handoff(
        &mut self,
        args: &Value,
        grant: &Grant,
        config: &storage::StorageConfig,
        send: impl FnOnce(super::desktop::Request) -> Result<(), &'static str>,
    ) -> Reply {
        if !grant.edit || !grant.desktop {
            return Err(if grant.edit {
                "desktop_not_granted"
            } else {
                "edit_not_granted"
            });
        }
        fields(args, &["operationId", "projectId", "expectedRevision"])?;
        let operation = uuid(&args["operationId"])?;
        if let Some(previous) = self.replay(operation, "open_in_desktop", args) {
            return previous;
        }
        if !self.can_switch() {
            return Err(BUSY);
        }
        if self.receipts.len() >= 100 {
            return Err("capacity_exceeded");
        }
        let key = uuid(&args["projectId"])?;
        let version = uuid(&args["expectedRevision"])?;
        let saved = self
            .references
            .get(&key)
            .filter(|saved| saved.version == version)
            .ok_or(STALE)?;
        let request = super::desktop::Request {
            operation_id: operation,
            project_id: uuid(&json!(saved.id))?,
            revision: saved.revision.clone(),
            generation: grant.generation,
        };
        request.verify(grant, config, &grant.owner)?;
        let receipt = Receipt {
            name: "open_in_desktop".into(),
            arguments: args.clone(),
            project: None,
            result: Err("operation_unconfirmed"),
        };
        let entry = self.receipts.entry(operation).or_insert(receipt);
        let result=send(request).map(|()|json!({
            "operationId":operation,"name":"open_in_desktop","projectId":key,"revision":version,"status":"succeeded"
        }));
        entry.result = result.clone();
        result
    }

    fn load(
        &self,
        args: &Value,
        config: &storage::StorageConfig,
        grant: &Grant,
    ) -> Result<Document, &'static str> {
        let key = uuid(&args["projectId"])?;
        let version = uuid(&args["expectedRevision"])?;
        let saved = self
            .references
            .get(&key)
            .filter(|entry| entry.version == version)
            .ok_or(STALE)?;
        Document::load(config, &grant.owner, &saved.id, &saved.revision)
    }

    fn activate(&mut self, document: Document) -> Value {
        let (project_id, revision) = if let Some(active) = self
            .active
            .as_ref()
            .filter(|active| active.document.id() == document.id())
        {
            let version = Uuid::new_v4();
            self.references.insert(
                active.project_id,
                Reference {
                    id: document.id().to_owned(),
                    revision: document.revision.clone(),
                    version,
                },
            );
            (active.project_id, version)
        } else {
            self.reference(document.id(), &document.revision)
        };
        let snapshot = Uuid::new_v4();
        self.active = Some(Active {
            sources: None,
            editing: editing::Editing::default(),
            document,
            project_id,
            revision,
            snapshot,
            dirty: false,
            conflict: None,
            staged: Vec::new(),
        });
        json!({"projectId":project_id,"revision":revision,"snapshotId":snapshot})
    }

    fn current(&self, args: &Value) -> Result<&Active, &'static str> {
        let snapshot = uuid(&args["snapshotId"])?;
        self.active
            .as_ref()
            .filter(|active| active.snapshot == snapshot)
            .ok_or(STALE)
    }

    fn replay(&self, operation: Uuid, name: &str, args: &Value) -> Option<Reply> {
        self.receipts.get(&operation).map(|entry| {
            if entry.arguments.is_null()
                || entry.project.is_some_and(|project| {
                    Some(project) != self.active.as_ref().map(|active| active.project_id)
                })
            {
                Err(STALE)
            } else if entry.name == name && entry.arguments == *args {
                entry.result.clone()
            } else {
                Err(INVALID)
            }
        })
    }

    pub(super) fn refresh(
        &mut self,
        config: &storage::StorageConfig,
        grant: &Grant,
        check: &impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.finish_media(config, grant, check)?;
        check()?;
        self.settle(config, grant, false);
        Ok(())
    }

    fn settle(&mut self, config: &storage::StorageConfig, grant: &Grant, cancel: bool) {
        if !self
            .pending
            .as_ref()
            .is_some_and(|pending| cancel || pending.ready())
        {
            return;
        }
        let pending = self.pending.take().unwrap();
        let operation = pending.operation;
        let job = pending.job;
        let action = self
            .receipts
            .get(&operation)
            .map(|receipt| receipt.name.clone())
            .unwrap_or_default();
        let sources = self
            .receipts
            .get(&operation)
            .is_some_and(|receipt| receipt.arguments["placement"] == "sources");
        let result = if cancel {
            drop(pending);
            Err("cancelled")
        } else {
            pending.finish().and_then(|batch| {
                let active = self.active.as_mut().ok_or(STALE)?;
                active.document.require_current(config, &grant.owner)?;
                if sources {
                    batch.catalog()?;
                    active.editing = editing::Editing::default();
                    active.sources = Some(batch);
                    active.snapshot = Uuid::new_v4();
                    return Ok(active.snapshot);
                }
                let mut updated = active.document.clone();
                for (file, size) in batch.files().zip(batch.video_sizes()) {
                    if action == "request_local_media_import" {
                        updated.import_library(file)?;
                    } else {
                        if file.kind == "video" {
                            updated.fit_first_video(size)?;
                        }
                        updated.append(file)?;
                    }
                }
                active.document = updated;
                active.sources = None;
                active.editing = editing::Editing::default();
                active.staged.push(batch);
                active.snapshot = Uuid::new_v4();
                active.dirty = true;
                Ok(active.snapshot)
            })
        };
        let mut payload = json!({"operationId":operation,"jobId":job,"name":action});
        match result {
            Ok(snapshot) => {
                payload["status"] = json!("succeeded");
                payload["snapshotId"] = json!(snapshot);
            }
            Err("cancelled") => payload["status"] = json!("cancelled"),
            Err(code) => {
                payload["status"] = json!("failed");
                payload["reason"] = json!(code);
            }
        }
        if let Some(receipt) = self.receipts.get_mut(&operation) {
            receipt.result = Ok(payload);
        }
    }

    pub fn dispatch(
        &mut self,
        name: &str,
        args: &Value,
        grant: &Grant,
        config: &storage::StorageConfig,
        check: impl Fn() -> Result<(), &'static str> + Send + Sync + 'static,
    ) -> Reply {
        if !grant.edit {
            return Err("edit_not_granted");
        }
        if name == "preview_story_edit" {
            // 运行中和已完成的重放都先核对本次授权。
            editing::require_story_access(grant)?;
        }
        check()?;
        self.finish_media(config, grant, &check)?;
        if let Some(worker) = &self.worker {
            if name == worker.action && args.get("operationId").is_some() {
                if let Some(receipt) = self.replay(uuid(&args["operationId"])?, name, args) {
                    return receipt;
                }
            }
        }
        if self.worker.is_some()
            && !matches!(
                name,
                "get_edit_context"
                    | "get_project_status"
                    | "get_project_operation"
                    | "get_operation_receipt"
                    | "get_job"
                    | "get_operation"
                    | "list_jobs"
                    | "cancel_job"
            )
        {
            return Err(BUSY);
        }
        if name == "cancel_job" && self.worker.is_some() {
            return self.cancel_media(args);
        }
        if name == "cancel_job" {
            fields(args, &["snapshotId", "jobId"])?;
            self.current(args)?;
            let job = uuid(&args["jobId"])?;
            if !self
                .pending
                .as_ref()
                .is_some_and(|pending| pending.job == job)
            {
                return Err(STALE);
            }
            self.settle(config, grant, true);
        } else {
            self.settle(config, grant, false);
        }
        match name {
            "get_operation_receipt" => {
                fields(args, &["operationId"])?;
                let id = uuid(&args["operationId"])?;
                let entry = self
                    .receipts
                    .get(&id)
                    .filter(|r| {
                        !r.arguments.is_null()
                            && (r.project.is_none()
                                || r.project == self.active.as_ref().map(|a| a.project_id))
                    })
                    .ok_or(STALE)?;
                let status = match &entry.result {
                    Ok(row) if row["reason"] == "operation_unconfirmed" => "needs_reconciliation",
                    Ok(row) => row["status"].as_str().ok_or(BUSY)?,
                    Err("operation_unconfirmed") => "needs_reconciliation",
                    Err(_) => "failed",
                };
                return Ok(
                    json!({"name":entry.name,"status":status,"operationId":id,"historical":false}),
                );
            }
            "inspect_item" => {
                self.current(args)?;
                let active = self.active.as_mut().ok_or(BUSY)?;
                active.document.require_current(config, &grant.owner)?;
                return editing::inspect_item(active, args, grant);
            }
            "read_timeline" | "list_assets" | "inspect_asset" => {
                let active = self.current(args)?;
                return active.read(name, args);
            }
            "get_project_operation" => {
                fields(args, &["operationId"])?;
                return self
                    .receipts
                    .get(&uuid(&args["operationId"])?)
                    .filter(|entry| entry.project.is_none())
                    .ok_or(STALE)?
                    .result
                    .clone();
            }
            "get_job" | "get_operation" | "list_jobs" | "cancel_job" => {
                let active = self.current(args)?;
                if name == "get_operation" {
                    fields(args, &["snapshotId", "operationId"])?;
                    return self
                        .receipts
                        .get(&uuid(&args["operationId"])?)
                        .filter(|entry| entry.project == Some(active.project_id))
                        .ok_or(STALE)?
                        .result
                        .clone();
                }
                let mut results = self
                    .receipts
                    .values()
                    .filter(|entry| entry.project == Some(active.project_id))
                    .filter_map(|entry| entry.result.as_ref().ok());
                if name == "list_jobs" {
                    let map = args.as_object().ok_or(INVALID)?;
                    if map
                        .keys()
                        .any(|key| !matches!(key.as_str(), "snapshotId" | "offset" | "limit"))
                    {
                        return Err(INVALID);
                    }
                    let offset = match args.get("offset") {
                        None => 0,
                        Some(n) => n.as_u64().filter(|v| *v <= 100).ok_or(INVALID)? as usize,
                    };
                    let limit = match args.get("limit") {
                        None => 20,
                        Some(n) => {
                            n.as_u64().filter(|v| (1..=20).contains(v)).ok_or(INVALID)? as usize
                        }
                    };
                    let mut rows: Vec<_> = results.collect();
                    rows.sort_by_key(|row| row["jobId"].as_str().unwrap_or_default());
                    let total = rows.len();
                    let mut items = rows
                        .into_iter()
                        .skip(offset)
                        .take(limit)
                        .collect::<Vec<_>>();
                    fit_page(&mut items)?;
                    let next = offset + items.len();
                    return Ok(json!({"items":items,"nextOffset":(next<total).then_some(next)}));
                }
                fields(args, &["snapshotId", "jobId"])?;
                let query = uuid(&args["jobId"])?.to_string();
                return results
                    .find(|item| item["jobId"] == query)
                    .cloned()
                    .ok_or(STALE);
            }
            "list_edit_workflows" => {
                fields(args, &["snapshotId"])?;
                let active = self.current(args)?;
                return Ok(active.workflows(&self.actions(grant, config)));
            }
            "get_edit_context" | "get_project_status" => {
                let active = if name == "get_edit_context" {
                    fields(args, &[])?;
                    self.active.as_ref().ok_or(BUSY)?
                } else {
                    fields(args, &["snapshotId"])?;
                    self.current(args)?
                };
                let timeline = active.document.timeline()?;
                let clips = timeline["clips"].as_array().ok_or(BUSY)?;
                let frames = clips
                    .iter()
                    .chain(timeline["graphics"].as_array().into_iter().flatten())
                    .map(|clip| {
                        clip["start"].as_u64().unwrap() + clip["duration"].as_u64().unwrap()
                    })
                    .max()
                    .unwrap_or(0);
                return Ok(
                    json!({"projectId":active.project_id,"snapshotId":active.snapshot,"revision":active.revision,
                    "fps":30,"width":timeline["width"].as_u64().unwrap_or(1080),"height":timeline["height"].as_u64().unwrap_or(1440),"durationFrames":frames,"timelineEmpty":frames==0,"saveState":if active.dirty{"modified"}else{"saved"},
                    "activeJobId":self.pending.as_ref().map(|pending|pending.job).or_else(||self.worker.as_ref().map(|worker|worker.job)),"draftRef":active.conflict}),
                );
            }
            "open_project" => {
                fields(args, &["projectId", "expectedRevision"])?;
                if !self.can_switch() {
                    return Err(BUSY);
                }
                let document = self.load(args, config, grant)?;
                return Ok(self.activate(document));
            }
            "create_project"
            | "duplicate_project"
            | "save_draft_copy"
            | "request_save_project"
            | "request_import_media"
            | "request_local_media_import"
            | "request_project_action" => {}
            _ => return self.edit(name, args, grant, config, check),
        }
        let operation = uuid(&args["operationId"])?;
        if let Some(replayed) = self.replay(operation, name, args) {
            return replayed;
        }
        if self.pending.is_some() {
            return Err(BUSY);
        }
        if self.receipts.len() >= 100 {
            return Err("capacity_exceeded");
        }
        if matches!(name, "request_import_media" | "request_local_media_import") {
            if name == "request_local_media_import" && args.get("placement").is_some() {
                return Err(INVALID);
            }
            if self.active.as_ref().is_some_and(|a| a.sources.is_some()) {
                return Err(BUSY);
            }
            if args.get("placement").is_some() {
                fields(
                    args,
                    &["snapshotId", "operationId", "filePaths", "placement"],
                )?;
                if args["placement"] != "sources" {
                    return Err(INVALID);
                }
                let active = self.current(args)?;
                if active.dirty || !active.document.blank_for_montage() {
                    return Err(BUSY);
                }
            } else {
                fields(args, &["snapshotId", "operationId", "filePaths"])?;
            }
            let folder = grant.source.clone().ok_or("source_not_granted")?;
            let active = self.current(args)?;
            let project = active.project_id;
            if active.conflict.is_some() {
                return Err(STALE);
            }
            active.document.require_current(config, &grant.owner)?;
            if self.receipts.len() >= 99 {
                return Err("capacity_exceeded");
            }
            let paths: Vec<PathBuf> =
                serde_json::from_value(args["filePaths"].clone()).map_err(|_| INVALID)?;
            if paths.is_empty() || paths.len() > 100 || paths.iter().any(|path| !path.is_absolute())
            {
                return Err(INVALID);
            }
            let pending = Pending::start(operation, config.clone(), folder, paths, check)?;
            let payload =
                json!({"name":name,"operationId":operation,"jobId":pending.job,"status":"running"});
            self.receipts.insert(
                operation,
                Receipt {
                    name: name.into(),
                    arguments: args.clone(),
                    project: Some(project),
                    result: Ok(payload.clone()),
                },
            );
            self.pending = Some(pending);
            return Ok(payload);
        }
        let saving = name == "request_save_project";
        // 桌面由人选工程，后台只接受本次清单给出的版本引用。另存副本不切走当前草稿。
        let project_action = if name == "request_project_action" {
            match args["action"].as_str().ok_or(INVALID)? {
                "create" => {
                    fields(args, &["action", "operationId", "name"])?;
                    "create"
                }
                "open" => {
                    fields(
                        args,
                        &["action", "operationId", "projectId", "expectedRevision"],
                    )?;
                    "open"
                }
                "save_copy" => {
                    fields(args, &["action", "operationId", "snapshotId", "name"])?;
                    "save_copy"
                }
                _ => return Err(INVALID),
            }
        } else {
            name
        };
        if project_action == "open" {
            if !self.can_switch() {
                return Err(BUSY);
            }
            let document = self.load(args, config, grant)?;
            check()?;
            let mut output = self.activate(document);
            output["operationId"] = json!(operation);
            output["name"] = json!(name);
            output["status"] = json!("succeeded");
            self.receipts.insert(
                operation,
                Receipt {
                    name: name.into(),
                    arguments: args.clone(),
                    project: None,
                    result: Ok(output.clone()),
                },
            );
            return Ok(output);
        }
        let copy_snapshot = if project_action == "save_copy" {
            Some(self.current(args)?.snapshot)
        } else {
            None
        };
        let mut document = match project_action {
            "save_copy" => {
                let current = self.current(args)?;
                if current.sources.is_some() || current.conflict.is_some() {
                    return Err(BUSY);
                }
                if current.dirty && self.receipts.len() >= 99 {
                    return Err("capacity_exceeded");
                }
                current.document.require_current(config, &grant.owner)?;
                current.document.duplicate(title(args)?)
            }
            "request_save_project" => {
                fields(args, &["operationId", "snapshotId"])?;
                let current = self.current(args)?;
                if current.sources.is_some() || current.conflict.is_some() {
                    return Err(BUSY);
                }
                if current
                    .document
                    .require_current(config, &grant.owner)
                    .is_err()
                {
                    if let Some(active) = self.active.as_mut().filter(|active| active.dirty) {
                        active.conflict.get_or_insert_with(Uuid::new_v4);
                    }
                    return Err(STALE);
                }
                current.document.clone()
            }
            "save_draft_copy" => {
                fields(args, &["operationId", "draftRef", "name"])?;
                let reference = uuid(&args["draftRef"])?;
                self.active
                    .as_ref()
                    .filter(|active| active.conflict == Some(reference))
                    .ok_or(STALE)?
                    .document
                    .duplicate(title(args)?)
            }
            _ => {
                if !self.can_switch() {
                    return Err(BUSY);
                }
                if matches!(project_action, "create_project" | "create") {
                    if project_action == "create_project" {
                        fields(args, &["operationId", "name"])?;
                    }
                    Document::blank(&grant.owner, title(args)?)?
                } else {
                    fields(
                        args,
                        &["operationId", "name", "projectId", "expectedRevision"],
                    )?;
                    self.load(args, config, grant)?.duplicate(title(args)?)
                }
            }
        };
        let job_id = Uuid::new_v4();
        self.receipts.insert(
            operation,
            Receipt {
                name: name.into(),
                arguments: args.clone(),
                project: None,
                result: Err("operation_unconfirmed"),
            },
        );
        let result = (|| {
            let mut publications = Vec::new();
            if let Some(active) = &self.active {
                for batch in &active.staged {
                    publications.push(
                        batch
                            .publish(|| check().map_err(String::from))
                            .map_err(|_| "save_failed")?,
                    );
                }
            }
            let result = document.save(config, &grant.owner, check);
            if result.is_ok() || result == Err("operation_unconfirmed") {
                for publication in publications {
                    publication.commit();
                }
            }
            result
        })()
        .map(|_| {
            let mut output = if let Some(snapshot) = copy_snapshot {
                let (project_id, revision) = self.reference(document.id(), &document.revision);
                json!({"projectId":project_id,"revision":revision,"snapshotId":snapshot})
            } else {
                // 只允许同一草稿的原地保存携带已确认的成片，切换、冲突另存和复制都不会继承预览。
                let saved = if saving {
                    self.active.as_mut().map(|active| active.editing.for_save())
                } else {
                    None
                };
                let response = self.activate(document);
                if let (Some(active), Some(editing)) = (&mut self.active, saved) {
                    active.editing = editing;
                }
                response
            };
            output["operationId"] = json!(operation);
            output["name"] = json!(name);
            output["status"] = json!("succeeded");
            if saving {
                output["jobId"] = json!(job_id);
            }
            output
        });
        if let Some(receipt) = self.receipts.get_mut(&operation) {
            receipt.result = result.clone();
            if saving {
                receipt.project = self.active.as_ref().map(|active| active.project_id);
            }
        }
        result
    }
}
