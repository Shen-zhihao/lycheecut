// 产品名称和授权文案由桌面宿主提供，通用剪辑协议不绑定具体业务。
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

pub fn server_name() -> &'static str {
    option_env!("LYCHEECUT_MCP_SERVER_NAME").unwrap_or("lycheecut")
}

pub fn host_label() -> &'static str {
    option_env!("LYCHEECUT_MCP_HOST_LABEL").unwrap_or("LycheeCut（荔剪）")
}

pub fn desktop_config(argument: &str) -> Result<Value, String> {
    let command = std::env::current_exe().map_err(|_| "无法定位 LycheeCut 主程序。")?;
    Ok(json!({"command":command,"args":["--stdio",argument],"serverName":server_name()}))
}

// 连接信息和工具调用共用随应用生成的图标，客户端无需发起网络请求。
fn icons() -> Value {
    let icon = STANDARD.encode(include_bytes!("../../icons/mcp.png"));
    json!([{
        "src": format!("data:image/png;base64,{icon}"),
        "mimeType": "image/png",
        "sizes": ["64x64"]
    }])
}

pub fn server_info(name: &str) -> Value {
    json!({
        "name": name,
        "version": env!("CARGO_PKG_VERSION"),
        "icons": icons()
    })
}

// 在清单首次加载时添加图标，让分页按包括图标在内的实际字节数计算。
pub fn tool_catalog(source: &str) -> Vec<Value> {
    let mut tools: Vec<Value> = serde_json::from_str(source).expect("内置剪辑操作清单无效");
    let icons = icons();
    for tool in &mut tools {
        tool["icons"] = icons.clone();
    }
    tools
}

pub fn instructions(fixed: bool) -> String {
    let recovery = if fixed {
        "固定配置会自动接入当前已打开的剪辑工程。本机 Agent 无需单独开启共享或批准连接；若返回 unavailable，请确认 LycheeCut 停留在编辑工程后稍后重试。"
    } else {
        "一次性配置已失效，请用户在目标工程重新生成一次性配置并连接。"
    };
    format!(
        "只通过本服务提供的原生 MCP 工具读取和操作工程。已有工具能完成的读取、转写、试剪、审片、导出和核验必须直接调用本服务；不得改用 computer-use、屏幕截图、界面点击、读取应用缓存或自建 stdio 脚本。当前会话没有剪辑 MCP 工具时停止并告知用户宿主未接入。先用 get_connection_status 自检，可传 waitMs（最多 30000）单次等待桌面自动接入。approved 后立即返回，不能用它等待任务。转写、试剪、导出等异步任务按原 jobId 间隔查询 get_job，串行调用。等待批准时可使用 ping 和 tools/list，其他工程请求会立即返回 not_ready。awaiting_approval 时继续等待一次状态变化，不要求用户手动批准。素材选择、应用候选、保存、导出确认和选址均由用户在{}桌面亲自完成，不得通过电脑操作替用户点击。桌面操作只在工具清单明确缺少该能力时用于补位，并先向用户说明缺项。发送 notifications/cancelled 取消匹配的状态等待。若桌面已完成回执则采用该结果，取消不能影响后续请求。unavailable 时暂停工程操作。{recovery}仅在 approved 后用 get_capabilities 核对授权。仅核对历史时用 get_operation_receipt，无需快照。执行剪辑先用 get_edit_context 获取当前 snapshotId。空工程可请求导入，get_project_status 可查保存与任务状态。经用户逐次确认导入、应用或保存后，先用 get_edit_context 取新快照，再查原任务继续。连接仍获批时无需重新配对。整片精剪和正文需分别授权。",
        host_label()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instructions_require_native_mcp_and_user_confirmation() {
        let fixed = instructions(true);
        for phrase in [
            "原生 MCP 工具",
            "不得改用 computer-use",
            "桌面亲自完成",
            "不得通过电脑操作替用户点击",
            "工具清单明确缺少该能力",
        ] {
            assert!(fixed.contains(phrase), "缺少约束：{phrase}");
        }
        assert!(fixed.contains("自动接入当前已打开的剪辑工程"));
        assert!(instructions(false).contains("请用户在目标工程重新生成"));
    }
}
