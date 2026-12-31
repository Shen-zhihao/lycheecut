//! 只使用临时工程与合成媒体。索引通过正式的接收校验注入，不加载或下载模型。
use super::*;
use crate::mcp::headless::tests::{import_and_wait, import_case, media_result, Workspace};
use base64::{engine::general_purpose::STANDARD, Engine};

#[test]
fn options_are_mode_specific_and_never_forward_host_fields() {
    let mut base = json!({"snapshotId":Uuid::new_v4(),"operationId":Uuid::new_v4(),"mode":"highlights","indexJobId":Uuid::new_v4()});
    let mut full = base.clone();
    let params = json!({"mode":"highlights","query":"景".repeat(120),"shotSeconds":12,"targetSeconds":600,"order":"relevance","title":"🌳".repeat(60),"style":"lively","look":"cinema","audio":"balanced","ratio":"4:5","detector":"object","pace":"steady"});
    full.as_object_mut()
        .unwrap()
        .extend(params.as_object().unwrap().clone());
    assert_eq!(options(&full), Ok(params));
    for (key, value) in [
        ("query", json!("　 ")),
        ("query", json!("景".repeat(121))),
        ("query", json!("a\u{85}")),
        ("title", json!("\n")),
        ("title", json!("🌳".repeat(61))),
        ("title", json!(false)),
        ("order", json!("time")),
        ("shotSeconds", json!(0)),
        ("shotSeconds", json!(13)),
        ("shotSeconds", json!(1.1)),
        ("targetSeconds", json!(0)),
        ("targetSeconds", json!(601)),
        ("targetSeconds", json!("1")),
        ("style", json!(null)),
        ("audio", json!("voice")),
        ("look", json!("custom")),
        ("ratio", json!("2:1")),
        ("detector", json!("saved")),
        ("pace", json!("slow")),
        ("mode", json!("montage")),
        ("indexJobId", json!(Uuid::nil())),
        ("snapshotId", json!("bad")),
        ("operationId", json!("bad")),
        ("clipId", json!("anything")),
        ("download", json!(true)),
        ("slots", json!({})),
        ("path", json!("private")),
        ("index", json!([])),
    ] {
        let mut bad = full.clone();
        bad[key] = value;
        assert_eq!(options(&bad), Err(INVALID), "{key}");
    }
    for mode in ["broll", "highlights", "finish"] {
        base["mode"] = json!(mode);
        let mut no_index = base.clone();
        no_index.as_object_mut().unwrap().remove("indexJobId");
        assert_eq!(options(&no_index), Err(INVALID));
        for (key, value) in [("detector", json!("portrait")), ("pace", json!("normal"))] {
            let mut bad = base.clone();
            bad[key] = value;
            assert_eq!(options(&bad), Err(INVALID));
        }
        if mode == "finish" {
            no_index["look"] = json!("neutral");
            assert_eq!(
                options(&no_index),
                Ok(json!({"mode":"finish","look":"neutral"}))
            );
        }
        for (key, value) in [
            ("indexJobId", json!(Uuid::new_v4())),
            ("query", json!("日出")),
            ("shotSeconds", json!(1)),
            ("targetSeconds", json!(1)),
            ("order", json!("source")),
        ] {
            let mut request = if mode == "finish" {
                no_index.clone()
            } else {
                base.clone()
            };
            request[key] = value;
            assert_eq!(
                options(&request).is_ok(),
                mode == "highlights"
                    || (mode == "broll" && !matches!(key, "targetSeconds" | "order")),
                "{mode}: {key}"
            );
        }
    }
    for invalid in [json!([]), json!({}), json!(null), json!("finish")] {
        assert_eq!(options(&invalid), Err(INVALID));
    }
}

fn scene(asset: &Value, start: u64, end: u64, component: usize) -> Value {
    let mut vector = [0u8; 2048];
    vector[4 * component..4 * component + 4].copy_from_slice(&1.0f32.to_le_bytes());
    json!({"assetId":asset,"startFrame":start,"endFrame":end,"posterFrame":(start+end)/2,"feature":STANDARD.encode(vector),"labels":["海边"]})
}

#[test]
fn cancellation_replays_the_same_task_without_restarting_it() {
    let config = serde_json::from_value(
        json!({"schema_version":1,"active_root":"synthetic","previous_roots":[],"cache_root":null}),
    )
    .unwrap();
    let mut grant = Grant::new("test", &config);
    grant.edit = true;
    grant.processing = true;
    grant.preview = true;
    grant.script = true;
    let mut projects = Projects::default();
    let active = projects.activate(Document::blank("test", "cancel").unwrap());
    let action = "preview_story_edit";
    let operation = Uuid::new_v4();
    let args = json!({"snapshotId":active["snapshotId"],"operationId":operation,"mode":"finish","style":"clean"});
    // 用真实任务线程等到取消，避免和机器上 Node 的完成速度竞争。
    let worker = Worker::launch(action, operation, &args, |cancelled| {
        while !cancelled.load(std::sync::atomic::Ordering::Acquire) {
            std::thread::sleep(Duration::from_millis(1));
        }
        Err("cancelled")
    })
    .unwrap();
    let job = worker.job;
    let running = json!({"name":action,"jobId":job,"operationId":operation,"status":"running"});
    projects.worker = Some(worker);
    projects.receipts.insert(
        operation,
        Receipt {
            name: action.into(),
            arguments: args.clone(),
            project: Some(projects.active.as_ref().unwrap().project_id),
            result: Ok(running.clone()),
        },
    );
    let mut call =
        |name: &str, input: &Value| projects.dispatch(name, input, &grant, &config, || Ok(()));
    assert_eq!(call(action, &args), Ok(running));
    let reference = json!({"snapshotId":active["snapshotId"],"jobId":job});
    let cancelled = call("cancel_job", &reference).unwrap();
    assert_eq!(
        cancelled,
        json!({"name":action,"operationId":operation,"jobId":job,"status":"cancelled"})
    );
    assert_eq!(call("get_job", &reference), Ok(cancelled.clone()));
    assert_eq!(call(action, &args), Ok(cancelled));
    assert!(projects.worker.is_none());
    projects.invalidate_grant();
    assert_eq!(
        projects.dispatch(action, &args, &grant, &config, || Ok(())),
        Err(STALE)
    );
}

struct BrollCase {
    root: Workspace,
    grant: Grant,
    projects: Projects,
    request: Value,
    result: Value,
}

fn broll_case() -> BrollCase {
    let (root, _source, mut grant, files) = import_case();
    let config = root.config();
    grant.processing = true;
    grant.script = true;
    grant.preview = true;
    let mut projects = Projects::default();
    let created = projects
        .dispatch(
            "create_project",
            &json!({"operationId":Uuid::new_v4(),"name":"broll"}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let imported = import_and_wait(
        &mut projects,
        &grant,
        &config,
        &created["snapshotId"],
        &files[..2],
    );
    projects
        .dispatch(
            "request_save_project",
            &json!({"operationId":Uuid::new_v4(),"snapshotId":imported["snapshotId"]}),
            &grant,
            &config,
            || Ok(()),
        )
        .unwrap();
    let active = projects.active.as_mut().unwrap();
    let snapshot = active.snapshot;
    let id = json!(format!("{snapshot}-1"));
    let index = Uuid::new_v4();
    let request = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"mode":"broll","query":"海边","indexJobId":index});
    vision::accept(
        active,
        index,
        "analyze_scenes",
        &json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"assetIds":[id]}),
        json!({"scenes":[scene(&id,0,30,0),scene(&id,30,60,1)]}),
        &grant,
    )
    .unwrap();
    let (params, source) = prepare(active, &request, &config).unwrap();
    assert_eq!(params, json!({"mode":"broll","query":"海边"}));
    assert_eq!(source["slots"].as_object().unwrap().len(), 1);
    let slot = source["timeline"]["clips"][1]["asset"].as_str().unwrap();
    assert_eq!(source["slots"][id.as_str().unwrap()], slot);
    let mut timeline = source["timeline"].clone();
    timeline["tracks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"overlay_new","kind":"video","hidden":false,"muted":true}));
    timeline["clips"].as_array_mut().unwrap().push(json!({"asset":slot,"track":"overlay_new","id":"new","start":7,"duration":15,"in":8,"audioMuted":true,"volume_db":0,"fade_in":0,"fade_out":0}));
    let shot =
        json!({"assetId":id,"startFrame":8,"endFrame":23,"timelineFrame":7,"reason":"query"});
    let result = json!({"timeline":timeline,"editing":{"captions":[]},"subtitles":false,"frames":90,"sourceFrames":90,"changes":1,"cuts":[],"shots":[shot]});
    BrollCase {
        root,
        grant,
        projects,
        request,
        result,
    }
}

#[test]
fn broll_checks_each_public_shot_against_index_clip_and_media() {
    let BrollCase {
        root,
        mut projects,
        request,
        result,
        ..
    } = broll_case();
    let config = root.config();
    let active = projects.active.as_mut().unwrap();
    let snapshot = active.snapshot;
    let timeline = &result["timeline"];
    let slot = timeline["clips"][1]["asset"].as_str().unwrap();
    let shot = &result["shots"][0];
    let (document, shots) = candidate(active, &request, &result, &config).unwrap();
    assert_eq!(json!(shots), result["shots"]);
    assert_eq!(
        parity::changed_tracks(&active.document, &document).unwrap(),
        vec!["V2"]
    );
    let rejected = |data: &Value| {
        assert!(matches!(
            candidate(active, &request, data, &config),
            Err(VERIFY)
        ))
    };
    for (key, value) in [
        ("assetId", json!(slot)),
        ("assetId", json!(format!("{snapshot}-0"))),
        ("assetId", json!(format!("{}-1", Uuid::new_v4()))),
        ("startFrame", json!(-1)),
        ("startFrame", json!(8.5)),
        ("endFrame", json!(8)),
        ("endFrame", json!(24)),
        ("timelineFrame", json!(8)),
        ("timelineFrame", json!(9_007_199_254_740_992_u64)),
        ("reason", json!("private")),
        ("reason", json!("caption")),
        ("reason", json!({"query":null})),
        ("path", json!("private")),
        ("feature", json!("private")),
        ("text", json!("原文")),
    ] {
        let mut forged = result.clone();
        forged["shots"][0][key] = value;
        rejected(&forged);
    }
    for key in shot.as_object().unwrap().keys() {
        let mut forged = result.clone();
        forged["shots"][0].as_object_mut().unwrap().remove(key);
        rejected(&forged);
    }
    for (key, value) in [
        ("asset", timeline["clips"][0]["asset"].clone()),
        ("track", json!("a1")),
        ("disabled", json!(true)),
        ("sourceDuration", json!(14)),
        ("start", json!(9)),
        ("in", json!(9)),
        ("audioMuted", json!(false)),
    ] {
        let mut forged = result.clone();
        forged["timeline"]["clips"][2][key] = value;
        rejected(&forged);
    }
    let mut crossing = result.clone();
    crossing["timeline"]["clips"][2]["in"] = json!(20);
    crossing["shots"][0]["startFrame"] = json!(20);
    crossing["shots"][0]["endFrame"] = json!(35);
    rejected(&crossing);
    let mut outside = result.clone();
    outside["timeline"]["clips"][2]["start"] = json!(88);
    outside["shots"][0]["timelineFrame"] = json!(88);
    outside["frames"] = json!(103);
    outside["sourceFrames"] = json!(103);
    rejected(&outside);
    let mut explicit = result.clone();
    explicit["shots"][0]["outputFrame"] = json!(7);
    assert_eq!(
        json!(candidate(active, &request, &explicit, &config).unwrap().1),
        result["shots"]
    );
    for value in [
        json!(null),
        json!(false),
        json!("7"),
        json!(7.5),
        json!(-1),
        json!(8),
        json!(90),
    ] {
        explicit["shots"][0]["outputFrame"] = value;
        rejected(&explicit);
    }
    for (key, value) in [
        ("shots", json!([])),
        ("shots", json!(vec![shot; 101])),
        ("cuts", json!([{"path":"private"}])),
        ("sourceFrames", json!(89)),
        ("frames", json!(0)),
        ("frames", json!(89)),
        ("changes", json!(0)),
        ("private", json!("unexpected")),
    ] {
        let mut forged = result.clone();
        forged[key] = value;
        rejected(&forged);
    }
    let source = active.document.source(&config).unwrap();
    let media = std::path::Path::new(source["assets"][slot]["path"].as_str().unwrap());
    assert!(media.starts_with(root.0.join("media")));
    std::fs::write(media, b"changed after indexing").unwrap();
    assert!(matches!(
        candidate(active, &request, &result, &config),
        Err(STALE)
    ));
}

#[test]
fn retimed_broll_replays_only_projected_shots_and_keeps_the_original_clock_for_checks() {
    let BrollCase {
        root,
        mut projects,
        grant,
        request,
        result,
    } = broll_case();
    let config = root.config();
    let active = projects.active.as_mut().unwrap();
    let rejected = |data: &Value| {
        assert!(matches!(
            candidate(active, &request, data, &config),
            Err(VERIFY)
        ));
    };
    let mut retimed = result.clone();
    retimed["editing"]["automation"] = json!({"version":1,"points":[{"at":0,"speed":2,"gain":1}]});
    retimed["frames"] = json!(45);
    rejected(&retimed);
    for value in [json!(null), json!(3), json!(7), json!(45), json!(u64::MAX)] {
        retimed["shots"][0]["outputFrame"] = value;
        rejected(&retimed);
    }
    retimed["shots"][0]["outputFrame"] = json!(4);
    let mut wrong_start = retimed.clone();
    // 7 和 8 都投影到第 4 帧，仍须逐帧核对原片段起点。
    wrong_start["shots"][0]["timelineFrame"] = json!(8);
    rejected(&wrong_start);
    let mut wrong_length = retimed.clone();
    wrong_length["frames"] = json!(46);
    rejected(&wrong_length);
    let mut crossing = retimed.clone();
    crossing["timeline"]["clips"][2]["in"] = json!(20);
    crossing["shots"][0]["startFrame"] = json!(20);
    crossing["shots"][0]["endFrame"] = json!(35);
    rejected(&crossing);
    let mut expected = result["shots"].clone();
    expected[0]["timelineFrame"] = json!(4);
    let (document, shots) = candidate(active, &request, &retimed, &config).unwrap();
    assert_eq!(document.timeline().unwrap()["clips"][2]["start"], 7);
    assert_eq!(json!(shots), expected);
    assert_eq!(
        json!(candidate(active, &request, &retimed, &config).unwrap().1),
        expected
    );
    let candidate_id = Uuid::new_v4();
    active.editing.candidate = Some(Candidate {
        id: candidate_id,
        document,
        story_shots: Some(shots),
        summary: json!({"frames":45,"sourceFrames":90,"changes":1}),
        affected_tracks: vec!["V2".into()],
        expires: Instant::now() + CANDIDATE_TTL,
        montage: None,
        visual: None,
        preview: None,
        reviewed: false,
        read_all: false,
        read_until: 0,
    });
    let details = json!({"snapshotId":active.snapshot,"candidateId":candidate_id});
    for _ in 0..2 {
        let summary = projects
            .dispatch(
                "get_candidate_summary",
                &details,
                &grant,
                &config,
                || Ok(()),
            )
            .unwrap();
        assert_eq!(summary["shots"], expected);
        assert_eq!(summary["frames"], 45);
        assert!(!summary.to_string().contains("outputFrame"));
    }
}

#[test]
fn curved_broll_checks_source_and_output_order_separately() {
    let BrollCase {
        root,
        projects,
        request,
        mut result,
        ..
    } = broll_case();
    let config = root.config();
    let active = projects.active.as_ref().unwrap();
    let check =
        |data: &Value| candidate(active, &request, data, &config).map(|(_, shots)| json!(shots));
    result["editing"]["automation"] =
        json!({"version":1,"points":[{"at":0,"speed":0.25,"gain":1},{"at":3,"speed":4,"gain":1}]});
    result["frames"] = json!(88);
    result["changes"] = json!(2);
    let mut second = result["timeline"]["clips"][2].clone();
    second["id"] = json!("second");
    second["start"] = json!(75);
    second["in"] = json!(30);
    result["timeline"]["clips"]
        .as_array_mut()
        .unwrap()
        .push(second);
    let id = result["shots"][0]["assetId"].clone();
    result["shots"][0]["outputFrame"] = json!(26);
    let second_shot = json!({
        "assetId":id,"startFrame":30,"endFrame":45,"timelineFrame":75,"outputFrame":84,"reason":"query"
    });
    result["shots"].as_array_mut().unwrap().push(second_shot);
    assert_eq!(
        check(&result),
        Ok(json!([
            {"assetId":id,"startFrame":8,"endFrame":23,"timelineFrame":26,"reason":"query"},
            {"assetId":id,"startFrame":30,"endFrame":45,"timelineFrame":84,"reason":"query"}
        ]))
    );
    // 同一授权镜头不能换个成片落点重复使用。
    let mut reused = result.clone();
    reused["timeline"]["clips"][3]["in"] = json!(8);
    reused["shots"][1]["startFrame"] = json!(8);
    reused["shots"][1]["endFrame"] = json!(23);
    assert_eq!(check(&reused), Err(VERIFY));
    // 加速后工程起点可以超过成片总帧数，源时钟仍须落在对应主片段内。
    let mut fast = result.clone();
    fast["editing"]["automation"]["points"] = json!([{"at":0,"speed":2,"gain":1}]);
    fast["frames"] = json!(45);
    fast["shots"][0]["outputFrame"] = json!(4);
    fast["shots"][1]["outputFrame"] = json!(38);
    assert_eq!(check(&fast).unwrap()[1]["timelineFrame"], 38);
    fast["shots"][1]["timelineFrame"] = json!(23);
    fast["shots"][1]["outputFrame"] = json!(12);
    fast["timeline"]["clips"][3]["start"] = json!(23);
    assert_eq!(check(&fast), Err(VERIFY));
    for frame in [25, 88] {
        result["shots"][1]["outputFrame"] = json!(frame);
        assert_eq!(check(&result), Err(VERIFY));
    }
    result["shots"][1]
        .as_object_mut()
        .unwrap()
        .remove("outputFrame");
    assert_eq!(check(&result), Err(VERIFY));
}

#[test]
fn output_clock_matches_the_renderer_for_constant_speed_and_bounds_curves() {
    let clock = |points: Value, frames: u64| {
        OutputClock::new(
            &json!({"editing":{"automation":{"version":1,"points":points}},
            "sourceFrames":90,"frames":frames}),
            90,
        )
    };
    let gain_only = clock(json!([{"at":1,"speed":1,"gain":0.4}]), 90).unwrap();
    assert_eq!(gain_only.shot_frame(7, None), Ok(7));
    assert_eq!(gain_only.shot_frame(7, Some(6)), Err(VERIFY));
    let fast = clock(
        json!([{"at":1,"speed":2,"gain":0.4},{"at":0,"speed":2,"gain":1}]),
        45,
    )
    .unwrap();
    assert_eq!(fast.shot_frame(89, Some(44)), Ok(44));
    assert_eq!(fast.shot_frame(89, Some(45)), Err(VERIFY));
    assert_eq!(fast.shot_frame(7, Some(3)), Err(VERIFY));
    let slow = clock(json!([{"at":0,"speed":0.5,"gain":1}]), 180).unwrap();
    assert_eq!(slow.shot_frame(65, Some(130)), Ok(130));
    assert_eq!(slow.shot_frame(65, Some(65)), Err(VERIFY));
    // 缺省第 0 秒为原速。createTimeMap 在第 1.5 秒到达 2 倍速，90 帧变为 54 帧。
    let curve = clock(json!([{"at":1.5,"speed":2,"gain":1}]), 54).unwrap();
    assert_eq!(curve.shot_frame(65, Some(42)), Ok(42));
    assert_eq!(curve.shot_frame(65, Some(54)), Err(VERIFY));
    assert_eq!(curve.shot_frame(65, Some(1)), Err(VERIFY));
    assert_eq!(curve.shot_frame(65, None), Err(VERIFY));
    assert_eq!(curve.shot_frame(0, Some(1)), Err(VERIFY));
    // createTimeMap 对 0.4 倍速平台积分得到 42.5 帧，直接按恒速计算会略小于 42.5。
    let plateau = clock(
        json!([
            {"at":0,"speed":0.4,"gain":1},
            {"at":2.55,"speed":0.4,"gain":1},
            {"at":3,"speed":1,"gain":1}
        ]),
        213,
    )
    .unwrap();
    assert_eq!(plateau.shot_frame(17, Some(43)), Ok(43));
    assert!(clock(
        json!([{"at":0,"speed":1,"gain":1},{"at":0,"speed":2,"gain":1}]),
        60
    )
    .is_err());
}

#[test]
fn track_changes_include_mixer_and_caption_style_but_ignore_empty_defaults() {
    let before = Document::blank("test", "old").unwrap();
    let mut proposal = json!({"timeline":before.timeline().unwrap(),"subtitles":false,"editing":{
        "captions":[],"caption_tracks":[],"caption_primary_enabled":true,
        "caption_style":{"font_size":48,"color":"#FFFFFF","x":50,"y":88,"outline_width":3,"outline_color":"#000000","background":false}
    }});
    proposal["timeline"]["master"] = json!({});
    proposal["timeline"]["graphics"] = json!([]);
    let changes =
        |data: &Value| parity::changed_tracks(&before, &before.candidate(data).unwrap()).unwrap();
    assert!(changes(&proposal).is_empty());
    proposal["editing"]["caption_style"]["word_mode"] = json!("highlight");
    assert_eq!(changes(&proposal), vec!["字幕"]);
    proposal["editing"]["caption_style"] = json!({"font_size":50});
    assert_eq!(changes(&proposal), vec!["字幕"]);
    proposal["timeline"]["tracks"][0]["gainDb"] = json!(-6);
    proposal["timeline"]["master"]["limiterDb"] = json!(-2);
    assert_eq!(changes(&proposal), vec!["A1", "主输出", "字幕"]);
}

#[test]
fn library_highlights_use_only_indexed_pictures_and_real_worker_shots() {
    let (root, source, mut grant, mut files) = import_case();
    let config = root.config();
    let image = source.0.join("still.png");
    assert!(std::process::Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=64x64",
            "-frames:v",
            "1"
        ])
        .arg(&image)
        .status()
        .unwrap()
        .success());
    files.push(image);
    grant.processing = true;
    grant.preview = true;
    grant.script = true;
    let mut projects = Projects::default();
    macro_rules! call {
        ($name:expr,$args:expr) => {
            projects.dispatch($name, &$args, &grant, &config, || Ok(()))
        };
    }
    let first = call!(
        "create_project",
        json!({"operationId":Uuid::new_v4(),"name":"library"})
    )
    .unwrap();
    let import = call!(
        "request_local_media_import",
        json!({"snapshotId":first["snapshotId"],"operationId":Uuid::new_v4(),"filePaths":files})
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let imported = loop {
        let context = call!("get_edit_context", json!({})).unwrap();
        if context["activeJobId"].is_null() {
            break context;
        }
        assert!(Instant::now() < deadline, "library import timeout");
        std::thread::sleep(Duration::from_millis(20));
    };
    let result = call!(
        "get_job",
        json!({"snapshotId":imported["snapshotId"],"jobId":import["jobId"]})
    )
    .unwrap();
    assert_eq!(result["status"], "succeeded", "{result}");
    assert_ne!(imported["snapshotId"], first["snapshotId"]);
    let saved = call!(
        "request_save_project",
        json!({"snapshotId":imported["snapshotId"],"operationId":Uuid::new_v4()})
    )
    .unwrap();
    let snapshot = &saved["snapshotId"];
    let context = json!({"snapshotId":snapshot});
    let catalog = call!("list_assets", context).unwrap();
    let assets = catalog["items"].as_array().unwrap();
    let video = &assets
        .iter()
        .find(|item| item["kind"] == "video" && item["duration"].as_f64() == Some(2.0))
        .unwrap()["assetId"];
    let still = &assets.iter().find(|item| item["kind"] == "image").unwrap()["assetId"];
    let job = Uuid::new_v4();
    let action = "preview_story_edit";
    let mut request = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"mode":"highlights","indexJobId":job,"shotSeconds":1,"order":"source"});
    assert_eq!(call!(action, request), Err(STALE));
    let scenes = json!([scene(video, 0, 60, 0), scene(still, 0, 150, 1)]);
    let index_args =
        json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"assetIds":[video,still]});
    let active = projects.active.as_mut().unwrap();
    vision::accept(
        active,
        job,
        "analyze_scenes",
        &index_args,
        json!({"scenes":scenes}),
        &grant,
    )
    .unwrap();
    assert_eq!(active.document.source(&config), Err(BUSY));
    let (params, source) = prepare(active, &request, &config).unwrap();
    assert_eq!(
        params,
        json!({"mode":"highlights","shotSeconds":1,"order":"source"})
    );
    fields(
        &source,
        &[
            "timeline",
            "assets",
            "editing",
            "subtitles",
            "slots",
            "index",
        ],
    )
    .unwrap();
    assert_eq!(source["timeline"]["clips"], json!([]));
    assert_eq!(source["index"], scenes);
    assert_eq!(source["assets"].as_object().unwrap().len(), 2);
    assert_eq!(source["slots"].as_object().unwrap().len(), 2);
    for id in [video, still] {
        let slot = source["slots"][id.as_str().unwrap()].as_str().unwrap();
        assert!(slot.starts_with("lib_") && crate::templates::valid_slot(slot));
        let file = &source["assets"][slot];
        assert_eq!(file["asset_id"], active.document.assets()[slot].asset_id);
        assert_eq!(
            file["sha256"],
            &active.document.assets()[slot].asset_id[..64]
        );
        assert!(file.get("has_audio").is_some());
        assert!(std::path::Path::new(file["path"].as_str().unwrap()).is_file());
    }
    assert!(projects.actions(&grant, &config).contains(&action));
    assert!(!projects
        .actions(&grant, &config)
        .contains(&"preview_reframe"));
    let task = media_result(&mut projects, &grant, &config, action, request.clone());
    let details = json!({"snapshotId":snapshot,"candidateId":task["candidateId"]});
    let summary = call!("get_candidate_summary", details).unwrap();
    assert_eq!(summary["sourceFrames"], 60);
    assert_eq!(summary["affectedTracks"], json!(["V1"]));
    assert_eq!(
        summary["shots"],
        json!([
            {"assetId":video,"startFrame":15,"endFrame":45,"timelineFrame":0,"reason":"diversity"},
            {"assetId":still,"startFrame":60,"endFrame":90,"timelineFrame":30,"reason":"diversity"}
        ])
    );
    for hidden in [
        "lib_",
        "feature",
        "海边",
        "path",
        "sha256",
        "asset_id",
        "outputFrame",
    ] {
        assert!(!summary.to_string().contains(hidden));
    }
    assert_eq!(call!(action, request), Ok(task.clone()));
    assert_eq!(
        call!("get_candidate_summary", details).unwrap()["shots"],
        summary["shots"]
    );
    let operations = call!("list_jobs", context).unwrap();
    let review = call!("review_edit", details).unwrap();
    assert!(
        !operations.to_string().contains("shots")
            && task.get("shots").is_none()
            && review.get("shots").is_none()
    );
    assert_eq!(call!("read_timeline", context).unwrap()["items"], json!([]));
    let active = projects.active.as_ref().unwrap();
    let mut proposed = active.editing.candidate.as_ref().unwrap().document.clone();
    proposed.fit_first_video(Some((640, 480))).unwrap();
    assert_eq!(proposed.timeline().unwrap()["width"], 1080);
    let mut original = active.document.clone();
    original.fit_first_video(Some((640, 480))).unwrap();
    assert_eq!(original.timeline().unwrap()["width"], 640);
    request["operationId"] = json!(Uuid::new_v4());
    request["indexJobId"] = json!(Uuid::new_v4());
    assert_eq!(call!(action, request), Err(STALE));
    let preview = media_result(
        &mut projects,
        &grant,
        &config,
        "render_preview",
        json!({"snapshotId":snapshot,"candidateId":task["candidateId"],"operationId":Uuid::new_v4()}),
    );
    assert_eq!(preview["frames"], 60);
    assert_eq!(preview["fullDecode"], true);
    assert!(preview.get("shots").is_none());
    let rendered = call!("get_candidate_summary", details).unwrap();
    assert_eq!(rendered["shots"], summary["shots"]);
    let apply = json!({"snapshotId":snapshot,"operationId":Uuid::new_v4(),"candidateId":task["candidateId"],"previewId":preview["previewId"],"userConfirmed":true});
    assert_eq!(
        call!("request_apply_edits", apply),
        Err("confirmation_required")
    );
    let ready = call!("review_edit", details).unwrap();
    assert_eq!(ready["canRequestApply"], true);
    assert!(ready.get("shots").is_none());
    let applied = call!("request_apply_edits", apply).unwrap();
    assert_eq!(call!("request_apply_edits", apply), Ok(applied.clone()));
    let saved = call!(
        "request_save_project",
        json!({"snapshotId":applied["snapshotId"],"operationId":Uuid::new_v4()})
    )
    .unwrap();
    assert_eq!(call!("get_candidate_summary", details), Err(STALE));
    let reopened = call!(
        "open_project",
        json!({"projectId":saved["projectId"],"expectedRevision":saved["revision"]})
    )
    .unwrap();
    let timeline = call!(
        "read_timeline",
        json!({"snapshotId":reopened["snapshotId"]})
    )
    .unwrap();
    assert_eq!(timeline["items"].as_array().unwrap().len(), 2);
    for (clip, shot) in timeline["items"]
        .as_array()
        .unwrap()
        .iter()
        .zip(summary["shots"].as_array().unwrap())
    {
        assert_eq!(clip["startFrame"], shot["timelineFrame"]);
        assert_eq!(clip["sourceStartFrame"], shot["startFrame"]);
        assert_eq!(clip["sourceEndFrame"], shot["endFrame"]);
        assert_ne!(clip["assetId"], shot["assetId"]);
    }
}

#[test]
fn broll_uses_current_transcript_only_for_caption_matching() {
    let BrollCase {
        root,
        mut projects,
        mut request,
        ..
    } = broll_case();
    let config = root.config();
    let active = projects.active.as_mut().unwrap();
    let lines = json!([{"id":"line","text":"海岸","start":0.3,"end":1.0}]);
    active.editing.speech = Some((
        Uuid::new_v4(),
        json!({"captions":lines,"unverified":[],"words":[{"text":"原始私密逐词"}]}),
    ));
    let (_, source) = prepare(active, &request, &config).unwrap();
    assert!(source.get("speech").is_none());
    request.as_object_mut().unwrap().remove("query");
    let (_, source) = prepare(active, &request, &config).unwrap();
    assert_eq!(source["speech"]["captions"], lines);
    assert!(source["speech"].get("words").is_none());
    request["mode"] = json!("highlights");
    assert!(prepare(active, &request, &config)
        .unwrap()
        .1
        .get("speech")
        .is_none());
}
