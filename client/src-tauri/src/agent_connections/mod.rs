//! 注册只写入用户选择的客户端。授权范围由荔剪的本机记录决定，外部配置不能指定目录或增加权限。
mod config;
mod runtime;
mod skills;
#[cfg(test)]
mod tests;

use crate::{install_settings, storage};
use config::{Entry, Profile};
pub(crate) use runtime::{allowed, current_route, live, scope_result, start};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
};
use tauri::Manager;
use uuid::Uuid;

const SERVICE: &str = "lycheecut";
const KEY: &str = "LYCHEECUT_AGENT_KEY";
const STORAGE_ERROR: &str = "无法核对 Agent 连接记录，请检查本机配置目录。";
const UNAVAILABLE: &str = "无法更新客户端设置，请检查文件权限和配置格式。";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Host {
    Codex,
    Claude,
    Cursor,
    Gemini,
    Vscode,
}
const HOSTS: [Host; 5] = [
    Host::Codex,
    Host::Claude,
    Host::Cursor,
    Host::Gemini,
    Host::Vscode,
];

struct Locations {
    home: PathBuf,
    data: PathBuf,
    code: PathBuf,
    codex: PathBuf,
    claude: PathBuf,
    skills: PathBuf,
    executable: String,
    installed: BTreeSet<Host>,
}

fn registry_directory(identifier: &str, launch: bool) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let binary = env::current_exe().map_err(|_| STORAGE_ERROR)?;
        let settings = install_settings::from_resources(binary.parent().ok_or(STORAGE_ERROR)?)?;
        if launch && settings.preferences.is_some_and(|p| !p.mcp_enabled) {
            return Err(STORAGE_ERROR.into());
        }
        if let Some(dir) = settings.config_root {
            return Ok(dir);
        }
    }
    #[cfg(not(windows))]
    let _ = launch;
    Ok(dirs::data_local_dir()
        .ok_or(STORAGE_ERROR)?
        .join(identifier))
}

impl Locations {
    fn resolve(identifier: &str) -> Result<Self, String> {
        let home = dirs::home_dir().ok_or(STORAGE_ERROR)?;
        let data = registry_directory(identifier, false)?;
        let code = dirs::config_dir().ok_or(STORAGE_ERROR)?.join("Code/User");
        let override_dir = |key: &str, default: PathBuf| -> Result<PathBuf, String> {
            let path = env::var_os(key).map(PathBuf::from).unwrap_or(default);
            if !path.is_absolute() {
                return Err(STORAGE_ERROR.into());
            }
            Ok(path)
        };
        let codex = override_dir("CODEX_HOME", home.join(".codex"))?;
        let claude = match env::var_os("CLAUDE_CONFIG_DIR") {
            Some(_) => override_dir("CLAUDE_CONFIG_DIR", home.clone())?.join(".claude.json"),
            None => home.join(".claude.json"),
        };
        let executable = env::current_exe()
            .map_err(|_| STORAGE_ERROR)?
            .into_os_string()
            .into_string()
            .map_err(|_| STORAGE_ERROR)?;
        let mut installed = BTreeSet::new();
        let path = env::var_os("PATH").unwrap_or_default();
        for (host, bin, app) in [
            (Host::Codex, "codex", "Codex"),
            (Host::Claude, "claude", "Claude Code"),
            (Host::Cursor, "cursor", "Cursor"),
            (Host::Gemini, "gemini", "Gemini CLI"),
            (Host::Vscode, "code", "Visual Studio Code"),
        ] {
            // 只探测是否存在，不执行 PATH 上的第三方程序。
            let found = env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .any(|p| {
                    if cfg!(windows) {
                        ["exe", "cmd"]
                            .iter()
                            .any(|ext| p.join(bin).with_extension(ext).is_file())
                    } else {
                        p.join(bin).is_file()
                    }
                });
            let app_found = if cfg!(target_os = "macos") {
                [home.join("Applications"),PathBuf::from("/Applications")].iter().any(|dir|{
                    dir.join(format!("{app}.app")).is_dir() || host==Host::Codex && dir.join("ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex").is_file()
                })
            } else {
                let folder = if host == Host::Vscode {
                    "Microsoft VS Code"
                } else {
                    app
                };
                home.join("AppData/Local/Programs").join(folder).is_dir()
                    || env::var_os("ProgramFiles")
                        .is_some_and(|p| PathBuf::from(p).join(folder).is_dir())
            };
            if found || app_found || home.join(".local/bin").join(bin).is_file() {
                installed.insert(host);
            }
        }
        let skills = if cfg!(debug_assertions) {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../skills")
                .canonicalize()
                .map_err(|_| STORAGE_ERROR)?
        } else {
            let parent = Path::new(&executable).parent().ok_or(STORAGE_ERROR)?;
            if cfg!(target_os = "macos") {
                parent
                    .parent()
                    .ok_or(STORAGE_ERROR)?
                    .join("Resources/resources/skills")
            } else {
                parent.join("resources/skills")
            }
        };
        Ok(Self {
            home,
            data,
            code,
            codex,
            claude,
            skills,
            executable,
            installed,
        })
    }

    fn path(&self, host: Host) -> PathBuf {
        match host {
            Host::Codex => self.codex.join("config.toml"),
            Host::Claude => self.claude.clone(),
            Host::Cursor => self.home.join(".cursor/mcp.json"),
            Host::Gemini => self.home.join(".gemini/settings.json"),
            Host::Vscode => self.code.join("mcp.json"),
        }
    }
    fn found(&self, host: Host) -> bool {
        let path = self.path(host);
        self.installed.contains(&host)
            || path.exists()
            || match host {
                Host::Claude => self.home.join(".claude").is_dir(),
                _ => path.parent().is_some_and(Path::is_dir),
            }
    }
    fn file(&self) -> PathBuf {
        self.data.join("agent-connections.json")
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Route {
    Pending,
    Desktop {
        edit: bool,
        script: bool,
        history: bool,
        import: bool,
        output: bool,
    },
    Account {
        generation: Uuid,
    },
    Local {
        workspace: Uuid,
        generation: Uuid,
        expires: i64,
        permissions: Vec<String>,
    },
}

#[derive(Deserialize, Debug)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Scope {
    Desktop {
        edit: bool,
        script: bool,
        history: bool,
        import: bool,
        output: bool,
    },
    Account {
        #[serde(rename = "workspaceId")]
        workspace_id: String,
        generation: Uuid,
    },
    Local {
        edit: bool,
        import: bool,
        processing: bool,
        script: bool,
        preview: bool,
        output: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Startup,
    Scan,
    Automatic {
        enabled: bool,
    },
    Connect {
        clients: Vec<Host>,
        scope: Scope,
        automatic: bool,
        skills: bool,
    },
    Disconnect {
        clients: Vec<Host>,
    },
    DisconnectAll,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Receipt {
    command: String,
    digest: [u8; 32],
    route: Route,
}
impl Receipt {
    fn new(entry: &Entry, route: Route) -> Self {
        Self {
            command: entry.command.clone(),
            digest: Sha256::digest(entry.key.as_bytes()).into(),
            route,
        }
    }
    fn owns(&self, entry: &Entry) -> bool {
        self.command == entry.command
            && self.digest == <[u8; 32]>::from(Sha256::digest(entry.key.as_bytes()))
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    automatic: Option<bool>,
    links: BTreeMap<Host, Receipt>,
    excluded: BTreeSet<Host>,
    local: BTreeMap<Host, Uuid>,
    skills: BTreeMap<String, String>,
}
impl Registry {
    fn load(file: &Path) -> Result<Self, String> {
        let Some(source) = config::read(file).map_err(|_| STORAGE_ERROR)? else {
            return Ok(Self::default());
        };
        serde_json::from_str(&source).map_err(|_| STORAGE_ERROR.into())
    }
    fn save(&self, loc: &Locations) -> Result<(), String> {
        let file = loc.file();
        let old = config::read(&file).map_err(|_| STORAGE_ERROR)?;
        let new = serde_json::to_string_pretty(self).map_err(|_| STORAGE_ERROR)?;
        if old.as_ref() != Some(&new) {
            config::replace(&file, old.as_deref(), &new).map_err(|_| STORAGE_ERROR)?;
        }
        Ok(())
    }
    fn inspect(&self, loc: &Locations, host: Host) -> Result<Profile, &'static str> {
        if !loc.found(host) && !self.links.contains_key(&host) {
            return Err("missing");
        }
        let profile = Profile::load(host, loc.path(host)).map_err(|_| "invalid")?;
        if profile.conflict
            || profile.entry.as_ref().is_some_and(|entry| {
                !self
                    .links
                    .get(&host)
                    .is_some_and(|record| record.owns(entry))
            })
        {
            return Err("conflict");
        }
        Ok(profile)
    }
    fn register(&mut self, loc: &Locations, host: Host, route: Route) -> Result<(), &'static str> {
        let profile = self.inspect(loc, host)?;
        if let (Some(old), Some(record)) = (&profile.entry, self.links.get(&host)) {
            if old.command == loc.executable && record.route == route {
                return Ok(());
            }
        }
        let entry = Entry {
            command: loc.executable.clone(),
            key: Uuid::new_v4(),
        };
        profile.write(Some(&entry)).map_err(|_| "invalid")?;
        let readback = Profile::load(host, loc.path(host)).map_err(|_| "invalid")?;
        if readback.entry.as_ref() != Some(&entry) || readback.conflict {
            return Err("conflict");
        }
        if let Route::Local { workspace, .. } = route {
            self.local.insert(host, workspace);
        }
        self.links.insert(host, Receipt::new(&entry, route));
        self.excluded.remove(&host);
        self.save(loc).map_err(|_| "invalid")
    }

    fn disconnect(&mut self, loc: &Locations, host: Host) -> Result<(), String> {
        let profile = self.inspect(loc, host);
        // 即使外部文件只读、已损坏或用户改过配置，也先撤掉原凭据。
        let old = self.links.remove(&host);
        self.excluded.insert(host);
        self.save(loc)?;
        if let (Some(_), Ok(profile)) = (old, profile) {
            if profile.entry.is_some() {
                profile.write(None).map_err(|_| UNAVAILABLE)?;
            }
        }
        Ok(())
    }

    fn maintain(&mut self, loc: &Locations) -> Result<(), String> {
        for host in HOSTS {
            if self.excluded.contains(&host) {
                continue;
            }
            let Ok(profile) = self.inspect(loc, host) else {
                continue;
            };
            match (self.links.get(&host), profile.entry) {
                (Some(_), None) => {
                    self.links.remove(&host);
                    self.excluded.insert(host);
                    self.save(loc)?;
                }
                (Some(record), Some(entry)) if entry.command != loc.executable => {
                    if Path::new(&entry.command).exists() {
                        continue;
                    }
                    let route = record.route.clone();
                    self.register(loc, host, route).map_err(|_| UNAVAILABLE)?;
                }
                (None, None) if self.automatic == Some(true) => {
                    self.register(loc, host, Route::Pending)
                        .map_err(|_| UNAVAILABLE)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
    fn status(&self, loc: &Locations, enabled: bool) -> Value {
        let clients = HOSTS.map(|host| {
            let record = self.links.get(&host);
            let mut row = json!({"id":host,"managed":record.is_some()});
            if let Some(local) = self.local.get(&host) {
                row["localRoot"] = json!(loc.data.join("local-mcp").join(local.to_string()));
            }
            let state = match self.inspect(loc, host) {
                Err(reason) => reason,
                Ok(profile) if profile.entry.is_none() => "available",
                Ok(_) => {
                    let record = record.expect("managed entry");
                    row["scope"] = json!(&record.route);
                    match &record.route {
                        Route::Pending => "registered",
                        _ if record.command != loc.executable => "conflict",
                        Route::Local { expires, .. } if *expires <= now() => "expired",
                        _ => "connected",
                    }
                }
            };
            row["state"] = json!(state);
            row
        });
        json!({"clients":clients,"enabled":enabled,"automatic":self.automatic,"skills":skills::status(loc,self)})
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|t| t.as_secs() as i64)
        .unwrap_or(i64::MAX)
}

fn setup_route(
    app: &tauri::AppHandle,
    loc: &Locations,
    registry: &Registry,
    host: Host,
    scope: &Scope,
    prefs: &install_settings::InstallPreferences,
) -> Result<Route, String> {
    #[cfg(not(target_os = "macos"))]
    let _ = (app, loc, registry, host);
    match scope {
        Scope::Desktop {
            edit,
            script,
            history,
            import,
            output,
        } => {
            if *edit && !prefs.mcp_edit
                || *script && (!*edit || !prefs.mcp_script)
                || *history && !prefs.mcp_history
                || (*import || *output) && !*edit
            {
                return Err("所选权限超出安装时的允许范围。".into());
            }
            Ok(Route::Desktop {
                edit: *edit,
                script: *script,
                history: *history,
                import: *import,
                output: *output,
            })
        }
        #[cfg(target_os = "macos")]
        Scope::Account {
            workspace_id,
            generation,
        } => {
            crate::mcp::headless::confirm_account(app, workspace_id, *generation)?;
            Ok(Route::Account {
                generation: *generation,
            })
        }
        #[cfg(target_os = "macos")]
        Scope::Local {
            edit,
            import,
            processing,
            script,
            preview,
            output,
        } => {
            let mut flags = Vec::new();
            for (selected, flag) in [
                (edit, "--edit"),
                (import, "--import"),
                (processing, "--processing"),
                (script, "--script"),
                (preview, "--preview"),
                (output, "--export"),
            ] {
                if *selected {
                    flags.push(flag.to_owned());
                }
            }
            crate::mcp::headless::local::connect(
                &loc.data,
                registry.local.get(&host).copied(),
                &flags,
            )
        }
        #[cfg(not(target_os = "macos"))]
        _ => Err("此平台仅支持桌面工程。".into()),
    }
}

fn execute(app: &tauri::AppHandle, request: Request) -> Result<Value, String> {
    let loc = Locations::resolve(&app.config().identifier)?;
    let prefs = install_settings::get_install_preferences(app.clone())?;
    let enabled = prefs.mcp_enabled;
    let _lease = if matches!(request, Request::Scan) {
        None
    } else {
        fs::create_dir_all(&loc.data).map_err(|_| STORAGE_ERROR)?;
        Some(storage::file_lease(
            &loc.data.join(".agent-connections.lock"),
            false,
        )?)
    };
    let mut registry = Registry::load(&loc.file())?;
    match request {
        Request::Scan => {}
        Request::Startup if enabled => {
            registry.maintain(&loc)?;
            if !registry.skills.is_empty() {
                skills::install(&loc, &mut registry, true)?;
            }
        }
        Request::Startup => {
            if !registry.links.is_empty() {
                for entry in registry.links.values_mut() {
                    entry.route = Route::Pending;
                }
                registry.save(&loc)?;
            }
        }
        Request::Disconnect { clients } => {
            for host in clients {
                registry.disconnect(&loc, host)?;
            }
        }
        Request::DisconnectAll => registry.disconnect_all(&loc)?,
        Request::Automatic { enabled: auto } if !auto || enabled => {
            registry.automatic = Some(auto);
            registry.save(&loc)?;
            if auto {
                registry.maintain(&loc)?;
            }
        }
        Request::Connect {
            clients,
            scope,
            automatic,
            skills,
        } if enabled => {
            let unique = clients.iter().copied().collect::<BTreeSet<_>>();
            if clients.is_empty() || unique.len() != clients.len() {
                return Err("请选择要连接的客户端。".into());
            }
            let mut failures = 0;
            for host in clients {
                if registry.inspect(&loc, host).is_err() {
                    failures += 1;
                    continue;
                }
                let route = setup_route(app, &loc, &registry, host, &scope, &prefs)?;
                if registry.register(&loc, host, route).is_err() {
                    failures += 1;
                }
            }
            registry.automatic = Some(automatic);
            registry.save(&loc)?;
            if skills && !registry.links.is_empty() {
                skills::install(&loc, &mut registry, false)?;
            }
            if failures > 0 {
                return Err("部分客户端未能连接。请刷新并核对配置，已连接的客户端会保留。".into());
            }
        }
        _ => return Err("安装设置未启用 MCP。".into()),
    }
    let mut response = registry.status(&loc, enabled);
    response["preferences"] = json!(prefs);
    Ok(response)
}

impl Registry {
    fn disconnect_all(&mut self, loc: &Locations) -> Result<(), String> {
        self.automatic = Some(false);
        self.save(loc)?;
        let mut failed = false;
        for host in self.links.keys().copied().collect::<Vec<_>>() {
            if self.disconnect(loc, host).is_err() {
                failed = true;
            }
        }
        skills::remove(loc, self)?;
        if failed {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }
}

pub(crate) fn uninstall(identifier: &str) -> Result<(), String> {
    let loc = Locations::resolve(identifier)?;
    if !loc.file().exists() {
        return Ok(());
    }
    let _lease = storage::file_lease(&loc.data.join(".agent-connections.lock"), false)?;
    Registry::load(&loc.file())?.disconnect_all(&loc)
}

#[tauri::command]
pub(crate) async fn agent_connections(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("请在主窗口管理 Agent 连接。".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || execute(&app, request))
        .await
        .map_err(|_| "无法检查本机 Agent，请重试。".to_owned())?
}
