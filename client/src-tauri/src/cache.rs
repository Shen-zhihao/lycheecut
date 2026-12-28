//! 当前工作目录中的可重建缓存，资源类别决定固定目录。
use crate::storage::{self, StorageState};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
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
}

impl CacheResource {
    fn directory(self) -> &'static str {
        match self {
            Self::MediaProcessing => "media-prepared",
            Self::MediaPreview => "media-visuals",
            Self::TemplatePackages => "templates",
        }
    }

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
            (Self::MediaPreview, [file]) => file.strip_suffix(".json").is_some_and(is_digest),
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

#[derive(Serialize)]
pub struct CacheInventory {
    root: String,
    resources: Vec<CacheUsage>,
}

#[derive(Serialize)]
struct CacheUsage {
    resource: CacheResource,
    bytes: Option<u64>,
    error: Option<String>,
}

#[derive(Default, Serialize)]
pub struct CacheClearResult {
    removed_bytes: u64,
    failed_entries: u64,
}

#[derive(Default)]
struct CacheDirectory {
    files: Vec<(PathBuf, u64)>,
    directories: Vec<PathBuf>,
    bytes: u64,
    preserved: HashSet<PathBuf>,
}

fn collect_cache_directory(
    resource: CacheResource,
    directory: &Path,
) -> Result<CacheDirectory, String> {
    match fs::symlink_metadata(directory) {
        Ok(_) => storage::plain_path(directory)?,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(CacheDirectory::default()),
        Err(_) => return Err("无法读取缓存，请检查磁盘连接与权限后重新统计。".into()),
    }
    if !directory.is_dir() {
        return Err("缓存目录不可用，请检查工作目录后重新统计。".into());
    }
    let mut result = CacheDirectory::default();
    let mut pending = vec![directory.to_path_buf()];
    while let Some(current) = pending.pop() {
        storage::plain_path(&current)?;
        result.directories.push(current.clone());
        for entry in
            fs::read_dir(&current).map_err(|_| "无法读取缓存，请检查磁盘连接与权限后重新统计。")?
        {
            let path = entry.map_err(|_| "缓存文件读取失败，请重新统计。")?.path();
            storage::plain_path(&path)?;
            let metadata = fs::metadata(&path).map_err(|_| "缓存文件已变化，请重新统计。")?;
            let relative = path
                .strip_prefix(directory)
                .map_err(|_| "缓存文件位置无效。")?;
            if metadata.is_dir() {
                if resource.contains_directory(relative) {
                    pending.push(path);
                } else if let Some(entry) = resource.entry_directory(relative) {
                    result.preserved.insert(directory.join(entry));
                }
            } else if resource.contains_file(relative) {
                result.bytes = result
                    .bytes
                    .checked_add(metadata.len())
                    .ok_or("缓存大小超出统计范围。")?;
                result.files.push((path, metadata.len()));
            } else if let Some(entry) = resource.entry_directory(relative) {
                result.preserved.insert(directory.join(entry));
            }
        }
    }
    Ok(result)
}

fn cache_resource_bytes(resource: CacheResource, directory: &Path) -> Result<u64, String> {
    Ok(collect_cache_directory(resource, directory)?.bytes)
}

fn clear_cache_directory(
    resource: CacheResource,
    directory: &Path,
) -> Result<CacheClearResult, String> {
    // 先检查完整目录树，遇到链接或不可读取的文件时，清理尚未开始。
    let cache = collect_cache_directory(resource, directory)?;
    let mut result = CacheClearResult {
        failed_entries: cache.preserved.len() as u64,
        ..CacheClearResult::default()
    };
    for (file, bytes) in cache.files {
        if cache.preserved.iter().any(|entry| file.starts_with(entry)) {
            continue;
        }
        if storage::plain_path(&file).is_ok() && fs::remove_file(&file).is_ok() {
            result.removed_bytes += bytes;
        } else {
            result.failed_entries += 1;
        }
    }
    for folder in cache.directories.into_iter().rev() {
        if folder != directory {
            if cache
                .preserved
                .iter()
                .any(|entry| folder.starts_with(entry))
            {
                continue;
            }
            if storage::plain_path(&folder).is_err() {
                result.failed_entries += 1;
                continue;
            }
            if let Err(error) = fs::remove_dir(&folder) {
                if error.kind() != ErrorKind::DirectoryNotEmpty {
                    result.failed_entries += 1;
                }
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn cache_info(app: tauri::AppHandle) -> Result<CacheInventory, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let workspace = state.lock()?;
        let _operation = storage::operation_lease(&app)?;
        let _media = storage::media_lease(&app, true)?;
        let config = storage::config(&app)?;
        let cache = storage::directory(&config, "cache")?;
        let resources = [
            CacheResource::MediaProcessing,
            CacheResource::MediaPreview,
            CacheResource::TemplatePackages,
        ]
        .into_iter()
        .map(|resource| {
            let size = cache_resource_bytes(resource, &cache.join(resource.directory())).and_then(
                |size| {
                    if !matches!(resource, CacheResource::MediaProcessing) {
                        return Ok(size);
                    }
                    let speech = cache_resource_bytes(
                        CacheResource::MediaPreview,
                        &cache.join(crate::speech_cache::owner_directory(&workspace.owner)),
                    )?;
                    size.checked_add(speech)
                        .ok_or_else(|| "缓存大小超出统计范围。".to_string())
                },
            );
            match size {
                Ok(bytes) => CacheUsage {
                    resource,
                    bytes: Some(bytes),
                    error: None,
                },
                Err(error) => CacheUsage {
                    resource,
                    bytes: None,
                    error: Some(error),
                },
            }
        })
        .collect();
        Ok(CacheInventory {
            root: config.active_root,
            resources,
        })
    })
    .await
    .map_err(|_| "缓存统计未完成，请重新统计。".to_string())?
}

#[tauri::command]
pub async fn clear_cache(
    app: tauri::AppHandle,
    resource: CacheResource,
    expected_root: String,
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
        let cache = storage::directory(&config, "cache")?;
        let mut result = clear_cache_directory(resource, &cache.join(resource.directory()))?;
        // 实录和波形均为独立的 <sha256>.json 文件。实录只统计和清理当前账号的目录。
        if matches!(resource, CacheResource::MediaProcessing) {
            let speech = clear_cache_directory(
                CacheResource::MediaPreview,
                &cache.join(crate::speech_cache::owner_directory(&workspace.owner)),
            )?;
            result.removed_bytes += speech.removed_bytes;
            result.failed_entries += speech.failed_entries;
        }
        Ok(result)
    })
    .await
    .map_err(|_| "缓存清理未完成，请重新统计后重试。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::{cache_resource_bytes, clear_cache_directory, CacheResource};
    use std::{fs, path::PathBuf};

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("lycheecut-cache-cleanup-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("创建临时测试目录");
            Self(path)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn resources_map_only_to_known_cache_directories() {
        assert_eq!(CacheResource::MediaProcessing.directory(), "media-prepared");
        assert_eq!(CacheResource::MediaPreview.directory(), "media-visuals");
        assert_eq!(CacheResource::TemplatePackages.directory(), "templates");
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
