//! 画面索引只能在本次快照内选镜。进程接收工程槽位，宿主只看到公开引用和帧区间。
use super::*;
use serde::Deserialize;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Shot {
    asset_id: String,
    start_frame: u64,
    end_frame: u64,
    timeline_frame: u64,
    #[serde(skip_serializing)]
    output_frame: Option<u64>,
    reason: Reason,
}

#[derive(Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Reason {
    Query,
    Caption,
    Diversity,
}

fn options(args: &Value) -> Reply {
    let fields = args.as_object().ok_or(INVALID)?;
    uuid(&args["snapshotId"])?;
    uuid(&args["operationId"])?;
    let mode = args["mode"].as_str().ok_or(INVALID)?;
    match mode {
        "highlights" | "broll" => {
            uuid(&args["indexJobId"])?;
        }
        "finish"
            if ["style", "title", "look", "audio", "ratio"]
                .iter()
                .any(|key| fields.contains_key(*key)) => {}
        _ => return Err(INVALID),
    }
    let mut options = serde_json::Map::new();
    for (key, value) in fields {
        let valid = match key.as_str() {
            "snapshotId" | "operationId" => continue,
            "indexJobId" if mode != "finish" => continue,
            "mode" => true,
            "query" if mode != "finish" => vision::text(value, 120),
            "shotSeconds" if mode != "finish" => {
                value.as_u64().is_some_and(|n| (1..=12).contains(&n))
            }
            "targetSeconds" if mode == "highlights" => {
                value.as_u64().is_some_and(|n| (1..=600).contains(&n))
            }
            "order" if mode == "highlights" => {
                matches!(value.as_str(), Some("relevance" | "source"))
            }
            "style" => matches!(value.as_str(), Some("clean" | "cinema" | "lively")),
            "title" => vision::text(value, 60),
            "look" => matches!(
                value.as_str(),
                Some("neutral" | "cinema" | "warm" | "cool" | "mono")
            ),
            "audio" => matches!(value.as_str(), Some("speech" | "balanced")),
            "ratio" => matches!(
                value.as_str(),
                Some("9:16" | "16:9" | "3:4" | "4:3" | "1:1" | "4:5")
            ),
            "detector" if fields.contains_key("ratio") => {
                matches!(value.as_str(), Some("portrait" | "object"))
            }
            "pace" if fields.contains_key("ratio") => {
                matches!(value.as_str(), Some("steady" | "normal" | "fast"))
            }
            _ => false,
        };
        if !valid {
            return Err(INVALID);
        }
        options.insert(key.clone(), value.clone());
    }
    Ok(Value::Object(options))
}

struct Index<'a> {
    rows: &'a [Value],
    slots: HashMap<&'a str, &'a str>,
}

// 只按 list_assets 的签发顺序反查，不按文件名、路径或内容散列猜测槽位。
fn current_index<'a>(active: &'a Active, args: &Value) -> Result<Index<'a>, &'static str> {
    let job = uuid(&args["indexJobId"])?;
    let (_, rows) = active
        .editing
        .vision
        .index
        .as_ref()
        .filter(|(id, rows)| *id == job && !rows.is_empty())
        .ok_or(STALE)?;
    let catalog = active.shared_assets(true)?;
    let mut ordinals = HashMap::new();
    for row in rows {
        let id = row["assetId"].as_str().ok_or(VERIFY)?;
        if ordinals.contains_key(id) {
            continue;
        }
        let ordinal = vision::reference(&row["assetId"], active.snapshot)?;
        if id != format!("{}-{ordinal}", active.snapshot) {
            return Err(VERIFY);
        }
        ordinals.insert(id, ordinal);
    }
    // 再次比对当前可见区间，包括同素材只上轨了部分区间、隐藏或已离线的情况。
    let requested = ordinals.values().copied().collect();
    let allowed = vision::allowed_ranges(active, Some(&requested))?;
    for row in rows {
        let ordinal = ordinals
            .get(row["assetId"].as_str().ok_or(VERIFY)?)
            .ok_or(STALE)?;
        let start = row["startFrame"].as_u64().ok_or(VERIFY)?;
        let end = row["endFrame"].as_u64().ok_or(VERIFY)?;
        if start >= end
            || !allowed.get(ordinal).is_some_and(|ranges| {
                ranges
                    .iter()
                    .any(|&(left, right)| left <= start && end <= right)
            })
        {
            return Err(VERIFY);
        }
    }
    let mut slots = HashMap::new();
    for (id, ordinal) in ordinals {
        let &(slot, _) = catalog.get(ordinal).ok_or(STALE)?;
        if !crate::templates::valid_slot(slot) {
            return Err(VERIFY);
        }
        slots.insert(id, slot);
    }
    Ok(Index { rows, slots })
}

pub(super) fn prepare(
    active: &Active,
    args: &Value,
    config: &storage::StorageConfig,
) -> Result<(Value, Value), &'static str> {
    let options = options(args)?;
    if args["mode"] != "highlights"
        && active.document.timeline()?["clips"]
            .as_array()
            .is_none_or(Vec::is_empty)
    {
        return Err(BUSY);
    }
    if args["mode"] == "finish" {
        return Ok((options, active.document.source(config)?));
    }
    let index = current_index(active, args)?;
    let library: Vec<_> = index
        .slots
        .values()
        .copied()
        .filter(|slot| slot.starts_with("lib_"))
        .collect();
    let mut source = active.document.story_source(config, &library)?;
    source["slots"] = json!(index.slots);
    source["index"] = json!(index.rows);
    // 工作进程仅在本轮需要台词定位时读取投影后的转写，不写字幕或公开逐词记录。
    if args["mode"] == "broll"
        && args.get("query").is_none()
        && active.document.captions().is_empty()
    {
        if let Some((_, speech)) = &active.editing.speech {
            source["speech"] = json!({"captions":speech["captions"],"unverified":speech["unverified"],"fps":speech["fps"]});
        }
    }
    Ok((options, source))
}

fn end_frame(item: &Value) -> Result<u64, &'static str> {
    item["start"]
        .as_u64()
        .ok_or(VERIFY)?
        .checked_add(item["duration"].as_u64().ok_or(VERIFY)?)
        .ok_or(VERIFY)
}

struct OutputClock {
    frames: u64,
    slowest: f64,
    fastest: f64,
}

impl OutputClock {
    fn new(data: &Value, source_frames: u64) -> Result<Self, &'static str> {
        let automation = &data["editing"]["automation"];
        let points = if automation.is_null() {
            &[][..]
        } else {
            automation["points"]
                .as_array()
                .filter(|points| automation["version"] == 1 && points.len() <= 1000)
                .ok_or(VERIFY)?
                .as_slice()
        };
        let mut times = HashSet::with_capacity(points.len());
        let mut slowest = 4.0_f64;
        let mut fastest = 0.25_f64;
        for point in points {
            let at = point["at"]
                .as_f64()
                .filter(|value| (0.0..=7200.0).contains(value))
                .ok_or(VERIFY)?;
            let speed = point["speed"]
                .as_f64()
                .filter(|value| (0.25..=4.0).contains(value))
                .ok_or(VERIFY)?;
            // 时间非负，统一正负零后按数值去重，允许控制点乱序。
            if !times.insert(at.abs().to_bits()) {
                return Err(VERIFY);
            }
            slowest = slowest.min(speed);
            fastest = fastest.max(speed);
        }
        // normalizeAutomation 在缺少零时刻时补上原速起点，音量变化不影响时钟。
        if !times.contains(&0) {
            slowest = slowest.min(1.0);
            fastest = fastest.max(1.0);
        }
        let clock = Self {
            frames: data["frames"].as_u64().ok_or(VERIFY)?,
            slowest,
            fastest,
        };
        let (minimum, maximum) = clock.bounds(source_frames);
        if source_frames == 0
            || data["sourceFrames"] != source_frames
            || !(minimum.max(1)..=maximum.max(1)).contains(&clock.frames)
        {
            return Err(VERIFY);
        }
        Ok(clock)
    }

    fn bounds(&self, frame: u64) -> (u64, u64) {
        if self.slowest == self.fastest {
            // 与 timelineProjection 一致，恒速先换算成秒，再按 30 fps 取整。
            let exact = (frame as f64 / 30.0 / self.fastest * 30.0).round() as u64;
            return (exact, exact);
        }
        // 曲线由渲染器积分，向外取整避免半帧处的浮点误差误拒合法结果。
        (
            (frame as f64 / self.fastest).floor() as u64,
            (frame as f64 / self.slowest).ceil() as u64,
        )
    }

    fn shot_frame(&self, start: u64, output: Option<u64>) -> Result<u64, &'static str> {
        if self.slowest == 1.0 && self.fastest == 1.0 && output.is_none() {
            return Ok(start);
        }
        // 片尾取整可能碰到右开边界，只能落到成片最后一帧。
        let (first, last) = self.bounds(start);
        let final_frame = self.frames - 1;
        output
            .filter(|frame| (first.min(final_frame)..=last.min(final_frame)).contains(frame))
            .ok_or(VERIFY)
    }
}

// 原有片段只能做包装、调色、混音和构图。高光允许裁短原有配乐，空镜只能追加画面。
fn selected_clips<'a>(
    original: &Value,
    next: &'a Value,
    mode: &str,
) -> Result<Vec<&'a Value>, &'static str> {
    let tracks = original["tracks"].as_array().ok_or(VERIFY)?;
    let next_tracks = next["tracks"].as_array().ok_or(VERIFY)?;
    let overlay = mode == "broll";
    if next_tracks.len() != tracks.len() + usize::from(overlay)
        || tracks.iter().zip(next_tracks).any(|(before, after)| {
            ["id", "kind", "hidden", "locked"]
                .iter()
                .any(|key| before[key] != after[key])
        })
    {
        return Err(VERIFY);
    }
    let target = match mode {
        "highlights" => tracks.iter().find(|track| track["kind"] == "video"),
        "broll" => next_tracks
            .last()
            .filter(|track| track["kind"] == "video" && track["muted"] == true),
        _ => None,
    };
    if mode != "finish"
        && target.is_none_or(|track| track["hidden"] == true || track["locked"] == true)
    {
        return Err(VERIFY);
    }
    let original_clips = original["clips"].as_array().ok_or(VERIFY)?;
    let mut unchanged = HashMap::new();
    for clip in original_clips {
        unchanged.insert(clip["id"].as_str().ok_or(VERIFY)?, clip);
    }
    let mut selected = Vec::new();
    for clip in next["clips"].as_array().ok_or(VERIFY)? {
        if target.is_some_and(|track| track["id"] == clip["track"]) {
            if clip["disabled"] == true || (overlay && clip["audioMuted"] != true) {
                return Err(VERIFY);
            }
            selected.push(clip);
            continue;
        }
        let before = unchanged
            .remove(clip["id"].as_str().ok_or(VERIFY)?)
            .ok_or(VERIFY)?;
        if ["asset", "track", "in", "start", "disabled"]
            .iter()
            .any(|key| before[key] != clip[key])
        {
            return Err(VERIFY);
        }
        if mode == "highlights" {
            if !tracks
                .iter()
                .any(|track| track["id"] == clip["track"] && track["kind"] == "audio")
                || end_frame(clip)? > end_frame(before)?
                || clip
                    .get("sourceDuration")
                    .is_some_and(|duration| *duration != clip["duration"])
            {
                return Err(VERIFY);
            }
        } else if before["duration"] != clip["duration"]
            || before["sourceDuration"] != clip["sourceDuration"]
        {
            return Err(VERIFY);
        }
    }
    if mode != "highlights" && !unchanged.is_empty() {
        return Err(VERIFY);
    }
    let images = |timeline: &Value| {
        timeline["graphics"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["kind"] == "image")
            .map(|item| item["asset"].clone())
            .collect::<Vec<_>>()
    };
    if images(original) != images(next) {
        return Err(VERIFY);
    }
    selected.sort_unstable_by_key(|clip| clip["start"].as_u64());
    Ok(selected)
}

fn verified_shots(
    active: &Active,
    args: &Value,
    next: &Value,
    data: &Value,
    source_frames: u64,
) -> Result<Vec<Shot>, &'static str> {
    let clock = OutputClock::new(data, source_frames)?;
    let mode = args["mode"].as_str().ok_or(VERIFY)?;
    let original = active.document.timeline()?;
    let clips = selected_clips(original, next, mode)?;
    let rows = data["shots"]
        .as_array()
        .filter(|rows| rows.len() <= 100 && rows.len() == clips.len())
        .ok_or(VERIFY)?;
    if mode == "finish" {
        return Ok(Vec::new());
    }
    let index = current_index(active, args)?;
    let primary = original["tracks"]
        .as_array()
        .ok_or(VERIFY)?
        .iter()
        .find(|track| track["kind"] == "video" && track["hidden"] != true)
        .ok_or(VERIFY)?;
    let main_clips = original["clips"].as_array().ok_or(VERIFY)?;
    let expected_reason = if args.get("query").is_some() {
        Reason::Query
    } else if mode == "broll" {
        Reason::Caption
    } else {
        Reason::Diversity
    };
    let mut used = HashSet::new();
    let mut shots: Vec<Shot> = Vec::with_capacity(rows.len());
    let mut previous_end = 0;
    for (row, clip) in rows.iter().zip(clips) {
        if !row.is_object()
            || !row["reason"].is_string()
            || row.get("outputFrame").is_some_and(Value::is_null)
        {
            return Err(VERIFY);
        }
        let mut shot = Shot::deserialize(row).map_err(|_| VERIFY)?;
        let slot = index.slots.get(shot.asset_id.as_str()).ok_or(VERIFY)?;
        let duration = shot
            .end_frame
            .checked_sub(shot.start_frame)
            .filter(|length| *length > 0)
            .ok_or(VERIFY)?;
        let end = shot.timeline_frame.checked_add(duration).ok_or(VERIFY)?;
        if shot.reason != expected_reason
            || shot.end_frame > MAX_SAFE_INTEGER
            || end > source_frames
            || shot.timeline_frame < previous_end
            || (mode == "highlights" && shot.timeline_frame != previous_end)
            || args["shotSeconds"]
                .as_u64()
                .is_some_and(|seconds| duration > seconds * 30)
            || args["targetSeconds"]
                .as_u64()
                .is_some_and(|seconds| end > seconds * 30)
            || clip["asset"] != *slot
            || clip["start"] != shot.timeline_frame
            || clip["in"] != shot.start_frame
            || clip["duration"] != duration
            || clip
                .get("sourceDuration")
                .is_some_and(|length| *length != duration)
            || clip["effects"]["reverse"] == true
            || clip["effects"].get("freeze").is_some()
            || clip["effects"].get("speedRamp").is_some()
        {
            return Err(VERIFY);
        }
        if mode == "broll"
            && !main_clips.iter().any(|base| {
                base["track"] == primary["id"]
                    && base["disabled"] != true
                    && base["start"]
                        .as_u64()
                        .is_some_and(|start| start <= shot.timeline_frame)
                    && end_frame(base).is_ok_and(|stop| end <= stop)
            })
        {
            return Err(VERIFY);
        }
        // 每个源区间必须完全落在同一个已授权镜头内，且同一镜头不能重复使用。
        let scene = index
            .rows
            .iter()
            .position(|item| {
                item["assetId"] == shot.asset_id
                    && item["startFrame"]
                        .as_u64()
                        .is_some_and(|start| start <= shot.start_frame)
                    && item["endFrame"]
                        .as_u64()
                        .is_some_and(|end| end >= shot.end_frame)
            })
            .ok_or(VERIFY)?;
        if !used.insert(scene) {
            return Err(VERIFY);
        }
        // 授权、片段及相邻切点全部按工程时钟核验完毕后，才替换摘要中的落点。
        previous_end = end;
        shot.timeline_frame = clock.shot_frame(shot.timeline_frame, shot.output_frame.take())?;
        if shots
            .last()
            .is_some_and(|previous| previous.timeline_frame > shot.timeline_frame)
        {
            return Err(VERIFY);
        }
        shots.push(shot);
    }
    if shots.is_empty() || (mode == "highlights" && previous_end != source_frames) {
        return Err(VERIFY);
    }
    Ok(shots)
}

pub(super) fn candidate(
    active: &Active,
    args: &Value,
    data: &Value,
    config: &storage::StorageConfig,
) -> Result<(Document, Vec<Shot>), &'static str> {
    fields(
        data,
        &[
            "timeline",
            "editing",
            "subtitles",
            "changes",
            "cuts",
            "sourceFrames",
            "frames",
            "shots",
        ],
    )
    .map_err(|_| VERIFY)?;
    if uuid(&args["snapshotId"])? != active.snapshot {
        return Err(STALE);
    }
    if !data["editing"]["captions"].is_array()
        || !data["cuts"].as_array().is_some_and(Vec::is_empty)
        || !data["changes"]
            .as_u64()
            .is_some_and(|n| (1..=MAX_SAFE_INTEGER).contains(&n))
    {
        return Err(VERIFY);
    }
    let mut document = active.document.candidate(data).map_err(|_| VERIFY)?;
    let timeline = document.timeline()?;
    let source_frames = timeline["clips"]
        .as_array()
        .ok_or(VERIFY)?
        .iter()
        .chain(timeline["graphics"].as_array().into_iter().flatten())
        .try_fold(0, |end, item| end_frame(item).map(|frame| end.max(frame)))?;
    let shots = verified_shots(active, args, timeline, data, source_frames)?;
    if data["changes"].as_u64().ok_or(VERIFY)? < shots.len() as u64 {
        return Err(VERIFY);
    }
    if !shots.is_empty() || args.get("ratio").is_some() {
        // 只固定候选的成片画幅，避免后续首次上轨导入重置已确认的构图。
        document.set_canvas(
            timeline["width"].as_u64().ok_or(VERIFY)?,
            timeline["height"].as_u64().ok_or(VERIFY)?,
        )?;
    }
    document.verify_media(config)?;
    Ok((document, shots))
}
