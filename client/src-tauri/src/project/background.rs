//! 无界面工程只向 MCP v1 提供可完整读取和编辑的当前时间线。
use super::*;
use serde_json::{json, Value};
use std::collections::HashSet;
use uuid::Uuid;

const STALE: &str = "snapshot_stale";
const INVALID: &str = "invalid_input";

#[derive(Clone)]
pub(crate) struct Document {
    project: StoredProject,
    pub revision: String,
    missing: HashSet<String>,
}

impl Document {
    pub(crate) fn set_canvas(&mut self, width: u64, height: u64) -> Result<(), &'static str> {
        self.timeline()?;
        let timeline = self.project.draft.timeline.as_mut().ok_or(INVALID)?;
        timeline["width"] = json!(width);
        timeline["height"] = json!(height);
        self.project.draft.follow_first_video = None;
        Ok(())
    }

    pub fn fit_first_video(&mut self, size: Option<(u64, u64)>) -> Result<(), &'static str> {
        if self.project.draft.follow_first_video != Some(true) {
            return Ok(());
        }
        let (w, h) = size.filter(|(w, h)| *w > 0 && *h > 0).ok_or(INVALID)?;
        let scale = (1920.0 / w.max(h) as f64).min(1.0);
        let even = |x: u64| ((x as f64 * scale / 2.0).round() as u64 * 2).max(16);
        self.set_canvas(even(w), even(h))
    }
    pub fn id(&self) -> &str {
        &self.project.id
    }

    pub(crate) fn editing(&self) -> Option<&Value> {
        self.project.draft.editing.as_ref()
    }

    pub(crate) fn subtitles(&self) -> bool {
        self.project.draft.subtitles
    }

    pub(crate) fn original_script(&self) -> &str {
        &self.project.draft.transcript
    }

    pub fn captions(&self) -> &[Value] {
        self.project
            .draft
            .editing
            .as_ref()
            .and_then(|editing| editing["captions"].as_array())
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    pub fn source(&self, config: &storage::StorageConfig) -> Result<Value, &'static str> {
        self.source_with(config, None)
    }

    pub fn source_with(
        &self,
        config: &storage::StorageConfig,
        batch: Option<&crate::local_media::import::background::Batch>,
    ) -> Result<Value, &'static str> {
        self.media_source(config, batch, &[])
    }

    // 仅选镜可用当前索引授权的库内画面启动空时间线。其他动作仍只解析在用素材。
    pub(crate) fn story_source(
        &self,
        config: &storage::StorageConfig,
        library: &[&str],
    ) -> Result<Value, &'static str> {
        if library.iter().any(|slot| {
            !slot.starts_with("lib_")
                || !self
                    .assets()
                    .get(*slot)
                    .is_some_and(|asset| matches!(asset.kind.as_str(), "image" | "video"))
        }) {
            return Err(STALE);
        }
        self.media_source(config, None, library)
    }

    fn media_source(
        &self,
        config: &storage::StorageConfig,
        batch: Option<&crate::local_media::import::background::Batch>,
        library: &[&str],
    ) -> Result<Value, &'static str> {
        let timeline = self.timeline()?;
        let mut assets = serde_json::Map::new();
        for slot in timeline["clips"]
            .as_array()
            .ok_or("not_ready")?
            .iter()
            .chain(
                timeline["graphics"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|item| item["kind"] == "image"),
            )
            .map(|clip| clip["asset"].as_str().ok_or("not_ready"))
            .chain(library.iter().copied().map(Ok))
        {
            let slot = slot?;
            if assets.contains_key(slot) {
                continue;
            }
            let asset = self.assets().get(slot).ok_or("missing_asset")?;
            if self.missing(&asset.asset_id) {
                return Err("missing_asset");
            }
            let path = if let Some(batch) = batch {
                let (path, file) = batch.resolve_slot(slot)?;
                if file.asset_id != asset.asset_id {
                    return Err(STALE);
                }
                path.to_owned()
            } else {
                storage::resolve_media(config, &asset.asset_id).map_err(|_| "missing_asset")?
            };
            let mut file = serde_json::to_value(asset).map_err(|_| "invalid_input")?;
            file["path"] = json!(path);
            file["sha256"] = json!(&asset.asset_id[..64]);
            assets.insert(slot.into(), file);
        }
        if assets.is_empty() {
            return Err("not_ready");
        }
        Ok(
            json!({"timeline":timeline,"assets":assets,"editing":self.project.draft.editing,"subtitles":self.project.draft.subtitles}),
        )
    }

    pub fn candidate(&self, proposal: &Value) -> Result<Self, &'static str> {
        self.timeline()?;
        let mut next = self.clone();
        let editing = proposal["editing"].as_object().ok_or("preview_failed")?;
        if !editing["captions"].is_array() {
            return Err("preview_failed");
        }
        next.project.draft.timeline = Some(proposal["timeline"].clone());
        next.project.draft.editing = Some(proposal["editing"].clone());
        next.project.draft.subtitles = proposal["subtitles"].as_bool().ok_or("preview_failed")?;
        next.timeline()?;
        validate(&next.project.draft).map_err(|_| "preview_failed")?;
        Ok(next)
    }

    pub fn blank_for_montage(&self) -> bool {
        let Ok(mut blank) = Self::blank("", &self.project.draft.name) else {
            return false;
        };
        blank.project.draft.follow_first_video = self.project.draft.follow_first_video;
        self.project.unlinked_media.is_empty()
            && serde_json::to_value(&self.project.draft).is_ok_and(|draft| {
                serde_json::to_value(&blank.project.draft).is_ok_and(|empty| empty == draft)
            })
    }
    pub fn montage(
        &self,
        timeline: Value,
        assets: BTreeMap<String, ProjectAsset>,
    ) -> Result<Self, &'static str> {
        if !self.blank_for_montage() {
            return Err(INVALID);
        }
        let mut next = self.clone();
        next.project.draft.timeline = Some(timeline);
        next.project.draft.follow_first_video = None;
        next.project.draft.assets = assets;
        next.project.draft.editing = None;
        next.project.draft.subtitles = false;
        next.timeline()?;
        validate(&next.project.draft).map_err(|_| INVALID)?;
        Ok(next)
    }

    pub fn visible_caption_tracks(&self) -> bool {
        let editing = self.project.draft.editing.as_ref();
        (editing.is_none_or(|value| value["caption_primary_enabled"] != false)
            && !self.captions().is_empty())
            || editing
                .and_then(|value| value["caption_tracks"].as_array())
                .is_some_and(|tracks| {
                    tracks.iter().any(|track| {
                        track["enabled"] == true
                            && track["captions"]
                                .as_array()
                                .is_some_and(|items| !items.is_empty())
                    })
                })
    }
    pub fn burned_captions(&self) -> bool {
        self.project.draft.subtitles && self.visible_caption_tracks()
    }

    pub fn verify_media(&self, config: &storage::StorageConfig) -> Result<(), &'static str> {
        let source = self.source(config)?;
        for asset in source["assets"]
            .as_object()
            .ok_or("missing_asset")?
            .values()
        {
            let path = Path::new(asset["path"].as_str().ok_or("missing_asset")?);
            if media_sha256(path).map_err(|_| "missing_asset")?
                != asset["sha256"].as_str().ok_or("missing_asset")?
            {
                return Err("snapshot_stale");
            }
        }
        Ok(())
    }

    pub fn blank(owner: &str, name: &str) -> Result<Self, &'static str> {
        let draft: ProjectDraft = serde_json::from_value(json!({
            "template_chosen":false,"timeline_active":true,"follow_first_video":true,"name":name,"assets":{},
            "transcript":"","params_text":"{}","subtitles":false,"profile":"balanced",
            "timeline":{"version":1,"fps":30,"width":1080,"height":1440,"tracks":[
                {"id":"a1","name":"音频 1","kind":"audio","muted":false,"hidden":false},
                {"id":"v1","name":"视频 1","kind":"video","muted":false,"hidden":false}
            ],"clips":[]}
        }))
        .map_err(|_| INVALID)?;
        Ok(Self {
            project: StoredProject {
                format: "likeai-editor-project".into(),
                schema_version: 2,
                owner_scope: Some(owner.into()),
                unlinked_media: Vec::new(),
                id: Uuid::new_v4().to_string(),
                template_id: draft.template_id.clone(),
                renderer_version: "0.1.0".into(),
                updated_at: 0,
                draft,
            },
            revision: String::new(),
            missing: HashSet::new(),
        })
    }

    pub fn load(
        config: &storage::StorageConfig,
        owner: &str,
        id: &str,
        expected: &str,
    ) -> Result<Self, &'static str> {
        let path = locate(config, id).map_err(|_| STALE)?;
        let (project, revision) = read(&path, id, owner).map_err(|_| STALE)?;
        if revision != expected
            || !project
                .draft
                .timeline_active
                .unwrap_or(project.draft.timeline.is_some())
        {
            return Err(STALE);
        }
        let mut document = Self {
            project,
            revision,
            missing: HashSet::new(),
        };
        document.timeline()?;
        let mut seen = HashSet::new();
        for asset in document.project.draft.assets.values() {
            if !seen.insert(&asset.asset_id) {
                continue;
            }
            if document.project.unlinked_media.contains(&asset.asset_id)
                || !storage::resolve_media(config, &asset.asset_id)
                    .and_then(|path| media_sha256(&path))
                    .is_ok_and(|digest| digest == asset.asset_id[..64])
            {
                document.missing.insert(asset.asset_id.clone());
            }
        }
        Ok(document)
    }

    pub fn missing(&self, asset_id: &str) -> bool {
        self.missing.contains(asset_id)
    }

    pub fn require_current(
        &self,
        config: &storage::StorageConfig,
        owner: &str,
    ) -> Result<(), &'static str> {
        let path = locate(config, self.id()).map_err(|_| STALE)?;
        verify_saved_revision(&path, self.id(), owner, Some(&self.revision)).map_err(|_| STALE)
    }

    pub fn duplicate(&self, name: &str) -> Self {
        let mut result = self.clone();
        result.project.id = Uuid::new_v4().to_string();
        result.project.draft.name = name.to_owned();
        result.revision.clear();
        result
    }

    pub fn save(
        &mut self,
        config: &storage::StorageConfig,
        owner: &str,
        check: impl Fn() -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        if self.project.owner_scope.as_deref() != Some(owner) {
            return Err("permission_denied");
        }
        if !self.revision.is_empty() {
            self.require_current(config, owner)?;
        }
        validate(&self.project.draft).map_err(|_| INVALID)?;
        self.timeline()?;
        self.project.updated_at = now_millis()
            .map_err(|_| "save_failed")?
            .max(self.project.updated_at.saturating_add(1));
        check()?;
        let saved = persist(config, &self.project).map_err(|_| "save_failed")?;
        let file = locate(config, &saved.id).map_err(|_| "operation_unconfirmed")?;
        verify_saved_revision(&file, &saved.id, owner, Some(&saved.revision))
            .map_err(|_| "operation_unconfirmed")?;
        self.revision = saved.revision;
        Ok(())
    }

    pub fn timeline(&self) -> Result<&Value, &'static str> {
        let timeline = self.project.draft.timeline.as_ref().ok_or("not_ready")?;
        // MCP v1 没有跨标签的画面、字幕和素材授权，不能把父级投影为仅含普通片段的工程。
        if !sequences::is_flat(timeline) {
            return Err("not_ready");
        }
        let tracks = timeline["tracks"].as_array().ok_or("not_ready")?;
        let clips = timeline["clips"].as_array().ok_or("not_ready")?;
        if timeline["fps"] != 30
            || timeline["version"] != 1
            || tracks.is_empty()
            || tracks.len() > 24
            || clips.len() > 1000
        {
            return Err("not_ready");
        }
        let mut ids = HashSet::new();
        for track in tracks {
            if !ids.insert(track["id"].as_str().ok_or("not_ready")?)
                || !matches!(track["kind"].as_str(), Some("video" | "audio"))
            {
                return Err("not_ready");
            }
        }
        let mut clip_ids = HashSet::new();
        for clip in clips {
            if !clip_ids.insert(
                clip["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or("not_ready")?,
            ) {
                return Err("not_ready");
            }
            let start = clip["start"].as_u64().ok_or("not_ready")?;
            let duration = clip["duration"].as_u64().ok_or("not_ready")?;
            if !ids.contains(clip["track"].as_str().ok_or("not_ready")?)
                || clip["in"].as_u64().is_none_or(|start| start > 108000)
                || clip.get("sourceDuration").is_some_and(|value| {
                    value
                        .as_u64()
                        .is_none_or(|frames| !(1..=108000).contains(&frames))
                })
                || !self
                    .project
                    .draft
                    .assets
                    .contains_key(clip["asset"].as_str().ok_or("not_ready")?)
                || duration == 0
                || start.saturating_add(duration) > 216000
            {
                return Err("not_ready");
            }
        }
        Ok(timeline)
    }

    pub fn assets(&self) -> &BTreeMap<String, ProjectAsset> {
        &self.project.draft.assets
    }

    // 素材库导入只保留工程内的 lib_ 槽位，不向任何轨道插入片段。
    pub fn import_library(&mut self, file: ProjectAsset) -> Result<(), &'static str> {
        self.timeline()?;
        self.relink(&file);
        let assets = &mut self.project.draft.assets;
        if !assets
            .iter()
            .any(|(slot, asset)| slot.starts_with("lib_") && asset.asset_id == file.asset_id)
        {
            if assets.len() >= 1024
                || (!assets.values().any(|asset| asset.asset_id == file.asset_id)
                    && assets
                        .values()
                        .map(|asset| &asset.asset_id)
                        .collect::<HashSet<_>>()
                        .len()
                        >= 1024)
            {
                return Err("capacity_exceeded");
            }
            let slot = format!("lib_{}", &Uuid::new_v4().simple().to_string()[..20]);
            assets.insert(slot, file);
        }
        validate(&self.project.draft).map_err(|_| INVALID)
    }

    fn relink(&mut self, file: &ProjectAsset) {
        if self.missing.remove(&file.asset_id) {
            self.project
                .unlinked_media
                .retain(|id| id != &file.asset_id);
            for existing in self
                .project
                .draft
                .assets
                .values_mut()
                .filter(|asset| asset.asset_id == file.asset_id)
            {
                *existing = file.clone();
            }
        }
    }

    pub fn append(&mut self, file: ProjectAsset) -> Result<(), &'static str> {
        let timeline = self.timeline()?;
        if self.missing(&file.asset_id) {
            self.relink(&file);
            return Ok(());
        }
        let kind = if file.kind == "audio" {
            "audio"
        } else {
            "video"
        };
        let track = timeline["tracks"]
            .as_array()
            .ok_or("not_ready")?
            .iter()
            .find(|item| {
                item["kind"] == kind
                    && item["hidden"] == false
                    && item["muted"] == false
                    && item["locked"] != true
                    && item["id"]
                        .as_str()
                        .is_some_and(|id| !id.starts_with("overlay_"))
            })
            .ok_or("not_ready")?["id"]
            .clone();
        let clips = timeline["clips"].as_array().ok_or("not_ready")?;
        let start = clips
            .iter()
            .filter(|clip| clip["track"] == track)
            .map(|clip| clip["start"].as_u64().unwrap() + clip["duration"].as_u64().unwrap())
            .max()
            .unwrap_or(0);
        let duration = if file.kind == "image" {
            150
        } else {
            (file.duration.ok_or(INVALID)? * 30.0 + 0.01).floor() as u64
        };
        if clips.len() >= 1000 || duration == 0 || start.saturating_add(duration) > 216000 {
            return Err("capacity_exceeded");
        }
        let assets = &mut self.project.draft.assets;
        let previous = assets
            .iter()
            .find(|(_, asset)| asset.asset_id == file.asset_id)
            .map(|(slot, _)| slot.clone());
        if previous.is_none()
            && assets
                .values()
                .map(|asset| &asset.asset_id)
                .collect::<HashSet<_>>()
                .len()
                >= 1024
        {
            return Err("capacity_exceeded");
        }
        let slot = match previous {
            Some(slot) if slot.starts_with("asset_") || slot.starts_with("lib_") => slot,
            _ => {
                if assets.len() >= 1024 {
                    return Err("capacity_exceeded");
                }
                let slot = format!("asset_{}", &Uuid::new_v4().simple().to_string()[..20]);
                assets.insert(slot.clone(), file.clone());
                slot
            }
        };
        self.project
            .unlinked_media
            .retain(|id| id != &file.asset_id);
        let timeline = self.project.draft.timeline.as_mut().ok_or("not_ready")?;
        timeline["clips"].as_array_mut().ok_or("not_ready")?.push(json!({
            "id":Uuid::new_v4(),"asset":slot,"track":track,"start":start,"in":0,"duration":duration,"volume_db":0,"fade_in":0,"fade_out":0
        }));
        validate(&self.project.draft).map_err(|_| INVALID)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset() -> ProjectAsset {
        ProjectAsset {
            asset_id: format!("{}.mp4", "a".repeat(64)),
            kind: "video".into(),
            name: "片段".into(),
            duration: Some(1.0),
            has_audio: Some(true),
        }
    }

    fn linked(active_parent: bool) -> Document {
        let mut doc = Document::blank("owner", "嵌套测试").unwrap();
        doc.append(asset()).unwrap();
        let mut parent = doc.timeline().unwrap().clone();
        parent["clips"] = json!([]);
        parent["nested"] = json!([{"id":"one","sourceId":"child","start":0,"in":10,"duration":20}]);
        let draft = &mut doc.project.draft;
        let (active, inactive, other) = if active_parent {
            ("parent", "child", draft.timeline.replace(parent).unwrap())
        } else {
            ("child", "parent", parent)
        };
        draft.editing = Some(json!({"captions":[]}));
        draft.timeline_book = Some(json!({"activeId":active,"tabs":[
            {"id":active,"name":"当前","purpose":"编辑"},
            {"id":inactive,"name":"另一条","purpose":"嵌套","draft":{"timeline":other,"editing":{"captions":[]},"subtitles":false}}
        ]}));
        validate(draft).unwrap();
        doc
    }

    #[test]
    fn parent_is_never_exposed_as_empty_or_partial_av() {
        let mut doc = linked(true);
        assert_eq!(doc.timeline().unwrap_err(), "not_ready");
        let draft = &mut doc.project.draft;
        let child = &draft.timeline_book.as_ref().unwrap()["tabs"][1]["draft"];
        draft.timeline.as_mut().unwrap()["clips"] = child["timeline"]["clips"].clone();
        draft.timeline.as_mut().unwrap()["nested"][0]["disabled"] = json!(true);
        validate(draft).unwrap();
        assert_eq!(doc.timeline().unwrap_err(), "not_ready");
        assert!(!doc.blank_for_montage());
    }

    #[test]
    fn parent_cannot_be_replaced_relinked_or_written_by_av_only_operations() {
        let mut doc = linked(true);
        let child = doc.project.draft.timeline_book.as_ref().unwrap()["tabs"][1]["draft"].clone();
        assert!(doc.candidate(&child).is_err());
        doc.missing.insert(asset().asset_id.clone());
        let before = serde_json::to_value(&doc.project.draft).unwrap();
        assert!(doc.append(asset()).is_err());
        assert!(doc.import_library(asset()).is_err());
        assert!(doc.set_canvas(720, 480).is_err());
        assert!(doc.missing(&asset().asset_id));
        assert_eq!(serde_json::to_value(&doc.project.draft).unwrap(), before);
    }

    #[test]
    fn referenced_child_allows_av_edits_but_rejects_dangling_parent_ranges() {
        let doc = linked(false);
        let mut proposal =
            json!({"timeline":doc.timeline().unwrap(),"editing":{"captions":[]},"subtitles":false});
        proposal["timeline"]["clips"][0]["volume_db"] = json!(-2);
        let next = doc.candidate(&proposal).unwrap();
        assert_eq!(next.timeline().unwrap()["clips"][0]["volume_db"], -2);
        assert_eq!(
            next.project.draft.timeline_book,
            doc.project.draft.timeline_book
        );
        proposal["timeline"]["clips"][0]["duration"] = json!(29);
        assert!(doc.candidate(&proposal).is_err());
        proposal["timeline"]["clips"][0]["duration"] = json!(30);
        proposal["editing"]["automation"] =
            json!({"version":1,"points":[{"at":0,"speed":1,"gain":1},{"at":1,"speed":2,"gain":1}]});
        assert!(doc.candidate(&proposal).is_err());
        proposal["editing"]["automation"]["points"][1]["speed"] = json!(0.5);
        assert!(doc.candidate(&proposal).is_ok());
    }

    #[test]
    fn disabled_parent_uses_the_last_rendered_frame_of_the_active_child() {
        let mut doc = linked(false);
        let mut proposal =
            json!({"timeline":doc.timeline().unwrap(),"editing":{"captions":[]},"subtitles":false});
        for (speed, frames) in [(2.0, 21), (0.5, 42)] {
            proposal["editing"]["automation"] = json!({"version":1,"points":[{"at":1,"speed":speed,"gain":1},{"at":0,"speed":1,"gain":1}]});
            let parent = &mut doc.project.draft.timeline_book.as_mut().unwrap()["tabs"][1]["draft"]
                ["timeline"];
            parent["nested"][0] = json!({"id":"one","sourceId":"child","disabled":true,"start":0,"in":frames-1,"duration":1});
            assert!(doc.candidate(&proposal).is_ok());
            doc.project.draft.timeline_book.as_mut().unwrap()["tabs"][1]["draft"]["timeline"]
                ["nested"][0]["in"] = json!(frames);
            assert!(doc.candidate(&proposal).is_err());
        }
    }

    #[test]
    fn headless_open_and_save_preserve_parent_context_and_revision() {
        struct Workspace(PathBuf);
        impl Drop for Workspace {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let workspace = Workspace(root);
        let config = storage::StorageConfig::local_workspace(&workspace.0, true).unwrap();
        let mut parent = linked(true);
        let saved = persist(&config, &parent.project).unwrap();
        parent.revision = saved.revision;
        assert!(matches!(
            Document::load(&config, "owner", parent.id(), &parent.revision),
            Err("not_ready")
        ));
        assert_eq!(parent.source(&config).unwrap_err(), "not_ready");
        assert_eq!(
            parent
                .save(&config, "owner", || panic!("父级不能进入写入阶段"))
                .unwrap_err(),
            "not_ready"
        );
        parent.require_current(&config, "owner").unwrap();

        let mut child = linked(false);
        let book = child.project.draft.timeline_book.clone();
        child.save(&config, "owner", || Ok(())).unwrap();
        let mut reopened = Document::load(&config, "owner", child.id(), &child.revision).unwrap();
        let mut candidate = reopened.timeline().unwrap().clone();
        candidate["clips"][0]["audioMuted"] = json!(true);
        reopened = reopened
            .candidate(&json!({"timeline":candidate,"editing":{"captions":[]},"subtitles":false}))
            .unwrap();
        reopened.save(&config, "owner", || Ok(())).unwrap();
        let revision = reopened.revision.clone();
        let path = locate(&config, child.id()).unwrap();
        let original = fs::read(&path).unwrap();
        reopened.project.draft.timeline.as_mut().unwrap()["clips"][0]["duration"] = json!(29);
        assert!(reopened
            .save(&config, "owner", || panic!("越界候选不能写入磁盘"))
            .is_err());
        assert_eq!(reopened.revision, revision);
        assert_eq!(fs::read(&path).unwrap(), original);
        let confirmed = Document::load(&config, "owner", child.id(), &revision).unwrap();
        assert_eq!(confirmed.project.draft.timeline_book, book);
        assert_eq!(
            confirmed.timeline().unwrap()["clips"][0]["audioMuted"],
            true
        );
    }
}
