use super::*;
use std::fs;
mod parity;

pub(super) struct Workspace(pub(super) std::path::PathBuf);

impl Drop for Workspace {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

impl Workspace {
    fn new() -> Self {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let fixture = Self(root);
        fs::create_dir(fixture.0.join("projects")).unwrap();
        fs::write(
            fixture.0.join(".likeai-workspace.json"),
            "lycheecut-workspace-v1",
        )
        .unwrap();
        fixture
    }

    pub(super) fn config(&self) -> storage::StorageConfig {
        serde_json::from_value(
            json!({"schema_version":1,"active_root":self.0,"previous_roots":[],"cache_root":null}),
        )
        .unwrap()
    }

    fn save(&self, name: &str, owner: &str, mode: Option<bool>, updated: u64) {
        let id = Uuid::new_v4().to_string();
        let project = json!({"format":"likeai-editor-project","schema_version":2,"id":id,"owner_scope":owner,
            "template_id":"pip-lineart","renderer_version":"0.1.0","updated_at":updated,
            "draft":{"name":name,"assets":{},"transcript":"private script","params_text":"{}","subtitles":false,
            "timeline_active":mode,"timeline":{"version":1,"fps":30,"tracks":[{"id":"v1","kind":"video"}],"clips":[]},"profile":"balanced"}});
        fs::write(
            self.0.join("projects").join(format!("{id}.json")),
            project.to_string(),
        )
        .unwrap();
    }
}

#[test]
fn workspace_marker_recognizes_the_previous_editor_but_not_other_apps() {
    let workspace = Workspace::new();
    let marker = workspace.0.join(".likeai-workspace.json");
    storage::check_root(&workspace.0).unwrap();
    fs::write(&marker, "cutcraft-workspace-v1").unwrap();
    storage::check_root(&workspace.0).unwrap();
    fs::write(&marker, "other-workspace-v1").unwrap();
    assert!(storage::check_root(&workspace.0).is_err());
}

pub(super) fn import_case() -> (Workspace, Workspace, Grant, Vec<std::path::PathBuf>) {
    let root = Workspace::new();
    let source = Workspace::new();
    for dir in ["media", "staging", "cache"] {
        fs::create_dir(root.0.join(dir)).unwrap();
    }
    let mut grant = Grant::new("alice", &root.config());
    grant.edit = true;
    grant.source = Some(
        crate::local_media::grant::PinnedObject::pin(&source.0, true)
            .unwrap()
            .identity()
            .clone(),
    );
    let mut paths = Vec::new();
    for (name, input) in [
        ("z.mp4", "color=s=32x32:d=1"),
        ("a.mp4", "color=s=32x32:d=2"),
        ("sound.wav", "sine=frequency=440:duration=1"),
    ] {
        let file = source.0.join(name);
        assert!(std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", input])
            .arg(&file)
            .status()
            .unwrap()
            .success());
        paths.push(file);
    }
    (root, source, grant, paths)
}

#[test]
fn import_order_and_partial_failure() {
    let (root, source, grant, paths) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let mut call = |name, args: Value| projects.dispatch(name, &args, &grant, &config, || Ok(()));
    let created = call(
        "create_project",
        json!({"name":"测试","operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let bad = source.0.join("bad.mp4");
    fs::write(&bad, b"invalid").unwrap();
    let link = source.0.join("linked.mp4");
    std::os::unix::fs::symlink(&paths[0], &link).unwrap();
    let outside = root.0.join("outside.mp4");
    fs::copy(&paths[0], &outside).unwrap();
    for (invalid, expected) in [
        (bad, "import_failed"),
        (link, "source_unavailable"),
        (outside, "source_directory_mismatch"),
    ] {
        let start=call("request_import_media",json!({"snapshotId":created["snapshotId"],"operationId":Uuid::new_v4(),"filePaths":[paths[0],invalid]})).unwrap();
        let mut done = false;
        for _ in 0..200 {
            std::thread::sleep(std::time::Duration::from_millis(15));
            let status = call(
                "get_job",
                json!({"snapshotId":created["snapshotId"],"jobId":start["jobId"]}),
            )
            .unwrap();
            if status["status"] == "failed" {
                assert_eq!(status["reason"], expected);
                done = true;
                break;
            }
        }
        assert!(done);
        assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
    }
    let start = call(
        "request_import_media",
        json!({"snapshotId":created["snapshotId"],"operationId":Uuid::new_v4(),"filePaths":paths}),
    )
    .unwrap();
    let mut context = Value::Null;
    for _ in 0..200 {
        std::thread::sleep(std::time::Duration::from_millis(15));
        context = call("get_edit_context", json!({})).unwrap();
        if context["activeJobId"].is_null() {
            break;
        }
    }
    let snapshot = context["snapshotId"].clone();
    let result = call(
        "get_operation",
        json!({"snapshotId":snapshot,"operationId":start["operationId"]}),
    )
    .unwrap();
    assert_eq!(result["status"], "succeeded", "{result}");
    assert_eq!(context["saveState"], "modified");
    let clips = call("read_timeline", json!({"snapshotId":snapshot})).unwrap();
    assert_eq!(clips["items"][0]["endFrame"], 30);
    assert_eq!(clips["items"][1]["startFrame"], 30);
    assert_eq!(clips["items"][1]["endFrame"], 90);
    assert_eq!(clips["items"][2]["track"], 0);
    assert!(call(
        "create_project",
        json!({"name":"new","operationId":Uuid::new_v4()})
    )
    .is_err());
    let saved = call(
        "request_save_project",
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4()}),
    )
    .unwrap();
    assert_eq!(saved["status"], "succeeded");
    assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
    assert_eq!(fs::read_dir(root.0.join("media")).unwrap().count(), 3);
    drop(projects);
    let mut fresh = Session::new("test");
    let page = fresh.page(&grant, &config, &json!({})).unwrap();
    let entry = &page["items"][0];
    let opened = fresh
        .projects
        .dispatch(
            "open_project",
            &json!({"projectId":entry["projectId"],"expectedRevision":entry["revision"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let after = fresh
        .projects
        .dispatch(
            "read_timeline",
            &json!({"snapshotId":opened["snapshotId"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    assert_eq!(after["items"][1]["endFrame"], 90);
}

pub(super) fn import_and_wait(
    projects: &mut projects::Projects,
    grant: &Grant,
    config: &storage::StorageConfig,
    snapshot: &Value,
    paths: &[std::path::PathBuf],
) -> Value {
    let op = Uuid::new_v4();
    let input = json!({"operationId":op,"filePaths":paths,"snapshotId":snapshot});
    projects
        .dispatch("request_import_media", &input, grant, config, || Ok(()))
        .unwrap();
    for _ in 0..200 {
        std::thread::sleep(std::time::Duration::from_millis(15));
        let current = projects
            .dispatch("get_edit_context", &json!({}), grant, config, || Ok(()))
            .unwrap();
        if current["activeJobId"].is_null() {
            let replay = projects
                .dispatch("request_import_media", &input, grant, config, || Ok(()))
                .unwrap();
            assert_eq!(replay["status"], "succeeded");
            return current;
        }
    }
    panic!("import timeout");
}

#[test]
fn same_revision_two_writers() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut first = projects::Projects::default();
    let initial = first
        .dispatch(
            "create_project",
            &json!({"operationId":Uuid::new_v4(),"name":"original"}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let mut other = Session::new("test");
    let reference = other.page(&grant, &config, &json!({})).unwrap()["items"][0].clone();
    let second = other
        .projects
        .dispatch(
            "open_project",
            &json!({"projectId":reference["projectId"],"expectedRevision":reference["revision"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let dirty = import_and_wait(
        &mut other.projects,
        &grant,
        &config,
        &second["snapshotId"],
        &paths[..1],
    );
    let won = first
        .dispatch(
            "request_save_project",
            &json!({"snapshotId":initial["snapshotId"],"operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    assert_ne!(won["revision"], initial["revision"]);
    assert_eq!(
        other
            .projects
            .dispatch(
                "request_save_project",
                &json!({"snapshotId":dirty["snapshotId"],"operationId":Uuid::new_v4()}),
                &grant,
                &config,
                || Ok(())
            )
            .unwrap_err(),
        "snapshot_stale"
    );
    let conflict = other
        .projects
        .dispatch("get_edit_context", &json!({}), &grant, &config, || Ok(()))
        .unwrap();
    assert!(conflict["draftRef"].is_string());
    let copy = other
        .projects
        .dispatch(
            "save_draft_copy",
            &json!({"draftRef":conflict["draftRef"],"operationId":Uuid::new_v4(),"name":"copy"}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    assert_ne!(copy["projectId"], second["projectId"]);
    assert_eq!(
        fs::read_dir(root.0.join("projects"))
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().file_name() != "backups")
            .count(),
        2
    );
    assert_eq!(
        first
            .dispatch("get_edit_context", &json!({}), &grant, &config, || Ok(()))
            .unwrap()["durationFrames"],
        0
    );
    assert_eq!(
        other
            .projects
            .dispatch("get_edit_context", &json!({}), &grant, &config, || Ok(()))
            .unwrap()["durationFrames"],
        30
    );
}

#[test]
fn cancel_before_commit() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let mut call = |name, args: Value| {
        projects
            .dispatch(name, &args, &grant, &config, || Ok(()))
            .unwrap()
    };
    let created = call(
        "create_project",
        json!({"name":"cancel","operationId":Uuid::new_v4()}),
    );
    let snapshot = &created["snapshotId"];
    let start = call(
        "request_import_media",
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"filePaths":paths}),
    );
    let result = call(
        "cancel_job",
        json!({"snapshotId":snapshot,"jobId":start["jobId"]}),
    );
    assert_eq!(result["status"], "cancelled");
    assert_eq!(call("get_edit_context", json!({}))["saveState"], "saved");
    assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
}

#[test]
fn disconnect_after_commit() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let created = projects
        .dispatch(
            "create_project",
            &json!({"name":"disconnect","operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let current = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &created["snapshotId"],
        &paths[..1],
    );
    let op = Uuid::new_v4();
    let saved = projects
        .dispatch(
            "request_save_project",
            &json!({"snapshotId":current["snapshotId"],"operationId":op}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let after = projects
        .dispatch(
            "get_job",
            &json!({"snapshotId":saved["snapshotId"],"jobId":saved["jobId"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    assert_eq!(after, saved);
    import_and_wait(
        &mut projects,
        &grant,
        &config,
        &saved["snapshotId"],
        &paths[1..],
    );
    drop(projects);
    assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
    assert_eq!(fs::read_dir(root.0.join("media")).unwrap().count(), 1);
}

#[test]
fn operation_limit_reserves_last_save_and_keeps_queries() {
    let (root, _source, grant, paths) = import_case();
    assert!(
        serde_json::from_slice::<Grant>(&serde_json::to_vec(&grant).unwrap()).unwrap() == grant
    );
    let config = root.config();
    let mut projects = projects::Projects::default();
    let mut created = Value::Null;
    for index in 0..98 {
        created = projects
            .dispatch(
                "create_project",
                &json!({"operationId":Uuid::new_v4(),"name":format!("p{index}")}),
                &grant,
                &config,
                || Ok(()),
            )
            .unwrap();
    }
    let dirty = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &created["snapshotId"],
        &paths[..1],
    );
    let extra =
        json!({"operationId":Uuid::new_v4(),"snapshotId":dirty["snapshotId"],"filePaths":paths});
    assert_eq!(
        projects
            .dispatch("request_import_media", &extra, &grant, &config, || Ok(()))
            .unwrap_err(),
        "capacity_exceeded"
    );
    let op = Uuid::new_v4();
    let saved = projects
        .dispatch(
            "request_save_project",
            &json!({"operationId":op,"snapshotId":dirty["snapshotId"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    assert_eq!(
        projects
            .dispatch(
                "create_project",
                &json!({"operationId":Uuid::new_v4(),"name":"p101"}),
                &grant,
                &config,
                || Ok(())
            )
            .unwrap_err(),
        "capacity_exceeded"
    );
    assert_eq!(
        projects
            .dispatch(
                "get_operation",
                &json!({"operationId":op,"snapshotId":saved["snapshotId"]}),
                &grant,
                &config,
                || Ok(())
            )
            .unwrap(),
        saved
    );
}

#[test]
fn failed_save_retains_draft_and_original_media() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let created = projects
        .dispatch(
            "create_project",
            &json!({"name":"save","operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let first = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &created["snapshotId"],
        &paths[..1],
    );
    let saved = projects
        .dispatch(
            "request_save_project",
            &json!({"operationId":Uuid::new_v4(),"snapshotId":first["snapshotId"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let dirty = import_and_wait(&mut projects, &grant, &config, &saved["snapshotId"], &paths);
    let media = root.0.join("media");
    let op = Uuid::new_v4();
    let request = json!({"operationId":op,"snapshotId":dirty["snapshotId"]});
    let result = projects.dispatch(
        "request_save_project",
        &request,
        &grant,
        &config,
        move || {
            if fs::read_dir(&media).unwrap().count() > 1 {
                Err("permission_denied")
            } else {
                Ok(())
            }
        },
    );
    assert!(result.is_err());
    assert_eq!(fs::read_dir(root.0.join("media")).unwrap().count(), 1);
    let current = projects
        .dispatch("get_edit_context", &json!({}), &grant, &config, || Ok(()))
        .unwrap();
    assert_eq!(current["saveState"], "modified");
    assert_eq!(
        projects.dispatch(
            "get_operation",
            &json!({"operationId":op,"snapshotId":dirty["snapshotId"]}),
            &grant,
            &config,
            || Ok(())
        ),
        result
    );
    assert_eq!(
        projects.dispatch("request_save_project", &request, &grant, &config, || Ok(())),
        result
    );
}

pub(super) fn media_result(
    projects: &mut projects::Projects,
    grant: &Grant,
    config: &storage::StorageConfig,
    action: &str,
    args: Value,
) -> Value {
    let started = projects
        .dispatch(action, &args, grant, config, || Ok(()))
        .unwrap();
    let repeated = projects
        .dispatch(action, &args, grant, config, || Ok(()))
        .unwrap();
    assert_eq!(repeated["jobId"], started["jobId"]);
    let mut changed = args.clone();
    changed["snapshotId"] = json!(Uuid::new_v4());
    assert_eq!(
        projects
            .dispatch(action, &changed, grant, config, || Ok(()))
            .unwrap_err(),
        "invalid_input"
    );
    for _ in 0..1200 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let result = projects
            .dispatch(
                "get_job",
                &json!({"snapshotId":args["snapshotId"],"jobId":started["jobId"]}),
                grant,
                config,
                || Ok(()),
            )
            .unwrap();
        if result["status"] != "running" {
            assert_eq!(result["status"], "succeeded", "{action}: {result}");
            assert_eq!(
                result,
                projects
                    .dispatch(action, &args, grant, config, || Ok(()))
                    .unwrap()
            );
            return result;
        }
    }
    panic!("media timeout: {action}");
}

#[test]
fn staged_sources_reject_ambiguous_audio_and_prior_edits() {
    let (root, source, grant, _) = import_case();
    let config = root.config();
    let mut document = project::background::Document::blank("alice", "demo").unwrap();
    assert!(document.blank_for_montage());
    document.set_canvas(1080, 1920).unwrap();
    assert!(!document.blank_for_montage());
    let file = source.0.join("two.mp4");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=96x128:r=24:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:d=1",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "1:a",
            "-c:v",
            "libx264",
            "-c:a",
            "aac"
        ])
        .arg(&file)
        .status()
        .unwrap()
        .success());
    let batch = crate::local_media::import::background::Batch::prepare(
        &config,
        grant.source.as_ref().unwrap(),
        vec![file],
        Uuid::new_v4(),
        &access::bundled_tool("ffprobe").unwrap(),
        || Ok(()),
    )
    .unwrap();
    assert_eq!(batch.catalog().unwrap_err(), "invalid_input");
}

#[test]
fn montage_source_to_verified_movie() {
    let (root, source, mut grant, _) = import_case();
    grant.processing = true;
    grant.preview = true;
    grant.output = grant.source.clone();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let mut paths = Vec::new();
    for (name, frequency) in [("red", "440"), ("blue", "660"), ("green", "880")] {
        let path = source.0.join(format!("{name}.mp4"));
        assert!(std::process::Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                &format!("color=c={name}:s=144x256:r=24:d=9"),
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency={frequency}:duration=9"),
                "-c:v",
                "libx264",
                "-c:a",
                "aac"
            ])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        paths.push(path);
    }
    macro_rules! invoke {
        ($action:expr,$input:expr) => {
            projects.dispatch($action, &$input, &grant, &config, || Ok(()))
        };
    }
    let created = invoke!(
        "create_project",
        json!({"name":"混剪","operationId":Uuid::new_v4()})
    )
    .unwrap();
    let import = json!({"operationId":Uuid::new_v4(),"snapshotId":created["snapshotId"],"placement":"sources","filePaths":paths});
    invoke!("request_import_media", import).unwrap();
    let mut current = Value::Null;
    for _ in 0..300 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        current = invoke!("get_edit_context", json!({})).unwrap();
        if current["activeJobId"].is_null() {
            break;
        }
    }
    assert_eq!(
        invoke!("request_import_media", import).unwrap()["status"],
        "succeeded"
    );
    assert_eq!(current["timelineEmpty"], true);
    let snapshot = &current["snapshotId"];
    assert_eq!(
        invoke!(
            "request_save_project",
            json!({"snapshotId":snapshot,"operationId":Uuid::new_v4()})
        )
        .unwrap_err(),
        "not_ready"
    );
    let catalog = invoke!("list_sources", json!({"snapshotId":snapshot})).unwrap();
    let refs = &catalog["items"];
    grant.processing = false;
    assert!(projects.actions(&grant, &config).contains(&"list_sources"));
    assert!(!projects
        .actions(&grant, &config)
        .contains(&"inspect_source"));
    grant.processing = true;
    assert_eq!(catalog["total"], 3);
    assert_eq!(refs[0]["timing"]["rate"], "24/1");
    let scan = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"sourceId":refs[0]["sourceId"],"startFrame":0,"endFrame":120,"pictureFrame":0});
    assert_eq!(
        invoke!("inspect_source", scan).unwrap_err(),
        "script_not_granted"
    );
    grant.script = true;
    let report = media_result(&mut projects, &grant, &config, "inspect_source", scan);
    let evidence = invoke!(
        "read_evidence",
        json!({"snapshotId":snapshot,"reportId":report["reportId"],"offset":1})
    )
    .unwrap();
    assert!(evidence["items"][0]["jpeg"]
        .as_str()
        .unwrap()
        .starts_with("/9j/"));
    let packet = protocol::Bridge::completion(json!(1), protocol::tool_result(Ok(evidence)));
    assert!(serde_json::to_vec(&packet).unwrap().len() < protocol::MAX_BYTES);
    let mut plan = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"canvas":"9:16","fit":"contain","maxFrames":5400,"shots":[
        {"sourceId":refs[2]["sourceId"],"fps":24,"start":12,"end":84},
        {"sourceId":refs[0]["sourceId"],"fps":24,"start":12,"end":108,"overlap":6},
        {"sourceId":refs[1]["sourceId"],"fps":24,"start":24,"end":84,"audioShift":-4},
        {"sourceId":refs[0]["sourceId"],"fps":24,"start":120,"end":204,"audioShift":5,"fadeOut":4}
    ]});
    let mut invalid = plan.clone();
    invalid["shots"][0]["end"] = json!(1000);
    assert!(invoke!("preview_montage", invalid).is_err());
    let mut invalid = plan.clone();
    invalid["shots"][2]["audioShift"] = json!(-40);
    assert!(invoke!("preview_montage", invalid).is_err());
    invalid = plan.clone();
    invalid["maxFrames"] = json!(383);
    assert!(invoke!("preview_montage", invalid).is_err());
    let old = invoke!("preview_montage", plan).unwrap();
    plan["operationId"] = json!(Uuid::new_v4());
    let proposal = invoke!("preview_montage", plan).unwrap();
    assert_eq!(proposal["frames"], 384);
    assert_eq!(invoke!("preview_montage", plan).unwrap(), proposal);
    assert!(invoke!(
        "read_montage",
        json!({"snapshotId":snapshot,"candidateId":old["candidateId"]})
    )
    .is_err());
    let candidate = &proposal["candidateId"];
    let info = json!({"snapshotId":snapshot,"candidateId":candidate});
    let mapping = invoke!("read_montage", info).unwrap();
    assert_eq!(mapping["items"][1]["startFrame"], 84);
    assert_eq!(mapping["items"][2]["audioStart"], 200);
    assert_eq!(mapping["items"][2]["audioEnd"], 284);
    assert_eq!(
        invoke!("get_edit_context", json!({})).unwrap()["timelineEmpty"],
        true
    );
    let rendered = media_result(
        &mut projects,
        &grant,
        &config,
        "render_preview",
        json!({"snapshotId":snapshot,"candidateId":candidate,"operationId":Uuid::new_v4()}),
    );
    let preview = &rendered["previewId"];
    let local_file = &rendered["localFile"];
    assert_eq!(local_file["mimeType"], "video/mp4");
    assert!(local_file["path"]
        .as_str()
        .is_some_and(|path| path.starts_with('/')));
    assert!(local_file["bytes"].as_u64().unwrap() > 0);
    assert_eq!(local_file["expiresInSeconds"], 7200);
    assert_eq!(
        invoke!("review_edit", info).unwrap()["canRequestApply"],
        false
    );
    let mut offset = json!(0);
    while !offset.is_null() {
        let page=invoke!("read_preview",json!({"snapshotId":snapshot,"candidateId":candidate,"previewId":preview,"offset":offset})).unwrap();
        offset = page["nextOffset"].clone();
    }
    let review = media_result(
        &mut projects,
        &grant,
        &config,
        "review_montage",
        json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"candidateId":candidate,"previewId":preview}),
    );
    let report = invoke!(
        "read_evidence",
        json!({"snapshotId":snapshot,"reportId":review["reportId"]})
    )
    .unwrap();
    assert_eq!(report["items"][0]["videoFrames"], 384);
    assert_eq!(report["items"][1]["section"], "opening");
    assert_eq!(report["items"][2]["at"], 84);
    assert_eq!(
        invoke!("review_edit", info).unwrap()["canRequestApply"],
        true
    );
    let wrong_preview = json!({"snapshotId":snapshot,"candidateId":candidate,"previewId":Uuid::new_v4(),"operationId":Uuid::new_v4(),"userConfirmed":true});
    assert!(invoke!("request_apply_edits", wrong_preview).is_err());
    let mut apply = json!({"snapshotId":snapshot,"candidateId":candidate,"previewId":preview,"operationId":Uuid::new_v4(),"userConfirmed":false});
    assert!(invoke!("request_apply_edits", apply).is_err());
    apply["userConfirmed"] = json!(true);
    let applied = invoke!("request_apply_edits", apply).unwrap();
    let saved = invoke!(
        "request_save_project",
        json!({"snapshotId":applied["snapshotId"],"operationId":Uuid::new_v4()})
    )
    .unwrap();
    let snapshot = &saved["snapshotId"];
    let target = source.0.join("output.mp4");
    let exported = media_result(
        &mut projects,
        &grant,
        &config,
        "request_export",
        json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"outputPath":target}),
    );
    let verify = media_result(
        &mut projects,
        &grant,
        &config,
        "verify_export",
        json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"outputId":exported["outputId"]}),
    );
    assert_eq!(verify["frames"], 384);
    assert_eq!(verify["fullDecode"], true);
    let colors = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&target)
        .args([
            "-an",
            "-vf",
            "scale=1:1",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(colors.status.success());
    let pixels = colors.stdout.chunks_exact(3).collect::<Vec<_>>();
    assert_eq!(pixels.len(), 384);
    assert!(
        pixels[20][1] > 95 && pixels[120][0] > 180 && pixels[230][2] > 180 && pixels[320][0] > 180
    );
    assert!(pixels[84][0] < pixels[87][0] && pixels[87][0] < pixels[89][0]);
    let audio = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&target)
        .args(["-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"])
        .output()
        .unwrap();
    let samples = audio
        .stdout
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect::<Vec<_>>();
    let hz = |frame: usize| {
        samples[frame * 1600..(frame + 2) * 1600]
            .windows(2)
            .filter(|pair| pair[0] < 0 && pair[1] >= 0)
            .count()
            * 15
    };
    for (frame, expected) in [(194, 440usize), (201, 660), (280, 660), (286, 440)] {
        assert!(
            hz(frame).abs_diff(expected) < 40,
            "frame {frame} measured {}",
            hz(frame)
        );
    }
    let checked = media_result(
        &mut projects,
        &grant,
        &config,
        "review_montage",
        json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"outputId":exported["outputId"]}),
    );
    assert_eq!(checked["targetId"], exported["outputId"]);
    let opened = invoke!(
        "open_project",
        json!({"projectId":saved["projectId"],"expectedRevision":saved["revision"]})
    )
    .unwrap();
    assert_eq!(
        invoke!("read_timeline", json!({"snapshotId":opened["snapshotId"]})).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        8
    );
    assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
}

#[test]
fn preview_confirm_save_export_and_verify() {
    let (root, source, mut grant, _) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let file = source.0.join("voice.mp4");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=96x128:r=30:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:v",
            "libx264",
            "-c:a",
            "aac"
        ])
        .arg(&file)
        .status()
        .unwrap()
        .success());
    let first = projects
        .dispatch(
            "create_project",
            &json!({"name":"media","operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let imported = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &first["snapshotId"],
        &[file],
    );
    let saved = projects
        .dispatch(
            "request_save_project",
            &json!({"snapshotId":imported["snapshotId"],"operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let snapshot = &saved["snapshotId"];
    let style = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"style":{"fontSize":42}});
    assert!(projects
        .dispatch("preview_caption_style", &style, &grant, &config, || Ok(()))
        .is_err());
    grant.processing = true;
    assert!(projects
        .dispatch(
            "read_script",
            &json!({"snapshotId":snapshot}),
            &grant,
            &config,
            || Ok(())
        )
        .is_err());
    let proposal = media_result(
        &mut projects,
        &grant,
        &config,
        "preview_caption_style",
        style,
    );
    let candidate = &proposal["candidateId"];
    let review = json!({"snapshotId":snapshot,"candidateId":candidate});
    assert_eq!(
        projects
            .dispatch("review_edit", &review, &grant, &config, || Ok(()))
            .unwrap()["canRequestApply"],
        false
    );
    let render =
        json!({"snapshotId":snapshot,"candidateId":candidate,"operationId":Uuid::new_v4()});
    assert!(projects
        .dispatch("render_preview", &render, &grant, &config, || Ok(()))
        .is_err());
    grant.preview = true;
    let preview = media_result(&mut projects, &grant, &config, "render_preview", render);
    let reviewed_digest = crate::media_sha256(std::path::Path::new(
        preview["localFile"]["path"].as_str().unwrap(),
    ))
    .unwrap();
    let chunk=projects.dispatch("read_preview",&json!({"snapshotId":snapshot,"candidateId":candidate,"previewId":preview["previewId"],"offset":0}),&grant,&config,||Ok(())).unwrap();
    assert!(chunk["bytes"].as_u64().unwrap() > 0);
    let mut apply = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"candidateId":candidate,"previewId":preview["previewId"],"userConfirmed":true});
    assert!(projects
        .dispatch("request_apply_edits", &apply, &grant, &config, || Ok(()))
        .is_err());
    assert_eq!(
        projects
            .dispatch("review_edit", &review, &grant, &config, || Ok(()))
            .unwrap()["canRequestApply"],
        true
    );
    apply["userConfirmed"] = json!(false);
    assert!(projects
        .dispatch("request_apply_edits", &apply, &grant, &config, || Ok(()))
        .is_err());
    apply["userConfirmed"] = json!(true);
    let applied = projects
        .dispatch("request_apply_edits", &apply, &grant, &config, || Ok(()))
        .unwrap();
    assert!(projects
        .dispatch("review_edit", &review, &grant, &config, || Ok(()))
        .is_err());
    let destination = Workspace::new();
    grant.output = Some(
        crate::local_media::grant::PinnedObject::pin(&destination.0, true)
            .unwrap()
            .identity()
            .clone(),
    );
    let path = destination.0.join("export.mp4");
    let mut export =
        json!({"snapshotId":applied["snapshotId"],"operationId":Uuid::new_v4(),"outputPath":path});
    assert!(projects
        .dispatch("request_export", &export, &grant, &config, || Ok(()))
        .is_err());
    let final_save = projects
        .dispatch(
            "request_save_project",
            &json!({"snapshotId":applied["snapshotId"],"operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    export["snapshotId"] = final_save["snapshotId"].clone();
    let result = media_result(
        &mut projects,
        &grant,
        &config,
        "request_export",
        export.clone(),
    );
    assert!(path.is_file());
    assert_eq!(result["reusedPreview"], true);
    assert_eq!(crate::media_sha256(&path).unwrap(), reviewed_digest);
    export["operationId"] = json!(Uuid::new_v4());
    assert_eq!(
        projects
            .dispatch("request_export", &export, &grant, &config, || Ok(()))
            .unwrap_err(),
        "output_exists"
    );
    let mut verify = json!({"snapshotId":final_save["snapshotId"],"operationId":Uuid::new_v4(),"outputId":result["outputId"]});
    let proof = media_result(
        &mut projects,
        &grant,
        &config,
        "verify_export",
        verify.clone(),
    );
    assert_eq!(proof["fullDecode"], true);
    assert_eq!(proof["frames"], 30);
    assert!(proof["audioSamples"].as_u64().unwrap() > 0);
    fs::write(path, b"replaced").unwrap();
    verify["operationId"] = json!(Uuid::new_v4());
    assert_eq!(
        projects
            .dispatch("verify_export", &verify, &grant, &config, || Ok(()))
            .unwrap_err(),
        "verification_failed"
    );
    drop(projects);
    assert_eq!(fs::read_dir(root.0.join("cache")).unwrap().count(), 0);
}

#[test]
fn handoff_requires_explicit_request() {
    let root = Workspace::new();
    root.save("目标", "alice", Some(true), 1);
    let config = root.config();
    let mut session = Session::new("isolated");
    let mut grant = Grant::new("alice", &config);
    grant.edit = true;
    let listed = session.page(&grant, &config, &json!({})).unwrap()["items"][0].clone();
    let args = json!({"projectId":listed["projectId"],"expectedRevision":listed["revision"],"operationId":Uuid::new_v4()});
    assert!(!session
        .projects
        .actions(&grant, &config)
        .contains(&"open_in_desktop"));
    assert_eq!(
        session
            .projects
            .handoff(&args, &grant, &config, |_| panic!())
            .unwrap_err(),
        "desktop_not_granted"
    );
    grant.desktop = true;
    let mut invalid = args.clone();
    invalid["expectedRevision"] = json!(Uuid::new_v4());
    assert_eq!(
        session
            .projects
            .handoff(&invalid, &grant, &config, |_| panic!())
            .unwrap_err(),
        "snapshot_stale"
    );
    let response = session
        .projects
        .handoff(&args, &grant, &config, |request| {
            assert_eq!(request.revision.len(), 64);
            assert_eq!(request.generation, grant.generation);
            Ok(())
        })
        .unwrap();
    assert_eq!(response["status"], "succeeded");
    assert_eq!(
        session
            .projects
            .handoff(&args, &grant, &config, |_| panic!())
            .unwrap(),
        response
    );
    assert_eq!(
        session
            .projects
            .handoff(&invalid, &grant, &config, |_| panic!())
            .unwrap_err(),
        "invalid_input"
    );
    let mut lost = args.clone();
    lost["operationId"] = json!(Uuid::new_v4());
    assert_eq!(
        session
            .projects
            .handoff(&lost, &grant, &config, |_| Err("operation_unconfirmed"))
            .unwrap_err(),
        "operation_unconfirmed"
    );
    assert_eq!(
        session
            .projects
            .handoff(&lost, &grant, &config, |_| panic!())
            .unwrap_err(),
        "operation_unconfirmed"
    );
    let reference = listed["projectId"].as_str().unwrap();
    assert!(!response.to_string().contains("目标"));
    assert_eq!(response["projectId"], reference);
}

#[test]
fn open_saved_revision_only() {
    let root = Workspace::new();
    root.save("kept", "alice", Some(true), 1);
    let config = root.config();
    let mut session = Session::new("test");
    let mut grant = Grant::new("alice", &config);
    let reference = session.page(&grant, &config, &json!({})).unwrap()["items"][0].clone();
    let request =
        json!({"projectId":reference["projectId"],"expectedRevision":reference["revision"]});
    assert!(session
        .projects
        .dispatch("open_project", &request, &grant, &config, || Ok(()))
        .is_err());
    grant.edit = true;
    let mut foreign = projects::Projects::default();
    assert!(foreign
        .dispatch("open_project", &request, &grant, &config, || Ok(()))
        .is_err());
    assert!(session
        .projects
        .dispatch("open_project", &request, &grant, &config, || Ok(()))
        .is_ok());
    let file = fs::read_dir(root.0.join("projects"))
        .unwrap()
        .find(|entry| entry.as_ref().unwrap().file_name() != "backups")
        .unwrap()
        .unwrap()
        .path();
    let mut changed: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    changed["updated_at"] = json!(2);
    fs::write(file, changed.to_string()).unwrap();
    assert_eq!(
        session
            .projects
            .dispatch("open_project", &request, &grant, &config, || Ok(()))
            .unwrap_err(),
        "snapshot_stale"
    );
}

#[test]
fn lost_create_reply() {
    let root = Workspace::new();
    let config = root.config();
    let mut grant = Grant::new("alice", &config);
    grant.edit = true;
    let mut session = Session::new("test");
    let request = json!({"name":"采访","operationId":Uuid::new_v4()});
    let mut call = |name, args: &Value| {
        session
            .projects
            .dispatch(name, args, &grant, &config, || Ok(()))
    };
    let first = call("create_project", &request).unwrap();
    assert_eq!(first, call("create_project", &request).unwrap());
    assert_eq!(
        first,
        call(
            "get_project_operation",
            &json!({"operationId":request["operationId"]})
        )
        .unwrap()
    );
    assert!(call(
        "create_project",
        &json!({"name":"changed","operationId":request["operationId"]})
    )
    .is_err());
    assert_eq!(
        fs::read_dir(root.0.join("projects"))
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().file_name() != "backups")
            .count(),
        1
    );
}

#[test]
fn catalog_is_two_account_scoped() {
    let root = Workspace::new();
    root.save("old", "alice", None, 1);
    root.save("template", "alice", Some(false), 2);
    root.save("new", "bob", Some(true), 4);
    root.save("new", "alice", Some(true), 3);
    let mut session = Session::new("test");
    let grant = Grant::new("alice", &root.config());
    let page = session.page(&grant, &root.config(), &json!({})).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    assert_eq!(page["items"][0]["name"], "new");
    assert_eq!(page["items"][1]["name"], "old");
    assert_eq!(page["partial"], false);
    assert!(!page.to_string().contains("private"));
    assert!(!page.to_string().contains(root.0.to_str().unwrap()));
    for args in [
        json!({"path":"/"}),
        json!({"limit":21}),
        json!({"limit":0}),
        json!({"cursor":null}),
    ] {
        assert!(session.page(&grant, &root.config(), &args).is_err());
    }
}

#[test]
fn empty_partial_and_unavailable_are_distinct() {
    let root = Workspace::new();
    let mut session = Session::new("test");
    let config = root.config();
    let grant = Grant::new("alice", &config);
    let empty = session.page(&grant, &config, &json!({})).unwrap();
    assert_eq!(empty, json!({"items":[],"nextCursor":null,"partial":false}));
    fs::write(
        root.0
            .join("projects")
            .join(format!("{}.json", Uuid::new_v4())),
        b"incomplete",
    )
    .unwrap();
    let partial = session.page(&grant, &config, &json!({})).unwrap();
    assert_eq!(partial["partial"], true);
    fs::remove_file(root.0.join(".likeai-workspace.json")).unwrap();
    assert_eq!(
        session.page(&grant, &config, &json!({})).unwrap_err(),
        "workspace_unavailable"
    );
}

#[test]
fn revoked_grant_stops_paging() {
    let root = Workspace::new();
    root.save("one", "alice", Some(true), 1);
    root.save("two", "alice", Some(true), 2);
    let mut session = Session::new("test");
    let config = root.config();
    let grant = Grant::new("alice", &config);
    let first = session.page(&grant, &config, &json!({"limit":1})).unwrap();
    let next = json!({"cursor":first["nextCursor"]});
    assert!(Session::new("test").page(&grant, &config, &next).is_err());
    assert_eq!(
        session.page(&grant, &config, &next).unwrap()["items"][0]["name"],
        "one"
    );
    let first = session.page(&grant, &config, &json!({"limit":1})).unwrap();
    let next = json!({"cursor":first["nextCursor"]});
    let replacement = Grant::new("alice", &config);
    assert!(session.page(&replacement, &config, &next).is_err());
    let first = session.page(&grant, &config, &json!({"limit":1})).unwrap();
    root.save("three", "alice", Some(true), 3);
    assert_eq!(
        session
            .page(&grant, &config, &json!({"cursor":first["nextCursor"]}))
            .unwrap_err(),
        "snapshot_stale"
    );
}

#[test]
fn saved_grant_survives_new_process_and_does_not_follow_other_accounts() {
    let root = Workspace::new();
    let other = Workspace::new();
    let config = root.config();
    let first = Grant::new("alice", &config);
    let restored: Grant = serde_json::from_slice(&serde_json::to_vec(&first).unwrap()).unwrap();
    assert!(restored.matches("alice", &config));
    assert!(!restored.matches("bob", &config));
    assert!(!restored.matches("alice", &other.config()));
    let mut session = Session::new("test");
    session.bind(&first, "get_connection_status").unwrap();
    session.bind(&restored, "get_capabilities").unwrap();
    let replacement = Grant::new("alice", &config);
    assert!(session.bind(&replacement, "list_projects").is_err());
    Session::new("test")
        .bind(&replacement, "get_connection_status")
        .unwrap();
}

#[test]
fn cold_start_never_prompts() {
    let mut session = Session::new("test");
    let (status, _) = session.call("get_connection_status", &json!({}));
    assert_eq!(status["structuredContent"]["reason"], "untrusted_host");
    assert_eq!(session.call("list_projects", &json!({})).0["isError"], true);
}

#[test]
fn directory_disclosure_requires_current_identity_and_scope() {
    use crate::local_media::grant::PinnedObject;
    let workspace = Workspace::new();
    let config = workspace.config();
    let source = Workspace::new();
    let output = Workspace::new();
    let mut grant = Grant::new("alice", &config);
    grant.edit = true;
    grant.processing = true;
    grant.set_source(Some(&PinnedObject::pin(&source.0, true).unwrap()));
    grant.set_output(Some(&PinnedObject::pin(&output.0, true).unwrap()));
    let raw = serde_json::to_vec(&grant).unwrap();
    let restored: Grant = serde_json::from_slice(&raw).unwrap();
    assert_eq!(
        restored.directories(),
        json!({
            "source":{"status":"available","path":source.0},
            "output":{"status":"available","path":output.0}
        })
    );
    let mut previous = Grant::new("alice", &config);
    previous.edit = true;
    previous.processing = true;
    previous.output = grant.output.clone();
    previous.source = grant.source.clone();
    let legacy: Grant = serde_json::from_slice(&serde_json::to_vec(&previous).unwrap()).unwrap();
    assert_eq!(
        legacy.directories(),
        json!({"source":{"status":"legacy"},"output":{"status":"legacy"}})
    );
    assert!(media::output_folder(&output.0.join("new.mp4"), &legacy, &config).is_ok());
    assert_eq!(
        media::output_folder(&source.0.join("new.mp4"), &grant, &config).unwrap_err(),
        "output_directory_mismatch"
    );
    assert_eq!(
        media::output_folder(&output.0.join("projects/new.mp4"), &grant, &config).unwrap_err(),
        "output_directory_mismatch"
    );
    assert_eq!(
        media::output_folder(&workspace.0.join("new.mp4"), &grant, &config).unwrap_err(),
        "output_in_workspace"
    );
    assert_eq!(
        media::output_folder(&output.0.join("missing/new.mp4"), &grant, &config).unwrap_err(),
        "output_unavailable"
    );
    fs::rename(&source.0, output.0.join("moved")).unwrap();
    fs::create_dir(&source.0).unwrap();
    assert_eq!(
        grant.directories()["source"],
        json!({"status":"unavailable"})
    );
    grant.set_source(None);
    grant.set_output(None);
    assert_eq!(
        grant.directories(),
        json!({"source":{"status":"not_granted"},"output":{"status":"not_granted"}})
    );
    assert!(!serde_json::to_string(&grant)
        .unwrap()
        .contains(output.0.to_str().unwrap()));
    assert_eq!(
        media::output_folder(&output.0.join("new.mp4"), &grant, &config).unwrap_err(),
        "output_not_granted"
    );
}

#[test]
fn access_denials_keep_code_and_add_actionable_reason() {
    for reason in [
        "source_not_granted",
        "output_not_granted",
        "output_in_workspace",
        "output_directory_mismatch",
        "output_unavailable",
        "output_directory_changed",
        "processing_not_granted",
        "edit_not_granted",
        "script_not_granted",
        "preview_not_granted",
        "desktop_not_granted",
    ] {
        let result = protocol::tool_result(Err(reason));
        let detail: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(detail["code"], "permission_denied");
        assert_eq!(detail["reason"], reason);
        assert_eq!(detail["retryable"], false);
        assert!(detail["message"].as_str().unwrap().len() > 12);
    }
}

#[test]
fn status_rebinds_same_scope_after_settings_change() {
    let root = Workspace::new();
    let config = root.config();
    let mut first = Grant::new("alice", &config);
    first.edit = true;
    let mut session = Session::new("test");
    assert!(!session.bind(&first, "get_connection_status").unwrap());
    let create = json!({"operationId":Uuid::new_v4(), "name":"原工程"});
    let created = session
        .projects
        .dispatch("create_project", &create, &first, &config, || Ok(()))
        .unwrap();
    root.save("另一工程", "alice", Some(true), 10);
    let page = session.page(&first, &config, &json!({"limit":1})).unwrap();
    assert!(page["nextCursor"].is_string());
    let old = json!({"projectId":created["projectId"],"expectedRevision":created["revision"]});
    assert!(!session.bind(&first, "get_connection_status").unwrap());
    let context = session
        .projects
        .dispatch("get_edit_context", &json!({}), &first, &config, || Ok(()))
        .unwrap();
    assert_eq!(context["snapshotId"], created["snapshotId"]);

    let mut updated = first.clone();
    updated.generation = Uuid::new_v4();
    updated.script = true;
    updated.preview = true;
    updated.processing = true;
    for name in [
        "create_project",
        "get_capabilities",
        "list_projects",
        "request_export",
        "open_in_desktop",
    ] {
        assert_eq!(session.bind(&updated, name), Err("grant_changed"));
    }
    assert!(session.bind(&updated, "get_connection_status").unwrap());
    assert!(!session.bind(&updated, "get_connection_status").unwrap());
    assert!(session.cursor.is_none());
    assert!(!session
        .projects
        .actions(&updated, &config)
        .contains(&"get_edit_context"));
    for (name, args) in [
        ("open_project", old),
        ("read_timeline", json!({"snapshotId":created["snapshotId"]})),
        (
            "get_project_operation",
            json!({"operationId":create["operationId"]}),
        ),
        ("create_project", create),
    ] {
        assert_eq!(
            session
                .projects
                .dispatch(name, &args, &updated, &config, || Ok(())),
            Err("snapshot_stale")
        );
    }
    let list = session.page(&updated, &config, &json!({})).unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    let fresh = &list["items"][0];
    let open = json!({"projectId":fresh["projectId"],"expectedRevision":fresh["revision"]});
    session
        .projects
        .dispatch("open_project", &open, &updated, &config, || Ok(()))
        .unwrap();
    assert!(session
        .projects
        .actions(&updated, &config)
        .contains(&"read_script"));
    let downgraded = Grant::new("alice", &config);
    assert!(session.bind(&downgraded, "get_connection_status").unwrap());
    assert_eq!(
        session.projects.actions(&downgraded, &config),
        vec!["list_projects"]
    );
}

#[test]
fn refresh_does_not_follow_another_account_or_workspace() {
    let root = Workspace::new();
    let other = Workspace::new();
    let mut session = Session::new("test");
    let current = Grant::new("alice", &root.config());
    session.bind(&current, "get_connection_status").unwrap();
    for foreign in [
        Grant::new("bob", &root.config()),
        Grant::new("alice", &other.config()),
    ] {
        assert_eq!(
            session.bind(&foreign, "get_connection_status"),
            Err("session_scope_changed")
        );
        assert_eq!(
            session.bind(&foreign, "get_capabilities"),
            Err("session_scope_changed")
        );
    }
    let mut inconsistent = current.clone();
    inconsistent.edit = true;
    assert_eq!(
        session.bind(&inconsistent, "get_connection_status"),
        Err("grant_changed")
    );
}

#[test]
fn renewed_grant_releases_staged_media_and_rejects_old_snapshot() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut session = Session::new("test");
    session.bind(&grant, "get_connection_status").unwrap();
    let created = session
        .projects
        .dispatch(
            "create_project",
            &json!({"name":"测试","operationId":Uuid::new_v4()}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let staged = import_and_wait(
        &mut session.projects,
        &grant,
        &config,
        &created["snapshotId"],
        &paths[..1],
    );
    assert_eq!(staged["saveState"], "modified");
    let mut replacement = grant.clone();
    replacement.generation = Uuid::new_v4();
    replacement.set_source(None);
    assert!(session.bind(&replacement, "get_connection_status").unwrap());
    assert_eq!(fs::read_dir(root.0.join("staging")).unwrap().count(), 0);
    assert_eq!(
        session.projects.dispatch(
            "request_save_project",
            &json!({"snapshotId":staged["snapshotId"],"operationId":Uuid::new_v4()}),
            &replacement,
            &config,
            || Ok(())
        ),
        Err("snapshot_stale")
    );
}
