//! 实录可重建。工程仅保存摘要引用，缓存按工作区归属、识别版本和素材内容隔离。
use crate::storage;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

const VERSION: &str = "whisper.cpp-v1.9.6-small-q5_1-auto-dtw-1";
const MAX_ENTRY: usize = 8_000_000;
const MAX_TOTAL: usize = 32_000_000;

fn key(owner: &str, asset: &str, data: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(json!([VERSION, owner, asset]).to_string());
    hash.update(data);
    format!("{:x}", hash.finalize())
}

pub fn owner_directory(owner: &str) -> String {
    format!("speech-{:x}", Sha256::digest(owner.as_bytes()))
}

fn folder(cache: &Path, owner: &str, create: bool) -> Result<PathBuf, String> {
    let path = cache.join(owner_directory(owner));
    if create && !path.exists() {
        fs::create_dir(&path).map_err(|_| "无法创建实录缓存。")?;
    }
    storage::plain_path(&path)?;
    Ok(path)
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

// 保留磁盘工程仍引用的素材，包括临时离线的素材。只有已授权的素材可以写入新实录。
pub fn update(
    cache: Result<PathBuf, String>,
    owner: &str,
    retained: &HashSet<&str>,
    allowed: &HashSet<&str>,
    previous: Option<&Value>,
    mut entries: BTreeMap<String, Value>,
) -> (Option<Value>, bool) {
    let mut references = BTreeMap::new();
    if let Some(old) = previous
        .filter(|old| old["version"] == VERSION)
        .and_then(|old| old["references"].as_object())
    {
        for (asset, value) in old {
            if !retained.contains(asset.as_str()) {
                continue;
            }
            if let Some(digest) = value.as_str().filter(|digest| valid_digest(digest)) {
                references.insert(asset.clone(), digest.to_owned());
            }
        }
    }
    entries
        .retain(|asset, _| allowed.contains(asset.as_str()) && retained.contains(asset.as_str()));
    let mut incomplete = false;
    if !entries.is_empty() {
        match cache.and_then(|path| save(&path, owner, &references, entries)) {
            Ok(fresh) => references.extend(fresh),
            Err(_) => incomplete = true,
        }
    }
    let manifest =
        (!references.is_empty()).then(|| json!({"version": VERSION, "references": references}));
    (manifest, incomplete)
}

fn save(
    cache: &Path,
    owner: &str,
    previous: &BTreeMap<String, String>,
    entries: BTreeMap<String, Value>,
) -> Result<BTreeMap<String, String>, String> {
    let dir = folder(cache, owner, true)?;
    let mut references = BTreeMap::new();
    // 新旧引用共用工程容量。将被更新的素材只计算新版本。
    let mut total = 0;
    for (asset, digest) in previous {
        if entries.contains_key(asset) {
            continue;
        }
        let path = dir.join(format!("{digest}.json"));
        if storage::plain_path(&path).is_err() {
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.is_file() && meta.len() <= MAX_ENTRY as u64 {
            total += meta.len() as usize;
        }
    }
    for (asset, source) in entries {
        let data = serde_json::to_vec(&source).map_err(|_| "实录无法序列化。")?;
        total += data.len();
        if data.len() > MAX_ENTRY || total > MAX_TOTAL {
            return Err("实录缓存过大。".into());
        }
        let digest = key(owner, &asset, &data);
        let path = dir.join(format!("{digest}.json"));
        storage::atomic_write(&path, &data)?;
        references.insert(asset, digest);
    }
    Ok(references)
}

pub fn load(
    cache: &Path,
    owner: &str,
    allowed: &HashSet<&str>,
    manifest: &Value,
) -> (BTreeMap<String, Value>, bool) {
    let mut entries = BTreeMap::new();
    if manifest.is_null() {
        return (entries, false);
    }
    let Some(refs) = manifest["references"]
        .as_object()
        .filter(|_| manifest["version"] == VERSION)
    else {
        return (entries, true);
    };
    let mut total = 0;
    for (asset, digest) in refs {
        let Some(digest) = digest.as_str().filter(|digest| valid_digest(digest)) else {
            continue;
        };
        if !allowed.contains(asset.as_str()) {
            continue;
        }
        let Ok(dir) = folder(cache, owner, false) else {
            break;
        };
        let path = dir.join(format!("{digest}.json"));
        if storage::plain_path(&path).is_err()
            || !fs::metadata(&path)
                .is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_ENTRY as u64)
        {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        total += bytes.len();
        if total > MAX_TOTAL {
            break;
        }
        if key(owner, asset, &bytes) != digest {
            continue;
        }
        if let Ok(data) = serde_json::from_slice(&bytes) {
            entries.insert(asset.clone(), data);
        }
    }
    // 素材离线或已移除的引用不参与完整性判断，避免把正常跳过误报为缓存缺失。
    let expected = refs
        .keys()
        .filter(|asset| allowed.contains(asset.as_str()))
        .count();
    let incomplete = entries.len() != expected;
    (entries, incomplete)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn speech_is_bound_to_saved_version_account_and_asset() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let sha = "a".repeat(64);
        let allowed = HashSet::from([sha.as_str()]);
        let save_line = |text| {
            update(
                Ok(dir.clone()),
                "alice",
                &allowed,
                &allowed,
                None,
                BTreeMap::from([(sha.clone(), json!({"text":text}))]),
            )
            .0
            .unwrap()
        };
        let first = save_line("三十");
        let other = save_line("十三");
        assert_ne!(first, other);
        assert!(!first.to_string().contains("三十"));
        assert_eq!(
            load(&dir, "alice", &allowed, &first).0[&sha]["text"],
            "三十"
        );
        assert_eq!(
            load(&dir, "alice", &allowed, &other).0[&sha]["text"],
            "十三"
        );
        assert!(load(&dir, "bob", &allowed, &first).0.is_empty());
        assert!(load(&dir, "alice", &HashSet::new(), &first).0.is_empty());
        let path = folder(&dir, "alice", false).unwrap().join(format!(
            "{}.json",
            first["references"][&sha].as_str().unwrap()
        ));
        fs::write(&path, b"{}").unwrap();
        assert!(load(&dir, "alice", &allowed, &first).1);
        fs::remove_file(path).unwrap();
        assert!(load(&dir, "alice", &allowed, &first).1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn previous_whisper_model_manifest_is_not_restored() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let sha = "a".repeat(64);
        let allowed = HashSet::from([sha.as_str()]);
        let current = update(
            Ok(dir.clone()),
            "alice",
            &allowed,
            &allowed,
            None,
            BTreeMap::from([(sha.clone(), json!({"text":"新实录"}))]),
        )
        .0
        .unwrap();
        let mut previous = current.clone();
        previous["version"] = json!("whisper.cpp-v1.9.6-base-auto-1");
        assert!(load(&dir, "alice", &allowed, &previous).0.is_empty());
        let (manifest, _) = update(
            Ok(dir.clone()),
            "alice",
            &allowed,
            &HashSet::new(),
            Some(&previous),
            BTreeMap::new(),
        );
        assert!(manifest.is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
