//! 先原子发布可独立校验的快照，再替换主文件。进程在两步之间退出也可找回完整草稿。
use super::{
    locate, now_millis, persist_encoded, project_bytes, read, storage, valid_project_id,
    ProjectList, ProjectSummary, SavedProject, StoredProject,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

const KEEP: usize = 5;
const INVALID: &str = "备份不可用或校验失败，请重新选择工程版本。";

fn owner_folder(projects: &Path, owner: &str) -> PathBuf {
    projects
        .join("backups")
        .join(format!("{:x}", Sha256::digest(owner.as_bytes())))
}

pub(super) fn snapshot_path(
    projects: &Path,
    owner: &str,
    id: &str,
    updated: u64,
    revision: &str,
) -> PathBuf {
    owner_folder(projects, owner).join(format!("{id}.{updated:020}.{revision}.json"))
}

fn folder(projects: &Path, owner: &str, create: bool) -> Result<Option<PathBuf>, String> {
    if owner.is_empty() {
        return Err(INVALID.into());
    }
    let dir = owner_folder(projects, owner);
    for path in [projects.join("backups"), dir.clone()] {
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if !create {
                    return Ok(None);
                }
                fs::create_dir(&path).map_err(|_| "无法建立工程备份目录。")?;
            }
            Err(_) => return Err(INVALID.into()),
            Ok(_) => {}
        }
        storage::plain_path(&path)?;
        if !path.is_dir() {
            return Err(INVALID.into());
        }
    }
    Ok(Some(dir))
}

fn valid_revision(revision: &str) -> bool {
    revision.len() == 64
        && revision
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

struct Snapshot {
    path: PathBuf,
    id: String,
    updated: u64,
    revision: String,
}

impl Snapshot {
    fn parse(path: PathBuf) -> Option<Self> {
        let name = path.file_name()?.to_str()?.strip_suffix(".json")?;
        let (id, tail) = name.split_once('.')?;
        let (time, revision) = tail.split_once('.')?;
        if !valid_project_id(id)
            || !valid_revision(revision)
            || time.len() != 20
            || !time.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        Some(Self {
            id: id.into(),
            updated: time.parse().ok()?,
            revision: revision.into(),
            path,
        })
    }

    fn checked(&self, owner: &str) -> Result<StoredProject, String> {
        let (project, digest) = read(&self.path, &self.id, owner)?;
        if digest != self.revision || project.updated_at != self.updated {
            return Err(INVALID.into());
        }
        Ok(project)
    }
}

fn snapshots(projects: &Path, owner: &str) -> Result<Vec<Snapshot>, String> {
    let Some(path) = folder(projects, owner, false)? else {
        return Ok(vec![]);
    };
    let mut files = Vec::new();
    for entry in fs::read_dir(path).map_err(|_| INVALID)? {
        if let Some(snapshot) = Snapshot::parse(entry.map_err(|_| INVALID)?.path()) {
            files.push(snapshot);
        }
    }
    Ok(files)
}

fn write_snapshot(path: &Path, bytes: &[u8], revision: &str) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            storage::atomic_write(path, bytes)?
        }
        Ok(_) => storage::plain_path(path)?,
        Err(_) => return Err(INVALID.into()),
    }
    if format!("{:x}", Sha256::digest(project_bytes(path)?)) != revision {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(super) fn publish(
    cfg: &storage::StorageConfig,
    project: &StoredProject,
    bytes: &[u8],
    revision: &str,
) -> Result<(), String> {
    let owner = project
        .owner_scope
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or(INVALID)?;
    let id = &project.id;
    if !valid_project_id(id) || project.schema_version != 2 {
        return Err(INVALID.into());
    }
    let projects = storage::directory(cfg, "projects")?;
    let path = projects.join(format!("{id}.json"));
    folder(&projects, owner, true)?;
    // 首次升级保存或切换工作磁盘时，保留旧文件的原始字节和原始修订号。
    if let Ok(old) = locate(cfg, id) {
        let (previous, digest) = read(&old, id, owner)?;
        let snapshot = snapshot_path(&projects, owner, id, previous.updated_at, &digest);
        if snapshot.try_exists().map_err(|_| INVALID)? {
            if format!("{:x}", Sha256::digest(project_bytes(&snapshot)?)) != digest {
                return Err("上次工程备份校验失败，原工程已保留，请另存副本。".into());
            }
        } else {
            let original = project_bytes(&old)?;
            if format!("{:x}", Sha256::digest(&original)) != digest {
                return Err(INVALID.into());
            }
            write_snapshot(&snapshot, &original, &digest)?;
        }
    } else if fs::symlink_metadata(&path).is_ok() {
        return Err(INVALID.into());
    }
    let fresh = snapshot_path(&projects, owner, id, project.updated_at, revision);
    write_snapshot(&fresh, bytes, revision)?;
    let mut older = snapshots(&projects, owner)?;
    older.retain(|item| item.id == *id && item.path != fresh);
    older.sort_by_key(|item| std::cmp::Reverse(item.updated));
    storage::atomic_write(&path, bytes)?;
    // 主文件已经提交，清理失败时保留额外版本，不能把保存误报为失败并重放。
    if older.len() >= KEEP {
        // 半写入文件、内容损坏或归属不符的快照不占用有效版本名额，也不删除。
        for item in older
            .into_iter()
            .filter(|item| item.checked(owner).is_ok())
            .skip(KEEP - 1)
        {
            let _ = fs::remove_file(&item.path);
        }
    }
    Ok(())
}

fn root_snapshots(root: &str, owner: &str) -> Result<Vec<Snapshot>, String> {
    let root = Path::new(root);
    storage::check_root(root)?;
    let projects = root.join("projects");
    storage::plain_path(&projects)?;
    snapshots(&projects, owner)
}

pub(super) fn catalog(cfg: &storage::StorageConfig, owner: &str) -> ProjectList {
    let mut result = ProjectList {
        items: vec![],
        unavailable_roots: 0,
        unreadable_files: 0,
    };
    let mut seen = HashSet::new();
    for root in cfg.roots() {
        let Ok(files) = root_snapshots(root, owner) else {
            result.unavailable_roots += 1;
            continue;
        };
        for item in files {
            if seen.contains(&item.revision) {
                continue;
            }
            let Ok(project) = item.checked(owner) else {
                result.unreadable_files += 1;
                continue;
            };
            seen.insert(item.revision.clone());
            result.items.push(ProjectSummary {
                id: item.id,
                name: project.draft.name,
                revision: item.revision,
                updated_at: item.updated,
            });
        }
    }
    result.items.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.revision.cmp(&b.revision))
    });
    result
}

pub(super) fn restore(
    cfg: &storage::StorageConfig,
    owner: &str,
    id: &str,
    revision: &str,
) -> Result<SavedProject, String> {
    if !valid_project_id(id) || !valid_revision(revision) || owner.is_empty() {
        return Err(INVALID.into());
    }
    for root in cfg.roots() {
        let Ok(files) = root_snapshots(root, owner) else {
            continue;
        };
        for snapshot in files {
            if snapshot.id != id || snapshot.revision != revision {
                continue;
            }
            let Ok(mut copy) = snapshot.checked(owner) else {
                continue;
            };
            copy.id = uuid::Uuid::new_v4().to_string();
            copy.updated_at = now_millis()?;
            let suffix = "（恢复副本）";
            copy.draft.name = copy
                .draft
                .name
                .chars()
                .take(120 - suffix.chars().count())
                .collect::<String>()
                + suffix;
            // 恢复时去掉 JSON 排版空白，为临界大小工程的新名称和时间戳保留空间。
            let bytes = serde_json::to_vec(&copy).map_err(|_| INVALID)?;
            return persist_encoded(cfg, &copy, bytes);
        }
    }
    Err(INVALID.into())
}
