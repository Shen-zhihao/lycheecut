use crate::local_media::grant::{ObjectId, PinnedObject};
use crate::{
    session::{platform, LoginSession},
    storage,
    workspace_account::WorkspaceAccount,
};
use core_foundation::{
    base::{CFType, CFTypeRef, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    ptr,
};
use uuid::Uuid;

const ACCOUNT: &[u8] = b"headless-v1.codex.projects.read";
pub(super) const CODEX: &str = r#"identifier "codex" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2""#;
const UNAVAILABLE: &str = "workspace_unavailable";
const IDENTITY: &str = "identity_unavailable";

#[link(name = "Security", kind = "framework")]
extern "C" {
    static kSecGuestAttributePid: CFStringRef;
    fn SecCodeCopyGuestWithAttributes(
        host: CFTypeRef,
        attributes: CFDictionaryRef,
        flags: u32,
        code: *mut CFTypeRef,
    ) -> i32;
    fn SecRequirementCreateWithString(
        text: CFStringRef,
        flags: u32,
        requirement: *mut CFTypeRef,
    ) -> i32;
    fn SecCodeCheckValidity(code: CFTypeRef, flags: u32, requirement: CFTypeRef) -> i32;
}

fn signed_host() -> bool {
    unsafe {
        let parent = libc::getppid();
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let size = std::mem::size_of_val(&info) as i32;
        if parent <= 1
            || libc::proc_pidinfo(
                parent,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            ) != size
            || info.assume_init().pbi_uid != libc::geteuid()
        {
            return false;
        }
        let pid = CFString::wrap_under_get_rule(kSecGuestAttributePid);
        let attributes = CFDictionary::from_CFType_pairs(&[(pid, CFNumber::from(parent))]);
        let mut code = ptr::null();
        if SecCodeCopyGuestWithAttributes(
            ptr::null(),
            attributes.as_concrete_TypeRef(),
            0,
            &mut code,
        ) != 0
            || code.is_null()
        {
            return false;
        }
        let code = CFType::wrap_under_create_rule(code);
        let mut requirement = ptr::null();
        let text = CFString::new(CODEX);
        if SecRequirementCreateWithString(text.as_concrete_TypeRef(), 0, &mut requirement) != 0
            || requirement.is_null()
        {
            return false;
        }
        let requirement = CFType::wrap_under_create_rule(requirement);
        SecCodeCheckValidity(code.as_CFTypeRef(), 0, requirement.as_CFTypeRef()) == 0
            && libc::getppid() == parent
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Grant {
    #[serde(default)]
    pub desktop: bool,
    #[serde(default)]
    pub processing: bool,
    #[serde(default)]
    pub script: bool,
    #[serde(default)]
    pub preview: bool,
    #[serde(default)]
    pub output: Option<ObjectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    output_path: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_path: Option<PathBuf>,
    #[serde(default)]
    pub source: Option<ObjectId>,
    #[serde(default)]
    pub edit: bool,
    pub owner: String,
    pub generation: Uuid,
    roots: String,
}

impl Grant {
    pub fn new(owner: &str, config: &storage::StorageConfig) -> Self {
        Self {
            edit: false,
            desktop: false,
            processing: false,
            script: false,
            preview: false,
            output: None,
            output_path: None,
            source_path: None,
            source: None,
            owner: owner.to_owned(),
            generation: Uuid::new_v4(),
            roots: fingerprint(config),
        }
    }

    pub fn set_source(&mut self, folder: Option<&PinnedObject>) {
        self.source = folder.map(|item| item.identity().clone());
        self.source_path = folder.map(|item| item.display().to_owned());
    }

    pub fn set_output(&mut self, folder: Option<&PinnedObject>) {
        self.output = folder.map(|item| item.identity().clone());
        self.output_path = folder.map(|item| item.display().to_owned());
    }

    // 路径只用于展示。授权仍以用户选择时固定的目录身份为准。
    pub fn directories(&self) -> Value {
        fn describe(id: Option<&ObjectId>, path: Option<&Path>) -> Value {
            let Some(id) = id else {
                return json!({"status":"not_granted"});
            };
            let Some(path) = path else {
                return json!({"status":"legacy"});
            };
            if PinnedObject::pin(path, true).is_ok_and(|folder| folder.identity() == id) {
                json!({"status":"available","path":path})
            } else {
                json!({"status":"unavailable"})
            }
        }
        json!({
            "source": describe(self.source.as_ref().filter(|_| self.edit), self.source_path.as_deref()),
            "output": describe(self.output.as_ref().filter(|_| self.edit && self.processing), self.output_path.as_deref())
        })
    }

    pub fn same_scope(&self, other: &Self) -> bool {
        self.owner == other.owner && self.roots == other.roots
    }

    pub fn matches(&self, owner: &str, config: &storage::StorageConfig) -> bool {
        self.owner == owner && self.roots == fingerprint(config)
    }

    pub fn read() -> Result<Option<Self>, &'static str> {
        platform::read_item(ACCOUNT)
            .map_err(|_| "grant_storage_unavailable")?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| "grant_invalid"))
            .transpose()
    }

    pub fn save(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(self).map_err(|_| "授权内容无效。")?;
        platform::write_item(ACCOUNT, &bytes).map_err(|_| "无法保存本机授权。".to_owned())
    }
}

pub(crate) fn revoke() -> Result<(), String> {
    platform::delete_item(ACCOUNT).map_err(|_| "本机工程清单授权未能撤销，请重试。".to_owned())
}

fn fingerprint(config: &storage::StorageConfig) -> String {
    let mut hash = Sha256::new();
    for root in config.roots() {
        hash.update(root.as_bytes());
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}

pub(super) fn resources() -> Result<PathBuf, &'static str> {
    Ok(if cfg!(debug_assertions) {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/resources")
    } else {
        let executable = std::env::current_exe().map_err(|_| IDENTITY)?;
        executable
            .parent()
            .and_then(Path::parent)
            .ok_or(IDENTITY)?
            .join("Resources/resources")
    })
}

pub(super) fn bundled_tool(name: &str) -> Result<PathBuf, &'static str> {
    let resources = resources()?;
    let tool = resources.join("bin").join(name);
    if name == "node" {
        crate::verify_node(&resources, &tool).map_err(|_| "runtime_unavailable")?;
    }
    if !tool.is_file() {
        return Err("not_ready");
    }
    Ok(tool)
}

pub(super) fn saved_login() -> Result<LoginSession, &'static str> {
    let bytes = platform::read()
        .map_err(|_| "login_storage_unavailable")?
        .ok_or("login_required")?;
    let login: LoginSession = serde_json::from_slice(&bytes).map_err(|_| "login_required")?;
    let expiry =
        chrono::DateTime::parse_from_rfc3339(&login.expires_at).map_err(|_| "login_required")?;
    if expiry <= chrono::Utc::now() {
        return Err("login_required");
    }
    Ok(login)
}

pub(super) struct Access {
    pub grant: Grant,
    pub config: storage::StorageConfig,
    directory: PathBuf,
    account: WorkspaceAccount,
}

impl Access {
    pub fn load(identifier: &str) -> Result<Self, &'static str> {
        if !signed_host() {
            return Err("untrusted_host");
        }
        let directory = dirs::data_local_dir().ok_or(UNAVAILABLE)?.join(identifier);
        let path = directory.join("workspace.json");
        if !path.is_file() {
            return Err(UNAVAILABLE);
        }
        platform::disable_stdio_prompts()?;
        let grant = Grant::read()?.ok_or("grant_missing")?;
        let config = storage::read_config(&path).map_err(|_| UNAVAILABLE)?;
        if grant.roots != fingerprint(&config) {
            return Err("workspace_changed");
        }
        let login = saved_login()?;
        let account =
            WorkspaceAccount::from_saved(&bundled_tool("node")?, &login).map_err(|_| IDENTITY)?;
        if !grant.matches(&account.owner, &config) {
            return Err("account_changed");
        }
        Ok(Self {
            grant,
            config,
            directory,
            account,
        })
    }

    pub fn lease(&self) -> Result<std::fs::File, &'static str> {
        storage::file_lease(&self.directory.join(".workspace-operation.lock"), false)
            .map_err(|_| "not_ready")
    }
    pub fn media_lease(&self) -> Result<std::fs::File, &'static str> {
        storage::file_lease(&self.directory.join(".workspace-media.lock"), true)
            .map_err(|_| "not_ready")
    }

    pub fn check(&self) -> Result<(), &'static str> {
        if !signed_host() {
            return Err("untrusted_host");
        }
        if Grant::read()?.as_ref() != Some(&self.grant) {
            return Err("grant_changed");
        }
        let login = saved_login()?;
        self.account
            .require_login(&login.base, &login.token)
            .map_err(|_| "login_required")?;
        let config = storage::read_config(&self.directory.join("workspace.json"))
            .map_err(|_| UNAVAILABLE)?;
        if self.config != config {
            return Err("workspace_changed");
        }
        Ok(())
    }
}
