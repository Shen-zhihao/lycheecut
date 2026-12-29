//! Application-owned files only. A project stores media IDs, never grants access to paths.
use crate::local_media::grant::ObjectId;
use crate::{clean_path, install_settings, lock_error, media_sha256, AppState};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::{OsStr, OsString},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    sync::Arc,
    sync::{Mutex, MutexGuard},
    time::Instant,
};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const MARKER: &str = ".likeai-workspace.json";
const APP_ID: &str = "lycheecut-workspace-v1";
#[derive(Default)]
pub struct StorageState {
    created_workspace: AtomicBool,
    pub(crate) gate: Mutex<crate::workspace_account::WorkspaceAccount>,
    pub(crate) selected_root: Mutex<Option<PathBuf>>,
    pub media_ids: Mutex<HashSet<String>>,
}
impl StorageState {
    pub fn lock(
        &self,
    ) -> Result<MutexGuard<'_, crate::workspace_account::WorkspaceAccount>, String> {
        self.gate
            .try_lock()
            .map_err(|_| "正在处理本地文件，请完成后重试。".into())
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StorageConfig {
    schema_version: u32,
    pub active_root: String,
    pub previous_roots: Vec<String>,
    #[serde(default)]
    pub cache_root: Option<String>,
}
impl StorageConfig {
    #[cfg(target_os = "macos")]
    pub(crate) fn local_workspace(path: &Path, create: bool) -> Result<Self, String> {
        if create {
            prepare_root(path)?;
        } else {
            check_root(path)?;
        }
        Ok(Self {
            schema_version: 1,
            active_root: clean_path(path),
            previous_roots: vec![],
            cache_root: None,
        })
    }

    pub fn roots(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.active_root.as_str())
            .chain(self.previous_roots.iter().map(String::as_str))
    }
}
#[derive(Serialize)]
pub struct StorageChanged {
    config: StorageConfig,
    retained_files: usize,
}

#[derive(Serialize)]
pub struct StorageInfo {
    #[serde(flatten)]
    config: StorageConfig,
    created_workspace: bool,
}

pub fn plain_path(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|_| "工作文件不存在或无法读取，请检查磁盘连接与权限。")?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("托管目录不能包含链接或重解析点，请使用普通目录。".into());
        }
    }
    if meta.file_type().is_symlink() {
        return Err("托管目录不能包含符号链接。".into());
    }
    if !meta.is_file() && !meta.is_dir() {
        return Err("工作目录只支持普通文件与文件夹。".into());
    }
    Ok(())
}
pub(crate) fn config_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = install_settings::load(app)?.config_root.unwrap_or(
        app.path()
            .app_local_data_dir()
            .map_err(|_| "无法定位应用设置目录。")?,
    );
    fs::create_dir_all(&dir).map_err(|_| "无法创建应用设置目录。")?;
    Ok(dir)
}
fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = config_directory(app)?;
    Ok(dir.join("workspace.json"))
}
// OS locks also cover other application instances; closing the process releases them.
pub fn operation_lease(app: &tauri::AppHandle) -> Result<fs::File, String> {
    disk_lease(app, ".workspace-operation.lock", false)
}
pub fn media_lease(app: &tauri::AppHandle, shared: bool) -> Result<fs::File, String> {
    disk_lease(app, ".workspace-media.lock", shared)
}
fn disk_lease(app: &tauri::AppHandle, name: &str, shared: bool) -> Result<fs::File, String> {
    let path = config_path(app)?.with_file_name(name);
    file_lease(&path, shared)
}
pub(crate) fn file_lease(path: &Path, shared: bool) -> Result<fs::File, String> {
    if path.exists() {
        plain_path(path)?;
    }
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| "无法锁定工作目录，请检查权限。")?;
    let locked = if shared {
        file.try_lock_shared()
    } else {
        file.try_lock()
    };
    locked.map_err(|_| "其他窗口仍在处理本地文件或媒体任务，请完成后重试。")?;
    Ok(file)
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if path.exists() {
        plain_path(path)?;
    }
    let temp = path.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let cleanup = Temporary(temp.clone());
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|_| "无法写入工作目录，请检查权限和磁盘空间。")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "保存失败，原文件已保留，请检查磁盘空间。")?;
    drop(file);
    fs::rename(&temp, path).map_err(|_| "无法完成保存，原文件已保留，请检查文件占用。")?;
    drop(cleanup);
    Ok(())
}
struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn check_root(root: &Path) -> Result<(), String> {
    plain_path(root)?;
    let marker = root.join(MARKER);
    plain_path(&marker)?;
    if fs::metadata(&marker)
        .map_err(|_| "工作目录标记无法读取。")?
        .len()
        > 1024
        || !matches!(
            fs::read_to_string(marker)
                .map_err(|_| "工作目录标记无法读取。")?
                .as_str(),
            APP_ID | "cutcraft-workspace-v1"
        )
    {
        return Err("此目录不是有效的 LycheeCut 工作目录。".into());
    }
    Ok(())
}
fn prepare_root(root: &Path) -> Result<(), String> {
    if root.exists() {
        plain_path(root)?;
        if !root.join(MARKER).exists()
            && fs::read_dir(root)
                .map_err(|_| "无法读取所选目录。")?
                .next()
                .is_some()
        {
            return Err("所选位置的 LycheeCut 文件夹非空且不属于本应用，请选择其他位置。".into());
        }
    } else {
        fs::create_dir_all(root).map_err(|_| "无法创建工作目录，请检查磁盘权限。")?;
    }
    if !root.join(MARKER).exists() {
        atomic_write(&root.join(MARKER), APP_ID.as_bytes())?;
    }
    check_root(root)?;
    for name in ["media", "projects", "staging", "tasks", "cache"] {
        let dir = root.join(name);
        if dir.exists() {
            plain_path(&dir)?;
        }
        fs::create_dir_all(&dir).map_err(|_| "无法创建工作子目录，请检查磁盘权限。")?;
    }
    // A create/write/sync check catches read-only locations before changing configuration.
    let probe = root.join(format!(".{}.write-check", uuid::Uuid::new_v4()));
    let _cleanup = Temporary(probe.clone());
    atomic_write(&probe, b"lycheecut")?;
    Ok(())
}
fn prepare_cache_root(root: &Path) -> Result<(), String> {
    if root.exists() {
        plain_path(root)?;
    } else {
        fs::create_dir_all(root).map_err(|_| "无法创建缓存目录，请检查磁盘权限。")?;
    }
    let probe = root.join(format!(".{}.write-check", uuid::Uuid::new_v4()));
    let _cleanup = Temporary(probe.clone());
    atomic_write(&probe, b"lycheecut")
}
pub fn config(app: &tauri::AppHandle) -> Result<StorageConfig, String> {
    let path = config_path(app)?;
    if path.exists() {
        return read_config(&path);
    }
    let install = install_settings::load(app)?;
    let root = install.workspace_root.unwrap_or_else(|| {
        path.parent()
            .expect("config path has parent")
            .join("workspace")
    });
    prepare_root(&root)?;
    let cache_root = if let Some(cache) = install.cache_root {
        prepare_cache_root(&cache)?;
        Some(clean_path(
            &cache.canonicalize().map_err(|_| "无法定位缓存目录。")?,
        ))
    } else {
        None
    };
    let value = StorageConfig {
        schema_version: 1,
        active_root: clean_path(&root.canonicalize().map_err(|_| "无法定位工作目录。")?),
        previous_roots: vec![],
        cache_root,
    };
    atomic_write(
        &path,
        &serde_json::to_vec_pretty(&value).map_err(|_| "无法保存工作目录设置。")?,
    )?;
    app.state::<StorageState>()
        .created_workspace
        .store(true, Ordering::Relaxed);
    Ok(value)
}
pub(crate) fn read_config(path: &Path) -> Result<StorageConfig, String> {
    plain_path(path)?;
    if fs::metadata(path)
        .map_err(|_| "无法读取工作目录设置。")?
        .len()
        > 64 * 1024
    {
        return Err("工作目录设置损坏，请恢复设置文件。".into());
    }
    let value: StorageConfig =
        serde_json::from_slice(&fs::read(path).map_err(|_| "无法读取工作目录设置。")?)
            .map_err(|_| "工作目录设置损坏，请恢复设置文件。")?;
    if value.schema_version != 1
        || value.roots().any(|path| !Path::new(path).is_absolute())
        || value
            .cache_root
            .as_deref()
            .is_some_and(|path| !Path::new(path).is_absolute())
    {
        return Err("工作目录设置版本或路径不支持。".into());
    }
    Ok(value)
}
pub fn directory(config: &StorageConfig, name: &str) -> Result<PathBuf, String> {
    let root = Path::new(&config.active_root);
    check_root(root)?;
    let path = if name == "cache" {
        config
            .cache_root
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| root.join(name))
    } else {
        root.join(name)
    };
    if !path.exists() && name == "cache" {
        fs::create_dir_all(&path).map_err(|_| "无法创建缓存目录，请检查磁盘权限。")?;
    }
    plain_path(&path)?;
    if !path.is_dir() {
        return Err("工作子目录不可用。".into());
    }
    Ok(path)
}
pub(crate) fn available_space(path: &Path) -> Result<u64, String> {
    plain_path(path)?;
    if !path.is_dir() {
        return Err("工作目录不可用，请检查磁盘连接。".into());
    }
    #[cfg(unix)]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let path =
            CString::new(path.as_os_str().as_bytes()).map_err(|_| "无法核实工作磁盘空间。")?;
        let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: the path is NUL-terminated and stats points to writable storage.
        if unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) } != 0 {
            return Err("无法核实工作磁盘空间。".into());
        }
        let stats = unsafe { stats.assume_init() };
        return (stats.f_bavail as u64)
            .checked_mul(stats.f_frsize as u64)
            .ok_or_else(|| "无法核实工作磁盘空间。".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut available = 0u64;
        // SAFETY: the path is NUL-terminated and available points to writable storage.
        if unsafe {
            GetDiskFreeSpaceExW(
                path.as_ptr(),
                &mut available,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err("无法核实工作磁盘空间。".into());
        }
        return Ok(available);
    }
}

#[derive(Debug)]
pub(crate) enum WriteError {
    Full,
    Other(String),
}
impl From<String> for WriteError {
    fn from(value: String) -> Self {
        Self::Other(value)
    }
}
impl From<&str> for WriteError {
    fn from(value: &str) -> Self {
        Self::Other(value.to_owned())
    }
}
impl From<WriteError> for String {
    fn from(value: WriteError) -> Self {
        match value {
            WriteError::Full => "工作磁盘空间不足，本批尚未入库。".into(),
            WriteError::Other(message) => message,
        }
    }
}
fn write_error(error: std::io::Error) -> WriteError {
    if matches!(
        error.kind(),
        std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded
    ) {
        WriteError::Full
    } else {
        WriteError::Other("无法读写托管素材，请检查磁盘权限和空间。".into())
    }
}
#[derive(Clone)]
pub(crate) struct ManagedDirectory {
    path: PathBuf,
    file: Arc<fs::File>,
    identity: ObjectId,
}
impl ManagedDirectory {
    pub(crate) fn open(path: &Path) -> Result<Self, String> {
        plain_path(path)?;
        let file = crate::local_media::grant::open_storage_file(path)?;
        if !file.metadata().map_err(|_| "工作目录无法读取。")?.is_dir() {
            return Err("工作目录不可用。".into());
        }
        let identity = crate::local_media::grant::storage_identity_file(&file)?;
        let result = Self {
            path: path.to_owned(),
            file: Arc::new(file),
            identity,
        };
        result.check()?;
        Ok(result)
    }
    pub(crate) fn check(&self) -> Result<(), String> {
        if crate::local_media::grant::storage_identity_file(&self.file)? != self.identity
            || crate::local_media::grant::storage_identity_path(&self.path)? != self.identity
        {
            return Err("工作目录已变化，请重新扫描。".into());
        }
        Ok(())
    }
    pub(crate) fn check_publication(&self) -> Result<(), String> {
        self.check()?;
        #[cfg(target_os = "macos")]
        {
            use std::os::fd::AsRawFd;
            #[repr(C)]
            struct VolumeInfo {
                length: u32,
                flags: libc::vol_capabilities_attr_t,
            }
            // SAFETY: 只查询卷能力，结构分别由零初始化的属性列表与定长返回缓冲组成。
            let mut request: libc::attrlist = unsafe { std::mem::zeroed() };
            request.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
            request.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_CAPABILITIES;
            let mut info: VolumeInfo = unsafe { std::mem::zeroed() };
            let status = unsafe {
                libc::fgetattrlist(
                    self.file.as_raw_fd(),
                    std::ptr::addr_of_mut!(request).cast(),
                    std::ptr::addr_of_mut!(info).cast(),
                    std::mem::size_of::<VolumeInfo>(),
                    0,
                )
            };
            let index = libc::VOL_CAPABILITIES_INTERFACES;
            if status != 0
                || info.length as usize != std::mem::size_of::<VolumeInfo>()
                || info.flags.valid[index]
                    & info.flags.capabilities[index]
                    & libc::VOL_CAP_INT_CLONE
                    == 0
            {
                return Err("工作磁盘不支持安全发布素材，请使用支持文件克隆的工作目录。".into());
            }
        }
        Ok(())
    }
    fn child(&self, name: &OsStr, create: bool) -> Result<fs::File, WriteError> {
        self.check()?;
        let file = crate::local_media::grant::managed_child(&self.file, name, create)
            .map_err(write_error)?;
        self.check()?;
        Ok(file)
    }
    fn require_child(&self, name: &OsStr, id: &ObjectId) -> Result<(), String> {
        self.check()?;
        let file = self.child(name, false)?;
        if &crate::local_media::grant::storage_identity_file(&file)? != id {
            return Err("托管素材已变化，请重新扫描。".into());
        }
        Ok(())
    }
}
fn digest_file(
    file: &fs::File,
    size: u64,
    check: &impl Fn() -> Result<(), String>,
) -> Result<String, String> {
    let before = file.metadata().map_err(|_| "无法核验素材。")?;
    if !before.is_file() || before.len() != size {
        return Err("素材大小已变化。".into());
    }
    let mut file = file.try_clone().map_err(|_| "无法核验素材。")?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "无法核验素材。")?;
    let mut hash = Sha256::new();
    let mut copied = 0u64;
    let mut buffer = vec![0; 1024 * 1024];
    loop {
        check()?;
        let count = file.read(&mut buffer).map_err(|_| "素材读取失败。")?;
        if count == 0 {
            break;
        }
        copied = copied.checked_add(count as u64).ok_or("素材大小超限。")?;
        if copied > size {
            return Err("素材大小已变化。".into());
        }
        hash.update(&buffer[..count]);
    }
    let after = file.metadata().map_err(|_| "无法核验素材。")?;
    if copied != size || after.len() != size || before.modified().ok() != after.modified().ok() {
        return Err("素材内容已变化。".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}

// macOS 克隆保留扩展属性。随机号只用于在核验前识别本次克隆，成功或失败时移除。
// 不在来源文件上设置属性，也不把路径、账号或任何授权编号写入副本。
#[cfg(target_os = "macos")]
struct CloneMarker(uuid::Uuid);
#[cfg(target_os = "macos")]
impl CloneMarker {
    const KEY: &'static std::ffi::CStr = c"com.likeai.lycheecut.import-copy";
    fn mark(file: &fs::File) -> Result<Self, WriteError> {
        use std::os::fd::AsRawFd;
        let id = uuid::Uuid::new_v4();
        // SAFETY: 句柄来自本批排他创建的暂存文件，缓冲区包含完整的 16 字节。
        if unsafe {
            libc::fsetxattr(
                file.as_raw_fd(),
                Self::KEY.as_ptr(),
                id.as_bytes().as_ptr().cast(),
                16,
                0,
                0,
            )
        } != 0
        {
            return Err(write_error(std::io::Error::last_os_error()));
        }
        Ok(Self(id))
    }
    fn verify_and_clear(&self, file: &fs::File) -> Result<(), WriteError> {
        use std::os::fd::AsRawFd;
        let mut observed = [0u8; 16];
        // SAFETY: 仅读取固定长度，匹配后在同一文件对象移除一次性标记。
        let count = unsafe {
            libc::fgetxattr(
                file.as_raw_fd(),
                Self::KEY.as_ptr(),
                observed.as_mut_ptr().cast(),
                observed.len(),
                0,
                0,
            )
        };
        if count != 16 || &observed != self.0.as_bytes() {
            return Err("无法确认新建副本的归属。".into());
        }
        if unsafe { libc::fremovexattr(file.as_raw_fd(), Self::KEY.as_ptr(), 0) } != 0 {
            return Err(write_error(std::io::Error::last_os_error()));
        }
        Ok(())
    }
}
pub(crate) struct PublishedMedia {
    #[cfg(target_os = "macos")]
    created: bool,
    pub path: PathBuf,
    pub asset_id: String,
    pub sha256: String,
    pub identity: ObjectId,
}
pub(crate) fn publish_verified_media(
    write: &VerifiedMediaWrite,
    target: &ManagedDirectory,
    extension: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<PublishedMedia, WriteError> {
    let asset_id = format!("{}.{}", write.sha256, extension);
    if !valid_media_id(&asset_id) {
        return Err("素材格式无效。".into());
    }
    write
        .directory
        .require_child(&write.name, &write.identity)?;
    #[cfg(target_os = "macos")]
    let marker = CloneMarker::mark(&write.file)?;
    let stamp = crate::local_media::grant::storage_stamp(&write.file)?;
    if digest_file(&write.file, write.size, &check)? != write.sha256 {
        return Err("暂存素材校验失败，请重新扫描。".into());
    }
    target.check()?;
    check()?;
    let name = OsStr::new(&asset_id);
    write
        .directory
        .require_child(&write.name, &write.identity)?;
    if crate::local_media::grant::storage_stamp(&write.file)? != stamp {
        return Err("暂存素材已变化，请重新扫描。".into());
    }
    let created = match crate::local_media::grant::publish_file(&write.file, &target.file, name) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(error) if error.kind() == std::io::ErrorKind::Unsupported => {
            return Err("工作磁盘不支持安全发布素材，请更换工作目录。".into())
        }
        Err(error) => return Err(write_error(error)),
    };
    let file = target.child(name, false)?;
    let identity = crate::local_media::grant::storage_identity_file(&file)?;
    // Windows 建立的是同一对象的硬链接，macOS 从原始文件描述符生成独立克隆。
    #[cfg(target_os = "macos")]
    if created {
        marker.verify_and_clear(&file)?;
    }
    #[cfg(windows)]
    if created && identity != write.identity {
        return Err("托管素材身份已变化。".into());
    }
    let verified = (|| -> Result<String, String> {
        let digest = digest_file(&file, write.size, &check)?;
        target.require_child(name, &identity)?;
        if digest != write.sha256 {
            return Err("已有托管素材校验失败，请检查工作目录。".into());
        }
        check()?;
        Ok(digest)
    })();
    let digest = match verified {
        Ok(digest) => digest,
        Err(error) => {
            // 已有目标从不清理，新目标仍须在删除时重新核对身份。
            if created {
                crate::local_media::grant::managed_remove(&target.file, name, &file, &identity);
            }
            return Err(error.into());
        }
    };
    Ok(PublishedMedia {
        #[cfg(target_os = "macos")]
        created,
        path: target.path.join(&asset_id),
        asset_id,
        sha256: digest,
        identity,
    })
}
pub fn valid_media_id(id: &str) -> bool {
    let Some((hash, extension)) = id.split_once('.') else {
        return false;
    };
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && [
            "mp4", "mov", "mkv", "webm", "m4v", "png", "jpg", "jpeg", "webp", "mp3", "wav", "m4a",
            "flac", "ogg", "aac",
        ]
        .contains(&extension)
}
pub fn resolve_media(config: &StorageConfig, id: &str) -> Result<PathBuf, String> {
    if !valid_media_id(id) {
        return Err("工程素材标识无效，请重新导入素材。".into());
    }
    for root in config.roots() {
        let root = Path::new(root);
        if !root.exists() {
            continue;
        }
        check_root(root)?;
        let dir = root.join("media");
        plain_path(&dir)?;
        let path = dir.join(id);
        if path.exists() {
            plain_path(&path)?;
            if path.is_file() {
                return path.canonicalize().map_err(|_| "无法定位工程素材。".into());
            }
        }
    }
    Err("工程素材缺失，请连接原工作磁盘或重新导入对应素材。".into())
}
pub fn progress(app: &tauri::AppHandle, operation: &str, completed: u64, total: u64) {
    let _ = app.emit(
        "storage-progress",
        serde_json::json!({"operation":operation,"completed":completed,"total":total}),
    );
}
// Copy to a unique staging file, hash the stream and verify the bytes on disk before rename.
fn copy_verified(
    app: &tauri::AppHandle,
    source: &Path,
    target: &Path,
    operation: &str,
) -> Result<String, String> {
    let mut input = fs::File::open(source).map_err(|_| "无法读取素材，请检查文件是否仍可用。")?;
    let size = input.metadata().map_err(|_| "无法读取素材大小。")?.len();
    let mut writer = MediaWriter::new(target, size)?;
    let mut buffer = vec![0u8; 1024 * 1024];
    progress(app, operation, 0, size.saturating_mul(2));
    loop {
        let count = input
            .read(&mut buffer)
            .map_err(|_| "读取文件中断，原文件仍保留。")?;
        if count == 0 {
            break;
        }
        if writer.append(&buffer[..count])? {
            progress(app, operation, writer.copied, size.saturating_mul(2));
        }
    }
    let digest = writer.verify(target)?.sha256;
    progress(
        app,
        operation,
        size.saturating_mul(2),
        size.saturating_mul(2),
    );
    Ok(digest)
}

pub(crate) struct MediaWriter {
    output: fs::File,
    identity: ObjectId,
    directory: ManagedDirectory,
    name: OsString,
    hash: Sha256,
    copied: u64,
    size: u64,
    tick: Instant,
}

impl MediaWriter {
    pub(crate) fn new(target: &Path, size: u64) -> Result<Self, WriteError> {
        let parent = target.parent().ok_or("暂存目录无效。")?;
        let directory = ManagedDirectory::open(parent)?;
        let name = target.file_name().ok_or("暂存文件名无效。")?.to_owned();
        let output = directory.child(&name, true)?;
        let identity = crate::local_media::grant::storage_identity_file(&output)?;
        Ok(Self {
            output,
            identity,
            directory,
            name,
            hash: Sha256::new(),
            copied: 0,
            size,
            tick: Instant::now(),
        })
    }

    pub(crate) fn append(&mut self, bytes: &[u8]) -> Result<bool, WriteError> {
        if bytes.is_empty() || bytes.len() as u64 > self.size - self.copied {
            return Err("素材大小已变化，请重新导入。".into());
        }
        self.output.write_all(bytes).map_err(write_error)?;
        self.hash.update(bytes);
        self.copied += bytes.len() as u64;
        let report = self.tick.elapsed().as_millis() >= 150;
        if report {
            self.tick = Instant::now();
        }
        Ok(report)
    }

    pub(crate) fn owner(&self) -> Result<OwnedMediaTemporary, String> {
        Ok(OwnedMediaTemporary {
            directory: self.directory.clone(),
            name: self.name.clone(),
            identity: self.identity.clone(),
            file: self.output.try_clone().map_err(|_| "无法核对暂存对象。")?,
        })
    }
    fn verify(self, target: &Path) -> Result<VerifiedMediaWrite, String> {
        self.verify_checked(target, || Ok(())).map_err(String::from)
    }
    pub(crate) fn verify_checked(
        mut self,
        target: &Path,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<VerifiedMediaWrite, WriteError> {
        check()?;
        self.output.sync_all().map_err(write_error)?;
        let expected = format!("{:x}", self.hash.clone().finalize());
        if crate::local_media::grant::storage_identity_file(&self.output)? != self.identity
            || crate::local_media::grant::storage_identity_path(target)? != self.identity
        {
            return Err("文件复制校验失败，原文件仍保留。".into());
        }
        self.output
            .seek(SeekFrom::Start(0))
            .map_err(|_| "无法核对暂存文件，请重新导入素材。")?;
        let mut hash = Sha256::new();
        let mut checked = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            check()?;
            let count = self
                .output
                .read(&mut buffer)
                .map_err(|_| "暂存文件核验失败，请重新导入素材。")?;
            if count == 0 {
                break;
            }
            checked = checked.saturating_add(count as u64);
            hash.update(&buffer[..count]);
        }
        let digest = format!("{:x}", hash.finalize());
        if self.copied != self.size
            || checked != self.size
            || digest != expected
            || crate::local_media::grant::storage_identity_file(&self.output)? != self.identity
            || crate::local_media::grant::storage_identity_path(target)? != self.identity
        {
            return Err("文件复制校验失败，原文件仍保留。".into());
        }
        Ok(VerifiedMediaWrite {
            sha256: digest,
            identity: self.identity,
            size: self.size,
            directory: self.directory,
            name: self.name,
            file: self.output,
        })
    }
}

pub(crate) struct VerifiedMediaWrite {
    pub sha256: String,
    pub identity: ObjectId,
    pub size: u64,
    directory: ManagedDirectory,
    name: OsString,
    file: fs::File,
}

pub(crate) struct OwnedMediaTemporary {
    directory: ManagedDirectory,
    name: OsString,
    identity: ObjectId,
    file: fs::File,
}
#[cfg(target_os = "macos")]
impl PublishedMedia {
    pub(crate) fn rollback(&self, target: &ManagedDirectory) {
        if self.created {
            let name = OsStr::new(&self.asset_id);
            if let Ok(file) = target.child(name, false) {
                crate::local_media::grant::managed_remove(
                    &target.file,
                    name,
                    &file,
                    &self.identity,
                );
            }
        }
    }
}
impl Drop for OwnedMediaTemporary {
    fn drop(&mut self) {
        crate::local_media::grant::managed_remove(
            &self.directory.file,
            &self.name,
            &self.file,
            &self.identity,
        );
    }
}

pub fn import_media(
    app: &tauri::AppHandle,
    source: &Path,
) -> Result<(PathBuf, String, String), String> {
    let cfg = config(app)?;
    let staging = directory(&cfg, "staging")?.join(format!("{}.part", uuid::Uuid::new_v4()));
    let _cleanup = Temporary(staging.clone());
    let digest = copy_verified(app, source, &staging, "导入素材")?;
    let extension = source
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    store_media(app, &cfg, &staging, digest, &extension)
}

fn store_media(
    app: &tauri::AppHandle,
    cfg: &StorageConfig,
    staging: &Path,
    digest: String,
    extension: &str,
) -> Result<(PathBuf, String, String), String> {
    let id = format!("{digest}.{extension}");
    if !valid_media_id(&id) {
        return Err("不支持的素材格式。".into());
    }
    let target = directory(cfg, "media")?.join(&id);
    if target.exists() {
        plain_path(&target)?;
        if media_sha256(&target)? != digest {
            return Err("已有托管素材校验失败，请检查工作目录。".into());
        }
    } else {
        fs::rename(staging, &target).map_err(|_| "无法完成素材导入。")?;
    }
    let target = target.canonicalize().map_err(|_| "无法定位已导入素材。")?;
    app.state::<StorageState>()
        .media_ids
        .lock()
        .map_err(lock_error)?
        .insert(id.clone());
    Ok((target, id, digest))
}

// WebView 的 File 不暴露原路径。每个拖入文件只写一份工作目录暂存副本。
pub(crate) struct DroppedMedia {
    writer: Mutex<MediaWriter>,
    staging: Temporary,
    pub name: String,
    pub workspace_id: String,
    _lease: fs::File,
}

impl tauri::Resource for DroppedMedia {}

impl DroppedMedia {
    pub fn finish(
        self,
        app: &tauri::AppHandle,
        extension: &str,
    ) -> Result<(PathBuf, String, String), String> {
        let cfg = config(app)?;
        if self.staging.0.parent() != Some(directory(&cfg, "staging")?.as_path()) {
            return Err("工作目录已切换，请重新导入。".into());
        }
        let writer = self.writer.into_inner().map_err(lock_error)?;
        let total = writer.size.saturating_mul(2);
        let digest = writer.verify(&self.staging.0)?.sha256;
        progress(app, "导入素材", total, total);
        store_media(app, &cfg, &self.staging.0, digest, extension)
    }
}

#[tauri::command]
pub async fn begin_media_drop(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    name: String,
    size: u64,
) -> Result<u32, String> {
    if size == 0 || name.contains(['/', '\\', '\0']) {
        return Err("请选择非空的本地媒体文件。".into());
    }
    crate::media_extension(Path::new(&name), crate::MEDIA_EXTENSIONS)?;
    let state = app.state::<StorageState>();
    let workspace = state.lock()?;
    let lease = operation_lease(&app)?;
    let path = directory(&config(&app)?, "staging")?.join(format!("{}.part", uuid::Uuid::new_v4()));
    let writer = MediaWriter::new(&path, size)?;
    progress(&app, "导入素材", 0, size.saturating_mul(2));
    Ok(webview.resources_table().add(DroppedMedia {
        writer: Mutex::new(writer),
        staging: Temporary(path),
        name,
        workspace_id: workspace.id.clone(),
        _lease: lease,
    }))
}

#[tauri::command]
pub async fn write_media_drop(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let id = request
        .headers()
        .get("x-drop-id")
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .ok_or("未找到导入的素材。")?;
    let transfer = webview
        .resources_table()
        .get::<DroppedMedia>(id)
        .map_err(|_| "素材导入已结束。")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("无法读取拖入的文件。".into());
    };
    let mut writer = transfer.writer.lock().map_err(lock_error)?;
    if writer.append(bytes)? {
        progress(
            webview.app_handle(),
            "导入素材",
            writer.copied,
            writer.size.saturating_mul(2),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_media_drop(webview: tauri::Webview, drop_id: u32) {
    // 完成导入时已取走资源，只有中途退出才需要清理。
    let _ = webview.resources_table().take::<DroppedMedia>(drop_id);
}

#[tauri::command]
pub async fn storage_info(
    app: tauri::AppHandle,
    verify_root: Option<bool>,
) -> Result<StorageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let _guard = state.lock()?;
        let _lease = operation_lease(&app)?;
        let config = config(&app)?;
        if verify_root == Some(true) {
            directory(&config, "projects")?;
            directory(&config, "media")?;
        }
        Ok(StorageInfo {
            config,
            created_workspace: state.created_workspace.load(Ordering::Relaxed),
        })
    })
    .await
    .map_err(|_| "无法读取工作目录。".to_string())?
}
#[tauri::command]
pub async fn choose_work_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("选择工作目录的存放位置")
            .blocking_pick_folder();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let parent = selected
            .into_path()
            .map_err(|_| "所选目录不可用。")?
            .canonicalize()
            .map_err(|_| "所选目录不存在。")?;
        let root = if parent.join(MARKER).exists() {
            parent
        } else {
            parent.join("LycheeCut")
        };
        *app.state::<StorageState>()
            .selected_root
            .lock()
            .map_err(lock_error)? = Some(root.clone());
        Ok(Some(clean_path(&root)))
    })
    .await
    .map_err(|_| "目录选择器运行失败。".to_string())?
}
#[tauri::command]
pub async fn change_work_directory(
    app: tauri::AppHandle,
    root: String,
    migrate: bool,
) -> Result<StorageChanged, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let _guard = state.lock()?;
        let _lease = operation_lease(&app)?;
        let _media = media_lease(&app, false)?;
        if app
            .state::<AppState>()
            .task
            .lock()
            .map_err(lock_error)?
            .is_some()
        {
            return Err("请先停止本地预览或导出，再更改工作目录。".into());
        }
        let selected = state
            .selected_root
            .lock()
            .map_err(lock_error)?
            .clone()
            .ok_or("请先选择新目录。")?;
        if clean_path(&selected) != root {
            return Err("请通过目录选择器选择新目录。".into());
        }
        let old = config(&app)?;
        for existing in old.roots() {
            let path = Path::new(existing)
                .canonicalize()
                .unwrap_or_else(|_| PathBuf::from(existing));
            if selected == path {
                return Err("请选择与已有工作目录不同的新位置。".into());
            }
            if selected.starts_with(&path) || path.starts_with(&selected) {
                return Err("新旧工作目录不能互相包含，请选择独立位置。".into());
            }
        }
        crate::local_media::invalidate(&app);
        prepare_root(&selected)?;
        let target = selected
            .canonicalize()
            .map_err(|_| "无法定位新工作目录。")?;
        let mut copied: Vec<(PathBuf, PathBuf, String)> = vec![];
        if migrate {
            let mut seen = HashSet::new();
            for previous in old.roots() {
                let source_root = Path::new(previous);
                // 已删除或未挂载的旧目录没有可迁移文件；登记保留，可由用户手动移除。
                if !source_root.exists() {
                    continue;
                }
                check_root(source_root)?;
                for category in ["media", "projects"] {
                    let source_dir = source_root.join(category);
                    plain_path(&source_dir)?;
                    for entry in
                        fs::read_dir(&source_dir).map_err(|_| "无法读取旧工作目录，迁移未完成。")?
                    {
                        let path = entry.map_err(|_| "无法读取旧工作文件。")?.path();
                        let name = path
                            .file_name()
                            .and_then(|v| v.to_str())
                            .ok_or("旧工作文件名无法识别。")?;
                        let valid = if category == "media" {
                            valid_media_id(name)
                        } else {
                            name.strip_suffix(".json")
                                .is_some_and(crate::project::valid_project_id)
                        };
                        if !valid {
                            continue;
                        }
                        plain_path(&path)?;
                        let key = format!("{category}/{name}");
                        // Active-root projects take precedence over older snapshots left by new-only switching.
                        if !seen.insert(key) {
                            continue;
                        }
                        let destination = target.join(category).join(name);
                        let staging = target
                            .join("staging")
                            .join(format!("{}.part", uuid::Uuid::new_v4()));
                        let _cleanup = Temporary(staging.clone());
                        let digest = copy_verified(&app, &path, &staging, "迁移文件（当前文件）")?;
                        if category == "media" && !name.starts_with(&digest) {
                            return Err("旧素材校验失败，迁移已停止，旧目录仍在使用。".into());
                        }
                        if destination.exists() {
                            plain_path(&destination)?;
                            if media_sha256(&destination)? != digest {
                                return Err(
                                    "目标目录存在不同内容的同名工程或素材，请选择空目录。".into()
                                );
                            }
                        } else {
                            fs::rename(&staging, &destination)
                                .map_err(|_| "无法写入迁移文件，旧目录仍在使用。")?;
                        }
                        copied.push((path, destination, digest));
                    }
                }
            }
        }
        let cfg = StorageConfig {
            schema_version: 1,
            active_root: clean_path(&target),
            previous_roots: old.roots().map(str::to_owned).collect(),
            cache_root: old.cache_root,
        };
        #[cfg(target_os = "macos")]
        crate::mcp::headless::revoke()?;
        #[cfg(target_os = "macos")]
        crate::mcp::headless::episode_join::revoke()?;
        #[cfg(target_os = "windows")]
        crate::mcp_windows::disconnect_editor();
        atomic_write(
            &config_path(&app)?,
            &serde_json::to_vec_pretty(&cfg).map_err(|_| "无法保存新目录设置。")?,
        )?;
        // Only exact verified files are removed, after the new root has been committed.
        // Old roots remain registered so failed cleanup and previously saved snapshots remain discoverable.
        let mut retained_files = 0;
        for (path, destination, digest) in copied {
            if plain_path(&path).is_err()
                || plain_path(&destination).is_err()
                || media_sha256(&path).ok().as_deref() != Some(&digest)
                || media_sha256(&destination).ok().as_deref() != Some(&digest)
                || fs::remove_file(&path).is_err()
            {
                retained_files += 1;
            }
        }
        *state.selected_root.lock().map_err(lock_error)? = None;
        Ok(StorageChanged {
            config: cfg,
            retained_files,
        })
    })
    .await
    .map_err(|_| "工作目录更改未完成，请检查磁盘连接。".to_string())?
}
fn without_previous_root(mut cfg: StorageConfig, root: &str) -> Result<StorageConfig, String> {
    if root == cfg.active_root {
        return Err("当前使用的工作目录不能从旧目录列表移除。".into());
    }
    if !cfg.previous_roots.iter().any(|path| path == root) {
        return Err("该目录不在旧目录列表中。".into());
    }
    cfg.previous_roots.retain(|path| path != root);
    Ok(cfg)
}
#[tauri::command]
pub async fn remove_previous_root(
    app: tauri::AppHandle,
    root: String,
) -> Result<StorageConfig, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let _guard = state.lock()?;
        let _lease = operation_lease(&app)?;
        if app
            .state::<AppState>()
            .task
            .lock()
            .map_err(lock_error)?
            .is_some()
        {
            return Err("请先停止本地预览或导出，再更改工作目录。".into());
        }
        let cfg = without_previous_root(config(&app)?, &root)?;
        #[cfg(target_os = "macos")]
        crate::mcp::headless::revoke()?;
        #[cfg(target_os = "macos")]
        crate::mcp::headless::episode_join::revoke()?;
        #[cfg(target_os = "windows")]
        crate::mcp_windows::disconnect_editor();
        atomic_write(
            &config_path(&app)?,
            &serde_json::to_vec_pretty(&cfg).map_err(|_| "无法保存工作目录设置。")?,
        )?;
        Ok(cfg)
    })
    .await
    .map_err(|_| "移除旧目录登记未完成，请检查磁盘连接。".to_string())?
}

#[cfg(test)]
mod media_import_tests {
    use super::*;

    #[test]
    fn chunks_are_verified_and_incomplete_copies_are_removed() {
        let path = std::env::temp_dir().join(format!("{}.part", uuid::Uuid::new_v4()));
        {
            let _cleanup = Temporary(path.clone());
            let mut writer = MediaWriter::new(&path, 3).unwrap();
            writer.append(b"ab").unwrap();
            assert!(writer.append(b"cd").is_err());
            assert!(writer.verify(&path).is_err());
        }
        assert!(!path.exists());
        let _cleanup = Temporary(path.clone());
        let mut writer = MediaWriter::new(&path, 3).unwrap();
        writer.append(b"a").unwrap();
        writer.append(b"bc").unwrap();
        assert_eq!(
            writer.verify(&path).unwrap().sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(fs::read(&path).unwrap(), b"abc");
    }

    #[test]
    fn modified_staging_file_cannot_be_imported() {
        let path = std::env::temp_dir().join(format!("{}.part", uuid::Uuid::new_v4()));
        let _cleanup = Temporary(path.clone());
        let mut writer = MediaWriter::new(&path, 3).unwrap();
        writer.append(b"abc").unwrap();
        fs::write(&path, b"xyz").unwrap();
        assert!(writer.verify(&path).is_err());
    }

    #[test]
    fn replacement_staging_file_is_rejected_even_with_the_same_bytes() {
        let path = std::env::temp_dir().join(format!("{}.part", uuid::Uuid::new_v4()));
        let previous = path.with_extension("previous.part");
        let _cleanup = Temporary(path.clone());
        let _previous_cleanup = Temporary(previous.clone());
        let mut writer = MediaWriter::new(&path, 3).unwrap();
        writer.append(b"abc").unwrap();
        fs::rename(&path, &previous).unwrap();
        fs::write(&path, b"abc").unwrap();

        assert!(writer.verify(&path).is_err());
    }

    #[test]
    fn available_space_requires_a_real_destination_directory() {
        let path = std::env::temp_dir();

        assert!(available_space(&path).unwrap() > 0);
        assert!(available_space(&path.join(uuid::Uuid::new_v4().to_string())).is_err());
    }

    #[test]
    fn publish_refuses_a_replaced_candidate_and_keeps_the_replacement() {
        let root = std::env::temp_dir().join(format!("media-publish-{}", uuid::Uuid::new_v4()));
        let staging_dir = root.join("staging");
        let media_dir = root.join("media");
        fs::create_dir_all(&staging_dir).unwrap();
        fs::create_dir_all(&media_dir).unwrap();
        let staging = staging_dir.join("candidate.part");
        let previous = staging_dir.join("previous.part");
        let mut writer = MediaWriter::new(&staging, 3).unwrap();
        writer.append(b"abc").unwrap();
        let verified = writer.verify(&staging).unwrap();
        let _owned = OwnedMediaTemporary {
            directory: verified.directory.clone(),
            name: verified.name.clone(),
            identity: verified.identity.clone(),
            file: verified.file.try_clone().unwrap(),
        };
        fs::rename(&staging, &previous).unwrap();
        fs::write(&staging, b"abc").unwrap();

        let result = publish_verified_media(
            &verified,
            &ManagedDirectory::open(&media_dir).unwrap(),
            "mp4",
            || Ok(()),
        );
        assert!(result.is_err());

        drop(_owned);
        assert_eq!(fs::read(&staging).unwrap(), b"abc");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn publish_never_overwrites_and_reuses_only_matching_content() {
        let root = std::env::temp_dir().join(format!("publish-race-{}", uuid::Uuid::new_v4()));
        let staging = root.join("staging");
        let media = root.join("media");
        fs::create_dir_all(&staging).unwrap();
        fs::create_dir(&media).unwrap();
        let part = staging.join("one.part");
        let mut writer = MediaWriter::new(&part, 3).unwrap();
        writer.append(b"abc").unwrap();
        let written = writer.verify(&part).unwrap();
        let target_dir = ManagedDirectory::open(&media).unwrap();
        let target = media.join(format!("{}.mp4", written.sha256));
        fs::write(&target, b"bad").unwrap();
        let publish = || publish_verified_media(&written, &target_dir, "mp4", || Ok(()));
        assert!(publish().is_err());
        assert_eq!(fs::read(&target).unwrap(), b"bad");
        fs::write(&target, b"abc").unwrap();
        assert_eq!(
            publish().unwrap().asset_id,
            format!("{}.mp4", written.sha256)
        );
        fs::remove_file(&target).unwrap();
        assert_eq!(fs::read(publish().unwrap().path).unwrap(), b"abc");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn changing_same_length_staging_bytes_or_destination_blocks_publication() {
        let root = std::env::temp_dir().join(format!("publish-change-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let part = root.join("one.part");
        let media = root.join("media");
        fs::create_dir(&media).unwrap();
        let mut writer = MediaWriter::new(&part, 3).unwrap();
        writer.append(b"abc").unwrap();
        let written = writer.verify(&part).unwrap();
        let target_dir = ManagedDirectory::open(&media).unwrap();
        fs::write(&part, b"xyz").unwrap();
        assert!(publish_verified_media(&written, &target_dir, "mp4", || Ok(())).is_err());
        fs::write(&part, b"abc").unwrap();
        fs::rename(&media, root.join("previous")).unwrap();
        fs::create_dir(&media).unwrap();
        assert!(publish_verified_media(&written, &target_dir, "mp4", || Ok(())).is_err());
        assert_eq!(fs::read_dir(&media).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn swapping_staging_after_hash_must_not_publish_an_unrelated_file() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("input.part");
        let folder = ManagedDirectory::open(&dir).unwrap();
        let mut writer = MediaWriter::new(&path, 3).unwrap();
        writer.append(b"abc").unwrap();
        let write = writer.verify(&path).unwrap();
        let target = dir.join(format!("{}.mp4", write.sha256));
        let calls = std::cell::Cell::new(0);
        let result = publish_verified_media(&write, &folder, "mp4", || {
            calls.set(calls.get() + 1);
            if calls.get() == 3 {
                fs::rename(&path, dir.join("original")).unwrap();
                fs::write(&path, b"xyz").unwrap();
            }
            Ok(())
        });
        assert!(result.is_err());
        assert!(!target.exists());
        assert_eq!(fs::read(&path).unwrap(), b"xyz");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quota_exhaustion_stops_the_entire_batch() {
        assert!(matches!(
            write_error(std::io::ErrorKind::QuotaExceeded.into()),
            WriteError::Full
        ));
    }

    #[test]
    fn changed_bytes_after_hash_never_poison_the_content_address() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("input.part");
        let folder = ManagedDirectory::open(&dir).unwrap();
        let mut writer = MediaWriter::new(&path, 3).unwrap();
        writer.append(b"abc").unwrap();
        let write = writer.verify(&path).unwrap();
        let target = dir.join(format!("{}.mp4", write.sha256));
        let calls = std::cell::Cell::new(0);
        let result = publish_verified_media(&write, &folder, "mp4", || {
            calls.set(calls.get() + 1);
            if calls.get() == 3 {
                fs::write(&path, b"xyz").unwrap();
            }
            Ok(())
        });
        assert!(result.is_err());
        assert!(!target.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn corrupt_new_clone_is_removed_and_a_foreign_replacement_is_preserved() {
        for replace in [false, true] {
            let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            fs::create_dir(&dir).unwrap();
            let path = dir.join("input.part");
            let folder = ManagedDirectory::open(&dir).unwrap();
            let mut writer = MediaWriter::new(&path, 3).unwrap();
            writer.append(b"abc").unwrap();
            let write = writer.verify(&path).unwrap();
            let target = dir.join(format!("{}.mp4", write.sha256));
            let done = std::cell::Cell::new(false);
            let result = publish_verified_media(&write, &folder, "mp4", || {
                if target.exists() && !done.replace(true) {
                    if replace {
                        fs::rename(&target, dir.join("old")).unwrap();
                    }
                    fs::write(&target, b"xyz").unwrap();
                }
                Ok(())
            });
            assert!(result.is_err());
            assert_eq!(target.exists(), replace);
            if replace {
                assert_eq!(fs::read(target).unwrap(), b"xyz");
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }
}
