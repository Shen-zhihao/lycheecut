//! 仅修改目标客户端用户配置中的 lycheecut 条目。其他服务和注释留在原处。
use super::{Host, KEY, SERVICE};
use jsonc_parser::{
    cst::{CstInputValue, CstObject, CstRootNode},
    ParseOptions,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, Item, Table};
use uuid::Uuid;

const LEGACY: &str = "lycheecut-headless";
const ARGS: [&str; 2] = ["--stdio", "--agent"];

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Entry {
    pub command: String,
    pub key: Uuid,
}

pub(super) struct Profile {
    path: PathBuf,
    original: Option<String>,
    format: Format,
    pub entry: Option<Entry>,
    pub conflict: bool,
}

enum Format {
    Toml(DocumentMut),
    Json(CstRootNode, &'static str, bool),
}

fn parse_entry(raw: Value, explicit: bool) -> Option<Entry> {
    let command = raw.get("command")?.as_str()?.to_owned();
    let key: Uuid = raw.get("env")?.get(KEY)?.as_str()?.parse().ok()?;
    if key.is_nil() || !Path::new(&command).is_absolute() {
        return None;
    }
    let mut expected = json!({"command":command,"args":ARGS,"env":{(KEY):key}});
    if explicit {
        expected["type"] = json!("stdio");
    }
    (expected == raw).then_some(Entry { command, key })
}

fn toml_entry(item: &Item) -> Option<Entry> {
    let fields = item.as_table_like()?;
    let env = fields.get("env")?.as_table_like()?;
    let args = fields.get("args")?.as_array()?;
    if fields.len() != 3 || env.len() != 1 || args.len() != 2 {
        return None;
    }
    parse_entry(
        json!({
            "command":fields.get("command")?.as_str()?,
            "args":[args.get(0)?.as_str()?,args.get(1)?.as_str()?],
            "env":{(KEY):env.get(KEY)?.as_str()?}
        }),
        false,
    )
}

fn unique(object: &CstObject, name: &str) -> Result<(), ()> {
    if object
        .properties()
        .iter()
        .filter(|p| p.decoded_name().as_deref() == Some(name))
        .count()
        > 1
    {
        Err(())
    } else {
        Ok(())
    }
}

pub(super) fn read(path: &Path) -> Result<Option<String>, ()> {
    // 不跟随配置目录或文件的符号链接，不把损坏的配置当空文件。
    for dir in path.ancestors().skip(1) {
        match fs::symlink_metadata(dir) {
            Ok(meta) if meta.is_dir() => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(()),
        }
    }
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= 16 * 1024 * 1024 => {
            fs::read_to_string(path).map(Some).map_err(|_| ())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err(()),
    }
}

impl Profile {
    pub fn load(host: Host, path: PathBuf) -> Result<Self, ()> {
        let original = read(&path)?;
        let text = original
            .as_deref()
            .unwrap_or("")
            .trim_start_matches('\u{feff}');
        let (format, entry, conflict) = if host == Host::Codex {
            let doc = text.parse::<DocumentMut>().map_err(|_| ())?;
            let servers = doc
                .get("mcp_servers")
                .map(|v| v.as_table_like().ok_or(()))
                .transpose()?;
            let old = servers.and_then(|v| v.get(SERVICE));
            let legacy = servers.is_some_and(|v| v.contains_key(LEGACY));
            let entry = old.and_then(toml_entry);
            let conflict = legacy || old.is_some() && entry.is_none();
            (Format::Toml(doc), entry, conflict)
        } else {
            let name = if host == Host::Vscode {
                "servers"
            } else {
                "mcpServers"
            };
            let explicit = matches!(host, Host::Vscode | Host::Claude);
            let options = ParseOptions {
                allow_comments: true,
                allow_trailing_commas: true,
                allow_loose_object_property_names: false,
                allow_missing_commas: false,
                allow_single_quoted_strings: false,
                allow_hexadecimal_numbers: false,
                allow_unary_plus_numbers: false,
                allow_bare_decimal_point_numbers: false,
                allow_non_finite_numbers: false,
                allow_extended_string_escapes: false,
            };
            let doc =
                CstRootNode::parse(if text.trim().is_empty() { "{}" } else { text }, &options)
                    .map_err(|_| ())?;
            let root = doc.object_value().ok_or(())?;
            unique(&root, name)?;
            let servers = root
                .get(name)
                .map(|p| p.object_value().ok_or(()))
                .transpose()?;
            let (mut entry, mut conflict) = (None, false);
            if let Some(servers) = servers {
                unique(&servers, SERVICE)?;
                conflict = servers.get(LEGACY).is_some();
                if let Some(prop) = servers.get(SERVICE) {
                    let object = prop.object_value();
                    if let Some(object) = object {
                        for field in ["type", "command", "args", "env"] {
                            unique(&object, field)?;
                        }
                        if let Some(environment) = object.object_value("env") {
                            unique(&environment, KEY)?;
                        }
                        entry = parse_entry(object.to_serde_value().ok_or(())?, explicit);
                    }
                    conflict |= entry.is_none();
                }
            }
            (Format::Json(doc, name, explicit), entry, conflict)
        };
        Ok(Self {
            path,
            original,
            format,
            entry,
            conflict,
        })
    }

    pub fn write(self, entry: Option<&Entry>) -> Result<(), ()> {
        let mut updated = match self.format {
            Format::Toml(mut doc) => {
                if !doc.contains_key("mcp_servers") {
                    let mut servers = Table::new();
                    servers.set_implicit(true);
                    doc["mcp_servers"] = Item::Table(servers);
                }
                let servers = doc
                    .get_mut("mcp_servers")
                    .and_then(Item::as_table_like_mut)
                    .ok_or(())?;
                if let Some(next) = entry {
                    let mut table = Table::new();
                    table["command"] = toml_edit::value(&next.command);
                    let args: toml_edit::Array = ARGS.into_iter().collect();
                    table["args"] = toml_edit::value(args);
                    let mut env = toml_edit::InlineTable::new();
                    env.insert(KEY, next.key.to_string().into());
                    table["env"] = toml_edit::value(env);
                    servers.insert(SERVICE, Item::Table(table));
                } else {
                    servers.remove(SERVICE);
                }
                doc.to_string()
            }
            Format::Json(doc, name, explicit) => {
                let root = doc.object_value().ok_or(())?;
                let servers = root.object_value_or_create(name).ok_or(())?;
                if let Some(next) = entry {
                    let mut fields = vec![
                        ("command".into(), CstInputValue::from(&next.command)),
                        (
                            "args".into(),
                            CstInputValue::Array(ARGS.into_iter().map(Into::into).collect()),
                        ),
                        (
                            "env".into(),
                            CstInputValue::Object(vec![(KEY.into(), next.key.to_string().into())]),
                        ),
                    ];
                    if explicit {
                        fields.push(("type".into(), "stdio".into()));
                    }
                    let input = CstInputValue::Object(fields);
                    if let Some(prop) = servers.get(SERVICE) {
                        prop.set_value(input);
                    } else {
                        servers.append(SERVICE, input);
                    }
                } else if let Some(prop) = servers.get(SERVICE) {
                    prop.remove();
                }
                doc.to_string()
            }
        };
        if self
            .original
            .as_ref()
            .is_some_and(|s| s.starts_with('\u{feff}'))
        {
            updated.insert(0, '\u{feff}');
        }
        replace(&self.path, self.original.as_deref(), &updated)
    }
}

pub(super) fn replace(path: &Path, original: Option<&str>, text: &str) -> Result<(), ()> {
    let parent = path.parent().ok_or(())?;
    fs::create_dir_all(parent).map_err(|_| ())?;
    if read(path)?.as_deref() != original {
        return Err(());
    }
    let temp = parent.join(format!(".lycheecut-{}.tmp", Uuid::new_v4()));
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut out = opts.open(&temp).map_err(|_| ())?;
    let result = (|| {
        out.write_all(text.as_bytes()).map_err(|_| ())?;
        out.sync_all().map_err(|_| ())?;
        drop(out);
        if read(path)?.as_deref() != original {
            return Err(());
        }
        if original.is_none() {
            fs::hard_link(&temp, path).map_err(|_| ())?;
            fs::remove_file(&temp).map_err(|_| ())
        } else {
            fs::rename(&temp, path).map_err(|_| ())
        }
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
