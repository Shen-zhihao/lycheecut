//! 第三方大模型配置和请求代理。密钥只在原生进程和子进程之间传递，不回传到 WebView。
use crate::{runtime_paths, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const MAX_PROVIDERS: usize = 16;
const MAX_MESSAGES: usize = 24;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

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
        let mut file = fs::OpenOptions::new()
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

#[tauri::command]
pub async fn list_llm_models(
    app: tauri::AppHandle,
    provider_id: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || discover_models(&app, &provider_id))
        .await
        .map_err(|_| "模型列表读取进程异常退出。".to_string())?
}

fn discover_models(app: &tauri::AppHandle, provider_id: &str) -> Result<Vec<String>, String> {
    if !is_id(provider_id) {
        return Err("模型配置不存在。".into());
    }
    let provider = read_providers(app)?
        .into_iter()
        .find(|item| item.id == provider_id)
        .ok_or_else(|| "模型配置不存在。".to_string())?;
    let runtime = runtime_paths(app)?;
    let script = r#"
import { stdin } from 'node:process';
const chunks = [];
for await (const chunk of stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const root = input.baseUrl.replace(/\/+$/, '');
const response = await fetch(root.endsWith('/models') ? root : root + '/models', {
  headers: input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {},
});
if (!response.ok) throw new Error('provider');
const body = await response.json();
const ids = Array.isArray(body?.data) ? body.data.map(item => item?.id).filter(id => typeof id === 'string') : [];
process.stdout.write(JSON.stringify(ids.slice(0, 200)));
"#;
    let mut command = Command::new(runtime.node);
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .args(["--input-type=module", "-e", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| "无法启动模型列表请求进程。")?;
    let payload = json!({ "baseUrl": provider.base_url, "apiKey": provider.api_key });
    child
        .stdin
        .take()
        .ok_or("无法提交模型列表请求。")?
        .write_all(payload.to_string().as_bytes())
        .map_err(|_| "模型列表请求未能发出。")?;
    let started = Instant::now();
    loop {
        if child
            .try_wait()
            .map_err(|_| "无法读取模型列表请求状态。")?
            .is_some()
        {
            break;
        }
        if started.elapsed() >= Duration::from_secs(20) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("读取本机模型列表超时。".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output().map_err(|_| "无法读取模型列表。")?;
    if !output.status.success() || output.stdout.len() > 512 * 1024 {
        return Err("模型列表读取失败，请检查本机服务是否已启动。".into());
    }
    let models: Vec<String> =
        serde_json::from_slice(&output.stdout).map_err(|_| "模型列表格式无效。")?;
    Ok(models
        .into_iter()
        .filter(|model| !model.trim().is_empty() && model.chars().count() <= 200)
        .collect())
}

#[tauri::command]
pub fn save_llm_provider(
    app: tauri::AppHandle,
    input: SaveProvider,
) -> Result<ProviderSummary, String> {
    let mut providers = read_providers(&app)?;
    let existing_key = providers
        .iter()
        .find(|provider| provider.id == input.id)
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
    if let Some(index) = providers.iter().position(|item| item.id == provider.id) {
        providers[index] = provider.clone();
    } else {
        providers.push(provider.clone());
    }
    write_providers(&app, &providers)?;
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
    tauri::async_runtime::spawn_blocking(move || complete_blocking(&app, input))
        .await
        .map_err(|_| "大模型请求进程异常退出。".to_string())?
}

fn complete_blocking(app: &tauri::AppHandle, input: ChatRequest) -> Result<Value, String> {
    if !is_id(&input.provider_id) {
        return Err("模型配置不存在。".into());
    }
    let provider = read_providers(app)?
        .into_iter()
        .find(|item| item.id == input.provider_id && item.enabled)
        .ok_or_else(|| "请先选择并启用一个第三方模型配置。".to_string())?;
    validate_messages(&input.messages)?;
    let runtime = runtime_paths(app)?;
    let script = r#"
import { stdin } from 'node:process';
const chunks = [];
for await (const chunk of stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const root = input.baseUrl.replace(/\/+$/, '');
const endpoint = root.endsWith('/chat/completions') ? root : root + '/chat/completions';
const response = await fetch(endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}) },
  body: JSON.stringify({ model: input.model, messages: input.messages, temperature: 0.2 }),
});
const body = await response.text();
if (!response.ok) throw new Error('provider');
let value;
try { value = JSON.parse(body); } catch { throw new Error('provider'); }
const content = value?.choices?.[0]?.message?.content;
if (typeof content !== 'string' || !content.trim()) throw new Error('provider');
process.stdout.write(JSON.stringify({ content, usage: value.usage ?? null }));
"#;
    let mut command = Command::new(runtime.node);
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .args(["--input-type=module", "-e", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| "无法启动大模型请求进程。")?;
    let payload = json!({
        "baseUrl": provider.base_url,
        "model": provider.model,
        "apiKey": provider.api_key,
        "messages": input.messages,
    });
    let input_result = child
        .stdin
        .take()
        .ok_or("无法提交大模型请求。")?
        .write_all(payload.to_string().as_bytes());
    if input_result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("大模型请求未能发出，请检查第三方 API 配置。".into());
    }
    let started = Instant::now();
    loop {
        if child
            .try_wait()
            .map_err(|_| "无法读取大模型请求状态。")?
            .is_some()
        {
            break;
        }
        if started.elapsed() >= REQUEST_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err("大模型请求超时，请检查网络或稍后重试。".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
    let output = child
        .wait_with_output()
        .map_err(|_| "无法读取大模型回复。")?;
    if !output.status.success() || output.stdout.len() > 2 * 1024 * 1024 {
        return Err("大模型接口返回失败，请检查第三方 API 配置和模型名称。".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "大模型返回内容格式无效。".into())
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
    fn limits_message_shape_before_spawning_a_process() {
        assert!(validate_messages(&json!([{ "role": "user", "content": "剪掉第一句" }])).is_ok());
        assert!(validate_messages(&json!([{ "role": "tool", "content": "bad" }])).is_err());
    }
}
