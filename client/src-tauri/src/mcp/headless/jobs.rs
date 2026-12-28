use super::access::bundled_tool;
use crate::{
    local_media::{grant::ObjectId, import::background::Batch},
    storage::StorageConfig,
};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::JoinHandle,
};
use uuid::Uuid;

pub(super) struct Pending {
    pub operation: Uuid,
    pub job: Uuid,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<Result<Batch, String>>>,
}

impl Pending {
    pub fn start(
        operation: Uuid,
        config: StorageConfig,
        folder: ObjectId,
        paths: Vec<PathBuf>,
        check: impl Fn() -> Result<(), &'static str> + Send + Sync + 'static,
    ) -> Result<Self, &'static str> {
        let probe = bundled_tool("ffprobe")?;
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let thread = std::thread::Builder::new()
            .name("project-import".into())
            .spawn(move || {
                Batch::prepare(&config, &folder, paths, operation, &probe, move || {
                    if cancelled.load(Ordering::Acquire) {
                        return Err("cancelled".into());
                    }
                    check().map_err(String::from)
                })
            })
            .map_err(|_| "not_ready")?;
        Ok(Self {
            operation,
            job: Uuid::new_v4(),
            stop,
            thread: Some(thread),
        })
    }
    pub fn ready(&self) -> bool {
        self.thread.as_ref().is_some_and(JoinHandle::is_finished)
    }
    pub fn finish(mut self) -> Result<Batch, &'static str> {
        let result = self
            .thread
            .take()
            .ok_or("import_failed")?
            .join()
            .map_err(|_| "import_failed")?;
        result.map_err(|reason| match reason.as_str() {
            "source_directory_mismatch" => "source_directory_mismatch",
            "source_unavailable" => "source_unavailable",
            "source_hidden" => "source_hidden",
            "source_in_workspace" => "source_in_workspace",
            _ => "import_failed",
        })
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
