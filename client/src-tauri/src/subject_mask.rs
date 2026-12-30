//! 主体分割仅在本机处理单帧 RGBA，返回同尺寸的单通道灰度遮罩。
use crate::storage::StorageState;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Manager;

const INVALID: &str = "主体分割参数无效。";
const UNAVAILABLE: &str = "当前设备暂不支持这种主体分割。";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubjectRequest {
    workspace_id: String,
    width: usize,
    height: usize,
    rgba: String,
    mode: String,
    region: Option<Region>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Region {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
pub(crate) async fn segment_subject(
    window: tauri::WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        process_request(window.label(), &window.state::<StorageState>(), request)
    })
    .await
    .map_err(|_| "主体分割任务已停止，请重试。".to_owned())?
}

fn process_request(label: &str, storage: &StorageState, request: Value) -> Result<Value, String> {
    if label != "main" {
        return Err("请在剪辑工作区分割主体。".into());
    }
    // 仅接受命名字段。拒绝 serde 也能反序列化为结构体的位置数组和显式 null。
    if !request.is_object()
        || request
            .get("region")
            .is_some_and(|region| !region.is_object())
    {
        return Err(INVALID.into());
    }
    let SubjectRequest {
        workspace_id,
        width,
        height,
        rgba,
        mode,
        region,
    } = serde_json::from_value(request).map_err(|_| INVALID)?;
    storage.lock()?.require_session(&workspace_id)?;
    let bytes = pixel_count(width, height)? * 4;
    if rgba.len() != bytes.div_ceil(3) * 4 {
        return Err(INVALID.into());
    }
    let rgba = STANDARD.decode(rgba).map_err(|_| INVALID)?;
    let region = region.map(|r| [r.x, r.y, r.width, r.height]);
    let alpha = segment_rgba(&rgba, width, height, &mode, region)?;
    let result = json!({"width":width, "height":height, "alpha":STANDARD.encode(alpha)});
    // Vision 执行时不持有工作区锁。切换会话后丢弃旧结果。
    storage.lock()?.require_session(&workspace_id)?;
    Ok(result)
}

fn pixel_count(width: usize, height: usize) -> Result<usize, String> {
    if !(16..=512).contains(&width) || !(16..=512).contains(&height) {
        return Err(INVALID.into());
    }
    Ok(width * height)
}

/// region 使用左上角为原点的 [中心 x, 中心 y, 宽, 高] 百分比。返回每行紧排的灰度 alpha。
pub(crate) fn segment_rgba(
    rgba: &[u8],
    width: usize,
    height: usize,
    mode: &str,
    region: Option<[f64; 4]>,
) -> Result<Vec<u8>, String> {
    if rgba.len() != pixel_count(width, height)? * 4 {
        return Err(INVALID.into());
    }
    let bounds = match region {
        Some([x, y, w, h]) => {
            if ![x, y, w, h].into_iter().all(|v| (0.0..=100.0).contains(&v)) {
                return Err(INVALID.into());
            }
            let edges = [
                (x - w / 2.0) / 100.0,
                (y - h / 2.0) / 100.0,
                (x + w / 2.0) / 100.0,
                (y + h / 2.0) / 100.0,
            ];
            // 只容许贴边框的百分比换算误差，越界或零面积一律拒绝。
            if edges.iter().any(|v| !(-1e-12..=1.0 + 1e-12).contains(v)) {
                return Err(INVALID.into());
            }
            let edges = edges.map(|v| v.clamp(0.0, 1.0));
            if edges[0] >= edges[2] || edges[1] >= edges[3] {
                return Err(INVALID.into());
            }
            Some(edges)
        }
        None => None,
    };
    match mode {
        "person" => vision_mask(rgba, width, height, None),
        "object" if bounds.is_some() => vision_mask(rgba, width, height, bounds),
        _ => Err(INVALID.into()),
    }
}

#[cfg(target_os = "macos")]
fn vision_mask(
    rgba: &[u8],
    width: usize,
    height: usize,
    bounds: Option<[f64; 4]>,
) -> Result<Vec<u8>, String> {
    unsafe extern "C" {
        fn lycheecut_segment_subject(
            pixels: *const u8,
            length: usize,
            width: usize,
            height: usize,
            bounds: *const f64,
            alpha: *mut u8,
            capacity: usize,
        ) -> i32;
    }
    let mut alpha = vec![0; width * height];
    // 原生端同步复制 RGBA 和边界值。超时后，Vision 不会持有这些 Rust 指针。
    let result = unsafe {
        lycheecut_segment_subject(
            rgba.as_ptr(),
            rgba.len(),
            width,
            height,
            bounds
                .as_ref()
                .map_or(std::ptr::null(), |rect| rect.as_ptr()),
            alpha.as_mut_ptr(),
            alpha.len(),
        )
    };
    match result {
        1 => Ok(alpha),
        -1 => Err(UNAVAILABLE.into()),
        -2 => Err("主体分割超时，请稍后重试。".into()),
        -3 => Err("正在分割上一帧，请稍后重试。".into()),
        _ => Err("无法分割当前画面，请更换画面或选区。".into()),
    }
}

#[cfg(not(target_os = "macos"))]
fn vision_mask(_: &[u8], _: usize, _: usize, _: Option<[f64; 4]>) -> Result<Vec<u8>, String> {
    Err(UNAVAILABLE.into())
}

#[cfg(test)]
mod tests {
    use super::{process_request, segment_rgba};
    use crate::storage::StorageState;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};

    #[test]
    fn invalid_pixels_and_regions_never_reach_segmentation() {
        let rgba = vec![0; 16 * 20 * 4];
        for (width, height, len) in [
            (15, 20, 15 * 20 * 4),
            (16, 15, 16 * 15 * 4),
            (513, 16, 513 * 16 * 4),
            (16, 513, 16 * 513 * 4),
            (usize::MAX, 16, 0),
            (16, 20, rgba.len() - 1),
            (16, 20, rgba.len() + 1),
        ] {
            assert_eq!(
                segment_rgba(&vec![0; len], width, height, "person", None).unwrap_err(),
                "主体分割参数无效。"
            );
        }
        for (mode, region) in [
            ("other", None),
            ("object", None),
            ("person", Some([50., 50., 0., 20.])),
            ("object", Some([10., 50., 21., 20.])),
            ("object", Some([50., 95., 20., 11.])),
            ("object", Some([50., 50., 20., -1.])),
            ("object", Some([f64::NAN, 50., 20., 20.])),
            ("object", Some([50., 50., f64::INFINITY, 20.])),
        ] {
            assert_eq!(
                segment_rgba(&rgba, 16, 20, mode, region).unwrap_err(),
                "主体分割参数无效。"
            );
        }
    }

    fn fixture() -> (StorageState, Value) {
        let storage = StorageState::default();
        storage.lock().unwrap().id = "active".into();
        let request = json!({"workspaceId":"active", "width":16,"height":16,
            "rgba":STANDARD.encode([0; 1024]), "mode":"person"});
        (storage, request)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn command_returns_only_same_size_alpha_without_source_data() {
        let (storage, mut input) = fixture();
        // 同一时间只允许一个 Vision 请求。按序覆盖最小帧、非方形行填充和最大帧。
        for (width, height) in [(16, 16), (127, 91), (512, 512)] {
            input["width"] = json!(width);
            input["height"] = json!(height);
            input["rgba"] = json!(STANDARD.encode([47, 32, 121, 255].repeat(width * height)));
            let output = process_request("main", &storage, input.clone()).unwrap();
            assert_eq!(output.as_object().unwrap().len(), 3);
            assert_eq!(output["width"], width);
            assert_eq!(output["height"], height);
            let alpha = STANDARD.decode(output["alpha"].as_str().unwrap()).unwrap();
            assert_eq!(alpha.len(), width * height);
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn non_macos_keeps_the_empty_implementation() {
        assert_eq!(
            segment_rgba(&[0; 16 * 16 * 4], 16, 16, "person", None).unwrap_err(),
            "当前设备暂不支持这种主体分割。"
        );
    }

    #[test]
    fn rejects_wrong_window_stale_session_and_malformed_frames() {
        let (storage, input) = fixture();
        assert_eq!(
            process_request("preview", &storage, input.clone()).unwrap_err(),
            "请在剪辑工作区分割主体。"
        );
        for (key, value) in [
            ("workspaceId", json!("other")),
            ("workspaceId", json!("")),
            ("width", json!(16.5)),
            ("height", json!("16")),
            ("path", json!("private")),
            ("mode", json!("object")),
            ("mode", json!("Person")),
            ("region", json!({"x":50,"y":50,"width":20})),
            ("region", json!([50, 50, 20, 20])),
            ("region", json!(null)),
            (
                "region",
                json!({"x":50,"y":50,"width":20,"height":20,"path":"private"}),
            ),
            ("rgba", json!("!".repeat(1368))),
            ("rgba", json!(STANDARD.encode([0; 1023]))),
            ("rgba", json!(STANDARD.encode([0; 1025]))),
            ("rgba", json!("A".repeat(1_398_105))),
        ] {
            let mut bad = input.clone();
            bad[key] = value;
            let err = process_request("main", &storage, bad).unwrap_err();
            assert_eq!(
                err,
                if key == "workspaceId" {
                    "工作区已切换，请重新打开工程。"
                } else {
                    "主体分割参数无效。"
                },
                "{key}"
            );
        }
    }
}
