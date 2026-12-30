//! 校验工程内嵌套序列和单次渲染的平铺快照，只通过工程槽位引用媒体。
use super::{valid_source_id, validate_timeline, ProjectDraft};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const INVALID: &str = "嵌套序列的时间、标识或内容无效，请检查时间线。";
const REFERENCE: &str = "子序列或素材引用无效，请检查时间线。";
const DEPTH: &str = "时间线不能循环引用，嵌套最多支持 4 层。";
const LIMIT: &str = "嵌套合成后每条时间线最多支持 24 轨、1000 个片段。";

fn identifier(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|id| sequence_id(id))
        .ok_or_else(|| INVALID.into())
}

fn sequence_id(id: &str) -> bool {
    id.len() <= 64
        && valid_source_id(id)
        && !matches!(id, "__proto__" | "constructor" | "prototype")
}

fn instances(timeline: &Value) -> Result<&[Value], String> {
    match timeline.get("nested") {
        None => Ok(&[]),
        Some(items) => items
            .as_array()
            .filter(|list| list.len() <= 64)
            .map(Vec::as_slice)
            .ok_or_else(|| INVALID.into()),
    }
}

pub(crate) fn is_flat(timeline: &Value) -> bool {
    timeline.is_object()
        && timeline.get("sequenceSources").is_none()
        && instances(timeline).is_ok_and(|items| items.is_empty())
}

fn end(item: &Value, key: &str, maximum: u64) -> Result<u64, String> {
    let duration = item["duration"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or(INVALID)?;
    item[key]
        .as_u64()
        .and_then(|start| start.checked_add(duration))
        .filter(|frame| *frame <= maximum)
        .ok_or_else(|| INVALID.into())
}

// 与渲染器 createTimeMap 同步，按源帧四等分做辛普森积分。只需片尾时长，无需分配逐帧表。
fn curved_seconds(points: &[(f64, f64)], duration: f64, fps: f64) -> f64 {
    let steps = (duration * fps * 4.0).ceil().max(1.0) as usize;
    let dt = duration / steps as f64;
    let mut index = 0;
    let mut reciprocal = |time: f64| {
        while index + 1 < points.len() && time >= points[index + 1].0 {
            index += 1;
        }
        let (at, speed) = points[index];
        let Some(&(next, other)) = points.get(index + 1) else {
            return 1.0 / speed;
        };
        let t = (time - at) / (next - at);
        1.0 / (speed + (other - speed) * (t * t * (3.0 - 2.0 * t)))
    };
    let mut seconds = 0.0;
    let mut previous = reciprocal(0.0);
    for i in 1..=steps {
        let start = (i - 1) as f64 * dt;
        let end = if i == steps { duration } else { i as f64 * dt };
        let mid = reciprocal((start + end) / 2.0);
        let current = reciprocal(end);
        seconds += (end - start) / 6.0 * (previous + 4.0 * mid + current);
        previous = current;
    }
    seconds
}

fn output_frames(editing: &Value, frames: u64, fps: u64, exact: bool) -> Result<u64, String> {
    let automation = &editing["automation"];
    if automation.is_null() {
        return Ok(frames);
    }
    let points = automation["points"]
        .as_array()
        .filter(|points| automation["version"] == 1 && points.len() <= 1000)
        .ok_or(INVALID)?;
    let mut speeds = Vec::with_capacity(points.len() + 1);
    for point in points {
        let at = point["at"]
            .as_f64()
            .filter(|t| (0.0..=7200.0).contains(t))
            .ok_or(INVALID)?;
        let speed = point["speed"]
            .as_f64()
            .filter(|s| (0.25..=4.0).contains(s))
            .ok_or(INVALID)?;
        if !point["gain"]
            .as_f64()
            .is_some_and(|v| (0.0..=2.0).contains(&v))
        {
            return Err(INVALID.into());
        }
        speeds.push((at, speed));
    }
    speeds.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    if speeds.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(INVALID.into());
    }
    if speeds.first().is_none_or(|point| point.0 > 0.0) {
        speeds.insert(0, (0.0, 1.0));
    }
    if frames == 0 {
        return Ok(0);
    }
    let fps = fps as f64;
    let duration = frames as f64 / fps;
    let seconds = if exact && speeds.iter().any(|point| point.1 != speeds[0].1) {
        curved_seconds(&speeds, duration, fps)
    } else {
        // 其他子序列先检查可用上界，渲染器对每个可达来源再次精算。
        duration / speeds.iter().map(|point| point.1).fold(4.0, f64::min)
    };
    Ok(((seconds * fps).round() as u64).max(1))
}

struct Sequence<'a> {
    fps: u64,
    output: u64,
    references: Vec<(&'a str, u64)>,
}

impl<'a> Sequence<'a> {
    fn parse(timeline: &'a Value, editing: &Value, fps: u64, exact: bool) -> Result<Self, String> {
        let nested = instances(timeline)?;
        let clips = timeline["clips"].as_array().ok_or(INVALID)?;
        if clips.len() + nested.len() > 1000 {
            return Err(LIMIT.into());
        }
        let maximum = 7200 * fps;
        let mut frames = 0;
        for item in clips
            .iter()
            .chain(timeline["graphics"].as_array().into_iter().flatten())
        {
            frames = frames.max(end(item, "start", maximum)?);
        }
        let mut ids = HashSet::new();
        let tracks = timeline["tracks"].as_array().ok_or(INVALID)?.len();
        let mut layers = Vec::with_capacity(nested.len());
        let mut references = Vec::with_capacity(nested.len());
        for item in nested {
            if !ids.insert(identifier(&item["id"])?)
                || item
                    .as_object()
                    .ok_or(INVALID)?
                    .iter()
                    .any(|(key, value)| match key.as_str() {
                        "id" | "sourceId" | "start" | "in" | "duration" => false,
                        "muted" | "disabled" | "transparent" => !value.is_boolean(),
                        "volumeDb" => !value.as_f64().is_some_and(|v| (-60.0..=12.0).contains(&v)),
                        _ => true,
                    })
            {
                return Err(INVALID.into());
            }
            let start = item["start"].as_u64().ok_or(INVALID)?;
            let stop = end(item, "start", maximum)?;
            // 后出现的实例须在所有与它相交的前项上方，只有不相交时才能复用轨道。
            let mut layer = 1;
            for &(left, right, previous) in &layers {
                if left < stop && start < right {
                    layer = layer.max(previous + 1);
                }
            }
            if tracks + layer > 24 {
                return Err(LIMIT.into());
            }
            layers.push((start, stop, layer));
            frames = frames.max(stop);
            references.push((identifier(&item["sourceId"])?, end(item, "in", maximum)?));
        }
        Ok(Self {
            fps,
            output: output_frames(editing, frames, fps, exact)?,
            references,
        })
    }
}

type Graph<'a> = HashMap<&'a str, Sequence<'a>>;

pub(super) fn motion_points(key: &str, value: &Value) -> bool {
    key == "motionPath"
        && value.as_array().is_some_and(|points| {
            (1..=32).contains(&points.len())
                && points.iter().all(|point| {
                    point.as_object().is_some_and(|object| object.len() == 3)
                        && point["frame"].is_u64()
                        && point["x"].is_number()
                        && point["y"].is_number()
                })
        })
}

// 轨道名称和字幕正文允许普通斜杠，只检查能携带资源或另起任务的字段。
fn forbidden(key: &str, value: &Value) -> bool {
    let field = key.to_ascii_lowercase();
    ((field.ends_with("path") && !motion_points(key, value))
        || field.ends_with("paths")
        || field.ends_with("url")
        || field.ends_with("uri")
        || field.ends_with("directory"))
        || matches!(
            field.as_str(),
            "file"
                | "filename"
                | "env"
                | "args"
                | "command"
                | "resume_from"
                | "work"
                | "workdir"
                | "output"
                | "assets"
                | "asset_id"
                | "assetid"
                | "job"
                | "delivery"
                | "sequencesources"
                | "__proto__"
                | "constructor"
                | "prototype"
        )
        || has_file_reference(value)
}

fn has_file_reference(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(has_file_reference),
        Value::Object(fields) => fields.iter().any(|(key, value)| forbidden(key, value)),
        _ => false,
    }
}

fn source_fields(source: &Value) -> Result<(), String> {
    if !source.as_object().is_some_and(|fields| fields.len() == 3)
        || !source["timeline"].is_object()
        || source["timeline"].get("speechCache").is_some()
        || !source["editing"].is_object()
        || !source["subtitles"].is_boolean()
    {
        return Err(INVALID.into());
    }
    Ok(())
}

const RENDER_FIELDS: &[&str] = &[
    "version",
    "fps",
    "width",
    "height",
    "tracks",
    "clips",
    "adjustments",
    "graphics",
    "master",
    "nested",
];

fn validate_content(
    timeline: &Value,
    editing: &Value,
    fps: u64,
    root_job: bool,
) -> Result<(), String> {
    let fields = timeline.as_object().ok_or(INVALID)?;
    if timeline["version"] != 1
        || ["width", "height"].iter().any(|key| {
            !timeline[*key]
                .as_u64()
                .is_some_and(|n| (16..=4096).contains(&n) && n % 2 == 0)
        })
        || fields.keys().any(|key| {
            !RENDER_FIELDS.contains(&key.as_str())
                && if root_job {
                    key != "sequenceSources"
                } else {
                    !matches!(
                        key.as_str(),
                        "markers"
                            | "inFrame"
                            | "outFrame"
                            | "originals"
                            | "transcriptSource"
                            | "inactiveMode"
                            | "speechCache"
                    )
                }
        })
        || editing.as_object().is_none_or(|fields| {
            fields.iter().any(|(key, field)| match key.as_str() {
                "captions" => !field.is_array(),
                "caption_style" => !field.is_object(),
                "caption_tracks" => field.as_array().is_none_or(|tracks| tracks.len() > 4),
                "caption_primary_enabled" => !field.is_boolean(),
                "automation" => false,
                _ => true,
            })
        })
    {
        return Err(INVALID.into());
    }
    let mut tracks = HashSet::new();
    for track in timeline["tracks"].as_array().ok_or(INVALID)? {
        let id = track["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or(INVALID)?;
        if !tracks.insert(id) || !matches!(track["kind"].as_str(), Some("video" | "audio")) {
            return Err(INVALID.into());
        }
    }
    let mut ids = HashSet::new();
    for clip in timeline["clips"].as_array().ok_or(INVALID)? {
        let id = clip["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or(INVALID)?;
        let duration = clip["duration"].as_u64().ok_or(INVALID)?;
        let start = clip["in"]
            .as_u64()
            .filter(|v| *v <= 3600 * fps)
            .ok_or(INVALID)?;
        let fade_in = clip["fade_in"].as_u64().ok_or(INVALID)?;
        let fade_out = clip["fade_out"].as_u64().ok_or(INVALID)?;
        if !ids.insert(id)
            || !tracks.contains(clip["track"].as_str().ok_or(INVALID)?)
            || fade_in
                .checked_add(fade_out)
                .is_none_or(|total| total > duration)
            || !clip["volume_db"]
                .as_f64()
                .is_some_and(|v| (-60.0..=12.0).contains(&v))
            || clip.get("sourceDuration").is_some_and(|value| {
                value.as_u64().is_none_or(|frames| {
                    !(1..=3600 * fps - start).contains(&frames)
                        || frames * 10 < duration
                        || frames > duration * 100
                })
            })
            || [
                "disabled",
                "audioMuted",
                "audioDetached",
                "splitLinked",
                "keepPitch",
            ]
            .iter()
            .any(|key| clip.get(*key).is_some_and(|v| !v.is_boolean()))
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

fn media_slots(timeline: &Value) -> impl Iterator<Item = &Value> {
    timeline["clips"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(
            timeline["graphics"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|layer| layer["kind"] == "image"),
        )
        .map(|item| &item["asset"])
}

pub(super) fn tab_id(tab: &Value) -> Result<&str, String> {
    if tab["name"]
        .as_str()
        .is_none_or(|name| name.trim().is_empty())
        || !tab["purpose"].is_string()
    {
        return Err("工程时间线标签无效。".into());
    }
    tab["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| INVALID.into())
}

// 兼容旧主片槽位，同名引用有歧义时不猜测素材来源。
pub(super) fn bound_slot(draft: &ProjectDraft, slot: &str) -> bool {
    if slot != "main" {
        return draft.assets.contains_key(slot);
    }
    let original = draft.assets.get("source_main");
    draft.assets.get("main").or(original).is_some_and(|asset| {
        asset.kind == "video" && original.is_none_or(|other| other.asset_id == asset.asset_id)
    })
}

pub(super) fn validate_project(draft: &ProjectDraft) -> Result<(), String> {
    let book = draft.timeline_book.as_ref();
    let tabs = match book {
        Some(book) => book["tabs"].as_array().ok_or(INVALID)?.as_slice(),
        None => &[],
    };
    if draft
        .timeline
        .iter()
        .chain(draft.editing.iter())
        .chain(book)
        .any(has_file_reference)
    {
        return Err(REFERENCE.into());
    }
    let matches_kind = |slot: &str, kind: &str| {
        if slot == "main" && kind == "video" {
            return bound_slot(draft, slot);
        }
        draft
            .assets
            .get(slot)
            .is_some_and(|asset| asset.kind == kind)
    };
    let timelines = draft
        .timeline
        .iter()
        .chain(tabs.iter().filter_map(|tab| tab.pointer("/draft/timeline")));
    if !timelines.clone().any(|timeline| {
        timeline
            .get("nested")
            .is_some_and(|value| value.as_array().is_none_or(|items| !items.is_empty()))
    }) {
        for timeline in timelines {
            validate_timeline(timeline, matches_kind)?;
        }
        return Ok(());
    }
    let active = identifier(&book.ok_or(REFERENCE)?["activeId"])?;
    // 无界面候选与保存不会渲染父级，活动子级缩短时必须在写入前核对所有父级（含禁用实例）。
    let referenced = tabs
        .iter()
        .filter_map(|tab| {
            tab.pointer("/draft/timeline/nested")
                .and_then(Value::as_array)
        })
        .flatten()
        .any(|item| item["sourceId"] == active);
    let mut graph = Graph::new();
    for tab in tabs {
        let id = tab_id(tab)?;
        if !sequence_id(id) {
            return Err(INVALID.into());
        }
        let (timeline, editing) = if id == active {
            if tab.get("draft").is_some() {
                return Err(INVALID.into());
            }
            (
                draft.timeline.as_ref().ok_or(INVALID)?,
                draft.editing.as_ref().ok_or(INVALID)?,
            )
        } else {
            let content = &tab["draft"];
            source_fields(content)?;
            (&content["timeline"], &content["editing"])
        };
        let fps = validate_timeline(timeline, matches_kind)?;
        validate_content(timeline, editing, fps, false)?;
        for slot in media_slots(timeline) {
            let slot = slot.as_str().ok_or(REFERENCE)?;
            if !sequence_id(slot) || !bound_slot(draft, slot) {
                return Err(REFERENCE.into());
            }
        }
        if graph
            .insert(
                id,
                Sequence::parse(timeline, editing, fps, id == active && referenced)?,
            )
            .is_some()
        {
            return Err(INVALID.into());
        }
    }
    if !graph.contains_key(active) {
        return Err(REFERENCE.into());
    }
    let mut heights = HashMap::new();
    for &id in graph.keys() {
        visit(&graph, id, 0, &mut heights)?;
    }
    Ok(())
}

// 同一来源可由不同深度进入。缓存子树高度，复用时仍检查当前路径的总深度。
fn visit<'a>(
    graph: &Graph<'a>,
    id: &'a str,
    depth: usize,
    heights: &mut HashMap<&'a str, usize>,
) -> Result<usize, String> {
    if depth > 4 {
        return Err(DEPTH.into());
    }
    if let Some(&height) = heights.get(id) {
        return if depth + height <= 4 {
            Ok(height)
        } else {
            Err(DEPTH.into())
        };
    }
    let node = graph.get(id).ok_or(REFERENCE)?;
    let mut height = 0;
    for &(source, end) in &node.references {
        let child = graph.get(source).ok_or(REFERENCE)?;
        if child.fps != node.fps || end > child.output {
            return Err("子序列帧率不一致或取用范围超过片尾。".into());
        }
        height = height.max(1 + visit(graph, source, depth + 1, heights)?);
    }
    heights.insert(id, height);
    Ok(height)
}

// 只校验时间线及素材表，授权路径仍由任务入口解析。空串不属于合法标签编号，专指本次任务根节点。
pub(crate) fn validate_job(job: &Value) -> Result<(), String> {
    let root = &job["timeline"];
    let review = job["kind"] == "review-timeline";
    let assets = job["assets"].as_object().ok_or(REFERENCE)?;
    let nested = !instances(root)?.is_empty();
    let sources = match (nested, root.get("sequenceSources")) {
        (false, None) => None,
        (true, Some(table)) => Some(table.as_object().ok_or(INVALID)?),
        _ => return Err(INVALID.into()),
    };
    if assets.len() > 1024
        || root
            .as_object()
            .ok_or(INVALID)?
            .iter()
            .any(|(key, val)| key != "sequenceSources" && forbidden(key, val))
        || job
            .get("editing")
            .is_some_and(|editing| !editing.is_object() || has_file_reference(editing))
        || job
            .get("subtitles")
            .is_some_and(|value| !value.is_boolean())
    {
        return Err(INVALID.into());
    }
    for (slot, asset) in assets {
        if !crate::templates::valid_slot(slot)
            || !sequence_id(slot)
            || !matches!(asset["kind"].as_str(), Some("video" | "image" | "audio"))
            || asset
                .as_object()
                .ok_or(REFERENCE)?
                .iter()
                .any(|(key, value)| match key.as_str() {
                    "kind" | "asset_id" | "path" | "sha256" => !value.is_string(),
                    // 本机审片和取景在合成前使用已探测的素材时长与音轨信息。
                    "duration" if review => !value
                        .as_f64()
                        .is_some_and(crate::media_duration::valid_asset_seconds),
                    "has_audio" if review => !value.is_boolean(),
                    _ => true,
                })
        {
            return Err(REFERENCE.into());
        }
    }
    let mut graph = Graph::new();
    let mut used = HashSet::new();
    for (id, content) in std::iter::once(("", job)).chain(
        sources
            .into_iter()
            .flatten()
            .map(|(key, item)| (key.as_str(), item)),
    ) {
        let timeline = &content["timeline"];
        if !id.is_empty() {
            source_fields(content)?;
            if !sequence_id(id) || has_file_reference(content) {
                return Err(INVALID.into());
            }
        }
        if timeline["version"] != 1 || timeline.get("fps").is_none() {
            return Err(INVALID.into());
        }
        let fps = validate_timeline(timeline, |slot, kind| {
            assets.get(slot).is_some_and(|asset| asset["kind"] == kind)
        })?;
        let tracks = timeline["tracks"].as_array().ok_or(INVALID)?;
        let items = timeline["clips"].as_array().ok_or(INVALID)?;
        if tracks.is_empty() && (!nested || !items.is_empty()) {
            return Err(INVALID.into());
        }
        if nested {
            validate_content(timeline, &content["editing"], fps, id.is_empty())?;
            let node = Sequence::parse(timeline, &content["editing"], fps, false)?;
            if node.output == 0 || graph.insert(id, node).is_some() {
                return Err(INVALID.into());
            }
        } else if items.is_empty() && timeline["graphics"].as_array().is_none_or(Vec::is_empty) {
            return Err(INVALID.into());
        }
        for slot in media_slots(timeline) {
            let slot = slot.as_str().ok_or(REFERENCE)?;
            if !assets.contains_key(slot) {
                return Err(REFERENCE.into());
            }
            used.insert(slot);
        }
    }
    if used.len() != assets.len() {
        return Err(REFERENCE.into());
    }
    if nested {
        let mut heights = HashMap::new();
        visit(&graph, "", 0, &mut heights)?;
        if heights.len() != graph.len() {
            return Err(REFERENCE.into());
        }
    }
    Ok(())
}

pub(super) fn matches_saved(draft: &ProjectDraft, timeline: &Value, job: &Value) -> bool {
    let root = &job["timeline"];
    if !RENDER_FIELDS.iter().all(|key| match *key {
        "nested" => instances(timeline).is_ok_and(|items| instances(root) == Ok(items)),
        key => timeline[key] == root[key],
    }) || validate_job(job).is_err()
    {
        return false;
    }
    if let Some(sources) = root["sequenceSources"].as_object() {
        let Some(tabs) = draft
            .timeline_book
            .as_ref()
            .and_then(|book| book["tabs"].as_array())
        else {
            return false;
        };
        let mut matched = 0;
        for tab in tabs {
            if let Some(source) = tab["id"].as_str().and_then(|id| sources.get(id)) {
                if tab["draft"] != *source {
                    return false;
                }
                matched += 1;
            }
        }
        if matched != sources.len() {
            return false;
        }
    }
    job["assets"].as_object().is_some_and(|assets| {
        assets.iter().all(|(slot, item)| {
            draft.assets.get(slot).is_some_and(|asset| {
                item["asset_id"] == asset.asset_id
                    && item["kind"] == asset.kind
                    && item
                        .get("sha256")
                        .is_none_or(|hash| hash.as_str() == asset.asset_id.get(..64))
            })
        })
    })
}
