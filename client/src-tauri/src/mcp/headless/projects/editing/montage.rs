use super::*;
use crate::local_media::import::background::source_slot;
use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    snapshot_id: Uuid,
    operation_id: Uuid,
    canvas: String,
    fit: String,
    max_frames: u64,
    shots: Vec<Shot>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shot {
    source_id: Uuid,
    start: u64,
    end: u64,
    fps: u64,
    #[serde(default)]
    overlap: u64,
    #[serde(default)]
    audio_shift: i64,
    #[serde(default)]
    fade_in: u64,
    #[serde(default)]
    fade_out: u64,
    #[serde(default)]
    volume_db: i64,
}

pub(super) struct Mapping {
    pub ids: HashSet<Uuid>,
    items: Vec<Value>,
    canvas: String,
}

pub(super) struct Report {
    id: Uuid,
    target: Uuid,
    items: Vec<Value>,
    kind: String,
    expires: Instant,
    script: bool,
    picture: bool,
}

fn slice(args: &Value, items: &[Value], limit: usize) -> Reply {
    let offset = match args.get("offset") {
        None => 0,
        Some(value) => value
            .as_u64()
            .filter(|index| *index <= items.len() as u64)
            .ok_or(INVALID)? as usize,
    };
    let end = (offset + limit).min(items.len());
    Ok(
        json!({"items":&items[offset..end],"total":items.len(),"nextOffset":(end<items.len()).then_some(end)}),
    )
}

pub(super) fn page(args: &Value, items: &[Value], limit: usize) -> Reply {
    valid_fields(args, &["snapshotId"], &["offset"])?;
    slice(args, items, limit)
}

impl Mapping {
    pub fn verify(&self, batch: &Batch) -> Result<(), &'static str> {
        for id in &self.ids {
            let (path, file) = batch.staged(*id)?;
            if crate::media_sha256(path).map_err(|_| STALE)? != file.asset_id[..64] {
                return Err(STALE);
            }
        }
        Ok(())
    }
    pub fn read(&self, args: &Value) -> Reply {
        valid_fields(args, &["snapshotId", "candidateId"], &["offset"])?;
        let mut rows = slice(args, &self.items, 20)?;
        rows["canvas"] = json!(self.canvas);
        rows["fit"] = json!("contain");
        rows["candidateId"] = args["candidateId"].clone();
        Ok(rows)
    }
}

pub(super) fn assemble(
    document: &Document,
    batch: &Batch,
    args: &Value,
) -> Result<Candidate, &'static str> {
    let plan: Plan = serde_json::from_value(args.clone()).map_err(|_| INVALID)?;
    let (width, height) = match plan.canvas.as_str() {
        "9:16" => (1080, 1920),
        "16:9" => (1920, 1080),
        "3:4" => (1080, 1440),
        "4:3" => (1440, 1080),
        _ => return Err(INVALID),
    };
    let separate = plan.shots.iter().any(|shot| shot.audio_shift != 0);
    if plan.fit != "contain"
        || plan.snapshot_id.is_nil()
        || plan.operation_id.is_nil()
        || plan.shots.is_empty()
        || plan.shots.len() > if separate { 50 } else { 100 }
        || !(1..=108000).contains(&plan.max_frames)
    {
        return Err(INVALID);
    }
    let catalog = batch.catalog()?;
    let mut ids = HashSet::new();
    let mut assets = BTreeMap::new();
    let mut items = Vec::new();
    let mut tracks = json!([{"id":"a1","kind":"audio","name":"音频 1","hidden":false,"muted":false},
        {"id":"v1","kind":"video","name":"视频 1","hidden":false,"muted":separate}]);
    if separate {
        tracks.as_array_mut().ok_or(INVALID)?.push(json!({"id":"sound","kind":"video","name":"原声（画面隐藏）","hidden":true,"muted":false}));
    }
    let mut clips = Vec::new();
    let mut frames = 0u64;
    let mut original = 0;
    let mut last_duration = 0;
    let mut last_fade = 0;
    for (index, shot) in plan.shots.iter().enumerate() {
        let (_, file) = batch.staged(shot.source_id)?;
        if file.kind != "video"
            || !matches!(shot.fps, 24 | 25 | 30 | 50 | 60)
            || shot.end <= shot.start
            || shot.end > 36000
            || shot.overlap > 60
            || shot.overlap == 1
            || shot.audio_shift.unsigned_abs() > 90
            || !(-60..=12).contains(&shot.volume_db)
            || index == 0 && (shot.audio_shift != 0 || shot.overlap > 0)
            || shot.fade_in > 90
            || shot.fade_out > 90
            || shot.fade_in == 1
            || shot.fade_out == 1
            || shot.overlap > 0 && (shot.fade_in != 0 || shot.audio_shift != 0)
        {
            return Err(INVALID);
        }
        let meta = catalog
            .iter()
            .find(|row| row["sourceId"] == json!(shot.source_id))
            .ok_or(STALE)?;
        if shot.fps != 30 {
            let timing = &meta["timing"];
            if timing["rate"] != format!("{}/1", shot.fps)
                || timing["nominalRate"] != timing["rate"]
            {
                return Err(INVALID);
            }
        }
        let convert = |point: u64| (point * 30 + shot.fps / 2) / shot.fps;
        let begin = convert(shot.start);
        let duration = convert(shot.end) - begin;
        let available = (file.duration.ok_or(INVALID)? * 30.0 + 0.01).floor() as u64;
        let incoming = shot.fade_in.max(shot.overlap);
        if duration <= incoming + shot.fade_out
            || begin + duration > available
            || (shot.overlap > 0
                && (last_duration <= last_fade + shot.overlap
                    || plan.shots[index - 1].fade_out != 0))
        {
            return Err(INVALID);
        }
        let start = frames.checked_sub(shot.overlap).ok_or(INVALID)?;
        frames = start + duration;
        if frames > plan.max_frames {
            return Err("capacity_exceeded");
        }
        original += duration;
        last_duration = duration;
        last_fade = incoming;
        let slot = source_slot(shot.source_id);
        let mut audio_start = start;
        let mut audio_end = frames;
        let mut audio_in = begin;
        let mut audio_out = begin + duration;
        if separate {
            let next = plan.shots.get(index + 1);
            let tail = next.map_or(0, |row| row.audio_shift);
            audio_start = start.checked_add_signed(shot.audio_shift).ok_or(INVALID)?;
            audio_end = frames.checked_add_signed(tail).ok_or(INVALID)?;
            audio_in = begin.checked_add_signed(shot.audio_shift).ok_or(INVALID)?;
            audio_out = (begin + duration).checked_add_signed(tail).ok_or(INVALID)?;
            if audio_out > available
                || file.has_audio != Some(true)
                || audio_end
                    <= audio_start + incoming + shot.fade_out.max(next.map_or(0, |row| row.overlap))
            {
                return Err(INVALID);
            }
            clips.push(json!({"id":Uuid::new_v4(),"asset":slot,"track":"sound","start":audio_start,"in":audio_in,"duration":audio_end-audio_start,
                "volume_db":shot.volume_db,"fade_in":incoming,"fade_out":shot.fade_out}));
        }
        if file.has_audio == Some(true) {
            let offset = meta["timing"]["audioOffset"].as_f64().ok_or(INVALID)?;
            let audio_duration = meta["timing"]["audioDuration"].as_f64().ok_or(INVALID)?;
            if offset.abs() > 0.001 || (offset + audio_duration) * 30.0 + 0.03 < audio_out as f64 {
                return Err(INVALID);
            }
        }
        clips.push(json!({"id":Uuid::new_v4(),"asset":slot,"track":"v1","start":start,"in":begin,"duration":duration,
            "volume_db":shot.volume_db,"fade_in":incoming,"fade_out":shot.fade_out}));
        items.push(json!({"index":index,"sourceId":shot.source_id,"sourceStart":begin,"sourceEnd":begin+duration,
            "startFrame":start,"endFrame":frames,"audioStart":audio_start,"audioEnd":audio_end,"audioIn":audio_in,"audioOut":audio_out,
            "overlap":shot.overlap,"fadeIn":shot.fade_in,"fadeOut":shot.fade_out,"volumeDb":shot.volume_db,"hasAudio":file.has_audio,
            "width":meta["width"],"height":meta["height"]}));
        ids.insert(shot.source_id);
        assets.insert(slot, file);
    }
    let document = document.montage(
        json!({"version":1,"fps":30,"width":width,"height":height,"tracks":tracks,"clips":clips}),
        assets,
    )?;
    let id = Uuid::new_v4();
    Ok(Candidate {
        id,
        story_shots: None,
        document,
        expires: Instant::now() + super::CANDIDATE_TTL,
        visual: None,
        affected_tracks: if separate {
            vec!["V1".into(), "V2".into()]
        } else {
            vec!["V1".into()]
        },
        preview: None,
        reviewed: false,
        read_until: 0,
        read_all: false,
        summary: json!({"candidateId":id,"sourceFrames":original,"frames":frames,"changes":items.len(),"preserved":0,"cuts":[]}),
        montage: Some(Mapping {
            items,
            ids,
            canvas: plan.canvas,
        }),
    })
}

impl Editing {
    pub(super) fn prepare_inspection(
        &mut self,
        name: &str,
        args: &Value,
        grant: &Grant,
        batch: Option<&Batch>,
        config: &storage::StorageConfig,
        document: &Document,
    ) -> Result<(Value, Value), &'static str> {
        let mut options = json!({});
        if name == "inspect_source" {
            valid_fields(
                args,
                &[
                    "snapshotId",
                    "operationId",
                    "sourceId",
                    "startFrame",
                    "endFrame",
                ],
                &["pictureFrame", "speech"],
            )?;
            if grant.source.is_none() {
                return Err("source_not_granted");
            }
            let id = uuid(&args["sourceId"])?;
            let (path, file) = batch.ok_or(STALE)?.staged(id)?;
            let start = args["startFrame"].as_u64().ok_or(INVALID)?;
            let end = args["endFrame"].as_u64().ok_or(INVALID)?;
            if start >= end || end > (file.duration.ok_or(INVALID)? * 30.0 + 0.01).floor() as u64 {
                return Err(INVALID);
            }
            let rows = batch.ok_or(STALE)?.catalog()?;
            let meta = rows
                .iter()
                .find(|row| row["sourceId"] == json!(id))
                .ok_or(STALE)?;
            options = json!({"startFrame":start,"endFrame":end,"audioOffset":meta["timing"]["audioOffset"]});
            if file.has_audio == Some(true) && !options["audioOffset"].is_number() {
                return Err(INVALID);
            }
            if let Some(value) = args.get("pictureFrame") {
                if !grant.preview {
                    return Err("preview_not_granted");
                }
                if !grant.script {
                    return Err("script_not_granted");
                }
                options["pictureFrame"] = json!(value
                    .as_u64()
                    .filter(|point| (start..end).contains(point))
                    .ok_or(INVALID)?);
            }
            if let Some(value) = args.get("speech") {
                let enabled = value.as_bool().ok_or(INVALID)?;
                if enabled && !grant.script {
                    return Err("script_not_granted");
                }
                if enabled && file.has_audio != Some(true) {
                    return Err(INVALID);
                }
                if enabled && !Runtime::resolve(config)?.transcription() {
                    return Err(BUSY);
                }
                options["speech"] = json!(enabled);
            }
            return Ok((
                json!({"media":{"path":path,"sha256":&file.asset_id[..64],"has_audio":file.has_audio,"kind":"video"}}),
                options,
            ));
        }
        let (path, evidence, timeline) = if args.get("outputId").is_some() {
            fields(args, &["snapshotId", "operationId", "outputId"])?;
            let id = uuid(&args["outputId"])?;
            let output = self
                .output
                .as_ref()
                .filter(|entry| entry.id == id)
                .ok_or(STALE)?;
            media::output_folder(&output.path, grant, config)?;
            (output.path.clone(), &output.evidence, document.timeline()?)
        } else {
            fields(
                args,
                &["snapshotId", "operationId", "candidateId", "previewId"],
            )?;
            if !grant.preview {
                return Err("preview_not_granted");
            }
            let id = uuid(&args["previewId"])?;
            let candidate = self.current(args, grant)?;
            if candidate.document.burned_captions() && !grant.script {
                return Err("script_not_granted");
            }
            let preview = candidate
                .preview
                .as_ref()
                .filter(|entry| entry.id == id)
                .ok_or(STALE)?;
            (
                preview.data.movie(),
                &preview.evidence,
                candidate.document.timeline()?,
            )
        };
        if !evidence.matches(&path) {
            return Err(VERIFY);
        }
        options["startFrame"] = json!(0);
        options["endFrame"] = json!(evidence.frames);
        options["width"] = timeline["width"].clone();
        options["height"] = timeline["height"].clone();
        let mut cuts = timeline["clips"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .filter_map(|clip| clip["start"].as_u64())
            .filter(|frame| *frame > 0 && *frame < evidence.frames)
            .collect::<Vec<_>>();
        cuts.sort_unstable();
        cuts.dedup();
        options["cuts"] = json!(cuts);
        Ok((
            json!({"media":{"path":path,"sha256":evidence.digest,"has_audio":evidence.samples>0,"kind":"video"}}),
            options,
        ))
    }

    pub(super) fn accept_report(
        &mut self,
        action: &str,
        args: &Value,
        product: Product,
        grant: &Grant,
    ) -> Reply {
        let target = uuid(
            args.get("sourceId")
                .or_else(|| args.get("outputId"))
                .unwrap_or(&args["previewId"]),
        )?;
        let id = Uuid::new_v4();
        let items = product.data["items"].as_array().ok_or(VERIFY)?.clone();
        let picture = args.get("pictureFrame").is_some();
        let script = picture || args["speech"] == true;
        if items.is_empty()
            || items.len() > 10000
            || script && !grant.script
            || picture && !grant.preview
        {
            return Err(VERIFY);
        }
        self.report = Some(Report {
            id,
            target,
            kind: action.into(),
            items,
            script,
            picture,
            expires: Instant::now() + super::CANDIDATE_TTL,
        });
        Ok(json!({"reportId":id,"targetId":target}))
    }

    pub(super) fn read_report(
        &mut self,
        args: &Value,
        grant: &Grant,
        batch: Option<&Batch>,
    ) -> Reply {
        valid_fields(args, &["snapshotId", "reportId"], &["offset"])?;
        let id = uuid(&args["reportId"])?;
        let report = self
            .report
            .as_ref()
            .filter(|entry| entry.id == id && entry.expires > Instant::now())
            .ok_or(STALE)?;
        if report.kind == "inspect_source" {
            batch.ok_or(STALE)?.staged(report.target)?;
        }
        if report.script && !grant.script {
            return Err("script_not_granted");
        }
        if report.picture && !grant.preview {
            return Err("preview_not_granted");
        }
        if report.kind == "inspect_source" && grant.source.is_none() {
            return Err("source_not_granted");
        }
        if report.kind == "review_montage"
            && !self.output.as_ref().is_some_and(|output| {
                output.id == report.target && output.evidence.matches(&output.path)
            })
            && !self.candidate.as_ref().is_some_and(|candidate| {
                candidate.expires > Instant::now()
                    && candidate.preview.as_ref().is_some_and(|preview| {
                        preview.id == report.target
                            && preview.evidence.matches(&preview.data.movie())
                    })
            })
        {
            return Err(STALE);
        }
        let mut result = slice(args, &report.items, if report.picture { 1 } else { 10 })?;
        result["targetId"] = json!(report.target);
        Ok(result)
    }
}
