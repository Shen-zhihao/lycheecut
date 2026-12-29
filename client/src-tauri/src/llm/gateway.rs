//! 将模型查询、对话测试和剪辑请求交给随包 Node。原始响应与密钥不进入日志。
use super::Provider;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
pub(super) struct Reply {
    pub models: Option<Vec<String>>,
    pub content: Option<String>,
    #[serde(default)]
    pub usage: Value,
    error: Option<String>,
}

fn message(code: &str, listing: bool) -> String {
    match code {
        "unauthorized" => "密钥未通过验证，请核对服务商和密钥。",
        "forbidden" => "访问被拒绝，请检查密钥权限和模型授权。",
        "balance" => "余额或可用额度不足，请检查账户。",
        "limited" => "请求受限，请检查可用额度或稍后再试。",
        "missing" if listing => "此服务不支持自动读取模型，可在模型配置中手动指定。",
        "missing" | "invalid" => "请求未被接受，请检查模型是否支持对话。",
        "timeout" => "请求超时，请检查网络后再试。",
        "network" => "无法连接，请检查网络或服务地址。",
        "empty" => "未发现适用于对话的模型，请检查账户权限或手动指定。",
        "oversized" | "malformed" => "返回内容不完整或格式不支持。",
        _ => "模型服务暂时不可用，请稍后再试。",
    }
    .to_owned()
}

pub(super) fn request(
    node: &Path,
    provider: &Provider,
    mode: &str,
    messages: Value,
) -> Result<Reply, String> {
    let listing = mode == "models";
    let payload = json!({"baseUrl":provider.base_url,"apiKey":provider.api_key,"model":provider.model,"messages":messages,"mode":mode});
    let mut command = Command::new(node);
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .args(["--input-type=module", "-e", include_str!("gateway.mjs")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| "无法启动模型请求。")?;
    let stdout = child.stdout.take().expect("piped stdout");
    let mut stdin = child.stdin.take().expect("piped stdin");
    let limit = 2 * 1024 * 1024;
    // 读取和写入同时进行，长模型目录以及大段剪辑回复不能卡在系统管道中。
    let read = thread::spawn(move || {
        let mut data = Vec::new();
        stdout.take(limit + 1).read_to_end(&mut data)?;
        Ok::<_, std::io::Error>(data)
    });
    let write = thread::spawn(move || stdin.write_all(payload.to_string().as_bytes()));
    let deadline = Instant::now() + Duration::from_secs(if listing { 22 } else { 120 });
    let state = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                break status
                    .success()
                    .then_some(())
                    .ok_or("模型请求进程未正常结束。")
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(30)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("模型请求超时或中断。");
            }
        }
    };
    let sent = write.join();
    let received = read.join();
    state?;
    sent.map_err(|_| "模型请求中断。")?
        .map_err(|_| "模型请求发送失败。")?;
    let bytes = received
        .map_err(|_| "模型请求中断。")?
        .map_err(|_| "读取模型回复失败。")?;
    if bytes.len() > limit as usize {
        return Err(message("oversized", listing));
    }
    let reply: Reply = serde_json::from_slice(&bytes).map_err(|_| message("malformed", listing))?;
    if let Some(error) = &reply.error {
        return Err(message(error, listing));
    }
    Ok(reply)
}
