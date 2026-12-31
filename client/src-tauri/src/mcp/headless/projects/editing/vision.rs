//! 索引与检索结果只属于一个工程快照。宿主不可指定路径、权重地址、像素或向量。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub(super) struct SceneState {
    pub(super) index: Option<(Uuid, Vec<Value>)>,
    matches: Option<(Uuid, Vec<Value>)>,
}

pub(super) fn reference(value: &Value, snapshot: Uuid) -> Result<usize, &'static str> {
    let (prefix, ordinal) = value
        .as_str()
        .and_then(|s| s.rsplit_once('-'))
        .ok_or(INVALID)?;
    let index = ordinal.parse::<usize>().map_err(|_| INVALID)?;
    if index.to_string() != ordinal {
        return Err(INVALID);
    }
    if uuid(&json!(prefix))? != snapshot {
        return Err(STALE);
    }
    Ok(index)
}

type Ranges = BTreeMap<usize, Vec<(u64, u64)>>;
// 只入库的画面有独立的工程授权。已上轨的素材只允许读取实际可见的视频源区间。
fn scene_ranges(active: &Active, args: &Value) -> Result<Ranges, &'static str> {
    valid_fields(args, &["snapshotId", "operationId"], &["assetIds"])?;
    let requested = if let Some(ids) = args.get("assetIds") {
        let ids = ids
            .as_array()
            .filter(|items| (1..=20).contains(&items.len()))
            .ok_or(INVALID)?;
        let selected = ids
            .iter()
            .map(|id| reference(id, active.snapshot))
            .collect::<Result<HashSet<_>, _>>()?;
        if selected.len() != ids.len() {
            return Err(INVALID);
        }
        Some(selected)
    } else {
        None
    };
    allowed_ranges(active, requested.as_ref())
}

pub(super) fn allowed_ranges(
    active: &Active,
    requested: Option<&HashSet<usize>>,
) -> Result<Ranges, &'static str> {
    let catalog = active.shared_assets(true)?;
    let timeline = active.document.timeline()?;
    let tracks = timeline["tracks"].as_array().ok_or(BUSY)?;
    let clips = timeline["clips"].as_array().ok_or(BUSY)?;
    let mut allowed = Ranges::new();
    for (index, (_, asset)) in catalog.into_iter().enumerate() {
        if requested.is_some_and(|set| !set.contains(&index)) {
            continue;
        }
        if !matches!(asset.kind.as_str(), "image" | "video")
            || active.document.missing(&asset.asset_id)
        {
            continue;
        }
        let still = asset.kind == "image";
        let end = if still {
            150
        } else {
            (asset.duration.ok_or(VERIFY)? * 30.0 + 0.01).floor() as u64
        };
        let mut ranges = Vec::new();
        let mut used = false;
        for clip in clips {
            let input = active
                .document
                .assets()
                .get(clip["asset"].as_str().ok_or(BUSY)?)
                .ok_or(BUSY)?;
            if input.asset_id != asset.asset_id {
                continue;
            }
            used = true;
            if clip["disabled"] == true
                || !tracks.iter().any(|track| {
                    track["id"] == clip["track"]
                        && track["kind"] == "video"
                        && track["hidden"] != true
                })
            {
                continue;
            }
            if still {
                ranges.push((0, end));
                continue;
            }
            let start = clip["in"].as_u64().ok_or(BUSY)?;
            let length = clip
                .get("sourceDuration")
                .unwrap_or(&clip["duration"])
                .as_u64()
                .ok_or(BUSY)?;
            let stop = start
                .checked_add(length)
                .filter(|stop| *stop <= end)
                .ok_or(BUSY)?;
            ranges.push((start, stop));
        }
        if !used {
            ranges.push((0, end));
        }
        if ranges.is_empty() {
            continue;
        }
        ranges.sort_unstable();
        let mut merged: Vec<(u64, u64)> = Vec::new();
        for (start, stop) in ranges {
            if let Some(last) = merged.last_mut().filter(|range| start <= range.1) {
                last.1 = last.1.max(stop);
            } else {
                merged.push((start, stop));
            }
        }
        if merged.len() > 480 {
            return Err("capacity_exceeded");
        }
        allowed.insert(index, merged);
    }
    if requested.is_some_and(|set| set.len() != allowed.len()) {
        return Err(STALE);
    }
    if allowed.is_empty() {
        return Err(BUSY);
    }
    if allowed.len() > 20 {
        return Err("capacity_exceeded");
    }
    Ok(allowed)
}
fn sources(active: &Active, args: &Value, config: &storage::StorageConfig) -> Reply {
    let catalog = active.shared_assets(true)?;
    let mut entries = serde_json::Map::new();
    for (id, ranges) in scene_ranges(active, args)? {
        let (_, asset) = catalog[id];
        let path = storage::resolve_media(config, &asset.asset_id).map_err(|_| "missing_asset")?;
        let ranges: Vec<_> = ranges
            .into_iter()
            .map(|(start, end)| json!({"start":start,"end":end}))
            .collect();
        entries.insert(format!("{}-{id}",active.snapshot),json!({"kind":asset.kind,"path":path,"duration":asset.duration,"ranges":ranges,"sha256":asset.asset_id.get(..64).ok_or(STALE)?}));
    }
    Ok(json!({"assets":entries}))
}
pub(super) fn text(value: &Value, limit: usize) -> bool {
    value.as_str().is_some_and(|s| {
        !s.trim().is_empty() && s.chars().count() <= limit && !s.chars().any(char::is_control)
    })
}
fn region(rect: &Value) -> Result<(), &'static str> {
    fields(rect, &["x", "y", "width", "height"])?;
    for (axis, dimension) in [("x", "width"), ("y", "height")] {
        let center = rect[axis].as_f64().ok_or(INVALID)?;
        let side = rect[dimension]
            .as_f64()
            .filter(|v| (1.0..=100.0).contains(v))
            .ok_or(INVALID)?;
        if center < side / 2.0 || center > 100.0 - side / 2.0 {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn valid_xy(point: &Value) -> bool {
    ["x", "y"].iter().all(|axis| {
        point[*axis]
            .as_f64()
            .is_some_and(|v| (0.0..=100.0).contains(&v))
    })
}
fn manual_points(points: &Value, duration: u64) -> Result<(), &'static str> {
    let rows = points
        .as_array()
        .filter(|items| (1..=32).contains(&items.len()))
        .ok_or(INVALID)?;
    let mut previous = None;
    for item in rows {
        valid_fields(item, &["frame", "x", "y"], &["cut"])?;
        let frame = item["frame"]
            .as_u64()
            .filter(|n| *n < duration)
            .ok_or(INVALID)?;
        if previous.is_some_and(|last| frame <= last)
            || !valid_xy(item)
            || item.get("cut").is_some_and(|v| v != true)
        {
            return Err(INVALID);
        }
        previous = Some(frame);
    }
    Ok(())
}
fn manual_strokes(strokes: &Value, duration: u64) -> Result<(), &'static str> {
    let rows = strokes
        .as_array()
        .filter(|items| (1..=16).contains(&items.len()))
        .ok_or(INVALID)?;
    for stroke in rows {
        fields(stroke, &["frame", "points", "mode", "radius"])?;
        if !matches!(stroke["mode"].as_str(), Some("restore" | "erase"))
            || stroke["frame"].as_u64().is_none_or(|n| n >= duration)
            || !stroke["radius"]
                .as_u64()
                .is_some_and(|n| (1..=48).contains(&n))
        {
            return Err(INVALID);
        }
        let points = stroke["points"]
            .as_array()
            .filter(|items| (1..=32).contains(&items.len()))
            .ok_or(INVALID)?;
        for point in points {
            fields(point, &["x", "y"])?;
            if !valid_xy(point) {
                return Err(INVALID);
            }
        }
    }
    Ok(())
}

pub(super) fn prepare(
    active: &Active,
    name: &str,
    args: &Value,
    grant: &Grant,
    config: &storage::StorageConfig,
) -> Result<(Value, Option<Value>), &'static str> {
    if !grant.preview {
        return Err("preview_not_granted");
    }
    if name == "analyze_scenes" {
        return Ok((json!({}), Some(sources(active, args, config)?)));
    }
    if name == "search_assets" {
        fields(args, &["snapshotId", "operationId", "query", "indexJobId"])?;
        if !text(&args["query"], 120) {
            return Err(INVALID);
        }
        let id = uuid(&args["indexJobId"])?;
        let (_, rows) = active
            .editing
            .vision
            .index
            .as_ref()
            .filter(|(job, _)| *job == id)
            .ok_or(STALE)?;
        return Ok((json!({"query":args["query"]}), Some(json!({"index":rows}))));
    }
    let saved = name == "preview_subject" && args["detector"] == "saved";
    if !saved
        && args
            .get("detector")
            .is_some_and(|v| !matches!(v.as_str(), Some("portrait" | "object")))
    {
        return Err(INVALID);
    }
    if name == "preview_reframe" {
        valid_fields(
            args,
            &["snapshotId", "operationId", "ratio"],
            &["detector", "pace", "clipId", "focusPoints"],
        )?;
        if args.get("focusPoints").is_some()
            && (args.get("clipId").is_none()
                || args.get("pace").is_some()
                || args.get("detector").is_some())
        {
            return Err(INVALID);
        }
        if !matches!(
            args["ratio"].as_str(),
            Some("9:16" | "16:9" | "4:3" | "3:4" | "4:5" | "1:1")
        ) || args
            .get("pace")
            .is_some_and(|v| !matches!(v.as_str(), Some("steady" | "normal" | "fast")))
        {
            return Err(INVALID);
        }
    } else {
        valid_fields(
            args,
            &["snapshotId", "operationId", "clipId", "detector", "effect"],
            &["anchor", "region", "text", "feather", "strokes"],
        )?;
        if saved && (args.get("anchor").is_some() || args.get("region").is_some()) {
            return Err(INVALID);
        }
        if args.get("strokes").is_some()
            && (!saved || matches!(args["effect"].as_str(), Some("track_blur" | "track_label")))
        {
            return Err(INVALID);
        }
        match args["effect"].as_str() {
            Some("track_label") => {
                if !grant.script {
                    return Err("script_not_granted");
                }
                if !text(&args["text"], 32) || args.get("feather").is_some() {
                    return Err(INVALID);
                }
            }
            Some("track_blur") if args.get("feather").is_none() && args.get("text").is_none() => {}
            Some("cutout" | "blur" | "blur_background")
                if args.get("text").is_none()
                    && args
                        .get("feather")
                        .is_none_or(|v| v.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n))) => {
            }
            _ => return Err(INVALID),
        }
        if args["detector"] == "object" || args.get("region").is_some() {
            region(&args["region"])?;
        }
    }
    let mut options = args.as_object().ok_or(INVALID)?.clone();
    options.remove("snapshotId");
    options.remove("operationId");
    if let Some(id) = args.get("clipId") {
        let resolved = parity::resolve_clip(&active.document, active.snapshot, id)?;
        let timeline = active.document.timeline()?;
        let clip = timeline["clips"]
            .as_array()
            .and_then(|items| items.iter().find(|c| c["id"] == resolved))
            .ok_or(STALE)?;
        if !timeline["tracks"].as_array().is_some_and(|rows| {
            rows.iter().any(|row| {
                row["kind"] == "video"
                    && row["id"] == clip["track"]
                    && row["hidden"] != true
                    && row["locked"] != true
            })
        }) || clip["disabled"] == true
            || clip["effects"]["disabled"] == true
        {
            return Err(BUSY);
        }
        if let Some(points) = args.get("focusPoints") {
            manual_points(
                points,
                clip.get("sourceDuration")
                    .unwrap_or(&clip["duration"])
                    .as_u64()
                    .ok_or(BUSY)?,
            )?;
        }
        if name == "preview_subject" {
            let duration = clip["duration"]
                .as_u64()
                .filter(|v| (2..=360).contains(v))
                .ok_or(BUSY)?;
            if let Some(strokes) = args.get("strokes") {
                manual_strokes(strokes, duration)?;
            }
            if saved && clip["effects"].get("subjectMask").is_none() {
                return Err(BUSY);
            }
            if args
                .get("anchor")
                .is_some_and(|v| v.as_u64().is_none_or(|n| n >= duration))
            {
                return Err(INVALID);
            }
            if active
                .document
                .assets()
                .get(clip["asset"].as_str().ok_or(STALE)?)
                .is_none_or(|a| a.kind != "video")
            {
                return Err(BUSY);
            }
        }
        options.insert("clipId".into(), json!(resolved));
    }
    Ok((Value::Object(options), None))
}

fn valid_feature(feature: &Value) -> bool {
    let Some(text) = feature.as_str().filter(|s| s.len() == 2732) else {
        return false;
    };
    let Ok(data) = STANDARD.decode(text) else {
        return false;
    };
    if data.len() != 2048 {
        return false;
    }
    let norm: f64 = data
        .chunks_exact(4)
        .map(|v| f64::from(f32::from_le_bytes([v[0], v[1], v[2], v[3]])).powi(2))
        .sum();
    norm.is_finite() && (norm.sqrt() - 1.0).abs() <= 0.001
}
pub(super) fn accept(
    active: &mut Active,
    job: Uuid,
    name: &str,
    args: &Value,
    mut data: Value,
    grant: &Grant,
) -> Reply {
    if !grant.preview {
        return Err("preview_not_granted");
    }
    let index = name == "analyze_scenes";
    let Value::Array(rows) = data["scenes"].take() else {
        return Err(VERIFY);
    };
    if rows.len() > 4096 || (index && rows.is_empty()) {
        return Err(VERIFY);
    }
    let mut expected = if index {
        scene_ranges(active, args)?
    } else {
        Ranges::new()
    };
    let mut originals = HashMap::new();
    if !index {
        let (_, source) = active.editing.vision.index.as_ref().ok_or(STALE)?;
        for row in source {
            originals.insert(
                (
                    row["assetId"].as_str().ok_or(VERIFY)?,
                    row["startFrame"].as_u64().ok_or(VERIFY)?,
                ),
                row,
            );
        }
    }
    for row in &rows {
        let slot = reference(&row["assetId"], active.snapshot)?;
        let start = row["startFrame"].as_u64().ok_or(VERIFY)?;
        let stop = row["endFrame"].as_u64().ok_or(VERIFY)?;
        if row["posterFrame"]
            .as_u64()
            .is_none_or(|p| !(start..stop).contains(&p))
            || !row["labels"].as_array().is_some_and(|labels| {
                labels.len() <= 3
                    && labels.iter().all(|item| {
                        item.as_str().is_some_and(|s| {
                            !s.is_empty()
                                && s.chars().count() <= 16
                                && s.chars().all(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
                        })
                    })
            })
        {
            return Err(VERIFY);
        }
        if index {
            fields(
                row,
                &[
                    "assetId",
                    "startFrame",
                    "endFrame",
                    "posterFrame",
                    "labels",
                    "feature",
                ],
            )?;
            let ranges = expected.get_mut(&slot).ok_or(VERIFY)?;
            let range = ranges.first_mut().ok_or(VERIFY)?;
            if range.0 != start || stop > range.1 || !valid_feature(&row["feature"]) {
                return Err(VERIFY);
            }
            if stop == range.1 {
                ranges.remove(0);
            } else {
                range.0 = stop;
            }
        } else {
            fields(
                row,
                &[
                    "assetId",
                    "startFrame",
                    "endFrame",
                    "posterFrame",
                    "labels",
                    "score",
                ],
            )?;
            let source = originals
                .remove(&(row["assetId"].as_str().ok_or(VERIFY)?, start))
                .ok_or(VERIFY)?;
            if ["endFrame", "posterFrame", "labels"]
                .iter()
                .any(|key| source[key] != row[key])
                || !row["score"]
                    .as_f64()
                    .is_some_and(|score| (-1.0..=1.0).contains(&score))
            {
                return Err(VERIFY);
            }
        }
    }
    if expected.values().any(|ranges| !ranges.is_empty()) {
        return Err(VERIFY);
    }
    let state = &mut active.editing.vision;
    if index {
        state.index = Some((job, rows));
        state.matches = None;
    } else {
        state.matches = Some((job, rows));
    }
    Ok(json!({}))
}

pub(super) fn page(state: &SceneState, args: &Value, grant: &Grant) -> Reply {
    if !grant.preview {
        return Err("preview_not_granted");
    }
    valid_fields(args, &["snapshotId", "jobId"], &["offset", "limit"])?;
    let job = uuid(&args["jobId"])?;
    let (rows, search) = if let Some((_, rows)) = state.index.as_ref().filter(|(id, _)| *id == job)
    {
        (rows, false)
    } else if let Some((_, rows)) = state.matches.as_ref().filter(|(id, _)| *id == job) {
        (rows, true)
    } else {
        return Err(STALE);
    };
    let limit = match args.get("limit") {
        None => 20,
        Some(v) => v.as_u64().filter(|n| (1..=50).contains(n)).ok_or(INVALID)? as usize,
    };
    let offset = match args.get("offset") {
        None => 0,
        Some(v) => v
            .as_u64()
            .filter(|n| *n <= 9_007_199_254_740_991)
            .ok_or(INVALID)? as usize,
    };
    let mut items=rows.iter().skip(offset).take(limit).map(|row|{
        let mut item=json!({"assetId":row["assetId"],"startFrame":row["startFrame"],"endFrame":row["endFrame"],"posterFrame":row["posterFrame"],"labels":row["labels"]});
        if search{item["score"]=row["score"].clone();}item
    }).collect::<Vec<_>>();
    super::super::fit_page(&mut items)?;
    let next = offset + items.len();
    Ok(
        json!({"jobId":job,"items":items,"total":rows.len(),"nextOffset":(next<rows.len()).then_some(next)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::headless::tests::{import_and_wait, import_case};
    #[test]
    fn scene_sources_never_include_hidden_audio_or_disabled_pictures() {
        let (root, _source, mut grant, files) = import_case();
        let config = root.config();
        grant.processing = true;
        grant.preview = true;
        let mut projects = Projects::default();
        let created = projects
            .dispatch(
                "create_project",
                &json!({"operationId":Uuid::new_v4(),"name":"scenes"}),
                &grant,
                &config,
                || Ok(()),
            )
            .unwrap();
        let imported = import_and_wait(
            &mut projects,
            &grant,
            &config,
            &created["snapshotId"],
            &files[..2],
        );
        projects
            .dispatch(
                "request_save_project",
                &json!({"snapshotId":imported["snapshotId"],"operationId":Uuid::new_v4()}),
                &grant,
                &config,
                || Ok(()),
            )
            .unwrap();
        let active = projects.active.as_mut().unwrap();
        let asset = format!("{}-0", active.snapshot);
        let args =
            json!({"operationId":Uuid::new_v4(),"snapshotId":active.snapshot,"assetIds":[asset]});
        let original = active.document.clone();
        for scenario in ["audio", "hidden", "disabled", "partial"] {
            let mut timeline = original.timeline().unwrap().clone();
            match scenario {
                "hidden" => {
                    for track in timeline["tracks"].as_array_mut().unwrap() {
                        if track["kind"] == "video" {
                            track["hidden"] = json!(true);
                        }
                    }
                }
                "disabled" => timeline["clips"][0]["disabled"] = json!(true),
                "audio" => timeline["clips"][0]["track"] = json!("a1"),
                _ => {
                    timeline["clips"][0]["in"] = json!(5);
                    timeline["clips"][0]["duration"] = json!(15);
                }
            }
            active.document = original
                .candidate(
                    &json!({"timeline":timeline,"editing":{"captions":[]},"subtitles":false}),
                )
                .unwrap();
            let response = sources(active, &args, &config);
            if scenario == "partial" {
                assert_eq!(
                    response.unwrap()["assets"][&asset]["ranges"],
                    json!([{"start":5,"end":20}])
                );
            } else {
                assert!(response.is_err(), "{scenario}");
            }
        }
        let mut vector = vec![0u8; 2048];
        vector[..4].copy_from_slice(&1.0f32.to_le_bytes());
        let row = json!({"assetId":asset,"startFrame":5,"endFrame":20,"posterFrame":12,"labels":["山川"],"feature":STANDARD.encode(vector)});
        for (field, value) in [
            ("feature", json!("?".repeat(2732))),
            ("assetId", json!(format!("{}-1", active.snapshot))),
            ("startFrame", json!(0)),
            ("endFrame", json!(19)),
        ] {
            let mut invalid = row.clone();
            invalid[field] = value;
            assert!(accept(
                active,
                Uuid::new_v4(),
                "analyze_scenes",
                &args,
                json!({"scenes":[invalid]}),
                &grant
            )
            .is_err());
            assert!(active.editing.vision.index.is_none());
        }
        let job = Uuid::new_v4();
        accept(
            active,
            job,
            "analyze_scenes",
            &args,
            json!({"scenes":[row]}),
            &grant,
        )
        .unwrap();
        let result = page(
            &active.editing.vision,
            &json!({"snapshotId":active.snapshot,"jobId":job}),
            &grant,
        )
        .unwrap();
        assert_eq!(result["total"], 1);
        assert!(result["items"][0].get("feature").is_none());
        let id = format!("{}-0", active.snapshot);
        let mut manual = json!({"clipId":id,"snapshotId":active.snapshot,"operationId":Uuid::new_v4(),"ratio":"9:16","focusPoints":[{"frame":0,"x":5,"y":45},{"frame":14,"x":70,"y":35,"cut":true}]});
        assert!(prepare(active, "preview_reframe", &manual, &grant, &config).is_ok());
        for key in ["pace", "detector"] {
            let mut bad = manual.clone();
            bad[key] = json!(if key == "pace" { "steady" } else { "portrait" });
            assert_eq!(
                prepare(active, "preview_reframe", &bad, &grant, &config),
                Err(INVALID)
            );
        }
        manual["focusPoints"][1]["frame"] = json!(15);
        assert_eq!(
            prepare(active, "preview_reframe", &manual, &grant, &config),
            Err(INVALID)
        );
        let mut restore = json!({"clipId":id,"snapshotId":active.snapshot,"operationId":Uuid::new_v4(),"detector":"saved","effect":"cutout","strokes":[{"frame":1,"mode":"erase","radius":3,"points":[{"x":12,"y":32}]}]});
        assert_eq!(
            prepare(active, "preview_subject", &restore, &grant, &config),
            Err(BUSY)
        );
        restore["strokes"][0]["radius"] = json!(50);
        assert_eq!(
            prepare(active, "preview_subject", &restore, &grant, &config),
            Err(INVALID)
        );
        let mut changed = original.clone();
        changed.set_canvas(1080, 1920).unwrap();
        assert_eq!(
            parity::changed_tracks(&original, &changed).unwrap(),
            vec!["V1"]
        );
    }
}
