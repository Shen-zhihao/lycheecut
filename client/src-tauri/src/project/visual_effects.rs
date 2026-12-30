//! 验证调色、蒙版和速度曲线的有界数值。加载旧工程时不要求新增字段。
use serde_json::Value;

const INVALID: &str = "片段的调色、蒙版或变速曲线无效。";
fn fields(value: &Value, keys: &[&str]) -> bool {
    value.as_object().is_some_and(|object| {
        !object.is_empty() && object.keys().all(|key| keys.contains(&key.as_str()))
    })
}
fn bounded(value: &Value, min: f64, max: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|number| (min..=max).contains(&number))
}
fn color(value: &Value) -> bool {
    if !fields(value, &["curves", "hsl"]) {
        return false;
    }
    if let Some(curves) = value.get("curves") {
        if !fields(curves, &["master", "red", "green", "blue"]) {
            return false;
        }
        for curve in curves.as_object().unwrap().values() {
            let Some(points) = curve
                .as_array()
                .filter(|points| (2..=17).contains(&points.len()))
            else {
                return false;
            };
            let mut next = 0;
            for (index, point) in points.iter().enumerate() {
                let Some(x) = point["x"].as_u64() else {
                    return false;
                };
                if !fields(point, &["x", "y"])
                    || (index == 0 && x != 0)
                    || !(next..=255).contains(&x)
                    || point["y"].as_u64().is_none_or(|y| y > 255)
                {
                    return false;
                }
                next = x + 1;
            }
            if next != 256 {
                return false;
            }
        }
    }
    if let Some(hsl) = value.get("hsl") {
        if !fields(
            hsl,
            &[
                "red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta",
            ],
        ) {
            return false;
        }
        for adjustments in hsl.as_object().unwrap().values() {
            if !fields(adjustments, &["hue", "saturation", "lightness"]) {
                return false;
            }
            for (key, amount) in adjustments.as_object().unwrap() {
                let limit = if key == "hue" { 180 } else { 100 };
                if amount
                    .as_i64()
                    .is_none_or(|v| !(-limit..=limit).contains(&v))
                {
                    return false;
                }
            }
        }
    }
    true
}
fn vertices(value: &Value, count: usize) -> bool {
    value.as_array().is_some_and(|points| {
        points.len() == count
            && (3..=16).contains(&count)
            && points.iter().all(|point| {
                fields(point, &["x", "y"])
                    && bounded(&point["x"], 0.0, 100.0)
                    && bounded(&point["y"], 0.0, 100.0)
            })
    })
}
fn mask(value: &Value, max_frames: u64) -> bool {
    let count = value["points"].as_array().map_or(0, Vec::len);
    if !fields(
        value,
        &[
            "points",
            "keyframes",
            "mode",
            "feather",
            "inverted",
            "blur",
            "exposure",
            "saturation",
        ],
    ) || !vertices(&value["points"], count)
        || !matches!(value["mode"].as_str(), Some("grade" | "blur" | "cutout"))
        || !value["inverted"].is_boolean()
        || !bounded(&value["feather"], 0.0, 100.0)
        || value.get("blur").is_some_and(|v| !bounded(v, 0.0, 100.0))
        || value
            .get("saturation")
            .is_some_and(|v| !bounded(v, -100.0, 100.0))
        || value
            .get("exposure")
            .is_some_and(|v| !bounded(v, -2.0, 2.0))
    {
        return false;
    }
    if let Some(frames) = value.get("keyframes") {
        let Some(keys) = frames.as_array().filter(|keys| keys.len() <= 32) else {
            return false;
        };
        let mut next = 0;
        for key in keys {
            let Some(frame) = key["frame"].as_u64() else {
                return false;
            };
            if !(next..max_frames).contains(&frame)
                || !fields(key, &["frame", "points"])
                || !vertices(&key["points"], count)
            {
                return false;
            }
            next = frame + 1;
        }
    }
    true
}
fn speed(value: &Value) -> bool {
    let Some(points) = value
        .as_array()
        .filter(|points| (2..=32).contains(&points.len()))
    else {
        return false;
    };
    let mut previous = -1.0;
    for (index, point) in points.iter().enumerate() {
        let Some(at) = point["at"].as_f64() else {
            return false;
        };
        if !fields(point, &["at", "speed"])
            || !bounded(&point["speed"], 0.25, 4.0)
            || at <= previous
            || at > 1.0
            || (index == 0 && at != 0.0)
        {
            return false;
        }
        previous = at;
    }
    previous == 1.0
}

pub(super) fn valid_framing(track: &Value, fps: u64) -> bool {
    if !fields(track, &["points"]) {
        return false;
    }
    let Some(points) = track["points"]
        .as_array()
        .filter(|rows| (1..=32).contains(&rows.len()))
    else {
        return false;
    };
    let mut previous = None;
    for point in points {
        let Some(frame) = point["frame"].as_u64() else {
            return false;
        };
        if !fields(point, &["frame", "x", "y", "cut"])
            || frame >= 3600 * fps
            || previous.is_some_and(|p| p >= frame)
            || !bounded(&point["x"], 0.0, 1.0)
            || !bounded(&point["y"], 0.0, 1.0)
            || point.get("cut").is_some_and(|v| v != true)
        {
            return false;
        }
        previous = Some(frame);
    }
    true
}

pub(crate) fn validate(effects: &Value, max_frames: u64) -> Result<(), String> {
    if effects.get("colorGrade").is_some_and(|value| !color(value))
        || effects
            .get("regionMask")
            .is_some_and(|value| !mask(value, max_frames))
        || effects.get("speedRamp").is_some_and(|value| !speed(value))
    {
        return Err(INVALID.into());
    }
    Ok(())
}
