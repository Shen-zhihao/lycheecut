//! 工程重连只读取本次原生选中的目录句柄。目录、候选文件和失败原因中的路径均不交给页面。
use super::{
    clean_path, locate, media_sha256, read, storage, verify_saved_revision, RelinkReport,
    SelectedAsset,
};
use crate::local_media::grant::{
    self, BatchAccess, Caller, Context, Grants, Kind, Lifetime, PinnedObject, Scope, SourceLease,
};
use std::{
    collections::{BTreeMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use uuid::Uuid;

const INVALID: &str = "素材已变化或无法核验，请重新选择。";

struct Staged {
    source: PinnedObject,
    path: PathBuf,
    extension: String,
    write: storage::VerifiedMediaWrite,
    _owner: storage::OwnedMediaTemporary,
}

fn stage_matches(
    access: &BatchAccess,
    folder: &PinnedObject,
    staging: &Path,
    wanted: &HashSet<&str>,
) -> Result<BTreeMap<String, Option<Staged>>, String> {
    let mut files = Vec::new();
    for entry in access.entries(folder, 2000)? {
        let Ok(ext) = crate::media_extension(Path::new(entry.name()), crate::MEDIA_EXTENSIONS)
        else {
            continue;
        };
        if entry.name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Some(source) = access.open_entry(folder, &entry)? else {
            continue;
        };
        if source.is_directory() || source.is_hidden()? {
            continue;
        }
        files.push((source, ext));
        if files.len() > access.scope.max_files as usize {
            return Err("本批素材过多，请选择更小的文件夹。".into());
        }
    }
    let sizes = files
        .iter()
        .map(|(file, _)| file.file_stamp().size)
        .collect::<Vec<_>>();
    let mut reservation = access.reserve(&sizes)?;
    if storage::available_space(staging)? < sizes.iter().sum::<u64>() {
        return Err("工作磁盘空间不足，请先释放空间。".into());
    }
    let mut matches = BTreeMap::new();
    let mut buffer = vec![0; 1024 * 1024];
    for (index, (source, extension)) in files.into_iter().enumerate() {
        let size = sizes[index];
        if size == 0 {
            continue;
        }
        let path = staging.join(format!("{}.part", Uuid::new_v4()));
        let mut writer = storage::MediaWriter::new(&path, size)?;
        let owner = writer.owner()?;
        let mut offset = 0;
        while offset < size {
            let len = (size - offset).min(buffer.len() as u64) as usize;
            let count = access.read_chunk(&source, offset, &mut buffer[..len], || {
                reservation.start(index)
            })?;
            if count == 0 {
                return Err(INVALID.into());
            }
            writer.append(&buffer[..count])?;
            offset += count as u64;
        }
        let write = writer.verify_checked(&path, || access.check())?;
        if !wanted.contains(write.sha256.as_str()) {
            continue;
        }
        // 同一摘要出现多次即有歧义，不用原名或遍历顺序替用户选择。
        matches
            .entry(write.sha256.clone())
            .and_modify(|previous| *previous = None)
            .or_insert(Some(Staged {
                source,
                path,
                extension,
                write,
                _owner: owner,
            }));
    }
    Ok(matches)
}

fn format(extension: &str) -> Option<(&'static str, &str)> {
    match extension {
        "mp4" | "mov" | "m4v" => Some(("video", "mov,mp4,m4a,3gp,3g2,mj2")),
        "mkv" | "webm" => Some(("video", "matroska,webm")),
        "m4a" => Some(("audio", "mov,mp4,m4a,3gp,3g2,mj2")),
        "mp3" | "wav" | "flac" | "ogg" | "aac" => Some(("audio", extension)),
        "png" => Some(("image", "png_pipe")),
        "jpg" | "jpeg" => Some(("image", "jpeg_pipe")),
        "webp" => Some(("image", "webp_pipe")),
        _ => None,
    }
}

// 仅探测已核验的暂存句柄。禁止网络、播放列表和按路径读取相邻文件。
fn probe_file(
    probe: &Path,
    item: &Staged,
    kind: &str,
    formats: &str,
) -> Option<(Option<f64>, Option<bool>)> {
    let file = grant::open_storage_file(&item.path).ok()?;
    if grant::storage_identity_file(&file).ok()? != item.write.identity {
        return None;
    }
    let mut command = Command::new(probe);
    command.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "fd",
        "-format_whitelist",
        formats,
        "-max_alloc",
        "134217728",
        "-threads",
        "1",
    ]);
    if kind == "image" {
        command.args([
            "-read_intervals",
            "%+#1",
            "-show_frames",
            "-show_entries",
            "frame=media_type,width,height",
        ]);
    } else {
        command.args([
            "-show_entries",
            "format=duration:stream=codec_type,duration:stream_disposition=attached_pic",
        ]);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .args(["-of", "json", "-fd", "0", "-i", "fd:"])
        .stdin(Stdio::from(file))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let start = Instant::now();
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(65537).read_to_end(&mut bytes).map(|_| bytes)
    });
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if start.elapsed() < Duration::from_secs(20) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader.join().ok()?.ok()?;
    if !success || bytes.len() > 65536 {
        return None;
    }
    let mut info: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    if kind == "image" {
        let frame = &info["frames"][0];
        return (frame["media_type"] == "video"
            && frame["width"].as_u64()? > 0
            && frame["height"].as_u64()? > 0)
            .then_some((None, None));
    }
    let streams = info["streams"].as_array_mut()?;
    streams.retain(|stream| stream["disposition"]["attached_pic"] != 1);
    if kind == "audio" && streams.iter().any(|stream| stream["codec_type"] == "video") {
        return None;
    }
    let (duration, has_audio) =
        crate::media_duration::selected_media_info(&info, kind == "audio").ok()?;
    Some((Some(duration), Some(has_audio)))
}

pub(super) fn run(
    cfg: &storage::StorageConfig,
    workspace: &str,
    owner: &str,
    id: &str,
    revision: &str,
    folder: PinnedObject,
    probe: &Path,
) -> Result<RelinkReport, String> {
    let path = locate(cfg, id)?;
    let (project, actual) = read(&path, id, owner)?;
    if actual != revision {
        return Err("工程已变化，请重新打开后重连。".into());
    }
    folder.check()?;
    if folder.is_hidden()? {
        return Err("请选择可见的本地素材文件夹。".into());
    }
    for root in cfg.roots().chain(cfg.cache_root.as_deref()) {
        let path = Path::new(root);
        if path.try_exists().map_err(|_| INVALID)?
            && folder.has_ancestor_identity(&grant::workspace_identity(path)?)
        {
            return Err("请勿选择应用工作目录中的文件夹。".into());
        }
    }
    let mut groups = BTreeMap::<&str, Vec<&String>>::new();
    for (slot, asset) in &project.draft.assets {
        groups.entry(&asset.asset_id).or_default().push(slot);
    }
    groups.retain(|asset_id, _| {
        project.unlinked_media.iter().any(|id| id == asset_id)
            || !storage::resolve_media(cfg, asset_id)
                .and_then(|path| media_sha256(&path))
                .is_ok_and(|digest| digest == asset_id[..64])
    });
    let mut result = RelinkReport::default();
    if groups.is_empty() {
        return Ok(result);
    }
    let operation = Uuid::new_v4();
    let root = PathBuf::from(&cfg.active_root);
    let identity = grant::workspace_identity(&root)?;
    let context = Context {
        workspace: workspace.into(),
        document: operation,
        draft: operation,
        generation: 0,
        project: Some(id.into()),
        revision: Some(revision.into()),
        root: identity.clone(),
    };
    let source = SourceLease::new(
        Caller::Local,
        "本机工程重连".into(),
        None,
        move || {
            if grant::workspace_identity(&root)? != identity {
                return Err(INVALID.into());
            }
            Ok(())
        },
    );
    let mut grants = Grants::default();
    let kinds = vec![Kind::Video, Kind::Audio, Kind::Image];
    let selected = grants.selected(
        context.clone(),
        source,
        vec![folder.clone()],
        true,
        Scope {
            kinds: kinds.clone(),
            recursive: false,
            max_files: grant::MAX_FILES,
            max_bytes: grant::MAX_BYTES,
        },
    )?;
    let grant_id = grants.approve(
        selected,
        &context,
        &Caller::Local,
        Lifetime::Once,
        operation,
        None,
    )?;
    let access = grants.begin(grant_id, &context, &Caller::Local, operation, &kinds)?;
    let staging = storage::directory(cfg, "staging")?;
    let target = storage::ManagedDirectory::open(&storage::directory(cfg, "media")?)?;
    let wanted = groups.keys().map(|id| &id[..64]).collect();
    let matches = stage_matches(&access, &folder, &staging, &wanted)?;
    verify_saved_revision(&locate(cfg, id)?, id, owner, Some(revision))?;
    for (asset_id, slots) in groups {
        let (digest, extension) = asset_id.split_once('.').ok_or(INVALID)?;
        let item = match matches.get(digest) {
            None => {
                result.missing_slots.extend(slots.into_iter().cloned());
                continue;
            }
            Some(None) => {
                result.ambiguous_slots.extend(slots.into_iter().cloned());
                continue;
            }
            Some(Some(item)) => item,
        };
        item.source.check()?;
        let (kind, formats) = format(extension).ok_or(INVALID)?;
        let info = if format(&item.extension) == Some((kind, formats))
            && slots
                .iter()
                .all(|slot| project.draft.assets[*slot].kind == kind)
        {
            probe_file(probe, item, kind, formats)
        } else {
            None
        };
        let Some((duration, has_audio)) = info else {
            result.invalid_slots.extend(slots.into_iter().cloned());
            continue;
        };
        access.check()?;
        item.source.check()?;
        let published =
            match storage::publish_verified_media(&item.write, &target, extension, || {
                access.check()
            }) {
                Ok(file) => file,
                Err(storage::WriteError::Full) => {
                    return Err("工作磁盘空间不足，重连未完成。".into())
                }
                Err(_) => {
                    access.check()?;
                    result.invalid_slots.extend(slots.into_iter().cloned());
                    continue;
                }
            };
        if published.asset_id != asset_id
            || grant::storage_identity_path(&published.path)? != published.identity
        {
            return Err(INVALID.into());
        }
        for slot in slots {
            result.assets.insert(
                slot.clone(),
                SelectedAsset {
                    name: project.draft.assets[slot].name.clone(),
                    kind: kind.into(),
                    path: clean_path(&published.path),
                    asset_id: Some(published.asset_id.clone()),
                    sha256: Some(published.sha256.clone()),
                    missing: false,
                    duration,
                    has_audio,
                },
            );
        }
    }
    access.check()?;
    verify_saved_revision(&locate(cfg, id)?, id, owner, Some(revision))?;
    Ok(result)
}
