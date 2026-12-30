//! 工程归档只迁移可编辑草稿和按内容寻址的托管素材，不迁移应用环境。
use super::{
    locate, now_millis, read, require_project_window, storage, validate, ProjectDraft,
    StoredProject, LIMIT,
};
use crate::local_media::grant::{self, ObjectId, PinnedObject};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const FORMAT: &str = "lycheecut-editor-archive";
const VERSION: u32 = 1;
const MANIFEST: &str = "manifest.json";
const DRAFT: &str = "draft.json";
const MANIFEST_LIMIT: u64 = 512 * 1024;
const MAX_MEDIA_IDS: usize = 1024;
const INVALID: &str = "工程归档格式不支持或内容校验失败。";
const REFERENCE: &str = "工程存在未绑定或无效的素材引用，请修复后重试。";
const IO: &str = "无法完整读写工程归档，请检查磁盘权限、空间和连接。";
const UNSAFE: &str = "归档包含本机路径、外部链接或授权数据，无法迁移。";
const MEDIA: &str = "素材缺失或内容校验失败，请重新关联素材后重试。";

#[derive(Serialize)]
pub struct ArchiveReport {
    name: String,
    assets: usize,
    bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    version: u32,
    draft_sha256: String,
    media: Vec<Blob>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Blob {
    sha256: String,
    bytes: u64,
}

fn is_sha256(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn reject_nonportable(value: &Value) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                let field = key.replace(['_', '-'], "").to_ascii_lowercase();
                if matches!(
                    field.as_str(),
                    "apikey"
                        | "authorization"
                        | "accesstoken"
                        | "refreshtoken"
                        | "token"
                        | "tokenhash"
                        | "secret"
                        | "password"
                        | "credential"
                        | "credentials"
                        | "cookie"
                        | "mcp"
                        | "mcpscope"
                        | "grantid"
                        | "ownerscope"
                        | "ownerscopehash"
                        | "workspaceid"
                        | "sessionid"
                        | "speechcache"
                        | "aisource"
                        | "apibase"
                ) || (field.ends_with("path") && !super::sequences::motion_points(key, item)
                    || field.ends_with("paths")
                    || field.ends_with("url"))
                    && !item.is_null()
                    || matches!(key.as_str(), "__proto__" | "constructor" | "prototype")
                    || looks_external(key)
                {
                    return Err(UNSAFE.into());
                }
                reject_nonportable(item)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                reject_nonportable(item)?;
            }
        }
        Value::String(text) if looks_external(text) => return Err(UNSAFE.into()),
        _ => {}
    }
    Ok(())
}

fn looks_external(text: &str) -> bool {
    let text = text.trim();
    let bytes = text.as_bytes();
    text.starts_with(['/', '\\'])
        || text.starts_with("~/")
        || text.contains('\0')
        || bytes.get(1) == Some(&b':') && bytes[0].is_ascii_alphabetic()
        || text.split(['/', '\\']).any(|part| part == "..")
        || text.split_once(':').is_some_and(|(scheme, rest)| {
            rest.starts_with("//")
                || ["file", "data", "blob", "asset", "javascript", "talkpreview"]
                    .iter()
                    .any(|s| scheme.eq_ignore_ascii_case(s))
        })
}

fn verify_params(text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    let value: Value =
        serde_json::from_str(text).map_err(|_| "归档的模板参数须为有效的 JSON 对象。")?;
    let fields = value
        .as_object()
        .ok_or("归档的模板参数须为有效的 JSON 对象。")?;
    // 部分模板把编辑器的结构化参数保存成 JSON 字符串。
    reject_nonportable(&value)?;
    for field in fields.values().filter_map(Value::as_str) {
        if field.trim_start().starts_with(['{', '[']) {
            if let Ok(structured) = serde_json::from_str::<Value>(field) {
                reject_nonportable(&structured)?;
            }
        }
    }
    Ok(())
}

fn timeline_values(draft: &ProjectDraft) -> Result<Vec<&Value>, String> {
    let mut timelines: Vec<_> = draft.timeline.iter().collect();
    if let Some(book) = &draft.timeline_book {
        let tabs = book["tabs"].as_array().ok_or(INVALID)?;
        let active = book["activeId"].as_str().ok_or(INVALID)?;
        let mut seen = BTreeSet::new();
        for tab in tabs {
            let id = super::sequences::tab_id(tab)?;
            if !seen.insert(id) {
                return Err(INVALID.into());
            }
            if id == active {
                if tab.get("draft").is_some() || draft.timeline.is_none() {
                    return Err(INVALID.into());
                }
            } else {
                let saved = tab.get("draft").ok_or(INVALID)?;
                if !saved["editing"].is_object() || !saved["subtitles"].is_boolean() {
                    return Err(INVALID.into());
                }
                timelines.push(saved.get("timeline").ok_or(INVALID)?);
            }
        }
        if !seen.contains(active) {
            return Err(INVALID.into());
        }
    }
    Ok(timelines)
}

fn verify_lut(effects: &Value) -> Result<(), String> {
    let Some(lut) = effects.get("lut") else {
        return Ok(());
    };
    let invalid = "工程 LUT 数值无效或引用了外部文件，暂时无法迁移。";
    let size = lut["size"]
        .as_u64()
        .filter(|size| (2..=17).contains(size))
        .ok_or(invalid)?;
    let name = lut["name"]
        .as_str()
        .filter(|name| {
            !name.is_empty()
                && !name.contains(['/', '\\', ':'])
                && !name.chars().any(char::is_control)
        })
        .ok_or(invalid)?;
    let values = lut["values"].as_array().ok_or(invalid)?;
    if !name.to_ascii_lowercase().ends_with(".cube")
        || lut.as_object().is_none_or(|fields| fields.len() != 3)
        || values.len() as u64 != 3 * size.pow(3)
        || values
            .iter()
            .any(|v| !v.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)))
    {
        return Err(invalid.into());
    }
    Ok(())
}

fn strip_machine_data(draft: &mut ProjectDraft) {
    draft.ai_source = None;
    for state in draft.template_states.values_mut() {
        state.ai_source = None;
    }
    if let Some(timeline) = draft.timeline.as_mut().and_then(Value::as_object_mut) {
        timeline.remove("speechCache");
    }
    if let Some(tabs) = draft
        .timeline_book
        .as_mut()
        .and_then(|book| book.get_mut("tabs"))
        .and_then(Value::as_array_mut)
    {
        for tab in tabs {
            if let Some(timeline) = tab
                .pointer_mut("/draft/timeline")
                .and_then(Value::as_object_mut)
            {
                timeline.remove("speechCache");
            }
        }
    }
}

type MediaIds = BTreeMap<String, BTreeSet<String>>;

fn include_id(media: &mut MediaIds, id: &str) -> Result<(), String> {
    if !storage::valid_media_id(id) {
        return Err(REFERENCE.into());
    }
    media
        .entry(id[..64].to_string())
        .or_default()
        .insert(id.to_owned());
    Ok(())
}

fn dependencies(draft: &ProjectDraft) -> Result<MediaIds, String> {
    validate(draft)?;
    if draft.ai_source.is_some()
        || draft
            .template_states
            .values()
            .any(|state| state.ai_source.is_some())
    {
        return Err(UNSAFE.into());
    }
    let mut media = MediaIds::new();
    let known: BTreeSet<_> = draft
        .assets
        .values()
        .map(|asset| asset.asset_id.as_str())
        .collect();
    if looks_external(&draft.name)
        || draft
            .assets
            .values()
            .any(|asset| looks_external(&asset.name))
    {
        return Err(UNSAFE.into());
    }
    for id in &known {
        include_id(&mut media, id)?;
    }
    for state in draft.template_states.values() {
        for id in state.bindings.values() {
            // 模板切换从工程素材槽位重新取得素材，孤立的绑定在目标机无法使用。
            if !known.contains(id.as_str()) {
                return Err(REFERENCE.into());
            }
        }
        reject_nonportable(&state.template.manifest)?;
        verify_params(&state.params_text)?;
    }
    for body in [
        &draft.editing,
        &draft.timeline,
        &draft.timeline_book,
        &draft.template_manifest,
        &draft.media_catalog,
    ]
    .into_iter()
    .flatten()
    {
        reject_nonportable(body)?;
    }
    verify_params(&draft.params_text)?;
    for timeline in timeline_values(draft)? {
        if timeline["version"].as_u64() != Some(1)
            || ["width", "height"].iter().any(|key| {
                !timeline[*key]
                    .as_u64()
                    .is_some_and(|n| (16..=4096).contains(&n) && n % 2 == 0)
            })
        {
            return Err(INVALID.into());
        }
        let tracks = timeline["tracks"].as_array().ok_or(INVALID)?;
        let mut track_ids = BTreeSet::new();
        for track in tracks {
            let id = track["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(INVALID)?;
            if !track_ids.insert(id)
                || !matches!(track["kind"].as_str(), Some("video" | "audio"))
                || !track["name"].is_string()
                || !track["muted"].is_boolean()
                || !track["hidden"].is_boolean()
            {
                return Err(INVALID.into());
            }
        }
        if track_ids.is_empty() {
            return Err(INVALID.into());
        }
        let mut clip_ids = BTreeSet::new();
        for clip in timeline["clips"].as_array().ok_or(INVALID)? {
            let id = clip["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(INVALID)?;
            let duration = clip["duration"].as_u64().ok_or(INVALID)?;
            let start = clip["in"].as_u64().ok_or(INVALID)?;
            let fade_in = clip["fade_in"].as_u64().ok_or(INVALID)?;
            let fade_out = clip["fade_out"].as_u64().ok_or(INVALID)?;
            let fps = timeline["fps"].as_u64().unwrap_or(30);
            if !clip_ids.insert(id)
                || !clip["start"].is_u64()
                || !clip["volume_db"].is_number()
                || start > 3600 * fps
                || fade_in
                    .checked_add(fade_out)
                    .is_none_or(|sum| sum > duration)
                || !clip["track"]
                    .as_str()
                    .is_some_and(|track| track_ids.contains(track))
            {
                return Err(INVALID.into());
            }
            let slot = clip["asset"].as_str().ok_or(REFERENCE)?;
            if !super::sequences::bound_slot(draft, slot) {
                return Err(REFERENCE.into());
            }
            verify_lut(&clip["effects"])?;
        }
        if let Some(adjustments) = timeline.get("adjustments") {
            for layer in adjustments.as_array().ok_or(INVALID)? {
                verify_lut(&layer["effects"])?;
            }
        }
        if let Some(originals) = timeline.get("originals") {
            for row in originals.as_array().ok_or(INVALID)? {
                let asset = draft
                    .assets
                    .get(row["slot"].as_str().ok_or(REFERENCE)?)
                    .ok_or(REFERENCE)?;
                if row["sha256"].as_str() != Some(&asset.asset_id[..64]) {
                    return Err(REFERENCE.into());
                }
            }
        }
    }
    if media.values().map(BTreeSet::len).sum::<usize>() > MAX_MEDIA_IDS {
        return Err("归档的素材数量过多。".into());
    }
    Ok(media)
}

// 文件名只来自模块常量、UUID 或验证过的摘要，读写相对固定的目录句柄。
struct Directory {
    pin: PinnedObject,
    file: File,
}

impl Directory {
    fn open(path: &Path) -> Result<Self, String> {
        let pin = PinnedObject::pin(path, true)?;
        let file = grant::open_storage_file(path)?;
        let directory = Self { pin, file };
        directory.check()?;
        Ok(directory)
    }

    fn path(&self) -> &Path {
        self.pin.display()
    }

    fn check(&self) -> Result<(), String> {
        self.pin.check()?;
        if &grant::storage_identity_file(&self.file)? != self.pin.identity() {
            return Err(IO.into());
        }
        Ok(())
    }

    fn read_file(&self, name: &str) -> Result<File, String> {
        let file =
            grant::managed_child(&self.file, OsStr::new(name), false).map_err(|_| INVALID)?;
        if !file.metadata().map_err(|_| INVALID)?.is_file() {
            return Err(INVALID.into());
        }
        // 拒绝外部硬链接，且路径与目录句柄看到的文件必须同一身份。
        let pin = PinnedObject::pin(&self.path().join(name), false).map_err(|_| INVALID)?;
        if &grant::storage_identity_file(&file)? != pin.identity() {
            return Err(INVALID.into());
        }
        self.check()?;
        Ok(file)
    }

    fn exact_entries(&self, expected: &BTreeSet<&str>) -> Result<(), String> {
        self.check()?;
        let mut actual = BTreeSet::new();
        for entry in fs::read_dir(self.path()).map_err(|_| INVALID)? {
            let entry = entry.map_err(|_| INVALID)?;
            let name = entry.file_name().into_string().map_err(|_| INVALID)?;
            if !entry.file_type().map_err(|_| INVALID)?.is_file() {
                return Err(INVALID.into());
            }
            // Finder 可能在浏览归档时写入自己的显示设置，本模块不读取它。
            if name == ".DS_Store" {
                storage::plain_path(&entry.path()).map_err(|_| INVALID)?;
                continue;
            }
            if !expected.contains(name.as_str()) || !actual.insert(name) {
                return Err(INVALID.into());
            }
        }
        self.check()?;
        if actual.len() != expected.len() {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

struct OwnedEntries<'a> {
    dir: &'a Directory,
    entries: Vec<(String, ObjectId)>,
}

impl<'a> OwnedEntries<'a> {
    fn new(dir: &'a Directory) -> Self {
        Self {
            dir,
            entries: Vec::new(),
        }
    }

    fn create(&mut self, name: &str) -> Result<File, String> {
        self.dir.check()?;
        let file = grant::managed_child(&self.dir.file, OsStr::new(name), true).map_err(|_| IO)?;
        self.entries
            .push((name.to_owned(), grant::storage_identity_file(&file)?));
        Ok(file)
    }

    fn write(&mut self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let mut file = self.create(name)?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| IO)?;
        Ok(())
    }

    fn publish(
        &mut self,
        stage: &Directory,
        temporary: &str,
        file: &File,
        name: &str,
    ) -> Result<bool, String> {
        let identity = grant::storage_identity_file(file)?;
        stage.check()?;
        self.dir.check()?;
        if grant::storage_identity_file(&stage.read_file(temporary)?)? != identity {
            return Err(IO.into());
        }
        match publish_file(stage, temporary, file, self.dir, name) {
            Ok(()) => self.entries.push((name.to_owned(), identity.clone())),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Ok(false),
            Err(_) => return Err(IO.into()),
        }
        let placed =
            grant::managed_child(&self.dir.file, OsStr::new(name), false).map_err(|_| IO)?;
        if grant::storage_identity_file(&placed)? != identity {
            return Err(IO.into());
        }
        self.dir.check()?;
        Ok(true)
    }

    fn finish(mut self) {
        self.entries.clear();
    }
}

impl Drop for OwnedEntries<'_> {
    fn drop(&mut self) {
        for (name, identity) in self.entries.iter().rev() {
            let name = OsStr::new(name);
            if let Ok(file) = grant::managed_child(&self.dir.file, name, false) {
                grant::managed_remove(&self.dir.file, name, &file, identity);
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn publish_file(
    stage: &Directory,
    temporary: &str,
    _file: &File,
    dest: &Directory,
    name: &str,
) -> io::Result<()> {
    use std::{ffi::CString, os::fd::AsRawFd};
    let temporary = CString::new(temporary)?;
    let name = CString::new(name)?;
    // SAFETY: 两个打开的目录句柄和两个 C 字符串均有效。禁止覆盖目标。
    if unsafe {
        libc::renameatx_np(
            stage.file.as_raw_fd(),
            temporary.as_ptr(),
            dest.file.as_raw_fd(),
            name.as_ptr(),
            libc::RENAME_EXCL,
        )
    } == 0
    {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn publish_file(
    _stage: &Directory,
    _temporary: &str,
    file: &File,
    dest: &Directory,
    name: &str,
) -> io::Result<()> {
    grant::publish_file(file, &dest.file, OsStr::new(name))
}

struct NewArchive<'a> {
    parent: &'a Directory,
    path: PathBuf,
    identity: ObjectId,
    keep: bool,
}

impl<'a> NewArchive<'a> {
    fn create(parent: &'a Directory, name: &str) -> Result<Self, String> {
        parent.check()?;
        let path = parent.path().join(name);
        let created = create_archive_directory(parent, name)?;
        let archive = Self {
            parent,
            path,
            identity: grant::storage_identity_file(&created)?,
            keep: false,
        };
        parent.check()?;
        Ok(archive)
    }
}

impl Drop for NewArchive<'_> {
    fn drop(&mut self) {
        if !self.keep
            && self.parent.check().is_ok()
            && grant::storage_identity_path(&self.path).as_ref() == Ok(&self.identity)
        {
            // 不递归删除，以免误删外部程序移入的新文件。
            let _ = fs::remove_dir(&self.path);
        }
    }
}

#[cfg(target_os = "macos")]
fn create_archive_directory(parent: &Directory, name: &str) -> Result<File, String> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let name = CString::new(name).map_err(|_| IO)?;
    let dir = parent.file.as_raw_fd();
    // SAFETY: 路径为本模块生成的单一文件名，父目录在调用时保持打开。
    unsafe {
        if libc::mkdirat(dir, name.as_ptr(), 0o700) != 0 {
            return Err(IO.into());
        }
        let fd = libc::openat(
            dir,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        );
        if fd < 0 {
            let _ = libc::unlinkat(dir, name.as_ptr(), libc::AT_REMOVEDIR);
            return Err(IO.into());
        }
        Ok(File::from_raw_fd(fd))
    }
}

#[cfg(windows)]
fn create_archive_directory(parent: &Directory, name: &str) -> Result<File, String> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use windows_sys::{
        Wdk::{
            Foundation::OBJECT_ATTRIBUTES,
            Storage::FileSystem::{
                NtCreateFile, FILE_CREATE, FILE_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT,
                FILE_SYNCHRONOUS_IO_NONALERT,
            },
        },
        Win32::{
            Foundation::{OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, UNICODE_STRING},
            Storage::FileSystem::{
                FILE_GENERIC_READ, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
            },
            System::IO::IO_STATUS_BLOCK,
        },
    };
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    let len = u16::try_from(wide.len() * 2).map_err(|_| IO)?;
    let name = UNICODE_STRING {
        Length: len,
        MaximumLength: len,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.file.as_raw_handle(),
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        ..Default::default()
    };
    let mut handle = std::ptr::null_mut();
    let mut status = IO_STATUS_BLOCK::default();
    // SAFETY: 父目录句柄始终打开，所有输入和输出缓冲区均在本次调用内有效。
    let result = unsafe {
        NtCreateFile(
            &mut handle,
            FILE_GENERIC_READ,
            &attributes,
            &mut status,
            std::ptr::null(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            FILE_CREATE,
            FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null(),
            0,
        )
    };
    if result < 0 {
        return Err(IO.into());
    }
    // SAFETY: NtCreateFile 成功后返回归本函数所有的新句柄。
    Ok(unsafe { File::from_raw_handle(handle) })
}

fn read_small(dir: &Directory, name: &str, limit: u64) -> Result<Vec<u8>, String> {
    let mut file = dir.read_file(name)?;
    let stamp = grant::storage_stamp(&file)?;
    if stamp.size > limit {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::with_capacity(stamp.size as usize);
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 != stamp.size || grant::storage_stamp(&file)? != stamp {
        return Err(INVALID.into());
    }
    Ok(bytes)
}

// 流式核对准确字节数、摘要和源对象变化。也用于核对别名和已有本地文件。
fn transfer(mut source: &File, size: u64, digest: &str, mut out: impl Write) -> Result<(), String> {
    let stamp = grant::storage_stamp(source)?;
    if size == 0 || stamp.size != size {
        return Err(MEDIA.into());
    }
    source.seek(SeekFrom::Start(0)).map_err(|_| IO)?;
    let mut bytes = [0u8; 128 * 1024];
    let mut hasher = Sha256::new();
    let mut remaining = size;
    while remaining > 0 {
        let limit = remaining.min(bytes.len() as u64) as usize;
        let count = source.read(&mut bytes[..limit]).map_err(|_| IO)?;
        if count == 0 {
            return Err(MEDIA.into());
        }
        hasher.update(&bytes[..count]);
        out.write_all(&bytes[..count]).map_err(|_| IO)?;
        remaining -= count as u64;
    }
    if source.read(&mut bytes[..1]).map_err(|_| IO)? != 0
        || grant::storage_stamp(source)? != stamp
        || format!("{:x}", hasher.finalize()) != digest
    {
        return Err(MEDIA.into());
    }
    Ok(())
}

fn open_media(cfg: &storage::StorageConfig, id: &str) -> Result<File, String> {
    for root in cfg.roots() {
        let root = Path::new(root);
        let media = root.join("media");
        match fs::symlink_metadata(media.join(id)) {
            Ok(_) => {
                storage::check_root(root)?;
                return Directory::open(&media)?
                    .read_file(id)
                    .map_err(|_| MEDIA.into());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err(MEDIA.into()),
        }
    }
    Err(MEDIA.into())
}

fn archive_folder_name(name: &str) -> String {
    let stem: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
        .take(36)
        .collect();
    let id = Uuid::new_v4();
    format!("LycheeCut-{}-{id}.lycheecut", stem.trim())
}

fn load_export(
    cfg: &storage::StorageConfig,
    owner: &str,
    id: &str,
    revision: &str,
) -> Result<StoredProject, String> {
    let path = locate(cfg, id)?;
    let saved = PinnedObject::pin(&path, false)?;
    let (project, actual) = read(&path, id, owner)?;
    saved.check()?;
    if actual != revision {
        return Err("工程已更改，请重新打开并保存后再归档。".into());
    }
    Ok(project)
}

fn export_archive(
    cfg: &storage::StorageConfig,
    owner: &str,
    id: &str,
    revision: &str,
    parent: &Directory,
    check_templates: impl Fn(&mut ProjectDraft) -> Result<(), String>,
    check: impl Fn() -> Result<(), String>,
) -> Result<ArchiveReport, String> {
    let mut project = load_export(cfg, owner, id, revision)?;
    strip_machine_data(&mut project.draft);
    let media = dependencies(&project.draft)?;
    if media
        .values()
        .flatten()
        .any(|id| project.unlinked_media.contains(id))
    {
        return Err(MEDIA.into());
    }
    check_templates(&mut project.draft)?;
    validate(&project.draft)?;
    let draft = serde_json::to_vec(&project.draft).map_err(|_| INVALID)?;
    if draft.len() as u64 > LIMIT {
        return Err(INVALID.into());
    }
    let mut archive = NewArchive::create(parent, &archive_folder_name(&project.draft.name))?;
    let dir = Directory::open(&archive.path)?;
    if dir.pin.identity() != &archive.identity {
        return Err(IO.into());
    }
    let mut owned = OwnedEntries::new(&dir);
    let mut blobs = Vec::new();
    let mut total = 0u64;
    for (digest, ids) in &media {
        check()?;
        let mut size = None;
        for id in ids {
            let source = open_media(cfg, id)?;
            if let Some(size) = size {
                // 同摘要但不同后缀也核对原本的每个托管对象。
                transfer(&source, size, digest, io::sink())?;
            } else {
                let length = grant::storage_stamp(&source)?.size;
                let output = owned.create(digest)?;
                transfer(&source, length, digest, &output)?;
                output.sync_all().map_err(|_| IO)?;
                transfer(&output, length, digest, io::sink())?;
                size = Some(length);
            }
        }
        let bytes = size.ok_or(INVALID)?;
        total = total.checked_add(bytes).ok_or(INVALID)?;
        blobs.push(Blob {
            sha256: digest.clone(),
            bytes,
        });
    }
    owned.write(DRAFT, &draft)?;
    let manifest = Manifest {
        format: FORMAT.into(),
        version: VERSION,
        draft_sha256: sha256(&draft),
        media: blobs,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|_| INVALID)?;
    if manifest_bytes.len() as u64 > MANIFEST_LIMIT {
        return Err(INVALID.into());
    }
    check()?;
    parent.check()?;
    load_export(cfg, owner, id, revision)?;
    // 清单最后写入。没有清单的目录不会被识别为有效归档。
    owned.write(MANIFEST, &manifest_bytes)?;
    dir.check()?;
    owned.finish();
    archive.keep = true;
    Ok(ArchiveReport {
        name: project.draft.name,
        assets: media.len(),
        bytes: total,
        project_id: None,
        revision: None,
    })
}

fn read_manifest(dir: &Directory) -> Result<Manifest, String> {
    let manifest: Manifest =
        serde_json::from_slice(&read_small(dir, MANIFEST, MANIFEST_LIMIT)?).map_err(|_| INVALID)?;
    if manifest.format != FORMAT
        || manifest.version != VERSION
        || !is_sha256(&manifest.draft_sha256)
        || manifest.media.len() > MAX_MEDIA_IDS
    {
        return Err(INVALID.into());
    }
    Ok(manifest)
}

fn import_archive(
    cfg: &storage::StorageConfig,
    owner: &str,
    dir: &Directory,
    check_templates: impl Fn(&mut ProjectDraft) -> Result<(), String>,
    check: impl Fn() -> Result<(), String>,
) -> Result<ArchiveReport, String> {
    let manifest = read_manifest(dir)?;
    let bytes = read_small(dir, DRAFT, LIMIT)?;
    if sha256(&bytes) != manifest.draft_sha256 {
        return Err(INVALID.into());
    }
    let mut draft: ProjectDraft = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let media = dependencies(&draft)?;
    let mut expected = BTreeSet::from([MANIFEST, DRAFT]);
    let mut bytes = 0u64;
    for blob in &manifest.media {
        if !is_sha256(&blob.sha256)
            || !media.contains_key(&blob.sha256)
            || !expected.insert(&blob.sha256)
            || blob.bytes == 0
        {
            return Err(INVALID.into());
        }
        bytes = bytes.checked_add(blob.bytes).ok_or(INVALID)?;
    }
    if manifest.media.len() != media.len() {
        return Err(INVALID.into());
    }
    dir.exact_entries(&expected)?;
    check_templates(&mut draft)?;
    validate(&draft)?;
    let stage = Directory::open(&storage::directory(cfg, "staging")?)?;
    let target = Directory::open(&storage::directory(cfg, "media")?)?;
    let projects = Directory::open(&storage::directory(cfg, "projects")?)?;
    let project_id = Uuid::new_v4().to_string();
    let project_name = format!("{project_id}.json");
    // 检查旧工作盘，当前工作盘另有原子发布保护。
    for root in cfg.roots() {
        match fs::symlink_metadata(Path::new(root).join("projects").join(&project_name)) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err("无法分配新的工程标识。".into()),
        }
    }
    let project = StoredProject {
        owner_scope: Some(owner.to_owned()),
        unlinked_media: vec![],
        format: "likeai-editor-project".into(),
        schema_version: 2,
        id: project_id.clone(),
        template_id: draft.template_id.clone(),
        renderer_version: "0.1.0".into(),
        updated_at: now_millis()?,
        draft,
    };
    let encoded = serde_json::to_vec(&project).map_err(|_| INVALID)?;
    let revision = sha256(&encoded);
    if owner.is_empty() || encoded.len() as u64 > LIMIT {
        return Err(INVALID.into());
    }
    let mut published = OwnedEntries::new(&target);
    for blob in &manifest.media {
        check()?;
        let source = dir.read_file(&blob.sha256)?;
        // 即使目标素材已存在，也必须核对归档中的原始副本。
        for id in media.get(&blob.sha256).ok_or(INVALID)? {
            let mut staged = OwnedEntries::new(&stage);
            let temporary = format!("{}.archive-part", Uuid::new_v4());
            let output = staged.create(&temporary)?;
            transfer(&source, blob.bytes, &blob.sha256, &output)?;
            output.sync_all().map_err(|_| IO)?;
            transfer(&output, blob.bytes, &blob.sha256, io::sink())?;
            if !published.publish(&stage, &temporary, &output, id)? {
                transfer(&target.read_file(id)?, blob.bytes, &blob.sha256, io::sink())?;
            }
        }
    }
    dir.exact_entries(&expected)?;
    check()?;
    target.check()?;
    let mut staged = OwnedEntries::new(&stage);
    let temporary = format!("{}.archive-part", Uuid::new_v4());
    let mut file = staged.create(&temporary)?;
    file.write_all(&encoded)
        .and_then(|_| file.sync_all())
        .map_err(|_| IO)?;
    // 校验实际暂存字节，确保回执与稍后重新打开的修订完全一致。
    if read_small(&stage, &temporary, LIMIT)? != encoded {
        return Err(IO.into());
    }
    let mut committed = OwnedEntries::new(&projects);
    if !committed.publish(&stage, &temporary, &file, &project_name)? {
        return Err("新工程位置已被占用。".into());
    }
    committed.finish();
    published.finish();
    Ok(ArchiveReport {
        name: project.draft.name,
        assets: media.len(),
        bytes,
        project_id: Some(project_id),
        revision: Some(revision),
    })
}

fn validate_request(input: &Value, fields: &[&str]) -> Result<(), String> {
    let input = input
        .as_object()
        .ok_or("工程归档仅支持从编辑器主窗口操作。")?;
    if input.len() != fields.len()
        || fields
            .iter()
            .any(|field| !input.get(*field).is_some_and(Value::is_string))
    {
        return Err("工程归档只接受编辑器工作区与工程修订，不接收路径或 MCP 授权。".into());
    }
    Ok(())
}

const TEMPLATE_ERROR: &str = "本机缺少工程引用的模板版本或模板依赖校验失败，请先安装该版本后重试。";

fn template_version(
    app: &tauri::AppHandle,
    cfg: &storage::StorageConfig,
    id: &str,
    saved_hash: &str,
    saved_manifest: Option<&Value>,
    importing: bool,
) -> Result<String, String> {
    let embedded = saved_manifest.and_then(|manifest| manifest.get("package_hash"));
    let embedded = match embedded {
        Some(value) => value
            .as_str()
            .filter(|hash| is_sha256(hash))
            .ok_or(TEMPLATE_ERROR)?,
        None => "",
    };
    let wanted = if saved_hash.is_empty() {
        embedded
    } else {
        saved_hash
    };
    if (!embedded.is_empty() && embedded != wanted)
        || (!wanted.is_empty() && !is_sha256(wanted))
        || (importing && saved_hash.is_empty())
    {
        return Err(TEMPLATE_ERROR.into());
    }
    // 只解析此机已安装或内置的模板。归档不包含可执行模板包，也不调用同步/安装命令。
    let resolved = crate::templates::resolve(app, cfg, id, wanted).map_err(|_| TEMPLATE_ERROR)?;
    let version = resolved["hash"]
        .as_str()
        .filter(|hash| is_sha256(hash))
        .ok_or(TEMPLATE_ERROR)?;
    if !wanted.is_empty() && wanted != version {
        return Err(TEMPLATE_ERROR.into());
    }
    if let Some(saved) = saved_manifest {
        let path = resolved["directory"].as_str().ok_or(TEMPLATE_ERROR)?;
        let dir = Directory::open(Path::new(path)).map_err(|_| TEMPLATE_ERROR)?;
        let bytes = read_small(&dir, "manifest.json", LIMIT).map_err(|_| TEMPLATE_ERROR)?;
        let local: Value = serde_json::from_slice(&bytes).map_err(|_| TEMPLATE_ERROR)?;
        let expected = saved.as_object().ok_or(TEMPLATE_ERROR)?;
        let checked = local.as_object().ok_or(TEMPLATE_ERROR)?;
        // package_hash 是模板目录附加的索引信息，文件清单本身不包含它。
        if !expected
            .iter()
            .filter(|(key, _)| key.as_str() != "package_hash")
            .eq(checked.iter())
        {
            return Err(TEMPLATE_ERROR.into());
        }
    }
    Ok(version.to_owned())
}

fn check_template_versions(
    app: &tauri::AppHandle,
    cfg: &storage::StorageConfig,
    draft: &mut ProjectDraft,
    importing: bool,
) -> Result<(), String> {
    if draft.template_chosen || draft.template_manifest.is_some() || !draft.template_hash.is_empty()
    {
        draft.template_hash = template_version(
            app,
            cfg,
            &draft.template_id,
            &draft.template_hash,
            draft.template_manifest.as_ref(),
            importing,
        )?;
    }
    for (_, mut state) in std::mem::take(&mut draft.template_states) {
        state.template.hash = template_version(
            app,
            cfg,
            &state.template.id,
            &state.template.hash,
            Some(&state.template.manifest),
            importing,
        )?;
        if draft
            .template_states
            .insert(
                format!("{}:{}", state.template.id, state.template.hash),
                state,
            )
            .is_some()
        {
            return Err(TEMPLATE_ERROR.into());
        }
    }
    Ok(())
}

fn check_selected_directory(
    directory: &Directory,
    cfg: &storage::StorageConfig,
    settings: &Path,
) -> Result<(), String> {
    for path in cfg
        .roots()
        .chain(cfg.cache_root.as_deref())
        .map(Path::new)
        .chain([settings])
    {
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Ok(_) => (),
            Err(_) => return Err(IO.into()),
        }
        if directory
            .pin
            .has_ancestor_identity(&grant::workspace_identity(path)?)
        {
            return Err("请在应用工作目录、缓存和配置目录之外选择归档文件夹。".into());
        }
    }
    directory.check()
}

fn choose_archive_folder(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    workspace_id: &str,
    export: Option<(&str, &str)>,
) -> Result<Option<ArchiveReport>, String> {
    let state = app.state::<storage::StorageState>();
    let (initial, root, owner) = {
        let workspace = state.lock()?;
        workspace.require_session(workspace_id)?;
        let _lease = storage::operation_lease(app)?;
        let cfg = storage::config(app)?;
        let root = grant::workspace_identity(Path::new(&cfg.active_root))?;
        if let Some((project_id, revision)) = export {
            load_export(&cfg, &workspace.owner, project_id, revision)?;
        }
        (cfg, root, workspace.owner.clone())
    };
    require_project_window(window)?;
    let Some(location) = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title(if export.is_some() {
            "选择存放新工程归档的文件夹"
        } else {
            "选择要导入的工程归档文件夹"
        })
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = location.into_path().map_err(|_| "请选择本机文件夹。")?;
    require_project_window(window)?;
    let directory = Directory::open(Path::new(&crate::clean_path(&path)))?;
    let workspace = state.lock()?;
    workspace.require_session(workspace_id)?;
    let _lease = storage::operation_lease(app)?;
    let _media = storage::media_lease(app, export.is_some())?;
    let cfg = storage::config(app)?;
    if cfg != initial
        || workspace.owner != owner
        || grant::workspace_identity(Path::new(&cfg.active_root))? != root
    {
        return Err("工作区或磁盘已变化，请重新选择。".into());
    }
    check_selected_directory(&directory, &cfg, &storage::config_directory(app)?)?;
    let check = || require_project_window(window);
    match export {
        Some((id, revision)) => export_archive(
            &cfg,
            &owner,
            id,
            revision,
            &directory,
            |draft| check_template_versions(app, &cfg, draft, false),
            check,
        ),
        None => import_archive(
            &cfg,
            &owner,
            &directory,
            |draft| check_template_versions(app, &cfg, draft, true),
            check,
        ),
    }
    .map(Some)
}

fn check_request(request: tauri::ipc::Request<'_>, fields: &[&str]) -> Result<(), String> {
    match request.body() {
        tauri::ipc::InvokeBody::Json(input) => validate_request(input, fields),
        tauri::ipc::InvokeBody::Raw(_) => Err("工程归档仅支持从编辑器主窗口操作。".into()),
    }
}

#[tauri::command]
pub async fn export_editor_archive(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    workspace_id: String,
    project_id: String,
    expected_revision: String,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<ArchiveReport>, String> {
    check_request(request, &["workspaceId", "projectId", "expectedRevision"])?;
    require_project_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        choose_archive_folder(
            &app,
            &window,
            &workspace_id,
            Some((&project_id, &expected_revision)),
        )
    })
    .await
    .map_err(|_| "工程归档中断，请检查归档目录。".to_string())?
}

#[tauri::command]
pub async fn import_editor_archive(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    workspace_id: String,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<ArchiveReport>, String> {
    check_request(request, &["workspaceId"])?;
    require_project_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        choose_archive_folder(&app, &window, &workspace_id, None)
    })
    .await
    .map_err(|_| "工程导入中断，请检查工作目录。".to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = PathBuf::from(crate::clean_path(
                &std::env::temp_dir().canonicalize().unwrap(),
            ))
            .join(Uuid::new_v4().to_string());
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn workspace(&self, name: &str) -> storage::StorageConfig {
            let root = self.0.join(name);
            fs::create_dir(&root).unwrap();
            for dir in ["projects", "media", "staging"] {
                fs::create_dir(root.join(dir)).unwrap();
            }
            fs::write(
                root.join(".likeai-workspace.json"),
                "lycheecut-workspace-v1",
            )
            .unwrap();
            serde_json::from_value(
                json!({"schema_version": 1, "active_root": root, "previous_roots": []}),
            )
            .unwrap()
        }
        fn folder(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir(&path).unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    const OWNER: &str = "first-machine-owner";
    const HASH: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const OTHER_HASH: &str = "cb8379ac2098aa165029e3938a51da0bcecfc008fd6795f401178647f96c5b34";

    fn saved(cfg: &storage::StorageConfig, draft: Value) -> (String, String) {
        let id = Uuid::new_v4().to_string();
        let path = Path::new(&cfg.active_root)
            .join("projects")
            .join(format!("{id}.json"));
        let doc = json!({
            "format": "likeai-editor-project", "schema_version": 2, "id": id,
            "owner_scope": OWNER, "renderer_version": "0.1.0", "updated_at": 1,
            "template_id": "pip-lineart", "draft": draft
        });
        let content = serde_json::to_vec(&doc).unwrap();
        fs::write(&path, &content).unwrap();
        (id, sha256(&content))
    }
    fn timeline(slot: &str) -> Value {
        json!({"version":1,"fps":30,"width":1080,"height":1440,
             "tracks":[{"id":"v1","name":"视频","kind":"video","muted":false,"hidden":false}],
             "clips":[{"id":"clip","asset":slot,"track":"v1","start":0,"in":0,"duration":30,
                 "volume_db":0,"fade_in":0,"fade_out":0}]})
    }
    fn draft() -> Value {
        json!({"name":"迁移草稿","assets":{},"transcript":"编辑文稿","params_text":"{}",
           "subtitles":false,"profile":"balanced","template_chosen":false,"timeline_active":true})
    }
    fn put_media(cfg: &storage::StorageConfig, id: &str, bytes: &[u8]) {
        fs::write(Path::new(&cfg.active_root).join("media").join(id), bytes).unwrap();
    }
    fn media(cfg: &storage::StorageConfig, id: &str) -> PathBuf {
        Path::new(&cfg.active_root).join("media").join(id)
    }
    fn directory_count(path: &Path) -> usize {
        fs::read_dir(path).unwrap().count()
    }
    fn only_child(parent: &Path) -> PathBuf {
        assert_eq!(directory_count(parent), 1);
        fs::read_dir(parent)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path()
    }
    fn export_fixture(
        cfg: &storage::StorageConfig,
        id: &str,
        revision: &str,
        dest: &Path,
    ) -> Result<ArchiveReport, String> {
        export_archive(
            cfg,
            OWNER,
            id,
            revision,
            &Directory::open(dest)?,
            |_| Ok(()),
            || Ok(()),
        )
    }
    fn import_fixture(
        cfg: &storage::StorageConfig,
        source: &Path,
    ) -> Result<ArchiveReport, String> {
        import_archive(
            cfg,
            "second-machine-owner",
            &Directory::open(source)?,
            |_| Ok(()),
            || Ok(()),
        )
    }

    #[test]
    fn archive_round_trip_deduplicates_hashes_and_keeps_inactive_timeline_and_lut() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let to = f.workspace("to");
        let dest = f.folder("archive-out");
        let first = format!("{HASH}.mp4");
        let alias = format!("{HASH}.mov");
        let unused = format!("{OTHER_HASH}.wav");
        put_media(&from, &first, b"abc");
        put_media(&from, &alias, b"abc");
        put_media(&from, &unused, b"def");
        let mut d = draft();
        d["assets"] = json!({
            "asset_first":{"asset_id":first,"kind":"video","name":"主片"},
            "lib_alias":{"asset_id":alias,"kind":"video","name":"别名"},
            "lib_unused":{"asset_id":unused,"kind":"audio","name":"素材库未上轨"}
        });
        let catalog = json!({"bins":[{"id":"extras","name":"未上轨","parentId":null}],
            "entries":{(&unused):{"binId":"extras","tags":["可选"],"favorite":true}}, "collections":[]});
        d["media_catalog"] = catalog.clone();
        d["timeline"] = timeline("asset_first");
        let legacy_effects = json!({"similarity":35,"blend":"screen"});
        d["timeline"]["clips"][0]["effects"] = legacy_effects.clone();
        let lut = json!({"name":"normal.cube","size":2,"values":vec![0.5; 24]});
        let mut alt = timeline("lib_alias");
        alt["clips"][0]["effects"] = json!({"look":"custom","lut":lut});
        d["timeline_book"] = json!({"activeId":"main","tabs":[
            {"id":"main","name":"主剪辑","purpose":"当前"},
            {"id":"alt","name":"备选","purpose":"另一个版本","draft":{"timeline":alt,"editing":{},"subtitles":false}}
        ]});
        d["ai_source"] = json!({"api_base":"https://example.invalid/private-backend","job_id":"job_secret_source","assets":{}});
        d["timeline"]["speechCache"] = json!({"private-cache-reference": true});
        let (id, revision) = saved(&from, d);
        let report = export_fixture(&from, &id, &revision, &dest).unwrap();
        assert_eq!((report.assets, report.bytes), (2, 6));
        let response = serde_json::to_value(&report).unwrap();
        assert!(response.get("revision").is_none());
        assert!(response.get("project_id").is_none());
        let archive = only_child(&dest);
        let exported = fs::read_to_string(archive.join("draft.json")).unwrap();
        for forbidden in [
            "first-machine-owner",
            "private-backend",
            "job_secret_source",
            "speechCache",
            &id,
            &from.active_root,
        ] {
            assert!(!exported.contains(forbidden));
        }
        let report = import_fixture(&to, &archive).unwrap();
        let response = serde_json::to_value(&report).unwrap();
        let revision = response["revision"]
            .as_str()
            .expect("导入回执必须提供修订号")
            .to_owned();
        assert!(is_sha256(&revision));
        let new_id = report.project_id.unwrap();
        assert_ne!(new_id, id);
        fs::remove_dir_all(archive).unwrap();
        fs::remove_dir_all(&from.active_root).unwrap();
        let file = super::super::locate(&to, &new_id).unwrap();
        let (imported, opened_revision) =
            super::super::read(&file, &new_id, "second-machine-owner").unwrap();
        assert_eq!(revision, opened_revision);
        assert_eq!(imported.draft.assets.len(), 3);
        assert_eq!(imported.draft.media_catalog, Some(catalog));
        assert_eq!(
            imported.draft.timeline.unwrap()["clips"][0]["effects"],
            legacy_effects
        );
        assert_eq!(
            imported.draft.timeline_book.unwrap()["tabs"][1]["draft"]["timeline"]["clips"][0]
                ["effects"]["lut"],
            lut
        );
        for (id, content) in [(&first, b"abc"), (&alias, b"abc"), (&unused, b"def")] {
            assert_eq!(fs::read(media(&to, id)).unwrap(), content);
        }
        assert_eq!(
            directory_count(&Path::new(&to.active_root).join("staging")),
            0
        );
    }

    #[test]
    fn compositing_plain_project_reopens_without_rewriting_and_rejects_bad_saves() {
        let fixture = Fixture::new();
        let cfg = fixture.workspace("plain");
        let mut data = draft();
        data["timeline"] = timeline("main");
        put_media(&cfg, &format!("{HASH}.mp4"), b"abc");
        data["assets"]["main"] =
            json!({"asset_id":format!("{HASH}.mp4"),"name":"视频","kind":"video"});
        data["timeline"]["clips"][0]["effects"] = json!({"similarity":18.5,"alphaMode":"premultiplied",
            "blend":"difference","chromaSoftness":0,"spillSuppression":60,"invertKey":false});
        let (id, _) = saved(&cfg, data.clone());
        let path = locate(&cfg, &id).unwrap();
        let (mut project, _) = read(&path, &id, OWNER).unwrap();
        let revision = super::super::persist(&cfg, &project).unwrap().revision;
        project.draft.timeline.as_mut().unwrap()["clips"][0]["effects"]["similarity"] = json!(101);
        assert!(super::super::persist(&cfg, &project).is_err());
        let (opened, actual) = read(&path, &id, OWNER).unwrap();
        assert_eq!(actual, revision);
        assert_eq!(opened.draft.timeline.as_ref(), Some(&data["timeline"]));
        fs::write(&path, serde_json::to_vec(&project).unwrap()).unwrap();
        assert!(read(&path, &id, OWNER).is_err());
        let dest = fixture.folder("export");
        assert!(export_fixture(&cfg, &id, &sha256(&fs::read(&path).unwrap()), &dest).is_err());
        assert_eq!(directory_count(&dest), 0);
    }

    #[test]
    fn nested_archive_roundtrip_keeps_motion_and_refuses_tampered_graph_before_publish() {
        let fixture = Fixture::new();
        let from = fixture.workspace("from");
        let to = fixture.workspace("to");
        let dest = fixture.folder("export");
        let mut data = draft();
        let mut parent = timeline("unused");
        parent["clips"] = json!([]);
        parent["nested"] = json!([{"id":"card","sourceId":"child","start":0,"in":0,"duration":30}]);
        let mut child = timeline("lib_video");
        child["clips"][0]["effects"] = json!({"chroma":"#00ff00","similarity":25,"chromaSoftness":37.5,
            "spillSuppression":80,"invertKey":true,"alphaMode":"opaque","blend":"softlight"});
        child["graphics"] = json!([
            {"id":"label","kind":"text","text":"跟随","color":"#ffffff","fontSize":5,"align":"center",
             "start":0,"duration":30,"x":50,"y":50,"width":10,"height":20,"opacity":100,
             "parentId":"box","parentAnchor":{"x":-120.25,"y":150}},
            {"id":"box","kind":"shape","shape":"ellipse","color":"#ffffff","start":0,"duration":30,
             "x":50,"y":50,"width":10,"height":20,"opacity":100,"motionPath":[{"frame":0,"x":0,"y":0}]}
        ]);
        data["timeline"] = parent.clone();
        data["editing"] = json!({});
        data["timeline_book"] = json!({"activeId":"root","tabs":[{"id":"root","name":"主剪辑","purpose":"当前"},
            {"id":"child","name":"子线","purpose":"嵌套","draft":{"timeline":child,"editing":{},"subtitles":true}}]});
        let asset_id = format!("{HASH}.mp4");
        put_media(&from, &asset_id, b"abc");
        data["assets"]["lib_video"] = json!({"name":"子片","kind":"video","asset_id":asset_id});
        let id = Uuid::new_v4().to_string();
        let mut project: StoredProject = serde_json::from_value(json!({
            "format":"likeai-editor-project","schema_version":2,"id":id,"owner_scope":OWNER,
            "template_id":"pip-lineart","renderer_version":"0.1.0","updated_at":1,"draft":data
        }))
        .unwrap();
        let revision = super::super::persist(&from, &project).unwrap().revision;
        project.draft.timeline.as_mut().unwrap()["nested"][0]["in"] = json!(1);
        assert!(super::super::persist(&from, &project).is_err());
        let (reopened, actual) = read(&locate(&from, &id).unwrap(), &id, OWNER).unwrap();
        assert_eq!(actual, revision);
        assert_eq!(reopened.draft.timeline.as_ref(), Some(&parent));
        assert_eq!(
            reopened.draft.timeline_book.as_ref(),
            Some(&data["timeline_book"])
        );
        export_fixture(&from, &id, &revision, &dest).unwrap();
        let archive = only_child(&dest);
        let result = import_fixture(&to, &archive).unwrap();
        let imported = result.project_id.unwrap();
        let (opened, _) = read(
            &locate(&to, &imported).unwrap(),
            &imported,
            "second-machine-owner",
        )
        .unwrap();
        assert_eq!(opened.draft.timeline, Some(parent));
        assert_eq!(
            opened.draft.timeline_book.as_ref(),
            Some(&data["timeline_book"])
        );
        assert_eq!(fs::read(media(&to, &asset_id)).unwrap(), b"abc");
        let fresh = fixture.workspace("fresh");
        let mut manifest: Manifest =
            serde_json::from_slice(&fs::read(archive.join(MANIFEST)).unwrap()).unwrap();
        for (pointer, key, value) in [
            (
                "",
                "nested",
                json!([{"id":"back","sourceId":"root","start":0,"in":0,"duration":1}]),
            ),
            ("/clips/0/effects", "alphaMode", json!("invalid")),
            ("/clips/0/effects", "chroma", json!("../../key")),
            ("/graphics/0", "parentId", json!("card")),
            (
                "/graphics/0",
                "parentAnchor",
                json!({"x":0,"y":0,"url":"file:///input"}),
            ),
            ("/graphics/1", "motionPath", json!("../input")),
        ] {
            let mut tampered = data.clone();
            let source = &mut tampered["timeline_book"]["tabs"][1]["draft"]["timeline"];
            source.pointer_mut(pointer).unwrap()[key] = value;
            let bytes = serde_json::to_vec(&tampered).unwrap();
            manifest.draft_sha256 = sha256(&bytes);
            fs::write(archive.join(DRAFT), bytes).unwrap();
            fs::write(
                archive.join(MANIFEST),
                serde_json::to_vec(&manifest).unwrap(),
            )
            .unwrap();
            assert!(import_fixture(&fresh, &archive).is_err(), "{key}");
            for name in ["projects", "media", "staging"] {
                assert_eq!(
                    directory_count(&Path::new(&fresh.active_root).join(name)),
                    0
                );
            }
        }
    }

    #[test]
    fn never_exports_stale_revision_or_unbound_inactive_timeline() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let dest = f.folder("archive-out");
        let (id, _) = saved(&from, draft());
        let result = export_fixture(&from, &id, HASH, &dest);
        assert!(
            matches!(result, Err(ref error) if error.contains("更改") || error.contains("变化"))
        );
        let mut d = draft();
        d["timeline"] = timeline("asset_main");
        d["assets"] =
            json!({"asset_main":{"asset_id":format!("{HASH}.mp4"), "kind":"video", "name":"主片"}});
        d["timeline_book"] = json!({"activeId":"main","tabs":[
            {"id":"main","name":"主线","purpose":"当前"},
            {"id":"alt","name":"备选","purpose":"备选","draft":{"timeline":timeline("asset_unknown"),"editing":{},"subtitles":false}}
        ]});
        put_media(&from, &format!("{HASH}.mp4"), b"abc");
        let (id, revision) = saved(&from, d);
        let result = export_fixture(&from, &id, &revision, &dest);
        assert!(matches!(result, Err(ref error) if error.contains("引用")));
        assert_eq!(directory_count(&dest), 0);
    }

    #[test]
    fn wrong_media_digest_leaves_no_archive_or_import_files() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let to = f.workspace("to");
        let dest = f.folder("archive-out");
        let file_id = format!("{HASH}.mp4");
        let mut d = draft();
        d["assets"] = json!({"lib_unused":{"asset_id":file_id,"kind":"video","name":"素材"}});
        let (id, revision) = saved(&from, d);
        put_media(&from, &file_id, b"bad");
        let result = export_fixture(&from, &id, &revision, &dest);
        assert!(matches!(result, Err(ref error) if error.contains("校验")));
        assert_eq!(directory_count(&dest), 0);
        put_media(&from, &file_id, b"abc");
        export_fixture(&from, &id, &revision, &dest).unwrap();
        let archive = only_child(&dest);
        fs::write(archive.join(HASH), b"bad").unwrap();
        assert!(import_fixture(&to, &archive).is_err());
        for dir in ["media", "projects", "staging"] {
            assert_eq!(directory_count(&Path::new(&to.active_root).join(dir)), 0);
        }
    }

    #[test]
    fn invoking_with_mcp_scope_or_path_overrides_is_rejected() {
        assert!(validate_request(&json!({"workspaceId":"local"}), &["workspaceId"]).is_ok());
        for raw in [
            json!({"workspaceId":"local","mcpScope":null}),
            json!({"workspaceId":"local","path":"/tmp/archive"}),
        ] {
            assert!(validate_request(&raw, &["workspaceId"]).is_err());
        }
    }

    #[test]
    fn refuses_catalog_entry_without_a_project_asset_and_absolute_asset_name() {
        let f = Fixture::new();
        let cfg = f.workspace("from");
        let dest = f.folder("archive-out");
        let asset_id = format!("{HASH}.mp4");
        put_media(&cfg, &asset_id, b"abc");
        let mut orphan = draft();
        orphan["media_catalog"] = json!({"bins":[],"collections":[],
            "entries":{(&asset_id):{"binId":null,"tags":[],"favorite":true}}});
        let (id, revision) = saved(&cfg, orphan);
        assert!(export_fixture(&cfg, &id, &revision, &dest).is_err());
        let mut absolute = draft();
        absolute["assets"] =
            json!({"main":{"asset_id":asset_id,"kind":"video","name":"C:\\Private\\source.mp4"}});
        let (id, revision) = saved(&cfg, absolute);
        assert!(export_fixture(&cfg, &id, &revision, &dest).is_err());
        assert_eq!(directory_count(&dest), 0);
    }

    #[test]
    fn refuses_external_relative_paths_and_configuration_in_untyped_json() {
        let f = Fixture::new();
        let cfg = f.workspace("from");
        let dest = f.folder("archive-out");
        for (field, value) in [
            (
                "params_text",
                json!(r#"{"custom":"{\"api_key\":\"fixture-secret\"}"}"#),
            ),
            ("editing", json!({"inputPath":"some/local.mp4"})),
            ("editing", json!({"alternate":"file:///path/source.mp4"})),
            ("editing", json!({"alternate":"../other/source.mp4"})),
        ] {
            let mut d = draft();
            d[field] = value;
            let (id, revision) = saved(&cfg, d);
            assert!(
                export_fixture(&cfg, &id, &revision, &dest).is_err(),
                "{field}"
            );
            assert_eq!(directory_count(&dest), 0);
        }
    }

    #[test]
    fn existing_conflicting_media_is_preserved_and_earlier_writes_are_rolled_back() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let to = f.workspace("to");
        let dest = f.folder("archive-out");
        let first = format!("{HASH}.mp4");
        let second = format!("{OTHER_HASH}.wav");
        let mut d = draft();
        d["assets"] = json!({"lib_first":{"asset_id":first,"kind":"video","name":"主片"},
            "lib_second":{"asset_id":second,"kind":"audio","name":"音源"}});
        put_media(&from, &first, b"abc");
        put_media(&from, &second, b"def");
        let (id, revision) = saved(&from, d);
        export_fixture(&from, &id, &revision, &dest).unwrap();
        let source = only_child(&dest);
        put_media(&to, &second, b"bad");
        assert!(import_fixture(&to, &source).is_err());
        assert!(!media(&to, &first).exists());
        assert_eq!(fs::read(media(&to, &second)).unwrap(), b"bad");
        for dir in ["projects", "staging"] {
            assert_eq!(directory_count(&Path::new(&to.active_root).join(dir)), 0);
        }
        put_media(&to, &first, b"abc");
        put_media(&to, &second, b"def");
        let identity = grant::storage_identity_path(&media(&to, &first)).unwrap();
        let imported = import_fixture(&to, &source).unwrap();
        assert_eq!(
            grant::storage_identity_path(&media(&to, &first)).unwrap(),
            identity
        );
        let another = import_fixture(&to, &source).unwrap();
        assert_ne!(imported.project_id, another.project_id);
        assert_eq!(
            directory_count(&Path::new(&to.active_root).join("projects")),
            2
        );
    }

    #[test]
    fn unknown_manifest_duplicate_or_missing_digest_and_tampered_draft_stay_unpublished() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let to = f.workspace("to");
        let dest = f.folder("archive-out");
        let mut d = draft();
        let file_id = format!("{HASH}.mp4");
        d["assets"] = json!({"main":{"asset_id":file_id,"kind":"video","name":"素材"}});
        put_media(&from, &file_id, b"abc");
        let (id, revision) = saved(&from, d);
        export_fixture(&from, &id, &revision, &dest).unwrap();
        let source = only_child(&dest);
        let path = source.join("manifest.json");
        let good: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        for (field, bad) in [
            ("version", json!(42)),
            ("media", json!([])),
            ("media", json!([good["media"][0], good["media"][0]])),
            ("media", json!([{"sha256":"../../outside.dat","bytes":3}])),
            (
                "media",
                json!([{"sha256":HASH,"bytes":3,"path":"/home/source.mp4"}]),
            ),
        ] {
            let mut malformed = good.clone();
            malformed[field] = bad;
            fs::write(&path, malformed.to_string()).unwrap();
            assert!(import_fixture(&to, &source).is_err(), "{field}");
        }
        fs::write(&path, good.to_string()).unwrap();
        fs::write(source.join("draft.json"), b"{}").unwrap();
        assert!(import_fixture(&to, &source).is_err());
        for dir in ["media", "projects", "staging"] {
            assert_eq!(directory_count(&Path::new(&to.active_root).join(dir)), 0);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn refuses_symlinked_ancestor_archive_and_blob_and_hard_linked_blob() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let from = f.workspace("from");
        let to = f.workspace("to");
        let dest = f.folder("archive-out");
        let mut d = draft();
        let file_id = format!("{HASH}.mp4");
        d["assets"] = json!({"main":{"asset_id":file_id,"kind":"video","name":"素材"}});
        put_media(&from, &file_id, b"abc");
        let (id, revision) = saved(&from, d);
        export_fixture(&from, &id, &revision, &dest).unwrap();
        let source = only_child(&dest);
        let alias = f.0.join("alias");
        symlink(&dest, &alias).unwrap();
        assert!(export_fixture(&from, &id, &revision, &alias).is_err());
        assert!(import_fixture(&to, &alias.join(source.file_name().unwrap())).is_err());
        let leaf_alias = f.0.join("leaf-alias");
        symlink(&source, &leaf_alias).unwrap();
        assert!(import_fixture(&to, &leaf_alias).is_err());
        let blob = source.join(HASH);
        fs::remove_file(&blob).unwrap();
        symlink(media(&from, &file_id), &blob).unwrap();
        assert!(import_fixture(&to, &source).is_err());
        fs::remove_file(&blob).unwrap();
        fs::hard_link(media(&from, &file_id), &blob).unwrap();
        assert!(import_fixture(&to, &source).is_err());
        assert_eq!(fs::read(media(&from, &file_id)).unwrap(), b"abc");
        for dir in ["media", "projects", "staging"] {
            assert_eq!(directory_count(&Path::new(&to.active_root).join(dir)), 0);
        }
    }

    #[test]
    fn import_rejects_a_self_consistent_archive_with_an_invalid_canvas() {
        let f = Fixture::new();
        let to = f.workspace("to");
        let source = f.folder("archive");
        let mut d = draft();
        let mut empty = timeline("unused");
        empty["clips"] = json!([]);
        empty["width"] = json!(19);
        d["timeline"] = empty;
        let draft_bytes = serde_json::to_vec(&d).unwrap();
        fs::write(source.join(DRAFT), &draft_bytes).unwrap();
        fs::write(source.join(MANIFEST), json!({
            "format": FORMAT, "version": VERSION, "draft_sha256": sha256(&draft_bytes), "media": []
        }).to_string()).unwrap();
        assert!(import_fixture(&to, &source).is_err());
        assert_eq!(
            directory_count(&Path::new(&to.active_root).join("projects")),
            0
        );
    }

    #[test]
    fn export_rechecks_revision_after_copying_and_removes_partial_output() {
        let f = Fixture::new();
        let from = f.workspace("from");
        let dest = f.folder("archive-out");
        let file_id = format!("{HASH}.mp4");
        let mut d = draft();
        d["assets"] = json!({"main":{"asset_id":file_id,"kind":"video","name":"素材"}});
        put_media(&from, &file_id, b"abc");
        let (id, revision) = saved(&from, d);
        let saved = super::super::locate(&from, &id).unwrap();
        let scope = Directory::open(&dest).unwrap();
        let rounds = std::cell::Cell::new(0);
        let result = export_archive(
            &from,
            OWNER,
            &id,
            &revision,
            &scope,
            |_| Ok(()),
            || {
                rounds.set(rounds.get() + 1);
                if rounds.get() == 2 {
                    let mut changed: Value =
                        serde_json::from_slice(&fs::read(&saved).unwrap()).unwrap();
                    changed["updated_at"] = json!(2);
                    fs::write(&saved, changed.to_string()).unwrap();
                }
                Ok(())
            },
        );
        assert!(matches!(result, Err(ref error) if error.contains("更改")));
        assert_eq!(directory_count(&dest), 0);
    }
}
