//! 一个 stdio 子进程固定一个客户端、一次授权和一个工作区。授权变更后须重新启动连接。
use super::{now, Host, Receipt, Registry, Route, KEY};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    env,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use uuid::Uuid;

pub(super) struct Active {
    file: PathBuf,
    host: Host,
    receipt: Receipt,
}
static ACTIVE: OnceLock<Active> = OnceLock::new();

impl Active {
    pub(super) fn resolve(file: &Path, exe: &Path, token: &str) -> Option<Self> {
        let key = Uuid::parse_str(token).ok()?;
        if key.get_version_num() != 4 || key.to_string() != token {
            return None;
        }
        let digest: [u8; 32] = Sha256::digest(key.as_bytes()).into();
        let (host, receipt) = Registry::load(file)
            .ok()?
            .links
            .into_iter()
            .find(|(_, entry)| entry.digest == digest && Path::new(&entry.command) == exe)?;
        Some(Self {
            file: file.to_owned(),
            host,
            receipt,
        })
    }
    pub(super) fn live(&self) -> bool {
        Registry::load(&self.file)
            .is_ok_and(|registry| registry.links.get(&self.host) == Some(&self.receipt))
    }
}

pub(crate) fn start(identifier: &str) -> Result<Route, &'static str> {
    const ERROR: &str = "此 Agent 未注册或配置已失效，请在荔剪的 Agent 连接中核对。";
    let file = super::registry_directory(identifier, true)
        .map_err(|_| ERROR)?
        .join("agent-connections.json");
    let key = env::var(KEY).map_err(|_| ERROR)?;
    // 此时仅 stdio 启动线程在运行。凭据不继承给媒体处理进程，也不接受旧配置的凭据回退。
    env::remove_var(KEY);
    env::remove_var("LYCHEECUT_MCP_TOKEN");
    let exe = env::current_exe().map_err(|_| ERROR)?;
    let active = Active::resolve(&file, &exe, &key).ok_or(ERROR)?;
    let route = active.receipt.route.clone();
    ACTIVE.set(active).map_err(|_| ERROR)?;
    Ok(route)
}

pub(crate) fn current_route() -> Option<&'static Route> {
    ACTIVE.get().map(|s| &s.receipt.route)
}
pub(crate) fn live() -> bool {
    ACTIVE.get().is_none_or(Active::live)
}

impl Route {
    pub(super) fn allows(&self, name: &str) -> bool {
        match self {
            Self::Pending => false,
            Self::Desktop {
                edit,
                script,
                history,
                import,
                output,
            } => match name {
                "get_connection_status"
                | "get_capabilities"
                | "get_edit_context"
                | "read_timeline"
                | "list_assets"
                | "inspect_asset"
                | "list_edit_workflows" => true,
                "get_operation_receipt" => *history,
                "request_import_media" | "request_local_media_import" => *edit && *import,
                "request_export" | "verify_export" => *edit && *output,
                "read_script" | "find_transcript" | "read_word_timings" | "preview_timeline" => {
                    *edit && *script
                }
                _ => *edit,
            },
            Self::Local { expires, .. } => *expires > now(),
            Self::Account { .. } => true,
        }
    }
}
pub(crate) fn allowed(name: &str) -> bool {
    live() && current_route().is_none_or(|route| route.allows(name))
}

// 同步收窄结构化能力和旧版客户端读取的文本镜像。
pub(crate) fn scope_result(result: &mut Value) {
    let Some(route @ Route::Desktop { .. }) = current_route() else {
        return;
    };
    filter_desktop(route, result);
}

pub(super) fn filter_desktop(route: &Route, result: &mut Value) {
    let Some(data) = result.get_mut("structuredContent") else {
        return;
    };
    if let Some(actions) = data.get_mut("actions").and_then(Value::as_array_mut) {
        actions.retain(|a| a["name"].as_str().is_some_and(|name| route.allows(name)));
    } else if let Some(workflows) = data.get_mut("items").and_then(Value::as_array_mut) {
        if !workflows.iter().any(|v| v.get("actions").is_some()) {
            return;
        }
        workflows.retain(|item| {
            item["actions"].as_array().is_none_or(|actions| {
                actions
                    .iter()
                    .all(|a| a.as_str().is_some_and(|name| route.allows(name)))
            })
        });
    } else {
        return;
    }
    let text = data.to_string();
    result["content"][0]["text"] = Value::String(text);
}
