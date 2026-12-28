use super::*;
use crate::project::ProjectAsset;
use grant::{Context, Grants, Lifetime, PinnedObject, Scope, SourceLease};

pub(crate) struct Batch {
    items: Vec<PreparedFile>,
    media: storage::ManagedDirectory,
}

impl Batch {
    pub fn video_sizes(&self) -> impl Iterator<Item = Option<(u64, u64)>> + '_ {
        self.items
            .iter()
            .map(|item| item.video_size.as_ref().map(|video| video.size))
    }

    pub fn catalog(&self) -> Result<Vec<serde_json::Value>, &'static str> {
        self.items.iter().enumerate().map(|(index,item)| {
            let video=item.video_size.as_ref().filter(|video|!video.multiple_audio).ok_or("invalid_input")?;
            let file=&item.candidate;
            Ok(serde_json::json!({"sourceId":file.candidate_id,"index":index,"sizeBytes":file.size_bytes,
                "width":video.size.0,"height":video.size.1,"duration":file.duration,"hasAudio":file.has_audio,
                "timing":video.timing}))
        }).collect()
    }

    pub fn staged(&self, id: Uuid) -> Result<(&Path, ProjectAsset), &'static str> {
        let (item, file) = self
            .items
            .iter()
            .zip(self.files())
            .find(|(item, _)| item.candidate.candidate_id == id)
            .ok_or("snapshot_stale")?;
        let current =
            PinnedObject::pin(item.source.display(), false).map_err(|_| "snapshot_stale")?;
        if current.identity() != item.source.identity()
            || current.file_stamp() != item.source.file_stamp()
        {
            return Err("snapshot_stale");
        }
        if grant::storage_identity_path(&item.copy.path).ok().as_ref()
            != Some(&item.copy.write.identity)
        {
            return Err("snapshot_stale");
        }
        Ok((&item.copy.path, file))
    }

    pub fn resolve_slot(&self, slot: &str) -> Result<(&Path, ProjectAsset), &'static str> {
        let item = self
            .items
            .iter()
            .find(|item| source_slot(item.candidate.candidate_id) == slot)
            .ok_or("snapshot_stale")?;
        self.staged(item.candidate.candidate_id)
    }

    pub fn retain_sources(&mut self, ids: &HashSet<Uuid>) {
        self.items
            .retain(|item| ids.contains(&item.candidate.candidate_id));
    }

    pub fn prepare(
        config: &storage::StorageConfig,
        folder: &ObjectId,
        paths: Vec<PathBuf>,
        operation: Uuid,
        probe: &Path,
        check: impl Fn() -> Result<(), String> + Send + Sync + 'static,
    ) -> Result<Self, String> {
        check()?;
        let excluded = config
            .roots()
            .filter(|root| Path::new(root).exists())
            .map(|root| grant::workspace_identity(Path::new(root)))
            .collect::<Result<Vec<_>, _>>()?;
        let mut roots = Vec::new();
        for path in &paths {
            let input = PinnedObject::pin(path, false).map_err(|_| "source_unavailable")?;
            if !input.has_ancestor_identity(folder) {
                return Err("source_directory_mismatch".into());
            }
            if input.is_hidden().map_err(|_| "source_unavailable")? {
                return Err("source_hidden".into());
            }
            if excluded
                .iter()
                .any(|root| input.has_ancestor_identity(root))
            {
                return Err("source_in_workspace".into());
            }
            roots.push(input);
        }
        let context = Context {
            workspace: operation.to_string(),
            document: operation,
            draft: operation,
            generation: 1,
            project: None,
            revision: None,
            root: grant::workspace_identity(Path::new(&config.active_root))?,
        };
        let caller = Caller::Mcp(operation);
        let kinds = vec![Kind::Video, Kind::Image, Kind::Audio];
        let mut grants = Grants::default();
        let source = SourceLease::new(caller.clone(), "无界面工程导入".into(), None, check);
        let selected = grants.selected(
            context.clone(),
            source,
            roots,
            false,
            Scope {
                kinds: kinds.clone(),
                recursive: false,
                max_files: grant::MAX_FILES,
                max_bytes: grant::MAX_BYTES,
            },
        )?;
        let id = grants.approve(selected, &context, &caller, Lifetime::Once, operation, None)?;
        let access = grants.begin(id, &context, &caller, operation, &kinds)?;
        let mut scan = scan::scan_local_media(&access, &excluded)?;
        if scan.candidates.len() != paths.len() || scan.skipped > 0 {
            return Err(INVALID.into());
        }
        scan.candidates.sort_by_key(|candidate| {
            paths
                .iter()
                .position(|path| path == candidate.source.display())
        });
        let prepared = prepare_files(
            operation,
            access,
            scan,
            storage::directory(config, "staging")?,
            storage::directory(config, "media")?,
            probe,
            |_, _, _| {},
        )?;
        if prepared.items.len() != paths.len() || !prepared.failures.is_empty() {
            return Err(UNREADABLE.into());
        }
        for item in &prepared.items {
            item.source.check()?;
        }
        Ok(Self {
            items: prepared.items,
            media: prepared.media,
        })
    }

    pub fn files(&self) -> impl Iterator<Item = ProjectAsset> + '_ {
        self.items.iter().map(|item| ProjectAsset {
            asset_id: format!("{}.{}", item.copy.write.sha256, item.extension),
            name: item.candidate.name.clone(),
            kind: match item.candidate.kind {
                Kind::Video => "video",
                Kind::Image => "image",
                Kind::Audio => "audio",
            }
            .to_owned(),
            duration: item.candidate.duration,
            has_audio: item.candidate.has_audio,
        })
    }

    pub fn publish(&self, check: impl Fn() -> Result<(), String>) -> Result<Publication, String> {
        let mut publication = Publication {
            target: self.media.clone(),
            files: Vec::new(),
        };
        for item in &self.items {
            let file = storage::publish_verified_media(
                &item.copy.write,
                &self.media,
                &item.extension,
                &check,
            )?;
            publication.files.push(file);
        }
        Ok(publication)
    }
}

pub(crate) struct Publication {
    target: storage::ManagedDirectory,
    files: Vec<storage::PublishedMedia>,
}

pub(crate) fn source_slot(id: Uuid) -> String {
    format!("asset_{}", &id.simple().to_string()[..24])
}

impl Publication {
    pub fn commit(mut self) {
        self.files.clear();
    }
}
impl Drop for Publication {
    fn drop(&mut self) {
        for file in &self.files {
            file.rollback(&self.target);
        }
    }
}
