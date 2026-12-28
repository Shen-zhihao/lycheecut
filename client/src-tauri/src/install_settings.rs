//! 安装器写入的首次启动设置。文件只保存路径和权限偏好，不保存密钥或工程数据。
use serde::Serialize;
use std::{fs, path::PathBuf};
use tauri::Manager;

#[derive(Clone, Serialize)]
pub struct InstallPreferences {
    pub mcp_enabled: bool,
    pub mcp_edit: bool,
    pub mcp_script: bool,
    pub mcp_history: bool,
}

#[derive(Clone, Default)]
pub struct InstallPaths {
    pub config_root: Option<PathBuf>,
    pub workspace_root: Option<PathBuf>,
    pub cache_root: Option<PathBuf>,
    pub preferences: Option<InstallPreferences>,
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .resource_dir()
        .map_err(|_| "无法定位安装设置目录。")?
        .join("install-settings.ini"))
}

fn read_value(lines: &[(String, String)], key: &str) -> Option<String> {
    lines
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn read_path(lines: &[(String, String)], key: &str) -> Result<Option<PathBuf>, String> {
    let Some(value) = read_value(lines, key) else {
        return Ok(None);
    };
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err("安装设置中的目录路径无效。".into());
    }
    Ok(Some(path))
}

pub fn load(app: &tauri::AppHandle) -> Result<InstallPaths, String> {
    let path = settings_path(app)?;
    if !path.is_file() {
        return Ok(InstallPaths::default());
    }
    let metadata = fs::metadata(&path).map_err(|_| "无法读取安装设置。")?;
    if metadata.len() > 32 * 1024 {
        return Err("安装设置文件过大。".into());
    }
    let lines = fs::read_to_string(path)
        .map_err(|_| "无法读取安装设置。")?
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            Some((key.trim().to_owned(), value.trim().to_owned()))
        })
        .collect::<Vec<_>>();
    let preference = InstallPreferences {
        mcp_enabled: read_value(&lines, "mcp_enabled").as_deref() != Some("0"),
        mcp_edit: read_value(&lines, "mcp_edit").as_deref() == Some("1"),
        mcp_script: read_value(&lines, "mcp_script").as_deref() == Some("1"),
        mcp_history: read_value(&lines, "mcp_history").as_deref() == Some("1"),
    };
    Ok(InstallPaths {
        config_root: read_path(&lines, "config_root")?,
        workspace_root: read_path(&lines, "workspace_root")?,
        cache_root: read_path(&lines, "cache_root")?,
        preferences: Some(preference),
    })
}

#[tauri::command]
pub fn get_install_preferences(app: tauri::AppHandle) -> Result<InstallPreferences, String> {
    Ok(load(&app)?.preferences.unwrap_or(InstallPreferences {
        mcp_enabled: true,
        mcp_edit: true,
        mcp_script: true,
        mcp_history: true,
    }))
}
