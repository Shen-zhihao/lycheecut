//! 当前工作目录中的可重建缓存，资源类别决定固定目录。
use crate::{
    local_media::grant,
    storage::{self, StorageConfig, StorageState},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tauri::Manager;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CacheResource {
    MediaProcessing,
    MediaPreview,
    TemplatePackages,
    SceneIndex,
}

impl CacheResource {
    fn contains_file(self, relative: &Path) -> bool {
        let Some(parts) = relative
            .iter()
            .map(|part| part.to_str())
            .collect::<Option<Vec<_>>>()
        else {
            return false;
        };
        match (self, parts.as_slice()) {
            (Self::MediaProcessing, [entry, "output.mp4" | "manifest.json"]) => {
                entry.strip_prefix("entry-").is_some_and(is_digest)
            }
            (Self::MediaProcessing, [entry, "leases", file]) => {
                entry.strip_prefix("entry-").is_some_and(is_digest)
                    && file
                        .strip_suffix(".lease")
                        .and_then(|name| name.split_once('-'))
                        .is_some_and(|(process, id)| {
                            process.parse::<u32>().is_ok() && uuid::Uuid::parse_str(id).is_ok()
                        })
            }
            (Self::MediaProcessing, ["capabilities", file]) => {
                file.strip_suffix(".json").is_some_and(is_digest)
            }
            (Self::MediaPreview | Self::SceneIndex, [file]) => {
                file.strip_suffix(".json").is_some_and(is_digest)
            }
            (Self::TemplatePackages, [id, hash, file]) => {
                crate::templates::valid_id(id)
                    && is_digest(hash)
                    && [
                        "manifest.json",
                        "params.schema.json",
                        "template.js",
                        "template.css",
                        "icons.js",
                    ]
                    .contains(file)
            }
            (Self::TemplatePackages, [id, hash, "assets", assets @ ..]) => {
                crate::templates::valid_id(id)
                    && is_digest(hash)
                    && !assets.is_empty()
                    && assets.iter().all(|name| !name.starts_with('.'))
                    && relative
                        .extension()
                        .and_then(|extension| extension.to_str())
                        .is_some_and(|extension| {
                            [
                                "js", "css", "json", "ttf", "otf", "woff", "woff2", "txt", "svg",
                                "png", "jpg", "jpeg", "webp",
                            ]
                            .contains(&extension.to_ascii_lowercase().as_str())
                        })
            }
            _ => false,
        }
    }

    fn contains_directory(self, relative: &Path) -> bool {
        let Some(parts) = relative
            .iter()
            .map(|part| part.to_str())
            .collect::<Option<Vec<_>>>()
        else {
            return false;
        };
        match (self, parts.as_slice()) {
            (Self::MediaProcessing, ["capabilities"]) => true,
            (Self::MediaProcessing, [entry] | [entry, "leases"]) => {
                entry.strip_prefix("entry-").is_some_and(is_digest)
            }
            (Self::TemplatePackages, [id]) => crate::templates::valid_id(id),
            (Self::TemplatePackages, [id, hash]) => {
                crate::templates::valid_id(id) && is_digest(hash)
            }
            (Self::TemplatePackages, [id, hash, "assets", assets @ ..]) => {
                crate::templates::valid_id(id)
                    && is_digest(hash)
                    && assets.iter().all(|name| !name.starts_with('.'))
            }
            _ => false,
        }
    }

    fn entry_directory(self, relative: &Path) -> Option<PathBuf> {
        let parts = relative
            .iter()
            .map(|part| part.to_str())
            .collect::<Option<Vec<_>>>()?;
        match (self, parts.as_slice()) {
            (Self::MediaProcessing, [entry, ..])
                if entry.strip_prefix("entry-").is_some_and(is_digest) =>
            {
                Some(PathBuf::from(entry))
            }
            (Self::TemplatePackages, [id, hash, ..])
                if crate::templates::valid_id(id) && is_digest(hash) =>
            {
                Some(PathBuf::from(id).join(hash))
            }
            _ => None,
        }
    }
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

const SCOPE_CHANGED: &str = "工作区或缓存已变化，请重新统计后再清理。";
const CACHE_CHANGED: &str = "缓存文件或目录已变化，请重新统计。";

fn plain_directory(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("缓存目录无效，请检查工作目录。".into());
    }
    for parent in path.ancestors().take_while(|path| path.is_absolute()) {
        storage::plain_path(parent)?;
    }
    if !path.is_dir() {
        return Err("缓存目录不可用，请检查工作目录后重新统计。".into());
    }
    Ok(())
}

fn digest(value: &impl Serialize) -> Result<String, String> {
    // ObjectId 含 u128，直接序列化到字节，避免经 JSON Value 转换时丢失精度。
    let bytes = serde_json::to_vec(value).map_err(|_| CACHE_CHANGED)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

struct CacheLocation<'a> {
    config: &'a StorageConfig,
    owner: &'a str,
    cache: PathBuf,
    workspace_id: grant::ObjectId,
    cache_id: grant::ObjectId,
}

impl<'a> CacheLocation<'a> {
    fn open(config: &'a StorageConfig, owner: &'a str) -> Result<Self, String> {
        let root = Path::new(&config.active_root);
        plain_directory(root)?;
        let workspace_id = grant::workspace_identity(root)?;
        let cache = storage::directory(config, "cache")?;
        plain_directory(&cache)?;
        let cache_id = grant::storage_identity_path(&cache)?;
        Ok(Self {
            config,
            owner,
            cache,
            workspace_id,
            cache_id,
        })
    }

    fn check(&self) -> Result<(), String> {
        let root = Path::new(&self.config.active_root);
        plain_directory(root)?;
        storage::check_root(root)?;
        plain_directory(&self.cache)?;
        if grant::workspace_identity(root)? != self.workspace_id
            || grant::storage_identity_path(&self.cache)? != self.cache_id
        {
            return Err(SCOPE_CHANGED.into());
        }
        Ok(())
    }

    fn directory(&self, resource: CacheResource) -> Result<PathBuf, String> {
        Ok(match resource {
            CacheResource::MediaProcessing => self.cache.join("media-prepared"),
            CacheResource::MediaPreview => self.cache.join("media-visuals"),
            CacheResource::TemplatePackages => self.cache.join("templates"),
            CacheResource::SceneIndex => {
                if self.owner.is_empty() {
                    return Err(SCOPE_CHANGED.into());
                }
                // 共享缓存根下，同名重建的工作目录不能继承原索引。同一目录跨会话可复用。
                let key = digest(&(&self.workspace_id, self.owner))?;
                self.cache.join(format!("scene-index-{key}"))
            }
        })
    }

    fn collect(&self, resource: CacheResource) -> Result<CacheDirectory, String> {
        let mut result = collect_cache_directory(resource, &self.directory(resource)?)?;
        if matches!(resource, CacheResource::MediaProcessing) {
            let speech = collect_cache_directory(
                CacheResource::MediaPreview,
                &self
                    .cache
                    .join(crate::speech_cache::owner_directory(self.owner)),
            )?;
            result.bytes = result
                .bytes
                .checked_add(speech.bytes)
                .ok_or("缓存大小超出统计范围。")?;
            result.folders.extend(speech.folders);
            result.preserved.extend(speech.preserved);
        }
        Ok(result)
    }

    fn scene_snapshot(&self, session: &str) -> Result<SceneSnapshot, String> {
        let entries = if session.is_empty() {
            Err(SCOPE_CHANGED.into())
        } else {
            self.collect(CacheResource::SceneIndex)
        };
        // 清理确认只在本次会话有效。绑定实际目录和有序清单，确认期间替换同名文件也要重新统计。
        let scope = digest(&(
            session,
            self.owner,
            &self.config.active_root,
            &self.config.cache_root,
            &self.cache,
            &self.workspace_id,
            &self.cache_id,
            entries.as_ref().ok().map(|entries| &entries.folders),
        ))?;
        Ok(SceneSnapshot { scope, entries })
    }

    fn inventory(&self, session: &str) -> Result<CacheInventory, String> {
        let mut resources = [
            CacheResource::MediaProcessing,
            CacheResource::MediaPreview,
            CacheResource::TemplatePackages,
        ]
        .into_iter()
        .map(|resource| CacheUsage::new(resource, self.collect(resource)))
        .collect::<Vec<_>>();
        let scene = self.scene_snapshot(session)?;
        resources.push(CacheUsage::new(CacheResource::SceneIndex, scene.entries));
        self.check()?;
        Ok(CacheInventory {
            root: self.config.active_root.clone(),
            resources,
            scope: scene.scope,
        })
    }

    fn clear(
        &self,
        resource: CacheResource,
        session: &str,
        expected_scope: Option<&str>,
    ) -> Result<CacheClearResult, String> {
        let scenes = matches!(resource, CacheResource::SceneIndex);
        // 旧客户端仅有 expectedRoot，仍可清理原有三类，不可借此清理索引。
        let entries = if scenes || expected_scope.is_some() {
            let expected = expected_scope
                .filter(|scope| is_digest(scope))
                .ok_or(SCOPE_CHANGED)?;
            let scene = self.scene_snapshot(session)?;
            if session.is_empty() || expected != scene.scope {
                return Err(SCOPE_CHANGED.into());
            }
            if scenes {
                scene.entries?
            } else {
                self.collect(resource)?
            }
        } else {
            self.collect(resource)?
        };
        self.check()?;
        Ok(clear_collected(entries))
    }
}

struct SceneSnapshot {
    scope: String,
    entries: Result<CacheDirectory, String>,
}

pub(crate) fn scene_index_directory(config: &StorageConfig, owner: &str) -> Option<PathBuf> {
    if owner.is_empty() {
        return None;
    }
    let location = CacheLocation::open(config, owner).ok()?;
    let path = location.directory(CacheResource::SceneIndex).ok()?;
    #[cfg(unix)]
    let created =
        std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(&path);
    #[cfg(windows)]
    let created = fs::create_dir(&path);
    if let Err(error) = created {
        if error.kind() != ErrorKind::AlreadyExists {
            return None;
        }
    }
    plain_directory(&path).ok()?;
    location.check().ok()?;
    Some(path)
}

#[derive(Serialize)]
pub struct CacheInventory {
    root: String,
    resources: Vec<CacheUsage>,
    scope: String,
}

#[derive(Serialize)]
struct CacheUsage {
    resource: CacheResource,
    bytes: Option<u64>,
    error: Option<String>,
}

impl CacheUsage {
    fn new(resource: CacheResource, entries: Result<CacheDirectory, String>) -> Self {
        match entries {
            Ok(entries) => Self {
                resource,
                bytes: Some(entries.bytes),
                error: None,
            },
            Err(error) => Self {
                resource,
                bytes: None,
                error: Some(error),
            },
        }
    }
}

#[derive(Default, Serialize)]
pub struct CacheClearResult {
    removed_bytes: u64,
    failed_entries: u64,
}

#[derive(Default)]
struct CacheDirectory {
    folders: Vec<CacheFolder>,
    bytes: u64,
    preserved: HashSet<PathBuf>,
}

#[derive(Serialize)]
struct CacheFolder {
    directory: CacheEntry,
    files: Vec<CacheEntry>,
    remove_when_empty: bool,
}

// 只保存身份和状态。大量索引不能在统计与清理之间一直占用文件描述符。
#[derive(PartialEq, Eq, Serialize)]
struct CacheEntry {
    path: PathBuf,
    identity: grant::ObjectId,
    bytes: u64,
    modified: i128,
    changed: i128,
}

impl CacheEntry {
    fn read(path: &Path, file: &File) -> Result<Self, String> {
        let metadata = file.metadata().map_err(|_| CACHE_CHANGED)?;
        #[cfg(unix)]
        let (modified, changed) = {
            use std::os::unix::fs::MetadataExt;
            (
                metadata.mtime() as i128 * 1_000_000_000 + metadata.mtime_nsec() as i128,
                metadata.ctime() as i128 * 1_000_000_000 + metadata.ctime_nsec() as i128,
            )
        };
        #[cfg(windows)]
        let (modified, changed) = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                FileBasicInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO,
            };
            let mut info = FILE_BASIC_INFO::default();
            // SAFETY: 从已打开的句柄读取写入与状态变化时间，结构大小与查询类型一致。
            if unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    std::ptr::addr_of_mut!(info).cast(),
                    std::mem::size_of::<FILE_BASIC_INFO>() as u32,
                )
            } == 0
            {
                return Err(CACHE_CHANGED.into());
            }
            (info.LastWriteTime as i128, info.ChangeTime as i128)
        };
        Ok(Self {
            path: path.to_owned(),
            identity: grant::storage_identity_file(file)?,
            bytes: metadata.len(),
            modified,
            changed,
        })
    }

    fn open_directory(&self) -> Result<File, String> {
        plain_directory(&self.path)?;
        let parent = grant::open_storage_file(&self.path)?;
        if Self::read(&self.path, &parent)? != *self {
            return Err(CACHE_CHANGED.into());
        }
        Ok(parent)
    }

    fn remove_file(&self, directory: &Self, parent: &File) -> Result<(), String> {
        let name = self.path.file_name().ok_or(CACHE_CHANGED)?;
        let file = grant::managed_child(parent, name, false).map_err(|_| CACHE_CHANGED)?;
        if Self::read(&self.path, &file)? != *self
            || grant::storage_identity_path(&directory.path)? != directory.identity
            || !single_file(&file)?
        {
            return Err(CACHE_CHANGED.into());
        }
        grant::managed_remove(parent, name, &file, &self.identity);
        // managed_remove 在身份不符或系统拒绝删除时也会返回，不能直接记入已释放字节。
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if file.metadata().map_err(|_| CACHE_CHANGED)?.nlink() != 0 {
                return Err(CACHE_CHANGED.into());
            }
        }
        #[cfg(windows)]
        {
            drop(file);
            if !matches!(fs::symlink_metadata(&self.path), Err(error) if error.kind() == ErrorKind::NotFound)
            {
                return Err(CACHE_CHANGED.into());
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
fn single_file(file: &File) -> Result<bool, String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata().map_err(|_| CACHE_CHANGED)?;
    Ok(metadata.is_file() && metadata.nlink() == 1)
}

#[cfg(windows)]
fn single_file(file: &File) -> Result<bool, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: 在打开的文件句柄上只读查询链接数，输出为完整的系统结构。
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(CACHE_CHANGED.into());
    }
    Ok(file.metadata().map_err(|_| CACHE_CHANGED)?.is_file() && info.nNumberOfLinks == 1)
}

fn collect_cache_directory(
    resource: CacheResource,
    directory: &Path,
) -> Result<CacheDirectory, String> {
    match fs::symlink_metadata(directory) {
        Ok(_) => plain_directory(directory)?,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(CacheDirectory::default()),
        Err(_) => return Err("无法读取缓存，请检查磁盘连接与权限后重新统计。".into()),
    }
    let mut result = CacheDirectory::default();
    let mut pending = vec![directory.to_path_buf()];
    while let Some(current) = pending.pop() {
        let parent = grant::open_storage_file(&current)?;
        let folder = CacheEntry::read(&current, &parent)?;
        let mut files = Vec::new();
        for entry in
            fs::read_dir(&current).map_err(|_| "无法读取缓存，请检查磁盘连接与权限后重新统计。")?
        {
            let entry = entry.map_err(|_| "缓存文件读取失败，请重新统计。")?;
            let path = entry.path();
            storage::plain_path(&path)?;
            let relative = path
                .strip_prefix(directory)
                .map_err(|_| "缓存文件位置无效。")?;
            if entry.file_type().map_err(|_| CACHE_CHANGED)?.is_dir() {
                if resource.contains_directory(relative) {
                    pending.push(path);
                    continue;
                }
            } else if resource.contains_file(relative) {
                let file = grant::managed_child(&parent, &entry.file_name(), false)
                    .map_err(|_| CACHE_CHANGED)?;
                if single_file(&file)? {
                    let observed = CacheEntry::read(&path, &file)?;
                    result.bytes = result
                        .bytes
                        .checked_add(observed.bytes)
                        .ok_or("缓存大小超出统计范围。")?;
                    files.push(observed);
                    continue;
                }
                if resource.entry_directory(relative).is_none() {
                    result.preserved.insert(path);
                    continue;
                }
            }
            if let Some(entry) = resource.entry_directory(relative) {
                result.preserved.insert(directory.join(entry));
            }
        }
        folder.open_directory()?;
        if matches!(resource, CacheResource::SceneIndex) {
            files.sort_unstable_by(|left, right| left.path.cmp(&right.path));
        }
        result.folders.push(CacheFolder {
            directory: folder,
            files,
            remove_when_empty: current != directory,
        });
    }
    Ok(result)
}

fn clear_collected(cache: CacheDirectory) -> CacheClearResult {
    let mut result = CacheClearResult {
        failed_entries: cache.preserved.len() as u64,
        ..CacheClearResult::default()
    };
    let mut empty_candidates = Vec::new();
    for folder in cache.folders {
        let directory = &folder.directory;
        if cache
            .preserved
            .iter()
            .any(|entry| directory.path.starts_with(entry))
        {
            continue;
        }
        let Ok(parent) = directory.open_directory() else {
            result.failed_entries += folder.files.len().max(1) as u64;
            continue;
        };
        for file in folder.files {
            if file.remove_file(directory, &parent).is_ok() {
                result.removed_bytes += file.bytes;
            } else {
                result.failed_entries += 1;
            }
        }
        if folder.remove_when_empty {
            empty_candidates.push(folder.directory);
        }
    }
    // 子项移除会改变目录时间。只回收身份仍一致的已识别空子目录，始终保留各资源根。
    for folder in empty_candidates.into_iter().rev() {
        if plain_directory(&folder.path).is_err()
            || grant::storage_identity_path(&folder.path).as_ref() != Ok(&folder.identity)
        {
            result.failed_entries += 1;
            continue;
        }
        if let Err(error) = fs::remove_dir(&folder.path) {
            if error.kind() != ErrorKind::DirectoryNotEmpty {
                result.failed_entries += 1;
            }
        }
    }
    result
}

#[tauri::command]
pub async fn cache_info(app: tauri::AppHandle) -> Result<CacheInventory, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let workspace = state.lock()?;
        let _operation = storage::operation_lease(&app)?;
        let _media = storage::media_lease(&app, true)?;
        let config = storage::config(&app)?;
        CacheLocation::open(&config, &workspace.owner)?.inventory(&workspace.id)
    })
    .await
    .map_err(|_| "缓存统计未完成，请重新统计。".to_string())?
}

#[tauri::command]
pub async fn clear_cache(
    app: tauri::AppHandle,
    resource: CacheResource,
    expected_root: String,
    expected_scope: Option<String>,
) -> Result<CacheClearResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let workspace = state.lock()?;
        let _operation = storage::operation_lease(&app)?;
        let _media = storage::media_lease(&app, false)?;
        let config = storage::config(&app)?;
        if config.active_root != expected_root {
            return Err("工作目录已变化，请重新统计后再清理。".into());
        }
        CacheLocation::open(&config, &workspace.owner)?.clear(
            resource,
            &workspace.id,
            expected_scope.as_deref(),
        )
    })
    .await
    .map_err(|_| "缓存清理未完成，请重新统计后重试。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::{
        clear_collected, collect_cache_directory, scene_index_directory, CacheClearResult,
        CacheLocation, CacheResource, StorageConfig,
    };
    use serde_json::json;
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    fn cache_resource_bytes(resource: CacheResource, directory: &Path) -> Result<u64, String> {
        Ok(collect_cache_directory(resource, directory)?.bytes)
    }

    fn clear_cache_directory(
        resource: CacheResource,
        directory: &Path,
    ) -> Result<CacheClearResult, String> {
        collect_cache_directory(resource, directory).map(clear_collected)
    }

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("lycheecut-cache-cleanup-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("创建临时测试目录");
            Self(path.canonicalize().unwrap())
        }

        fn config(&self) -> StorageConfig {
            let workspace = self.0.join("workspace");
            fs::create_dir(&workspace).unwrap();
            fs::write(
                workspace.join(".likeai-workspace.json"),
                "cutcraft-workspace-v1",
            )
            .unwrap();
            serde_json::from_value(json!({
                "schema_version": 1,
                "active_root": workspace,
                "previous_roots": [],
                "cache_root": self.0.join("shared-cache")
            }))
            .unwrap()
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn resources_map_only_to_known_cache_directories() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let location = CacheLocation::open(&config, "alice").unwrap();
        for (resource, name) in [
            (CacheResource::MediaProcessing, "media-prepared"),
            (CacheResource::MediaPreview, "media-visuals"),
            (CacheResource::TemplatePackages, "templates"),
        ] {
            assert_eq!(
                location.directory(resource).unwrap(),
                location.cache.join(name)
            );
        }
        let scenes = location.directory(CacheResource::SceneIndex).unwrap();
        assert!(scenes.starts_with(&location.cache));
        assert!(super::is_digest(
            scenes
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .strip_prefix("scene-index-")
                .unwrap()
        ));
        assert!(!scenes.exists());
        assert!(serde_json::from_str::<CacheResource>(r#""../../media""#).is_err());
    }

    #[test]
    fn counts_nested_regular_files() {
        let directory = TestDirectory::new();
        let entry = directory.0.join(format!("entry-{}", "a".repeat(64)));
        fs::create_dir_all(&entry).expect("创建缓存条目目录");
        fs::write(entry.join("manifest.json"), b"abc").expect("创建缓存索引");
        fs::write(entry.join("output.mp4"), b"wxyz").expect("创建媒体处理缓存");

        assert_eq!(
            cache_resource_bytes(CacheResource::MediaProcessing, &directory.0)
                .expect("统计缓存大小"),
            7
        );
    }

    #[test]
    fn clears_selected_cache_and_preserves_other_resources() {
        let directory = TestDirectory::new();
        let selected = directory.0.join("cache/media-prepared");
        let entry = selected.join(format!("entry-{}", "a".repeat(64)));
        fs::create_dir_all(&entry).expect("创建所选缓存目录");
        fs::write(entry.join("output.mp4"), b"remove").expect("创建待清理缓存");
        for name in ["media", "projects", "tasks", "cache/media-visuals"] {
            let sibling = directory.0.join(name);
            fs::create_dir_all(&sibling).expect("创建其他资源目录");
            fs::write(sibling.join("keep.bin"), b"keep").expect("创建保留资源");
        }

        let result =
            clear_cache_directory(CacheResource::MediaProcessing, &selected).expect("清理指定缓存");
        assert_eq!(result.removed_bytes, 6);
        assert_eq!(result.failed_entries, 0);
        assert!(selected.is_dir());
        assert_eq!(
            fs::read_dir(&selected).expect("读取清空后的目录").count(),
            0
        );
        for name in ["media", "projects", "tasks", "cache/media-visuals"] {
            assert_eq!(
                fs::read(directory.0.join(name).join("keep.bin")).expect("读取保留资源"),
                b"keep"
            );
        }
    }

    #[test]
    fn absent_cache_is_empty_and_cleanup_is_repeatable() {
        let directory = TestDirectory::new();
        let absent = directory.0.join("absent");
        assert_eq!(
            cache_resource_bytes(CacheResource::MediaProcessing, &absent).expect("统计缺省缓存"),
            0
        );
        assert_eq!(
            clear_cache_directory(CacheResource::MediaProcessing, &absent)
                .expect("清理缺省缓存")
                .removed_bytes,
            0
        );
        assert_eq!(
            clear_cache_directory(CacheResource::MediaProcessing, &absent)
                .expect("再次清理")
                .removed_bytes,
            0
        );
    }

    #[test]
    fn preserves_unrecognized_files_saved_inside_a_cache_directory() {
        let directory = TestDirectory::new();
        let cache = directory.0.join("cache");
        fs::create_dir_all(&cache).expect("创建缓存目录");
        fs::write(cache.join("my-finished-video.mp4"), b"finished").expect("创建用户保存的成片");

        assert_eq!(
            cache_resource_bytes(CacheResource::MediaProcessing, &cache).expect("统计可清理缓存"),
            0
        );
        let result =
            clear_cache_directory(CacheResource::MediaProcessing, &cache).expect("清理已识别缓存");
        assert_eq!(result.removed_bytes, 0);
        assert_eq!(result.failed_entries, 0);
        assert_eq!(
            fs::read(cache.join("my-finished-video.mp4")).expect("保留用户保存的成片"),
            b"finished"
        );
    }

    #[test]
    fn clearing_speech_only_affects_the_current_owner() {
        let dir = TestDirectory::new();
        let first = dir.0.join(crate::speech_cache::owner_directory("alice"));
        let second = dir.0.join(crate::speech_cache::owner_directory("bob"));
        let name = format!("{}.json", "b".repeat(64));
        for path in [&first, &second] {
            fs::create_dir(path).unwrap();
            fs::write(path.join(&name), b"speech").unwrap();
        }
        clear_cache_directory(CacheResource::MediaPreview, &first).unwrap();
        assert!(!first.join(&name).exists());
        assert!(second.join(&name).exists());
    }

    #[test]
    fn inventory_and_cleanup_keep_scene_index_separate_from_legacy_resources() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let location = CacheLocation::open(&config, "alice").unwrap();
        let scenes = scene_index_directory(&config, "alice").unwrap();
        let other = scene_index_directory(&config, "bob").unwrap();
        let speech = location
            .cache
            .join(crate::speech_cache::owner_directory("alice"));
        let preview = location.directory(CacheResource::MediaPreview).unwrap();
        let name = format!("{}.json", "f".repeat(64));
        for folder in [&scenes, &other, &speech, &preview] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join(&name), b"index").unwrap();
        }
        fs::write(scenes.join(format!("{}.json", "b".repeat(64))), b"two").unwrap();
        fs::write(scenes.join("keep.json"), b"user").unwrap();
        fs::create_dir(scenes.join("my-folder")).unwrap();
        fs::write(scenes.join("my-folder").join(&name), b"user").unwrap();
        let stats = location.inventory("session").unwrap();
        assert!(super::is_digest(&stats.scope));
        assert_eq!(
            serde_json::to_value(&stats).unwrap(),
            json!({
                "root": config.active_root,
                "scope": stats.scope,
                "resources": [
                    {"resource":"media_processing", "bytes":5, "error":null},
                    {"resource":"media_preview", "bytes":5, "error":null},
                    {"resource":"template_packages", "bytes":0, "error":null},
                    {"resource":"scene_index", "bytes":8, "error":null}
                ]
            })
        );
        let legacy = location
            .clear(CacheResource::MediaProcessing, "session", None)
            .unwrap();
        assert_eq!(legacy.removed_bytes, 5);
        assert!(!speech.join(&name).exists());
        assert!(scenes.join(&name).exists());
        let resource = serde_json::from_str::<CacheResource>(r#""scene_index""#).unwrap();
        let result = location
            .clear(resource, "session", Some(&stats.scope))
            .unwrap();
        assert_eq!((result.removed_bytes, result.failed_entries), (8, 0));
        assert_eq!(location.collect(resource).unwrap().bytes, 0);
        assert!(scenes.is_dir() && !scenes.join(&name).exists());
        assert_eq!(fs::read(scenes.join("keep.json")).unwrap(), b"user");
        assert_eq!(
            fs::read(scenes.join("my-folder").join(&name)).unwrap(),
            b"user"
        );
        assert!(other.join(&name).exists() && preview.join(&name).exists());
    }

    #[test]
    fn scene_cleanup_requires_the_original_session_owner_and_cache() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let scenes = scene_index_directory(&config, "alice").unwrap();
        let name = format!("{}.json", "a".repeat(64));
        fs::write(scenes.join(&name), b"index").unwrap();
        let location = CacheLocation::open(&config, "alice").unwrap();
        let scope = location.inventory("session").unwrap().scope;
        let resource = CacheResource::SceneIndex;
        let inactive = location.inventory("").unwrap();
        assert!(inactive.resources[3].bytes.is_none());
        assert!(location.clear(resource, "", Some(&inactive.scope)).is_err());
        assert!(scene_index_directory(&config, "").is_none());
        for invalid in [None, Some(""), Some("forged")] {
            assert!(location.clear(resource, "session", invalid).is_err());
        }
        assert!(location.clear(resource, "another", Some(&scope)).is_err());
        assert_eq!(scene_index_directory(&config, "alice").unwrap(), scenes);
        let other = scene_index_directory(&config, "bob").unwrap().join(&name);
        fs::write(&other, b"other").unwrap();
        assert!(CacheLocation::open(&config, "bob")
            .unwrap()
            .clear(resource, "session", Some(&scope))
            .is_err());
        assert_eq!(fs::read(other).unwrap(), b"other");
        let mut changed = config.clone();
        changed.cache_root = None;
        let alternative = scene_index_directory(&changed, "alice")
            .unwrap()
            .join(&name);
        fs::write(&alternative, b"other").unwrap();
        assert!(CacheLocation::open(&changed, "alice")
            .unwrap()
            .clear(resource, "session", Some(&scope))
            .is_err());
        assert_eq!(fs::read(alternative).unwrap(), b"other");
        // 连索引目录本身一起搬回同名新缓存根，仅缓存根身份变化。
        let saved = dir.0.join("old-cache");
        fs::rename(&location.cache, &saved).unwrap();
        fs::create_dir(&location.cache).unwrap();
        fs::rename(saved.join(scenes.file_name().unwrap()), &scenes).unwrap();
        assert!(CacheLocation::open(&config, "alice")
            .unwrap()
            .clear(resource, "session", Some(&scope))
            .is_err());
        assert_eq!(fs::read(scenes.join(&name)).unwrap(), b"index");
    }

    #[test]
    fn missing_scene_directory_is_not_created_by_inventory_and_new_files_need_fresh_confirmation() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let location = CacheLocation::open(&config, "alice").unwrap();
        let resource = CacheResource::SceneIndex;
        let empty = location.inventory("session").unwrap();
        let path = location.directory(resource).unwrap();
        assert_eq!(empty.resources[3].bytes, Some(0));
        assert!(!path.exists());
        assert_eq!(
            location
                .clear(resource, "session", Some(&empty.scope))
                .unwrap()
                .removed_bytes,
            0
        );
        assert!(!path.exists());
        let file = scene_index_directory(&config, "alice")
            .unwrap()
            .join(format!("{}.json", "c".repeat(64)));
        fs::write(&file, b"index").unwrap();
        assert!(location
            .clear(resource, "session", Some(&empty.scope))
            .is_err());
        let scope = location.inventory("session").unwrap().scope;
        assert_eq!(
            location
                .clear(resource, "session", Some(&scope))
                .unwrap()
                .removed_bytes,
            5
        );
        fs::write(&file, b"other").unwrap();
        assert!(location.clear(resource, "session", Some(&scope)).is_err());
        assert_eq!(fs::read(file).unwrap(), b"other");
    }

    #[test]
    fn recreated_workspace_cannot_reuse_an_index_or_confirmation_in_shared_cache() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let original = scene_index_directory(&config, "alice").unwrap();
        let name = format!("{}.json", "a".repeat(64));
        fs::write(original.join(&name), b"old").unwrap();
        let location = CacheLocation::open(&config, "alice").unwrap();
        let scope = location.inventory("session").unwrap().scope;
        fs::rename(&config.active_root, dir.0.join("old-workspace")).unwrap();
        let rebuilt = dir.config();
        assert_eq!(rebuilt.active_root, config.active_root);
        assert_eq!(rebuilt.cache_root, config.cache_root);
        let fresh = scene_index_directory(&rebuilt, "alice").unwrap();
        assert_ne!(original, fresh);
        fs::write(fresh.join(&name), b"new").unwrap();
        let current = CacheLocation::open(&rebuilt, "alice").unwrap();
        for target in [&location, &current] {
            assert!(target
                .clear(CacheResource::SceneIndex, "session", Some(&scope))
                .is_err());
        }
        assert_eq!(fs::read(original.join(&name)).unwrap(), b"old");
        assert_eq!(fs::read(fresh.join(&name)).unwrap(), b"new");
    }

    #[test]
    fn scene_cleanup_skips_replaced_folders_files_and_in_place_changes() {
        for change in [
            "directory",
            "file",
            "contents",
            "hard-link",
            "directory-contents",
        ] {
            let dir = TestDirectory::new();
            let config = dir.config();
            let scenes = scene_index_directory(&config, "alice").unwrap();
            let file = scenes.join(format!("{}.json", "d".repeat(64)));
            fs::write(&file, b"index").unwrap();
            let location = CacheLocation::open(&config, "alice").unwrap();
            let resource = CacheResource::SceneIndex;
            let snapshot = location.scene_snapshot("session").unwrap();
            let saved = dir.0.join("original");
            match change {
                "directory" => {
                    fs::rename(&scenes, &saved).unwrap();
                    fs::create_dir(&scenes).unwrap();
                    fs::write(&file, b"other").unwrap();
                }
                "file" => {
                    fs::rename(&file, &saved).unwrap();
                    fs::write(&file, b"other").unwrap();
                }
                "contents" => {
                    fs::write(&file, b"other").unwrap();
                    fs::File::options()
                        .write(true)
                        .open(&file)
                        .unwrap()
                        .set_modified(std::time::SystemTime::UNIX_EPOCH)
                        .unwrap();
                }
                "hard-link" => fs::hard_link(&file, &saved).unwrap(),
                _ => fs::write(scenes.join("keep.json"), b"user").unwrap(),
            }
            let expected = fs::read(&file).unwrap();
            assert!(
                location
                    .clear(resource, "session", Some(&snapshot.scope))
                    .is_err(),
                "{change}"
            );
            let cleared = clear_collected(snapshot.entries.unwrap());
            assert_eq!(
                (cleared.removed_bytes, cleared.failed_entries),
                (0, 1),
                "{change}"
            );
            assert_eq!(fs::read(&file).unwrap(), expected, "{change}");
        }
    }

    #[test]
    fn hard_links_are_not_counted_or_removed_and_normal_files_can_still_be_cleared() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let scenes = scene_index_directory(&config, "alice").unwrap();
        let source = dir.0.join("source.json");
        fs::write(&source, b"source").unwrap();
        let link = scenes.join(format!("{}.json", "b".repeat(64)));
        fs::hard_link(&source, &link).unwrap();
        let index = scenes.join(format!("{}.json", "f".repeat(64)));
        fs::write(&index, b"index").unwrap();
        let entries = collect_cache_directory(CacheResource::SceneIndex, &scenes).unwrap();
        assert_eq!(entries.bytes, 5);
        let cleared = clear_collected(entries);
        assert_eq!((cleared.removed_bytes, cleared.failed_entries), (5, 1));
        assert!(!index.exists());
        assert_eq!(fs::read(&link).unwrap(), b"source");
        assert_eq!(fs::read(&source).unwrap(), b"source");
    }

    #[cfg(unix)]
    #[test]
    fn linked_scene_folder_is_never_followed_and_does_not_block_legacy_statistics() {
        let dir = TestDirectory::new();
        let config = dir.config();
        let scenes = scene_index_directory(&config, "alice").unwrap();
        let location = CacheLocation::open(&config, "alice").unwrap();
        let file = format!("{}.json", "d".repeat(64));
        fs::write(scenes.join(&file), b"index").unwrap();
        let entries = location.collect(CacheResource::SceneIndex).unwrap();
        let other = dir.0.join("originals");
        fs::rename(&scenes, &other).unwrap();
        std::os::unix::fs::symlink(&other, &scenes).unwrap();
        let cleared = clear_collected(entries);
        assert_eq!((cleared.removed_bytes, cleared.failed_entries), (0, 1));
        let inventory = location.inventory("session").unwrap();
        assert!(inventory.resources[..3]
            .iter()
            .all(|usage| usage.bytes == Some(0)));
        assert!(inventory.resources[3].bytes.is_none() && inventory.resources[3].error.is_some());
        assert!(location
            .clear(CacheResource::SceneIndex, "session", Some(&inventory.scope))
            .is_err());
        assert_eq!(fs::read(other.join(file)).unwrap(), b"index");
    }

    #[test]
    fn clears_each_resource_using_its_generated_file_layout() {
        for (resource, relative) in [
            (
                CacheResource::MediaProcessing,
                format!("entry-{}/output.mp4", "a".repeat(64)),
            ),
            (
                CacheResource::MediaPreview,
                format!("{}.json", "b".repeat(64)),
            ),
            (
                CacheResource::TemplatePackages,
                format!("pip-lineart/{}/assets/font.woff2", "c".repeat(64)),
            ),
        ] {
            let directory = TestDirectory::new();
            let generated = directory.0.join(relative);
            fs::create_dir_all(generated.parent().expect("缓存文件父目录")).expect("创建缓存目录");
            fs::write(&generated, b"cache").expect("创建可重建缓存");
            fs::write(directory.0.join("my-video.mp4"), b"finished").expect("创建成片");

            assert_eq!(
                cache_resource_bytes(resource, &directory.0).expect("统计缓存"),
                5
            );
            let result = clear_cache_directory(resource, &directory.0).expect("清理缓存");
            assert_eq!(result.removed_bytes, 5);
            assert_eq!(result.failed_entries, 0);
            assert!(!generated.exists());
            assert_eq!(
                fs::read(directory.0.join("my-video.mp4")).expect("保留成片"),
                b"finished"
            );
        }
    }

    #[test]
    fn preserves_complete_cache_entries_with_user_files() {
        for (resource, relative) in [
            (
                CacheResource::MediaProcessing,
                format!("entry-{}", "a".repeat(64)),
            ),
            (
                CacheResource::TemplatePackages,
                format!("pip-lineart/{}", "b".repeat(64)),
            ),
        ] {
            let directory = TestDirectory::new();
            let entry = directory.0.join(relative);
            fs::create_dir_all(&entry).expect("创建缓存条目");
            fs::write(entry.join("manifest.json"), b"index").expect("创建缓存清单");
            fs::write(entry.join("keep.mp4"), b"finished").expect("创建用户保存的成片");

            let result = clear_cache_directory(resource, &directory.0).expect("清理缓存");
            assert_eq!(result.removed_bytes, 0);
            assert_eq!(result.failed_entries, 1);
            assert_eq!(
                fs::read(entry.join("manifest.json")).expect("保留完整缓存清单"),
                b"index"
            );
            assert_eq!(
                fs::read(entry.join("keep.mp4")).expect("保留成片"),
                b"finished"
            );
        }
    }

    #[test]
    fn preserves_unrecognized_empty_directories() {
        let directory = TestDirectory::new();
        let personal = directory.0.join("my-exports");
        fs::create_dir_all(&personal).expect("创建用户目录");

        clear_cache_directory(CacheResource::MediaProcessing, &directory.0).expect("清理缓存");
        assert!(personal.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_descendants_before_deleting_any_file() {
        let directory = TestDirectory::new();
        let cache = directory.0.join("cache");
        let original = directory.0.join("original.bin");
        fs::create_dir_all(&cache).expect("创建缓存目录");
        fs::write(cache.join("normal.bin"), b"cache").expect("创建缓存文件");
        fs::write(&original, b"source").expect("创建源文件");
        std::os::unix::fs::symlink(&original, cache.join("linked.bin")).expect("创建符号链接");

        assert!(cache_resource_bytes(CacheResource::MediaProcessing, &cache).is_err());
        assert!(clear_cache_directory(CacheResource::MediaProcessing, &cache).is_err());
        assert_eq!(
            fs::read(cache.join("normal.bin")).expect("保留缓存文件"),
            b"cache"
        );
        assert_eq!(fs::read(&original).expect("保留源文件"), b"source");
    }
}
