//! 仅准备桌面多轨后台导出的任务副本，保存位置由队列选择后填写。
use crate::{check_output_name, clean_path, delivery_profile, media_sha256, storage, templates};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{hash_map::Entry, HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    pub label: String,
    pub job: Value,
}

#[derive(Clone)]
pub(super) struct Prepared {
    pub label: String,
    pub job: Value,
    pub extension: String,
}

const INVALID: &str = "请使用当前多轨工程重新创建后台导出任务。";
const TOO_LARGE: &str = "导出任务内容过大，请缩小工程或分批导出。";
const CHANGED: &str = "素材内容已变化，请重新关联并确认工程后再导出。";

// 只检查文件引用字段。字幕正文和轨道名称可以包含斜杠等普通文本。
fn has_file_reference(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(has_file_reference),
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            key.to_ascii_lowercase().ends_with("path")
                || matches!(
                    key.as_str(),
                    "file" | "url" | "work" | "output" | "assets" | "asset_id" | "__proto__"
                )
                || has_file_reference(value)
        }),
        _ => false,
    }
}

fn valid_follow(delivery: &Value, follow: &Value) -> bool {
    let (Some(start), Some(end), Some(points)) = (
        delivery["start"].as_u64(),
        delivery["end"].as_u64(),
        follow["points"].as_array(),
    ) else {
        return false;
    };
    if start >= end
        || end >= 1 << 53
        || delivery
            .get("profile")
            .is_some_and(|profile| profile["kind"] != "video")
        || !follow.as_object().is_some_and(|fields| fields.len() == 2)
        || !matches!(follow["axis"].as_str(), Some("x" | "y"))
        || !(2..=30).contains(&points.len())
    {
        return false;
    }
    let mut first_allowed = 0;
    for point in points {
        let Some(frame) = point["frame"].as_u64() else {
            return false;
        };
        if !point.as_object().is_some_and(|fields| fields.len() == 2)
            || !(first_allowed..end - start).contains(&frame)
            || !point["offset"]
                .as_f64()
                .is_some_and(|value| (0.0..=1.0).contains(&value))
        {
            return false;
        }
        first_allowed = frame + 1;
    }
    true
}

fn validate_job(job: &Value) -> Result<(), String> {
    let fields = job.as_object().ok_or(INVALID)?;
    let timeline = &job["timeline"];
    let assets = job["assets"].as_object().ok_or(INVALID)?;
    let clips = timeline["clips"].as_array().ok_or(INVALID)?;
    let fps = timeline["fps"]
        .as_u64()
        .filter(|fps| matches!(fps, 24 | 25 | 30 | 50 | 60))
        .ok_or(INVALID)?;
    if let Some(layers) = timeline.get("graphics") {
        crate::project::graphics::validate(layers, fps, |slot| {
            assets.get(slot).is_some_and(|a| a["kind"] == "image")
        })?;
    }
    let graphics = timeline["graphics"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if job["kind"] != "timeline"
        || job["schema_version"] != 1
        || job["output"] != json!({"path":""})
        || fields.keys().any(|key| {
            !matches!(
                key.as_str(),
                "schema_version"
                    | "kind"
                    | "timeline"
                    | "assets"
                    | "editing"
                    | "subtitles"
                    | "output"
                    | "delivery"
            )
        })
        || job
            .get("subtitles")
            .is_some_and(|value| !value.is_boolean())
        || job
            .get("editing")
            .is_some_and(|value| !value.is_object() || has_file_reference(value))
        || timeline["version"] != 1
        || !timeline["tracks"]
            .as_array()
            .is_some_and(|tracks| (1..=24).contains(&tracks.len()))
        || clips.len() > 1000
        || (clips.is_empty() && graphics.is_empty())
        || assets.len() > 1024
        || has_file_reference(timeline)
    {
        return Err(INVALID.into());
    }
    if let Some(delivery) = job.get("delivery") {
        if delivery
            .as_object()
            .ok_or(INVALID)?
            .iter()
            .any(|(key, value)| match key.as_str() {
                "profile" => false,
                "follow" => !valid_follow(delivery, value),
                "width" | "height" | "x" | "y" | "start" | "end" | "loudness" => !value.is_number(),
                _ => true,
            })
        {
            return Err(INVALID.into());
        }
    }
    for clip in clips {
        crate::project::visual_effects::validate(
            &clip["effects"],
            clip["duration"].as_u64().ok_or(INVALID)?,
        )?;
    }
    let mut used = HashSet::new();
    for clip in clips
        .iter()
        .chain(graphics.iter().filter(|item| item["kind"] == "image"))
    {
        let slot = clip["asset"].as_str().ok_or(INVALID)?;
        if !assets.contains_key(slot) {
            return Err(INVALID.into());
        }
        used.insert(slot);
    }
    if used.len() != assets.len() {
        return Err(INVALID.into());
    }
    for (slot, asset) in assets {
        if !templates::valid_slot(slot)
            || !matches!(asset["kind"].as_str(), Some("video" | "image" | "audio"))
            || asset
                .as_object()
                .ok_or(INVALID)?
                .iter()
                .any(|(key, value)| {
                    !matches!(key.as_str(), "kind" | "asset_id" | "path" | "sha256")
                        || !value.is_string()
                })
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

fn approved_source(raw: &str, approved: &HashSet<PathBuf>) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err("素材路径无效。".into());
    }
    let path = path.canonicalize().map_err(|_| "素材已移动或不存在。")?;
    if !approved.contains(&path) || !path.is_file() {
        return Err("请通过应用的文件选择器重新关联素材。".into());
    }
    Ok(path)
}

fn batch_digest(
    digests: &mut HashMap<PathBuf, String>,
    path: PathBuf,
    read: impl FnOnce(&Path) -> Result<String, String>,
) -> Result<&str, String> {
    match digests.entry(path) {
        Entry::Occupied(entry) => Ok(entry.into_mut()),
        Entry::Vacant(entry) => {
            let digest = read(entry.key())?;
            Ok(entry.insert(digest))
        }
    }
}

// 只计 JSON 字节，不为超限输入再分配一份缓冲区。
struct PayloadBudget(usize);

impl std::io::Write for PayloadBudget {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(bytes.len())
            .ok_or(std::io::ErrorKind::FileTooLarge)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub(super) fn prepare(
    inputs: Vec<Input>,
    config: &storage::StorageConfig,
    media_ids: &HashSet<String>,
    approved: &HashSet<PathBuf>,
) -> Result<Vec<Prepared>, String> {
    if !(1..=24).contains(&inputs.len()) {
        return Err("每批请选择 1 至 24 个导出任务。".into());
    }
    // 先核完整批设置，再读取大文件。单项沿用工程 32 MiB 上限，整批最多 128 MiB。
    let mut remaining = 128 * 1024 * 1024;
    let mut jobs = Vec::with_capacity(inputs.len());
    for Input { label, job } in inputs {
        if label.len() > 480
            || label.chars().count() > 120
            || label.chars().any(char::is_control)
            || label.trim().is_empty()
        {
            return Err("请输入 1 至 120 个字符的导出任务名称。".into());
        }
        let limit = remaining.min(32 * 1024 * 1024);
        let mut budget = PayloadBudget(limit);
        serde_json::to_writer(&mut budget, &job).map_err(|_| TOO_LARGE)?;
        remaining -= limit - budget.0;
        validate_job(&job)?;
        let extension = delivery_profile::output_extension(&job, "main", false, false)?;
        jobs.push(Prepared {
            label: label.trim().to_owned(),
            job,
            extension: extension.to_owned(),
        });
    }
    let mut digests = HashMap::new();
    for item in &mut jobs {
        for asset in item.job["assets"]
            .as_object_mut()
            .ok_or(INVALID)?
            .values_mut()
        {
            let id = asset["asset_id"].as_str();
            // 托管编号优先，绝不按前端附带的路径回退。旧素材只认当前会话已选路径。
            let path = if let Some(id) = id {
                if !media_ids.contains(id) {
                    return Err("请先导入素材或打开对应工程。".into());
                }
                storage::resolve_media(config, id)?
            } else {
                approved_source(asset["path"].as_str().ok_or(INVALID)?, approved)?
            };
            if path.to_str().is_none() {
                return Err("素材路径无法编码，请重新关联。".into());
            }
            let resolved = clean_path(&path);
            let digest = batch_digest(&mut digests, path, media_sha256)?;
            if id.is_some_and(|id| id.split('.').next() != Some(digest))
                || asset["sha256"]
                    .as_str()
                    .is_some_and(|expected| !expected.eq_ignore_ascii_case(digest))
            {
                return Err(CHANGED.into());
            }
            *asset = json!({"kind":asset["kind"],"path":resolved,"sha256":digest});
        }
    }
    Ok(jobs)
}

fn filename_part(raw: &str) -> String {
    // 按 UTF-8 字节截取完整字符，也为 Windows 的 UTF-16 文件名和最后的扩展名留余量。
    let mut part = String::new();
    for ch in raw.trim().chars() {
        let ch = if ch.is_control()
            || matches!(
                ch,
                '.' | '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            ) {
            '_'
        } else {
            ch
        };
        part.push(ch);
    }
    // 批量标签以平台预设名结尾，长名称从中间缩短以保留平台信息。
    if part.len() > 112 {
        let mut first = 54;
        let mut last = part.len() - 54;
        while !part.is_char_boundary(first) {
            first -= 1;
        }
        while !part.is_char_boundary(last) {
            last += 1;
        }
        part.replace_range(first..last, "…");
    }
    let part = part.trim_end();
    if part.is_empty() {
        return "未命名".into();
    }
    if check_output_name(Path::new(part)).is_err() {
        return format!("_{part}");
    }
    part.to_owned()
}

pub(super) fn destination(
    folder: &Path,
    project: &str,
    label: &str,
    nonce: uuid::Uuid,
) -> Result<PathBuf, String> {
    if !folder.is_absolute()
        || folder.to_str().is_none()
        || folder
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("请选择有效的导出文件夹。".into());
    }
    let suffix = nonce.simple().to_string();
    let path = folder.join(format!(
        "{}-{}-{}",
        filename_part(project),
        filename_part(label),
        &suffix[20..]
    ));
    check_output_name(&path)?;
    Ok(path)
}

#[cfg(test)]
mod file_tests {
    use super::*;
    use std::fs;

    pub(super) struct Temp(pub(super) PathBuf);

    impl Temp {
        pub(super) fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "lychee-queue-{}-{:?}-{}",
                std::process::id(),
                std::thread::current().id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn payload_budget_rejects_the_first_excess_byte_without_growing_a_buffer() {
        use std::io::Write;
        let mut budget = PayloadBudget(6);
        budget.write_all(b"abc").unwrap();
        budget.write_all(b"def").unwrap();
        assert!(budget.write_all(b"g").is_err());
        assert!(budget.write_all(&[0; 4096]).is_err());
    }

    #[test]
    fn batch_reuses_only_successful_digests_by_resolved_path() {
        let dir = Temp::new();
        let first = dir.0.join("first.mp4");
        let second = dir.0.join("second.mp4");
        let mut cache = HashMap::new();
        assert!(batch_digest(&mut cache, first.clone(), |_| Err("unreadable".into())).is_err());
        assert_eq!(
            batch_digest(&mut cache, first.clone(), |_| Ok("one".into())).unwrap(),
            "one"
        );
        assert_eq!(
            batch_digest(&mut cache, first, |_| panic!("重复读取同批素材")).unwrap(),
            "one"
        );
        assert_eq!(
            batch_digest(&mut cache, second, |_| Ok("two".into())).unwrap(),
            "two"
        );
    }

    #[test]
    fn approved_source_must_still_be_a_regular_authorized_file() {
        let dir = Temp::new();
        let root = dir.0.canonicalize().unwrap();
        let file = root.join("画面.mp4");
        fs::write(&file, b"frame").unwrap();
        let approved = HashSet::from([file.clone()]);
        assert_eq!(
            approved_source(&clean_path(&file), &approved).unwrap(),
            file
        );
        assert!(approved_source(&clean_path(&file), &HashSet::new()).is_err());
        fs::remove_file(&file).unwrap();
        assert!(approved_source(&clean_path(&file), &approved).is_err());
        fs::create_dir(&file).unwrap();
        assert!(approved_source(&clean_path(&file), &approved).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn replaced_source_cannot_redirect_the_queue() {
        let dir = Temp::new();
        let root = dir.0.canonicalize().unwrap();
        let original = root.join("original.mov");
        let other = root.join("other.mov");
        fs::write(&other, b"unselected").unwrap();
        std::os::unix::fs::symlink(&other, &original).unwrap();
        assert!(
            approved_source(&clean_path(&original), &HashSet::from([original.clone()])).is_err()
        );
    }

    #[test]
    fn basename_keeps_unicode_and_leaves_room_for_suffix_and_extension() {
        assert_eq!(filename_part("  项目 甲  "), "项目 甲");
        for raw in [
            "../企划.1",
            r#"C:\folder\..\x:*?<>|""#,
            "NUL.txt",
            "片尾\n字幕",
            "尾部. ",
        ] {
            let part = filename_part(raw);
            assert!(!part.contains(['.', '/', '\\']));
            check_output_name(Path::new(&part)).unwrap();
        }
        let wide = filename_part(&"🎬测".repeat(200));
        assert!(!wide.is_empty());
        let platform = filename_part(&format!("{} · 小红书竖版", "长时间线".repeat(20)));
        assert!(platform.starts_with("长时间线") && platform.ends_with("小红书竖版"));
        let name = format!("{wide}-{wide}-123456789abc.m4a");
        assert!(name.len() <= 255);
        check_output_name(Path::new(&name)).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::file_tests::Temp;
    use super::*;
    use std::fs;

    fn config(dir: &Temp) -> storage::StorageConfig {
        serde_json::from_value(json!({"schema_version":1,"active_root":clean_path(&dir.0.canonicalize().unwrap()),"previous_roots":[]})).unwrap()
    }

    fn input(asset: Value) -> Input {
        Input {
            label: "竖版".into(),
            job: json!({
                "kind":"timeline","schema_version":1,"output":{"path":""},
                "timeline":{"version":1,"fps":30,"width":1080,"height":1920,"tracks":[{"id":"video","kind":"video"}],
                  "clips":[{"id":"c1","track":"video","asset":"main","start":0,"in":0,"duration":30,"fade_in":0,"fade_out":0,"volume_db":0}]},
                "editing":{"captions":[{"text":"12:30 / 片尾"}]},"subtitles":false,"assets":{"main":asset}
            }),
        }
    }

    #[test]
    fn graphic_jobs_admit_only_bound_image_slots_and_independent_text() {
        let mut job = input(json!({"kind":"video","path":"sample.mp4"})).job;
        let layer = json!({"id":"hero","kind":"image","asset":"lib_image","start":0,"duration":30,"x":50,"y":50,"width":10,"height":10,"opacity":100});
        job["timeline"]["graphics"] = json!([layer]);
        assert!(validate_job(&job).is_err());
        job["assets"]["lib_image"] = json!({"kind":"image","path":"card.png"});
        assert!(validate_job(&job).is_ok());
        job["assets"]["lib_image"]["kind"] = json!("audio");
        assert!(validate_job(&job).is_err());
        job["assets"] = json!({});
        job["timeline"]["clips"] = json!([]);
        job["timeline"]["graphics"] = json!([{"id":"hero","kind":"text","text":"独立片尾","start":0,"duration":30,"x":50,"y":50,"width":50,"height":15,"opacity":100,"fontSize":7,"color":"#ffffff","align":"center"}]);
        assert!(validate_job(&job).is_ok());
        job["timeline"]["graphics"][0]["duration"] = json!(0);
        assert!(validate_job(&job).is_err());
    }

    #[test]
    fn freezes_real_media_and_preserves_each_output_profile() {
        let dir = Temp::new();
        let config = config(&dir);
        fs::write(
            dir.0.join(".likeai-workspace.json"),
            "lycheecut-workspace-v1",
        )
        .unwrap();
        fs::create_dir(dir.0.join("media")).unwrap();
        let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let id = format!("{digest}.mp4");
        let file = dir.0.join("media").join(&id);
        fs::write(&file, b"abc").unwrap();
        let actual = file.canonicalize().unwrap();
        let media_ids = HashSet::from([id.clone()]);
        let approved = HashSet::from([actual.clone()]);
        let managed = json!({"kind":"video","asset_id":id,"path":"ignore-me.mp4"});
        let direct = json!({"kind":"video","path":clean_path(&actual)});
        let mut audio = input(direct.clone());
        audio.label = " 音频 ".into();
        audio.job["delivery"] = json!({"width":1080,"height":1920,"x":0.5,"y":0.5,"start":0,"end":30,"profile":{"kind":"audio","codec":"aac"}});
        let jobs = prepare(
            vec![input(managed.clone()), audio],
            &config,
            &media_ids,
            &approved,
        )
        .unwrap();
        assert_eq!(jobs[0].extension, "mp4");
        assert_eq!(jobs[1].extension, "m4a");
        assert_eq!(jobs[1].label, "音频");
        for item in jobs {
            assert_eq!(
                item.job["assets"]["main"],
                json!({"kind":"video","path":clean_path(&actual),"sha256":digest})
            );
            assert_eq!(item.job["output"], json!({"path":""}));
            assert!(item.job.get("verifyMovie").is_none());
        }
        // 已缓存摘要也不能绕过每个任务的授权和指纹校验。
        let mut invalid = direct.clone();
        invalid["sha256"] = json!("0".repeat(64));
        assert!(prepare(
            vec![input(managed.clone()), input(invalid)],
            &config,
            &media_ids,
            &approved
        )
        .is_err());
        assert!(prepare(
            vec![input(managed.clone()), input(direct.clone())],
            &config,
            &media_ids,
            &HashSet::new()
        )
        .is_err());
        let mut denied = direct.clone();
        denied["asset_id"] = json!(id);
        assert!(prepare(
            vec![input(direct), input(denied)],
            &config,
            &HashSet::new(),
            &approved
        )
        .is_err());
        fs::write(&file, b"changed").unwrap();
        assert!(prepare(vec![input(managed)], &config, &media_ids, &approved).is_err());
    }

    #[test]
    fn accepts_only_bounded_local_timeline_jobs_without_destinations() {
        let dir = Temp::new();
        let file = dir.0.join("source.mp4");
        fs::write(&file, b"frame").unwrap();
        let file = file.canonicalize().unwrap();
        let config = config(&dir);
        let approved = HashSet::from([file.clone()]);
        let next = || input(json!({"kind":"video","path":clean_path(&file)}));
        let run = |inputs| prepare(inputs, &config, &HashSet::new(), &approved);
        assert!(run(vec![]).is_err());
        assert_eq!(run((0..24).map(|_| next()).collect()).unwrap().len(), 24);
        assert!(run((0..25).map(|_| next()).collect()).is_err());
        for label in [
            String::new(),
            "   ".into(),
            "任务\n名称".into(),
            "甲".repeat(121),
            format!("{}名称", " ".repeat(1024)),
        ] {
            let mut task = next();
            task.label = label;
            assert!(run(vec![task]).is_err());
        }
        assert!(serde_json::from_value::<Input>(
            json!({"label":"A","job":next().job,"preview":false})
        )
        .is_err());
        for (key, value) in [
            ("kind", json!("talking-concat")),
            ("schema_version", json!(2)),
            ("output", json!({"path":"target.mp4"})),
            ("output", json!({"path":"","folder":"x"})),
            ("verifyMovie", json!(false)),
            ("savedExport", json!(null)),
            ("preview", json!(false)),
            ("template_id", json!("test")),
            ("resume_from", json!("prior")),
            ("mcpScope", json!({})),
            (
                "delivery",
                json!({"profile":{"kind":"audio","codec":"wav","bitrateKbps":192}}),
            ),
            ("editing", json!({"captions":[{"filePath":"other.srt"}]})),
            ("assets", json!({})),
            (
                "editing",
                json!({"captions":[{"text":"x".repeat(32*1024*1024)}]}),
            ),
        ] {
            let mut bad = next();
            bad.job[key] = value;
            assert!(run(vec![next(), bad]).is_err(), "{key}");
        }
        let mut bad = next();
        bad.job["assets"]["main"]["asset_id"] = Value::Null;
        assert!(run(vec![bad]).is_err());
        let mut bad = next();
        bad.job["timeline"]["clips"][0]["asset"] = json!("missing");
        assert!(run(vec![bad]).is_err());
        let mut bad = next();
        bad.job["assets"]["main"]["proxyPath"] = json!("other.mp4");
        assert!(run(vec![bad]).is_err());
    }

    #[test]
    fn follow_framing_only_accepts_bounded_video_points_relative_to_the_range() {
        let dir = Temp::new();
        let file = dir.0.join("source.mp4");
        fs::write(&file, b"frame").unwrap();
        let file = file.canonicalize().unwrap();
        let mut task = input(json!({"kind":"video","path":clean_path(&file)}));
        let job = &mut task.job;
        let follow = json!({"axis":"x","points":[{"frame":0,"offset":0},{"frame":19,"offset":1}]});
        job["delivery"] =
            json!({"width":720,"height":1280,"x":0.5,"y":0.5,"start":5,"end":25,"follow":follow});
        assert!(validate_job(job).is_ok());
        job["delivery"]["profile"] = json!({"kind":"video","fps":60,"codec":"h264","container":"mp4","audio":"none","encoder":"cpu"});
        job["delivery"]["follow"]["axis"] = json!("y");
        for (path, value) in [
            ("/profile/kind", json!("audio")),
            ("/profile/kind", json!("subtitles")),
            ("/follow", Value::Null),
            ("/follow/axis", json!("x,scale=1")),
            ("/follow/points", json!([{"frame":0,"offset":0}])),
            ("/follow/points/1/frame", json!(0)),
            ("/follow/points/1/frame", json!(20)),
            ("/follow/points/1/frame", json!(1.5)),
            ("/follow/points/0/offset", json!("0")),
            ("/follow/points/0/offset", json!(-0.01)),
            ("/follow/points/1/offset", json!(1.01)),
        ] {
            let mut invalid = job.clone();
            *invalid["delivery"].pointer_mut(path).unwrap() = value;
            assert!(validate_job(&invalid).is_err(), "{path}");
        }
        for path in ["/follow", "/follow/points/1"] {
            let mut invalid = job.clone();
            invalid["delivery"].pointer_mut(path).unwrap()["extra"] = json!(0);
            assert!(validate_job(&invalid).is_err(), "{path}");
        }
        let delivery = job["delivery"].clone();
        let jobs = prepare(
            vec![task],
            &config(&dir),
            &HashSet::new(),
            &HashSet::from([file]),
        )
        .unwrap();
        assert_eq!(jobs[0].job["delivery"], delivery);
    }

    #[test]
    fn destination_stays_in_folder_and_creates_nothing() {
        let dir = Temp::new();
        let folder = dir.0.canonicalize().unwrap();
        let nonce = uuid::Uuid::new_v4();
        let path = destination(&folder, "周报", "短视频", nonce).unwrap();
        assert!(path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("周报-短视频-"));
        assert_eq!(path, destination(&folder, "周报", "短视频", nonce).unwrap());
        assert_ne!(
            path,
            destination(&folder, "周报", "短视频", uuid::Uuid::new_v4()).unwrap()
        );
        for label in [
            "../../字幕.srt",
            "COM1",
            r"..\..\C:\音频.wav",
            "..",
            &"名".repeat(300),
        ] {
            let base = destination(&folder, "CON.mp4", label, nonce).unwrap();
            assert_eq!(base.parent(), Some(folder.as_path()));
            assert!(base.extension().is_none());
            check_output_name(&base.with_extension("mp4")).unwrap();
        }
        assert!(destination(Path::new("relative"), "A", "B", nonce).is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }
}
