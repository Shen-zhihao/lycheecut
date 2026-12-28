use super::grant::{BatchAccess, Kind, ObjectId, PinnedObject};
use std::{ffi::OsStr, path::Path};

const MAX_DIRECTORY_ENTRIES: usize = 2000;
const MAX_CANDIDATES: usize = super::grant::MAX_FILES as usize;
pub(super) fn preflight(
    access: &BatchAccess,
    sizes: &[u64],
    space: Option<u64>,
) -> Result<super::grant::Reservation, String> {
    let total = sizes
        .iter()
        .try_fold(0u64, |sum, size| sum.checked_add(*size))
        .ok_or("素材超过授权额度。")?;
    if space.ok_or("无法核实工作磁盘空间。")? < total {
        return Err("工作磁盘空间不足，请先释放空间。".into());
    }
    access.reserve(sizes)
}

pub(super) struct ScanCandidate {
    pub source: PinnedObject,
    pub name: String,
    pub relative_path: String,
    pub kind: Kind,
    pub extension: String,
    pub size: u64,
}

pub(super) struct ScanResult {
    pub candidates: Vec<ScanCandidate>,
    pub skipped: usize,
    pub inspected: usize,
    pub bytes: u64,
}

fn media_kind(name: &OsStr, kinds: &[Kind]) -> Option<(Kind, String)> {
    let extension = crate::media_extension(Path::new(name), crate::MEDIA_EXTENSIONS).ok()?;
    let kind = if crate::VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        Kind::Video
    } else if ["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
        Kind::Image
    } else if ["mp3", "wav", "m4a", "flac", "ogg", "aac"].contains(&extension.as_str()) {
        Kind::Audio
    } else {
        return None;
    };
    kinds.contains(&kind).then_some((kind, extension))
}

pub(super) fn scan_local_media(
    access: &BatchAccess,
    excluded_roots: &[ObjectId],
) -> Result<ScanResult, String> {
    scan_sources(access, excluded_roots, access.roots()?)
}
pub(super) fn scan_sources(
    access: &BatchAccess,
    excluded_roots: &[ObjectId],
    mut roots: Vec<PinnedObject>,
) -> Result<ScanResult, String> {
    let mut result = ScanResult {
        candidates: Vec::new(),
        skipped: 0,
        inspected: 0,
        bytes: 0,
    };
    roots.sort_by(|left, right| left.display().cmp(right.display()));
    for root in roots {
        access.check()?;
        if root.is_hidden()?
            || excluded_roots
                .iter()
                .any(|id| root.has_ancestor_identity(id))
        {
            result.skipped += 1;
            continue;
        }
        if root.is_directory() {
            scan_directory(access, &root, Path::new(""), 0, excluded_roots, &mut result)?;
        } else {
            let relative = root
                .display()
                .file_name()
                .unwrap_or(OsStr::new(""))
                .to_string_lossy()
                .into_owned();
            collect_file(
                access,
                root,
                Path::new(&relative),
                excluded_roots,
                &mut result,
            )?;
        }
    }
    result.bytes = result
        .candidates
        .iter()
        .try_fold(0u64, |total, candidate| total.checked_add(candidate.size))
        .ok_or("本批素材大小超出可处理范围。")?;
    if result.candidates.len() > MAX_CANDIDATES
        || result.candidates.len() > access.scope.max_files as usize
        || result.bytes > access.scope.max_bytes
    {
        return Err("本批素材超过授权额度，请缩小范围或重新授权。".into());
    }
    access.check()?;
    Ok(result)
}

fn scan_directory(
    access: &BatchAccess,
    directory: &PinnedObject,
    relative: &Path,
    depth: usize,
    excluded_roots: &[ObjectId],
    result: &mut ScanResult,
) -> Result<(), String> {
    access.check()?;
    if result.inspected >= MAX_DIRECTORY_ENTRIES {
        return Err("本轮目录项超过检查上限，请缩小所选范围。".into());
    }
    let remaining = MAX_DIRECTORY_ENTRIES.saturating_sub(result.inspected);
    let entries = access.entries(directory, remaining.max(1))?;
    result.inspected += entries.len();
    for entry in entries {
        access.check()?;
        if entry.name().to_string_lossy().starts_with('.') {
            result.skipped += 1;
            continue;
        }
        let Some(object) = access.open_entry(directory, &entry)? else {
            result.skipped += 1;
            continue;
        };
        if object.is_hidden()?
            || excluded_roots
                .iter()
                .any(|id| object.has_ancestor_identity(id))
        {
            result.skipped += 1;
            continue;
        }
        if object.is_directory() {
            if access.scope.recursive && depth < 3 {
                scan_directory(
                    access,
                    &object,
                    &relative.join(entry.name()),
                    depth + 1,
                    excluded_roots,
                    result,
                )?;
            } else {
                result.skipped += 1;
            }
        } else {
            collect_file(
                access,
                object,
                &relative.join(entry.name()),
                excluded_roots,
                result,
            )?;
        }
    }
    Ok(())
}

fn collect_file(
    access: &BatchAccess,
    source: PinnedObject,
    relative: &Path,
    excluded_roots: &[ObjectId],
    result: &mut ScanResult,
) -> Result<(), String> {
    access.check()?;
    if source.is_directory()
        || source.is_hidden()?
        || excluded_roots
            .iter()
            .any(|id| source.has_ancestor_identity(id))
    {
        result.skipped += 1;
        return Ok(());
    }
    let name = source
        .display()
        .file_name()
        .unwrap_or(OsStr::new(""))
        .to_string_lossy()
        .into_owned();
    let Some((kind, extension)) = media_kind(OsStr::new(&name), &access.scope.kinds) else {
        result.skipped += 1;
        return Ok(());
    };
    source.check()?;
    if result.candidates.len() >= MAX_CANDIDATES
        || result.candidates.len() >= access.scope.max_files as usize
    {
        return Err("本批素材数量超过授权额度，请缩小范围或重新授权。".into());
    }
    result.candidates.push(ScanCandidate {
        size: source.file_stamp().size,
        source,
        name,
        relative_path: relative.to_string_lossy().replace('\\', "/"),
        kind,
        extension,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_media::grant::{Caller, Context, Grants, Kind, Lifetime, Scope};
    use std::fs;
    use uuid::Uuid;

    struct Fixture {
        root: std::path::PathBuf,
        grants: Grants,
        context: Context,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("media-scan-{}", Uuid::new_v4()));
            #[cfg(target_os = "macos")]
            let root = std::path::PathBuf::from("/private/tmp").join(root.file_name().unwrap());
            fs::create_dir_all(&root).unwrap();
            Self {
                context: Context {
                    workspace: "offline-workspace".into(),
                    document: Uuid::new_v4(),
                    draft: Uuid::new_v4(),
                    generation: 1,
                    project: None,
                    revision: None,
                    root: crate::local_media::grant::workspace_identity(&root).unwrap(),
                },
                root,
                grants: Grants::default(),
            }
        }

        fn access(&mut self, directory: bool, recursive: bool, max_files: u32) -> BatchAccess {
            let selection = self
                .grants
                .choose(
                    self.context.clone(),
                    Caller::Local,
                    if directory {
                        self.root.clone()
                    } else {
                        self.root.join("A.mp4")
                    },
                    directory,
                    Scope {
                        kinds: vec![Kind::Video, Kind::Image],
                        recursive,
                        max_files,
                        max_bytes: 20 * 1024 * 1024 * 1024,
                    },
                )
                .unwrap();
            let operation = Uuid::new_v4();
            let grant = self
                .grants
                .approve(
                    selection,
                    &self.context,
                    &Caller::Local,
                    Lifetime::Once,
                    operation,
                    None,
                )
                .unwrap();
            self.grants
                .begin(
                    grant,
                    &self.context,
                    &Caller::Local,
                    operation,
                    &[Kind::Video, Kind::Image],
                )
                .unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn scans_supported_media_in_stable_order_and_skips_hidden_items() {
        let mut fixture = Fixture::new();
        fs::write(fixture.root.join("b.png"), b"image").unwrap();
        fs::write(fixture.root.join("A.mp4"), b"video").unwrap();
        fs::write(fixture.root.join("notes.txt"), b"text").unwrap();
        fs::write(fixture.root.join(".hidden.mp4"), b"hidden").unwrap();
        fs::create_dir(fixture.root.join("nested")).unwrap();
        fs::write(fixture.root.join("nested/C.mov"), b"video").unwrap();

        let result = scan_local_media(&fixture.access(true, true, 10), &[]).unwrap();

        assert_eq!(
            result
                .candidates
                .iter()
                .map(|candidate| candidate.name.as_str())
                .collect::<Vec<_>>(),
            ["A.mp4", "b.png", "C.mov"]
        );
        assert!(result.skipped >= 2);
        assert!(result.inspected <= 2000);
    }

    #[test]
    fn a_single_file_grant_never_returns_a_sibling() {
        let mut fixture = Fixture::new();
        fs::write(fixture.root.join("A.mp4"), b"video").unwrap();
        fs::write(fixture.root.join("B.mp4"), b"sibling").unwrap();

        let result = scan_local_media(&fixture.access(false, false, 10), &[]).unwrap();

        assert_eq!(result.candidates.len(), 1);
        assert_eq!(result.candidates[0].name, "A.mp4");
    }

    #[test]
    fn an_over_limit_scan_fails_instead_of_truncating() {
        let mut fixture = Fixture::new();
        for index in 0..101 {
            fs::write(fixture.root.join(format!("clip-{index:03}.mp4")), b"video").unwrap();
        }

        assert!(scan_local_media(&fixture.access(true, false, 100), &[]).is_err());
    }

    #[test]
    fn preflight_charges_only_opened_sources_and_never_truncates() {
        use super::super::grant::MAX_BYTES;
        let mut f = Fixture::new();
        let access = f.access(true, false, 100);
        assert!(preflight(&access, &[1; 101], Some(1000)).is_err());
        assert!(preflight(&access, &[MAX_BYTES + 1], Some(MAX_BYTES + 1)).is_err());
        assert!(preflight(&access, &[MAX_BYTES], Some(MAX_BYTES - 1)).is_err());
        assert!(preflight(&access, &[1], None).is_err());
        drop(preflight(&access, &[MAX_BYTES - 1], Some(MAX_BYTES)).unwrap());
        drop(preflight(&access, &[MAX_BYTES], Some(MAX_BYTES)).unwrap());
        let mut reservation = preflight(&access, &[1; 100], Some(100)).unwrap();
        for index in 0..99 {
            reservation.start(index).unwrap();
        }
        drop(reservation);
        assert!(preflight(&access, &[1, 1], Some(100)).is_err());
        preflight(&access, &[2], Some(2)).unwrap().start(0).unwrap();
        assert!(preflight(&access, &[1], Some(2)).is_err());
    }
    #[test]
    fn excludes_work_roots_and_limits_depth_and_directory_entries() {
        let mut f = Fixture::new();
        for dir in ["old", "current", "a/b/c/d"] {
            fs::create_dir_all(f.root.join(dir)).unwrap();
            fs::write(f.root.join(dir).join("hidden.mp4"), b"no").unwrap();
        }
        fs::write(f.root.join("a/b/c/中文.mp4"), b"yes").unwrap();
        let excluded = ["old", "current"]
            .map(|name| crate::local_media::grant::workspace_identity(&f.root.join(name)).unwrap());
        let access = f.access(true, true, 100);
        let result = scan_local_media(&access, &excluded).unwrap();
        assert_eq!(result.candidates.len(), 1);
        assert_eq!(result.candidates[0].name, "中文.mp4");
        for i in 0..2001 {
            fs::write(f.root.join(format!("skip-{i}")), b"x").unwrap();
        }
        assert!(scan_local_media(&access, &excluded).is_err());
    }
    #[test]
    fn pinned_copy_survives_source_removal_and_rejects_changes_during_copy() {
        use super::super::import::copy_source;
        let mut f = Fixture::new();
        let file = f.root.join("A.mp4");
        let bytes = vec![6; 1_200_000];
        fs::write(&file, &bytes).unwrap();
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        let access = f.access(false, false, 10);
        let item = scan_local_media(&access, &[]).unwrap().candidates.remove(0);
        let copy = copy_source(&access, &item, &f.root, || {}, || Ok(())).unwrap();
        assert_eq!(fs::read(&file).unwrap(), bytes);
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), modified);
        assert!(copy_source(
            &access,
            &item,
            &f.root,
            || fs::write(&file, b"changed").unwrap(),
            || Ok(())
        )
        .is_err());
        fs::remove_file(&file).unwrap();
        assert!(item.source.check().is_err());
        assert_eq!(fs::read(&copy.path).unwrap(), bytes);
        let path = copy.path.clone();
        drop(copy);
        assert!(!path.exists());
    }

    #[test]
    fn revoke_during_copy_keeps_original_and_removes_incomplete_copy() {
        use super::super::import::copy_source;
        let mut f = Fixture::new();
        let bytes = vec![2; 1_200_000];
        let path = f.root.join("A.mp4");
        fs::write(&path, &bytes).unwrap();
        let access = f.access(false, false, 10);
        let item = scan_local_media(&access, &[]).unwrap().candidates.remove(0);
        assert!(copy_source(&access, &item, &f.root, || f.grants.invalidate(), || Ok(())).is_err());
        assert_eq!(fs::read_dir(&f.root).unwrap().count(), 1);
        assert_eq!(fs::read(path).unwrap(), bytes);
    }
    #[test]
    fn replacement_subdirectory_cannot_redirect_an_already_scanned_file() {
        let mut f = Fixture::new();
        let directory = f.root.join("sub");
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("A.mp4"), b"first").unwrap();
        let access = f.access(true, true, 10);
        let item = scan_local_media(&access, &[]).unwrap().candidates.remove(0);
        fs::rename(&directory, f.root.join("before")).unwrap();
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("A.mp4"), b"other").unwrap();
        let mut dst = [0; 5];
        assert!(access
            .read_chunk(&item.source, 0, &mut dst, || panic!("尚未读源，不能扣额度"))
            .is_err());
        assert_eq!(dst, [0; 5]);
    }
}
