//! 队列按提交顺序取任务。只有摘要进入磁盘历史，编辑副本与目录授权始终留在当前进程。
use crate::{
    export_quality::{self, QualityReport},
    local_media::grant::PinnedObject,
    storage, RuntimePaths,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
const HISTORY: usize = 100;
const HISTORY_BYTES: usize = 2_000_000;
const CAPACITY: usize = 48;
const INVALID: &str = "任务状态已变化，请刷新队列。";
const UNREADABLE: &str = "导出历史无法读取，请检查工作目录。";
pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Scope {
    pub session: String,
    pub file: PathBuf,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Queued,
    Running,
    Pausing,
    Paused,
    Cancelling,
    Cancelled,
    Failed,
    Completed,
    Interrupted,
}
impl Status {
    pub fn active(self) -> bool {
        matches!(
            self,
            Self::Running | Self::Queued | Self::Pausing | Self::Paused | Self::Cancelling
        )
    }
}
#[derive(Debug, Copy, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Pause,
    Resume,
    Cancel,
    Retry,
    First,
    Reveal,
    PauseAll,
    ResumeAll,
    Clear,
    Serial,
    Parallel,
}
// 旧记录没有报告。未知版本或损坏的可选报告不应阻止读取其他历史。
fn history_quality<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<QualityReport>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).ok())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Row {
    pub id: Uuid,
    pub batch_id: Uuid,
    pub project_name: String,
    pub label: String,
    pub file_name: String,
    pub status: Status,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(
        default,
        deserialize_with = "history_quality",
        skip_serializing_if = "Option::is_none"
    )]
    pub quality: Option<QualityReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub retryable: bool,
}
impl Row {
    pub fn new(batch_id: Uuid, name: &str, label: &str, path: &std::path::Path) -> Self {
        Self {
            id: Uuid::new_v4(),
            batch_id,
            project_name: name.into(),
            label: label.into(),
            file_name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            created_at: now(),
            status: Status::Queued,
            finished_at: None,
            bytes: None,
            quality: None,
            backend: None,
            stage: None,
            percent: None,
            message: None,
            retryable: false,
        }
    }
    fn reset(&mut self) {
        self.quality = None;
        self.status = Status::Queued;
        self.finished_at = None;
        self.backend = None;
        self.message = None;
        self.percent = None;
        self.stage = None;
        self.retryable = false;
    }
    fn terminal(&mut self, status: Status) {
        if status != Status::Completed {
            self.quality = None;
        }
        self.status = status;
        self.finished_at = Some(now());
        self.stage = None;
        self.retryable = status == Status::Failed;
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub(super) items: Vec<Row>,
    paused: bool,
    parallelism: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
}
pub(super) struct Paths {
    pub runtime: RuntimePaths,
    pub tasks: PathBuf,
    pub cache: PathBuf,
    pub folder: PinnedObject,
}
pub(super) struct Work {
    pub paths: Arc<Paths>,
    pub job: Value,
}
pub(super) struct Running {
    pub id: Uuid,
    pub slot: usize,
    pub stop: Arc<AtomicBool>,
    pub work: Arc<Work>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Entry {
    pub row: Row,
    pub path: PathBuf,
    pub hash: Option<String>,
    #[serde(skip)]
    work: Option<Arc<Work>>,
    #[serde(skip)]
    lease: Option<Arc<fs::File>>,
    #[serde(skip)]
    running: Option<(usize, Arc<AtomicBool>)>,
}
impl Entry {
    pub fn new(
        batch: Uuid,
        name: &str,
        label: &str,
        path: PathBuf,
        paths: Arc<Paths>,
        mut job: Value,
        lease: Arc<fs::File>,
    ) -> Self {
        job["output"] = serde_json::json!({"path":crate::clean_path(&path)});
        Self {
            row: Row::new(batch, name, label, &path),
            path,
            hash: None,
            work: Some(Arc::new(Work { paths, job })),
            lease: Some(lease),
            running: None,
        }
    }
    pub fn saved(
        name: &str,
        path: PathBuf,
        bytes: u64,
        hash: Option<String>,
        started: u64,
    ) -> Self {
        let mut row = Row::new(Uuid::new_v4(), name, "前台导出", &path);
        row.created_at = started;
        row.bytes = Some(bytes);
        row.percent = Some(100.);
        row.terminal(Status::Completed);
        Self {
            row,
            path,
            hash,
            work: None,
            lease: None,
            running: None,
        }
    }
    pub fn progress(&mut self, event: &Value) {
        if self.row.status != Status::Running {
            return;
        }
        let word = |key: &str| {
            event[key]
                .as_str()
                .filter(|s| {
                    !s.is_empty()
                        && s.len() < 50
                        && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
                .map(String::from)
        };
        if let Some(stage) = word("stage") {
            if self.row.stage.as_ref() != Some(&stage) {
                self.row.percent = None;
            }
            self.row.stage = Some(stage);
        }
        if let Some(percent) = event["percent"].as_f64().filter(|n| n.is_finite()) {
            self.row.percent = Some(percent.clamp(0., 99.9));
        }
        if let Some(backend) = word("backend") {
            self.row.backend = Some(backend);
        }
    }
    fn stop(&mut self, action: Status) {
        self.row.status = action;
        if let Some((_, stop)) = &self.running {
            stop.store(true, Ordering::Release);
        }
    }
    fn cancel(&mut self) {
        self.row.terminal(Status::Cancelled);
        self.work = None;
        self.lease = None;
    }
}
pub(super) struct Ledger {
    pub scope: Scope,
    pub entries: Vec<Entry>,
    pub paused: bool,
    parallelism: usize,
    warning: Option<String>,
}
impl Ledger {
    pub fn open(scope: Scope) -> Result<Self, String> {
        let mut entries: Vec<Entry> = match fs::symlink_metadata(&scope.file) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Ok(meta) if meta.is_file() && meta.len() <= HISTORY_BYTES as u64 => {
                storage::plain_path(&scope.file)?;
                serde_json::from_slice(&fs::read(&scope.file).map_err(|_| UNREADABLE)?)
                    .map_err(|_| UNREADABLE)?
            }
            _ => return Err(UNREADABLE.into()),
        };
        let mut changed = false;
        for e in &mut entries {
            if e.row.quality.is_some()
                && (e.row.status != Status::Completed
                    || e.row.bytes.unwrap_or(0) == 0
                    || e.path.file_name().and_then(|name| name.to_str())
                        != Some(e.row.file_name.as_str())
                    || !export_quality::video_file(&e.path, e.hash.as_deref().unwrap_or_default()))
            {
                e.row.quality = None;
                changed = true;
            }
            if e.row.status.active() {
                e.row.terminal(Status::Interrupted);
                e.row.message = Some("上次退出时未完成，请重新提交。".into());
                changed = true;
            }
            e.row.retryable = false;
        }
        let mut book = Self {
            scope,
            entries,
            paused: false,
            parallelism: 2,
            warning: None,
        };
        if changed {
            book.persist();
        }
        Ok(book)
    }
    pub fn busy(&self) -> bool {
        self.entries.iter().any(|e| e.row.status.active())
    }
    pub fn executing(&self) -> bool {
        self.entries.iter().any(|e| e.running.is_some())
    }
    pub fn snapshot(&self) -> Snapshot {
        let mut items: Vec<_> = self
            .entries
            .iter()
            .filter(|e| e.row.status.active())
            .map(|e| e.row.clone())
            .collect();
        let mut history: Vec<_> = self
            .entries
            .iter()
            .filter(|e| !e.row.status.active())
            .map(|e| e.row.clone())
            .collect();
        history.sort_by_key(|row| std::cmp::Reverse(row.finished_at));
        items.extend(history);
        Snapshot {
            items,
            paused: self.paused,
            parallelism: self.parallelism,
            warning: self.warning.clone(),
        }
    }
    pub fn persist(&mut self) {
        let mut times = self
            .entries
            .iter()
            .filter_map(|e| e.row.finished_at)
            .collect::<Vec<_>>();
        if times.len() > HISTORY {
            times.sort_unstable();
            let mut excess = times.len() - HISTORY;
            let cutoff = times[excess - 1];
            self.entries.retain(|e| {
                if excess > 0 && e.row.finished_at.is_some_and(|t| t <= cutoff) {
                    excess -= 1;
                    false
                } else {
                    true
                }
            });
        }
        self.warning = self
            .history_bytes()
            .and_then(|bytes| storage::atomic_write(&self.scope.file, &bytes).map_err(|_| ()))
            .err()
            .map(|_| "导出记录未能保存到磁盘，当前会话仍可查看。".into());
    }

    fn history_bytes(&mut self) -> Result<Vec<u8>, ()> {
        let bytes = serde_json::to_vec(&self.entries).map_err(|_| ())?;
        if bytes.len() <= HISTORY_BYTES {
            return Ok(bytes);
        }
        // 读取和写入使用同一上限。只淘汰最早结束的记录，不能动正在执行或排队的任务。
        let mut length = bytes.len();
        let mut history = self
            .entries
            .iter()
            .filter(|item| !item.row.status.active())
            .collect::<Vec<_>>();
        history.sort_by_key(|item| item.row.finished_at);
        let mut remove = std::collections::HashSet::new();
        for item in history {
            length = length.saturating_sub(serde_json::to_vec(item).map_err(|_| ())?.len() + 1);
            remove.insert(item.row.id);
            if length <= HISTORY_BYTES {
                break;
            }
        }
        if length > HISTORY_BYTES {
            return Err(());
        }
        self.entries
            .retain(|item| item.row.status.active() || !remove.contains(&item.row.id));
        serde_json::to_vec(&self.entries).map_err(|_| ())
    }
    pub fn ensure_capacity(&self, incoming: usize) -> Result<(), String> {
        if self
            .entries
            .iter()
            .filter(|e| e.row.status.active())
            .count()
            + incoming
            > CAPACITY
        {
            return Err("队列最多同时保留 48 个未完成任务。".into());
        }
        Ok(())
    }
    pub fn add(&mut self, entries: Vec<Entry>) -> Result<(), String> {
        if entries.is_empty() {
            return Err("请选择要导出的内容。".into());
        }
        self.ensure_capacity(entries.iter().filter(|e| e.row.status.active()).count())?;
        self.entries.extend(entries);
        self.persist();
        Ok(())
    }
    pub fn find(&mut self, id: Uuid) -> Result<&mut Entry, String> {
        self.entries
            .iter_mut()
            .find(|e| e.row.id == id)
            .ok_or_else(|| INVALID.into())
    }
    pub fn control(
        &mut self,
        action: Action,
        id: Option<Uuid>,
        lease: Option<Arc<fs::File>>,
    ) -> Result<(), String> {
        use Action::*;
        use Status::*;
        match (action, id) {
            (Clear, None) => self.entries.retain(|e| e.row.status.active()),
            (PauseAll, None) => self.paused = true,
            (ResumeAll, None) => self.paused = false,
            (Serial, None) => self.parallelism = 1,
            (Parallel, None) => self.parallelism = 2,
            (First, Some(id)) => {
                let pos = self
                    .entries
                    .iter()
                    .position(|e| e.row.id == id && e.row.status == Queued)
                    .ok_or(INVALID)?;
                let index = self
                    .entries
                    .iter()
                    .position(|e| e.row.status == Queued)
                    .ok_or(INVALID)?;
                let item = self.entries.remove(pos);
                self.entries.insert(index, item);
            }
            (action, Some(id)) => {
                if action == Retry {
                    self.ensure_capacity(1)?;
                }
                let e = self.find(id)?;
                match (action, e.row.status) {
                    (Pause, Queued) => e.row.status = Paused,
                    (Pause, Running) => e.stop(Pausing),
                    (Cancel, Running | Pausing) => e.stop(Cancelling),
                    (Cancel, Queued | Paused) => e.cancel(),
                    (Resume, Paused) | (Retry, Failed) => {
                        if e.work.is_none()
                            || !matches!(fs::symlink_metadata(&e.path),Err(err) if err.kind()==std::io::ErrorKind::NotFound)
                        {
                            return Err("文件已存在或任务副本已失效，请重新导出。".into());
                        }
                        if action == Retry {
                            e.lease = Some(lease.ok_or(INVALID)?);
                            e.row.created_at = now();
                        }
                        e.row.reset();
                    }
                    _ => return Err(INVALID.into()),
                }
            }
            _ => return Err(INVALID.into()),
        }
        self.persist();
        Ok(())
    }
    pub fn claim(&mut self) -> Option<Running> {
        if self.paused {
            return None;
        }
        let occupied: Vec<_> = self
            .entries
            .iter()
            .filter_map(|e| e.running.as_ref().map(|v| v.0))
            .collect();
        if occupied.len() >= self.parallelism {
            return None;
        }
        let slot = (0..2).find(|slot| !occupied.contains(slot))?;
        let e = self
            .entries
            .iter_mut()
            .find(|e| e.row.status == Status::Queued)?;
        let stop = Arc::new(AtomicBool::new(false));
        let work = e.work.clone()?;
        e.running = Some((slot, stop.clone()));
        e.row.status = Status::Running;
        e.row.stage = Some("prepare".into());
        Some(Running {
            id: e.row.id,
            slot,
            work,
            stop,
        })
    }
    pub fn finish(&mut self, id: Uuid, result: Result<Value, String>) {
        use Status::*;
        let Ok(e) = self.find(id) else {
            return;
        };
        if e.running.take().is_none() {
            return;
        }
        match result {
            Ok(receipt) => {
                e.row.terminal(Completed);
                e.row.quality = e
                    .work
                    .as_ref()
                    .and_then(|work| export_quality::for_result(&work.job, &receipt));
                e.row.bytes = receipt["bytes"].as_u64();
                e.hash = receipt["verifiedSha256"].as_str().map(String::from);
                e.row.percent = Some(100.);
                e.row.backend = receipt["backend"].as_str().map(String::from);
                e.work = None;
                e.lease = None;
            }
            Err(_) if e.row.status == Pausing => e.row.status = Paused,
            Err(_) if e.row.status == Cancelling => e.cancel(),
            Err(reason) => {
                e.row.terminal(Failed);
                e.row.message = Some(reason);
                e.lease = None;
            }
        }
        self.persist();
    }
    pub fn shutdown(&mut self) {
        self.paused = true;
        for e in &mut self.entries {
            if e.running.is_some() {
                e.stop(Status::Pausing);
            }
        }
    }
}
