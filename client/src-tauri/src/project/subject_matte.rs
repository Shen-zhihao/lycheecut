//! 工程中的遮罩只保存有界的压缩灰度帧，不读取路径，也不在校验时展开像素。
use base64::{engine::general_purpose::URL_SAFE, Engine};
use serde_json::Value;

const INVALID: &str = "主体遮罩与片段不匹配，请移除遮罩或重新分析。";

// 与 runtime/subjectMask.js 一致，短字面量、短游程和三字节长游程均须恰好铺满画面。
fn valid_frame(text: &str, pixels: usize) -> bool {
    if text.is_empty() || text.len() > 2 * pixels {
        return false;
    }
    let Ok(data) = URL_SAFE.decode(text) else {
        return false;
    };
    let mut rest = data.as_slice();
    let mut remaining = pixels;
    while let Some((&op, bytes)) = rest.split_first() {
        let (count, consumed) = match op {
            0..=127 => (usize::from(op) + 1, usize::from(op) + 1),
            128..=254 => (usize::from(op) - 125, 1),
            255 if bytes.len() >= 4 => {
                let length = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0]) as usize;
                if length < 130 {
                    return false;
                }
                (length, 4)
            }
            _ => return false,
        };
        if count > remaining || bytes.len() < consumed {
            return false;
        }
        remaining -= count;
        rest = &bytes[consumed..];
    }
    remaining == 0
}

pub(super) fn validate(
    mask: &Value,
    clip: &Value,
    timeline: &Value,
    fps: u64,
) -> Result<(), String> {
    let dimension = |key: &str| {
        mask[key]
            .as_u64()
            .filter(|v| (16..=512).contains(v))
            .ok_or(INVALID)
    };
    let pixels = (dimension("width")? * dimension("height")?) as usize;
    let start = mask["start"]
        .as_u64()
        .filter(|&v| v < 3600 * fps)
        .ok_or(INVALID)?;
    let frames = mask["frames"]
        .as_array()
        .filter(|items| !items.is_empty() && items.len() as u64 <= 12 * fps)
        .ok_or(INVALID)?;
    let end = start + frames.len() as u64;
    let input = clip["in"].as_u64().ok_or(INVALID)?;
    let used = clip
        .get("sourceDuration")
        .unwrap_or(&clip["duration"])
        .as_u64()
        .ok_or(INVALID)?;
    if mask.as_object().is_none_or(|obj| obj.len() != 8)
        || mask["version"] != 1
        || !matches!(mask["mode"].as_str(), Some("blur" | "cutout"))
        || !mask["inverted"].is_boolean()
        || mask["feather"]
            .as_f64()
            .is_none_or(|v| !(0.0..=100.0).contains(&v))
        || end > 3600 * fps
        || input < start
        || used == 0
        || input.checked_add(used).is_none_or(|v| v > end)
        || timeline["tracks"].as_array().is_none_or(|tracks| {
            !tracks.iter().any(|row| {
                row["id"].is_string() && row["id"] == clip["track"] && row["kind"] == "video"
            })
        })
    {
        return Err(INVALID.into());
    }
    let mut budget = 8 * 1024 * 1024usize;
    for frame in frames {
        let text = frame.as_str().ok_or(INVALID)?;
        budget = budget.checked_sub(text.len()).ok_or(INVALID)?;
        if !valid_frame(text, pixels) {
            return Err(INVALID.into());
        }
    }
    Ok(())
}
