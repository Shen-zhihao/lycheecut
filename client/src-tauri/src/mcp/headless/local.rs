//! 离线工作区由本机用户单独创建。只允许系统当前用户的固定目录，不能从 MCP 请求指定根目录。
use super::access::{Grant, TOKEN_ENV};
use crate::{
    local_media::grant::{ObjectId, PinnedObject},
    storage,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    io::{self, IsTerminal, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
};
use uuid::Uuid;
const BAD: &str = "grant_invalid";
const GONE: &str = "workspace_unavailable";
const CHANGED: &str = "workspace_changed";
const HELP: &str = "用法：lycheecut --mcp-local grant new|工作区编号 [--agent] [--edit] [--import] [--processing] [--script] [--preview] [--export]，或 lycheecut --mcp-local revoke 工作区编号";
const SCOPE: &str = "本机工作区不可用，请核对用户、目录和权限。";
const TTL: i64 = 8 * 3600;
pub(crate) fn id(raw: &str) -> Result<Uuid, &'static str> {
    Uuid::parse_str(raw)
        .ok()
        .filter(|id| !id.is_nil() && id.to_string() == raw)
        .ok_or(HELP)
}
pub(super) fn directory(base: &Path, key: Uuid) -> PathBuf {
    base.join("local-mcp").join(key.to_string())
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: Uuid,
    expires: i64,
    identity: ObjectId,
    root: ObjectId,
    grant: Grant,
}

fn private(dir: &Path) -> Result<ObjectId, &'static str> {
    let metadata = fs::symlink_metadata(dir).map_err(|_| GONE)?;
    // SAFETY: geteuid 只读取当前进程身份。
    if !metadata.is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err(GONE);
    }
    Ok(PinnedObject::pin(dir, true)
        .map_err(|_| GONE)?
        .identity()
        .clone())
}

fn folder(dir: &Path, name: &str) -> Result<PinnedObject, &'static str> {
    PinnedObject::pin(&dir.join(name), true).map_err(|_| CHANGED)
}

pub(super) fn load(dir: &Path, key: Uuid) -> Result<(Grant, storage::StorageConfig), &'static str> {
    let identity = private(dir)?;
    let path = dir.join("authorization.json");
    let file = crate::local_media::grant::open_storage_file(&path).map_err(|_| "grant_missing")?;
    let stat = file.metadata().map_err(|_| BAD)?;
    if !stat.is_file() || stat.len() > 16384 {
        return Err(BAD);
    }
    let record: Record = serde_json::from_reader(file).map_err(|_| BAD)?;
    let now = chrono::Utc::now().timestamp();
    if record.expires <= now {
        return Err("grant_missing");
    }
    if record.expires > now + TTL
        || record.id != key
        || identity != record.identity
        || record.grant.generation.is_nil()
    {
        return Err(BAD);
    }
    if folder(dir, "workspace")?.identity() != &record.root {
        return Err(CHANGED);
    }
    let config = storage::StorageConfig::local_workspace(&dir.join("workspace"), false)
        .map_err(|_| CHANGED)?;
    let grant = record.grant;
    if !grant.matches(&format!("local:{key}"), &config)
        || grant.desktop
        || (!grant.edit && (grant.processing || grant.source.is_some()))
        || (!grant.processing && (grant.script || grant.preview || grant.output.is_some()))
    {
        return Err(BAD);
    }
    let mut actual = grant.clone();
    if grant.source.is_some() {
        actual.set_source(Some(&folder(dir, "input")?));
    }
    if grant.output.is_some() {
        actual.set_output(Some(&folder(dir, "output")?));
    }
    if grant != actual {
        return Err(CHANGED);
    }
    Ok((grant, config))
}

fn flags(args: &[String]) -> Result<(), &'static str> {
    let mut seen = std::collections::HashSet::new();
    for flag in args {
        if !matches!(
            flag.as_str(),
            "--agent"
                | "--edit"
                | "--import"
                | "--processing"
                | "--script"
                | "--preview"
                | "--export"
        ) || !seen.insert(flag.as_str())
        {
            return Err(HELP);
        }
    }
    if (seen.contains("--import") || seen.contains("--processing")) && !seen.contains("--edit") {
        return Err("导入或处理需同时指定 --edit。");
    }
    if seen
        .iter()
        .any(|f| matches!(*f, "--preview" | "--script" | "--export"))
        && !seen.contains("--processing")
    {
        return Err("正文、预览或导出需同时指定 --processing。");
    }
    Ok(())
}

fn authorize(
    dir: &Path,
    key: Uuid,
    new: bool,
    args: &[String],
) -> Result<(i64, Option<Uuid>), String> {
    write_grant(dir, key, new, args, false)
}

fn write_grant(
    dir: &Path,
    key: Uuid,
    new: bool,
    args: &[String],
    registered_only: bool,
) -> Result<(i64, Option<Uuid>), String> {
    flags(args)?;
    if new {
        let parent = dir.parent().ok_or(SCOPE)?;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)
            .map_err(|_| SCOPE)?;
        private(parent).map_err(|_| SCOPE)?;
        fs::DirBuilder::new()
            .mode(0o700)
            .create(dir)
            .map_err(|_| SCOPE)?;
        for sub in ["input", "output"] {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(dir.join(sub))
                .map_err(|_| SCOPE)?;
        }
    }
    let identity = private(dir).map_err(|_| SCOPE)?;
    let _lease = storage::file_lease(&dir.join(".workspace-operation.lock"), false)?;
    let config = storage::StorageConfig::local_workspace(&dir.join("workspace"), new)?;
    let root = folder(dir, "workspace")
        .map_err(|_| SCOPE)?
        .identity()
        .clone();
    let mut grant = Grant::new(&format!("local:{key}"), &config);
    grant.registered_only = registered_only;
    let mut agent_token = None;
    for flag in args {
        match flag.as_str() {
            "--agent" => agent_token = Some(grant.issue_agent()),
            "--edit" => grant.edit = true,
            "--processing" => grant.processing = true,
            "--script" => grant.script = true,
            "--preview" => grant.preview = true,
            "--import" => grant.set_source(Some(&folder(dir, "input").map_err(|_| SCOPE)?)),
            "--export" => grant.set_output(Some(&folder(dir, "output").map_err(|_| SCOPE)?)),
            _ => return Err(HELP.into()),
        }
    }
    let expires = chrono::Utc::now().timestamp() + TTL;
    let record = Record {
        id: key,
        identity,
        root,
        expires,
        grant,
    };
    storage::atomic_write(
        &dir.join("authorization.json"),
        &serde_json::to_vec_pretty(&record).map_err(|_| SCOPE)?,
    )?;
    Ok((expires, agent_token))
}

pub(crate) fn connect(
    base: &Path,
    previous: Option<Uuid>,
    flags: &[String],
) -> Result<crate::agent_connections::Route, String> {
    let workspace = previous.unwrap_or_else(Uuid::new_v4);
    let dir = directory(base, workspace);
    let (expires, _) = write_grant(&dir, workspace, previous.is_none(), flags, true)?;
    let (grant, _) = load(&dir, workspace).map_err(|_| SCOPE)?;
    Ok(crate::agent_connections::Route::Local {
        workspace,
        generation: grant.generation,
        expires,
        permissions: flags.to_owned(),
    })
}

fn revoke(dir: &Path) -> Result<(), String> {
    private(dir).map_err(|_| SCOPE)?;
    let path = dir.join("authorization.json");
    let result = match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("未能撤销本机工作区授权。".into()),
    };
    if result.is_ok() {
        if let Ok(config) = storage::StorageConfig::local_workspace(&dir.join("workspace"), false) {
            super::media::cleanup_stale(&config);
        }
    }
    result
}

pub(crate) fn command(identifier: &str) -> Result<(), String> {
    let args = std::env::args_os()
        .skip(2)
        .map(|arg| arg.into_string().map_err(|_| HELP))
        .collect::<Result<Vec<_>, _>>()?;
    let [action, raw, options @ ..] = args.as_slice() else {
        return Err(HELP.into());
    };
    let new = action == "grant" && raw == "new";
    let key = if new { Uuid::new_v4() } else { id(raw)? };
    let base = dirs::data_local_dir().ok_or(SCOPE)?.join(identifier);
    let dir = directory(&base, key);
    if action == "revoke" && options.is_empty() {
        revoke(&dir)?;
        println!("{}", json!({"workspaceId":key,"revoked":true}));
        return Ok(());
    }
    if action != "grant" {
        return Err(HELP.into());
    }
    flags(options)?;
    if !io::stdin().is_terminal() {
        return Err("请在本机终端确认本次授权。".into());
    }
    let mut stderr = io::stderr().lock();
    let host = if options.iter().any(|arg| arg == "--agent") {
        "允许持有本次连接凭据的本机 Agent 及官方签名 Codex。请勿公开终端输出。"
    } else {
        "仅允许官方签名 Codex。"
    };
    writeln!(stderr,"{host}工作区 {}，有效期 8 小时。仅开放工程清单及以下选项：{}。重新授权会使旧凭据失效。输入 GRANT 确认，其他输入取消。",dir.display(),options.join(" ")).map_err(|_|SCOPE)?;
    let mut response = String::new();
    io::stdin().read_line(&mut response).map_err(|_| SCOPE)?;
    if response.trim() != "GRANT" {
        return Err("已取消，未改变授权。".into());
    }
    let command = std::env::current_exe().map_err(|_| SCOPE)?;
    let (expires, agent_token) = authorize(&dir, key, new, options)?;
    let mut server = json!({"command": command, "args": ["--stdio", "--headless", "--local", key]});
    if let Some(token) = agent_token {
        server["env"] = json!({(TOKEN_ENV): token});
    }
    println!(
        "{}",
        json!({"workspaceId":key,"expiresAt":expires,"root":dir,"mcpServers":{"lycheecut-headless":server}})
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Sandbox(PathBuf);
    impl Drop for Sandbox {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn init() -> (Sandbox, Uuid, PathBuf) {
        let temp = Sandbox(
            std::env::temp_dir()
                .canonicalize()
                .unwrap()
                .join(Uuid::new_v4().to_string()),
        );
        let id = Uuid::new_v4();
        let dir = directory(&temp.0, id);
        authorize(&dir, id, true, &[]).unwrap();
        (temp, id, dir)
    }
    #[test]
    fn explicit_agent_scope_only_works_for_its_grant() {
        assert!(flags(&["--agent".into()]).is_ok());
        assert!(flags(&["--agent".into(), "--agent".into()]).is_err());
        assert!(flags(&["--agent".into(), "--export".into()]).is_err());
    }

    #[test]
    fn agent_can_list_only_its_approved_workspace_until_rotation_or_revoke() {
        use super::super::{access::Client, Session};
        let (base, id, dir) = init();
        let session = |key: Uuid, token: &str| Session {
            local_id: Some(key),
            client: Client::from_token(Some(std::ffi::OsStr::new(token))),
            ..Session::new(base.0.to_str().unwrap())
        };
        let missing = Uuid::new_v4().to_string();
        assert!(session(id, &missing)
            .run("list_projects", &json!({}))
            .is_err());
        let flags = ["--agent".to_owned()];
        let (_, token) = authorize(&dir, id, false, &flags).unwrap();
        let secret = token.unwrap().to_string();
        assert!(!fs::read_to_string(dir.join("authorization.json"))
            .unwrap()
            .contains(&secret));
        for invalid in ["", "codex", &missing, &id.to_string()] {
            let mut client = session(id, invalid);
            let (status, _) = client.call("get_connection_status", &json!({}));
            assert_eq!(status["structuredContent"]["reason"], "untrusted_host");
            assert!(client.run("list_projects", &json!({})).is_err());
        }
        let other = Uuid::new_v4();
        authorize(&directory(&base.0, other), other, true, &flags).unwrap();
        assert!(session(other, &secret)
            .run("list_projects", &json!({}))
            .is_err());
        let mut client = session(id, &secret);
        let (status, check) = client.call("get_connection_status", &json!({}));
        assert_eq!(status["structuredContent"]["status"], "approved");
        let (items, _) = client.run("list_projects", &json!({})).unwrap();
        assert_eq!(items["items"], json!([]));
        let create = json!({"action":"create","name":"Demo","operationId":Uuid::new_v4()});
        assert!(client.run("request_project_action", &create).is_err());
        let (_, new_token) =
            authorize(&dir, id, false, &["--agent".into(), "--edit".into()]).unwrap();
        assert!(!check.unwrap()());
        assert!(client.run("list_projects", &json!({})).is_err());
        let mut renewed = session(id, &new_token.unwrap().to_string());
        let (_, guard) = renewed.run("list_projects", &json!({})).unwrap();
        assert!(guard.grant.edit && !guard.grant.processing);
        revoke(&dir).unwrap();
        assert!(guard.check().is_err());
        assert!(renewed.run("list_projects", &json!({})).is_err());
    }

    #[test]
    fn least_privilege_expiry_and_revocation_leave_saved_files_intact() {
        let (_root, key, dir) = init();
        let (a, config) = load(&dir, key).unwrap();
        assert!(!a.edit && !a.desktop && a.source.is_none() && a.output.is_none());
        assert!(!dir.parent().unwrap().join("workspace.json").exists());
        let path = Path::new(&config.active_root)
            .join("projects")
            .join("saved");
        fs::write(&path, "unchanged").unwrap();
        let flags = [
            "--edit",
            "--import",
            "--processing",
            "--script",
            "--preview",
            "--export",
        ]
        .map(String::from);
        authorize(&dir, key, false, &flags).unwrap();
        let (b, _) = load(&dir, key).unwrap();
        assert!(b.edit && b.processing && b.preview && b.script && !b.desktop);
        assert_eq!(b.directories()["source"]["path"], json!(dir.join("input")));
        assert_eq!(b.directories()["output"]["path"], json!(dir.join("output")));
        assert_ne!(a.generation, b.generation);
        let file = dir.join("authorization.json");
        let mut record: Record = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        record.expires = chrono::Utc::now().timestamp() - 1;
        storage::atomic_write(&file, &serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(matches!(load(&dir, key), Err("grant_missing")));
        revoke(&dir).unwrap();
        assert!(matches!(load(&dir, key), Err("grant_missing")));
        assert_eq!(fs::read_to_string(path).unwrap(), "unchanged");
    }
    #[test]
    fn cannot_confuse_id_scope_or_replace_an_input_folder() {
        let (_root, key, dir) = init();
        assert!(id("../project").is_err() && id(&Uuid::nil().to_string()).is_err());
        for options in [
            vec!["--export"],
            vec!["--edit", "--script"],
            vec!["--desktop"],
            vec!["--edit", "--edit"],
        ] {
            assert!(authorize(
                &dir,
                key,
                false,
                &options.into_iter().map(String::from).collect::<Vec<_>>()
            )
            .is_err());
        }
        assert!(load(&dir, Uuid::new_v4()).is_err());
        authorize(&dir, key, false, &["--edit".into(), "--import".into()]).unwrap();
        fs::rename(dir.join("input"), dir.join("old")).unwrap();
        symlink(dir.join("old"), dir.join("input")).unwrap();
        assert!(matches!(load(&dir, key), Err(CHANGED)));
        fs::remove_file(dir.join("input")).unwrap();
        fs::create_dir(dir.join("input")).unwrap();
        assert!(matches!(load(&dir, key), Err(CHANGED)));
    }
}
