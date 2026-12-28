//! 许可不落盘。所有源对象沿原始路径逐级打开，扫描和复制复用这些句柄。
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    fs::{File, Metadata},
    io,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) const INVALID: &str = "本地素材授权已失效，请重新选择并确认。";
const SOURCE_CHANGED: &str = "所选文件、目录或磁盘已变化，请重新选择。";
const LOCAL_ONLY: &str = "请选择本机普通文件或文件夹，不支持链接或网络位置。";
pub(crate) const MAX_FILES: u32 = 100;
pub(crate) const MAX_BYTES: u64 = 20 * 1024 * 1024 * 1024;
pub(crate) const TTL: Duration = Duration::from_secs(1800);
const PICK_TTL: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Context {
    pub workspace: String,
    pub document: Uuid,
    pub draft: Uuid,
    pub generation: u64,
    pub project: Option<String>,
    pub revision: Option<String>,
    pub root: ObjectId,
}
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Caller {
    Local,
    Mcp(Uuid),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Video,
    Image,
    Audio,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    pub kinds: Vec<Kind>,
    pub recursive: bool,
    pub max_files: u32,
    pub max_bytes: u64,
}
impl Scope {
    pub fn validate(&self) -> Result<(), String> {
        if self.kinds.is_empty()
            || self.kinds.len() > 3
            || self.kinds.iter().collect::<HashSet<_>>().len() != self.kinds.len()
            || self.max_files == 0
            || self.max_files > MAX_FILES
            || self.max_bytes == 0
            || self.max_bytes > MAX_BYTES
        {
            return Err("请选择有效的媒体类型和导入额度。".into());
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Lifetime {
    Once,
    Session,
    Permanent,
}
pub(crate) trait Clock: Send + Sync {
    fn now(&self) -> Instant;
}
pub(crate) struct SystemClock;
impl Clock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
}

// SourceLease 只由原生适配器构造，不能由 IPC 参数反序列化。
// B/C 的 validate 必须核对真实连接或对话，断线时调用 revoke。
#[derive(Clone)]
pub(crate) struct SourceLease {
    pub caller: Caller,
    pub label: String,
    pub until: Option<Instant>,
    live: Arc<AtomicBool>,
    validate: Arc<dyn Fn() -> Result<(), String> + Send + Sync>,
    handles: Arc<Mutex<Vec<Weak<Handles>>>>,
}
impl SourceLease {
    pub fn new(
        caller: Caller,
        label: String,
        until: Option<Instant>,
        validate: impl Fn() -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            caller,
            label,
            until,
            live: Arc::new(AtomicBool::new(true)),
            validate: Arc::new(validate),
            handles: Arc::new(Mutex::new(Vec::new())),
        }
    }
    pub fn check(&self, now: Instant) -> Result<(), String> {
        if !self.live.load(Ordering::Acquire) || self.until.is_some_and(|until| now >= until) {
            return Err(INVALID.into());
        }
        (self.validate)()
    }
    pub fn revoke(&self) {
        self.live.store(false, Ordering::Release);
        if let Ok(mut handles) = self.handles.lock() {
            for handle in handles.drain(..).filter_map(|entry| entry.upgrade()) {
                handle.close();
            }
        }
    }
    fn track(&self, handles: &Arc<Handles>) -> Result<(), String> {
        self.handles
            .lock()
            .map_err(crate::lock_error)?
            .push(Arc::downgrade(handles));
        self.check(Instant::now())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ObjectId {
    volume: u64,
    file: u128,
    birth: u128,
}
#[cfg(target_os = "macos")]
impl ObjectId {
    pub(crate) fn same_volume(&self, other: &Self) -> bool {
        self.volume == other.volume
    }
}

pub(crate) fn workspace_identity(path: &Path) -> Result<ObjectId, String> {
    platform::workspace_identity(path)
}

pub(crate) fn storage_identity_file(file: &File) -> Result<ObjectId, String> {
    platform::storage_identity_file(file)
}

pub(crate) fn storage_identity_path(path: &Path) -> Result<ObjectId, String> {
    platform::storage_identity_path(path)
}

pub(crate) fn open_storage_file(path: &Path) -> Result<File, String> {
    platform::open_storage_file(path)
}

pub(crate) fn managed_child(parent: &File, name: &OsStr, create: bool) -> io::Result<File> {
    platform::managed_child(parent, name, create)
}
pub(crate) fn publish_file(
    source: &File,
    target_parent: &File,
    target_name: &OsStr,
) -> io::Result<()> {
    platform::publish_file(source, target_parent, target_name)
}
pub(crate) fn managed_remove(parent: &File, name: &OsStr, file: &File, identity: &ObjectId) {
    platform::managed_remove(parent, name, file, identity)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FileStamp {
    pub size: u64,
    modified: Option<std::time::SystemTime>,
    changed: i128,
}
pub(crate) fn storage_stamp(file: &File) -> Result<FileStamp, String> {
    stamp(&file.metadata().map_err(|_| SOURCE_CHANGED)?)
}
fn stamp(metadata: &Metadata) -> Result<FileStamp, String> {
    #[cfg(unix)]
    let changed = {
        use std::os::unix::fs::MetadataExt;
        metadata.ctime() as i128 * 1_000_000_000 + metadata.ctime_nsec() as i128
    };
    #[cfg(windows)]
    let changed = {
        use std::os::windows::fs::MetadataExt;
        metadata.last_write_time() as i128
    };
    Ok(FileStamp {
        size: metadata.len(),
        modified: Some(metadata.modified().map_err(|_| SOURCE_CHANGED)?),
        changed,
    })
}
#[derive(Default)]
struct Handles(Mutex<Vec<Weak<Node>>>);
impl Handles {
    fn track(&self, node: &Arc<Node>) -> Result<(), String> {
        let mut nodes = self.0.lock().map_err(crate::lock_error)?;
        if nodes.len() >= 512 {
            nodes.retain(|node| node.strong_count() > 0);
        }
        nodes.push(Arc::downgrade(node));
        Ok(())
    }
    fn close(&self) {
        if let Ok(mut nodes) = self.0.lock() {
            for node in nodes.drain(..).filter_map(|node| node.upgrade()) {
                if let Ok(mut file) = node.file.lock() {
                    file.take();
                }
            }
        }
    }
}
struct Node {
    file: Mutex<Option<File>>,
    id: ObjectId,
    stamp: FileStamp,
    directory: bool,
    parent: Option<Arc<Node>>,
    name: OsString,
}
impl Node {
    fn with_file<T>(&self, apply: impl FnOnce(&File) -> Result<T, String>) -> Result<T, String> {
        let file = self.file.lock().map_err(crate::lock_error)?;
        apply(file.as_ref().ok_or(INVALID)?)
    }
    fn check(&self, content: bool) -> Result<(), String> {
        if let Some(parent) = &self.parent {
            parent.check(false)?;
            parent.with_file(|file| {
                let current = platform::open_child(file, &self.name, Some(self.directory))?;
                if platform::identity(&current)? != self.id {
                    return Err(SOURCE_CHANGED.into());
                }
                Ok(())
            })?;
        }
        self.with_file(|file| {
            if platform::identity(file)? != self.id {
                return Err(SOURCE_CHANGED.into());
            }
            let metadata = file.metadata().map_err(|_| SOURCE_CHANGED)?;
            if content && !self.directory && stamp(&metadata)? != self.stamp {
                return Err(SOURCE_CHANGED.into());
            }
            Ok(())
        })
    }
}
#[derive(Clone)]
pub(crate) struct PinnedObject {
    node: Arc<Node>,
    handles: Arc<Handles>,
    // 仅用于本机确认，不提供给 A2 作为打开路径。
    display: PathBuf,
}
impl PinnedObject {
    pub fn pin(path: &Path, directory: bool) -> Result<Self, String> {
        if !path.is_absolute()
            || path
                .as_os_str()
                .to_string_lossy()
                .chars()
                .any(char::is_control)
        {
            return Err(LOCAL_ONLY.into());
        }
        let (root, components) = platform::components(path)?;
        let handles = Arc::new(Handles::default());
        let file = platform::open_root(&root)?;
        let mut node = Self::node(file, None, OsString::new(), true, &handles)?;
        for (index, name) in components.iter().enumerate() {
            let is_directory = if index + 1 == components.len() {
                directory
            } else {
                true
            };
            let file =
                node.with_file(|parent| platform::open_child(parent, name, Some(is_directory)))?;
            node = Self::node(file, Some(node), name.clone(), is_directory, &handles)?;
        }
        if components.is_empty() && !directory {
            return Err(LOCAL_ONLY.into());
        }
        let object = Self {
            node,
            handles,
            display: path.to_owned(),
        };
        object.check()?;
        Ok(object)
    }
    fn node(
        file: File,
        parent: Option<Arc<Node>>,
        name: OsString,
        directory: bool,
        handles: &Arc<Handles>,
    ) -> Result<Arc<Node>, String> {
        let id = platform::identity(&file)?;
        let metadata = file.metadata().map_err(|_| LOCAL_ONLY)?;
        if metadata.is_dir() != directory || (!directory && !metadata.is_file()) {
            return Err(LOCAL_ONLY.into());
        }
        let node = Arc::new(Node {
            file: Mutex::new(Some(file)),
            id,
            stamp: stamp(&metadata)?,
            directory,
            parent,
            name,
        });
        handles.track(&node)?;
        Ok(node)
    }
    pub fn check(&self) -> Result<(), String> {
        self.node.check(true)
    }
    pub fn identity(&self) -> &ObjectId {
        &self.node.id
    }
    pub fn has_ancestor_identity(&self, identity: &ObjectId) -> bool {
        let mut node = Some(&self.node);
        while let Some(current) = node {
            if &current.id == identity {
                return true;
            }
            node = current.parent.as_ref();
        }
        false
    }
    pub fn is_directory(&self) -> bool {
        self.node.directory
    }
    pub fn file_stamp(&self) -> &FileStamp {
        &self.node.stamp
    }
    pub fn current_stamp(&self) -> Result<FileStamp, String> {
        self.node.check(false)?;
        self.node.with_file(|file| {
            let metadata = file.metadata().map_err(|_| SOURCE_CHANGED)?;
            stamp(&metadata)
        })
    }
    pub fn is_hidden(&self) -> Result<bool, String> {
        self.node
            .with_file(|file| platform::hidden(file, &self.node.name))
    }
    pub fn display(&self) -> &Path {
        &self.display
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn episode_names(&self) -> Result<Vec<OsString>, String> {
        self.check()?;
        let entries = self
            .node
            .with_file(|folder| platform::entries(folder, 2000))?;
        self.check()?;
        Ok(entries.into_iter().map(|(name, _)| name).collect())
    }
    pub fn close(&self) {
        self.handles.close();
    }
}
#[derive(Clone)]
struct Selection {
    roots: Vec<PinnedObject>,
    directory: bool,
}
impl Selection {
    fn check(&self) -> Result<(), String> {
        for root in &self.roots {
            root.check()?;
        }
        Ok(())
    }
    fn close(&self) {
        for root in &self.roots {
            root.close();
        }
    }
}
struct Pending {
    context: Context,
    source: SourceLease,
    scope: Scope,
    selection: Selection,
    until: Instant,
}
struct Budget {
    files: u32,
    bytes: u64,
}
struct MediaGrant {
    context: Context,
    source: SourceLease,
    scope: Scope,
    selection: Selection,
    until: Option<Instant>,
    lifetime: Lifetime,
    operation: Uuid,
    used: HashSet<Uuid>,
    revoked: Arc<AtomicBool>,
    budget: Arc<Mutex<Budget>>,
    failures: Arc<Mutex<HashMap<Uuid, PinnedObject>>>,
    batch: Option<(Uuid, Arc<AtomicBool>)>,
}
impl Drop for MediaGrant {
    fn drop(&mut self) {
        self.revoked.store(true, Ordering::Release);
        self.source.revoke();
        if let Some((_, stop)) = &self.batch {
            stop.store(true, Ordering::Release);
        }
        self.selection.close();
    }
}
pub(crate) struct Grants {
    clock: Arc<dyn Clock>,
    pending: HashMap<Uuid, Pending>,
    grants: HashMap<Uuid, MediaGrant>,
}
impl Default for Grants {
    fn default() -> Self {
        Self::new(Arc::new(SystemClock))
    }
}
impl Grants {
    pub fn new(clock: Arc<dyn Clock>) -> Self {
        Self {
            clock,
            pending: HashMap::new(),
            grants: HashMap::new(),
        }
    }
    #[cfg(test)]
    pub fn choose(
        &mut self,
        context: Context,
        caller: Caller,
        path: PathBuf,
        directory: bool,
        scope: Scope,
    ) -> Result<Uuid, String> {
        let source = SourceLease::new(caller, "本机操作".into(), None, || Ok(()));
        let roots = vec![PinnedObject::pin(&path, directory)?];
        self.selected(context, source, roots, directory, scope)
    }
    pub fn selected(
        &mut self,
        context: Context,
        source: SourceLease,
        roots: Vec<PinnedObject>,
        directory: bool,
        scope: Scope,
    ) -> Result<Uuid, String> {
        self.reap();
        scope.validate()?;
        source.check(self.clock.now())?;
        if roots.is_empty()
            || roots.len() > MAX_FILES as usize
            || (directory && roots.len() != 1)
            || roots.iter().any(|root| root.is_directory() != directory)
            || (!directory && scope.recursive)
        {
            return Err("请选择有效的文件范围。".into());
        }
        for root in &roots {
            root.check()?;
            source.track(&root.handles)?;
        }
        self.revoke_caller(&source.caller);
        let selection = Uuid::new_v4();
        self.pending.insert(
            selection,
            Pending {
                context,
                source,
                scope,
                selection: Selection { roots, directory },
                until: self.clock.now() + PICK_TTL,
            },
        );
        Ok(selection)
    }
    pub fn selection_summary(
        &mut self,
        id: Uuid,
        context: &Context,
        caller: &Caller,
    ) -> Result<(Vec<PathBuf>, Scope), String> {
        self.reap();
        let pending = self.pending.get(&id).ok_or(INVALID)?;
        if &pending.context != context || &pending.source.caller != caller {
            return Err(INVALID.into());
        }
        pending.source.check(self.clock.now())?;
        pending.selection.check()?;
        Ok((
            pending
                .selection
                .roots
                .iter()
                .map(|root| root.display.clone())
                .collect(),
            pending.scope.clone(),
        ))
    }
    pub fn approve(
        &mut self,
        selection: Uuid,
        context: &Context,
        caller: &Caller,
        life: Lifetime,
        operation: Uuid,
        source_until: Option<Instant>,
    ) -> Result<Uuid, String> {
        self.reap();
        let pending = self.pending.remove(&selection).ok_or(INVALID)?;
        let result = (|| {
            if &pending.context != context || &pending.source.caller != caller {
                return Err(INVALID.into());
            }
            let now = self.clock.now();
            pending.source.check(now)?;
            pending.selection.check()?;
            let until = match life {
                Lifetime::Permanent => [source_until, pending.source.until]
                    .into_iter()
                    .flatten()
                    .next(),
                Lifetime::Once | Lifetime::Session => Some(
                    [source_until, pending.source.until]
                        .into_iter()
                        .flatten()
                        .fold(now + TTL, Instant::min),
                ),
            };
            if until.is_some_and(|until| now >= until) {
                return Err(INVALID.into());
            }
            let budget = Arc::new(Mutex::new(Budget {
                files: pending.scope.max_files,
                bytes: pending.scope.max_bytes,
            }));
            let id = Uuid::new_v4();
            self.grants.insert(
                id,
                MediaGrant {
                    context: pending.context.clone(),
                    source: pending.source.clone(),
                    scope: pending.scope.clone(),
                    selection: pending.selection.clone(),
                    until,
                    lifetime: life,
                    operation,
                    used: HashSet::new(),
                    revoked: Arc::new(AtomicBool::new(false)),
                    budget,
                    failures: Default::default(),
                    batch: None,
                },
            );
            Ok(id)
        })();
        if result.is_err() {
            pending.selection.close();
        }
        result
    }
    pub fn begin(
        &mut self,
        id: Uuid,
        context: &Context,
        caller: &Caller,
        operation: Uuid,
        kinds: &[Kind],
    ) -> Result<BatchAccess, String> {
        self.reap();
        let grant = self.grants.get_mut(&id).ok_or(INVALID)?;
        if &grant.context != context
            || &grant.source.caller != caller
            || grant.batch.is_some()
            || (grant.lifetime == Lifetime::Once && grant.operation != operation)
            || grant.used.contains(&operation)
            || kinds.is_empty()
            || kinds.iter().collect::<HashSet<_>>().len() != kinds.len()
            || kinds.iter().any(|kind| !grant.scope.kinds.contains(kind))
        {
            return Err(INVALID.into());
        }
        grant.source.check(self.clock.now())?;
        grant.selection.check()?;
        grant.used.insert(operation);
        let stopped = Arc::new(AtomicBool::new(false));
        grant.batch = Some((operation, stopped.clone()));
        Ok(BatchAccess {
            grant_id: id,
            connection: None,
            operation,
            context: grant.context.clone(),
            source: grant.source.clone(),
            scope: Scope {
                kinds: kinds.to_vec(),
                ..grant.scope.clone()
            },
            selection: grant.selection.clone(),
            until: grant.until,
            clock: self.clock.clone(),
            stopped,
            revoked: grant.revoked.clone(),
            budget: grant.budget.clone(),
            failures: grant.failures.clone(),
        })
    }
    pub fn cancel_selection(&mut self, id: Uuid) {
        if let Some(pending) = self.pending.remove(&id) {
            pending.selection.close();
        }
    }
    pub fn invalidate(&mut self) {
        for (_, pending) in self.pending.drain() {
            pending.selection.close();
        }
        self.grants.clear();
    }
    pub fn revoke(&mut self, id: Uuid) {
        self.grants.remove(&id);
    }
    pub fn stop(&mut self, id: Uuid) {
        let once = self.grants.get_mut(&id).is_some_and(|grant| {
            if let Some((_, stop)) = grant.batch.take() {
                stop.store(true, Ordering::Release);
            }
            grant.lifetime == Lifetime::Once
        });
        if once {
            self.grants.remove(&id);
        }
    }
    pub fn finish_operation(&mut self, id: Uuid, operation: Uuid) {
        if self
            .grants
            .get(&id)
            .is_some_and(|grant| grant.batch.as_ref().is_some_and(|(id, _)| *id == operation))
        {
            self.finish(id);
        }
    }
    pub fn finish(&mut self, id: Uuid) {
        self.stop(id);
    }
    pub fn revoke_caller(&mut self, caller: &Caller) {
        let pending = self
            .pending
            .iter()
            .filter(|(_, pending)| &pending.source.caller == caller)
            .map(|(id, _)| *id)
            .collect::<Vec<_>>();
        for id in pending {
            self.cancel_selection(id);
        }
        self.grants
            .retain(|_, grant| &grant.source.caller != caller);
    }
    pub fn reap(&mut self) {
        let now = self.clock.now();
        let pending = self
            .pending
            .iter()
            .filter(|(_, pending)| now >= pending.until || pending.source.check(now).is_err())
            .map(|(id, _)| *id)
            .collect::<Vec<_>>();
        for id in pending {
            self.cancel_selection(id);
        }
        self.grants.retain(|_, grant| {
            grant.until.is_none_or(|until| now < until) && grant.source.check(now).is_ok()
        });
    }
    pub fn status(
        &mut self,
        id: Uuid,
        context: &Context,
        caller: &Caller,
    ) -> Result<GrantStatus, String> {
        self.reap();
        let grant = self.grants.get(&id).ok_or(INVALID)?;
        if &grant.context != context || &grant.source.caller != caller {
            return Err(INVALID.into());
        }
        let budget = grant.budget.lock().map_err(crate::lock_error)?;
        Ok(GrantStatus {
            grant_id: id,
            lifetime: grant.lifetime,
            remaining_files: budget.files,
            remaining_bytes: budget.bytes,
            remaining_ms: grant.until.map_or(0, |until| {
                until
                    .saturating_duration_since(self.clock.now())
                    .as_millis() as u64
            }),
            running: grant.batch.is_some(),
            scope: grant.scope.clone(),
            source: grant.source.label.clone(),
        })
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrantStatus {
    pub grant_id: Uuid,
    pub lifetime: Lifetime,
    pub remaining_files: u32,
    pub remaining_bytes: u64,
    pub remaining_ms: u64,
    pub running: bool,
    pub scope: Scope,
    pub source: String,
}
#[derive(Clone)]
pub(crate) struct BatchAccess {
    pub connection: Option<SourceLease>,
    pub grant_id: Uuid,
    pub operation: Uuid,
    pub context: Context,
    source: SourceLease,
    pub scope: Scope,
    selection: Selection,
    until: Option<Instant>,
    clock: Arc<dyn Clock>,
    stopped: Arc<AtomicBool>,
    revoked: Arc<AtomicBool>,
    budget: Arc<Mutex<Budget>>,
    failures: Arc<Mutex<HashMap<Uuid, PinnedObject>>>,
}
impl BatchAccess {
    pub fn check(&self) -> Result<(), String> {
        if self.stopped.load(Ordering::Acquire)
            || self.revoked.load(Ordering::Acquire)
            || self.until.is_some_and(|until| self.clock.now() >= until)
        {
            return Err(INVALID.into());
        }
        if let Some(connection) = &self.connection {
            connection.check(self.clock.now())?;
        }
        self.source.check(self.clock.now())
    }
    pub fn roots(&self) -> Result<Vec<PinnedObject>, String> {
        self.check()?;
        self.selection.check()?;
        Ok(self.selection.roots.clone())
    }
    fn depth(&self, object: &PinnedObject) -> Result<usize, String> {
        self.check()?;
        for root in &self.selection.roots {
            let mut node = Some(&object.node);
            let mut depth = 0;
            while let Some(current) = node {
                if Arc::ptr_eq(current, &root.node) {
                    if depth == 0
                        || (self.selection.directory
                            && (depth == 1 || (self.scope.recursive && depth <= 4)))
                    {
                        return Ok(depth);
                    }
                    return Err(INVALID.into());
                }
                node = current.parent.as_ref();
                depth += 1;
            }
        }
        Err(INVALID.into())
    }
    // limit 由 A2 的本轮 2000 项预算传入。只读目录句柄，返回值不能用于打开其他父目录。
    pub fn entries(
        &self,
        directory: &PinnedObject,
        limit: usize,
    ) -> Result<Vec<DirectoryEntry>, String> {
        let depth = self.depth(directory)?;
        if !self.selection.directory
            || !directory.is_directory()
            || depth > 3
            || (depth > 0 && !self.scope.recursive)
            || limit > 2000
        {
            return Err(INVALID.into());
        }
        let parent_stamp = directory.current_stamp()?;
        directory.check()?;
        let names = directory
            .node
            .with_file(|file| platform::entries(file, limit))?;
        // 先保留目录游标的结果，每次只打开一个候选，避免为不匹配项耗尽句柄。
        let entries = names
            .into_iter()
            .map(|(name, listed_id)| DirectoryEntry {
                listed_id,
                name,
                parent: directory.node.id.clone(),
                parent_stamp: parent_stamp.clone(),
            })
            .collect();
        if directory.current_stamp()? != parent_stamp {
            return Err(SOURCE_CHANGED.into());
        }
        Ok(entries)
    }
    pub fn open_entry(
        &self,
        parent: &PinnedObject,
        entry: &DirectoryEntry,
    ) -> Result<Option<PinnedObject>, String> {
        self.depth(parent)?;
        if !self.selection.directory || entry.parent != parent.node.id {
            return Err(INVALID.into());
        }
        if parent.current_stamp()? != entry.parent_stamp {
            return Err(SOURCE_CHANGED.into());
        }
        let file = match parent
            .node
            .with_file(|file| platform::open_child(file, &entry.name, None))
        {
            Ok(file) => file,
            Err(error) if error == LOCAL_ONLY => return Ok(None),
            Err(error) => return Err(error),
        };
        let directory = file.metadata().map_err(|_| SOURCE_CHANGED)?.is_dir();
        let node = PinnedObject::node(
            file,
            Some(parent.node.clone()),
            entry.name.clone(),
            directory,
            &parent.handles,
        )?;
        if node.id.volume != parent.node.id.volume {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        let opened_id = node.id.file as u64 as u128;
        #[cfg(windows)]
        let opened_id = node.id.file;
        if opened_id != entry.listed_id || parent.current_stamp()? != entry.parent_stamp {
            return Err(SOURCE_CHANGED.into());
        }
        let object = PinnedObject {
            node,
            handles: parent.handles.clone(),
            display: parent.display.join(&entry.name),
        };
        self.depth(&object)?;
        Ok(Some(object))
    }
    // 只保留已确定失败的源对象。重试不接受任何路径，不会重新枚举同目录的其它文件。
    pub fn remember_failure(&self, id: Uuid, source: &PinnedObject) -> Result<(), String> {
        self.check()?;
        self.failures
            .lock()
            .map_err(crate::lock_error)?
            .insert(id, source.clone());
        Ok(())
    }
    pub fn retry_sources(&self, ids: &[Uuid]) -> Result<Vec<PinnedObject>, String> {
        self.check()?;
        let failed = self.failures.lock().map_err(crate::lock_error)?;
        if ids.is_empty()
            || ids.len() > MAX_FILES as usize
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(INVALID.into());
        }
        let sources = ids
            .iter()
            .map(|id| {
                let item = failed.get(id).ok_or(INVALID)?;
                self.depth(item)?;
                item.check()?;
                Ok(item.clone())
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(sources)
    }
    pub fn retain_failures(&self, current: &HashSet<Uuid>) -> Result<(), String> {
        self.failures
            .lock()
            .map_err(crate::lock_error)?
            .retain(|id, _| current.contains(id));
        Ok(())
    }
    pub fn caller(&self) -> &Caller {
        &self.source.caller
    }
    pub fn read_chunk(
        &self,
        file: &PinnedObject,
        offset: u64,
        buffer: &mut [u8],
        before_read: impl FnOnce() -> Result<(), String>,
    ) -> Result<usize, String> {
        self.depth(file)?;
        if file.is_directory() {
            return Err(LOCAL_ONLY.into());
        }
        file.check()?;
        let count = file.node.with_file(|file| {
            self.check()?;
            if offset == 0 {
                before_read()?;
            }
            platform::read_at(file, offset, buffer)
        })?;
        self.check()?;
        file.check()?;
        Ok(count)
    }
    // 整批预扣，退回尚未开读项。A2 在读第一块前调用 start，探测只读暂存副本。
    pub fn reserve(&self, sizes: &[u64]) -> Result<Reservation, String> {
        self.check()?;
        let files = u32::try_from(sizes.len()).map_err(|_| INVALID)?;
        let bytes = sizes
            .iter()
            .try_fold(0u64, |sum, size| sum.checked_add(*size))
            .ok_or(INVALID)?;
        let mut budget = self.budget.lock().map_err(crate::lock_error)?;
        if files > budget.files || bytes > budget.bytes {
            return Err("本批素材超过剩余授权额度，请缩小范围或重新授权。".into());
        }
        budget.files -= files;
        budget.bytes -= bytes;
        Ok(Reservation {
            sizes: sizes.to_vec(),
            started: vec![false; sizes.len()],
            budget: self.budget.clone(),
        })
    }
}
pub(crate) struct DirectoryEntry {
    listed_id: u128,
    name: OsString,
    parent: ObjectId,
    parent_stamp: FileStamp,
}
impl DirectoryEntry {
    pub fn name(&self) -> &OsStr {
        &self.name
    }
}
pub(crate) struct Reservation {
    sizes: Vec<u64>,
    started: Vec<bool>,
    budget: Arc<Mutex<Budget>>,
}
impl Reservation {
    pub fn start(&mut self, index: usize) -> Result<(), String> {
        let started = self.started.get_mut(index).ok_or(INVALID)?;
        if *started {
            return Err(INVALID.into());
        }
        *started = true;
        Ok(())
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut budget) = self.budget.lock() {
            for (size, started) in self.sizes.iter().zip(&self.started) {
                if !started {
                    budget.files += 1;
                    budget.bytes += size;
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::{
        ffi::{CStr, CString},
        mem::MaybeUninit,
        os::{
            darwin::fs::MetadataExt as DarwinMetadataExt,
            fd::{AsRawFd, FromRawFd},
            unix::{
                ffi::OsStrExt,
                fs::{FileExt, MetadataExt},
            },
        },
    };

    fn managed_name(name: &OsStr) -> io::Result<CString> {
        if name.is_empty() || name == "." || name == ".." || name.as_bytes().contains(&b'/') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
    }
    pub fn managed_child(parent: &File, name: &OsStr, create: bool) -> io::Result<File> {
        let name = managed_name(name)?;
        let flags = if create {
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL
        } else {
            libc::O_RDONLY
        };
        // SAFETY: parent is held open, name has no separators, creation is exclusive and never follows links.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
                0o600,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    }
    pub fn publish_file(
        source: &File,
        target_parent: &File,
        target_name: &OsStr,
    ) -> io::Result<()> {
        let target = managed_name(target_name)?;
        // SAFETY: 两个句柄均保持打开。直接从已复核的描述符创建写时复制副本，已存在的目标不会被覆盖。
        if unsafe {
            libc::fclonefileat(
                source.as_raw_fd(),
                target_parent.as_raw_fd(),
                target.as_ptr(),
                0,
            )
        } != 0
        {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ENOTSUP) {
                return Err(io::ErrorKind::Unsupported.into());
            }
            return Err(error);
        }
        Ok(())
    }
    pub fn managed_remove(parent: &File, name: &OsStr, _file: &File, identity: &ObjectId) {
        let Ok(name) = managed_name(name) else {
            return;
        };
        let quarantine = CString::new(format!(".{}.cleanup", Uuid::new_v4())).unwrap();
        // Move the directory entry to a fresh private name, then check its identity before deletion.
        if unsafe {
            libc::renameatx_np(
                parent.as_raw_fd(),
                name.as_ptr(),
                parent.as_raw_fd(),
                quarantine.as_ptr(),
                libc::RENAME_EXCL,
            )
        } != 0
        {
            return;
        }
        let observed = managed_child(parent, OsStr::from_bytes(quarantine.to_bytes()), false)
            .ok()
            .and_then(|file| storage_identity_file(&file).ok());
        if observed.as_ref() == Some(identity) {
            unsafe {
                libc::unlinkat(parent.as_raw_fd(), quarantine.as_ptr(), 0);
            }
        } else {
            // A substituted object is restored if the old name is free, otherwise preserved in quarantine.
            unsafe {
                libc::renameatx_np(
                    parent.as_raw_fd(),
                    quarantine.as_ptr(),
                    parent.as_raw_fd(),
                    name.as_ptr(),
                    libc::RENAME_EXCL,
                );
            }
        }
    }
    fn open(parent: i32, name: &OsStr) -> Result<File, String> {
        let name = CString::new(name.as_bytes()).map_err(|_| LOCAL_ONLY)?;
        // SAFETY: parent 在调用中保持打开，名称已拒绝 NUL，所有对象先以不跟随链接方式打开。
        let fd = unsafe {
            libc::openat(
                parent,
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(LOCAL_ONLY.into());
        }
        // SAFETY: openat 返回本函数独占的新 fd。
        Ok(unsafe { File::from_raw_fd(fd) })
    }
    pub fn workspace_identity(path: &Path) -> Result<ObjectId, String> {
        let file = open(libc::AT_FDCWD, path.as_os_str())?;
        identity_with_volume(&file, false)
    }
    pub fn storage_identity_file(file: &File) -> Result<ObjectId, String> {
        identity_with_volume(file, false)
    }
    pub fn storage_identity_path(path: &Path) -> Result<ObjectId, String> {
        let file = open(libc::AT_FDCWD, path.as_os_str())?;
        identity_with_volume(&file, false)
    }
    pub fn open_storage_file(path: &Path) -> Result<File, String> {
        open(libc::AT_FDCWD, path.as_os_str())
    }
    pub fn components(path: &Path) -> Result<(PathBuf, Vec<OsString>), String> {
        let mut names = Vec::new();
        for component in path.components() {
            match component {
                Component::RootDir => (),
                Component::Normal(name) => names.push(name.to_owned()),
                _ => return Err(LOCAL_ONLY.into()),
            }
        }
        // //host/path 具有平台相关的网络含义，不能归一成普通绝对路径。
        if path.as_os_str().as_bytes().starts_with(b"//") {
            return Err(LOCAL_ONLY.into());
        }
        Ok((PathBuf::from("/"), names))
    }
    pub fn open_root(path: &Path) -> Result<File, String> {
        open(libc::AT_FDCWD, path.as_os_str())
    }
    pub fn open_child(
        parent: &File,
        name: &OsStr,
        directory: Option<bool>,
    ) -> Result<File, String> {
        if name.is_empty() || name.as_bytes().contains(&b'/') || name == "." || name == ".." {
            return Err(LOCAL_ONLY.into());
        }
        let file = open(parent.as_raw_fd(), name)?;
        let meta = file.metadata().map_err(|_| LOCAL_ONLY)?;
        if directory.is_some_and(|directory| meta.is_dir() != directory) {
            return Err(LOCAL_ONLY.into());
        }
        identity(&file)?;
        Ok(file)
    }
    pub fn identity(file: &File) -> Result<ObjectId, String> {
        identity_with_volume(file, true)
    }
    pub fn hidden(file: &File, name: &OsStr) -> Result<bool, String> {
        if name.as_bytes().first() == Some(&b'.') {
            return Ok(true);
        }
        let metadata = file.metadata().map_err(|_| SOURCE_CHANGED)?;
        Ok(metadata.st_flags() & libc::UF_HIDDEN != 0)
    }
    fn identity_with_volume(file: &File, require_local: bool) -> Result<ObjectId, String> {
        let meta = file.metadata().map_err(|_| LOCAL_ONLY)?;
        if (!meta.is_dir() && !meta.is_file())
            || (require_local && meta.is_file() && meta.nlink() != 1)
        {
            return Err(LOCAL_ONLY.into());
        }
        let mut volume = MaybeUninit::<libc::statfs>::uninit();
        // SAFETY: 缓冲区类型和长度与 fstatfs 契约一致，成功后才读取。
        if unsafe { libc::fstatfs(file.as_raw_fd(), volume.as_mut_ptr()) } != 0 {
            return Err(LOCAL_ONLY.into());
        }
        let volume = unsafe { volume.assume_init() };
        if require_local && volume.f_flags as u64 & libc::MNT_LOCAL as u64 == 0 {
            return Err(LOCAL_ONLY.into());
        }
        // f_fsid 的公开 C 布局为两个 i32，逐字节复制，避免依赖 libc 的私有字段名。
        let mut fsid = [0u8; 8];
        unsafe {
            std::ptr::copy_nonoverlapping(
                std::ptr::addr_of!(volume.f_fsid).cast::<u8>(),
                fsid.as_mut_ptr(),
                8,
            );
        }
        Ok(ObjectId {
            volume: u64::from_ne_bytes(fsid),
            file: ((meta.dev() as u128) << 64) | meta.ino() as u128,
            birth: ((meta.st_birthtime() as u128) << 32)
                | (meta.st_birthtime_nsec() as u128 & 0xffff_ffff),
        })
    }
    pub fn read_at(file: &File, offset: u64, buffer: &mut [u8]) -> Result<usize, String> {
        file.read_at(buffer, offset)
            .map_err(|_| "无法读取所选素材，请检查磁盘连接。".into())
    }
    pub fn entries(file: &File, limit: usize) -> Result<Vec<(OsString, u128)>, String> {
        // 独立目录游标，不能通过 dup 与其他批次共享列举偏移。
        let cursor = open(file.as_raw_fd(), OsStr::new("."))?;
        use std::os::fd::IntoRawFd;
        let fd = cursor.into_raw_fd();
        let dir = unsafe { libc::fdopendir(fd) };
        if dir.is_null() {
            unsafe { libc::close(fd) };
            return Err(LOCAL_ONLY.into());
        }
        struct Directory(*mut libc::DIR);
        impl Drop for Directory {
            fn drop(&mut self) {
                unsafe { libc::closedir(self.0) };
            }
        }
        let dir = Directory(dir);
        let mut names = Vec::new();
        loop {
            unsafe {
                *libc::__error() = 0;
            }
            let entry = unsafe { libc::readdir(dir.0) };
            if entry.is_null() {
                if io::Error::last_os_error().raw_os_error() != Some(0) {
                    return Err(SOURCE_CHANGED.into());
                }
                break;
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
            if name == b"." || name == b".." {
                continue;
            }
            if names.len() >= limit {
                return Err("本轮目录项超过检查上限，请缩小所选范围。".into());
            }
            names.push((
                OsStr::from_bytes(name).to_owned(),
                unsafe { (*entry).d_ino } as u128,
            ));
        }
        names.sort();
        Ok(names)
    }
}

#[cfg(any(windows, test))]
fn windows_create_error(status: u32) -> io::Error {
    match status {
        0xc0000035 => io::ErrorKind::AlreadyExists.into(),
        0xc000007f | 0xc0000044 | 0xc0000802 => io::ErrorKind::StorageFull.into(),
        _ => io::Error::other("托管素材无法打开。"),
    }
}
#[test]
fn creating_a_part_preserves_windows_disk_full() {
    assert_eq!(
        windows_create_error(0xc000007f).kind(),
        io::ErrorKind::StorageFull
    );
}
#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        mem::{size_of, MaybeUninit},
        os::windows::{
            ffi::{OsStrExt, OsStringExt},
            fs::{FileExt, MetadataExt, OpenOptionsExt},
            io::{AsRawHandle, FromRawHandle},
        },
    };
    use windows_sys::{
        Wdk::{
            Foundation::OBJECT_ATTRIBUTES,
            Storage::FileSystem::{
                FileFsDeviceInformation, NtCreateFile, NtQueryVolumeInformationFile, FILE_OPEN,
                FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT,
            },
        },
        Win32::{
            Foundation::{
                ERROR_NO_MORE_FILES, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, UNICODE_STRING,
            },
            Storage::FileSystem::*,
            System::IO::IO_STATUS_BLOCK,
        },
    };

    pub fn managed_child(parent: &File, name: &OsStr, create: bool) -> io::Result<File> {
        open_managed_child(parent, name, create, create)
    }
    fn open_managed_child(
        parent: &File,
        name: &OsStr,
        create: bool,
        delete_access: bool,
    ) -> io::Result<File> {
        use windows_sys::Wdk::Storage::FileSystem::FILE_CREATE;
        let text = name.to_string_lossy();
        if text.is_empty() || text == "." || text == ".." || text.contains(['/', '\\', ':', '\0']) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut wide: Vec<u16> = name.encode_wide().collect();
        let len = u16::try_from(wide.len() * 2).map_err(|_| io::ErrorKind::InvalidInput)?;
        let name = UNICODE_STRING {
            Length: len,
            MaximumLength: len,
            Buffer: wide.as_mut_ptr(),
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: parent.as_raw_handle(),
            ObjectName: &name,
            Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
            ..Default::default()
        };
        let mut handle = std::ptr::null_mut();
        let mut status = IO_STATUS_BLOCK::default();
        let access = FILE_GENERIC_READ
            | if create { FILE_GENERIC_WRITE } else { 0 }
            | if delete_access { DELETE } else { 0 };
        let result = unsafe {
            NtCreateFile(
                &mut handle,
                access,
                &attributes,
                &mut status,
                std::ptr::null(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                if create { FILE_CREATE } else { FILE_OPEN },
                FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT | 64,
                std::ptr::null(),
                0,
            )
        };
        if result < 0 {
            return Err(windows_create_error(result as u32));
        }
        let file = unsafe { File::from_raw_handle(handle) };
        storage_identity_file(&file).map_err(io::Error::other)?;
        Ok(file)
    }
    pub fn publish_file(
        source: &File,
        target_parent: &File,
        target_name: &OsStr,
    ) -> io::Result<()> {
        use windows_sys::Wdk::Storage::FileSystem::{
            FileLinkInformation, NtSetInformationFile, FILE_LINK_INFORMATION,
        };
        let wide: Vec<u16> = target_name.encode_wide().collect();
        let bytes = std::mem::offset_of!(FILE_LINK_INFORMATION, FileName) + wide.len() * 2;
        let mut buffer = vec![0u64; bytes.div_ceil(8)];
        let info = buffer.as_mut_ptr().cast::<FILE_LINK_INFORMATION>();
        unsafe {
            (*info).Anonymous.ReplaceIfExists = false;
            (*info).RootDirectory = target_parent.as_raw_handle();
            (*info).FileNameLength = (wide.len() * 2) as u32;
            std::ptr::copy_nonoverlapping(wide.as_ptr(), (*info).FileName.as_mut_ptr(), wide.len());
        }
        let mut status = IO_STATUS_BLOCK::default();
        let result = unsafe {
            NtSetInformationFile(
                source.as_raw_handle(),
                &mut status,
                info.cast(),
                bytes as u32,
                FileLinkInformation,
            )
        };
        if result < 0 {
            return Err(windows_create_error(result as u32));
        }
        Ok(())
    }
    pub fn managed_remove(parent: &File, name: &OsStr, _file: &File, identity: &ObjectId) {
        let Ok(file) = open_managed_child(parent, name, false, true) else {
            return;
        };
        if storage_identity_file(&file).as_ref() != Ok(identity) {
            return;
        }
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            );
        }
    }
    pub fn components(path: &Path) -> Result<(PathBuf, Vec<OsString>), String> {
        let mut components = path.components();
        let Some(Component::Prefix(prefix)) = components.next() else {
            return Err(LOCAL_ONLY.into());
        };
        let std::path::Prefix::Disk(drive) = prefix.kind() else {
            return Err(LOCAL_ONLY.into());
        };
        if components.next() != Some(Component::RootDir) {
            return Err(LOCAL_ONLY.into());
        }
        let root = PathBuf::from(format!("{}:\\", drive as char));
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        if !matches!(unsafe { GetDriveTypeW(wide.as_ptr()) }, 2 | 3 | 5 | 6) {
            return Err(LOCAL_ONLY.into());
        }
        let mut names = Vec::new();
        for component in components {
            if let Component::Normal(name) = component {
                let text = name.to_string_lossy();
                if text.contains(':') || text.ends_with(['.', ' ']) {
                    return Err(LOCAL_ONLY.into());
                }
                names.push(name.to_owned());
            } else {
                return Err(LOCAL_ONLY.into());
            }
        }
        Ok((root, names))
    }
    pub fn open_root(path: &Path) -> Result<File, String> {
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| LOCAL_ONLY.into())
    }
    pub fn workspace_identity(path: &Path) -> Result<ObjectId, String> {
        let file = open_root(path)?;
        identity_with_volume(&file, false)
    }
    pub fn storage_identity_file(file: &File) -> Result<ObjectId, String> {
        identity_with_volume(file, false)
    }
    pub fn storage_identity_path(path: &Path) -> Result<ObjectId, String> {
        let file = open_root(path)?;
        identity_with_volume(&file, false)
    }
    pub fn open_storage_file(path: &Path) -> Result<File, String> {
        open_root(path)
    }
    pub fn open_child(
        parent: &File,
        name: &OsStr,
        directory: Option<bool>,
    ) -> Result<File, String> {
        let text = name.to_string_lossy();
        if text.is_empty()
            || text.contains(['\\', '/', ':', '\0'])
            || text == "."
            || text == ".."
            || text.ends_with(['.', ' '])
        {
            return Err(LOCAL_ONLY.into());
        }
        let mut wide: Vec<u16> = name.encode_wide().collect();
        let length = u16::try_from(wide.len() * 2).map_err(|_| LOCAL_ONLY)?;
        let name = UNICODE_STRING {
            Length: length,
            MaximumLength: length,
            Buffer: wide.as_mut_ptr(),
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: parent.as_raw_handle(),
            ObjectName: &name,
            Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
            ..Default::default()
        };
        let mut handle = std::ptr::null_mut();
        let mut status = IO_STATUS_BLOCK::default();
        let kind = match directory {
            Some(true) => 1,
            Some(false) => 64,
            None => 0,
        };
        // SAFETY: 所有缓冲区在调用中有效，RootDirectory 固定父目录，禁止重解析。
        let result = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_GENERIC_READ,
                &attributes,
                &mut status,
                std::ptr::null(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_OPEN,
                FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT | kind,
                std::ptr::null(),
                0,
            )
        };
        if result < 0 {
            return Err(LOCAL_ONLY.into());
        }
        let file = unsafe { File::from_raw_handle(handle) };
        identity(&file)?;
        Ok(file)
    }
    fn info<T>(file: &File, class: FILE_INFO_BY_HANDLE_CLASS) -> Result<T, String> {
        let mut info = MaybeUninit::<T>::uninit();
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                class,
                info.as_mut_ptr().cast(),
                size_of::<T>() as u32,
            )
        } == 0
        {
            return Err(LOCAL_ONLY.into());
        }
        Ok(unsafe { info.assume_init() })
    }
    pub fn identity(file: &File) -> Result<ObjectId, String> {
        identity_with_volume(file, true)
    }
    pub fn hidden(file: &File, name: &OsStr) -> Result<bool, String> {
        if name.to_string_lossy().starts_with('.') {
            return Ok(true);
        }
        let metadata = file.metadata().map_err(|_| SOURCE_CHANGED)?;
        Ok(metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
    }
    fn identity_with_volume(file: &File, require_local: bool) -> Result<ObjectId, String> {
        let tag: FILE_ATTRIBUTE_TAG_INFO = info(file, FileAttributeTagInfo)?;
        if tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(LOCAL_ONLY.into());
        }
        let meta = file.metadata().map_err(|_| LOCAL_ONLY)?;
        if !meta.is_file() && !meta.is_dir() {
            return Err(LOCAL_ONLY.into());
        }
        let id: FILE_ID_INFO = info(file, FileIdInfo)?;
        let standard: FILE_STANDARD_INFO = info(file, FileStandardInfo)?;
        if require_local && meta.is_file() && standard.NumberOfLinks != 1 {
            return Err(LOCAL_ONLY.into());
        }
        // FileFsDeviceInformation 的 C 布局是两个 ULONG。FILE_REMOTE_DEVICE 为 0x10。
        let mut device = [0u32; 2];
        let mut status = IO_STATUS_BLOCK::default();
        if require_local
            && (unsafe {
                NtQueryVolumeInformationFile(
                    file.as_raw_handle(),
                    &mut status,
                    device.as_mut_ptr().cast(),
                    8,
                    FileFsDeviceInformation,
                )
            } < 0
                || device[1] & 0x10 != 0)
        {
            return Err(LOCAL_ONLY.into());
        }
        Ok(ObjectId {
            volume: id.VolumeSerialNumber,
            file: u128::from_le_bytes(id.FileId.Identifier),
            birth: meta.creation_time() as u128,
        })
    }
    pub fn read_at(file: &File, offset: u64, buffer: &mut [u8]) -> Result<usize, String> {
        file.seek_read(buffer, offset)
            .map_err(|_| SOURCE_CHANGED.into())
    }
    pub fn entries(file: &File, limit: usize) -> Result<Vec<(OsString, u128)>, String> {
        let mut buffer = vec![0u64; 8192];
        let mut names = Vec::new();
        let mut class = FileIdExtdDirectoryRestartInfo;
        loop {
            if unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    class,
                    buffer.as_mut_ptr().cast(),
                    (buffer.len() * 8) as u32,
                )
            } == 0
            {
                if io::Error::last_os_error().raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                    break;
                }
                return Err(SOURCE_CHANGED.into());
            }
            class = FileIdExtdDirectoryInfo;
            let mut offset = 0;
            loop {
                let bytes = buffer.len() * 8;
                if offset + std::mem::offset_of!(FILE_ID_EXTD_DIR_INFO, FileName) > bytes {
                    return Err(SOURCE_CHANGED.into());
                }
                let entry = unsafe {
                    &*buffer
                        .as_ptr()
                        .cast::<u8>()
                        .add(offset)
                        .cast::<FILE_ID_EXTD_DIR_INFO>()
                };
                let start = offset + std::mem::offset_of!(FILE_ID_EXTD_DIR_INFO, FileName);
                let len = entry.FileNameLength as usize;
                if len % 2 != 0 || start + len > bytes {
                    return Err(SOURCE_CHANGED.into());
                }
                let name = OsString::from_wide(unsafe {
                    std::slice::from_raw_parts(
                        buffer.as_ptr().cast::<u8>().add(start).cast::<u16>(),
                        len / 2,
                    )
                });
                if name != "." && name != ".." {
                    if names.len() >= limit {
                        return Err("本轮目录项超过检查上限，请缩小所选范围。".into());
                    }
                    names.push((name, u128::from_le_bytes(entry.FileId.Identifier)));
                }
                if entry.NextEntryOffset == 0 {
                    break;
                }
                if entry.NextEntryOffset as usize
                    <= std::mem::offset_of!(FILE_ID_EXTD_DIR_INFO, FileName)
                {
                    return Err(SOURCE_CHANGED.into());
                }
                offset += entry.NextEntryOffset as usize;
            }
        }
        names.sort();
        Ok(names)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::Mutex};
    struct TestClock(Mutex<Instant>);
    impl Clock for TestClock {
        fn now(&self) -> Instant {
            *self.0.lock().unwrap()
        }
    }
    struct Fixture {
        root: PathBuf,
        clock: Arc<TestClock>,
        grants: Grants,
        context: Context,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("a1-{}", Uuid::new_v4()));
            #[cfg(target_os = "macos")]
            let root = PathBuf::from("/private/tmp").join(root.file_name().unwrap());
            fs::create_dir_all(&root).unwrap();
            fs::write(root.join("A.mp4"), b"selected").unwrap();
            fs::write(root.join("B.mp4"), b"sibling").unwrap();
            let clock = Arc::new(TestClock(Mutex::new(Instant::now())));
            let root_id = PinnedObject::pin(&root, true).unwrap().identity().clone();
            Self {
                root,
                grants: Grants::new(clock.clone()),
                clock,
                context: Context {
                    workspace: "offline-session".into(),
                    document: Uuid::new_v4(),
                    draft: Uuid::new_v4(),
                    generation: 0,
                    project: None,
                    revision: None,
                    root: root_id,
                },
            }
        }
        fn scope() -> Scope {
            Scope {
                kinds: vec![Kind::Video],
                recursive: false,
                max_files: 100,
                max_bytes: 20 * 1024 * 1024 * 1024,
            }
        }
        fn select(&mut self) -> Uuid {
            self.grants
                .choose(
                    self.context.clone(),
                    Caller::Local,
                    self.root.join("A.mp4"),
                    false,
                    Self::scope(),
                )
                .unwrap()
        }
        fn approve(&mut self, life: Lifetime) -> (Uuid, Uuid) {
            let selected = self.select();
            let operation = Uuid::new_v4();
            (
                self.grants
                    .approve(
                        selected,
                        &self.context,
                        &Caller::Local,
                        life,
                        operation,
                        None,
                    )
                    .unwrap(),
                operation,
            )
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    #[test]
    fn exact_deadline_rejects_and_normal_use_does_not_extend_it() {
        let mut fixture = Fixture::new();
        let (grant, operation) = fixture.approve(Lifetime::Session);
        fixture
            .grants
            .begin(
                grant,
                &fixture.context,
                &Caller::Local,
                operation,
                &[Kind::Video],
            )
            .unwrap();
        fixture.grants.finish(grant);
        *fixture.clock.0.lock().unwrap() += Duration::from_secs(1800);
        assert!(fixture
            .grants
            .begin(
                grant,
                &fixture.context,
                &Caller::Local,
                Uuid::new_v4(),
                &[Kind::Video]
            )
            .is_err());
    }
    #[test]
    fn cancelled_selection_cannot_be_approved() {
        let mut f = Fixture::new();
        let id = f.select();
        f.grants.cancel_selection(id);
        assert!(f
            .grants
            .approve(
                id,
                &f.context,
                &Caller::Local,
                Lifetime::Once,
                Uuid::new_v4(),
                None
            )
            .is_err());
    }
    #[test]
    fn refresh_and_delayed_picker_cannot_issue_old_grants() {
        let mut f = Fixture::new();
        let id = f.select();
        f.grants.invalidate();
        f.context.document = Uuid::new_v4();
        assert!(f
            .grants
            .approve(
                id,
                &f.context,
                &Caller::Local,
                Lifetime::Once,
                Uuid::new_v4(),
                None
            )
            .is_err());
    }
    #[test]
    fn same_name_replacement_before_approval_requires_selection_again() {
        let mut f = Fixture::new();
        let id = f.select();
        fs::rename(f.root.join("A.mp4"), f.root.join("old.mp4")).unwrap();
        fs::write(f.root.join("A.mp4"), b"selected").unwrap();
        assert!(f
            .grants
            .approve(
                id,
                &f.context,
                &Caller::Local,
                Lifetime::Once,
                Uuid::new_v4(),
                None
            )
            .is_err());
    }
    #[test]
    fn a_directory_candidate_replaced_after_listing_is_not_opened() {
        let mut fixture = Fixture::new();
        let mut scope = Fixture::scope();
        scope.recursive = true;
        let selection = fixture
            .grants
            .choose(
                fixture.context.clone(),
                Caller::Local,
                fixture.root.clone(),
                true,
                scope,
            )
            .unwrap();
        let operation = Uuid::new_v4();
        let grant = fixture
            .grants
            .approve(
                selection,
                &fixture.context,
                &Caller::Local,
                Lifetime::Once,
                operation,
                None,
            )
            .unwrap();
        let access = fixture
            .grants
            .begin(
                grant,
                &fixture.context,
                &Caller::Local,
                operation,
                &[Kind::Video],
            )
            .unwrap();
        let root = access.roots().unwrap().remove(0);
        let entries = access.entries(&root, 2000).unwrap();
        let mut candidate = entries
            .into_iter()
            .find(|entry| entry.name() == "A.mp4")
            .unwrap();
        fs::rename(fixture.root.join("A.mp4"), fixture.root.join("old.mp4")).unwrap();
        fs::write(fixture.root.join("A.mp4"), b"selected").unwrap();

        candidate.parent_stamp = root.current_stamp().unwrap();
        assert!(access.open_entry(&root, &candidate).is_err());
    }
    #[test]
    fn a_grant_cannot_follow_a_replaced_workspace_root() {
        let mut fixture = Fixture::new();
        let (grant, operation) = fixture.approve(Lifetime::Session);
        let previous = fixture.root.with_extension("old");
        fs::rename(&fixture.root, &previous).unwrap();
        fs::create_dir(&fixture.root).unwrap();
        let mut context = fixture.context.clone();
        context.root = PinnedObject::pin(&fixture.root, true)
            .unwrap()
            .identity()
            .clone();

        assert!(fixture
            .grants
            .begin(grant, &context, &Caller::Local, operation, &[Kind::Video])
            .is_err());

        fs::remove_dir(&fixture.root).unwrap();
        fs::rename(previous, &fixture.root).unwrap();
    }
    #[test]
    fn offline_login_same_account_relogin_and_other_draft_cannot_reuse() {
        let mut f = Fixture::new();
        let (grant, op) = f.approve(Lifetime::Session);
        for workspace in ["logged-in", "same-account-new-login"] {
            let mut other = f.context.clone();
            other.workspace = workspace.into();
            assert!(f
                .grants
                .begin(grant, &other, &Caller::Local, op, &[Kind::Video])
                .is_err());
        }
        let mut other = f.context.clone();
        other.draft = Uuid::new_v4();
        assert!(f
            .grants
            .begin(grant, &other, &Caller::Local, op, &[Kind::Video])
            .is_err());
        other = f.context.clone();
        other.project = Some(Uuid::new_v4().to_string());
        other.revision = Some("saved".into());
        assert!(f
            .grants
            .begin(grant, &other, &Caller::Local, op, &[Kind::Video])
            .is_err());
    }
    #[test]
    fn other_document_connection_and_broader_kinds_are_refused() {
        let mut f = Fixture::new();
        let (grant, op) = f.approve(Lifetime::Session);
        let mut other = f.context.clone();
        other.document = Uuid::new_v4();
        assert!(f
            .grants
            .begin(grant, &other, &Caller::Local, op, &[Kind::Video])
            .is_err());
        assert!(f
            .grants
            .begin(
                grant,
                &f.context,
                &Caller::Mcp(Uuid::new_v4()),
                op,
                &[Kind::Video]
            )
            .is_err());
        assert!(f
            .grants
            .begin(grant, &f.context, &Caller::Local, op, &[Kind::Image])
            .is_err());
        f.grants.revoke_caller(&Caller::Local);
        assert!(f
            .grants
            .begin(grant, &f.context, &Caller::Local, op, &[Kind::Video])
            .is_err());
    }
    #[test]
    fn stopping_preserves_session_and_once_is_bound_to_operation() {
        let mut f = Fixture::new();
        let (grant, op) = f.approve(Lifetime::Session);
        f.grants
            .begin(grant, &f.context, &Caller::Local, op, &[Kind::Video])
            .unwrap();
        f.grants.stop(grant);
        f.grants
            .begin(
                grant,
                &f.context,
                &Caller::Local,
                Uuid::new_v4(),
                &[Kind::Video],
            )
            .unwrap();
        let (once, op) = f.approve(Lifetime::Once);
        assert!(f
            .grants
            .begin(
                once,
                &f.context,
                &Caller::Local,
                Uuid::new_v4(),
                &[Kind::Video]
            )
            .is_err());
        f.grants
            .begin(once, &f.context, &Caller::Local, op, &[Kind::Video])
            .unwrap();
        f.grants.finish(once);
        assert!(f
            .grants
            .begin(once, &f.context, &Caller::Local, op, &[Kind::Video])
            .is_err());
    }

    #[test]
    fn permanent_grant_survives_clock_advance_until_revoked() {
        let mut fixture = Fixture::new();
        let (grant, operation) = fixture.approve(Lifetime::Permanent);
        *fixture.clock.0.lock().unwrap() += Duration::from_secs(365 * 24 * 60 * 60);
        assert!(fixture
            .grants
            .begin(
                grant,
                &fixture.context,
                &Caller::Local,
                operation,
                &[Kind::Video],
            )
            .is_ok());
        fixture.grants.revoke(grant);
        assert!(fixture
            .grants
            .begin(
                grant,
                &fixture.context,
                &Caller::Local,
                Uuid::new_v4(),
                &[Kind::Video],
            )
            .is_err());
    }
    #[test]
    fn source_deadline_wins_and_selection_is_one_use() {
        let mut f = Fixture::new();
        let id = f.select();
        let op = Uuid::new_v4();
        let until = f.clock.now() + Duration::from_secs(4);
        let grant = f
            .grants
            .approve(
                id,
                &f.context,
                &Caller::Local,
                Lifetime::Session,
                op,
                Some(until),
            )
            .unwrap();
        assert!(f
            .grants
            .approve(id, &f.context, &Caller::Local, Lifetime::Session, op, None)
            .is_err());
        *f.clock.0.lock().unwrap() = until;
        assert!(f
            .grants
            .begin(grant, &f.context, &Caller::Local, op, &[Kind::Video])
            .is_err());
    }
    #[cfg(unix)]
    #[test]
    fn rejects_symlink_leaf_and_symlink_ancestor_without_resolving_them() {
        use std::os::unix::fs::symlink;
        let mut f = Fixture::new();
        symlink(f.root.join("A.mp4"), f.root.join("link.mp4")).unwrap();
        assert!(f
            .grants
            .choose(
                f.context.clone(),
                Caller::Local,
                f.root.join("link.mp4"),
                false,
                Fixture::scope()
            )
            .is_err());
        symlink(&f.root, f.root.join("linked-dir")).unwrap();
        assert!(f
            .grants
            .choose(
                f.context.clone(),
                Caller::Local,
                f.root.join("linked-dir/A.mp4"),
                false,
                Fixture::scope()
            )
            .is_err());
        f.select();
    }
}
