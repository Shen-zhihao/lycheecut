//! 原生文件选择与工程保存使用同一上限。帧边界算法和渲染器 mediaDuration.js 一致。
use serde_json::Value;

pub fn valid_asset_seconds(seconds: f64) -> bool {
    seconds.is_finite() && seconds > 0.0 && seconds <= 3600.0
}

fn positive_seconds(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
}

pub fn selected_media_info(info: &Value, is_audio: bool) -> Result<(f64, bool), String> {
    let container = positive_seconds(&info["format"]["duration"]).ok_or("无法读取文件时长。")?;
    let streams = info["streams"].as_array().ok_or("未找到媒体轨道。")?;
    let kind = if is_audio { "audio" } else { "video" };
    let track = streams
        .iter()
        .find(|stream| stream["codec_type"] == kind)
        .ok_or(if is_audio {
            "所选文件没有音频轨道。"
        } else {
            "所选文件没有视频轨道。"
        })?;
    let seconds = positive_seconds(&track["duration"]).unwrap_or(container);
    if !valid_asset_seconds(seconds) {
        return Err("素材时长无效或超过 60 分钟。".into());
    }
    if !is_audio && (seconds * 30.0 + 0.01).floor() > (container * 30.0 + 0.01).floor() {
        return Err("画面超出文件可用时长，请重新选择素材。".into());
    }
    Ok((
        seconds,
        streams.iter().any(|stream| stream["codec_type"] == "audio"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn video_and_audio_use_their_own_track_length() {
        let mut probe = json!({"format":{"duration":"2.080"},"streams":[
            {"codec_type":"audio","duration":"2.080"},{"codec_type":"video","duration":"2"}
        ]});
        assert_eq!(selected_media_info(&probe, false), Ok((2.0, true)));
        assert_eq!(selected_media_info(&probe, true), Ok((2.08, true)));
        probe["format"]["duration"] = json!("3600.200");
        probe["streams"][1]["duration"] = json!("3600");
        assert_eq!(selected_media_info(&probe, false), Ok((3600.0, true)));
        probe["streams"][1]["duration"] = json!(3600.033333);
        assert!(selected_media_info(&probe, false).is_err());
    }

    #[test]
    fn missing_duration_falls_back_without_ignoring_conflicting_frames() {
        let mut probe =
            json!({"format":{"duration":2},"streams":[{"codec_type":"video","duration":"N/A"}]});
        assert_eq!(selected_media_info(&probe, false), Ok((2.0, false)));
        assert!(selected_media_info(&probe, true).is_err());
        probe["streams"][0]["duration"] = json!(3);
        assert!(selected_media_info(&probe, false).is_err());
        probe["streams"][0]["duration"] = Value::Null;
        probe["format"]["duration"] = json!("3600.01");
        assert!(selected_media_info(&probe, false).is_err());
    }
}
