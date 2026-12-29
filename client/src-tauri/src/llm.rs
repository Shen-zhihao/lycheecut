//! 第三方大模型配置和请求代理。密钥只在原生进程和子进程之间传递，不回传到 WebView。
use crate::{llm_usage, runtime_paths, storage};
mod gateway;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Write};

const MAX_PROVIDERS: usize = 16;
const MAX_MESSAGES: usize = 24;

#[derive(Clone, Deserialize)]
pub struct SaveProvider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub provider_type: Option<String>,
    pub preset_id: Option<String>,
    pub api_key: Option<String>,
    pub enabled: bool,
}

#[derive(Clone, Deserialize)]
pub struct ChatRequest {
    pub provider_id: String,
    pub messages: Value,
    pub expected_model: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ProviderSummary {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub provider_type: String,
    pub preset_id: Option<String>,
    pub enabled: bool,
    pub has_api_key: bool,
}

#[derive(Clone, Deserialize, Serialize)]
struct Provider {
    id: String,
    name: String,
    base_url: String,
    model: String,
    #[serde(default)]
    provider_type: String,
    #[serde(default)]
    preset_id: Option<String>,
    api_key: String,
    enabled: bool,
}

fn settings_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let directory = storage::config_directory(app)?;
    Ok(directory.join("llm-providers.json"))
}

fn read_providers(app: &tauri::AppHandle) -> Result<Vec<Provider>, String> {
    let path = settings_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let metadata = fs::metadata(&path).map_err(|_| "无法读取模型配置。")?;
    if metadata.len() > 512 * 1024 {
        return Err("模型配置文件过大，请重新保存配置。".into());
    }
    let providers: Vec<Provider> =
        serde_json::from_slice(&fs::read(path).map_err(|_| "无法读取模型配置。")?)
            .map_err(|_| "模型配置文件损坏，请重新保存配置。")?;
    if providers.len() > MAX_PROVIDERS {
        return Err("模型配置数量超出上限，请删除不再使用的配置。".into());
    }
    providers.iter().try_for_each(validate_provider)?;
    Ok(providers)
}

fn write_providers(app: &tauri::AppHandle, providers: &[Provider]) -> Result<(), String> {
    if providers.len() > MAX_PROVIDERS {
        return Err("最多保存 16 个第三方模型配置。".into());
    }
    providers.iter().try_for_each(validate_provider)?;
    let path = settings_path(app)?;
    let temporary = path.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(providers).map_err(|_| "模型配置无法保存。")?;
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "无法写入模型配置。")?;
        file.write_all(&bytes).map_err(|_| "模型配置写入失败。")?;
        file.sync_all().map_err(|_| "模型配置写入失败。")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
                .map_err(|_| "无法保护模型配置文件。")?;
        }
        fs::rename(&temporary, &path).map_err(|_| "无法完成模型配置保存。")
    })()
    .map_err(str::to_owned);
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn validate_provider(provider: &Provider) -> Result<(), String> {
    if !is_id(&provider.id)
        || provider.name.trim().is_empty()
        || provider.name.chars().count() > 100
    {
        return Err("模型配置名称无效。".into());
    }
    if provider.model.trim().is_empty() || provider.model.chars().count() > 200 {
        return Err("模型名称无效。".into());
    }
    if provider.api_key.len() > 4096 || provider.api_key.chars().any(char::is_control) {
        return Err("第三方 API 密钥格式无效。".into());
    }
    let url = tauri::Url::parse(&provider.base_url).map_err(|_| "第三方 API 地址无效。")?;
    if provider.base_url.len() > 2048
        || !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("第三方 API 地址须为不含账号、参数的 HTTP(S) 地址。".into());
    }
    Ok(())
}

fn is_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn summary(provider: &Provider) -> ProviderSummary {
    ProviderSummary {
        id: provider.id.clone(),
        name: provider.name.clone(),
        base_url: provider.base_url.clone(),
        model: provider.model.clone(),
        provider_type: provider.provider_type.clone(),
        preset_id: provider.preset_id.clone(),
        enabled: provider.enabled,
        has_api_key: !provider.api_key.is_empty(),
    }
}

#[tauri::command]
pub fn list_llm_providers(app: tauri::AppHandle) -> Result<Vec<ProviderSummary>, String> {
    read_providers(&app).map(|items| items.iter().map(summary).collect())
}

fn stored(app: &tauri::AppHandle, id: &str) -> Result<Provider, String> {
    if !is_id(id) {
        return Err("模型配置编号无效。".into());
    }
    read_providers(app)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "模型配置不存在。".into())
}

#[tauri::command]
pub async fn list_llm_models(
    app: tauri::AppHandle,
    provider_id: String,
    api_key: Option<String>,
    base_url: Option<String>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut provider = if api_key.is_some() {
            Provider {
                id: provider_id,
                name: "新连接".into(),
                model: "auto".into(),
                provider_type: "cloud".into(),
                preset_id: None,
                base_url: String::new(),
                api_key: String::new(),
                enabled: true,
            }
        } else {
            stored(&app, &provider_id)?
        };
        if let Some(key) = api_key {
            provider.api_key = key.trim().into();
            provider.base_url = base_url
                .ok_or("请先选择服务商。")?
                .trim_end_matches('/')
                .into();
            if provider.api_key.is_empty() || !provider.base_url.starts_with("https://") {
                return Err("请输入有效密钥并使用安全连接。".into());
            }
        } else if base_url
            .as_ref()
            .is_some_and(|base| base.trim_end_matches('/') != provider.base_url)
        {
            return Err("接口地址已更改，请重新输入密钥。".into());
        }
        validate_provider(&provider)?;
        let result =
            gateway::request(&runtime_paths(&app)?.node, &provider, "models", Value::Null)?;
        result
            .models
            .filter(|items| !items.is_empty())
            .ok_or_else(|| "没有可用于剪辑的文本模型。".into())
    })
    .await
    .map_err(|_| "读取模型列表失败。".to_string())?
}

#[tauri::command]
pub async fn test_llm_provider(
    app: tauri::AppHandle,
    provider_id: String,
    model: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        complete_blocking(
            &app,
            ChatRequest {
                provider_id,
                expected_model: Some(model),
                messages: Value::Null,
            },
            true,
        )
    })
    .await
    .map_err(|_| "对话测试未完成。".to_string())?
}

#[tauri::command]
pub fn save_llm_provider(
    app: tauri::AppHandle,
    input: SaveProvider,
    make_default: Option<bool>,
) -> Result<ProviderSummary, String> {
    let mut providers = read_providers(&app)?;
    let provider = update_provider(&mut providers, input, make_default == Some(true))?;
    write_providers(&app, &providers)?;
    Ok(provider)
}

fn update_provider(
    providers: &mut Vec<Provider>,
    input: SaveProvider,
    make_default: bool,
) -> Result<ProviderSummary, String> {
    if input.base_url.len() > 2048 || input.model.len() > 800 || input.name.len() > 400 {
        return Err("配置字段过长。".into());
    }
    let existing_key = providers
        .iter()
        .find(|provider| {
            provider.id == input.id
                && provider.base_url == input.base_url.trim().trim_end_matches('/')
        })
        .map(|provider| provider.api_key.clone())
        .unwrap_or_default();
    let provider = Provider {
        id: input.id.trim().to_owned(),
        name: input.name.trim().to_owned(),
        base_url: input.base_url.trim().trim_end_matches('/').to_owned(),
        model: input.model.trim().to_owned(),
        provider_type: input
            .provider_type
            .unwrap_or_else(|| "openai-compatible".to_owned()),
        preset_id: input.preset_id,
        api_key: input
            .api_key
            .filter(|value| !value.trim().is_empty())
            .unwrap_or(existing_key),
        enabled: input.enabled,
    };
    validate_provider(&provider)?;
    if providers
        .iter()
        .any(|p| p.id == provider.id && !p.api_key.is_empty() && p.base_url != provider.base_url)
        && provider.api_key.is_empty()
    {
        return Err("接口地址已更改，请重新输入密钥或新建配置。".into());
    }
    if make_default {
        if provider.api_key.is_empty()
            || !provider.enabled
            || !provider.base_url.starts_with("https://")
        {
            return Err("请填写有效的云端连接和密钥。".into());
        }
        providers.retain(|item| item.id != provider.id);
        providers.insert(0, provider.clone());
    } else if let Some(index) = providers.iter().position(|item| item.id == provider.id) {
        providers[index] = provider.clone();
    } else {
        providers.push(provider.clone());
    }
    Ok(summary(&provider))
}

#[tauri::command]
pub fn delete_llm_provider(app: tauri::AppHandle, provider_id: String) -> Result<(), String> {
    if !is_id(&provider_id) {
        return Err("模型配置编号无效。".into());
    }
    let mut providers = read_providers(&app)?;
    providers.retain(|provider| provider.id != provider_id);
    write_providers(&app, &providers)
}

#[tauri::command]
pub async fn complete_llm_edit(app: tauri::AppHandle, input: ChatRequest) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || complete_blocking(&app, input, false))
        .await
        .map_err(|_| "大模型请求进程异常退出。".to_string())?
}

fn complete_blocking(
    app: &tauri::AppHandle,
    input: ChatRequest,
    probe: bool,
) -> Result<Value, String> {
    let provider = stored(app, &input.provider_id)?;
    if !provider.enabled {
        return Err("请先启用模型配置。".into());
    }
    if input
        .expected_model
        .as_ref()
        .is_some_and(|model| model != &provider.model)
    {
        return Err("当前模型已改变，请重新选择。".into());
    }
    if !probe {
        validate_messages(&input.messages)?;
    }
    let mode = if probe { "probe" } else { "chat" };
    let result = gateway::request(&runtime_paths(app)?.node, &provider, mode, input.messages);
    // 服务商已受理的费用与后续剪辑方案解析、应用和撤销分开记录。
    let usage = result.as_ref().ok().map(|reply| &reply.usage);
    let succeeded = result.as_ref().is_ok_and(|reply| reply.content.is_some());
    let row = llm_usage::record(
        app,
        &provider.id,
        &provider.base_url,
        &provider.model,
        probe,
        succeeded,
        usage,
    );
    let content = result?
        .content
        .ok_or("模型未返回有效文本。请核对所选模型的对话能力。")?;
    Ok(json!({"content":content,"ok":true,"usage":row.as_ref().ok(),"usageSaved":row.is_ok()}))
}
fn validate_messages(messages: &Value) -> Result<(), String> {
    let Some(items) = messages.as_array() else {
        return Err("大模型消息格式无效。".into());
    };
    if items.is_empty() || items.len() > MAX_MESSAGES {
        return Err("大模型消息数量超出限制。".into());
    }
    let mut total = 0usize;
    for item in items {
        let Some(object) = item.as_object() else {
            return Err("大模型消息格式无效。".into());
        };
        let role = object
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let content = object
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !matches!(role, "system" | "user" | "assistant")
            || content.is_empty()
            || content.len() > 100_000
        {
            return Err("大模型消息格式无效。".into());
        }
        total = total.saturating_add(content.len());
    }
    if total > 500_000 {
        return Err("本轮剪辑上下文过大，请减少素材或字幕后重试。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_provider_urls_with_credentials_or_query() {
        let base = Provider {
            id: "openai".into(),
            name: "OpenAI".into(),
            base_url: "https://example.com/v1".into(),
            model: "gpt-4o-mini".into(),
            provider_type: "cloud".into(),
            preset_id: Some("openai".into()),
            api_key: "secret".into(),
            enabled: true,
        };
        assert!(validate_provider(&base).is_ok());
        assert!(validate_provider(&Provider {
            base_url: "https://user:secret@example.com/v1".into(),
            ..base.clone()
        })
        .is_err());
        assert!(validate_provider(&Provider {
            base_url: "https://example.com/v1?key=x".into(),
            ..base
        })
        .is_err());
    }

    #[test]
    fn switching_a_model_keeps_its_credential_and_refuses_cross_endpoint_reuse() {
        let mut items = Vec::new();
        let draft = |name: &str, model: &str, api_key: Option<String>| SaveProvider {
            id: name.into(),
            name: name.into(),
            base_url: "https://example.com/v1".into(),
            model: model.into(),
            provider_type: Some("cloud".into()),
            preset_id: None,
            api_key,
            enabled: true,
        };
        let test_value = uuid::Uuid::new_v4().to_string();
        update_provider(
            &mut items,
            draft("first", "test", Some(test_value.clone())),
            true,
        )
        .unwrap();
        update_provider(
            &mut items,
            draft("second", "test", Some(test_value.clone())),
            true,
        )
        .unwrap();
        let saved = update_provider(&mut items, draft("first", "next", None), true).unwrap();
        assert!(saved.has_api_key);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].model, "next");
        assert!(!serde_json::to_string(&saved).unwrap().contains(&test_value));
        let mut other = draft("first", "unwanted", None);
        other.base_url = "https://other.invalid/v1".into();
        assert!(update_provider(&mut items, other, true).is_err());
        assert_eq!(items[0].model, "next");
        assert!(items[0].api_key == test_value);
    }

    #[test]
    fn limits_message_shape_before_spawning_a_process() {
        assert!(validate_messages(&json!([{ "role": "user", "content": "剪掉第一句" }])).is_ok());
        assert!(validate_messages(&json!([{ "role": "tool", "content": "bad" }])).is_err());
    }
}
