//! 每个工作区只能使用当前账号服务确认过的个人身份。离线编辑有单独的本机空间。
use crate::{lock_error, runtime_paths, storage::StorageState, AppState};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use tauri::Manager;

#[derive(Default)]
pub struct WorkspaceAccount {
    pub id: String,
    pub owner: String,
    base: String,
    user_id: Option<String>,
    token_hash: Option<[u8; 32]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSession {
    id: String,
    owner: String,
    user_id: Option<String>,
}

fn canonical_base(base: &str) -> Result<String, String> {
    let url = tauri::Url::parse(base).map_err(|_| "服务地址无效。")?;
    if base.len() > 512
        || !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("服务地址无效。".into());
    }
    let root = url.as_str().trim_end_matches('/');
    Ok(root.strip_suffix("/api/v1").unwrap_or(root).to_owned())
}

impl WorkspaceAccount {
    #[cfg(target_os = "macos")]
    pub(crate) fn require_signed_in(&self) -> Result<(), String> {
        if self.user_id.is_none() || self.token_hash.is_none() {
            return Err("请先登录再使用本机拼接。".into());
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn from_saved(
        node: &Path,
        session: &crate::session::LoginSession,
    ) -> Result<Self, String> {
        let base = canonical_base(&session.base)?;
        let user = current_user(node, &base, &session.token)?;
        Ok(Self::new(base, Some(user), Some(&session.token)))
    }

    fn new(base: String, user_id: Option<String>, token: Option<&str>) -> Self {
        // 已保存工程的 owner_scope 依赖此命名空间，产品改名不能改变归属。
        const OWNER_NAMESPACE: &str = "cutcraft-editor";
        let identity = serde_json::json!([base, OWNER_NAMESPACE, OWNER_NAMESPACE, user_id]);
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            owner: format!("{:x}", Sha256::digest(identity.to_string().as_bytes())),
            base,
            user_id,
            token_hash: token.map(|t| Sha256::digest(t.as_bytes()).into()),
        }
    }

    pub fn require_session(&self, id: &str) -> Result<(), String> {
        if id.is_empty() || self.id != id {
            return Err("工作区已切换，请重新打开工程。".into());
        }
        Ok(())
    }

    pub fn require_login(&self, base: &str, token: &str) -> Result<(), String> {
        if self.user_id.is_none()
            || self.base != canonical_base(base)?
            || self.token_hash != Some(Sha256::digest(token.as_bytes()).into())
        {
            return Err("本机工作区与当前登录不一致，请重新登录。".into());
        }
        Ok(())
    }

    // 保留已有成片索引使用的 base|user 格式，只允许本次登录的归属。
    pub fn require_output(&self, scope: &str) -> Result<(), String> {
        let valid = match &self.user_id {
            Some(user) => scope.rsplit_once('|').is_some_and(|(base, id)| {
                id == user && canonical_base(base).is_ok_and(|value| value == self.base)
            }),
            None => scope == "anonymous" && !self.id.is_empty(),
        };
        if !valid {
            return Err("这份本地成片不属于当前账户。".into());
        }
        Ok(())
    }
}

// 沿用已校验的内置 Node 和标准输入传递登录信息，不接受前端提供的用户编号。
fn current_user(node: &Path, base: &str, token: &str) -> Result<String, String> {
    const UNAVAILABLE: &str = "无法核实本机工作区的登录账号，请检查连接后重试。";
    if token.is_empty() || token.len() > 1024 || token.chars().any(char::is_whitespace) {
        return Err(UNAVAILABLE.into());
    }
    let mut cmd = Command::new(node);
    cmd.env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .args([
            "--input-type=module",
            "-e",
            include_str!("workspace_account.mjs"),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().map_err(|_| UNAVAILABLE)?;
    let input = serde_json::json!({"base":base,"token":token});
    let sent = child
        .stdin
        .take()
        .ok_or(UNAVAILABLE)?
        .write_all(input.to_string().as_bytes());
    let output = child.wait_with_output().map_err(|_| UNAVAILABLE)?;
    if sent.is_err() || !output.status.success() {
        return Err(UNAVAILABLE.into());
    }
    let user: String = serde_json::from_slice(&output.stdout).map_err(|_| UNAVAILABLE)?;
    if user.trim().is_empty() || user.len() > 200 || user.chars().any(char::is_control) {
        return Err(UNAVAILABLE.into());
    }
    Ok(user)
}

#[tauri::command]
pub async fn activate_workspace(
    app: tauri::AppHandle,
    base: String,
    token: Option<String>,
) -> Result<WorkspaceSession, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = canonical_base(&base)?;
        let user_id = match token.as_deref() {
            Some(value) => Some(current_user(&runtime_paths(&app)?.node, &base, value)?),
            None => None,
        };
        let next = WorkspaceAccount::new(base, user_id, token.as_deref());
        let state = app.state::<StorageState>();
        let mut current = state.gate.lock().map_err(lock_error)?;
        let media = app.state::<AppState>();
        if app.state::<crate::export_queue::Queue>().busy() {
            return Err("请先完成或取消后台导出队列，再切换工作区。".into());
        }
        if media.task.lock().map_err(lock_error)?.is_some() {
            return Err("请先停止本机预览或等待导出结束。".to_string());
        }
        #[cfg(target_os = "macos")]
        if !current.id.is_empty() && current.owner != next.owner {
            crate::mcp::headless::revoke()?;
            crate::mcp::headless::episode_join::revoke()?;
        }
        state.media_ids.lock().map_err(lock_error)?.clear();
        state.selected_root.lock().map_err(lock_error)?.take();
        crate::local_media::invalidate(&app);
        media.inputs.lock().map_err(lock_error)?.clear();
        media.outputs.lock().map_err(lock_error)?.clear();
        media.completed.lock().map_err(lock_error)?.clear();
        #[cfg(target_os = "macos")]
        app.state::<crate::mcp::Connections>().revoke(None);
        #[cfg(target_os = "windows")]
        crate::mcp_windows::disconnect_editor();
        *current = next;
        Ok(WorkspaceSession {
            id: current.id.clone(),
            owner: current.owner.clone(),
            user_id: current.user_id.clone(),
        })
    })
    .await
    .map_err(|_| "工作区切换失败。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_identity_comes_from_authenticated_service() {
        use std::{io::Read, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/service", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut bytes = [0u8; 4096];
            let size = stream.read(&mut bytes).unwrap();
            let request = String::from_utf8_lossy(&bytes[..size]);
            assert!(request.starts_with("GET /service/api/v1/auth/me "));
            assert!(request
                .to_ascii_lowercase()
                .contains("authorization: bearer fixture"));
            let body = r#"{"user":{"id":"alice"}}"#;
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
        });
        assert_eq!(
            current_user(Path::new("node"), &base, "fixture").unwrap(),
            "alice"
        );
        server.join().unwrap();
    }

    #[test]
    fn account_matches_environment_but_not_replayed_session() {
        let base = canonical_base("https://EXAMPLE.test/service/api/v1/").unwrap();
        let account = |base: &str, user: &str, token: &str| {
            WorkspaceAccount::new(base.to_owned(), Some(user.into()), Some(token))
        };
        let alice = account(&base, "alice", "first");
        let next = account("https://example.test/service", "alice", "second");
        assert_eq!(alice.owner, next.owner);
        assert_ne!(alice.owner, account(&base, "bob", "other").owner);
        assert_ne!(
            alice.owner,
            account("https://example.test/staging", "alice", "third").owner
        );
        assert_ne!(
            alice.owner,
            WorkspaceAccount::new(base.clone(), None, None).owner
        );
        assert!(next.require_session(&alice.id).is_err());
        assert!(next.require_login(&base, "first").is_err());
        assert!(next.require_login(&base, "second").is_ok());
        assert!(alice
            .require_output("https://example.test/service|bob")
            .is_err());
        assert!(alice
            .require_output("https://example.test/service|alice")
            .is_ok());
        assert!(alice.require_output("anonymous").is_err());
        assert!(canonical_base("https://example.test/?other").is_err());
    }
}
