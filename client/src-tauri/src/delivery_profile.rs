//! 桌面导出格式与本机保存路径检查。
use crate::{check_output_name, clean_path};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

pub(super) struct OutputFormat {
    pub extension: &'static str,
    pub title: &'static str,
    pub filter: &'static str,
}

pub(super) fn output_format(extension: Option<&str>) -> Result<OutputFormat, String> {
    let (extension, title, filter) = match extension.unwrap_or("mp4") {
        "mp4" => ("mp4", "保存视频", "MP4 视频"),
        "mov" => ("mov", "保存视频", "MOV 视频"),
        "wav" => ("wav", "保存音频", "WAV 音频"),
        "mp3" => ("mp3", "保存音频", "MP3 音频"),
        "m4a" => ("m4a", "保存音频", "M4A 音频"),
        "srt" => ("srt", "保存字幕", "SRT 字幕"),
        "ass" => ("ass", "保存字幕", "ASS 字幕"),
        _ => return Err("不支持所选导出格式。".into()),
    };
    Ok(OutputFormat {
        extension,
        title,
        filter,
    })
}

pub(super) fn selected_path(mut path: PathBuf, extension: &str) -> Result<PathBuf, String> {
    if path.to_str().is_none() {
        return Err("保存路径包含无法编码的字符，请换一个位置。".into());
    }
    check_output_name(&path)?;
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    new_output(&path, extension)
}

fn new_output(path: &Path, extension: &str) -> Result<PathBuf, String> {
    check_output_name(path)?;
    if !path
        .extension()
        .is_some_and(|suffix| suffix.eq_ignore_ascii_case(extension))
    {
        return Err(format!("请使用 .{extension} 后缀保存文件。"));
    }
    let parent = path
        .parent()
        .ok_or("输出目录无效。")?
        .canonicalize()
        .map_err(|_| "输出目录不存在。")?;
    let output = parent.join(path.file_name().ok_or("输出文件名无效。")?);
    // exists 会把悬空符号链接和部分读取失败当成空位。
    match fs::symlink_metadata(&output) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(output),
        _ => Err("请选择一个未使用的输出文件位置。".into()),
    }
}

pub(super) fn authorize_path(
    path: &Path,
    extension: &str,
    selected: &HashSet<PathBuf>,
) -> Result<PathBuf, String> {
    let output = new_output(path, extension)?;
    if !selected.contains(&output) {
        return Err("请先选择保存位置。".into());
    }
    Ok(output)
}

// 直连不能走选址补后缀或解析别名。先按原始路径逐级打开，再核对最终文件名。
pub(super) fn mcp_destination(
    path: &Path,
) -> Result<crate::local_media::grant::PinnedObject, String> {
    let parent = path.parent().ok_or("输出目录无效。")?;
    let directory = crate::local_media::grant::PinnedObject::pin(parent, true)?;
    if clean_path(&new_output(path, "mp4")?) != path.to_str().ok_or("输出路径无效。")? {
        return Err("请使用本机目录下的新 MP4 文件绝对路径。".into());
    }
    directory.check()?;
    Ok(directory)
}

pub(super) fn matches_publication(path: &str, reported: Option<&str>, bytes: Option<u64>) -> bool {
    reported == Some(path) && bytes.is_some() && published_bytes(Path::new(path)) == bytes
}

pub(super) fn published_bytes(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file()
        || meta.len() == 0
        || clean_path(&path.canonicalize().ok()?) != clean_path(path)
    {
        return None;
    }
    Some(meta.len())
}

pub(super) fn output_extension(
    job: &Value,
    window: &str,
    preview: bool,
    saved_export: bool,
) -> Result<&'static str, String> {
    let Some(profile) = job.pointer("/delivery/profile") else {
        return Ok("mp4");
    };
    // 只接收桌面 compose 生成的本地多轨任务。外部核验、模板和预览均不扩展协议。
    if window != "main"
        || preview
        || saved_export
        || job["kind"] != "timeline"
        || !job["timeline"].is_object()
        || !only_fields(
            job,
            &[
                "schema_version",
                "kind",
                "timeline",
                "editing",
                "subtitles",
                "assets",
                "output",
                "delivery",
            ],
        )
    {
        return Err("导出预设仅适用于桌面多轨本地导出。".into());
    }
    profile_extension(profile).ok_or_else(|| "请核对导出格式、编码器和码率设置。".into())
}

fn only_fields(value: &Value, allowed: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|fields| fields.keys().all(|key| allowed.contains(&key.as_str())))
}

fn profile_extension(profile: &Value) -> Option<&'static str> {
    let bitrate = profile.get("bitrateKbps");
    let audio_rate = |value: Option<&Value>| {
        value.is_none_or(|rate| matches!(rate.as_u64(), Some(128 | 192 | 256 | 320)))
    };
    match profile["kind"].as_str()? {
        "subtitles"
            if only_fields(profile, &["kind", "format", "trackId"])
                && profile.get("trackId").is_none_or(|raw| {
                    raw.as_str().is_some_and(|id| {
                        !id.is_empty()
                            && id.len() <= 100
                            && id.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
                            })
                    })
                }) =>
        {
            match profile["format"].as_str()? {
                "srt" => Some("srt"),
                "ass" => Some("ass"),
                _ => None,
            }
        }
        "audio" if only_fields(profile, &["kind", "codec", "bitrateKbps"]) => {
            match profile["codec"].as_str()? {
                "wav" if bitrate.is_none() => Some("wav"),
                "aac" if audio_rate(bitrate) => Some("m4a"),
                "mp3" if audio_rate(bitrate) => Some("mp3"),
                _ => None,
            }
        }
        "video"
            if only_fields(
                profile,
                &[
                    "kind",
                    "codec",
                    "container",
                    "fps",
                    "bitrateKbps",
                    "audio",
                    "audioKbps",
                    "encoder",
                ],
            ) =>
        {
            let container = match profile["container"].as_str()? {
                "mp4" => "mp4",
                "mov" => "mov",
                _ => return None,
            };
            let encoder = profile["encoder"].as_str()?;
            let audio = profile.get("audioKbps");
            let valid_audio = match profile["audio"].as_str()? {
                "aac" => audio_rate(audio),
                "none" => audio.is_none(),
                "pcm" => container == "mov" && audio.is_none(),
                _ => false,
            };
            let valid_video = match profile["codec"].as_str()? {
                "prores" | "prores4444" => {
                    container == "mov" && encoder == "cpu" && bitrate.is_none()
                }
                "h264" | "hevc" => {
                    matches!(encoder, "auto" | "cpu")
                        && bitrate.is_none_or(|rate| matches!(rate.as_u64(), Some(128..=200000)))
                }
                _ => false,
            };
            (valid_audio
                && valid_video
                && matches!(profile["fps"].as_u64(), Some(24 | 25 | 30 | 50 | 60)))
            .then_some(container)
        }
        _ => None,
    }
}

#[cfg(test)]
mod path_tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lychee-output-{}-{:?}-{}",
                std::process::id(),
                std::thread::current().id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn chooser_defaults_to_mp4_and_rejects_unlisted_extensions() {
        assert_eq!(output_format(None).unwrap().extension, "mp4");
        for ext in ["mp4", "mov", "wav", "mp3", "m4a", "srt", "ass"] {
            let format = output_format(Some(ext)).unwrap();
            assert_eq!(format.extension, ext);
            assert!(format.filter.contains(&ext.to_ascii_uppercase()));
            let expected_title = match ext {
                "mp4" | "mov" => "保存视频",
                "srt" | "ass" => "保存字幕",
                _ => "保存音频",
            };
            assert_eq!(format.title, expected_title);
        }
        for ext in ["", ".mp4", "aac", "mkv", "srt.exe", "dir/ass"] {
            assert!(output_format(Some(ext)).is_err());
        }
    }

    #[test]
    fn chooser_adds_only_the_selected_suffix_and_keeps_name_checks() {
        let dir = TempDir::new();
        for extension in ["mp4", "mov", "wav", "mp3", "m4a", "srt", "ass"] {
            let path = selected_path(dir.0.join("片尾"), extension).unwrap();
            assert_eq!(
                path.file_name().unwrap().to_str().unwrap(),
                format!("片尾.{extension}")
            );
            assert!(selected_path(
                dir.0.join(format!("片尾.{}", extension.to_uppercase())),
                extension
            )
            .is_ok());
        }
        for name in ["CON.srt", "片尾.srt.exe", "片尾.srt.", "片尾.ass", "片尾 "] {
            assert!(selected_path(dir.0.join(name), "srt").is_err());
        }
    }

    #[test]
    fn authorization_rechecks_format_selection_and_no_overwrite() {
        let dir = TempDir::new();
        let output = dir.0.canonicalize().unwrap().join("字幕.SRT");
        let selected = HashSet::from([output.clone()]);
        assert!(authorize_path(&output, "mp4", &selected).is_err());
        assert!(authorize_path(&output, "srt", &HashSet::new()).is_err());
        assert_eq!(authorize_path(&output, "srt", &selected).unwrap(), output);
        fs::write(&output, b"existing").unwrap();
        assert!(selected_path(output.clone(), "srt").is_err());
        assert!(authorize_path(&output, "srt", &selected).is_err());
        assert_eq!(fs::read(&output).unwrap(), b"existing");
    }

    #[test]
    fn publication_matches_the_requested_path_and_size() {
        let dir = TempDir::new();
        let file = dir.0.canonicalize().unwrap().join("字幕.ass");
        let path = clean_path(&file);
        assert!(!matches_publication(&path, Some(&path), Some(4)));
        fs::write(&file, b"done").unwrap();
        assert!(!matches_publication(&path, Some("other.ass"), Some(4)));
        assert!(!matches_publication(&path, None, Some(4)));
        assert!(!matches_publication(&path, Some(&path), Some(1)));
        assert!(!matches_publication(&path, Some(&path), None));
        assert!(matches_publication(&path, Some(&path), Some(4)));
    }

    #[test]
    fn published_outputs_must_be_nonempty_regular_files() {
        let dir = TempDir::new();
        for name in [
            "words.srt",
            "words.ASS",
            "music.m4a",
            "movie.mov",
            "old.mp4",
        ] {
            let file = dir.0.canonicalize().unwrap().join(name);
            assert_eq!(published_bytes(&file), None);
            fs::write(&file, b"").unwrap();
            assert_eq!(published_bytes(&file), None);
            fs::write(&file, b"done").unwrap();
            assert_eq!(published_bytes(&file), Some(4));
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_are_neither_new_destinations_nor_published_outputs() {
        let dir = TempDir::new();
        let target = dir.0.join("target.ass");
        let output = dir.0.canonicalize().unwrap().join("words.ass");
        std::os::unix::fs::symlink(&target, &output).unwrap();
        assert!(selected_path(output.clone(), "ass").is_err());
        assert!(authorize_path(&output, "ass", &HashSet::from([output.clone()])).is_err());
        fs::write(target, b"test").unwrap();
        assert_eq!(published_bytes(&output), None);
    }
}

#[cfg(test)]
mod profile_tests {
    use super::*;
    use serde_json::json;

    fn video() -> Value {
        json!({"kind":"video","codec":"hevc","container":"mp4","fps":24,"audio":"aac","encoder":"auto"})
    }

    fn task(profile: Value) -> Value {
        json!({"schema_version":1,"kind":"timeline","timeline":{"fps":30},"output":{"path":"movie.mp4"},
            "delivery":{"width":1920,"height":1080,"x":0.5,"y":0.5,"start":3,"end":91,"profile":profile}})
    }

    #[test]
    fn only_local_timeline_exports_can_use_profiles() {
        let job = task(video());
        assert_eq!(output_extension(&job, "main", false, false).unwrap(), "mp4");
        assert!(output_extension(&job, "main", true, false).is_err());
        assert!(output_extension(&job, "main", false, true).is_err());
        assert!(output_extension(&job, "other", false, false).is_err());
        for key in [
            "verifyMovie",
            "savedExport",
            "authorized",
            "mcpScope",
            "template_id",
            "preview",
        ] {
            let mut invalid = job.clone();
            invalid[key] = json!(false);
            assert!(
                output_extension(&invalid, "main", false, false).is_err(),
                "{key}"
            );
        }
        for kind in [
            "talking-concat",
            "review-timeline",
            "transcribe",
            "pause-trial",
            "semantic-review",
            "template",
        ] {
            let mut invalid = job.clone();
            invalid["kind"] = json!(kind);
            assert!(
                output_extension(&invalid, "main", false, false).is_err(),
                "{kind}"
            );
        }
        assert_eq!(
            output_extension(&json!({"verifyMovie":true}), "main", false, true).unwrap(),
            "mp4"
        );
        assert_eq!(
            output_extension(&json!({"delivery":{"start":0}}), "main", false, false).unwrap(),
            "mp4"
        );
    }

    #[test]
    fn transparent_master_requires_local_cpu_mov_without_a_video_bitrate() {
        let profile = json!({"kind":"video","codec":"prores4444","container":"mov","encoder":"cpu","fps":25,"audio":"pcm"});
        let job = task(profile.clone());
        assert_eq!(output_extension(&job, "main", false, false).unwrap(), "mov");
        assert!(output_extension(&job, "main", true, false).is_err());
        assert!(output_extension(&job, "main", false, true).is_err());
        assert!(output_extension(&job, "other", false, false).is_err());
        for (key, value) in [
            ("container", json!("mp4")),
            ("encoder", json!("auto")),
            ("bitrateKbps", json!(8000)),
            ("audioKbps", json!(192)),
            ("alpha", json!(true)),
        ] {
            let mut invalid = profile.clone();
            invalid[key] = value;
            assert!(
                output_extension(&task(invalid), "main", false, false).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn maps_formats_and_rejects_incompatible_options() {
        for (profile, ext) in [
            (
                json!({"kind":"video","codec":"h264","container":"mp4","fps":25,"bitrateKbps":128,"audio":"none","encoder":"auto"}),
                "mp4",
            ),
            (
                json!({"kind":"video","codec":"hevc","container":"mov","fps":60,"bitrateKbps":200000,"audio":"aac","audioKbps":256,"encoder":"cpu"}),
                "mov",
            ),
            (
                json!({"kind":"video","codec":"prores","container":"mov","fps":50,"audio":"pcm","encoder":"cpu"}),
                "mov",
            ),
            (json!({"kind":"audio","codec":"wav"}), "wav"),
            (
                json!({"kind":"audio","codec":"mp3","bitrateKbps":320}),
                "mp3",
            ),
            (
                json!({"kind":"audio","codec":"aac","bitrateKbps":192}),
                "m4a",
            ),
            (json!({"kind":"subtitles","format":"srt"}), "srt"),
            (json!({"kind":"subtitles","format":"ass"}), "ass"),
            (
                json!({"kind":"subtitles","format":"srt","trackId":"english"}),
                "srt",
            ),
        ] {
            assert_eq!(
                output_extension(&task(profile), "main", false, false).unwrap(),
                ext
            );
        }
        for profile in [
            json!(null),
            json!({"kind":"audio","codec":"wav","bitrateKbps":192}),
            json!({"kind":"audio","codec":"aac","bitrateKbps":null}),
            json!({"kind":"audio","codec":"mp3","bitrateKbps":129}),
            json!({"kind":"subtitles","format":"vtt"}),
            json!({"kind":"subtitles","format":"srt","trackId":"../x.srt"}),
            json!({"kind":"subtitles","format":"ass","codec":"aac"}),
            json!({"kind":"video","codec":"prores","container":"mov","fps":30,"audio":"none","encoder":"auto"}),
            json!({"kind":"video","codec":"prores","container":"mov","fps":30,"audio":"aac","encoder":"cpu","bitrateKbps":2000}),
            json!({"kind":"video","codec":"hevc","container":"mov","fps":30,"audio":"pcm","encoder":"cpu","audioKbps":192}),
        ] {
            assert!(output_extension(&task(profile), "main", false, false).is_err());
        }
        for (key, bad) in [
            ("audio", json!("pcm")),
            ("fps", json!(29.97)),
            ("encoder", json!("gpu")),
            ("audioKbps", json!(127)),
            ("codec", json!("prores")),
            ("container", json!("avi")),
            ("bitrateKbps", json!(127)),
            ("bitrateKbps", json!(200001)),
            ("bitrateKbps", json!(128.5)),
            ("bitrateKbps", json!(null)),
        ] {
            let mut profile = video();
            profile[key] = bad;
            assert!(
                output_extension(&task(profile), "main", false, false).is_err(),
                "{key}"
            );
        }
    }
}
