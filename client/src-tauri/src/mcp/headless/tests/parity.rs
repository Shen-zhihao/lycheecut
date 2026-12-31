//! 走真实工程调度、素材暂存和媒体工作进程。所有输入均在本次测试的临时工作区内生成。
use super::*;

fn invoke(
    projects: &mut projects::Projects,
    config: &storage::StorageConfig,
    grant: &Grant,
    name: &str,
    args: Value,
) -> Result<Value, &'static str> {
    projects.dispatch(name, &args, grant, config, || Ok(()))
}

fn wait_idle(
    projects: &mut projects::Projects,
    config: &storage::StorageConfig,
    grant: &Grant,
) -> Value {
    for _ in 0..300 {
        projects.refresh(config, grant, &|| Ok(())).unwrap();
        let context = invoke(projects, config, grant, "get_edit_context", json!({})).unwrap();
        if context["activeJobId"].is_null() {
            return context;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    panic!("import timeout")
}

#[test]
fn story_finish_uses_real_worker_and_keeps_shots_out_of_receipts_and_review() {
    let (root, source, mut grant, _) = import_case();
    let config = root.config();
    let path = source.0.join("private-video.mp4");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=30:duration=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
        ])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let mut projects = projects::Projects::default();
    let created = invoke(
        &mut projects,
        &config,
        &grant,
        "create_project",
        json!({"name":"finish","operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let imported = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &created["snapshotId"],
        &[path],
    );
    let saved = invoke(
        &mut projects,
        &config,
        &grant,
        "request_save_project",
        json!({"snapshotId":imported["snapshotId"],"operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let snapshot = &saved["snapshotId"];
    let name = "preview_story_edit";
    let request = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"mode":"finish","title":"本地片头","audio":"speech"});
    grant.processing = true;
    grant.script = true;
    grant.preview = true;
    for missing in ["edit", "processing", "script", "preview"] {
        let mut limited = grant.clone();
        let expected = match missing {
            "edit" => {
                limited.edit = false;
                "edit_not_granted"
            }
            "processing" => {
                limited.processing = false;
                "processing_not_granted"
            }
            "script" => {
                limited.script = false;
                "script_not_granted"
            }
            _ => {
                limited.preview = false;
                "preview_not_granted"
            }
        };
        assert!(!projects.actions(&limited, &config).contains(&name));
        assert_eq!(
            invoke(&mut projects, &config, &limited, name, request.clone()),
            Err(expected)
        );
    }
    assert!(projects.actions(&grant, &config).contains(&name));
    let workflows = invoke(
        &mut projects,
        &config,
        &grant,
        "list_edit_workflows",
        json!({"snapshotId":snapshot}),
    )
    .unwrap();
    assert!(workflows["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|card| card["actions"] == json!([name])));
    let mut invalid = request.clone();
    invalid["indexJobId"] = json!(Uuid::new_v4());
    assert_eq!(
        invoke(&mut projects, &config, &grant, name, invalid),
        Err("invalid_input")
    );
    let task = media_result(&mut projects, &grant, &config, name, request.clone());
    assert_eq!(task["name"], name);
    assert_eq!(task["frames"], 30);
    assert_eq!(task["sourceFrames"], 30);
    assert_eq!(task["cuts"], json!([]));
    let details = json!({"snapshotId":snapshot,"candidateId":task["candidateId"]});
    let summary = invoke(
        &mut projects,
        &config,
        &grant,
        "get_candidate_summary",
        details.clone(),
    )
    .unwrap();
    assert_eq!(summary["changeCount"], task["changes"]);
    assert_eq!(summary["affectedTracks"], json!(["V1", "主输出", "图文"]));
    assert!(summary.get("shots").is_none());
    assert_eq!(summary["status"], "previewing");
    let review = invoke(
        &mut projects,
        &config,
        &grant,
        "review_edit",
        details.clone(),
    )
    .unwrap();
    assert_eq!(review["canRequestApply"], false);
    assert!(review.get("shots").is_none() && task.get("shots").is_none());
    for response in [task, summary, review] {
        for private in ["本地片头", "private-video", "asset_", "sha256", "/private/"] {
            assert!(!response.to_string().contains(private));
        }
    }
    grant.script = false;
    assert_eq!(
        invoke(&mut projects, &config, &grant, name, request),
        Err("script_not_granted")
    );
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_candidate_summary",
            details.clone()
        ),
        Err("script_not_granted")
    );
    grant.script = true;
    grant.preview = false;
    assert_eq!(
        invoke(&mut projects, &config, &grant, "review_edit", details),
        Err("preview_not_granted")
    );
}

#[test]
fn project_action_replay_is_scoped_and_copy_does_not_switch_projects() {
    let root = Workspace::new();
    let config = root.config();
    let mut grant = Grant::new("alice", &config);
    let mut projects = projects::Projects::default();
    let create = json!({"name":"current","action":"create","operationId":Uuid::new_v4()});
    let receipt = json!({"operationId":create["operationId"]});
    let action = "request_project_action";
    assert!(!projects.actions(&grant, &config).contains(&action));
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, create.clone()),
        Err("edit_not_granted")
    );
    grant.edit = true;
    assert!(projects.actions(&grant, &config).contains(&action));
    let mut invalid = create.clone();
    invalid["expectedRevision"] = json!(Uuid::new_v4());
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, invalid),
        Err("invalid_input")
    );
    let original = invoke(&mut projects, &config, &grant, action, create.clone()).unwrap();
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, create.clone()).unwrap(),
        original
    );
    let mut changed = create.clone();
    changed["name"] = json!("other");
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, changed),
        Err("invalid_input")
    );
    let saved=invoke(&mut projects,&config,&grant,action,json!({"operationId":Uuid::new_v4(),"action":"save_copy","snapshotId":original["snapshotId"],"name":"copy"})).unwrap();
    assert_ne!(saved["projectId"], original["projectId"]);
    assert_eq!(saved["snapshotId"], original["snapshotId"]);
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_edit_context",
            json!({})
        )
        .unwrap()["projectId"],
        original["projectId"]
    );
    let mut open = json!({"operationId":Uuid::new_v4(),"action":"open","projectId":saved["projectId"],"expectedRevision":original["revision"]});
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, open.clone()),
        Err("snapshot_stale")
    );
    open["expectedRevision"] = saved["revision"].clone();
    let opened = invoke(&mut projects, &config, &grant, action, open.clone()).unwrap();
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, open).unwrap(),
        opened
    );
    assert_eq!(opened["projectId"], saved["projectId"]);
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_project_operation",
            receipt.clone()
        )
        .unwrap(),
        original
    );
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_operation_receipt",
            receipt.clone()
        )
        .unwrap(),
        json!({"name":action,"operationId":create["operationId"],"status":"succeeded","historical":false})
    );
    assert_eq!(
        invoke(
            &mut projects::Projects::default(),
            &config,
            &grant,
            "get_operation_receipt",
            receipt.clone()
        ),
        Err("snapshot_stale")
    );
    projects.invalidate_grant();
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_operation_receipt",
            receipt
        ),
        Err("snapshot_stale")
    );
    assert_eq!(
        invoke(&mut projects, &config, &grant, action, create),
        Err("snapshot_stale")
    );
    assert_eq!(
        fs::read_dir(root.0.join("projects"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|file| file.path().extension().is_some_and(|v| v == "json"))
            .count(),
        2
    );
}

#[test]
fn library_import_can_cancel_save_copy_and_reopen_without_inserting_clips() {
    let (root, _source, grant, paths) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let start = invoke(
        &mut projects,
        &config,
        &grant,
        "create_project",
        json!({"operationId":Uuid::new_v4(),"name":"original"}),
    )
    .unwrap();
    let import = "request_local_media_import";
    let mut args = json!({"operationId":Uuid::new_v4(),"snapshotId":start["snapshotId"],"filePaths":[paths[0],paths[2]]});
    let mut no_source = grant.clone();
    no_source.source = None;
    assert!(!projects.actions(&no_source, &config).contains(&import));
    assert_eq!(
        invoke(&mut projects, &config, &no_source, import, args.clone()),
        Err("source_not_granted")
    );
    let job = invoke(&mut projects, &config, &grant, import, args.clone()).unwrap();
    let cancelled = invoke(
        &mut projects,
        &config,
        &grant,
        "cancel_job",
        json!({"snapshotId":start["snapshotId"],"jobId":job["jobId"]}),
    )
    .unwrap();
    assert_eq!(cancelled["name"], import);
    assert_eq!(cancelled["status"], "cancelled");
    assert_eq!(
        invoke(&mut projects, &config, &grant, import, args.clone()).unwrap(),
        cancelled
    );
    args["operationId"] = json!(Uuid::new_v4());
    let import_job = invoke(&mut projects, &config, &grant, import, args.clone()).unwrap();
    let original_request = args.clone();
    let current = wait_idle(&mut projects, &config, &grant);
    let snapshot = &current["snapshotId"];
    assert_eq!(current["saveState"], "modified");
    assert_eq!(current["timelineEmpty"], true);
    let result = invoke(&mut projects, &config, &grant, import, args).unwrap();
    assert_eq!(result["jobId"], import_job["jobId"]);
    assert_eq!(result["status"], "succeeded");
    assert_eq!(result["name"], import);
    let page = invoke(
        &mut projects,
        &config,
        &grant,
        "list_jobs",
        json!({"snapshotId":snapshot,"limit":1}),
    )
    .unwrap();
    assert_eq!(page["nextOffset"], 1);
    let next = invoke(
        &mut projects,
        &config,
        &grant,
        "list_jobs",
        json!({"snapshotId":snapshot,"limit":1,"offset":1}),
    )
    .unwrap();
    assert!(next["nextOffset"].is_null());
    assert_ne!(page["items"][0]["jobId"], next["items"][0]["jobId"]);
    for limit in [0, 21] {
        assert_eq!(
            invoke(
                &mut projects,
                &config,
                &grant,
                "list_jobs",
                json!({"snapshotId":snapshot,"limit":limit})
            ),
            Err("invalid_input")
        );
    }
    let copy=invoke(&mut projects,&config,&grant,"request_project_action",json!({"operationId":Uuid::new_v4(),"action":"save_copy","name":"library","snapshotId":snapshot})).unwrap();
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_edit_context",
            json!({})
        )
        .unwrap(),
        current
    );
    let open = json!({"projectId":copy["projectId"],"expectedRevision":copy["revision"]});
    assert_eq!(
        invoke(&mut projects, &config, &grant, "open_project", open.clone()),
        Err("not_ready")
    );
    invoke(
        &mut projects,
        &config,
        &grant,
        "request_save_project",
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let reopened = invoke(&mut projects, &config, &grant, "open_project", open).unwrap();
    let query = json!({"snapshotId":reopened["snapshotId"]});
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "read_timeline",
            query.clone()
        )
        .unwrap()["items"],
        json!([])
    );
    let files = invoke(&mut projects, &config, &grant, "list_assets", query).unwrap();
    assert_eq!(files["items"].as_array().unwrap().len(), 2);
    assert!(!files.to_string().contains("z.mp4"));
    for item in files["items"].as_array().unwrap() {
        assert_eq!(item["missing"], false);
        assert_eq!(
            invoke(
                &mut projects,
                &config,
                &grant,
                "inspect_asset",
                json!({"snapshotId":reopened["snapshotId"],"assetId":item["assetId"]})
            )
            .unwrap(),
            *item
        );
    }
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_operation_receipt",
            json!({"operationId":import_job["operationId"]})
        ),
        Err("snapshot_stale")
    );
    assert_eq!(
        invoke(&mut projects, &config, &grant, import, original_request),
        Err("snapshot_stale")
    );
}

#[test]
fn staged_montage_blocks_project_switch_and_replacement() {
    let (root, _source, mut grant, paths) = import_case();
    grant.desktop = true;
    let config = root.config();
    let mut projects = projects::Projects::default();
    let created = invoke(
        &mut projects,
        &config,
        &grant,
        "create_project",
        json!({"operationId":Uuid::new_v4(),"name":"staging"}),
    )
    .unwrap();
    invoke(&mut projects,&config,&grant,"request_import_media",json!({"operationId":Uuid::new_v4(),"snapshotId":created["snapshotId"],"placement":"sources","filePaths":[paths[0]]})).unwrap();
    let active = wait_idle(&mut projects, &config, &grant);
    let actions = projects.actions(&grant, &config);
    assert!(actions.contains(&"list_sources"));
    for action in [
        "request_import_media",
        "request_local_media_import",
        "open_project",
        "open_in_desktop",
        "create_project",
        "duplicate_project",
        "request_project_action",
    ] {
        assert!(!actions.contains(&action), "{action}");
    }
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "create_project",
            json!({"operationId":Uuid::new_v4(),"name":"overwrite"})
        ),
        Err("not_ready")
    );
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "request_import_media",
            json!({"operationId":Uuid::new_v4(),"snapshotId":active["snapshotId"],"filePaths":[paths[1]]})
        ),
        Err("not_ready")
    );
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "list_sources",
            json!({"snapshotId":active["snapshotId"]})
        )
        .unwrap()["total"],
        1
    );
}

#[test]
fn split_and_review_use_real_media_and_confirmation_on_current_snapshot() {
    let (root, source, mut grant, _) = import_case();
    let config = root.config();
    let mut projects = projects::Projects::default();
    let file = source.0.join("split sample.mp4");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=30:duration=1",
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
    let first = invoke(
        &mut projects,
        &config,
        &grant,
        "create_project",
        json!({"operationId":Uuid::new_v4(),"name":"split"}),
    )
    .unwrap();
    let imported = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &first["snapshotId"],
        &[file],
    );
    let saved = invoke(
        &mut projects,
        &config,
        &grant,
        "request_save_project",
        json!({"snapshotId":imported["snapshotId"],"operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let snapshot = &saved["snapshotId"];
    let context = json!({"snapshotId":snapshot});
    let timeline = invoke(
        &mut projects,
        &config,
        &grant,
        "read_timeline",
        context.clone(),
    )
    .unwrap();
    let clip = &timeline["items"][0];
    assert_eq!(clip["sourceEndFrame"], 30);
    let item = invoke(
        &mut projects,
        &config,
        &grant,
        "inspect_item",
        json!({"snapshotId":snapshot,"clipId":clip["clipId"]}),
    )
    .unwrap();
    assert_eq!(item["assetId"], clip["assetId"]);
    let request = json!({"snapshotId":snapshot,"clipId":clip["clipId"],"operationId":Uuid::new_v4(),"frames":[20,10]});
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "preview_splits",
            request.clone()
        ),
        Err("processing_not_granted")
    );
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "list_edit_workflows",
            context.clone()
        )
        .unwrap()["items"],
        json!([])
    );
    grant.processing = true;
    grant.preview = true;
    let visual = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"clipId":clip["clipId"],"detector":"object","effect":"cutout"});
    grant.preview = false;
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "preview_subject",
            visual.clone()
        ),
        Err("preview_not_granted")
    );
    grant.preview = true;
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "preview_subject",
            visual.clone()
        ),
        Err("invalid_input")
    );
    let mut label = visual.clone();
    label["detector"] = json!("portrait");
    label["effect"] = json!("track_label");
    label["text"] = json!("主角");
    assert_eq!(
        invoke(&mut projects, &config, &grant, "preview_subject", label),
        Err("script_not_granted")
    );
    let mut wrong = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"clipId":clip["clipId"],"ratio":"9:16","path":"outside"});
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "preview_reframe",
            wrong.clone()
        ),
        Err("invalid_input")
    );
    wrong.as_object_mut().unwrap().remove("path");
    wrong["clipId"] = json!(format!("{}-1", Uuid::new_v4()));
    assert_eq!(
        invoke(&mut projects, &config, &grant, "preview_reframe", wrong),
        Err("snapshot_stale")
    );
    let available = projects.actions(&grant, &config);
    assert!(available.contains(&"preview_splits") && !available.contains(&"preview_timeline"));
    let flows = invoke(
        &mut projects,
        &config,
        &grant,
        "list_edit_workflows",
        context.clone(),
    )
    .unwrap();
    assert!(flows["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|card| card["id"] == "split-clip"));
    assert!(!flows.to_string().contains("read_script"));
    let review = invoke(
        &mut projects,
        &config,
        &grant,
        "review_video",
        context.clone(),
    )
    .unwrap();
    assert_eq!(review["status"], "succeeded");
    assert!(!review.to_string().contains("split sample"));
    let mut bad = request.clone();
    bad["frames"] = json!([10, 10]);
    assert_eq!(
        invoke(&mut projects, &config, &grant, "preview_splits", bad),
        Err("invalid_input")
    );
    let volume = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"changes":[{"type":"volume","clipId":clip["clipId"],"volumeDb":-5}]});
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "preview_timeline",
            volume.clone()
        ),
        Err("script_not_granted")
    );
    grant.script = true;
    let old = media_result(&mut projects, &grant, &config, "preview_timeline", volume);
    let proposal = media_result(&mut projects, &grant, &config, "preview_splits", request);
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "get_candidate_summary",
            json!({"snapshotId":snapshot,"candidateId":old["candidateId"]})
        ),
        Err("snapshot_stale")
    );
    let details = json!({"snapshotId":snapshot,"candidateId":proposal["candidateId"]});
    let summary = invoke(
        &mut projects,
        &config,
        &grant,
        "get_candidate_summary",
        details.clone(),
    )
    .unwrap();
    assert_eq!(summary["affectedTracks"], json!(["V1"]));
    assert_eq!(summary["changeCount"], 2);
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "detect_scene_cuts",
            details.clone()
        ),
        Err("not_ready")
    );
    let render = media_result(
        &mut projects,
        &grant,
        &config,
        "render_preview",
        json!({"snapshotId":snapshot,"candidateId":proposal["candidateId"],"operationId":Uuid::new_v4()}),
    );
    assert!(render["fullDecode"] == true);
    let cuts = invoke(
        &mut projects,
        &config,
        &grant,
        "detect_scene_cuts",
        details.clone(),
    )
    .unwrap();
    assert_eq!(cuts["frames"], 30);
    let summary = invoke(
        &mut projects,
        &config,
        &grant,
        "get_candidate_summary",
        details.clone(),
    )
    .unwrap();
    assert_eq!(summary["visualFindings"], cuts["total"]);
    let preview=invoke(&mut projects,&config,&grant,"read_preview",json!({"snapshotId":snapshot,"candidateId":proposal["candidateId"],"previewId":render["previewId"],"offset":0})).unwrap();
    let packet = protocol::Bridge::completion(
        json!("\u{1}".repeat(protocol::MAX_ID_BYTES)),
        protocol::tool_result(Ok(preview)),
    );
    assert_eq!(packet["result"]["isError"], false);
    let apply = json!({"operationId":Uuid::new_v4(),"snapshotId":snapshot,"candidateId":proposal["candidateId"],"previewId":render["previewId"],"userConfirmed":true});
    assert_eq!(
        invoke(
            &mut projects,
            &config,
            &grant,
            "request_apply_edits",
            apply.clone()
        ),
        Err("confirmation_required")
    );
    assert!(!projects
        .actions(&grant, &config)
        .contains(&"request_apply_edits"));
    assert_eq!(
        invoke(&mut projects, &config, &grant, "review_edit", details).unwrap()["canRequestApply"],
        true
    );
    assert!(projects
        .actions(&grant, &config)
        .contains(&"request_apply_edits"));
    let applied = invoke(&mut projects, &config, &grant, "request_apply_edits", apply).unwrap();
    assert_eq!(
        invoke(&mut projects, &config, &grant, "read_timeline", context),
        Err("snapshot_stale")
    );
    let saved = invoke(
        &mut projects,
        &config,
        &grant,
        "request_save_project",
        json!({"snapshotId":applied["snapshotId"],"operationId":Uuid::new_v4()}),
    )
    .unwrap();
    let opened = invoke(
        &mut projects,
        &config,
        &grant,
        "open_project",
        json!({"projectId":saved["projectId"],"expectedRevision":saved["revision"]}),
    )
    .unwrap();
    let clips = invoke(
        &mut projects,
        &config,
        &grant,
        "read_timeline",
        json!({"snapshotId":opened["snapshotId"]}),
    )
    .unwrap();
    let bounds: Vec<_> = clips["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["startFrame"].as_u64().unwrap(),
                row["sourceEndFrame"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(bounds, vec![(0, 10), (10, 20), (20, 30)]);
}
