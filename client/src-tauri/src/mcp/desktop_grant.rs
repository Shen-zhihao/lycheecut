//! 两个桌面桥共用选区、授权、工具目录与回执编码，不接入独立无界面工程。
use super::branding;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;
use uuid::Uuid;

const CATALOG: &str = include_str!("../../../../contracts/mcp/v1/tools.json");
pub const VERSION: &str = "2025-11-25";
pub(super) fn negotiated_version(requested: &Value) -> &'static str {
    match requested.as_str() {
        Some("2025-06-18") => "2025-06-18",
        _ => VERSION,
    }
}
pub const MAX_BYTES: usize = 65536;
pub(crate) const MAX_ID_BYTES: usize = 256;
pub(super) const INVALID: &str = "invalid_input";
const STALE: &str = "snapshot_stale";
pub const DENIED: &str = "permission_denied";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Range {
    start_frame: u32,
    end_frame: u32,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Clip {
    clip_id: Uuid,
    asset_id: Uuid,
    track: u8,
    track_kind: String,
    muted: bool,
    start_frame: u32,
    end_frame: u32,
    source_start_frame: u32,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Asset {
    asset_id: Uuid,
    kind: String,
    duration_frames: Option<u32>,
    has_audio: Option<bool>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    kind: String,
    fps: u8,
    duration_frames: u32,
    ranges: Vec<Range>,
    clips: Vec<Clip>,
    assets: Vec<Asset>,
}

impl Selection {
    fn is_empty(&self) -> bool {
        self.duration_frames == 0
            && self.kind == "all"
            && self.ranges.is_empty()
            && self.assets.is_empty()
            && self.clips.is_empty()
    }
    pub fn is_full(&self) -> bool {
        self.is_empty()
            || self.kind == "all"
                && self.ranges.len() == 1
                && self.ranges[0].start_frame == 0
                && self.ranges[0].end_frame == self.duration_frames
    }
    pub fn valid(&self) -> bool {
        if self.is_empty() {
            return self.fps == 30;
        }
        let ids: HashSet<_> = self.assets.iter().map(|a| a.asset_id).collect();
        let mut used = HashSet::new();
        matches!(self.kind.as_str(), "all" | "clip" | "captions")
            && self.fps == 30
            && (1..=108000).contains(&self.duration_frames)
            && (1..=100).contains(&self.ranges.len())
            && (1..=100).contains(&self.assets.len())
            && (1..=10000).contains(&self.clips.len())
            && ids.len() == self.assets.len()
            && self
                .assets
                .iter()
                .all(|a| matches!(a.kind.as_str(), "video" | "audio" | "image"))
            && self
                .ranges
                .iter()
                .all(|r| r.start_frame < r.end_frame && r.end_frame <= self.duration_frames)
            && self.clips.iter().all(|c| {
                used.insert(c.asset_id);
                ids.contains(&c.asset_id)
                    && matches!(c.track_kind.as_str(), "video" | "audio")
                    && (1..=8).contains(&c.track)
                    && c.start_frame < c.end_frame
                    && c.end_frame <= self.duration_frames
                    && c.source_start_frame <= 108000 - (c.end_frame - c.start_frame)
                    && self
                        .ranges
                        .iter()
                        .any(|r| c.start_frame >= r.start_frame && c.end_frame <= r.end_frame)
            })
            && used == ids
    }
}

pub struct Grant {
    pub read_only: bool,
    pub automation: bool,
    pub script: bool,
    pub history: bool,
    pub id: Uuid,
    pub revision: Uuid,
    pub expires_at: String,
    pub selection: Selection,
    cursors: HashMap<Uuid, (String, u32, u32, usize)>,
}

impl Grant {
    pub fn new(selection: Selection, expires_at: String) -> Self {
        Self {
            read_only: true,
            automation: false,
            script: false,
            history: false,
            id: Uuid::new_v4(),
            revision: Uuid::new_v4(),
            expires_at,
            selection,
            cursors: HashMap::new(),
        }
    }
    pub fn refresh(&mut self, id: Uuid, selection: Selection) {
        self.id = id;
        self.revision = Uuid::new_v4();
        self.selection = selection;
        self.cursors.clear();
    }
    pub fn allows(&self, name: &str) -> bool {
        if !tools().iter().any(|tool| tool["name"] == name) {
            return false;
        }
        match name {
            "get_connection_status" | "get_capabilities" => true,
            "request_local_media_import" => self.automation && self.selection.is_full(),
            "preview_story_edit" => {
                self.automation
                    && self.script
                    && self.selection.is_full()
                    && !self.selection.is_empty()
            }
            "analyze_scenes" | "search_assets" | "read_scene_results" | "preview_reframe"
            | "preview_subject" => {
                self.automation && self.selection.is_full() && !self.selection.is_empty()
            }
            "get_operation_receipt" => self.history && self.selection.is_full(),
            _ if self.selection.is_empty() => match name {
                "get_edit_context" | "read_timeline" | "list_assets" => {
                    self.read_only || self.automation
                }
                "list_edit_workflows" => self.read_only || self.automation,
                "request_import_media"
                | "request_save_project"
                | "request_project_action"
                | "get_job"
                | "get_operation"
                | "list_jobs" => self.automation,
                "get_project_status" => self.automation,
                _ => false,
            },
            "read_script" | "find_transcript" | "preview_timeline" => {
                self.automation && self.script
            }
            _ => self.automation || (self.read_only && !is_edit(name)),
        }
    }
    pub fn check_snapshot(&self, name: &str, args: &Value) -> Result<(), &'static str> {
        if !self.allows(name) {
            return Err(DENIED);
        }
        let fields = args.as_object().ok_or(INVALID)?;
        if name == "get_operation_receipt" {
            if fields.len() != 1 {
                return Err(INVALID);
            }
            return uuid(&args["operationId"]).map(|_| ());
        }
        if name == "get_project_status" && fields.len() != 1 {
            return Err(INVALID);
        }
        if name == "request_local_media_import" {
            let kinds = args["kinds"].as_array().ok_or(INVALID)?;
            let mut unique = HashSet::new();
            if fields.len() != 3
                || kinds.is_empty()
                || kinds.len() > 3
                || kinds.iter().any(|item| {
                    !matches!(item.as_str(), Some("video" | "image" | "audio"))
                        || !unique.insert(item.as_str())
                })
            {
                return Err(INVALID);
            }
            uuid(&args["operationId"])?;
        }
        if uuid(&args["snapshotId"])? != self.id {
            return Err(STALE);
        }
        Ok(())
    }
    pub fn call(&mut self, name: &str, args: &Value) -> Result<Value, &'static str> {
        let fields = args.as_object().ok_or(INVALID)?;
        let selection = &self.selection;
        match name {
            "get_connection_status" => status_result(args, "approved"),
            "get_capabilities" | "get_edit_context" if !fields.is_empty() => Err(INVALID),
            "get_capabilities" => Ok(
                json!({"contractVersion":1,"actions":tools().iter().filter(|tool| self.allows(tool["name"].as_str().unwrap_or(""))).map(|tool|json!({"name":tool["name"],"version":1})).collect::<Vec<_>>(),"projectMode":"timeline","expiresAt":self.expires_at,"limits":{"defaultLimit":20,"maxLimit":50,"maxBytes":MAX_BYTES}}),
            ),
            "list_edit_workflows" => {
                if fields.len() != 1 || !self.allows(name) {
                    return Err(if fields.len() == 1 { DENIED } else { INVALID });
                }
                if uuid(&args["snapshotId"])? != self.id {
                    return Err(STALE);
                }
                let mut items = Vec::new();
                let mut workflow =
                    |id: &str, label: &str, description: &str, context: &str, actions: &[&str]| {
                        if actions.iter().all(|action| self.allows(action)) {
                            items.push(json!({"id":id,"label":label,"description":description,
                            "requiredContext":context,"actions":actions}));
                        }
                    };
                workflow(
                    "cleanup-pauses",
                    "清理停顿",
                    "检测停顿，按选中的区间生成试听候选。",
                    "hasVideo",
                    &["detect_pauses", "preview_edits"],
                );
                workflow(
                    "filler-cleanup",
                    "口头禅清理",
                    "核对可靠词时码，用 cut_words 逐处预演删减。",
                    "hasWordTimings",
                    &["read_word_timings", "preview_timeline"],
                );
                workflow(
                    "caption-proofread",
                    "字幕校对",
                    "按字幕编号预览校字结果，保留原音画。",
                    "hasCaptions",
                    &["read_script", "find_transcript", "preview_timeline"],
                );
                workflow(
                    "short-version",
                    "剪成短版",
                    "用 cut 选择要删减的整句，先核对原速主轨和音画。",
                    "hasCaptions",
                    &["read_script", "preview_timeline"],
                );
                workflow(
                    "story-edit",
                    "智能选镜与成片",
                    "按已授权的镜头和台词预演高光、空镜、包装与混音。",
                    "hasVideo",
                    &[
                        "analyze_scenes",
                        "preview_story_edit",
                        "get_candidate_summary",
                    ],
                );
                workflow(
                    "split-clip",
                    "分割片段",
                    "核对片段边界，按时间线绝对帧预演分割。",
                    "hasVideo",
                    &["read_timeline", "preview_splits"],
                );
                workflow(
                    "review-video",
                    "审片",
                    "检查现有工程的画面、字幕和实录疑点，不改动时间线。",
                    "hasVideo",
                    &["review_video"],
                );
                Ok(json!({"snapshotId":self.id, "items":items}))
            }
            "get_edit_context" => {
                if !self.allows(name) {
                    return Err(DENIED);
                }
                Ok(
                    json!({"snapshotId":self.id,"revision":self.revision,"fps":30,"durationFrames":selection.duration_frames,"ranges":selection.ranges,"kind":selection.kind}),
                )
            }
            "read_timeline" | "list_assets" | "inspect_asset" => {
                self.check_snapshot(name, args)?;
                if name == "inspect_asset" {
                    if fields.len() != 2 {
                        return Err(INVALID);
                    }
                    let id = uuid(&args["assetId"])?;
                    return selection
                        .assets
                        .iter()
                        .find(|a| a.asset_id == id)
                        .map(|a| json!(a))
                        .ok_or(DENIED);
                }
                if fields.keys().any(|key| {
                    !matches!(
                        key.as_str(),
                        "snapshotId" | "cursor" | "limit" | "startFrame" | "endFrame"
                    )
                }) {
                    return Err(INVALID);
                }
                let limit = fields
                    .get("limit")
                    .map_or(Some(20), Value::as_u64)
                    .filter(|v| (1..=50).contains(v))
                    .ok_or(INVALID)? as usize;
                let (start, end) = match (fields.get("startFrame"), fields.get("endFrame")) {
                    (None, None) => (0, selection.duration_frames),
                    (Some(a), Some(b)) => {
                        let a = a.as_u64().ok_or(INVALID)?;
                        let b = b.as_u64().ok_or(INVALID)?;
                        if a >= b || b > selection.duration_frames as u64 {
                            return Err(INVALID);
                        }
                        (a as u32, b as u32)
                    }
                    _ => return Err(INVALID),
                };
                let offset = if let Some(cursor) = fields.get("cursor") {
                    let (action, from, to, index) =
                        self.cursors.get(&uuid(cursor)?).ok_or(STALE)?;
                    if action != name || (*from, *to) != (start, end) {
                        return Err(STALE);
                    }
                    *index
                } else {
                    0
                };
                let mut seen = HashSet::new();
                let mut rows = selection
                    .clips
                    .iter()
                    .filter(|clip| clip.start_frame < end && clip.end_frame > start)
                    .filter_map(|clip| {
                        if name == "list_assets" {
                            if !seen.insert(clip.asset_id) {
                                return None;
                            }
                            return selection
                                .assets
                                .iter()
                                .find(|a| a.asset_id == clip.asset_id)
                                .map(|a| json!(a));
                        }
                        let mut item = clip.clone();
                        item.start_frame = item.start_frame.max(start);
                        item.end_frame = item.end_frame.min(end);
                        item.source_start_frame += item.start_frame - clip.start_frame;
                        Some(json!(item))
                    })
                    .skip(offset)
                    .take(limit + 1)
                    .collect::<Vec<_>>();
                let next = if rows.len() > limit {
                    rows.pop();
                    let entry = (name.to_owned(), start, end, offset + limit);
                    let existing = self
                        .cursors
                        .iter()
                        .find_map(|(id, value)| (value == &entry).then_some(*id));
                    if existing.is_none() && self.cursors.len() >= 10000 {
                        return Err("result_too_large");
                    }
                    let id = existing.unwrap_or_else(Uuid::new_v4);
                    self.cursors.insert(id, entry);
                    Some(id)
                } else {
                    None
                };
                Ok(json!({"items":rows,"nextCursor":next}))
            }
            _ => Err(INVALID),
        }
    }
}

fn uuid(value: &Value) -> Result<Uuid, &'static str> {
    let raw = value.as_str().ok_or(INVALID)?;
    Uuid::parse_str(raw)
        .ok()
        .filter(|id| id.to_string().eq_ignore_ascii_case(raw))
        .ok_or(INVALID)
}

pub fn is_edit(name: &str) -> bool {
    !matches!(
        name,
        "get_connection_status"
            | "get_edit_context"
            | "get_capabilities"
            | "read_timeline"
            | "list_assets"
            | "inspect_asset"
            | "list_edit_workflows"
    )
}
pub fn tools() -> &'static [Value] {
    static TOOLS: OnceLock<Vec<Value>> = OnceLock::new();
    TOOLS.get_or_init(|| branding::tool_catalog(CATALOG))
}

pub(super) fn tools_offset(params: &Value, count: usize) -> Result<usize, &'static str> {
    if !params.is_null()
        && (!params.is_object()
            || params.as_object().is_some_and(|fields| {
                fields
                    .keys()
                    .any(|key| !matches!(key.as_str(), "cursor" | "_meta"))
            })
            || params.get("_meta").is_some_and(|value| !value.is_object()))
    {
        return Err("Invalid list parameters");
    }
    let Some(cursor) = params.get("cursor") else {
        return Ok(0);
    };
    let raw = cursor
        .as_str()
        .and_then(|text| text.strip_prefix("tools-"))
        .ok_or("Invalid tools cursor")?;
    raw.parse::<usize>()
        .ok()
        .filter(|offset| *offset > 0 && *offset < count && raw == offset.to_string())
        .ok_or("Invalid tools cursor")
}

pub(super) fn tools_page(catalog: &[Value], offset: usize) -> Option<Value> {
    if offset != 0 && offset >= catalog.len() {
        return None;
    }
    // 为转义后的最大请求编号、JSON-RPC 封装、分页游标和换行预留空间。
    const TOOL_BYTES: usize = MAX_BYTES - MAX_ID_BYTES * 6 - 256;
    let mut bytes = 0;
    let mut end = offset;
    for tool in catalog.get(offset..)? {
        bytes += tool.to_string().len() + 1;
        if bytes > TOOL_BYTES {
            break;
        }
        end += 1;
    }
    if end == offset && offset < catalog.len() {
        return None;
    }
    let mut page = json!({"tools":&catalog[offset..end]});
    if end < catalog.len() {
        page["nextCursor"] = json!(format!("tools-{end}"));
    }
    Some(page)
}

pub fn status_result(args: &Value, status: &str) -> Result<Value, &'static str> {
    status_wait(args)?;
    Ok(json!({"status":status}))
}

pub fn status_wait(args: &Value) -> Result<Duration, &'static str> {
    let fields = args.as_object().ok_or(INVALID)?;
    if fields.is_empty() {
        return Ok(Duration::ZERO);
    }
    if fields.len() != 1 {
        return Err(INVALID);
    }
    let milliseconds = fields
        .get("waitMs")
        .and_then(Value::as_u64)
        .filter(|value| *value <= 30_000)
        .ok_or(INVALID)?;
    Ok(Duration::from_millis(milliseconds))
}

pub fn tool_result(result: Result<Value, &str>) -> Value {
    let (data, error) = match result {
        Ok(data) => (data, false),
        Err(code) => {
            let denial = match code {
                "untrusted_host" => Some("此连接未获授权。请使用当前工作区生成的通用 Agent 配置并保留 env，或使用原来的签名连接。"),
                "grant_changed" => Some("授权已更新。请先调用 get_connection_status 和 get_capabilities，再重新列出工程。不要重发原写操作。"),
                "grant_missing" => Some("尚未授权或授权已撤销。请在剪辑工作区打开「无界面 MCP」检查授权。"),
                "grant_invalid" => Some("本机授权记录无法解析，请更新 LycheeCut 并检查授权。"),
                "workspace_changed" => Some("工作目录已变更，请在当前工作区重新授权。"),
                "account_changed" => Some("当前账号与工程授权不一致，请核对登录账号并重新授权。"),
                "session_scope_changed" => Some("账号或工作区已切换，请使用新的 MCP 连接。"),
                "confirmation_required" => Some("请先查看同版预览、核对候选并取得用户明确确认，再应用剪辑。"),
                "edit_not_granted" => Some("请在「无界面 MCP」中授权工程读写，再重新连接。"),
                "desktop_not_granted" => Some("请先授权桌面唤起，再重新连接。"),
                "processing_not_granted" => Some("请先授权转写和试剪，再重新连接。"),
                "script_not_granted" => Some("本次操作涉及字幕正文，请授权字幕正文并重新连接。"),
                "preview_not_granted" => Some("请先授权预览并重新连接。"),
                "source_not_granted" => Some("尚未授权素材目录。请在设置中选择素材文件夹并重新连接。"),
                "output_not_granted" => Some("尚未授权导出目录。请在设置中选择导出文件夹并重新连接。"),
                "output_in_workspace" => Some("不能导出到应用工作目录。请选择工作目录以外的授权文件夹。"),
                "output_directory_mismatch" => Some("导出文件必须直接保存在授权目录内，不能写入父目录或子目录。请用 get_capabilities 的 includeDirectories 查询，或更换导出目录后重新连接。"),
                "output_unavailable" => Some("无法访问导出位置。请检查文件夹是否存在、磁盘是否连接以及系统访问权限。"),
                "output_directory_changed" => Some("导出目录已变更，请重新选择文件夹并重新连接。"),
                _ => None,
            };
            if let Some(message) = denial {
                let data = json!({"code":DENIED,"reason":code,"message":message,"retryable":false});
                return json!({"content":[{"type":"text","text":data.to_string()}],"isError":true});
            }
            let message = match code {
                "grant_storage_unavailable" => "无法从钥匙串读取本机授权，请在 LycheeCut 中检查无界面授权。".to_owned(),
                "login_storage_unavailable" => "无法从钥匙串读取登录状态，请打开 LycheeCut 核对登录。".to_owned(),
                "runtime_unavailable" => "随包运行组件核验失败，请检查应用安装是否完整。".to_owned(),
                "output_exists" => "同名文件已存在，请更换导出文件名。".to_owned(),
                STALE => format!("快照或引用已失效。连接仍获批时请读取新快照，连接已关闭时请在{}重新授权。", branding::host_label()),
                "media_busy" => "桌面正在处理另一项任务。".to_owned(),
                "desktop_busy" => "桌面有未保存的修改或正在处理任务。请先在桌面处理，再决定是否重新打开。".to_owned(),
                "operation_unconfirmed" => "结果待核对。请用原 operationId 或取消时的 jobId 查询，勿重复提交。".to_owned(),
                "not_ready" => {
                    "请检查桌面和前置条件。未领取的请求已失效，查询无结果不代表任务失败，请勿自动重发。".to_owned()
                }
                INVALID => "参数无效，请核对本次工具的字段和选区。".to_owned(),
                "result_too_large" => "请缩小查询范围。".to_owned(),
                _ => "请检查本次共享范围与授权。".to_owned(),
            };
            (
                json!({"code":code,"message":message,"retryable":false}),
                true,
            )
        }
    };
    let mut payload = json!({"content":[{"type":"text","text":data.to_string()}],"isError":error});
    if !error {
        payload["structuredContent"] = data;
    }
    payload
}

#[cfg(test)]
mod tests {
    use super::*;
    fn grant() -> Grant {
        let snapshot: Selection = serde_json::from_value(json!({
            "kind":"clip", "durationFrames":180, "fps":30, "ranges":[{"startFrame":0,"endFrame":90}],
            "clips":[{
                "clipId":Uuid::new_v4(), "assetId":"22222222-2222-4222-8222-222222222222",
                "track":1,"trackKind":"video","startFrame":0,"endFrame":90,"sourceStartFrame":10,"muted":false
            }],
            "assets":[{
                "assetId":"22222222-2222-4222-8222-222222222222",
                "kind":"video","durationFrames":180,"hasAudio":true
            }]
        })).unwrap();
        assert!(snapshot.valid());
        let mut grant = Grant::new(snapshot, "2026-12-15T00:00:00Z".to_owned());
        grant.id = Uuid::parse_str("11111111-1111-4111-8111-111111111111").unwrap();
        grant
    }
    #[test]
    fn story_edit_needs_full_picture_and_script_permission() {
        let mut grant = grant();
        grant.automation = true;
        grant.script = true;
        assert!(!grant.allows("preview_story_edit"));
        grant.selection.kind = "all".into();
        grant.selection.ranges[0].end_frame = 180;
        assert!(grant.allows("preview_story_edit"));
        grant.script = false;
        assert!(!grant.allows("preview_story_edit"));
        grant.script = true;
        grant.automation = false;
        assert!(!grant.allows("preview_story_edit"));
    }
    #[test]
    fn vision_tools_are_scoped_to_approved_whole_timeline() {
        let mut grant = grant();
        for action in [
            "analyze_scenes",
            "search_assets",
            "read_scene_results",
            "preview_subject",
            "preview_reframe",
        ] {
            assert!(!grant.allows(action));
            grant.automation = true;
            assert!(!grant.allows(action));
            grant.selection.kind = "all".into();
            grant.selection.ranges[0].end_frame = 180;
            assert!(grant.allows(action));
            grant.selection.kind = "clip".into();
            grant.automation = false;
        }
    }
    #[test]
    fn discovery_rejects_unknown_or_out_of_range_positions() {
        let count = tools().len();
        assert_eq!(tools_offset(&json!({}), count), Ok(0));
        assert_eq!(tools_offset(&json!({"cursor":"tools-1"}), count), Ok(1));
        for cursor in [
            json!(1),
            json!("tools-0"),
            json!("tools-01"),
            json!("tools-+1"),
            json!("tools--1"),
            json!(format!("tools-{count}")),
            json!(format!("tools-{}", usize::MAX)),
        ] {
            assert!(tools_offset(&json!({"cursor":cursor}), count).is_err());
        }
        assert!(tools_offset(&json!({"limit":1}), count).is_err());
        assert!(tools_page(tools(), count).is_none());
        assert!(tools_page(tools(), usize::MAX).is_none());
    }

    #[test]
    fn workflow_cards_only_advertise_authorized_actions() {
        let mut grant = grant();
        let args = json!({"snapshotId":grant.id});
        let cards = |grant: &mut Grant| {
            grant.call("list_edit_workflows", &args).unwrap()["items"]
                .as_array()
                .unwrap()
                .clone()
        };
        assert!(cards(&mut grant).is_empty());
        grant.automation = true;
        let limited = cards(&mut grant);
        assert!(!limited.is_empty());
        for card in &limited {
            assert!(card["actions"]
                .as_array()
                .unwrap()
                .iter()
                .all(|name| grant.allows(name.as_str().unwrap())));
        }
        assert!(limited.iter().any(|card| card["id"] == "split-clip"));
        assert!(limited.iter().any(|card| card["id"] == "review-video"));
        assert!(!limited.iter().any(|card| card["id"] == "caption-proofread"));
        grant.script = true;
        let all = cards(&mut grant);
        assert!(!all.iter().any(|card| card["id"] == "vertical-short"));
        for id in ["caption-proofread", "short-version", "filler-cleanup"] {
            let actions = all.iter().find(|card| card["id"] == id).unwrap()["actions"]
                .as_array()
                .unwrap();
            assert!(actions.contains(&json!("preview_timeline")));
            assert!(!actions.contains(&json!("preview_transcript_edits")));
            if id == "filler-cleanup" {
                assert!(actions.contains(&json!("read_word_timings")));
            }
        }
        assert!(!grant.allows("unknown_tool"));
    }

    #[test]
    fn receipt_needs_history_and_operation_id_but_never_a_snapshot() {
        let mut grant = grant();
        grant.selection.kind = "all".into();
        grant.selection.ranges[0].end_frame = grant.selection.duration_frames;
        grant.automation = true;
        let name = "get_operation_receipt";
        let operation = Uuid::new_v4();
        let args = json!({"operationId":operation});
        assert_eq!(grant.check_snapshot(name, &args), Err(DENIED));
        grant.history = true;
        grant.read_only = false;
        grant.automation = false;
        assert!(grant.check_snapshot(name, &args).is_ok());
        assert_eq!(
            grant.check_snapshot(
                name,
                &json!({"operationId":operation,"snapshotId":grant.id})
            ),
            Err(INVALID)
        );
        assert_eq!(
            grant.check_snapshot(name, &json!({"operationId":"bad"})),
            Err(INVALID)
        );
        assert_eq!(
            grant.call("list_edit_workflows", &json!({"snapshotId":grant.id})),
            Err(DENIED)
        );
        assert_eq!(
            grant.check_snapshot("get_project_status", &json!({"snapshotId":grant.id})),
            Err(DENIED)
        );
    }
    #[test]
    fn empty_timeline_only_exposes_actions_that_do_not_require_media() {
        let empty =
            json!({"kind":"all","fps":30,"durationFrames":0,"clips":[],"assets":[],"ranges":[]});
        let selection: Selection = serde_json::from_value(empty.clone()).unwrap();
        assert!(selection.valid() && selection.is_full());
        for (key, value) in [
            ("kind", json!("clip")),
            ("durationFrames", json!(60)),
            ("ranges", json!([{"startFrame":0,"endFrame":0}])),
            ("fps", json!(24)),
        ] {
            let mut invalid = empty.clone();
            invalid[key] = value;
            assert!(!serde_json::from_value::<Selection>(invalid)
                .unwrap()
                .valid());
        }
        let mut grant = Grant::new(selection, String::new());
        assert!(!grant.allows("request_local_media_import"));
        assert!(!grant.allows("request_import_media"));
        assert!(!grant.allows("request_project_action"));
        let args = json!({"snapshotId":grant.id});
        assert_eq!(
            grant.call("read_timeline", &args).unwrap(),
            json!({"items":[],"nextCursor":null})
        );
        assert_eq!(
            grant.call("get_edit_context", &json!({})).unwrap()["durationFrames"],
            0
        );
        grant.automation = true;
        grant.script = true;
        assert!(grant.allows("request_local_media_import"));
        let request =
            json!({"snapshotId":grant.id,"operationId":Uuid::new_v4(),"kinds":["image","video"]});
        assert!(grant
            .check_snapshot("request_local_media_import", &request)
            .is_ok());
        for patch in [
            json!({"path":"/tmp"}),
            json!({"approved":true}),
            json!({"kinds":["video","video"]}),
            json!({"kinds":[]}),
            json!({"kinds":["text"]}),
            json!({"operationId":"bad"}),
        ] {
            let mut args = request.clone();
            args.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert_eq!(
                grant.check_snapshot("request_local_media_import", &args),
                Err(INVALID)
            );
        }
        let mut partial = self::grant();
        partial.automation = true;
        assert!(!partial.allows("request_local_media_import"));
        assert!(grant.allows("request_import_media"));
        assert!(grant.allows("request_project_action"));
        assert!(grant.allows("get_job"));
        assert!(grant.allows("get_project_status"));
        for tool in [
            "request_export",
            "auto_edit",
            "transcribe_media",
            "inspect_asset",
            "read_script",
            "get_operation_receipt",
        ] {
            assert!(!grant.allows(tool), "{tool}");
        }
    }
    #[test]
    fn automation_does_not_expose_script_without_separate_grant() {
        let mut grant = grant();
        assert!(grant.allows("get_connection_status"));
        assert!(!grant.allows("get_operation_receipt"));
        assert_eq!(
            grant.call("get_connection_status", &json!({})).unwrap(),
            json!({"status":"approved"})
        );
        assert!(!grant.allows("auto_edit"));
        assert!(!grant.allows("inspect_caption_settings"));
        assert!(!grant.allows("preview_caption_style"));
        assert!(!grant.allows("preview_transcript_edits"));
        assert!(!grant.allows("request_local_media_import"));
        assert!(!grant.allows("request_import_media"));
        assert!(!grant.allows("request_save_project"));
        assert!(!grant.allows("request_project_action"));
        grant.automation = true;
        assert!(grant.allows("auto_edit"));
        assert!(grant.allows("inspect_caption_settings"));
        assert!(grant.allows("preview_caption_style"));
        assert!(grant.allows("preview_transcript_edits"));
        assert!(grant.allows("request_import_media"));
        assert!(grant.allows("request_save_project"));
        assert!(grant.allows("request_project_action"));
        assert!(!grant.allows("get_operation_receipt"));
        assert!(!grant.allows("read_script"));
        assert!(!grant.allows("find_transcript"));
        assert!(!grant.allows("preview_timeline"));
        let capabilities_before_history = grant.call("get_capabilities", &json!({})).unwrap();
        let actions_before_history = capabilities_before_history["actions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|action| action["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert!(!actions_before_history.contains(&"get_operation_receipt"));
        grant.selection.kind = "all".into();
        grant.selection.ranges[0].end_frame = grant.selection.duration_frames;
        grant.automation = false;
        grant.read_only = false;
        grant.history = true;
        assert!(grant.allows("get_operation_receipt"));
        assert!(!grant.allows("request_export"));
        assert!(!grant.allows("get_edit_context"));
        assert!(!grant.allows("read_timeline"));
        assert!(!grant.allows("inspect_asset"));
        assert!(!grant.allows("inspect_caption_settings"));
        assert!(!grant.allows("preview_caption_style"));
        assert!(!grant.allows("preview_transcript_edits"));
        assert!(!grant.allows("request_local_media_import"));
        assert!(!grant.allows("request_import_media"));
        assert!(!grant.allows("request_save_project"));
        assert!(!grant.allows("request_project_action"));
        let capabilities_with_history = grant.call("get_capabilities", &json!({})).unwrap();
        let actions_with_history = capabilities_with_history["actions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|action| action["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert!(actions_with_history.contains(&"get_operation_receipt"));
        assert!(!actions_with_history.contains(&"request_export"));
        assert!(!actions_with_history.contains(&"get_edit_context"));
        assert!(!actions_with_history.contains(&"read_timeline"));
        assert!(!actions_with_history.contains(&"inspect_asset"));
        grant.automation = true;
        grant.script = true;
        assert!(grant.allows("read_script"));
        assert!(grant.allows("preview_timeline"));
        let catalog = tools();
        let unique: HashSet<_> = catalog
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(unique.len(), catalog.len());
    }
    #[test]
    fn examples_and_rejections() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../../contracts/mcp/v1/examples.json"))
                .unwrap();
        let mut grant = grant();
        assert_eq!(fixture["protocolVersion"], VERSION);
        let defaults: HashSet<_> = tools()
            .into_iter()
            .filter_map(|tool| {
                let name = tool["name"].as_str()?;
                grant.allows(name).then(|| name.to_owned())
            })
            .collect();
        assert_eq!(
            defaults,
            serde_json::from_value(fixture["defaultTools"].clone()).unwrap()
        );
        for tool in tools() {
            let name = tool["name"].as_str().unwrap();
            if is_edit(name) {
                continue;
            }
            let mut args = fixture["inputs"][name].clone();
            let value = grant.call(name, &args).unwrap();
            assert!(tool["outputSchema"]["required"]
                .as_array()
                .unwrap()
                .iter()
                .all(|key| value.get(key.as_str().unwrap()).is_some()));
            if name == "read_timeline" {
                assert_eq!(value["items"][0]["sourceStartFrame"], 40);
                assert_eq!(value["items"][0]["endFrame"], 72);
            }
            let bad = &fixture["denied"][name];
            assert_eq!(
                grant.call(name, &bad["arguments"]).unwrap_err(),
                bad["code"].as_str().unwrap()
            );
            args["path"] = json!("/private");
            assert_eq!(grant.call(name, &args), Err(INVALID));
        }
        for row in fixture["reject"].as_array().unwrap() {
            assert_eq!(
                grant
                    .call(row["name"].as_str().unwrap(), &row["arguments"])
                    .unwrap_err(),
                row["code"].as_str().unwrap()
            );
        }
    }
    #[test]
    fn uuid_case_preserves_scope_and_requires_hyphens() {
        let mut grant = grant();
        grant.id = Uuid::new_v4();
        let asset = Uuid::new_v4();
        grant.selection.assets[0].asset_id = asset;
        grant.selection.clips[0].asset_id = asset;
        let mut args = json!({"snapshotId":grant.id.to_string().to_uppercase(),"assetId":asset.to_string().to_uppercase()});
        assert_eq!(
            grant.call("inspect_asset", &args).unwrap()["assetId"],
            json!(asset)
        );
        let mut preview = json!({"snapshotId":args["snapshotId"]});
        assert_eq!(
            grant.check_snapshot("preview_splits", &preview),
            Err(DENIED)
        );
        grant.automation = true;
        assert_eq!(grant.check_snapshot("preview_splits", &preview), Ok(()));
        preview["snapshotId"] = json!(Uuid::new_v4());
        assert_eq!(grant.check_snapshot("preview_splits", &preview), Err(STALE));
        preview["snapshotId"] = json!(grant.id.simple().to_string());
        assert_eq!(
            grant.check_snapshot("preview_splits", &preview),
            Err(INVALID)
        );
        assert_eq!(
            grant.check_snapshot("preview_timeline", &preview),
            Err(DENIED)
        );
        args["assetId"] = json!(asset.simple().to_string());
        assert_eq!(grant.call("inspect_asset", &args), Err(INVALID));
    }

    #[test]
    fn pages_are_bound_to_grant_action_and_window() {
        let mut grant = grant();
        let mut second = grant.selection.clips[0].clone();
        second.clip_id = Uuid::new_v4();
        grant.selection.clips.push(second);
        let mut args = json!({"snapshotId":grant.id,"limit":1});
        let first = grant.call("read_timeline", &args).unwrap();
        args["cursor"] = json!(first["nextCursor"].as_str().unwrap().to_uppercase());
        let next = grant.call("read_timeline", &args).unwrap();
        assert!(next["nextCursor"].is_null());
        assert_ne!(first["items"], next["items"]);
        assert_eq!(grant.call("list_assets", &args), Err(STALE));
        args["startFrame"] = json!(1);
        args["endFrame"] = json!(50);
        assert_eq!(grant.call("read_timeline", &args), Err(STALE));
        grant.id = Uuid::new_v4();
        assert_eq!(grant.call("read_timeline", &args), Err(STALE));
    }
}
