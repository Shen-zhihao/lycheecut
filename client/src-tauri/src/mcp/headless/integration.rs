use super::access::{bundled_tool, resources};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const UNAVAILABLE: &str = "无法管理本机集成，请检查 Codex 和 LycheeCut 的安装状态。";

fn codex() -> Result<PathBuf, String> {
    let relative = "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    let mut candidates = vec![Path::new("/Applications").join(relative)];
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("Applications").join(relative));
    }
    candidates.extend([
        PathBuf::from("/Applications/Codex.app/Contents/Resources/codex"),
        PathBuf::from("/opt/homebrew/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
    ]);
    for path in candidates {
        if !path.is_file() {
            continue;
        }
        if Command::new("/usr/bin/codesign")
            .args(["--verify", "-R", &format!("={}", super::access::CODEX)])
            .arg(&path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            return Ok(path);
        }
    }
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub(crate) async fn editing_integration(
    window: tauri::WebviewWindow,
    action: String,
) -> Result<Value, String> {
    if window.label() != "main" || !matches!(action.as_str(), "install" | "status" | "uninstall") {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let root = if cfg!(debug_assertions) {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
        } else {
            resources().map_err(|_| UNAVAILABLE)?
        };
        let command = std::env::current_exe().map_err(|_| UNAVAILABLE)?;
        let mut child = Command::new(bundled_tool("node").map_err(|_| UNAVAILABLE)?);
        child
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .arg(root.join("scripts/editingIntegration.mjs"))
            .arg(&action)
            .arg(command)
            .arg(codex()?)
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        let result = child.output().map_err(|_| UNAVAILABLE)?;
        if !result.status.success() {
            return Err(UNAVAILABLE.to_owned());
        }
        serde_json::from_slice(&result.stdout).map_err(|_| UNAVAILABLE.to_owned())
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}
