//! 模型只引用当前实录的原句和出现次序。宿主不能提供切点、路径或确认值。
use super::*;

pub(super) fn validate_plan(plan: &Value, transcript: Option<Uuid>) -> Result<(), &'static str> {
    fields(plan, &["transcriptId", "decisions"])?;
    if Some(uuid(&plan["transcriptId"])?) != transcript {
        return Err(STALE);
    }
    let rows = plan["decisions"]
        .as_array()
        .filter(|rows| rows.len() <= 20)
        .ok_or(INVALID)?;
    for row in rows {
        let mut keys = vec!["captionId", "quote", "occurrence", "reason"];
        match row["reason"].as_str() {
            Some("repetition" | "retake") => {
                keys.push("keepCaptionId");
                if !parity::ordinal(&row["keepCaptionId"], 's', 4) {
                    return Err(INVALID);
                }
            }
            Some("filler" | "tangent") => {}
            _ => return Err(INVALID),
        }
        fields(row, &keys)?;
        if !parity::ordinal(&row["captionId"], 's', 4)
            || !row["occurrence"]
                .as_u64()
                .is_some_and(|i| (1..=500).contains(&i))
            || !row["quote"].as_str().is_some_and(|s| {
                !s.is_empty()
                    && s.trim() == s
                    && s.chars().count() <= 160
                    && !s.chars().any(char::is_control)
            })
        {
            return Err(INVALID);
        }
    }
    Ok(())
}

pub(super) fn validated_review(product: &Value, summary: &Value) -> Reply {
    let Some(review) = product.get("semanticReview") else {
        return Ok(json!([]));
    };
    let rows = review
        .as_array()
        .filter(|rows| rows.len() <= 20)
        .ok_or(VERIFY)?;
    let cuts = summary["cuts"].as_array().ok_or(VERIFY)?;
    let mut result = Vec::new();
    for row in rows {
        if !parity::ordinal(&row["captionId"], 's', 4)
            || !matches!(
                row["reason"].as_str(),
                Some("filler" | "retake" | "repetition" | "tangent")
            )
            || !matches!(
                row["status"].as_str(),
                Some(
                    "selected" | "protected" | "unsafe_boundary" | "text_mismatch" | "review_only"
                )
            )
        {
            return Err(VERIFY);
        }
        let mut clean =
            json!({"captionId":row["captionId"],"status":row["status"],"reason":row["reason"]});
        if row["status"] == "selected" {
            let start = row["startFrame"].as_u64().ok_or(VERIFY)?;
            let end = row["endFrame"].as_u64().ok_or(VERIFY)?;
            if row["reason"] == "tangent"
                || start >= end
                || !cuts
                    .iter()
                    .any(|cut| cut["startFrame"] == start && cut["endFrame"] == end)
            {
                return Err(VERIFY);
            }
            clean["startFrame"] = json!(start);
            clean["endFrame"] = json!(end);
        }
        result.push(clean);
    }
    Ok(json!(result))
}

#[test]
fn only_current_transcript_can_propose_and_no_model_text_can_escape() {
    let id = Uuid::new_v4();
    let mut plan = json!({"transcriptId":id,"decisions":[{"captionId":"s1","reason":"retake","quote":"重新说","occurrence":1,"keepCaptionId":"s2"}]});
    assert_eq!(validate_plan(&plan, Some(id)), Ok(()));
    assert_eq!(validate_plan(&plan, Some(Uuid::new_v4())), Err(STALE));
    plan["decisions"][0]["startFrame"] = json!(1);
    assert_eq!(validate_plan(&plan, Some(id)), Err(INVALID));
    let mut product = json!({"semanticReview":[{"captionId":"s1","reason":"filler","status":"unsafe_boundary","quote":"private"}]});
    assert!(!validated_review(&product, &json!({"cuts":[]}))
        .unwrap()
        .to_string()
        .contains("private"));
    product["semanticReview"][0]["status"] = json!("selected");
    assert_eq!(validated_review(&product, &json!({"cuts":[]})), Err(VERIFY));
}
