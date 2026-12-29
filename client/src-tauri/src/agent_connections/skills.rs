//! 用普通文件安装可选技能，Windows 无需管理员权限。用户修改过的副本保留原样。
use super::{config, Locations, Registry, UNAVAILABLE};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
const NAMES: [&str; 3] = ["talking-fine-cut", "video-review", "drama-trailer-montage"];
fn files(name: &str) -> &'static [&'static str] {
    if name == "drama-trailer-montage" {
        &[
            "SKILL.md",
            "package.json",
            "references/capabilities.json",
            "references/headless.json",
            "references/rules.md",
        ]
    } else {
        &[
            "SKILL.md",
            "package.json",
            "references/capabilities.json",
            "references/headless.json",
        ]
    }
}
fn folder(loc: &Locations, name: &str) -> PathBuf {
    loc.home.join(".agents/skills").join(name)
}
fn digest(root: &Path, name: &str) -> Option<String> {
    let mut hash = Sha256::new();
    for file in files(name) {
        let content = config::read(&root.join(file)).ok()??;
        hash.update(file.as_bytes());
        hash.update((content.len() as u64).to_le_bytes());
        hash.update(content.as_bytes());
    }
    Some(format!("{:x}", hash.finalize()))
}
fn owned(loc: &Locations, registry: &Registry, name: &str) -> bool {
    registry
        .skills
        .get(name)
        .is_some_and(|hash| digest(&folder(loc, name), name).as_ref() == Some(hash))
}
pub(super) fn status(loc: &Locations, registry: &Registry) -> &'static str {
    if NAMES.iter().all(|name| owned(loc, registry, name)) {
        "managed"
    } else if NAMES
        .iter()
        .any(|name| fs::symlink_metadata(folder(loc, name)).is_ok())
    {
        "existing"
    } else {
        "absent"
    }
}
pub(super) fn install(
    loc: &Locations,
    registry: &mut Registry,
    update_only: bool,
) -> Result<(), String> {
    for name in NAMES {
        let target = folder(loc, name);
        let managed = owned(loc, registry, name);
        if !managed && (update_only || fs::symlink_metadata(&target).is_ok()) {
            continue;
        }
        let source = loc.skills.join(name);
        let expected = digest(&source, name).ok_or("随包技能不完整，客户端连接已保留。")?;
        if managed && registry.skills[name] == expected {
            continue;
        }
        for file in files(name) {
            let path = target.join(file);
            let content = config::read(&source.join(file))
                .map_err(|_| UNAVAILABLE)?
                .ok_or(UNAVAILABLE)?;
            let previous = config::read(&path).map_err(|_| UNAVAILABLE)?;
            if !managed && previous.is_some() {
                return Err(UNAVAILABLE.into());
            }
            if previous.as_deref() != Some(&content) {
                config::replace(&path, previous.as_deref(), &content).map_err(|_| UNAVAILABLE)?;
            }
        }
        if digest(&target, name) != Some(expected.clone()) {
            return Err(UNAVAILABLE.into());
        }
        registry.skills.insert(name.into(), expected);
        registry.save(loc)?;
    }
    Ok(())
}
pub(super) fn remove(loc: &Locations, registry: &mut Registry) -> Result<(), String> {
    for name in NAMES {
        if owned(loc, registry, name) {
            let target = folder(loc, name);
            for file in files(name) {
                fs::remove_file(target.join(file)).map_err(|_| UNAVAILABLE)?;
            }
            // 仅尝试移除空目录，用户增加的文件和子目录仍保留。
            let _ = fs::remove_dir(target.join("references"));
            let _ = fs::remove_dir(target);
        }
        registry.skills.remove(name);
    }
    registry.save(loc)
}
