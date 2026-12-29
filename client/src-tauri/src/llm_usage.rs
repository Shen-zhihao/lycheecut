//! 本机剪辑助手的请求记录。只存元数据和计量结果。缺失计量信息时保留未知状态。
use crate::storage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const LIMIT: usize = 2000;
const ERROR: &str = "调用记录不可用，请检查应用配置目录。";

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    timestamp: u64,
    provider_id: String,
    model: String,
    probe: bool,
    succeeded: bool,
    input: Option<u64>,
    output: Option<u64>,
    total: Option<u64>,
    cached: Option<u64>,
    cost: Option<f64>,
    currency: Option<String>,
    estimated: bool,
}

fn read(path: &Path) -> Result<Vec<Usage>, String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Ok(stat) if stat.is_file() && stat.len() <= 8 * 1024 * 1024 => {}
        _ => return Err(ERROR.into()),
    }
    let rows: Vec<Usage> =
        serde_json::from_slice(&fs::read(path).map_err(|_| ERROR)?).map_err(|_| ERROR)?;
    if rows.len() > LIMIT {
        return Err(ERROR.into());
    }
    Ok(rows)
}

// 2026-12-28 核对的标准文本价格，每百万 token。仅匹配官方端点和完整模型标识。
// https://developers.openai.com/api/docs/models/gpt-5.4-mini
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// https://docs.together.ai/docs/serverless/models
fn rates(host: &str, model: &str, stamp: u64) -> Option<(&'static str, [f64; 3])> {
    match (host, model) {
        ("api.groq.com", "openai/gpt-oss-20b") => Some(("USD", [0.17, 0.17, 0.36])),
        ("api.groq.com", "openai/gpt-oss-120b") => Some(("USD", [0.33, 0.33, 0.71])),
        ("api.groq.com", "qwen/qwen3.8-27b") => Some(("USD", [0.8, 0.8, 4.])),
        ("api.openai.com", "gpt-5.4-mini" | "gpt-5.4-mini-2026-03-17") => {
            Some(("USD", [0.75, 0.075, 4.5]))
        }
        ("api.openai.com", "gpt-4.1-mini" | "gpt-4.1-mini-2025-04-14") => {
            Some(("USD", [0.4, 0.1, 1.6]))
        }
        ("api.openai.com", "gpt-4.1" | "gpt-4.1-2025-04-14") => Some(("USD", [2., 0.5, 8.])),
        ("api.openai.com", "gpt-4o-mini" | "gpt-4o-mini-2024-07-18") => {
            Some(("USD", [0.15, 0.075, 0.6]))
        }
        ("api.openai.com", "gpt-5-mini" | "gpt-5-mini-2025-08-07") => {
            Some(("USD", [0.25, 0.025, 2.]))
        }
        ("api.together.ai" | "api.together.xyz", "deepseek-ai/DeepSeek-V4.1-Flash") => {
            Some(("USD", [0.3, 0.006, 1.2]))
        }
        ("api.together.ai" | "api.together.xyz", "Qwen/Qwen3.5-9B") => {
            Some(("USD", [0.17, 0.17, 0.25]))
        }
        ("api.deepseek.com", "deepseek-flash" | "deepseek-v4-flash" | "deepseek-v4-pro") => {
            // 以周一至周五的 UTC 时段估算，不推断节假日折扣或账户结算区域。
            let peak = (stamp / 86400 + 3) % 7 < 5 && matches!(stamp/3600%24,1..=3|6..=9);
            let rates = if model == "deepseek-v4-pro" {
                [9., 0.30, 27.]
            } else {
                [2., 0.04, 8.]
            };
            Some(("CNY", rates.map(|rate| if peak { rate } else { rate / 2. })))
        }
        _ => None,
    }
}

fn measured(
    provider_id: &str,
    base: &str,
    model: &str,
    probe: bool,
    succeeded: bool,
    usage: &Value,
    stamp: u64,
) -> Usage {
    let url = tauri::Url::parse(base).ok();
    let host = url
        .as_ref()
        .filter(|u| u.scheme() == "https" && u.port().is_none())
        .and_then(|u| u.host_str())
        .unwrap_or("");
    let tokens = |key: &str| usage[key].as_u64().filter(|&n| n <= 1_000_000_000);
    let input = tokens("prompt_tokens").or_else(|| tokens("input_tokens"));
    let output = tokens("completion_tokens").or_else(|| tokens("output_tokens"));
    let total = tokens("total_tokens").or_else(|| input.zip(output).map(|(i, o)| i + o));
    let cached = tokens("cached_tokens")
        .or_else(|| tokens("prompt_cache_hit_tokens"))
        .filter(|&n| input.is_some_and(|i| n <= i));
    let unit = match usage["cost_currency"].as_str() {
        Some("USD") => Some("USD"),
        Some("CNY") => Some("CNY"),
        None if host == "openrouter.ai" => Some("USD"),
        _ => None,
    };
    let reported = usage["cost"]
        .as_f64()
        .filter(|v| (0.0..=1_000_000.).contains(v))
        .zip(unit);
    let estimate = input.zip(output).zip(rates(host, model, stamp)).map(
        |((i, o), (currency, [uncached, hit, out]))| {
            let c = cached.unwrap_or(0);
            (
                ((i - c) as f64 * uncached + c as f64 * hit + o as f64 * out) / 1_000_000.,
                currency,
            )
        },
    );
    let (cost, currency) = reported.or(estimate).unzip();
    Usage {
        timestamp: stamp,
        provider_id: provider_id.into(),
        model: model.into(),
        probe,
        succeeded,
        input,
        output,
        total,
        cached,
        cost,
        currency: currency.map(str::to_owned),
        estimated: reported.is_none() && estimate.is_some(),
    }
}

fn append(path: &Path, entry: &Usage) -> Result<(), String> {
    let mut rows = read(path)?;
    if rows.len() == LIMIT {
        rows.remove(0);
    }
    rows.push(entry.clone());
    storage::atomic_write(path, &serde_json::to_vec(&rows).map_err(|_| ERROR)?)
}

pub(crate) fn record(
    app: &tauri::AppHandle,
    provider_id: &str,
    base: &str,
    model: &str,
    probe: bool,
    succeeded: bool,
    usage: Option<&Value>,
) -> Result<Usage, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ERROR)?
        .as_secs();
    let row = measured(
        provider_id,
        base,
        model,
        probe,
        succeeded,
        usage.unwrap_or(&Value::Null),
        now,
    );
    let dir = storage::config_directory(app)?;
    let _lease = storage::file_lease(&dir.join(".llm-usage.lock"), false)?;
    append(&dir.join("llm-usage.json"), &row)?;
    Ok(row)
}

#[tauri::command]
pub fn get_llm_usage(app: tauri::AppHandle) -> Result<Vec<Usage>, String> {
    let mut rows = read(&storage::config_directory(&app)?.join("llm-usage.json"))?;
    rows.reverse();
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn estimates_use_exact_model_host_and_cached_input() {
        let sample = json!({"prompt_tokens":1000,"completion_tokens":1000,"cached_tokens":200});
        let run = |host, model| measured("quick-openai", host, model, false, true, &sample, 0);
        let r = run("https://api.openai.com/v1", "gpt-4.1-mini");
        assert_eq!(r.total, Some(2000));
        assert!(r.estimated && (r.cost.unwrap() - 0.00194).abs() < 1e-10);
        assert_eq!(run("https://custom.invalid/v1", "gpt-4.1-mini").cost, None);
        assert_eq!(
            run("https://api.openai.com/v1", "other-gpt-4.1-mini").cost,
            None
        );
    }
    #[test]
    fn reported_zero_missing_and_failed_remain_distinct() {
        let measure = |value: &Value| {
            measured(
                "router",
                "https://openrouter.ai/api/v1",
                "test",
                true,
                false,
                value,
                0,
            )
        };
        let zero = measure(&json!({"cost":0,"total_tokens":50}));
        assert_eq!(zero.cost, Some(0.));
        assert!(!zero.estimated);
        assert_eq!(zero.total, Some(50));
        assert_eq!(measure(&json!({})).cost, None);
        assert_eq!(measure(&json!({"cost":-1})).cost, None);
        assert_eq!(
            measure(&json!({"cost":0.1,"cost_currency":"CNY"}))
                .currency
                .as_deref(),
            Some("CNY")
        );
        assert_eq!(
            measure(&json!({"input_tokens":12,"output_tokens":3})).total,
            Some(15)
        );
    }
    #[test]
    fn deepseek_rates_change_only_in_peak_windows() {
        let rates_at = |hour| {
            rates("api.deepseek.com", "deepseek-flash", hour * 3600u64)
                .unwrap()
                .1
        };
        assert_eq!(rates_at(1u64), [2.0, 0.04, 8.0]);
        assert_eq!(rates_at(4), [1., 0.02, 4.]);
        assert_eq!(rates_at(49), [1., 0.02, 4.]);
    }
    #[test]
    fn disk_roundtrip_does_not_store_raw_usage_or_replace_a_damaged_history() {
        struct Scratch(std::path::PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let temp = Scratch(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&temp.0).unwrap();
        let path = temp.0.join("usage.json");
        let row = measured(
            "test",
            "https://example.com",
            "chat",
            false,
            true,
            &json!({"prompt":"private","total_tokens":4,"api_key":"private"}),
            10,
        );
        append(&path, &row).unwrap();
        assert_eq!(read(&path).unwrap(), vec![row.clone()]);
        assert!(!fs::read_to_string(&path).unwrap().contains("private"));
        fs::write(&path, b"broken").unwrap();
        assert!(append(&path, &row).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"broken");
    }
}
