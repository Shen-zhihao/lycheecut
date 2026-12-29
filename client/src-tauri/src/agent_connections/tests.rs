use super::*;
use std::path::Path;
struct Sandbox(PathBuf);
impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn setup() -> (Sandbox, Locations) {
    let root = env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    let home = root.join("home");
    let locations = Locations {
        data: root.join("app"),
        code: home.join("Code/User"),
        codex: home.join(".codex"),
        claude: home.join(".claude.json"),
        executable: root
            .join("剪辑 Tools/LycheeCut")
            .to_string_lossy()
            .into_owned(),
        skills: root.join("skills"),
        installed: HOSTS.into_iter().collect(),
        home,
    };
    (Sandbox(root), locations)
}
fn write(path: &Path, bytes: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}
fn desktop() -> Route {
    Route::Desktop {
        edit: false,
        script: false,
        history: false,
        import: false,
        output: false,
    }
}
#[test]
fn five_clients_use_one_service_and_keep_existing_keys_and_comments() {
    let (_root, loc) = setup();
    let mut registry = Registry::default();
    for host in HOSTS {
        let path = loc.path(host);
        let source = match host {
            Host::Codex => {
                "# retain\n[features]\nexample = true\n[mcp_servers.other]\ncommand = 'keep'\n"
            }
            Host::Vscode => {
                "{\n // retain\n \"servers\":{\"other\":{\"command\":\"keep\"},}, \"inputs\":[],\n}"
            }
            _ => r#"{"value":"retain","mcpServers":{"other":{"command":"keep"}}}"#,
        };
        write(&path, source);
        registry.register(&loc, host, desktop()).unwrap();
        let saved = fs::read_to_string(&path).unwrap();
        assert!(
            saved.contains("retain")
                && saved.contains("keep")
                && saved.contains("--agent")
                && !saved.contains(LEGACY_NAME)
        );
        let entry = Profile::load(host, path.clone()).unwrap().entry.unwrap();
        let receipt = Registry::load(&loc.file()).unwrap();
        assert!(receipt.links[&host].owns(&entry));
        assert!(!fs::read_to_string(loc.file())
            .unwrap()
            .contains(&entry.key.to_string()));
        registry.register(&loc, host, desktop()).unwrap();
        assert_eq!(saved, fs::read_to_string(&path).unwrap());
        registry.disconnect(&loc, host).unwrap();
        let kept = fs::read_to_string(&path).unwrap();
        assert!(
            kept.contains("keep") && kept.contains("retain") && !kept.contains(KEY),
            "{host:?}"
        );
    }
}
const LEGACY_NAME: &str = "lycheecut-headless";

#[test]
fn auto_discovery_waits_for_consent_and_never_grants_or_reenables_opt_outs() {
    let (_root, mut loc) = setup();
    let mut registry = Registry::default();
    loc.installed = BTreeSet::from([Host::Cursor]);
    registry.maintain(&loc).unwrap();
    assert!(!loc.path(Host::Cursor).exists());
    registry.automatic = Some(true);
    registry.maintain(&loc).unwrap();
    assert_eq!(registry.links.len(), 1);
    assert_eq!(registry.links[&Host::Cursor].route, Route::Pending);
    assert!(!Route::Pending.allows("list_assets"));
    loc.installed.insert(Host::Vscode);
    registry.disconnect(&loc, Host::Cursor).unwrap();
    registry.maintain(&loc).unwrap();
    assert!(registry.links.contains_key(&Host::Vscode));
    assert!(!registry.links.contains_key(&Host::Cursor));
    fs::remove_file(loc.path(Host::Vscode)).unwrap();
    registry.maintain(&loc).unwrap();
    registry.maintain(&loc).unwrap();
    assert!(!loc.path(Host::Vscode).exists());
}

#[test]
fn conflict_invalid_duplicate_or_manually_edited_entries_are_never_replaced() {
    let (_root, loc) = setup();
    let mut registry = Registry::default();
    let path = loc.path(Host::Cursor);
    for source in [
        "{",
        "[]",
        r#"{"mcpServers":[]}"#,
        r#"{"mcpServers":{"lycheecut":{"command":"own"}}}"#,
        r#"{"mcpServers":{"lycheecut-headless":{}}}"#,
        r#"{"mcpServers":{},"mcpServers":{}}"#,
    ] {
        write(&path, source);
        assert!(
            registry.register(&loc, Host::Cursor, desktop()).is_err(),
            "{source}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
    }
    write(&path, "{}");
    registry.register(&loc, Host::Cursor, desktop()).unwrap();
    let user = fs::read_to_string(&path)
        .unwrap()
        .replace("--agent", "--manual");
    write(&path, &user);
    registry.disconnect_all(&loc).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), user);
    assert!(registry.links.is_empty());
}

#[test]
fn credential_is_scoped_and_old_connections_expire_on_route_change_or_disconnect() {
    let (_root, loc) = setup();
    let mut registry = Registry::default();
    let host = Host::Gemini;
    registry.register(&loc, host, desktop()).unwrap();
    let token = Profile::load(host, loc.path(host))
        .unwrap()
        .entry
        .unwrap()
        .key
        .to_string();
    let resolve =
        |key: &str| runtime::Active::resolve(&loc.file(), Path::new(&loc.executable), key);
    assert!(resolve("codex").is_none() && resolve(&Uuid::new_v4().to_string()).is_none());
    let active = resolve(&token).unwrap();
    assert!(active.live());
    assert!(
        desktop().allows("read_timeline")
            && !desktop().allows("request_export")
            && !desktop().allows("read_script")
    );
    registry
        .register(
            &loc,
            host,
            Route::Account {
                generation: Uuid::new_v4(),
            },
        )
        .unwrap();
    assert!(!active.live() && resolve(&token).is_none());
    let token = Profile::load(host, loc.path(host))
        .unwrap()
        .entry
        .unwrap()
        .key
        .to_string();
    let account = resolve(&token).unwrap();
    registry.disconnect(&loc, host).unwrap();
    assert!(!account.live());
}

#[test]
fn unchanged_managed_entry_moves_with_the_application_and_unrelated_services_survive() {
    let (_root, mut loc) = setup();
    let mut registry = Registry::default();
    let host = Host::Codex;
    registry.register(&loc, host, desktop()).unwrap();
    loc.executable.push_str("-new");
    registry.maintain(&loc).unwrap();
    assert_eq!(
        Profile::load(host, loc.path(host))
            .unwrap()
            .entry
            .unwrap()
            .command,
        loc.executable
    );
    let mut source = fs::read_to_string(loc.path(host)).unwrap();
    source.push_str("\n[mcp_servers.custom]\ncommand='keep'\n");
    write(&loc.path(host), &source);
    registry.disconnect_all(&loc).unwrap();
    assert!(fs::read_to_string(loc.path(host)).unwrap().contains("keep"));
}

#[cfg(unix)]
#[test]
fn linked_config_is_not_followed_and_stale_read_cannot_clobber_a_concurrent_edit() {
    let (root, loc) = setup();
    let path = loc.path(Host::Claude);
    let other = root.0.join("secret.json");
    write(&other, "{}");
    fs::create_dir_all(&loc.home).unwrap();
    std::os::unix::fs::symlink(&other, &path).unwrap();
    assert!(Profile::load(Host::Claude, path.clone()).is_err());
    fs::remove_file(&path).unwrap();
    write(&path, "{}");
    let profile = Profile::load(Host::Claude, path.clone()).unwrap();
    write(&path, "{\"unrelated\":true}");
    assert!(profile
        .write(Some(&Entry {
            command: loc.executable,
            key: Uuid::new_v4()
        }))
        .is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{\"unrelated\":true}");
}

#[test]
fn editing_does_not_imply_file_access_script_or_history() {
    let route = Route::Desktop {
        edit: true,
        script: false,
        history: false,
        import: false,
        output: false,
    };
    assert!(route.allows("request_save_project"));
    for tool in [
        "request_import_media",
        "request_local_media_import",
        "request_export",
        "verify_export",
        "read_script",
        "read_word_timings",
        "find_transcript",
        "preview_timeline",
        "get_operation_receipt",
    ] {
        assert!(!route.allows(tool), "{tool}");
    }
    let data = json!({"actions":[{"name":"get_edit_context","version":1},{"name":"read_word_timings","version":1},{"name":"request_save_project","version":1}]});
    let mut response =
        json!({"structuredContent":data,"content":[{"type":"text","text":data.to_string()}]});
    runtime::filter_desktop(&route, &mut response);
    assert_eq!(
        response["structuredContent"]["actions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        response["content"][0]["text"],
        response["structuredContent"].to_string()
    );
}

#[cfg(target_os = "macos")]
#[test]
fn offline_workspaces_are_per_client_and_renew_in_place() {
    let (_root, loc) = setup();
    let mut registry = Registry::default();
    for host in [Host::Cursor, Host::Gemini] {
        let route = crate::mcp::headless::local::connect(&loc.data, None, &[]).unwrap();
        registry.register(&loc, host, route).unwrap();
    }
    let id = registry.local[&Host::Cursor];
    assert_ne!(id, registry.local[&Host::Gemini]);
    let previous = registry.links[&Host::Cursor].clone();
    let updated =
        crate::mcp::headless::local::connect(&loc.data, Some(id), &["--edit".into()]).unwrap();
    registry.register(&loc, Host::Cursor, updated).unwrap();
    assert_ne!(previous.route, registry.links[&Host::Cursor].route);
    registry.disconnect(&loc, Host::Cursor).unwrap();
    assert!(loc
        .data
        .join("local-mcp")
        .join(id.to_string())
        .join("workspace")
        .exists());
    assert!(registry.links.contains_key(&Host::Gemini));
}

#[test]
fn skills_preserve_preexisting_and_user_modified_files() {
    let (_root, loc) = setup();
    let mut registry = Registry::default();
    for name in ["talking-fine-cut", "video-review", "drama-trailer-montage"] {
        for file in [
            "SKILL.md",
            "package.json",
            "references/capabilities.json",
            "references/headless.json",
            "references/rules.md",
        ] {
            write(&loc.skills.join(name).join(file), "bundled");
        }
    }
    let shared = loc.home.join(".agents/skills");
    write(&shared.join("talking-fine-cut/SKILL.md"), "original");
    skills::install(&loc, &mut registry, false).unwrap();
    assert!(!registry.skills.contains_key("talking-fine-cut"));
    assert!(registry.skills.contains_key("video-review"));
    write(&shared.join("video-review/SKILL.md"), "edited");
    registry.disconnect_all(&loc).unwrap();
    assert_eq!(
        fs::read_to_string(shared.join("video-review/SKILL.md")).unwrap(),
        "edited"
    );
    assert_eq!(
        fs::read_to_string(shared.join("talking-fine-cut/SKILL.md")).unwrap(),
        "original"
    );
    assert!(!shared.join("drama-trailer-montage").exists());
}
