//! 桌面直连的指定位置仅属于原生收到且主窗口已受理的这一笔整片导出。
#[cfg(target_os = "macos")]
use crate::mcp::commands::with_export;
#[cfg(target_os = "windows")]
use crate::mcp_windows::with_export;
use crate::{
    delivery_profile, install_settings, local_media::grant, project, storage,
    workspace_account::WorkspaceAccount,
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Seek},
    path::{Path, PathBuf},
    time::Instant,
};
use uuid::Uuid;

const INVALID: &str = "本机导出授权已失效，请重新核对连接和保存位置。";

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn with_export<T>(
    _: &tauri::AppHandle,
    _: &Scope,
    _: impl FnOnce(&mut Requests) -> Result<T, String>,
) -> Result<T, String> {
    Err(INVALID.into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    pub session_id: Uuid,
    pub snapshot_id: Uuid,
    pub workspace_id: String,
    pub project_id: Option<String>,
    pub revision: Option<String>,
    operation_id: Uuid,
    job_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    snapshot_id: Uuid,
    operation_id: Uuid,
    output_path: String,
    #[serde(skip)]
    directory_id: Option<grant::ObjectId>,
    #[cfg(windows)]
    #[serde(skip)]
    peer: Option<crate::mcp_windows::ExportPeer>,
}

// 同一连接只运行一个整片任务。回执发出后原调用槽会立即释放，不能拿它当导出许可。
#[derive(Default)]
pub(crate) struct Requests {
    incoming: HashMap<Uuid, (Instant, Request)>,
    accepted: Option<(Uuid, Instant, Request)>,
    issued: HashMap<Uuid, Uuid>,
}

pub(crate) fn observe(
    exports: Option<&mut Requests>,
    call: Uuid,
    request: &Value,
    deadline: Instant,
) -> Result<(), String> {
    let args = &request["arguments"];
    if request["name"] != "request_export" || args.get("outputPath").is_none() {
        return Ok(());
    }
    let exports = exports.ok_or(INVALID)?;
    let mut request = Request::deserialize(args).map_err(|_| INVALID)?;
    exports
        .incoming
        .retain(|_, (until, _)| Instant::now() < *until);
    if !exports.issued.contains_key(&request.operation_id) {
        // 受理时就记录父目录身份，避免等待主窗口期间同名目录被调换。
        let directory = delivery_profile::mcp_destination(Path::new(&request.output_path))?;
        request.directory_id = Some(directory.identity().clone());
        exports.incoming.insert(call, (deadline, request));
    }
    Ok(())
}

pub(crate) fn accepted_job(result: &Value) -> Option<(Uuid, Uuid)> {
    if result["name"] != "request_export"
        || result["status"] != "running"
        || result.get("code").is_some()
    {
        return None;
    }
    Some((
        Uuid::deserialize(&result["operationId"]).ok()?,
        Uuid::deserialize(&result["jobId"]).ok()?,
    ))
}

impl Requests {
    #[cfg(windows)]
    pub fn bind_peer(&mut self, call: Uuid, peer: crate::mcp_windows::ExportPeer) {
        if let Some((_, request)) = self.incoming.get_mut(&call) {
            request.peer = Some(peer);
        }
    }

    pub fn discard(&mut self, call: Uuid) {
        self.incoming.remove(&call);
    }

    pub fn confirm(&mut self, call: Uuid, job: Option<(Uuid, Uuid)>, now: Instant) {
        let Some((deadline, request)) = self.incoming.remove(&call) else {
            return;
        };
        let Some((operation, job)) = job else { return };
        if now < deadline
            && request.operation_id == operation
            && !job.is_nil()
            && !self.issued.contains_key(&operation)
        {
            self.issued.insert(operation, call);
            // 只限制尚未领取的意向。领取后的组件准备与渲染遵循原会话期限。
            self.accepted = Some((job, now + std::time::Duration::from_secs(35), request));
        }
    }

    fn take(
        &mut self,
        scope: &Scope,
        path: &str,
    ) -> Result<(Uuid, Request, grant::PinnedObject), String> {
        let (job, _, request) = self.accepted.as_ref().ok_or(INVALID)?;
        if *job != scope.job_id
            || request.operation_id != scope.operation_id
            || request.snapshot_id != scope.snapshot_id
            || request.output_path != path
        {
            return Err(INVALID.into());
        }
        let (_, until, request) = self.accepted.take().ok_or(INVALID)?;
        if Instant::now() >= until {
            return Err(INVALID.into());
        }
        let call = self
            .issued
            .get(&scope.operation_id)
            .copied()
            .ok_or(INVALID)?;
        let directory = delivery_profile::mcp_destination(Path::new(&request.output_path))?;
        if request.directory_id.as_ref() != Some(directory.identity()) {
            return Err(INVALID.into());
        }
        Ok((call, request, directory))
    }
}

pub(crate) struct Target {
    scope: Scope,
    call: Uuid,
    path: PathBuf,
    directory: grant::PinnedObject,
    #[cfg(windows)]
    peer: Option<crate::mcp_windows::ExportPeer>,
}

impl Scope {
    fn output<'a>(&self, window: &str, preview: bool, job: &'a Value) -> Result<&'a str, String> {
        if window != "main"
            || preview
            || self.session_id.is_nil()
            || self.snapshot_id.is_nil()
            || self.project_id.is_some() != self.revision.is_some()
            || job["kind"] != "timeline"
            || job["timeline"]["fps"] != 30
            || job["verifyMovie"] != true
            || job.get("delivery").is_some()
            || job.get("resume_from").is_some()
            || job["output"]
                .as_object()
                .is_none_or(|fields| fields.len() != 1)
        {
            return Err(INVALID.into());
        }
        job["output"]["path"].as_str().ok_or_else(|| INVALID.into())
    }

    pub fn claim(
        self,
        app: &tauri::AppHandle,
        window: &str,
        preview: bool,
        job: &Value,
    ) -> Result<Target, String> {
        let path = self.output(window, preview, job)?;
        let (call, request, directory) =
            with_export(app, &self, |requests| requests.take(&self, path))?;
        #[cfg(windows)]
        if !request
            .peer
            .as_ref()
            .is_some_and(crate::mcp_windows::ExportPeer::live)
        {
            return Err(INVALID.into());
        }
        let path = PathBuf::from(request.output_path);
        Ok(Target {
            scope: self,
            call,
            path,
            directory,
            #[cfg(windows)]
            peer: request.peer,
        })
    }
}

impl Target {
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn authorized<T>(
        &self,
        app: &tauri::AppHandle,
        action: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let prefs = install_settings::get_install_preferences(app.clone())?;
        if !prefs.mcp_enabled || !prefs.mcp_edit {
            return Err(INVALID.into());
        }
        self.live(app, action)
    }

    fn live<T>(
        &self,
        app: &tauri::AppHandle,
        action: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        with_export(app, &self.scope, |requests| {
            #[cfg(windows)]
            if !self
                .peer
                .as_ref()
                .is_some_and(crate::mcp_windows::ExportPeer::live)
            {
                return Err(INVALID.into());
            }
            if requests.issued.get(&self.scope.operation_id) != Some(&self.call) {
                return Err(INVALID.into());
            }
            action()
        })
    }

    fn revision(&self, app: &tauri::AppHandle, owner: &str) -> Result<(), String> {
        project::check_revision_with_operation_lease(
            app,
            owner,
            self.scope.project_id.as_deref(),
            self.scope.revision.as_deref(),
        )
    }

    pub fn check(
        &self,
        app: &tauri::AppHandle,
        workspace: &WorkspaceAccount,
    ) -> Result<(), String> {
        workspace.require_session(&self.scope.workspace_id)?;
        self.revision(app, &workspace.owner)?;
        self.directory.check()?;
        self.authorized(app, || Ok(()))
    }

    pub fn prepare(
        &self,
        app: &tauri::AppHandle,
        owner: &str,
        task_id: &str,
        path: &Path,
        event: &Value,
    ) -> Result<(Publication, File), String> {
        use tauri::Manager;
        self.authorized(app, || Ok(()))?;
        let state = app.state::<crate::AppState>();
        let file = self.stage(
            path,
            event["verifiedSha256"].as_str().ok_or(INVALID)?,
            || {
                if !state
                    .task
                    .lock()
                    .map_err(crate::lock_error)?
                    .as_ref()
                    .is_some_and(|task| task.id == task_id)
                {
                    return Err(INVALID.into());
                }
                self.live(app, || Ok(()))
            },
        )?;
        // 大工程的版本读取不占用任务锁，租约一直持有到发布或取消。
        let lease = storage::operation_lease(app)?;
        self.revision(app, owner)?;
        Ok((file, lease))
    }

    fn stage(
        &self,
        path: &Path,
        expected: &str,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<Publication, String> {
        check()?;
        #[cfg(not(windows))]
        let source = grant::open_storage_file(path)?;
        #[cfg(windows)]
        let source = {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                DELETE, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_SHARE_DELETE,
                FILE_SHARE_READ,
            };
            // 按文件句柄创建硬链接需要 DELETE 权限，源文件始终是本次受控任务的成片。
            let file = File::options()
                .access_mode(FILE_GENERIC_READ | DELETE)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
                .map_err(|_| INVALID)?;
            grant::storage_identity_file(&file)?;
            file
        };
        self.directory.check()?;
        let directory = grant::open_storage_file(self.directory.display())?;
        if grant::storage_identity_file(&directory)? != *self.directory.identity() {
            return Err(INVALID.into());
        }
        #[cfg(target_os = "macos")]
        let same_volume = self
            .directory
            .identity()
            .same_volume(&grant::storage_identity_file(&source)?);
        #[cfg(windows)]
        let same_volume = path.components().next() == self.path.components().next();
        #[cfg(not(any(target_os = "macos", windows)))]
        let same_volume = false;
        let mut file = if same_volume {
            Publication {
                directory,
                stamp: grant::storage_stamp(&source)?,
                output: source,
                temporary: None,
            }
        } else {
            Publication::copy_to_volume(directory, source, &check)?
        };
        let mut digest = Sha256::new();
        if file.stamp.size == 0
            || transfer(&mut file.output, &mut digest, &check)? != file.stamp.size
            || format!("{:x}", digest.finalize()) != expected
        {
            return Err(INVALID.into());
        }
        Ok(file)
    }

    pub fn publish(&self, app: &tauri::AppHandle, file: &Publication) -> Result<(), String> {
        self.authorized(app, || self.publish_file(file))
    }

    fn publish_file(&self, file: &Publication) -> Result<(), String> {
        self.directory.check()?;
        if grant::storage_stamp(&file.output)? != file.stamp {
            return Err(INVALID.into());
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let name = self.path.file_name().ok_or(INVALID)?;
        #[cfg(target_os = "macos")]
        {
            use std::os::{fd::AsRawFd, unix::ffi::OsStrExt};
            // sys/clonefile.h。默认克隆会追随目标端的悬空链接，必须拒绝跟随最后一段。
            const CLONE_NOFOLLOW: u32 = 1;
            let name = std::ffi::CString::new(name.as_bytes()).map_err(|_| INVALID)?;
            // SAFETY: 两个句柄和单段文件名在调用期间保持有效，目标已存在时原子失败。
            if unsafe {
                libc::fclonefileat(
                    file.output.as_raw_fd(),
                    file.directory.as_raw_fd(),
                    name.as_ptr(),
                    CLONE_NOFOLLOW,
                )
            } != 0
            {
                return Err(INVALID.into());
            }
        }
        #[cfg(target_os = "windows")]
        grant::publish_file(&file.output, &file.directory, name).map_err(|_| INVALID)?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        return Ok(());
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        Err(INVALID.into())
    }
}

// 长文件核验和跨卷复制都允许取消。最终独占发布才与取消在同一把任务锁下决定先后。
fn transfer(
    input: &mut File,
    output: &mut impl io::Write,
    check: &impl Fn() -> Result<(), String>,
) -> Result<u64, String> {
    use io::Read;
    let mut copied = 0;
    loop {
        check()?;
        let count = io::copy(&mut input.take(4 * 1024 * 1024), output).map_err(|_| INVALID)?;
        if count == 0 {
            return Ok(copied);
        }
        copied += count;
    }
}

pub(crate) struct Publication {
    directory: File,
    output: File,
    stamp: grant::FileStamp,
    temporary: Option<(String, grant::ObjectId)>,
}

impl Publication {
    fn copy_to_volume(
        directory: File,
        mut source: File,
        check: &impl Fn() -> Result<(), String>,
    ) -> Result<Self, String> {
        check()?;
        let stamp = grant::storage_stamp(&source)?;
        let name = format!(".lycheecut-{}.tmp", Uuid::new_v4());
        let output = grant::managed_child(&directory, name.as_ref(), true).map_err(|_| INVALID)?;
        let identity = grant::storage_identity_file(&output)?;
        let mut file = Self {
            directory,
            output,
            stamp,
            temporary: Some((name, identity)),
        };
        // macOS 可以从无目录项的句柄克隆。写入首个字节前先移除临时名。
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::MetadataExt;
            file.remove_temporary();
            if file.output.metadata().map_err(|_| INVALID)?.nlink() != 0 {
                return Err(INVALID.into());
            }
        }
        if transfer(&mut source, &mut file.output, check)? != file.stamp.size {
            return Err(INVALID.into());
        }
        file.output.sync_all().map_err(|_| INVALID)?;
        file.output.rewind().map_err(|_| INVALID)?;
        file.stamp = grant::storage_stamp(&file.output)?;
        Ok(file)
    }

    fn remove_temporary(&mut self) {
        if let Some((name, identity)) = self.temporary.take() {
            grant::managed_remove(&self.directory, name.as_ref(), &self.output, &identity);
        }
    }
}

impl Drop for Publication {
    fn drop(&mut self) {
        self.remove_temporary();
    }
}

// 直连没有续渲入口，启动失败、取消、拒绝发布也必须清理本次任务目录。
pub(crate) struct RenderDirectory(PathBuf, grant::ObjectId);

impl RenderDirectory {
    pub fn create(path: &Path) -> Result<Self, String> {
        #[cfg(unix)]
        let created =
            std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700)
                .create(path);
        #[cfg(not(unix))]
        let created = std::fs::create_dir(path);
        created.map_err(|_| "无法创建导出任务目录。")?;
        Ok(Self(path.to_owned(), grant::storage_identity_path(path)?))
    }
    pub fn current(&self) -> bool {
        grant::storage_identity_path(&self.0).as_ref() == Ok(&self.1)
    }
}
impl Drop for RenderDirectory {
    fn drop(&mut self) {
        if self.current() {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
#[path = "export/tests.rs"]
mod tests;
