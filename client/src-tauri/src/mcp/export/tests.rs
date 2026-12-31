//! 用本轮独立目录验证一次性目标、成片发布及文件系统变化。
use super::*;
use serde_json::json;
use std::{fs, time::Duration};

fn scope() -> Scope {
    Scope {
        session_id: Uuid::new_v4(),
        snapshot_id: Uuid::new_v4(),
        operation_id: Uuid::new_v4(),
        job_id: Uuid::new_v4(),
        workspace_id: "offline".into(),
        project_id: None,
        revision: None,
    }
}

fn request(scope: &Scope, path: &str) -> Value {
    json!({"name":"request_export","arguments":{
        "snapshotId":scope.snapshot_id,"operationId":scope.operation_id.to_string().to_uppercase(),
        "outputPath":path
    }})
}

#[test]
fn only_the_accepted_direct_request_can_be_used_once() {
    let mut scope = scope();
    let mut exports = Requests::default();
    let call = Uuid::new_v4();
    let now = Instant::now();
    let deadline = now + Duration::from_secs(3);
    let root = Directory::new();
    let output = root.0.join("剪辑.mp4");
    let path = output.to_str().unwrap();
    let request = request(&scope, path);
    let receipt = json!({"name":"request_export","operationId":scope.operation_id,"jobId":scope.job_id,"status":"running"});
    let job = accepted_job(&receipt);
    assert!(observe(None, call, &request, deadline).is_err());
    assert!(observe(
        None,
        call,
        &json!({"name":"request_export","arguments":{}}),
        deadline
    )
    .is_ok());
    let mut invalid = request.clone();
    invalid["arguments"]["direct"] = json!(true);
    assert!(observe(Some(&mut exports), call, &invalid, deadline).is_err());
    observe(Some(&mut exports), call, &request, deadline).unwrap();
    exports.confirm(Uuid::new_v4(), job, now);
    assert!(exports.take(&scope, path).is_err());
    exports.confirm(call, job, now);
    assert!(exports
        .take(&scope, root.0.join("别处.mp4").to_str().unwrap())
        .is_err());
    assert!(exports
        .take(&scope, root.0.join("./剪辑.mp4").to_str().unwrap())
        .is_err());
    let snapshot = scope.snapshot_id;
    scope.snapshot_id = Uuid::new_v4();
    assert!(exports.take(&scope, path).is_err());
    scope.snapshot_id = snapshot;
    scope.job_id = Uuid::new_v4();
    assert!(exports.take(&scope, path).is_err());
    scope.job_id = job.unwrap().1;
    assert_eq!(exports.take(&scope, path).unwrap().0, call);
    let replay = Uuid::new_v4();
    observe(Some(&mut exports), replay, &request, deadline).unwrap();
    exports.confirm(replay, job, now);
    assert!(exports.take(&scope, path).is_err());
}

#[test]
fn failed_unclaimed_or_late_replies_do_not_grant_a_destination() {
    let scope = scope();
    let mut exports = Requests::default();
    let now = Instant::now();
    let deadline = now + Duration::from_secs(3);
    let root = Directory::new();
    let output = root.0.join("out.mp4");
    let path = output.to_str().unwrap();
    let request = request(&scope, path);
    for status in ["failed", "succeeded", "cancelled", "awaiting_confirmation"] {
        assert!(accepted_job(&json!({"name":"request_export", "jobId":scope.job_id, "operationId":scope.operation_id, "status":status})).is_none());
    }
    for (job, when, discard) in [
        (None, now, false),
        (Some((Uuid::new_v4(), scope.job_id)), now, false),
        (Some((scope.operation_id, scope.job_id)), deadline, false),
        (Some((scope.operation_id, scope.job_id)), now, true),
    ] {
        let call = Uuid::new_v4();
        observe(Some(&mut exports), call, &request, deadline).unwrap();
        if discard {
            exports.discard(call);
        }
        exports.confirm(call, job, when);
        assert!(exports.take(&scope, path).is_err());
        assert!(exports.incoming.is_empty());
    }
}

#[test]
fn direct_output_is_limited_to_main_verified_timeline_exports() {
    let scope = scope();
    let job = json!({"kind":"timeline","timeline":{"fps":30},"verifyMovie":true,"output":{"path":"movie.mp4"}});
    assert_eq!(scope.output("main", false, &job).unwrap(), "movie.mp4");
    assert!(scope.output("preview", false, &job).is_err());
    assert!(scope.output("main", true, &job).is_err());
    for (field, value) in [
        ("kind", json!("talking-concat")),
        ("kind", json!("review-timeline")),
        ("verifyMovie", json!(false)),
        ("delivery", json!({})),
        ("timeline", json!({"fps":60})),
        ("resume_from", json!("other")),
        ("output", json!({"path":"movie.mp4","other":true})),
    ] {
        let mut invalid = job.clone();
        invalid[field] = value;
        assert!(scope.output("main", false, &invalid).is_err(), "{field}");
    }
}

struct Directory(PathBuf);
impl Directory {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("mcp-export-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Self(PathBuf::from(crate::clean_path(
            &dir.canonicalize().unwrap(),
        )))
    }
    fn target(&self) -> Target {
        let path = self.0.join("试剪成片.mp4");
        let directory = delivery_profile::mcp_destination(&path).unwrap();
        Target {
            path,
            directory,
            call: Uuid::new_v4(),
            scope: scope(),
            #[cfg(windows)]
            peer: None,
        }
    }
}
impl Drop for Directory {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn verified_movie_is_published_exclusively_and_staging_is_reclaimed() {
    let root = Directory::new();
    let target = root.target();
    let source = root.0.join("render.mp4");
    fs::write(&source, b"verified movie").unwrap();
    let digest = crate::media_sha256(&source).unwrap();
    assert!(target.stage(&source, &"0".repeat(64), || Ok(())).is_err());
    let movie = target.stage(&source, &digest, || Ok(())).unwrap();
    assert!(!target.path().exists());
    fs::write(target.path(), b"existing").unwrap();
    assert!(target.publish_file(&movie).is_err());
    assert_eq!(fs::read(target.path()).unwrap(), b"existing");
    fs::remove_file(target.path()).unwrap();
    target.publish_file(&movie).unwrap();
    drop(movie);
    assert!(crate::movie_receipt::matches_movie(target.path(), &digest).unwrap());
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 2);
    assert!(delivery_profile::mcp_destination(target.path()).is_err());
}

#[test]
fn local_paths_never_add_a_suffix_or_accept_aliases() {
    let root = Directory::new();
    for name in [
        "CON.mp4",
        "file",
        "file.mov",
        "file.mp4.exe",
        "file.mp4.",
        "missing/file.mp4",
        "./file.mp4",
        "../file.mp4",
    ] {
        assert!(
            delivery_profile::mcp_destination(&root.0.join(name)).is_err(),
            "{name}"
        );
    }
    assert!(delivery_profile::mcp_destination(Path::new("result.mp4")).is_err());
}

#[cfg(unix)]
#[test]
fn directory_substitution_and_dangling_links_cannot_redirect_publication() {
    use std::os::unix::fs::symlink;
    let outer = Directory::new();
    let real = outer.0.join("real");
    let alias = outer.0.join("alias");
    fs::create_dir(&real).unwrap();
    symlink(&real, &alias).unwrap();
    assert!(delivery_profile::mcp_destination(&alias.join("movie.mp4")).is_err());
    let output = real.join("movie.mp4");
    let directory = delivery_profile::mcp_destination(&output).unwrap();
    let target = Target {
        path: output,
        directory,
        call: Uuid::new_v4(),
        scope: scope(),
    };
    let source = outer.0.join("source.mp4");
    fs::write(&source, b"verified movie").unwrap();
    let movie = target
        .stage(&source, &crate::media_sha256(&source).unwrap(), || Ok(()))
        .unwrap();
    let missing = outer.0.join("not-created");
    symlink(&missing, target.path()).unwrap();
    assert!(delivery_profile::mcp_destination(target.path()).is_err());
    assert!(target.publish_file(&movie).is_err());
    assert!(!missing.exists());
    assert_eq!(fs::read_link(target.path()).unwrap(), missing);
    fs::remove_file(target.path()).unwrap();
    let old = outer.0.join("old");
    fs::rename(&real, &old).unwrap();
    fs::create_dir(&real).unwrap();
    assert!(target.publish_file(&movie).is_err());
    drop(movie);
    assert!(!target.path().exists());
    assert_eq!(fs::read_dir(old).unwrap().count(), 0);
}

#[test]
fn expired_unclaimed_acceptance_cannot_be_replayed() {
    let scope = scope();
    let mut exports = Requests::default();
    let root = Directory::new();
    let output = root.0.join("movie.mp4");
    let path = output.to_str().unwrap();
    let call = Uuid::new_v4();
    let now = Instant::now();
    observe(
        Some(&mut exports),
        call,
        &request(&scope, path),
        now + Duration::from_secs(1),
    )
    .unwrap();
    exports.confirm(call, Some((scope.operation_id, scope.job_id)), now);
    exports.accepted.as_mut().unwrap().1 = now;
    assert!(exports.take(&scope, path).is_err());
    assert!(exports.accepted.is_none());
}

#[test]
fn exchanged_directory_before_claim_invalidates_the_request_permanently() {
    let root = Directory::new();
    let parent = root.0.join("selected");
    let renamed = root.0.join("renamed");
    fs::create_dir(&parent).unwrap();
    let path = parent.join("movie.mp4");
    let path = path.to_str().unwrap();
    let scope = scope();
    let mut exports = Requests::default();
    let call = Uuid::new_v4();
    let now = Instant::now();
    observe(
        Some(&mut exports),
        call,
        &request(&scope, path),
        now + Duration::from_secs(3),
    )
    .unwrap();
    exports.confirm(call, Some((scope.operation_id, scope.job_id)), now);
    fs::rename(&parent, &renamed).unwrap();
    fs::create_dir(&parent).unwrap();
    assert!(exports.take(&scope, path).is_err());
    fs::remove_dir(&parent).unwrap();
    fs::rename(&renamed, &parent).unwrap();
    assert!(exports.take(&scope, path).is_err());
}

#[test]
fn cancellation_and_startup_errors_leave_no_export_or_temporary_copy() {
    use std::cell::Cell;
    let root = Directory::new();
    let target = root.target();
    let path = root.0.join("task");
    let source = path.join("movie.mp4");
    {
        let _task = RenderDirectory::create(&path).unwrap();
        assert!(RenderDirectory::create(&path).is_err());
        let file = File::create(&source).unwrap();
        file.set_len(5 * 1024 * 1024).unwrap();
        drop(file);
        for copying in [true, false] {
            let count = Cell::new(0);
            let check = || {
                count.set(count.get() + 1);
                if count.get() == 3 {
                    return Err("取消".to_owned());
                }
                Ok(())
            };
            let result = if copying {
                Publication::copy_to_volume(
                    grant::open_storage_file(&root.0).unwrap(),
                    File::open(&source).unwrap(),
                    &check,
                )
            } else {
                target.stage(&source, &crate::media_sha256(&source).unwrap(), check)
            };
            assert_eq!(result.err().as_deref(), Some("取消"));
            assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
            assert!(!target.path().exists());
        }
    }
    assert!(!path.exists());
    let guard = RenderDirectory::create(&path).unwrap();
    fs::rename(&path, root.0.join("original")).unwrap();
    fs::create_dir(&path).unwrap();
    fs::write(&source, b"replacement").unwrap();
    drop(guard);
    assert_eq!(fs::read(source).unwrap(), b"replacement");
}

#[test]
fn staged_copy_is_removed_and_changed_movie_cannot_be_published() {
    let root = Directory::new();
    let target = root.target();
    let source = root.0.join("render.mp4");
    fs::write(&source, b"verified").unwrap();
    let file = Publication::copy_to_volume(
        grant::open_storage_file(&root.0).unwrap(),
        File::open(&source).unwrap(),
        &|| Ok(()),
    )
    .unwrap();
    #[cfg(target_os = "macos")]
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
    target.publish_file(&file).unwrap();
    drop(file);
    assert_eq!(fs::read(target.path()).unwrap(), b"verified");
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 2);
    fs::remove_file(target.path()).unwrap();
    let file = Publication::copy_to_volume(
        grant::open_storage_file(&root.0).unwrap(),
        File::open(&source).unwrap(),
        &|| Ok(()),
    )
    .unwrap();
    file.output.set_len(0).unwrap();
    assert!(target.publish_file(&file).is_err());
    drop(file);
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
    assert!(!target.path().exists());
}
