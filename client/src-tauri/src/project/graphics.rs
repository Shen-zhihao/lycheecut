//! 图文只引用已纳入当前工程的图片槽，确认所有元素可在当前工程帧率下精确保存。
use serde_json::Value;
use std::collections::BTreeSet;

const INVALID: &str = "图文元素格式、时间或素材引用无效，请检查图文轨。";
const COMMON: &[&str] = &[
    "id",
    "kind",
    "start",
    "duration",
    "x",
    "y",
    "width",
    "height",
    "opacity",
    "disabled",
    "entrance",
    "exit",
    "motionFrames",
    "motionPath",
];
fn color(raw: &Value) -> bool {
    raw.as_str().is_some_and(|text| {
        text.len() == 7 && text.starts_with('#') && text[1..].bytes().all(|b| b.is_ascii_hexdigit())
    })
}
fn number(raw: &Value, min: f64, max: f64) -> bool {
    raw.as_f64()
        .is_some_and(|number| (min..=max).contains(&number))
}

pub(crate) fn validate(
    graphics: &Value,
    fps: u64,
    is_image: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    let elements = graphics
        .as_array()
        .filter(|items| items.len() <= 64)
        .ok_or(INVALID)?;
    for element in elements {
        let fields = element.as_object().ok_or(INVALID)?;
        let id = element["id"].as_str().ok_or(INVALID)?;
        let duration = element["duration"].as_u64().ok_or(INVALID)?;
        let start = element["start"].as_u64().ok_or(INVALID)?;
        if id.len() > 64
            || !super::valid_source_id(id)
            || !ids.insert(id)
            || duration == 0
            || start
                .checked_add(duration)
                .is_none_or(|end| end > fps * 7200)
            || ["x", "y", "opacity"]
                .iter()
                .any(|key| !number(&element[*key], 0.0, 100.0))
            || ["width", "height"]
                .iter()
                .any(|key| !number(&element[*key], 1.0, 100.0))
            || fields
                .get("disabled")
                .is_some_and(|value| !value.is_boolean())
        {
            return Err(INVALID.into());
        }
        if let Some(path) = fields.get("motionPath") {
            let steps = path
                .as_array()
                .filter(|keys| (1..=32).contains(&keys.len()))
                .ok_or(INVALID)?;
            let mut next = 0;
            for key in steps {
                let frame = key["frame"].as_u64().ok_or(INVALID)?;
                if key.as_object().is_none_or(|item| item.len() != 3)
                    || frame < next
                    || frame >= fps * 7200
                    || !number(&key["x"], -100.0, 100.0)
                    || !number(&key["y"], -100.0, 100.0)
                {
                    return Err(INVALID.into());
                }
                next = frame + 1;
            }
        }
        let mut animations = 0;
        for field in ["entrance", "exit"] {
            if let Some(value) = fields.get(field) {
                if !matches!(value.as_str(), Some("fade" | "rise")) {
                    return Err(INVALID.into());
                }
                animations += 1;
            }
        }
        if animations > duration {
            return Err(INVALID.into());
        }
        if let Some(frames) = fields.get("motionFrames") {
            let length = frames
                .as_u64()
                .filter(|count| (1..=120).contains(count))
                .ok_or(INVALID)?;
            if length * animations > duration {
                return Err(INVALID.into());
            }
        }
        let extra: &[&str] = match element["kind"].as_str() {
            Some("text") => {
                let text = element["text"].as_str().ok_or(INVALID)?;
                if text.trim().is_empty()
                    || text.chars().count() > 200
                    || text.split('\n').count() > 4
                    || text.chars().any(|ch| ch.is_control() && ch != '\n')
                    || !color(&element["color"])
                    || fields.get("background").is_some_and(|v| !color(v))
                    || !number(&element["fontSize"], 1.0, 25.0)
                    || !matches!(element["align"].as_str(), Some("left" | "center" | "right"))
                {
                    return Err(INVALID.into());
                }
                &["text", "color", "fontSize", "align", "background"]
            }
            Some("shape") => {
                if !matches!(element["shape"].as_str(), Some("rectangle" | "ellipse"))
                    || !color(&element["color"])
                {
                    return Err(INVALID.into());
                }
                &["shape", "color"]
            }
            Some("image") => {
                let slot = element["asset"].as_str().ok_or(INVALID)?;
                if !crate::templates::valid_slot(slot) || !is_image(slot) {
                    return Err(INVALID.into());
                }
                &["asset"]
            }
            _ => return Err(INVALID.into()),
        };
        if fields
            .keys()
            .any(|key| !COMMON.contains(&key.as_str()) && !extra.contains(&key.as_str()))
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}
