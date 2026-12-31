// 只读查询限定在父模块已核验的工程快照内，不产生操作回执或改变预览确认状态。
use super::*;
use objc2_foundation::{NSRange, NSString, NSStringCompareOptions};

pub(super) fn query(active: &mut Active, name: &str, args: &Value, grant: &Grant) -> Reply {
    if !grant.edit {
        return Err("edit_not_granted");
    }
    if name == "inspect_item" {
        return item(active, args);
    }
    if !grant.processing {
        return Err("processing_not_granted");
    }
    match name {
        "inspect_caption_settings" => {
            fields(args, &["snapshotId"])?;
            caption_settings(&active.document)
        }
        "read_script" => {
            if !grant.script {
                return Err("script_not_granted");
            }
            valid_fields(args, &["snapshotId"], &["offset", "limit"])?;
            let (offset, limit) = pagination(args, 5)?;
            let rows = captions(active)?;
            let mut items = Vec::with_capacity(limit);
            for (index, caption) in rows.iter().enumerate().skip(offset).take(limit) {
                // 与编辑器 normalizeCaptions 使用同一 UTF-16 长度上限，不能截断后交付。
                if caption.text.encode_utf16().count() > 2000 {
                    return Err("result_too_large");
                }
                if caption.text.trim().is_empty() || caption.end <= caption.start {
                    return Err(BUSY);
                }
                let mut item = caption.reference(index);
                if item["endFrame"] == 0 {
                    return Err(BUSY);
                }
                item["text"] = json!(caption.text);
                items.push(item);
            }
            fit_page(&mut items)?;
            let next = offset + items.len();
            // 无界面 read_script 契约不含桌面查询的 status。
            Ok(json!({
                "items": items, "total": rows.len(),
                "nextOffset": (next < rows.len()).then_some(next)
            }))
        }
        "find_transcript" => {
            if !grant.script {
                return Err("script_not_granted");
            }
            let (offset, limit) = page_args(args, "query", 2000)?;
            let phrase = args["query"]
                .as_str()
                .filter(|text| text.chars().count() <= 120)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .ok_or(INVALID)?;
            let needle = normalized(phrase);
            let mut hits = Vec::new();
            for (index, caption) in captions(active)?.iter().enumerate() {
                if normalized(caption.text).contains(&needle) {
                    hits.push(caption.reference(index));
                }
            }
            let total = hits.len();
            Ok(page(
                hits.into_iter().skip(offset).take(limit).collect(),
                total,
                offset,
            ))
        }
        "read_word_timings" => {
            let (offset, limit) = page_args(args, "transcriptId", 100_000)?;
            let transcript = uuid(&args["transcriptId"])?;
            let (_, speech) = active
                .editing
                .speech
                .as_ref()
                .filter(|(id, _)| *id == transcript)
                .ok_or(STALE)?;
            let words = speech["words"].as_array().ok_or(BUSY)?;
            if words.len() > 99_999 {
                return Err("capacity_exceeded");
            }
            let mut items = Vec::new();
            for (index, word) in words.iter().enumerate().skip(offset).take(limit) {
                let (start, end) = times(word)?;
                let level = word["level"]
                    .as_str()
                    .filter(|level| matches!(*level, "token" | "segment"))
                    .ok_or(BUSY)?;
                items.push(json!({
                    "wordId":format!("w{}", index + 1), "level":level,
                    "startFrame":(start * 30.0).floor() as u64,
                    "endFrame":(end * 30.0).ceil() as u64,
                }));
            }
            // 未获正文授权时不读取词文本，也不暴露字幕映射或保护标签。
            if grant.script && !items.is_empty() {
                annotate(words, &captions(active)?, offset, &mut items)?;
                fit_page(&mut items)?;
            }
            Ok(page(items, words.len(), offset))
        }
        "get_candidate_summary" => summary(active, args, grant),
        _ => Err(INVALID),
    }
}

fn item(active: &Active, args: &Value) -> Reply {
    fields(args, &["snapshotId", "clipId"])?;
    let id = args["clipId"].as_str().ok_or(INVALID)?;
    let (snapshot, ordinal) = id.rsplit_once('-').ok_or(INVALID)?;
    let index = ordinal.parse::<usize>().map_err(|_| INVALID)?;
    if index.to_string() != ordinal {
        return Err(INVALID);
    }
    if uuid(&json!(snapshot))? != active.snapshot {
        return Err(STALE);
    }
    // read_timeline 按工程存放次序编号，并按真实素材去重。不能重新排序或按槽位猜测编号。
    let catalog = active.read("read_timeline", &json!({"snapshotId":active.snapshot}))?;
    let shared = catalog["items"].get(index).ok_or(STALE)?;
    let clip = &active.document.timeline()?["clips"][index];
    let duration = clip["duration"].as_u64().ok_or(BUSY)?;
    let fade_in = clip["fade_in"].as_u64().ok_or(BUSY)?;
    let fade_out = clip["fade_out"].as_u64().ok_or(BUSY)?;
    if fade_in.saturating_add(fade_out) > duration
        || !clip["volume_db"]
            .as_f64()
            .is_some_and(|db| (-60.0..=12.0).contains(&db))
    {
        return Err(BUSY);
    }
    Ok(json!({
        "status":"succeeded","clipId":shared["clipId"],"assetId":shared["assetId"],
        "startFrame":shared["startFrame"],"endFrame":shared["endFrame"],
        "sourceStartFrame":shared["sourceStartFrame"],"sourceEndFrame":shared["sourceEndFrame"],
        "volumeDb":clip["volume_db"],"fadeIn":fade_in,"fadeOut":fade_out,
    }))
}

fn caption_settings(document: &Document) -> Reply {
    let count = document.captions().len();
    if count > 2000 {
        return Err(BUSY);
    }
    Ok(json!({
        "status":"succeeded","visible":document.subtitles(),"captionCount":count,
        "style":caption_style(document)?
    }))
}

pub(super) fn caption_style(document: &Document) -> Reply {
    let style = document
        .editing()
        .and_then(|editing| editing.get("caption_style"));
    if style.is_some_and(|value| !value.is_object()) {
        return Err(BUSY);
    }
    let property = |name: &str| style.and_then(|value| value.get(name));
    let number = |name: &str, default: u64, min: f64, max: f64| {
        let value = property(name).cloned().unwrap_or_else(|| json!(default));
        value
            .as_f64()
            .filter(|v| (min..=max).contains(v))
            .ok_or(BUSY)?;
        Ok::<_, &'static str>(value)
    };
    let color = |name: &str, default: &'static str| {
        let text = property(name)
            .map_or(Some(default), Value::as_str)
            .ok_or(BUSY)?;
        if text.len() != 7
            || !text.starts_with('#')
            || !text[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(BUSY);
        }
        Ok(text)
    };
    // 只投影与 normalizeEditing 相同的七项公开样式，禁止透传扩展字段。
    Ok(json!({
        "fontSize":number("font_size",48,18.0,120.0)?,"color":color("color","#FFFFFF")?,
        "x":number("x",50,5.0,95.0)?,"y":number("y",88,5.0,95.0)?,
        "outlineWidth":number("outline_width",3,0.0,12.0)?,
        "outlineColor":color("outline_color","#000000")?,
        "background":property("background").map_or(Some(false),Value::as_bool).ok_or(BUSY)?,
    }))
}

fn page_args(args: &Value, key: &str, max_offset: u64) -> Result<(usize, usize), &'static str> {
    valid_fields(args, &["snapshotId", key], &["offset", "limit"])?;
    let offset = args
        .get("offset")
        .map_or(Some(0), Value::as_u64)
        .filter(|value| *value <= max_offset)
        .ok_or(INVALID)?;
    let limit = args
        .get("limit")
        .map_or(Some(20), Value::as_u64)
        .filter(|value| (1..=50).contains(value))
        .ok_or(INVALID)?;
    Ok((offset as usize, limit as usize))
}

fn page(items: Vec<Value>, total: usize, offset: usize) -> Value {
    let next = offset + items.len();
    json!({"status":"succeeded","items":items,"total":total,"nextOffset":(next < total).then_some(next)})
}

fn normalized(text: &str) -> String {
    NSString::from_str(text)
        .precomposedStringWithCompatibilityMapping()
        .to_string()
        .to_lowercase()
}

fn times(row: &Value) -> Result<(f64, f64), &'static str> {
    let start = row["start"].as_f64().ok_or(BUSY)?;
    let end = row["end"].as_f64().ok_or(BUSY)?;
    if !(0.0..=3600.0).contains(&start) || !(start..=3600.0).contains(&end) {
        return Err(BUSY);
    }
    Ok((start, end))
}

struct Caption<'a> {
    text: &'a str,
    start: f64,
    end: f64,
}

impl Caption<'_> {
    fn reference(&self, index: usize) -> Value {
        json!({
            "captionId": format!("s{}", index + 1),
            "startFrame": (self.start * 30.0).round() as u64,
            "endFrame": (self.end * 30.0).round() as u64,
        })
    }
}

fn read_captions(rows: &[Value]) -> Result<Vec<Caption<'_>>, &'static str> {
    if rows.len() > 2000 {
        return Err(BUSY);
    }
    rows.iter()
        .map(|row| {
            let (start, end) = times(row)?;
            let text = row["text"].as_str().ok_or(BUSY)?;
            Ok(Caption { start, end, text })
        })
        .collect()
}

fn captions(active: &Active) -> Result<Vec<Caption<'_>>, &'static str> {
    let rows = active.document.captions();
    let transcript = active
        .editing
        .speech
        .as_ref()
        .and_then(|(_, speech)| speech["captions"].as_array())
        .map(Vec::as_slice)
        .unwrap_or_default();
    if rows.is_empty() {
        return read_captions(transcript);
    }
    let mut captions = read_captions(rows)?;
    // 与 wholeEdit.alignedSegments 一致：只校准仍与原始主轨片段逐一对应的粗字幕。
    if transcript.is_empty()
        || !rows
            .iter()
            .enumerate()
            .all(|(i, row)| row["id"] == format!("segment_{}", i + 1))
    {
        return Ok(captions);
    }
    let timeline = active.document.timeline()?;
    let Some(primary) = timeline["tracks"]
        .as_array()
        .ok_or(BUSY)?
        .iter()
        .find(|track| track["kind"] == "video")
    else {
        return Ok(captions);
    };
    let mut clips = timeline["clips"]
        .as_array()
        .ok_or(BUSY)?
        .iter()
        .filter(|clip| clip["track"] == primary["id"])
        .collect::<Vec<_>>();
    clips.sort_by_key(|clip| clip["start"].as_u64());
    if clips.len() != rows.len() {
        return Ok(captions);
    }
    for (i, (clip, row)) in clips.iter().zip(&captions).enumerate() {
        let start = clip["start"].as_f64().ok_or(BUSY)?;
        let duration = clip["duration"].as_f64().ok_or(BUSY)?;
        if clip["asset"] != format!("asset_{}", i + 1)
            || clip["fade_in"] != 0
            || clip["fade_out"] != 0
            || (row.start * 30.0 - start).abs() >= 1e-8
            || (row.end * 30.0 - start - duration).abs() >= 1e-8
        {
            return Ok(captions);
        }
    }
    let speech = read_captions(transcript)?;
    let comparable = |text: &str| {
        let value = NSString::from_str(text).precomposedStringWithCompatibilityMapping();
        value.stringByReplacingOccurrencesOfString_withString_options_range(
            &NSString::from_str(r"[\p{P}\s]"),
            &NSString::from_str(""),
            NSStringCompareOptions::RegularExpressionSearch,
            NSRange::new(0, value.length()),
        )
    };
    for row in &mut captions {
        let parts = speech
            .iter()
            .filter(|part| part.start < row.end && part.end > row.start)
            .collect::<Vec<_>>();
        let (Some(first), Some(last)) = (parts.first(), parts.last()) else {
            continue;
        };
        if parts
            .iter()
            .all(|part| part.start >= row.start && part.end <= row.end)
            && comparable(&parts.iter().map(|part| part.text).collect::<String>())
                == comparable(row.text)
        {
            row.start = first.start;
            row.end = last.end;
        }
    }
    Ok(captions)
}

fn annotate(
    words: &[Value],
    captions: &[Caption<'_>],
    offset: usize,
    items: &mut [Value],
) -> Result<(), &'static str> {
    let mut groups = vec![Vec::new(); captions.len()];
    let disjoint = captions.windows(2).all(|pair| pair[0].end <= pair[1].start);
    for (index, word) in words.iter().enumerate() {
        let (start, end) = times(word)?;
        let text = word["text"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(BUSY)?;
        // 与 semanticWords 一致，选择正重叠最长的句子。等长时保留第一句。
        let first = if disjoint {
            captions.partition_point(|row| row.end <= start)
        } else {
            0
        };
        let mut best = None;
        let mut longest = 0.0;
        for (position, row) in captions.iter().enumerate().skip(first) {
            if disjoint && row.start >= end {
                break;
            }
            let overlap = end.min(row.end) - start.max(row.start);
            if overlap > longest {
                best = Some(position);
                longest = overlap;
            }
        }
        if let Some(position) = best {
            groups[position].push((index, text));
        }
        if let Some(item) = index.checked_sub(offset).and_then(|n| items.get_mut(n)) {
            if text.chars().count() > 500 {
                return Err("result_too_large");
            }
            item["text"] = json!(text);
            if let Some(position) = best {
                item["captionId"] = json!(format!("s{}", position + 1));
            }
        }
    }
    // 先按整句匹配，再投影到本页。金额优先于否定词，词与词之间不插入字符。
    let patterns = [
        ("negation", r"不要|不能|不会|不是|不用|不行|不必|没有|没|不|别|未|非|无|勿|莫"),
        ("amount", r"[¥￥$]?\s*(?:百分之)?[0-9０-９零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9０-９零〇一二两三四五六七八九]+)?\s*(?:%|％|元|块|年|月|日|岁|次|个|遍|天|小时|分钟|秒)?"),
    ].map(|(label, pattern)| (label, NSString::from_str(pattern)));
    for group in groups {
        if !group
            .iter()
            .any(|(i, _)| (offset..offset + items.len()).contains(i))
        {
            continue;
        }
        let mut joined = String::new();
        let mut owners = Vec::new();
        for (index, text) in group {
            joined.push_str(text);
            // Foundation 的匹配区间采用 UTF-16 单元，非 BMP 字符也必须占足位置。
            owners.extend(std::iter::repeat_n(index, text.encode_utf16().count()));
        }
        let sentence = NSString::from_str(&joined);
        for &(label, ref pattern) in &patterns {
            let mut cursor = 0;
            while cursor < owners.len() {
                let range = sentence.rangeOfString_options_range(
                    pattern,
                    NSStringCompareOptions::RegularExpressionSearch,
                    NSRange::new(cursor, owners.len() - cursor),
                );
                if range.length == 0 {
                    break;
                }
                cursor = range.location + range.length;
                if label == "amount" {
                    let raw = sentence.substringWithRange(range).to_string();
                    let compact =
                        raw.trim_matches(|ch: char| ch.is_whitespace() || "¥￥$".contains(ch));
                    if compact.chars().count() == 1 && "零〇一二两三四五六七八九".contains(compact)
                    {
                        continue;
                    }
                }
                for owner in &owners[range.location..cursor] {
                    if let Some(item) = owner.checked_sub(offset).and_then(|n| items.get_mut(n)) {
                        item["protected"] = json!(label);
                    }
                }
            }
        }
    }
    Ok(())
}

fn summary(active: &Active, args: &Value, grant: &Grant) -> Reply {
    fields(args, &["snapshotId", "candidateId"])?;
    let id = uuid(&args["candidateId"])?;
    // 不调用会回收过期候选的 current，也不通过 review_edit 更改已复核标志。
    let candidate = active
        .editing
        .candidate
        .as_ref()
        .filter(|candidate| candidate.id == id)
        .ok_or(STALE)?;
    candidate.require_access(grant)?;
    let remaining = candidate
        .expires
        .checked_duration_since(Instant::now())
        .filter(|value| !value.is_zero())
        .ok_or(STALE)?;
    let expires = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::from_std(remaining).map_err(|_| BUSY)?)
        .ok_or(BUSY)?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let findings = match &candidate.visual {
        None => 0,
        Some(report) => report["items"].as_array().ok_or(BUSY)?.len(),
    };
    let mut result = json!({
        "candidateId":candidate.id,
        "status":if candidate.preview.is_some() { "requires_human_review" } else { "previewing" },
        "frames":candidate.summary["frames"].as_u64().ok_or(BUSY)?,
        "sourceFrames":candidate.summary["sourceFrames"].as_u64().ok_or(BUSY)?,
        "changeCount":candidate.summary["changes"].as_u64().ok_or(BUSY)?,
        "visualFindings":findings, "affectedTracks":candidate.affected_tracks, "expiresAt":expires
    });
    if let Some(shots) = candidate
        .story_shots
        .as_ref()
        .filter(|shots| !shots.is_empty())
    {
        result["shots"] = json!(shots);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (Active, Grant) {
        let config = serde_json::from_value(json!({
            "schema_version":1,"active_root":"synthetic","previous_roots":[],"cache_root":null
        }))
        .unwrap();
        let mut grant = Grant::new("test", &config);
        grant.edit = true;
        grant.processing = true;
        let mut projects = Projects::default();
        projects.activate(Document::blank("test", "查询测试").unwrap());
        (projects.active.take().unwrap(), grant)
    }

    fn set_editing(active: &mut Active, editing: Value) {
        active.document = active
            .document
            .candidate(&json!({
                "timeline":active.document.timeline().unwrap(), "editing":editing, "subtitles":true
            }))
            .unwrap();
    }

    fn call(active: &mut Active, grant: &Grant, name: &str, mut args: Value) -> Reply {
        args["snapshotId"] = json!(active.snapshot);
        query(active, name, &args, grant)
    }

    #[test]
    fn item_reuses_snapshot_order_and_deduplicated_assets_with_edit_only() {
        let (mut active, mut grant) = fixture();
        grant.processing = false;
        for marker in ["a", "b", "a"] {
            active
                .document
                .append(crate::project::ProjectAsset {
                    asset_id: format!("{}.mp4", marker.repeat(64)),
                    name: "private.mov".into(),
                    kind: "video".into(),
                    duration: Some(10.0),
                    has_audio: Some(true),
                })
                .unwrap();
        }
        let mut timeline = active.document.timeline().unwrap().clone();
        let clip = &mut timeline["clips"][2];
        clip["in"] = json!(17);
        clip["duration"] = json!(60);
        clip["sourceDuration"] = json!(120);
        clip["fade_in"] = json!(3);
        clip["fade_out"] = json!(5);
        clip["volume_db"] = json!(-6.25);
        timeline["clips"].as_array_mut().unwrap().swap(0, 1);
        active.document = active
            .document
            .candidate(&json!({
                "timeline":timeline, "editing":{"captions":[]}, "subtitles":false
            }))
            .unwrap();
        let catalog = active
            .read("read_timeline", &json!({"snapshotId":active.snapshot}))
            .unwrap();
        let clip_id = catalog["items"][2]["clipId"].clone();
        let expected = json!({
            "status":"succeeded", "clipId":clip_id, "assetId":catalog["items"][1]["assetId"],
            "startFrame":600, "endFrame":660, "sourceStartFrame":17, "sourceEndFrame":137,
            "volumeDb":-6.25, "fadeIn":3, "fadeOut":5
        });
        assert_eq!(
            call(
                &mut active,
                &grant,
                "inspect_item",
                json!({"clipId":clip_id})
            ),
            Ok(expected)
        );
        let legacy = call(
            &mut active,
            &grant,
            "inspect_item",
            json!({"clipId":catalog["items"][0]["clipId"]}),
        )
        .unwrap();
        assert_eq!(legacy["sourceEndFrame"], 300);
        for malformed in [
            "local-id".to_owned(),
            format!("{}-01", active.snapshot),
            format!("{}-+1", active.snapshot),
        ] {
            assert_eq!(
                call(
                    &mut active,
                    &grant,
                    "inspect_item",
                    json!({"clipId":malformed})
                ),
                Err(INVALID)
            );
        }
        active.snapshot = Uuid::new_v4();
        assert_eq!(
            call(
                &mut active,
                &grant,
                "inspect_item",
                json!({"clipId":clip_id})
            ),
            Err(STALE)
        );
        assert_eq!(
            call(&mut active, &grant, "inspect_item", json!({"clipId":42})),
            Err(INVALID)
        );
        grant.edit = false;
        assert_eq!(
            call(
                &mut active,
                &grant,
                "inspect_item",
                json!({"clipId":clip_id})
            ),
            Err("edit_not_granted")
        );
    }

    #[test]
    fn caption_settings_project_only_public_style_and_use_switch_even_without_text() {
        let (mut active, grant) = fixture();
        set_editing(&mut active, json!({"captions":[]}));
        let defaults = call(&mut active, &grant, "inspect_caption_settings", json!({})).unwrap();
        assert_eq!(
            defaults,
            json!({"status":"succeeded","visible":true,"captionCount":0,"style":{
                "fontSize":48,"color":"#FFFFFF","x":50,"y":88,"outlineWidth":3,
                "outlineColor":"#000000","background":false
            }})
        );
        set_editing(
            &mut active,
            json!({
                "captions":[{"start":0,"end":1,"text":"private"}],
                "caption_style":{"font_size":62,"color":"#aB0011","outline_width":0,"y":77,
                    "outline_color":"#222222","background":true,"word_mode":"highlight","text":"private"}
            }),
        );
        assert_eq!(
            call(&mut active, &grant, "inspect_caption_settings", json!({})).unwrap(),
            json!({"status":"succeeded","visible":true,"captionCount":1,"style":{
                "fontSize":62,"color":"#aB0011","x":50,"y":77,"outlineWidth":0,
                "outlineColor":"#222222","background":true
            }})
        );
        for style in [
            json!({"x":4}),
            json!({"color":"private"}),
            json!({"background":"false"}),
            json!({"outline_width":13}),
        ] {
            set_editing(&mut active, json!({"captions":[],"caption_style":style}));
            assert!(call(&mut active, &grant, "inspect_caption_settings", json!({})).is_err());
        }
    }

    #[test]
    fn search_normalizes_unicode_and_paginates_hits_not_source_rows() {
        let (mut active, mut grant) = fixture();
        let rows = json!({"captions":[
            {"start":0,"end":1,"text":"无关"},
            {"start":1.02,"end":1.8,"text":"ＡＢＣ ①"},
            {"start":2,"end":2.9,"text":"其他"},
            {"start":3,"end":3.39,"text":"abc 1"}
        ]});
        set_editing(&mut active, rows);
        let args = json!({"query":" AbC 1 ","limit":1});
        assert_eq!(
            call(&mut active, &grant, "find_transcript", args.clone()),
            Err("script_not_granted")
        );
        grant.script = true;
        assert_eq!(
            call(&mut active, &grant, "find_transcript", args).unwrap(),
            json!({"status":"succeeded","items":[{"captionId":"s2","startFrame":31,"endFrame":54}],"total":2,"nextOffset":1})
        );
        assert_eq!(
            call(
                &mut active,
                &grant,
                "find_transcript",
                json!({"query":"abc 1","offset":1})
            )
            .unwrap(),
            json!({"status":"succeeded","items":[{"captionId":"s4","startFrame":90,"endFrame":102}],"total":2,"nextOffset":null})
        );
        assert_eq!(
            call(
                &mut active,
                &grant,
                "find_transcript",
                json!({"query":"😀".repeat(120)})
            )
            .unwrap()["total"],
            0
        );
        for args in [
            json!({"query":"😀".repeat(121)}),
            json!({"query":"   "}),
            json!({"query":"x","limit":51}),
            json!({"query":"x","offset":2001}),
            json!({"query":"x","offset":-1}),
            json!({"query":"x","operationId":Uuid::new_v4()}),
        ] {
            assert_eq!(
                call(&mut active, &grant, "find_transcript", args),
                Err(INVALID)
            );
        }
    }

    #[test]
    fn read_script_requires_both_grants_and_only_accepts_headless_pagination() {
        let (mut active, mut grant) = fixture();
        assert_eq!(
            call(&mut active, &grant, "read_script", json!({})),
            Err("script_not_granted")
        );
        grant.script = true;
        grant.processing = false;
        assert_eq!(
            call(&mut active, &grant, "read_script", json!({})),
            Err("processing_not_granted")
        );
        grant.processing = true;
        for args in [
            json!({"limit":0}),
            json!({"limit":6}),
            json!({"limit":1.5}),
            json!({"offset":-1}),
            json!({"offset":2001}),
            json!({"offset":"2"}),
            json!({"transcriptId":Uuid::new_v4()}),
            json!({"operationId":Uuid::new_v4()}),
        ] {
            assert_eq!(call(&mut active, &grant, "read_script", args), Err(INVALID));
        }
        assert_eq!(
            call(
                &mut active,
                &grant,
                "read_script",
                json!({"offset":2000,"limit":5})
            )
            .unwrap(),
            json!({"items":[],"nextOffset":null,"total":0})
        );
    }

    #[test]
    fn read_script_falls_back_to_current_speech_with_stable_ids_and_no_status() {
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let rows = (0..6).map(|i| json!({
            "id":"internal","start":i,"end":i as f64+0.41,"text":format!("第{i}句"),"private":"secret"
        })).collect::<Vec<_>>();
        active.editing.speech = Some((Uuid::new_v4(), json!({"captions":rows})));
        let first = call(&mut active, &grant, "read_script", json!({})).unwrap();
        assert_eq!(first["items"].as_array().unwrap().len(), 5);
        assert_eq!(first["total"], 6);
        assert_eq!(first["nextOffset"], 5);
        assert!(first.get("status").is_none());
        let last = call(
            &mut active,
            &grant,
            "read_script",
            json!({"offset":5,"limit":1}),
        )
        .unwrap();
        assert_eq!(
            last,
            json!({
                "items":[{"captionId":"s6","startFrame":150,"endFrame":162,"text":"第5句"}],
                "total":6,"nextOffset":null
            })
        );
        let hit = call(
            &mut active,
            &grant,
            "find_transcript",
            json!({"query":"第5句"}),
        )
        .unwrap();
        assert_eq!(hit["items"][0]["captionId"], last["items"][0]["captionId"]);
    }

    #[test]
    fn read_script_rejects_invalid_or_oversized_text_without_returning_partial_content() {
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let limit = "字".repeat(2000);
        set_editing(
            &mut active,
            json!({"captions":[
                {"start":0,"end":1,"text":limit},
                {"start":1,"end":2,"text":"密".repeat(2001)}
            ]}),
        );
        let page = call(&mut active, &grant, "read_script", json!({"limit":1})).unwrap();
        assert_eq!(page["items"][0]["text"], limit);
        assert_eq!(page["nextOffset"], 1);
        assert_eq!(
            call(&mut active, &grant, "read_script", json!({})),
            Err("result_too_large")
        );
        set_editing(
            &mut active,
            json!({"captions":[{"start":0,"end":1,"text":"😀".repeat(1001)}]}),
        );
        assert_eq!(
            call(&mut active, &grant, "read_script", json!({})),
            Err("result_too_large")
        );
        for text in [json!("   \n"), json!(""), json!(42), Value::Null] {
            set_editing(
                &mut active,
                json!({"captions":[{"start":0,"end":1,"text":text}]}),
            );
            assert!(call(&mut active, &grant, "read_script", json!({})).is_err());
        }
        set_editing(
            &mut active,
            json!({"captions":[{"start":0,"end":0.001,"text":"零帧"}]}),
        );
        assert!(call(&mut active, &grant, "read_script", json!({})).is_err());
    }

    #[test]
    fn read_script_keeps_escaped_lines_whole_across_protocol_sized_pages() {
        use crate::mcp::protocol;
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let text = format!("A{}", "\u{1}".repeat(1999));
        let rows = (0..5)
            .map(|i| json!({"start":i,"end":i + 1,"text":text}))
            .collect::<Vec<_>>();
        set_editing(&mut active, json!({"captions":rows}));
        let mut offset = 0;
        while offset < 5 {
            let result =
                call(&mut active, &grant, "read_script", json!({"offset":offset})).unwrap();
            let packet = json!({"jsonrpc":"2.0","id":"\u{1}".repeat(protocol::MAX_ID_BYTES),
                "result":protocol::tool_result(Ok(result.clone()))});
            assert!(packet.to_string().len() < protocol::MAX_BYTES);
            assert_eq!(result["total"], 5);
            assert!(result.get("status").is_none());
            let items = result["items"].as_array().unwrap();
            assert!(!items.is_empty());
            for item in items {
                offset += 1;
                assert_eq!(item["captionId"], format!("s{offset}"));
                assert_eq!(item["text"], text);
            }
            assert_eq!(result["nextOffset"], json!((offset < 5).then_some(offset)));
        }
    }

    #[test]
    fn original_segments_use_verified_speech_bounds_but_keep_edited_subtitles() {
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let mut timeline = active.document.timeline().unwrap().clone();
        timeline["clips"] = json!([{
            "id":"take","asset":"asset_1","track":"v1","start":0,"duration":60,
            "in":0,"fade_in":0,"fade_out":0,"volume_db":0
        }]);
        let asset = crate::project::ProjectAsset {
            asset_id: format!("{}.mp4", "a".repeat(64)),
            name: "synthetic".into(),
            kind: "video".into(),
            duration: Some(2.0),
            has_audio: Some(true),
        };
        active.document = active
            .document
            .montage(timeline, [("asset_1".into(), asset)].into())
            .unwrap();
        let id = Uuid::new_v4();
        active.editing.speech = Some((
            id,
            json!({
                "captions":[{"start":0.5,"end":1.2,"text":"校对 ABC"}],
                "words":[
                    {"text":"前导","start":0.1,"end":0.2,"level":"token"},
                    {"text":"校对","start":0.5,"end":1.0,"level":"token"}
                ]
            }),
        ));
        for (text, start, end) in [("校对ＡＢＣ。", 15, 36), ("校对后的内容", 0, 60)] {
            set_editing(
                &mut active,
                json!({"captions":[{"id":"segment_1","text":text,"start":0,"end":2}]}),
            );
            let rows = call(
                &mut active,
                &grant,
                "find_transcript",
                json!({"query":"校对"}),
            )
            .unwrap();
            assert_eq!(
                rows["items"],
                json!([{"captionId":"s1","startFrame":start,"endFrame":end}])
            );
            let script = call(&mut active, &grant, "read_script", json!({})).unwrap();
            assert_eq!(
                script,
                json!({
                    "items":[{"captionId":"s1","text":text,"startFrame":start,"endFrame":end}],
                    "total":1,"nextOffset":null
                })
            );
            let words = call(
                &mut active,
                &grant,
                "read_word_timings",
                json!({"transcriptId":id}),
            )
            .unwrap();
            assert_eq!(words["items"][0]["captionId"].is_null(), start == 15);
            assert_eq!(words["items"][1]["captionId"], "s1");
        }
    }

    #[test]
    fn words_use_longest_overlap_first_tie_and_whole_sentence_protection() {
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let id = Uuid::new_v4();
        set_editing(
            &mut active,
            json!({"captions":[
                {"start":0,"end":1.5,"text":"工程字幕一"},
                {"start":1,"end":3,"text":"工程字幕二"}
            ]}),
        );
        active.editing.speech = Some((
            id,
            json!({
                "captions":[{"start":0,"end":3,"text":"无关实录"}],
                "words":[
                    {"start":0.1,"end":0.2,"text":"😀","level":"token"},
                    {"start":0.3,"end":0.4,"text":"没","level":"token"},
                    {"start":0.4,"end":0.5,"text":"有","level":"token"},
                    {"start":1.1,"end":1.2,"text":"一","level":"token"},
                    {"start":1.4,"end":1.8,"text":"次","level":"token"},
                    {"start":2.1,"end":2.2,"text":"￥１０.５","level":"token"},
                    {"start":2.3,"end":2.4,"text":"元","level":"token"}
                ]
            }),
        ));
        let response = call(
            &mut active,
            &grant,
            "read_word_timings",
            json!({"transcriptId":id}),
        )
        .unwrap();
        let rows = &response["items"];
        assert!(rows[0].get("protected").is_none());
        assert_eq!(rows[1]["protected"], "negation");
        assert_eq!(rows[2]["protected"], "negation");
        assert_eq!(rows[3]["captionId"], "s1");
        assert_eq!(rows[4]["captionId"], "s2");
        assert!(rows[3].get("protected").is_none() && rows[4].get("protected").is_none());
        assert_eq!(rows[5]["protected"], "amount");
        assert_eq!(rows[6]["protected"], "amount");
    }

    #[test]
    fn long_authorized_word_pages_fit_protocol_and_resume_without_skips() {
        use crate::mcp::protocol;
        let (mut active, mut grant) = fixture();
        grant.script = true;
        let id = Uuid::new_v4();
        let words =
            vec![json!({"start":0,"end":0.1,"level":"segment","text":"汉".repeat(500)}); 50];
        active.editing.speech = Some((id, json!({"words":words,"captions":[]})));
        let mut offset = 0;
        loop {
            let result = call(
                &mut active,
                &grant,
                "read_word_timings",
                json!({"transcriptId":id,"offset":offset,"limit":50}),
            )
            .unwrap();
            let packet = json!({"jsonrpc":"2.0","id":"\u{1}".repeat(protocol::MAX_ID_BYTES),
                "result":protocol::tool_result(Ok(result.clone()))});
            assert!(packet.to_string().len() < protocol::MAX_BYTES);
            let items = result["items"].as_array().unwrap();
            assert!(!items.is_empty());
            for item in items {
                offset += 1;
                assert_eq!(item["wordId"], format!("w{offset}"));
            }
            if result["nextOffset"].is_null() {
                break;
            }
            assert_eq!(result["nextOffset"], offset);
        }
        assert_eq!(offset, 50);
    }

    #[test]
    fn word_pages_preserve_ids_redact_ungranted_text_and_detect_cross_page_protection() {
        let (mut active, mut grant) = fixture();
        let id = Uuid::new_v4();
        active.editing.speech = Some((
            id,
            json!({
                "captions":[{"text":"私密","start":0,"end":3}],
                "words":[
                    {"text":"不","start":0.01,"end":0.11,"level":"token","asset":"private"},
                    {"text":"要","start":0.13,"end":0.2,"level":"token"},
                    {"text":"三","start":0.2,"end":0.3,"level":"token"},
                    {"text":"万","start":0.3,"end":0.4,"level":"token"},
                    {"text":"元","start":0.4,"end":0.5,"level":"token"},
                    {"text":"未映射","start":4,"end":4.5,"level":"segment"}
                ]
            }),
        ));
        let args = json!({"transcriptId":id,"limit":1});
        assert_eq!(
            call(&mut active, &grant, "read_word_timings", args.clone()).unwrap(),
            json!({"status":"succeeded","items":[{"wordId":"w1","startFrame":0,"endFrame":4,"level":"token"}],"total":6,"nextOffset":1})
        );
        grant.script = true;
        let page = call(
            &mut active,
            &grant,
            "read_word_timings",
            json!({"transcriptId":id,"offset":1,"limit":2}),
        )
        .unwrap();
        assert_eq!(
            page["items"],
            json!([
                {"wordId":"w2","captionId":"s1","startFrame":3,"endFrame":6,"level":"token","text":"要","protected":"negation"},
                {"wordId":"w3","captionId":"s1","startFrame":6,"endFrame":9,"level":"token","text":"三","protected":"amount"}
            ])
        );
        let end = call(
            &mut active,
            &grant,
            "read_word_timings",
            json!({"transcriptId":id,"offset":4}),
        )
        .unwrap();
        assert_eq!(end["items"][0]["protected"], "amount");
        assert_eq!(
            end["items"][1],
            json!({"wordId":"w6","startFrame":120,"endFrame":135,"level":"segment","text":"未映射"})
        );
        assert_eq!(
            call(
                &mut active,
                &grant,
                "read_word_timings",
                json!({"transcriptId":Uuid::new_v4()})
            ),
            Err(STALE)
        );
        assert_eq!(
            call(
                &mut active,
                &grant,
                "read_word_timings",
                json!({"transcriptId":"not-id"})
            ),
            Err(INVALID)
        );
    }

    #[test]
    fn word_paging_allows_more_than_two_thousand_and_checks_limits() {
        let (mut active, grant) = fixture();
        let id = Uuid::new_v4();
        let words = vec![json!({"start":0,"end":0.1,"level":"token","text":"词"}); 2022];
        active.editing.speech = Some((id, json!({"words":words,"captions":[]})));
        let page = call(
            &mut active,
            &grant,
            "read_word_timings",
            json!({"transcriptId":id,"offset":2001}),
        )
        .unwrap();
        assert_eq!(page["items"].as_array().unwrap().len(), 20);
        assert_eq!(page["items"][0]["wordId"], "w2002");
        assert_eq!(page["nextOffset"], 2021);
        assert_eq!(
            call(
                &mut active,
                &grant,
                "read_word_timings",
                json!({"transcriptId":id,"offset":100000})
            )
            .unwrap()["items"],
            json!([])
        );
        for args in [
            json!({"transcriptId":id,"offset":100001}),
            json!({"transcriptId":id,"limit":0}),
            json!({"transcriptId":id,"limit":51}),
            json!({"transcriptId":id,"offset":1.5}),
        ] {
            assert_eq!(
                call(&mut active, &grant, "read_word_timings", args),
                Err(INVALID)
            );
        }
    }

    #[test]
    fn timing_only_never_exposes_text_and_an_oversized_word_does_not_block_other_pages() {
        let (mut active, mut grant) = fixture();
        let id = Uuid::new_v4();
        let args = json!({"transcriptId":id,"limit":1});
        assert_eq!(
            call(&mut active, &grant, "read_word_timings", args.clone()),
            Err(STALE)
        );
        active.editing.speech = Some((
            id,
            json!({
                "captions":[],
                "words":[
                    {"start":0,"end":0.2,"level":"segment","text":"密".repeat(501)},
                    {"start":0.2,"end":0.3,"level":"token","text":"短"}
                ]
            }),
        ));
        let times = call(&mut active, &grant, "read_word_timings", args.clone()).unwrap();
        assert_eq!(
            times["items"][0],
            json!({"wordId":"w1","level":"segment","startFrame":0,"endFrame":6})
        );
        grant.script = true;
        assert_eq!(
            call(&mut active, &grant, "read_word_timings", args),
            Err("result_too_large")
        );
        let tail = call(
            &mut active,
            &grant,
            "read_word_timings",
            json!({"transcriptId":id,"offset":1}),
        )
        .unwrap();
        assert_eq!(tail["items"][0]["wordId"], "w2");
        assert_eq!(tail["items"][0]["text"], "短");
    }

    #[test]
    fn candidate_summary_reads_counts_and_expiry_without_reviewing_or_discarding() {
        let (mut active, grant) = fixture();
        let id = Uuid::new_v4();
        let args = json!({"candidateId":id});
        active.editing.candidate = Some(Candidate {
            id,
            story_shots: None,
            document: active.document.clone(),
            expires: Instant::now() + Duration::from_secs(90),
            summary: json!({"changes":3,"sourceFrames":120,"frames":90,"internal":"private"}),
            visual: Some(json!({"items":[{"kind":"dark"},{"kind":"blur"}],"limitReached":true})),
            affected_tracks: vec!["对白".into(), "补画".into()],
            montage: None,
            preview: None,
            read_all: false,
            read_until: 17,
            reviewed: false,
        });
        let mut result = call(&mut active, &grant, "get_candidate_summary", args.clone()).unwrap();
        let expires =
            chrono::DateTime::parse_from_rfc3339(result["expiresAt"].as_str().unwrap()).unwrap();
        assert!((85..=90).contains(&(expires.to_utc() - chrono::Utc::now()).num_seconds()));
        result.as_object_mut().unwrap().remove("expiresAt");
        assert_eq!(
            result,
            json!({"candidateId":id,"status":"previewing","frames":90,"sourceFrames":120,
            "changeCount":3,"visualFindings":2,"affectedTracks":["对白","补画"]})
        );
        assert_eq!(
            call(
                &mut active,
                &grant,
                "get_candidate_summary",
                json!({"candidateId":Uuid::new_v4()})
            ),
            Err(STALE)
        );
        active.editing.candidate.as_mut().unwrap().visual = None;
        assert_eq!(
            call(&mut active, &grant, "get_candidate_summary", args.clone()).unwrap()
                ["visualFindings"],
            0
        );
        let candidate = active.editing.candidate.as_mut().unwrap();
        assert!(!candidate.reviewed && !candidate.read_all && candidate.read_until == 17);
        candidate.expires = Instant::now();
        assert_eq!(
            call(&mut active, &grant, "get_candidate_summary", args),
            Err(STALE)
        );
        assert!(active.editing.candidate.is_some());
    }

    #[test]
    fn processing_queries_fail_closed_and_reject_unexpected_fields() {
        let (mut active, mut grant) = fixture();
        grant.script = true;
        for name in [
            "inspect_caption_settings",
            "find_transcript",
            "read_word_timings",
            "get_candidate_summary",
        ] {
            grant.processing = false;
            assert_eq!(
                call(&mut active, &grant, name, json!({})),
                Err("processing_not_granted")
            );
            grant.processing = true;
            assert_eq!(
                call(
                    &mut active,
                    &grant,
                    name,
                    json!({"operationId":Uuid::new_v4()})
                ),
                Err(INVALID)
            );
        }
    }
}
