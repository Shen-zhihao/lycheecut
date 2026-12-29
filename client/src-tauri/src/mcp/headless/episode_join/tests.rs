use super::*;
use std::{fs, process::Command};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn join_episodes_preserves_order_canvas_and_audio() {
    let fixture = Fixture(
        std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(Uuid::new_v4().to_string()),
    );
    fs::create_dir(&fixture.0).unwrap();
    let source = fixture.0.join("测试剧");
    let work = fixture.0.join("workspace");
    for dir in [&source, &work] {
        fs::create_dir(dir).unwrap()
    }
    for child in ["media", "projects", "staging", "cache"] {
        fs::create_dir(work.join(child)).unwrap();
    }
    fs::write(
        work.join(".likeai-workspace.json"),
        "lycheecut-workspace-v1",
    )
    .unwrap();
    let config: StorageConfig =
        serde_json::from_value(json!({"schema_version":1,"active_root":work,"previous_roots":[]}))
            .unwrap();
    let input = PinnedObject::pin(&source, true).unwrap();
    let output = PinnedObject::pin(&fixture.0, true).unwrap();
    let access = Access {
        phone: None,
        owner: "alice".into(),
        roots: vec![config.active_root.clone()],
        source: source.clone(),
        source_id: input.identity().clone(),
        output: fixture.0.clone(),
        output_id: output.identity().clone(),
        generation: Uuid::new_v4(),
    };
    let mut request = Join {
        device_id: None,
        generation: access.generation,
        first: 4,
        last: 8,
        parent: true,
        same_folder: false,
        operation_id: Uuid::new_v4(),
    };
    assert!(episodes(&input, 4, 8).is_err());
    assert!(episodes(&input, 8, 4).is_err());
    assert_eq!(canvas(Some((480, 854))).unwrap(), (1080, 1920));
    for index in (4..=8).rev() {
        let file = source.join(format!("剧-第{index:02}集-标题-480p.mp4"));
        assert!(Command::new("ffmpeg")
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=144x256:r=24:d=0.5",
                "-f",
                "lavfi",
                "-i",
                &format!("sine=f={index}00:d=0.5"),
                "-c:v",
                "libx264",
                "-c:a",
                "aac"
            ])
            .arg(file)
            .status()
            .unwrap()
            .success());
    }
    let duplicate = source.join("第4集.mp4");
    fs::write(&duplicate, b"").unwrap();
    assert!(episodes(&input, 4, 8).unwrap_err().contains("多个版本"));
    fs::remove_file(duplicate).unwrap();
    request.device_id = Some(Uuid::new_v4());
    assert_eq!(
        execute(
            &config,
            &access,
            &request,
            || true,
            || false,
            || Ok(()),
            |_| {}
        )
        .unwrap_err(),
        DENIED
    );
    request.device_id = None;
    let run = |active: bool| {
        execute(
            &config,
            &access,
            &request,
            move || active,
            || !active,
            || Ok(()),
            |_| {},
        )
    };
    assert_eq!(run(false).unwrap_err(), STOPPED);
    let result = run(true).unwrap();
    assert_eq!(result["frames"], 75);
    assert_eq!(result["fullDecode"], true);
    let movie = PathBuf::from(result["path"].as_str().unwrap());
    assert_eq!(movie.parent(), Some(fixture.0.as_path()));
    let probe = Command::new("ffprobe")
        .args(["-v", "error", "-of", "json", "-show_streams"])
        .arg(&movie)
        .output()
        .unwrap();
    let streams: Value = serde_json::from_slice(&probe.stdout).unwrap();
    assert_eq!(streams["streams"][0]["height"], 1920);
    assert_eq!(streams["streams"][1]["codec_type"], "audio");
    let saved = Document::load(
        &config,
        "alice",
        result["id"].as_str().unwrap(),
        result["revision"].as_str().unwrap(),
    )
    .unwrap();
    for (index, clip) in saved.timeline().unwrap()["clips"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let file = &saved.assets()[clip["asset"].as_str().unwrap()];
        assert!(file.name.contains(&format!("第{:02}集", index + 4)));
    }
    assert!(run(true).is_err());
    assert_eq!(
        fs::read_dir(work.join("projects"))
            .unwrap()
            .filter(|entry| entry.as_ref().unwrap().file_name() != "backups")
            .count(),
        1
    );
    assert_eq!(fs::read_dir(work.join("staging")).unwrap().count(), 0);
    assert_eq!(fs::read_dir(work.join("cache")).unwrap().count(), 0);
}
