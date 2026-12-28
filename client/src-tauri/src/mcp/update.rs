//! 桌面确认的写入只更换当前整片快照，原连接、授权范围和到期时间保持不变。
use super::{protocol::Selection, Connections, Phase, INVALID};
use crate::{lock_error, project, storage};
use std::time::Instant;
use tauri::Manager;
use uuid::Uuid;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct ProjectVersion {
    pub id: Option<String>,
    pub revision: Option<String>,
}

impl ProjectVersion {
    pub fn check(&self, app: &tauri::AppHandle, owner: &str) -> Result<(), String> {
        project::require_revision(app, owner, self.id.as_deref(), self.revision.as_deref())
    }

    fn same_project(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

pub(super) enum UpdateKind {
    Edit,
    Save(Option<ProjectVersion>),
}

impl UpdateKind {
    fn begins(&self, old: &ProjectVersion, next: &ProjectVersion) -> bool {
        match self {
            Self::Edit => old.same_project(next),
            Self::Save(Some(saved)) => saved == next,
            // 首次保存尚未拿到原生写盘返回值，只能先锁定当前工程版本。
            Self::Save(None) => old == next,
        }
    }

    fn allows(&self, old: &ProjectVersion, next: &ProjectVersion) -> bool {
        match self {
            // 普通桌面编辑可以产生新的保存 revision，但工程身份必须保持不变。
            // 保存工程仍走 Save 分支，要求原生回写返回的 revision 完全匹配。
            Self::Edit => old.same_project(next),
            Self::Save(Some(saved)) => saved == next,
            Self::Save(None) => false,
        }
    }
}

impl Phase {
    // 会话许可沿用原截止时间，实际文件访问还要求当前快照、工程未变且无更新在途。
    pub(super) fn media_deadline(
        &self,
        version: &ProjectVersion,
        snapshot: Option<Uuid>,
        now: Instant,
    ) -> Result<Instant, String> {
        match self {
            Self::Approved {
                grant,
                until,
                project,
                update,
            } if now < *until
                && project == version
                && grant.allows("request_local_media_import")
                && snapshot.is_none_or(|id| id == grant.id && update.is_none()) =>
            {
                Ok(*until)
            }
            _ => Err(INVALID.into()),
        }
    }
    fn begin_update(
        &mut self,
        snapshot: Uuid,
        kind: UpdateKind,
        next: &ProjectVersion,
        now: Instant,
    ) -> Result<(), String> {
        let Self::Approved {
            grant,
            until,
            project,
            update,
            ..
        } = self
        else {
            return Err(INVALID.into());
        };
        if now >= *until
            || grant.id != snapshot
            || !grant.automation
            || !grant.selection.is_full()
            || !kind.begins(project, next)
            || update.is_some()
        {
            return Err(INVALID.into());
        }
        *update = Some(kind);
        Ok(())
    }

    fn finish_update(
        &mut self,
        snapshot: Uuid,
        next_snapshot: Uuid,
        selection: Selection,
        next: ProjectVersion,
        now: Instant,
    ) -> Result<(), String> {
        let Self::Approved {
            grant,
            until,
            project,
            update,
        } = self
        else {
            return Err(INVALID.into());
        };
        if now >= *until
            || grant.id != snapshot
            || next_snapshot == snapshot
            || !update
                .as_ref()
                .is_some_and(|kind| kind.allows(project, &next))
            || !selection.is_full()
            || !selection.valid()
        {
            return Err(INVALID.into());
        }
        grant.refresh(next_snapshot, selection);
        *project = next;
        *update = None;
        Ok(())
    }

    fn abort_update(&mut self, snapshot: Uuid, now: Instant) -> Result<(), String> {
        let Self::Approved {
            grant,
            until,
            update,
            ..
        } = self
        else {
            return Err(INVALID.into());
        };
        if now >= *until || grant.id != snapshot || update.is_none() {
            return Err(INVALID.into());
        }
        *update = None;
        Ok(())
    }

    fn save_target(
        &mut self,
        snapshot: Uuid,
        now: Instant,
    ) -> Option<(&ProjectVersion, &mut Option<ProjectVersion>)> {
        match self {
            Self::Approved {
                grant,
                until,
                project,
                update: Some(UpdateKind::Save(saved)),
            } if grant.id == snapshot && now < *until && saved.is_none() => Some((project, saved)),
            _ => None,
        }
    }

    fn can_copy(
        &self,
        snapshot: Uuid,
        id: Option<&str>,
        revision: Option<&str>,
        now: Instant,
    ) -> bool {
        matches!(self, Self::Approved { grant, until, project, update: None } if grant.automation && grant.id == snapshot
            && now < *until && project.id.as_deref() == id && project.revision.as_deref() == revision)
    }
}

impl project::McpSaveScope {
    pub(crate) fn check_copy(
        &self,
        app: &tauri::AppHandle,
        workspace: &str,
        id: Option<&str>,
        revision: Option<&str>,
    ) -> Result<(), String> {
        let session = app.state::<Connections>().find(self.session_id)?;
        let phase = session.state.lock().map_err(lock_error)?;
        if session.workspace == workspace
            && session.connected()
            && phase.can_copy(self.snapshot_id, id, revision, Instant::now())
        {
            return Ok(());
        }
        Err(INVALID.into())
    }

    pub(crate) fn authorize(
        &self,
        app: &tauri::AppHandle,
        workspace: &str,
        id: Option<&str>,
        revision: Option<&str>,
    ) -> Result<impl FnOnce(&str, &str), String> {
        let session = app.state::<Connections>().find(self.session_id)?;
        if session.workspace != workspace || !session.connected() {
            return Err(INVALID.into());
        }
        let snapshot = self.snapshot_id;
        {
            let mut phase = session.state.lock().map_err(lock_error)?;
            let (project, _) = phase.save_target(snapshot, Instant::now()).ok_or(INVALID)?;
            if project.id.as_deref() != id || project.revision.as_deref() != revision {
                return Err(INVALID.into());
            }
        }
        Ok(move |id: &str, revision: &str| {
            if let Ok(mut phase) = session.state.lock() {
                if let Some((project, saved)) = phase.save_target(snapshot, Instant::now()) {
                    if project.id.as_deref().is_none_or(|old| old == id) {
                        *saved = Some(ProjectVersion {
                            id: Some(id.into()),
                            revision: Some(revision.into()),
                        });
                    }
                }
            }
        })
    }
}

#[tauri::command]
pub fn begin_mcp_update(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    snapshot_id: Uuid,
    saving: bool,
    project_id: Option<String>,
    revision: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let storage = app.state::<storage::StorageState>();
    let workspace = storage.lock()?;
    let session = app.state::<Connections>().find(session_id)?;
    workspace.require_session(&session.workspace)?;
    let next = ProjectVersion {
        id: project_id,
        revision,
    };
    next.check(&app, &workspace.owner)?;
    let mut phase = session.state.lock().map_err(lock_error)?;
    if !session.connected() {
        return Err(INVALID.into());
    }
    phase.begin_update(
        snapshot_id,
        if saving {
            UpdateKind::Save(None)
        } else {
            UpdateKind::Edit
        },
        &next,
        Instant::now(),
    )
}

#[tauri::command]
pub fn abort_mcp_update(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    snapshot_id: Uuid,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let storage = app.state::<storage::StorageState>();
    let workspace = storage.lock()?;
    let session = app.state::<Connections>().find(session_id)?;
    workspace.require_session(&session.workspace)?;
    let mut phase = session.state.lock().map_err(lock_error)?;
    if !session.connected() {
        return Err(INVALID.into());
    }
    phase.abort_update(snapshot_id, Instant::now())
}

#[tauri::command]
pub fn finish_mcp_update(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    session_id: Uuid,
    snapshot_id: Uuid,
    next_snapshot_id: Uuid,
    selection: Selection,
    project_id: Option<String>,
    revision: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let storage = app.state::<storage::StorageState>();
    let workspace = storage.lock()?;
    let session = app.state::<Connections>().find(session_id)?;
    workspace.require_session(&session.workspace)?;
    let mut phase = session.state.lock().map_err(lock_error)?;
    let next = ProjectVersion {
        id: project_id,
        revision,
    };
    next.check(&app, &workspace.owner)?;
    if !session.connected() {
        return Err(INVALID.into());
    }
    phase.finish_update(
        snapshot_id,
        next_snapshot_id,
        selection,
        next,
        Instant::now(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::{
        protocol::{Grant, DENIED},
        TTL,
    };
    use serde_json::json;

    fn selection(frames: u32) -> Selection {
        let payload = if frames == 0 {
            json!({"kind":"all","fps":30,"durationFrames":0,"clips":[],"assets":[],"ranges":[]})
        } else {
            let asset = Uuid::new_v4();
            json!({"kind":"all","fps":30,"durationFrames":frames,
                "clips":[{"clipId":Uuid::new_v4(),"assetId":asset,"track":1,"trackKind":"video","muted":false,"startFrame":0,"endFrame":frames,"sourceStartFrame":30}],
                "assets":[{"assetId":asset,"kind":"video","durationFrames":240,"hasAudio":true}],"ranges":[{"startFrame":0,"endFrame":frames}]})
        };
        serde_json::from_value(payload).unwrap()
    }

    #[test]
    fn copy_stays_bound_to_the_approved_project_version() {
        let now = Instant::now();
        let project = ProjectVersion {
            id: Some("current".into()),
            revision: Some("r1".into()),
        };
        let mut grant = Grant::new(selection(90), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let mut phase = Phase::accept(grant, now, project.clone());
        assert!(!phase.can_copy(snapshot, Some("current"), Some("r1"), now));
        phase.ready(snapshot, now).unwrap();
        assert!(phase.can_copy(snapshot, Some("current"), Some("r1"), now));
        assert!(!phase.can_copy(snapshot, Some("other"), Some("r1"), now));
        assert!(!phase.can_copy(snapshot, Some("current"), Some("r2"), now));
        assert!(!phase.can_copy(snapshot, Some("current"), Some("r1"), now + TTL));
        phase
            .begin_update(snapshot, UpdateKind::Save(None), &project, now)
            .unwrap();
        assert!(!phase.can_copy(snapshot, Some("current"), Some("r1"), now));
    }

    #[test]
    fn confirmed_updates_rotate_references_without_renewing_or_widening_approval() {
        let now = Instant::now();
        let mut grant = Grant::new(selection(0), "2026-12-18T12:30:00Z".into());
        grant.automation = true;
        let initial = grant.id;
        let mut phase = Phase::accept(grant, now, ProjectVersion::default());
        assert!(phase
            .begin_update(initial, UpdateKind::Edit, &ProjectVersion::default(), now)
            .is_err());
        phase.ready(initial, now).unwrap();
        let imported = Uuid::new_v4();
        assert!(phase
            .finish_update(
                initial,
                imported,
                selection(90),
                ProjectVersion::default(),
                now
            )
            .is_err());
        phase
            .begin_update(initial, UpdateKind::Edit, &ProjectVersion::default(), now)
            .unwrap();
        assert!(phase
            .begin_update(initial, UpdateKind::Edit, &ProjectVersion::default(), now)
            .is_err());
        let saved = ProjectVersion {
            id: Some("first".into()),
            revision: Some("one".into()),
        };
        assert!(phase
            .finish_update(initial, imported, selection(90), saved.clone(), now)
            .is_err());
        phase
            .finish_update(
                initial,
                imported,
                selection(90),
                ProjectVersion::default(),
                now,
            )
            .unwrap();
        let Phase::Approved { grant, .. } = &mut phase else {
            panic!("lost approval");
        };
        assert_eq!(
            grant.call("get_edit_context", &json!({})).unwrap()["durationFrames"],
            90
        );
        assert_eq!(
            grant.check_snapshot("read_timeline", &json!({"snapshotId":initial})),
            Err("snapshot_stale")
        );
        assert_eq!(
            grant.check_snapshot("read_script", &json!({"snapshotId":imported})),
            Err(DENIED)
        );
        phase
            .begin_update(
                imported,
                UpdateKind::Save(None),
                &ProjectVersion::default(),
                now,
            )
            .unwrap();
        let final_id = Uuid::new_v4();
        assert!(
            phase
                .finish_update(imported, final_id, selection(90), saved.clone(), now)
                .is_err(),
            "首次保存只能采用原生写盘返回的工程"
        );
        *phase.save_target(imported, now).unwrap().1 = Some(saved.clone());
        assert!(phase
            .finish_update(imported, final_id, selection(90), saved.clone(), now + TTL)
            .is_err());
        phase
            .finish_update(imported, final_id, selection(90), saved.clone(), now)
            .unwrap();
        assert!(phase
            .begin_update(
                imported,
                UpdateKind::Save(None),
                &ProjectVersion::default(),
                now,
            )
            .is_err());
        phase
            .begin_update(final_id, UpdateKind::Save(None), &saved, now)
            .unwrap();
        *phase.save_target(final_id, now).unwrap().1 = Some(saved.clone());
        let foreign = ProjectVersion {
            id: Some("foreign".into()),
            ..saved.clone()
        };
        assert!(phase
            .finish_update(final_id, Uuid::new_v4(), selection(90), foreign, now)
            .is_err());
        let Phase::Approved {
            grant,
            project,
            until,
            ..
        } = &phase
        else {
            panic!("lost approval");
        };
        assert_eq!(project, &saved);
        assert_eq!(*until, now + TTL);
        assert!(!grant.allows("get_operation_receipt"));
        assert!(Phase::Closed
            .begin_update(final_id, UpdateKind::Save(None), &saved, now)
            .is_err());
    }

    #[test]
    fn media_access_checks_scope_snapshot_revision_and_original_expiration() {
        let now = Instant::now();
        let mut grant = Grant::new(selection(0), String::new());
        let snapshot = grant.id;
        grant.automation = true;
        let project = ProjectVersion::default();
        let mut phase = Phase::accept(grant, now, project.clone());
        assert!(phase.media_deadline(&project, Some(snapshot), now).is_err());
        phase.ready(snapshot, now).unwrap();
        assert_eq!(
            phase.media_deadline(&project, Some(snapshot), now).unwrap(),
            now + TTL
        );
        assert!(phase
            .media_deadline(&project, Some(snapshot), now + TTL)
            .is_err());
        assert!(phase
            .media_deadline(
                &ProjectVersion {
                    id: Some("another".into()),
                    revision: Some("r".into())
                },
                Some(snapshot),
                now
            )
            .is_err());
        phase
            .begin_update(snapshot, UpdateKind::Edit, &project, now)
            .unwrap();
        assert!(phase.media_deadline(&project, Some(snapshot), now).is_err());
        let next = Uuid::new_v4();
        phase
            .finish_update(snapshot, next, selection(0), project.clone(), now)
            .unwrap();
        assert!(phase.media_deadline(&project, Some(snapshot), now).is_err());
        assert_eq!(
            phase.media_deadline(&project, Some(next), now).unwrap(),
            now + TTL
        );
    }

    #[test]
    fn desktop_edit_can_rotate_saved_revision_without_reapproval() {
        let now = Instant::now();
        let old = ProjectVersion {
            id: Some("project".into()),
            revision: Some("r1".into()),
        };
        let next = ProjectVersion {
            id: Some("project".into()),
            revision: Some("r2".into()),
        };
        let mut grant = Grant::new(selection(90), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let mut phase = Phase::accept(grant, now, old);
        phase.ready(snapshot, now).unwrap();
        phase
            .begin_update(snapshot, UpdateKind::Edit, &next, now)
            .unwrap();
        phase
            .finish_update(snapshot, Uuid::new_v4(), selection(90), next.clone(), now)
            .unwrap();
        let Phase::Approved { project, .. } = phase else {
            panic!("desktop edit revoked the approved phase");
        };
        assert_eq!(project, next);
    }

    #[test]
    fn desktop_edit_cannot_rotate_to_another_project() {
        let now = Instant::now();
        let old = ProjectVersion {
            id: Some("project".into()),
            revision: Some("r1".into()),
        };
        let foreign = ProjectVersion {
            id: Some("foreign".into()),
            revision: Some("r1".into()),
        };
        let mut grant = Grant::new(selection(90), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let mut phase = Phase::accept(grant, now, old);
        phase.ready(snapshot, now).unwrap();
        assert!(phase
            .begin_update(snapshot, UpdateKind::Edit, &foreign, now)
            .is_err());
    }

    #[test]
    fn abort_update_keeps_the_approved_session_available() {
        let now = Instant::now();
        let mut grant = Grant::new(selection(90), String::new());
        grant.automation = true;
        let snapshot = grant.id;
        let mut phase = Phase::accept(grant, now, ProjectVersion::default());
        phase.ready(snapshot, now).unwrap();
        phase
            .begin_update(snapshot, UpdateKind::Edit, &ProjectVersion::default(), now)
            .unwrap();
        phase.abort_update(snapshot, now).unwrap();
        assert!(matches!(phase, Phase::Approved { update: None, .. }));
    }
}
