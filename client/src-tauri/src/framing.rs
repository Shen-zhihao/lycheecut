//! 智能取景只在本机消费灰度样本。整批通过校验后，界面只收到焦点和人脸矩形。
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Serialize)]
struct Face {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn normalized_faces(boxes: Vec<[f64; 4]>) -> Vec<Face> {
    let mut faces: Vec<_> = boxes
        .into_iter()
        .filter_map(|[x, y, width, height]| {
            if ![x, y, width, height].into_iter().all(f64::is_finite) {
                return None;
            }
            // Vision 原点在左下。先与画面相交，再按可见面积排序。
            let left = x.max(0.0);
            let right = (x + width).min(1.0);
            let bottom = y.max(0.0);
            let top = (y + height).min(1.0);
            (right > left && top > bottom).then_some(Face {
                x: left,
                y: 1.0 - top,
                width: right - left,
                height: top - bottom,
            })
        })
        .collect();
    faces.sort_by(|a, b| (b.width * b.height).total_cmp(&(a.width * a.height)));
    faces.truncate(8);
    faces
}

#[cfg(target_os = "macos")]
fn detect_faces(gray: &[u8], width: usize, height: usize) -> Vec<[f64; 4]> {
    use std::ffi::c_void;

    unsafe extern "C" {
        fn lycheecut_detect_faces(
            pixels: *const u8,
            length: usize,
            width: usize,
            height: usize,
            context: *mut c_void,
            report: unsafe extern "C" fn(*mut c_void, f64, f64, f64, f64),
        ) -> bool;
    }

    unsafe extern "C" fn report(context: *mut c_void, x: f64, y: f64, width: f64, height: f64) {
        // 回调仅在下方同步调用中顺序触发，context 指向本次调用独占的矩形列表。
        unsafe {
            (*context.cast::<Vec<[f64; 4]>>()).push([x, y, width, height]);
        }
    }

    let mut boxes = Vec::<[f64; 4]>::new();
    // 灰度数据已按宽高核验，原生端不持有 Rust 指针。失败时丢弃部分结果，沿用原焦点。
    let ok = unsafe {
        lycheecut_detect_faces(
            gray.as_ptr(),
            gray.len(),
            width,
            height,
            (&raw mut boxes).cast(),
            report,
        )
    };
    if ok {
        boxes
    } else {
        Vec::new()
    }
}

#[cfg(not(target_os = "macos"))]
fn detect_faces(_: &[u8], _: usize, _: usize) -> Vec<[f64; 4]> {
    Vec::new()
}

pub(super) fn analyze(mut framing: Value, frames: u64) -> Option<Value> {
    let width = framing["width"].as_u64()?;
    let height = framing["height"].as_u64()?;
    if framing.as_object()?.len() != 3
        || !(16..=320).contains(&width)
        || !(16..=320).contains(&height)
    {
        return None;
    }
    let pixels = (width * height) as usize;
    let samples = framing.get_mut("samples")?.as_array_mut()?;
    if !(1..=36).contains(&samples.len()) {
        return None;
    }
    for sample in samples {
        if sample.as_object()?.len() != 4
            || sample["frame"].as_u64()? >= frames
            || !(0.0..=1.0).contains(&sample["focus"].as_f64()?)
            || !(0.0..=1.0).contains(&sample["confidence"].as_f64()?)
        {
            return None;
        }
        let image = sample.as_object_mut()?.remove("image")?;
        let encoded = image.as_str()?;
        if encoded.len() != pixels.div_ceil(3) * 4 {
            return None;
        }
        let gray = STANDARD.decode(encoded).ok()?;
        if gray.len() != pixels {
            return None;
        }
        sample["faces"] = json!(normalized_faces(detect_faces(
            &gray,
            width as usize,
            height as usize
        )));
    }
    Some(framing)
}

#[cfg(test)]
mod tests {
    use super::{analyze, normalized_faces};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};

    fn sample() -> Value {
        json!({"frame": 3, "image": STANDARD.encode([127; 16 * 20]), "focus": 0.625, "confidence": 0.75})
    }

    fn input() -> Value {
        json!({"width":16,"height":20,"samples":[sample()]})
    }

    #[test]
    fn blank_frame_keeps_only_position_focus_and_empty_faces() {
        let output = analyze(input(), 4).unwrap();
        assert_eq!(
            output,
            json!({"width":16, "height":20, "samples":[
                {"frame":3,"focus":0.625,"confidence":0.75,"faces":[]}
            ]})
        );
    }

    #[test]
    fn rejects_wrong_shape_count_dimensions_and_pixel_data_without_a_partial_result() {
        for bad in [json!(null), json!({}), json!([]), json!(false)] {
            assert!(analyze(bad, 4).is_none());
        }
        for key in ["width", "height"] {
            for bad in [json!(15), json!(321), json!(16.5), json!("16"), json!(-1)] {
                let mut raw = input();
                raw[key] = bad;
                assert!(analyze(raw, 4).is_none());
            }
        }
        for bad in [
            json!([]),
            json!([null]),
            json!([[]]),
            json!(vec![sample(); 37]),
            json!({}),
        ] {
            let mut raw = input();
            raw["samples"] = bad;
            assert!(analyze(raw, 4).is_none());
        }
        let mut raw = input();
        raw["preview"] = json!("private");
        assert!(analyze(raw, 4).is_none());
        for (key, bad) in [
            ("frame", json!(-1)),
            ("frame", json!(4)),
            ("frame", json!(0.5)),
            ("focus", json!("private")),
            ("confidence", json!(null)),
            ("focus", json!(-0.1)),
            ("confidence", json!(1.1)),
            ("image", json!(false)),
            ("image", json!("!".repeat(428))),
            ("image", json!(STANDARD.encode([0; 319]))),
            ("image", json!(STANDARD.encode([0; 321]))),
            ("image", json!(STANDARD.encode([0; 102401]))),
            ("faces", json!([{"image":"private"}])),
            ("extra", json!("private")),
        ] {
            let mut raw = input();
            raw["samples"] = json!([sample(), sample()]);
            raw["samples"][0]["frame"] = json!(0);
            raw["samples"][1][key] = bad;
            assert!(analyze(raw, 4).is_none(), "{key}");
        }
        for key in ["frame", "focus", "confidence", "image"] {
            let mut raw = input();
            raw["samples"][0].as_object_mut().unwrap().remove(key);
            assert!(analyze(raw, 4).is_none(), "{key}");
        }
    }

    #[test]
    fn all_samples_fit_the_framing_message_and_drop_their_pixels() {
        let pixels = STANDARD.encode([0; 320 * 320]);
        let samples: Vec<_> = (0..36)
            .map(|frame| {
                json!({
                    "frame":frame,"focus":0,"confidence":1,"image":pixels
                })
            })
            .collect();
        let input = json!({"width":320,"height":320,"samples":samples});
        let bytes = input.to_string().len();
        assert!((1_000_000..5_000_000).contains(&bytes));
        let output = analyze(input, 36).unwrap();
        let samples = output["samples"].as_array().unwrap();
        assert_eq!(samples.len(), 36);
        for (index, sample) in samples.iter().enumerate() {
            assert_eq!(
                sample,
                &json!({"frame":index,"focus":0,"confidence":1,"faces":[]})
            );
        }
    }

    #[test]
    fn vision_rectangles_are_clipped_flipped_and_ranked_before_the_limit() {
        let mut boxes = vec![
            [0.0, 0.0, 0.0, 0.5],
            [1.0, 0.5, 0.5, 0.5],
            [0.1, 0.1, f64::NAN, 0.9],
            [0.1, f64::INFINITY, 0.2, 0.1],
            [0.2, 0.2, 0.5, -0.1],
        ];
        assert!(normalized_faces(boxes.clone()).is_empty());
        boxes.extend((1..=9).map(|i| [0.0, 0.25, i as f64 / 32.0, 0.125]));
        boxes.push([-0.125, 0.125, 0.875, 0.5]);
        boxes.push([0.5, 0.75, 0.625, 0.375]);
        let faces = json!(normalized_faces(boxes));
        assert_eq!(faces.as_array().unwrap().len(), 8);
        assert_eq!(
            faces[0],
            json!({"x":0.0,"y":0.375,"width":0.75,"height":0.5})
        );
        assert_eq!(faces[1], json!({"x":0.5,"y":0.0,"width":0.5,"height":0.25}));
        assert_eq!(faces[2]["width"], 9.0 / 32.0);
        assert_eq!(faces[7]["width"], 4.0 / 32.0);
    }
}
