//! 安装器写入的首次启动设置。文件只保存路径和权限偏好，不保存密钥或工程数据。
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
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

fn decode_settings(bytes: &[u8]) -> Result<String, String> {
    const INVALID: &str = "安装设置文件编码无效。";
    if let Some(data) = bytes.strip_prefix(&[0xff, 0xfe]) {
        if data.len() % 2 != 0 {
            return Err(INVALID.into());
        }
        let units = data
            .chunks_exact(2)
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect::<Vec<_>>();
        return String::from_utf16(&units).map_err(|_| INVALID.into());
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Ok(text.trim_start_matches('\u{feff}').to_owned());
    }
    #[cfg(windows)]
    {
        // 兼容旧 NSIS FileWrite 使用本机代码页写入的非 ASCII 安装路径。
        use windows_sys::Win32::Globalization::{
            MultiByteToWideChar, CP_ACP, MB_ERR_INVALID_CHARS,
        };
        let mut units = vec![0u16; bytes.len()];
        // SAFETY: 输入受 32 KiB 文件上限约束，两个指针在调用期间有效，容量分别按字节和 UTF-16 单元给出。
        let count = unsafe {
            MultiByteToWideChar(
                CP_ACP,
                MB_ERR_INVALID_CHARS,
                bytes.as_ptr(),
                bytes.len() as i32,
                units.as_mut_ptr(),
                units.len() as i32,
            )
        };
        if count > 0 {
            return String::from_utf16(&units[..count as usize]).map_err(|_| INVALID.into());
        }
    }
    Err(INVALID.into())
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
    let base = app
        .path()
        .resource_dir()
        .map_err(|_| "无法定位安装设置目录。")?;
    from_resources(&base)
}

pub(crate) fn from_resources(base: &Path) -> Result<InstallPaths, String> {
    let installed = base.join("resources/install-settings.ini");
    let path = if installed.try_exists().map_err(|_| "无法检查安装设置。")? {
        installed
    } else {
        base.join("install-settings.ini")
    };
    if !path.try_exists().map_err(|_| "无法检查安装设置。")? {
        return Ok(InstallPaths::default());
    }
    let metadata = fs::symlink_metadata(&path).map_err(|_| "无法读取安装设置。")?;
    if !metadata.is_file() {
        return Err("安装设置文件无效。".into());
    }
    if metadata.len() > 32 * 1024 {
        return Err("安装设置文件过大。".into());
    }
    let bytes = fs::read(path).map_err(|_| "无法读取安装设置。")?;
    let lines = decode_settings(&bytes)?
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            Some((key.trim().to_owned(), value.trim().to_owned()))
        })
        .collect::<Vec<_>>();
    let preference = InstallPreferences {
        mcp_enabled: read_value(&lines, "mcp_enabled").as_deref() == Some("1"),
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

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[test]
    fn installer_settings_precede_old_root_file_and_preserve_non_ascii_paths() {
        let root = Fixture(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir_all(root.0.join("resources")).unwrap();
        fs::write(root.0.join("install-settings.ini"), "mcp_enabled=1\n").unwrap();
        assert!(
            from_resources(&root.0)
                .unwrap()
                .preferences
                .unwrap()
                .mcp_enabled
        );
        let location = root.0.join("荔剪配置");
        let text = format!(
            "\u{feff}schema_version=1\r\nconfig_root={}\r\nmcp_enabled=0\r\nmcp_edit=0\r\n",
            location.display()
        );
        let utf16: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        fs::write(root.0.join("resources/install-settings.ini"), utf16).unwrap();
        let value = from_resources(&root.0).unwrap();
        assert_eq!(value.config_root.as_deref(), Some(location.as_path()));
        assert!(!value.preferences.unwrap().mcp_enabled);
    }
}
