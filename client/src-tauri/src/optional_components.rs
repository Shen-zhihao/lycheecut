//! 组件目录由当前安装决定。前端只能传组件编号和操作，不接收地址或文件路径。
use crate::{runtime_paths, storage, templates};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader},
    process::{Command, Stdio},
};
use tauri::Emitter;

fn speech_directory(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let config = storage::config_directory(app)?
        .canonicalize()
        .map_err(|_| "无法读取组件目录。")?;
    Ok(config.join("speech-models"))
}

// 独立工作区只共享只读的公共模型文件，工程、实录和授权仍在各自目录中。
#[cfg(target_os = "macos")]
pub(crate) fn installed_model(name: &str) -> Option<std::path::PathBuf> {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).ok()?;
    let base = dirs::data_local_dir()?.join(conf["identifier"].as_str()?);
    let folder = base.join("speech-models").join("whisper");
    let path = folder.join(name);
    if [base, folder.parent()?.to_path_buf(), folder]
        .iter()
        .any(|dir| !dir.symlink_metadata().is_ok_and(|info| info.is_dir()))
    {
        return None;
    }
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file())
        .then_some(path)
}

pub(crate) fn configure(app: &tauri::AppHandle, command: &mut Command) -> Result<(), String> {
    command
        .env_remove("LYCHEECUT_COMPONENT_DIR")
        .env_remove("LYCHEECUT_SPEECH_DIR");
    if cfg!(target_os = "macos") && !cfg!(debug_assertions) {
        let directory = storage::config_directory(app)?
            .canonicalize()
            .map_err(|_| "无法读取组件目录。")?;
        command.env(
            "LYCHEECUT_COMPONENT_DIR",
            directory.join("render-components"),
        );
    }
    Ok(())
}

pub(crate) fn configure_transcription(
    app: &tauri::AppHandle,
    command: &mut Command,
) -> Result<(), String> {
    let root = speech_directory(app)?;
    command.env("LYCHEECUT_SPEECH_DIR", crate::clean_path(&root));
    Ok(())
}

pub(crate) fn configure_vision(
    app: &tauri::AppHandle,
    command: &mut Command,
) -> Result<(), String> {
    let root = storage::config_directory(app)?
        .canonicalize()
        .map_err(|_| "无法读取组件目录。")?;
    command.env(
        "LYCHEECUT_VISION_DIR",
        crate::clean_path(&root.join("vision-models")),
    );
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn vision_directory() -> Option<std::path::PathBuf> {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).ok()?;
    Some(
        dirs::data_local_dir()?
            .join(conf["identifier"].as_str()?)
            .join("vision-models"),
    )
}

#[derive(Clone, Copy, PartialEq)]
enum Group {
    Render,
    Speech,
    Vision,
}

fn run(
    app: &tauri::AppHandle,
    action: &str,
    id: &str,
    mode: &str,
    group: Group,
) -> Result<Vec<Value>, String> {
    if group == Group::Render && (!cfg!(target_os = "macos") || cfg!(debug_assertions)) {
        return Ok(vec![]);
    }
    let runtime = runtime_paths(app)?;
    let mut command = Command::new(&runtime.node);
    configure(app, &mut command)?;
    let script = if group == Group::Vision {
        configure_vision(app, &mut command)?;
        "packages/renderer/visionModels.cjs"
    } else if group == Group::Speech {
        configure_transcription(app, &mut command)?;
        "packages/renderer/whisper-model.cjs"
    } else {
        "packages/renderer/components.cjs"
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .arg(runtime.root.join(script))
        .args([action, id, mode])
        .current_dir(&runtime.root)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动组件管理。")?;
    let mut response = String::new();
    let output = child.stdout.take().ok_or("无法读取组件状态。")?;
    let mut stream = BufReader::new(output).lines();
    for line in stream.by_ref() {
        let Ok(line) = line else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("组件状态读取中断。".into());
        };
        if group != Group::Render && action == "install" {
            if let Ok(percent @ 0..=100) = line.parse::<u8>() {
                let _ = app.emit_to(
                    "main",
                    if group == Group::Vision {
                        "vision-download-progress"
                    } else {
                        "whisper-download-progress"
                    },
                    serde_json::json!({"id":id,"percent":percent}),
                );
                continue;
            }
        }
        response.push_str(&line);
    }
    let status = child.wait().map_err(|_| "组件操作中断。")?;
    if !status.success() {
        return Err(match status.code() {
            Some(2) => "下载未完成，请检查网络，在组件管理中重试。",
            Some(3) => "下载内容校验失败，请在组件管理中重新安装。",
            _ => "组件不可用，请检查本机存储空间和目录权限。",
        }
        .into());
    }
    serde_json::from_str(&response).map_err(|_| "无法读取组件状态。".into())
}

pub(crate) fn prepare(app: &tauri::AppHandle, job: &Value, preview: bool) -> Result<(), String> {
    if !cfg!(target_os = "macos") || cfg!(debug_assertions) {
        return Ok(());
    }
    let Some(id) = job["template_id"].as_str() else {
        return Ok(());
    };
    if !templates::valid_id(id)
        || job["schema_version"] != 1
        || !job["output"].is_object()
        || matches!(
            job["kind"].as_str(),
            Some(
                "timeline"
                    | "talking-concat"
                    | "transcribe"
                    | "visual-analysis"
                    | "review-timeline"
                    | "semantic-review"
                    | "pause-trial"
            )
        )
    {
        return Ok(());
    }
    run(
        app,
        "prepare",
        id,
        if preview { "preview" } else { "export" },
        Group::Render,
    )?;
    Ok(())
}

#[tauri::command]
pub async fn manage_render_components(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    action: String,
    id: Option<String>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("请在主窗口管理组件。".into());
    }
    match (action.as_str(), id.as_deref()) {
        ("list", None)
        | ("install" | "remove", Some("vision-portrait" | "vision-object" | "vision-scenes"))
        | ("install" | "remove", Some("chromium" | "mono" | "emoji"))
        | ("install" | "remove" | "select", Some("whisper-small" | "whisper-medium")) => {}
        _ => return Err("不支持的组件操作。".into()),
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = if action == "list" {
            None
        } else {
            Some(
                storage::media_lease(&app, false)
                    .map_err(|_| "请先停止预览或等待媒体任务完成。")?,
            )
        };
        let id = id.as_deref().unwrap_or("");
        let target = if id.starts_with("whisper-") {
            Group::Speech
        } else if id.starts_with("vision-") {
            Group::Vision
        } else {
            Group::Render
        };
        let mut entries = Vec::new();
        for group in [Group::Render, Group::Speech, Group::Vision] {
            entries.extend(run(
                &app,
                if group == target { &action } else { "list" },
                id,
                "",
                group,
            )?);
        }
        Ok(Value::Array(entries))
    })
    .await
    .map_err(|_| "组件操作未完成，请重试。".to_owned())?
}
