//! 只允许成片质检契约中的数字、枚举和布尔标记进入回执与历史。
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Check {
    Picture,
    Audio,
    Sync,
    Captions,
    Cuts,
    Mix,
    Crop,
    Repeat,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    BlackFrames,
    StaticPicture,
    RepeatPicture,
    ShortFrame,
    AudioPeak,
    AudioDrop,
    LongSilence,
    AvOffset,
    CaptionBounds,
    CaptionOverlap,
    CaptionSilence,
    CutSpeech,
    MusicMask,
    CropRisk,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Severity {
    Warning,
    Review,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Issue {
    kind: Kind,
    start_frame: u64,
    end_frame: u64,
    severity: Severity,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    version: u8,
    score: u8,
    frames: u64,
    fps: u64,
    offset: u64,
    checks: Vec<Check>,
    issues: Vec<Issue>,
    truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub(crate) struct QualityReport(Report);

fn valid_interval(start: u64, end: u64, frames: u64) -> bool {
    start < end && end <= frames && frames <= 864_000
}

pub(crate) fn video_file(path: &Path, hash: &str) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov"))
        && hash.len() == 64
        && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse(value: &Value) -> Option<QualityReport> {
    // Serde 也可以从数组读取结构体。跨进程和历史文件均只接收约定的对象和字符串。
    let issues = value.get("issues")?.as_array()?;
    let checks = value.get("checks")?.as_array()?;
    if issues.len() > 40
        || checks.len() > 8
        || !checks.iter().all(Value::is_string)
        || issues
            .iter()
            .any(|issue| !issue["kind"].is_string() || !issue["severity"].is_string())
    {
        return None;
    }
    let report = Report::deserialize(value).ok()?;
    if report.version != 1
        || report.score > 100
        || !(1..=864_000).contains(&report.frames)
        || !matches!(report.fps, 24 | 25 | 30 | 50 | 60)
        || report.offset > 432_000
        || report
            .checks
            .iter()
            .enumerate()
            .any(|(i, check)| report.checks[..i].contains(check))
        || report
            .issues
            .iter()
            .any(|issue| !valid_interval(issue.start_frame, issue.end_frame, report.frames))
    {
        return None;
    }
    Some(QualityReport(report))
}

impl<'de> Deserialize<'de> for QualityReport {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        parse(&Value::deserialize(deserializer)?)
            .ok_or_else(|| serde::de::Error::custom("成片质检报告无效"))
    }
}

pub(crate) fn validated(value: &Value, frames: u64) -> Option<QualityReport> {
    parse(value).filter(|report| report.0.frames == frames)
}

// 前后台都只认本次任务的成片、目标帧率和原选区起点。非视频结果没有质检报告。
pub(crate) fn for_result(job: &Value, event: &Value) -> Option<QualityReport> {
    let output = job["output"]["path"].as_str()?;
    if job["kind"] != "timeline"
        || event["type"] != "result"
        || event["output_path"] != output
        || event["bytes"].as_u64()? == 0
        || !video_file(Path::new(output), event["verifiedSha256"].as_str()?)
    {
        return None;
    }
    let report = validated(&event["quality"], event["verifiedFrames"].as_u64()?)?;
    let delivery = &job["delivery"];
    let source_fps = job["timeline"]["fps"].as_u64().unwrap_or(30);
    if !matches!(source_fps, 24 | 25 | 30 | 50 | 60) {
        return None;
    }
    let fps = match delivery.get("profile") {
        None => source_fps,
        Some(profile) if profile["kind"] == "video" => profile["fps"].as_u64()?,
        Some(_) => return None,
    };
    let offset = if delivery.is_null() {
        0
    } else {
        delivery["start"].as_u64()?
    };
    if report.0.fps != fps || report.0.offset != offset {
        return None;
    }
    if let Some(end) = delivery.get("end") {
        let length = end.as_u64()?.checked_sub(offset)?;
        if length == 0
            || ((length.checked_mul(fps)?.checked_add(source_fps / 2)?) / source_fps).max(1)
                != report.0.frames
        {
            return None;
        }
    }
    Some(report)
}

pub(crate) fn sanitize_result(job: &Value, event: &mut Value) -> Option<QualityReport> {
    let quality = for_result(job, event);
    if quality.is_none() {
        event.as_object_mut()?.remove("quality");
    }
    quality
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> Value {
        json!({"version":1,"score":100,"frames":864000,"fps":60,"offset":432000,
            "checks":["picture","audio","sync","captions","cuts","mix","crop","repeat"],
            "issues":[{"kind":"black_frames","startFrame":0,"endFrame":864000,"severity":"warning"}],
            "truncated":false})
    }

    #[test]
    fn only_exact_reports_survive_deserialization_and_match_verified_frames() {
        let good = sample();
        assert_eq!(
            serde_json::to_value(validated(&good, 864000).unwrap()).unwrap(),
            good
        );
        assert!(validated(&good, 863999).is_none());
        for (field, bad) in [
            ("version", json!(2)),
            ("score", json!(-1)),
            ("score", json!(101)),
            ("score", json!(0.5)),
            ("frames", json!(0)),
            ("frames", json!(864001)),
            ("fps", json!(29)),
            ("offset", json!(432001)),
            ("offset", json!(-1)),
            ("truncated", json!(1)),
            ("checks", json!(["picture", "picture"])),
            ("checks", json!(["unknown"])),
            ("issues", json!(vec![good["issues"][0].clone(); 41])),
            ("text", json!("PRIVATE")),
            ("path", json!("PRIVATE")),
        ] {
            let mut value = good.clone();
            value[field] = bad;
            assert!(
                serde_json::from_value::<QualityReport>(value.clone()).is_err(),
                "{field}"
            );
            assert!(validated(&value, value["frames"].as_u64().unwrap_or(0)).is_none());
        }
        for key in good.as_object().unwrap().keys() {
            let mut bad = good.clone();
            bad.as_object_mut().unwrap().remove(key);
            assert!(validated(&bad, 864000).is_none(), "{key}");
        }
        for (field, bad) in [
            ("kind", json!("unknown")),
            ("severity", json!("error")),
            ("startFrame", json!(864000)),
            ("endFrame", json!(0)),
            ("endFrame", json!(864001)),
            ("startFrame", json!(0.25)),
            ("text", json!("PRIVATE")),
            ("url", json!("PRIVATE")),
        ] {
            let mut value = good.clone();
            value["issues"][0][field] = bad;
            assert!(validated(&value, 864000).is_none(), "{field}");
        }
        let mut issue = good.clone();
        issue["issues"][0] = json!(["black_frames", 0, 1, "review"]);
        assert!(validated(&issue, 864000).is_none());
    }

    #[test]
    fn legal_enums_and_last_frame_round_trip() {
        let mut value = sample();
        value["score"] = json!(0);
        value["offset"] = json!(0);
        value["frames"] = json!(1);
        for kind in [
            "black_frames",
            "static_picture",
            "repeat_picture",
            "short_frame",
            "audio_peak",
            "audio_drop",
            "long_silence",
            "av_offset",
            "caption_bounds",
            "caption_overlap",
            "caption_silence",
            "cut_speech",
            "music_mask",
            "crop_risk",
        ] {
            value["issues"] =
                json!([{"kind":kind,"startFrame":0,"endFrame":1,"severity":"review"}]);
            assert_eq!(
                serde_json::to_value(validated(&value, 1).unwrap()).unwrap(),
                value
            );
        }
        value["issues"] = json!([]);
        value["checks"] = json!([]);
        for fps in [24, 25, 30, 50, 60] {
            value["fps"] = json!(fps);
            assert!(validated(&value, 1).is_some());
        }
    }
}
#[cfg(test)]
mod bounds_tests {
    use super::*;

    #[test]
    fn report_intervals_are_nonempty_and_cannot_exceed_the_verified_movie() {
        assert!(valid_interval(0, 1, 1));
        assert!(valid_interval(863999, 864000, 864000));
        for (start, end, frames) in [
            (0, 0, 0),
            (0, 0, 1),
            (2, 1, 3),
            (1, 3, 2),
            (0, 864001, 864001),
        ] {
            assert!(
                !valid_interval(start, end, frames),
                "{start}..{end} of {frames}"
            );
        }
    }

    #[test]
    fn quality_requires_video_path_and_verified_digest() {
        let hash = "a".repeat(64);
        for file in ["ok.mp4", "ok.MOV"] {
            assert!(video_file(Path::new(file), &hash));
        }
        for file in [
            "audio.wav",
            "subtitle.srt",
            "movie.mp4.ass",
            "x.mp3",
            "a.m4a",
        ] {
            assert!(!video_file(Path::new(file), &hash));
        }
        assert!(!video_file(Path::new("ok.mp4"), "bad"));
        assert!(!video_file(Path::new("ok.mp4"), &"z".repeat(64)));
    }
}
