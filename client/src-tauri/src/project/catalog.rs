//! 验证可迁移的素材组织元数据，拒绝路径和无效素材引用。
use super::ProjectAsset;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const INVALID: &str = "工程素材箱、标签或智能筛选无效。";
const UNFILED: &str = "__unfiled__";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Catalog {
    bins: Vec<Bin>,
    entries: BTreeMap<String, Entry>,
    collections: Vec<Collection>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bin {
    id: String,
    name: String,
    parent_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    bin_id: Option<String>,
    tags: Vec<String>,
    favorite: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Collection {
    id: String,
    name: String,
    filter: Filter,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    query: String,
    kind: String,
    status: String,
    on_timeline: String,
    bin_id: String,
    tag: String,
    favorite: bool,
}
fn identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !matches!(id, UNFILED | "__proto__" | "constructor" | "prototype")
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}
fn text(value: &str, limit: usize, allow_empty: bool) -> bool {
    (allow_empty || !value.is_empty()) && value == value.trim() && value.chars().count() <= limit &&
        !value.chars().any(|ch| ch.is_control() || matches!(ch, '/'|'\\'|'／'|'＼'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}')) &&
        !value.as_bytes().get(..2).is_some_and(|prefix| prefix[0].is_ascii_alphabetic() && prefix[1] == b':')
}
pub(super) fn validate(raw: &Value, assets: &BTreeMap<String, ProjectAsset>) -> Result<(), String> {
    let Catalog {
        bins,
        entries,
        collections,
    } = Catalog::deserialize(raw).map_err(|_| INVALID)?;
    if bins.len() > 128 || entries.len() > 1024 || collections.len() > 64 {
        return Err(INVALID.into());
    }
    let mut bin_ids = BTreeMap::new();
    let mut sibling_names = BTreeSet::new();
    for bin in &bins {
        if !identifier(&bin.id)
            || !text(&bin.name, 64, false)
            || bin_ids
                .insert(bin.id.as_str(), bin.parent_id.as_deref())
                .is_some()
            || !sibling_names.insert((bin.parent_id.as_deref(), bin.name.to_lowercase()))
        {
            return Err(INVALID.into());
        }
    }
    for bin in &bins {
        let mut current = bin.parent_id.as_deref();
        for _ in 1..8 {
            let Some(parent) = current else {
                break;
            };
            current = *bin_ids.get(parent).ok_or(INVALID)?;
        }
        if current.is_some() {
            return Err(INVALID.into());
        }
    }
    let allowed: BTreeSet<_> = assets
        .values()
        .map(|asset| asset.asset_id.as_str())
        .collect();
    for (id, entry) in &entries {
        let mut tags = BTreeSet::new();
        if !allowed.contains(id.as_str())
            || entry
                .bin_id
                .as_deref()
                .is_some_and(|id| !bin_ids.contains_key(id))
            || entry.tags.len() > 16
            || entry
                .tags
                .iter()
                .any(|tag| !text(tag, 32, false) || !tags.insert(tag.to_lowercase()))
            || (!entry.favorite && entry.tags.is_empty() && entry.bin_id.is_none())
        {
            return Err(INVALID.into());
        }
    }
    let mut collection_ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    for Collection {
        id,
        name,
        filter:
            Filter {
                query,
                kind,
                status,
                on_timeline,
                bin_id,
                tag,
                favorite: _favorite,
            },
    } in &collections
    {
        if !identifier(id)
            || !text(name, 64, false)
            || !collection_ids.insert(id)
            || !names.insert(name.to_lowercase())
            || !text(query, 200, true)
            || !text(tag, 32, true)
            || !matches!(kind.as_str(), "all" | "video" | "audio" | "image")
            || !matches!(status.as_str(), "all" | "ready" | "missing")
            || !matches!(on_timeline.as_str(), "all" | "yes" | "no")
            || (!matches!(bin_id.as_str(), "" | UNFILED) && !bin_ids.contains_key(bin_id.as_str()))
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}
