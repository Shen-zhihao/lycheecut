//! 校验片段和调整层的抠像、输入透明度与混合模式，保留旧工程未设置的字段。
use serde_json::Value;

const INVALID: &str = "抠像、透明度或混合模式无效，请检查画面效果。";

pub(super) fn color(raw: &Value) -> bool {
    raw.as_str().is_some_and(|text| {
        text.len() == 7 && text.starts_with('#') && text[1..].bytes().all(|b| b.is_ascii_hexdigit())
    })
}

// 与渲染器 validCompositing 一致，关闭抠像后允许保留上次的相似度等设置。
pub(super) fn validate(effects: &Value) -> Result<(), String> {
    for (key, value) in effects.as_object().ok_or(INVALID)? {
        let valid = match key.as_str() {
            "chroma" => color(value),
            "similarity" => value.as_f64().is_some_and(|n| (1.0..=100.0).contains(&n)),
            "chromaSoftness" | "spillSuppression" => {
                value.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n))
            }
            "invertKey" => value.is_boolean(),
            "alphaMode" => matches!(
                value.as_str(),
                Some("straight" | "premultiplied" | "opaque")
            ),
            "blend" => matches!(
                value.as_str(),
                Some(
                    "normal"
                        | "screen"
                        | "multiply"
                        | "overlay"
                        | "darken"
                        | "lighten"
                        | "addition"
                        | "difference"
                        | "softlight"
                        | "hardlight"
                        | "exclusion"
                )
            ),
            _ => true,
        };
        if !valid {
            return Err(INVALID.into());
        }
    }
    Ok(())
}
