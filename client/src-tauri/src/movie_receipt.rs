//! 同一账号、工程及已保存修订的最近一次导出。旧回执只供本机复查，不恢复外部连接权限。
use crate::{clean_path, media_sha256, project, storage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::Manager;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedScope {
    workspace_id: String,
    id: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedExport {
    scope: SavedScope,
    frames: u64,
    subtitles: bool,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Evidence {
    frames: u64,
    audio_samples: u64,
    subtitles: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    owner: String,
    id: String,
    revision: String,
    path: PathBuf,
    digest: String,
    evidence: Evidence,
}

fn file(root: &Path, owner: &str, id: &str) -> PathBuf {
    root.join(format!(
        "movie-{:x}.json",
        Sha256::digest(format!("{owner}:{id}"))
    ))
}

fn valid(record: &Record, owner: &str, id: &str, revision: &str) -> bool {
    record.owner == owner
        && record.id == id
        && record.revision == revision
        && record.path.is_absolute()
        && record
            .path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
        && record.digest.len() == 64
        && record.digest.bytes().all(|c| c.is_ascii_hexdigit())
        && record.evidence.frames > 0
        && record.evidence.audio_samples > 0
        && record
            .evidence
            .frames
            .checked_mul(1600)
            .is_some_and(|expected| record.evidence.audio_samples.abs_diff(expected) <= 1920)
}

fn read(root: &Path, owner: &str, id: &str, revision: &str) -> Option<Record> {
    let path = file(root, owner, id);
    storage::plain_path(&path).ok()?;
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > 16384 {
        return None;
    }
    let entry: Record = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    valid(&entry, owner, id, revision).then_some(entry)
}

pub fn latest(app: &tauri::AppHandle, owner: &str, id: &str, revision: &str) -> Option<Evidence> {
    let root = app.path().app_local_data_dir().ok()?;
    Some(read(&root, owner, id, revision)?.evidence)
}

impl SavedExport {
    pub fn bind(
        self,
        app: &tauri::AppHandle,
        workspace: &crate::workspace_account::WorkspaceAccount,
        job: &Value,
    ) -> Result<Binding, String> {
        workspace.require_session(&self.scope.workspace_id)?;
        project::check_movie_source(
            app,
            &workspace.owner,
            &self.scope.id,
            &self.scope.revision,
            job,
        )?;
        Ok(Binding {
            root: app
                .path()
                .app_local_data_dir()
                .map_err(|_| "无法定位本机成片记录。")?,
            owner: workspace.owner.clone(),
            scope: self.scope,
            frames: self.frames,
            subtitles: self.subtitles,
        })
    }
}
pub struct Binding {
    root: PathBuf,
    owner: String,
    scope: SavedScope,
    frames: u64,
    subtitles: bool,
}
impl Binding {
    pub fn record(&self, output: &str, event: &Value) -> Option<()> {
        let entry = Record {
            owner: self.owner.clone(),
            id: self.scope.id.clone(),
            revision: self.scope.revision.clone(),
            path: PathBuf::from(output),
            digest: event["verifiedSha256"].as_str()?.to_owned(),
            evidence: Evidence {
                frames: event["verifiedFrames"].as_u64()?,
                audio_samples: event["audioSamples"].as_u64()?,
                subtitles: event["subtitle_pass"].as_bool()?,
            },
        };
        if !valid(&entry, &self.owner, &self.scope.id, &self.scope.revision)
            || entry.evidence.frames != self.frames
            || entry.evidence.subtitles != self.subtitles
        {
            return None;
        }
        storage::atomic_write(
            &file(&self.root, &self.owner, &self.scope.id),
            &serde_json::to_vec(&entry).ok()?,
        )
        .ok()
    }
}

pub fn matches_movie(file: &Path, expected: &str) -> Result<bool, String> {
    if !fs::symlink_metadata(file).is_ok_and(|meta| meta.is_file())
        || !file
            .canonicalize()
            .is_ok_and(|actual| clean_path(&actual) == clean_path(file))
    {
        return Ok(false);
    }
    Ok(media_sha256(file)? == expected)
}

#[tauri::command]
pub async fn recheck_saved_movie(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    scope: SavedScope,
) -> Result<Option<Evidence>, String> {
    if window.label() != "main" {
        return Err("请在主窗口核对成片。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let check = || {
            let state = app.state::<storage::StorageState>();
            let workspace = state.lock()?;
            workspace.require_session(&scope.workspace_id)?;
            project::require_revision(
                &app,
                &workspace.owner,
                Some(&scope.id),
                Some(&scope.revision),
            )?;
            Ok::<_, String>(workspace.owner.clone())
        };
        let owner = check()?;
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| "无法定位本机成片记录。")?;
        let Some(entry) = read(&root, &owner, &scope.id, &scope.revision) else {
            return Ok(None);
        };
        if !matches_movie(&entry.path, &entry.digest)? {
            return Ok(None);
        }
        check()?;
        let current = read(&root, &owner, &scope.id, &scope.revision);
        Ok(current
            .filter(|item| {
                item.path == entry.path
                    && item.digest == entry.digest
                    && item.evidence == entry.evidence
            })
            .map(|item| item.evidence))
    })
    .await
    .map_err(|_| "成片复查未完成。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_the_same_saved_version_can_recheck_a_local_movie() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let movie = root.join("video.mp4");
        fs::write(&movie, b"fixture").unwrap();
        let digest = media_sha256(&movie).unwrap();
        let binding = Binding {
            root: root.clone(),
            owner: "alice".into(),
            scope: SavedScope {
                workspace_id: "session".into(),
                id: "p1".into(),
                revision: "revision".into(),
            },
            frames: 10,
            subtitles: false,
        };
        let mut event = json!({"verifiedFrames":10,"audioSamples":1,"subtitle_pass":false,"verifiedSha256":digest});
        assert!(binding.record(&clean_path(&movie), &event).is_none());
        event["audioSamples"] = json!(16000);
        event["subtitle_pass"] = json!(true);
        assert!(binding.record(&clean_path(&movie), &event).is_none());
        event["subtitle_pass"] = json!(false);
        binding.record(&clean_path(&movie), &event).unwrap();
        let entry = read(&root, "alice", "p1", "revision").unwrap();
        assert!(matches_movie(&entry.path, &entry.digest).unwrap());
        for (owner, id, revision) in [
            ("bob", "p1", "revision"),
            ("alice", "p2", "revision"),
            ("alice", "p1", "other"),
        ] {
            assert!(read(&root, owner, id, revision).is_none());
        }
        fs::write(&movie, b"replacement").unwrap();
        assert!(!matches_movie(&entry.path, &entry.digest).unwrap());
        fs::remove_file(&movie).unwrap();
        assert!(!matches_movie(&entry.path, &entry.digest).unwrap());
        fs::write(file(&root, "alice", "p1"), b"incomplete").unwrap();
        assert!(read(&root, "alice", "p1", "revision").is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
