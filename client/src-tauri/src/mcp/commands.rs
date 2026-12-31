//! 整片与历史工具由主窗口处理。三秒只限制命令的领取和受理回执。
use super::{protocol, Connections, Phase};
use crate::mcp_export;
use serde_json::{json, Value};
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use uuid::Uuid;

const INVALID: &str = "工具请求已失效。";
const RECEIPT_TIMEOUT: Duration = Duration::from_secs(3);

pub struct Reply {
    id: Uuid,
    sender: mpsc::SyncSender<Value>,
    deadline: Instant,
    claimed: bool,
    check_operation: bool,
}
#[derive(Default)]
pub(super) struct Pending {
    reply: Option<Reply>,
    exports: Option<mcp_export::Requests>,
}

impl Pending {
    pub(super) fn new(fixed: bool) -> Self {
        Self {
            reply: None,
            exports: fixed.then(mcp_export::Requests::default),
        }
    }

    pub(super) fn approve(&mut self, local: bool) {
        if !local {
            self.exports = None;
        }
    }
}

impl Reply {
    fn claim(&mut self, id: Uuid, now: Instant) -> Result<bool, String> {
        if self.id != id || self.claimed || now >= self.deadline {
            return Err(INVALID.into());
        }
        self.claimed = true;
        Ok(self.check_operation)
    }
    fn deliver(
        slot: &mut Option<Self>,
        id: Uuid,
        result: Value,
        now: Instant,
    ) -> Result<(), String> {
        if !slot
            .as_ref()
            .is_some_and(|entry| entry.id == id && entry.claimed && now < entry.deadline)
        {
            return Err(INVALID.into());
        }
        let entry = slot.take().ok_or(INVALID)?;
        entry
            .sender
            .send(result)
            .map_err(|_| "工具回执接收端已关闭。".into())
    }
    // 投递与超时在同一把锁下决定归属。先投递、后唤醒时仍取已排入通道的回执。
    fn finish(
        slot: &mut Option<Self>,
        id: Uuid,
        receiver: &mpsc::Receiver<Value>,
        response: Option<Value>,
    ) -> Result<Value, bool> {
        let claimed = if slot.as_ref().is_some_and(|entry| entry.id == id) {
            slot.take().is_some_and(|entry| entry.claimed)
        } else {
            true // 无法证明未领取，按结果未知处理。
        };
        response.or_else(|| receiver.try_recv().ok()).ok_or(claimed)
    }
}

#[tauri::command]
pub fn claim_mcp(
    window: tauri::WebviewWindow,
    connections: tauri::State<'_, Connections>,
    session_id: Uuid,
    call_id: Uuid,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let session = connections.find(session_id)?;
    session.with_pending(|pending, now| {
        let check = pending.reply.as_mut().ok_or(INVALID)?.claim(call_id, now)?;
        Ok(json!({"checkOperation":check}))
    })
}

#[tauri::command]
pub fn reply_mcp(
    window: tauri::WebviewWindow,
    connections: tauri::State<'_, Connections>,
    session_id: Uuid,
    call_id: Uuid,
    result: Value,
) -> Result<(), String> {
    if window.label() != "main" || !result.is_object() {
        return Err("无效工具回执".into());
    }
    let result = if result.to_string().len() > protocol::MAX_BYTES {
        json!({"code":"result_too_large"})
    } else {
        result
    };
    let session = connections.find(session_id)?;
    session.with_pending(|pending, now| {
        let accepted = mcp_export::accepted_job(&result);
        Reply::deliver(&mut pending.reply, call_id, result, now)?;
        if let Some(exports) = &mut pending.exports {
            exports.confirm(call_id, accepted, now);
        }
        Ok(())
    })
}

pub(crate) fn with_export<T>(
    app: &tauri::AppHandle,
    scope: &mcp_export::Scope,
    action: impl FnOnce(&mut mcp_export::Requests) -> Result<T, String>,
) -> Result<T, String> {
    let session = app.state::<Connections>().find(scope.session_id)?;
    session.with_export(scope, action)
}

impl super::Session {
    pub(super) fn with_export<T>(
        &self,
        scope: &mcp_export::Scope,
        action: impl FnOnce(&mut mcp_export::Requests) -> Result<T, String>,
    ) -> Result<T, String> {
        let phase = self.state.lock().map_err(crate::lock_error)?;
        let mut pending = self.pending.lock().map_err(crate::lock_error)?;
        if self.workspace != scope.workspace_id
            || !self.connected()
            || !matches!(&*phase, Phase::Approved { grant, project, until, update: None }
            if Instant::now() < *until && grant.automation && grant.selection.is_full()
            && grant.allows("request_export") && grant.id == scope.snapshot_id
            && project.id == scope.project_id && project.revision == scope.revision)
        {
            return Err(INVALID.into());
        }
        action(pending.exports.as_mut().ok_or(INVALID)?)
    }
}

#[tauri::command]
pub fn check_mcp(
    window: tauri::WebviewWindow,
    connections: tauri::State<'_, Connections>,
    session_id: Uuid,
    snapshot_id: Uuid,
) -> Result<(), String> {
    let session = connections.find(session_id)?;
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    session.check_automation(snapshot_id)
}

impl super::Session {
    pub(super) fn check_automation(&self, snapshot: Uuid) -> Result<(), String> {
        let phase = self.state.lock().map_err(crate::lock_error)?;
        if matches!(&*phase,Phase::Approved{grant,until,update: None,..} if grant.automation && grant.id==snapshot && Instant::now()<*until)
            && self.connected()
        {
            return Ok(());
        }
        Err("共享已失效，请重新配对。".into())
    }
}

// 连接由本机配对表解析，宿主请求里没有来源、授权或路径字段。
pub(crate) fn media_source(
    app: &tauri::AppHandle,
    context: &crate::local_media::grant::Context,
    scope: &crate::local_media::McpScope,
    batch: bool,
) -> Result<crate::local_media::grant::SourceLease, String> {
    use crate::local_media::grant::{Caller, SourceLease};
    let session = app.state::<Connections>().find(scope.session_id)?;
    if session.workspace != context.workspace || !session.connected() {
        return Err(INVALID.into());
    }
    let version = super::update::ProjectVersion {
        id: context.project.clone(),
        revision: context.revision.clone(),
    };
    let snapshot = scope.snapshot_id;
    let deadline = session
        .state
        .lock()
        .map_err(crate::lock_error)?
        .media_deadline(&version, Some(snapshot), Instant::now())?;
    let caller = Caller::Mcp(session.id);
    let weak = std::sync::Arc::downgrade(&session);
    Ok(SourceLease::new(
        caller,
        "本机 MCP 连接".into(),
        Some(deadline),
        move || {
            let session = weak.upgrade().ok_or(INVALID)?;
            let phase = session.state.lock().map_err(crate::lock_error)?;
            phase.media_deadline(&version, batch.then_some(snapshot), Instant::now())?;
            if !session.connected() {
                return Err(INVALID.into());
            }
            Ok(())
        },
    ))
}

pub(crate) fn check_media_selection(
    app: &tauri::AppHandle,
    workspace: &str,
    session_id: Uuid,
    snapshot_id: Uuid,
) -> Result<(), String> {
    let session = app.state::<Connections>().find(session_id)?;
    if session.workspace != workspace {
        return Err(INVALID.into());
    }
    session.check_automation(snapshot_id)
}

// 核验虽不修改文件，也会受理异步任务。未领取的命令不会创建任务。
pub(super) fn missing_reply(name: &str, claimed: bool) -> &'static str {
    if !claimed {
        return "not_ready";
    }
    if name == "verify_export" {
        return "operation_unconfirmed";
    }
    protocol::tools()
        .iter()
        .find(|tool| tool["name"] == name && tool["annotations"]["readOnlyHint"] == true)
        .map_or("operation_unconfirmed", |_| "not_ready")
}

impl super::Session {
    fn with_pending<T>(
        &self,
        action: impl FnOnce(&mut Pending, Instant) -> Result<T, String>,
    ) -> Result<T, String> {
        let phase = self.state.lock().map_err(crate::lock_error)?;
        if !self.connected() {
            return Err(INVALID.into());
        }
        let mut pending = self.pending.lock().map_err(crate::lock_error)?;
        let now = Instant::now();
        if !matches!(&*phase, Phase::Approved{grant,until,..} if (grant.automation || grant.history) && now < *until)
        {
            return Err(INVALID.into());
        }
        action(&mut pending, now)
    }

    pub fn dispatch(&self, app: &tauri::AppHandle, request: &Value) -> Value {
        let denied = || protocol::tool_result(Err(protocol::DENIED));
        let name = request["name"].as_str().unwrap_or("");
        let check_operation = missing_reply(name, true) == "operation_unconfirmed";
        let (sender, receiver) = mpsc::sync_channel(1);
        let id = Uuid::new_v4();
        let Ok(deadline) = self.with_pending(|pending, now| {
            if pending.reply.is_some() {
                return Err(INVALID.into());
            }
            let deadline = now + RECEIPT_TIMEOUT;
            mcp_export::observe(pending.exports.as_mut(), id, request, deadline)?;
            pending.reply = Some(Reply {
                id,
                sender,
                deadline,
                claimed: false,
                check_operation,
            });
            Ok(deadline)
        }) else {
            return denied();
        };
        let sent = app
            .emit_to(
                "main",
                &format!("mcp-{}", self.id),
                json!({"status":"command","callId":id,"request":request}),
            )
            .is_ok();
        let response = if sent {
            receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .ok()
        } else {
            None
        };
        let result = {
            let Ok(mut pending) = self.pending.lock() else {
                return denied();
            };
            if let Some(exports) = &mut pending.exports {
                exports.discard(id);
            }
            Reply::finish(&mut pending.reply, id, &receiver, response)
        };
        let Ok(phase) = self.state.lock() else {
            return denied();
        };
        if !matches!(&*phase, Phase::Approved{until,grant,..} if Instant::now()<*until && grant.allows(name))
        {
            return denied();
        }
        match result {
            Ok(data) if data.get("code").is_some() => {
                protocol::tool_result(Err(data["code"].as_str().unwrap_or(protocol::DENIED)))
            }
            Ok(data) => protocol::tool_result(Ok(data)),
            Err(claimed) => protocol::tool_result(Err(missing_reply(name, claimed))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn receipt(deadline: Instant) -> (Reply, mpsc::Receiver<Value>) {
        let (sender, receiver) = mpsc::sync_channel(1);
        (
            Reply {
                id: Uuid::new_v4(),
                deadline,
                claimed: false,
                sender,
                check_operation: true,
            },
            receiver,
        )
    }

    #[test]
    fn claim_and_delivery_are_single_use_with_an_exclusive_deadline() {
        let deadline = Instant::now() + RECEIPT_TIMEOUT;
        let before = deadline - Duration::from_nanos(1);
        let (mut entry, receiver) = receipt(deadline);
        let id = entry.id;
        assert!(entry.claim(id, deadline).is_err());
        assert!(entry.claim(Uuid::new_v4(), before).is_err());
        let mut slot = Some(entry);
        assert!(Reply::deliver(&mut slot, id, json!({}), before).is_err());
        let entry = slot.as_mut().unwrap();
        assert!(entry.claim(id, before).unwrap());
        assert!(entry.claim(id, before).is_err());
        assert!(Reply::deliver(&mut slot, Uuid::new_v4(), json!({}), before).is_err());
        assert!(Reply::deliver(&mut slot, id, json!({}), deadline).is_err());
        Reply::deliver(&mut slot, id, json!({"accepted":true}), before).unwrap();
        assert!(Reply::deliver(&mut slot, id, json!({}), before).is_err());
        assert_eq!(
            Reply::finish(&mut slot, id, &receiver, None),
            Ok(json!({"accepted":true}))
        );
    }

    #[test]
    fn timeout_clears_only_its_own_slot_and_closed_receiver_rejects_delivery() {
        for claimed in [false, true] {
            let now = Instant::now();
            let (mut old, receiver) = receipt(now + RECEIPT_TIMEOUT);
            let id = old.id;
            old.claimed = claimed;
            let mut slot = Some(old);
            assert_eq!(Reply::finish(&mut slot, id, &receiver, None), Err(claimed));
            assert!(slot.is_none());
            let (mut next, other) = receipt(now + RECEIPT_TIMEOUT);
            let next_id = next.id;
            next.claim(next_id, now).unwrap();
            slot = Some(next);
            assert!(Reply::deliver(&mut slot, id, json!({}), now).is_err());
            assert!(Reply::finish(&mut slot, id, &receiver, None).is_err());
            assert_eq!(slot.as_ref().unwrap().id, next_id);
            drop(other);
            assert!(Reply::deliver(&mut slot, next_id, json!({}), now).is_err());
            assert!(slot.is_none());
        }
    }

    #[test]
    fn lost_replies_only_require_reconciliation_for_submissions_and_cancellation() {
        for tool in protocol::tools() {
            let name = tool["name"].as_str().unwrap();
            assert_eq!(missing_reply(name, false), "not_ready", "{name}");
            let query = tool["annotations"]["readOnlyHint"] == true && name != "verify_export";
            assert_eq!(
                missing_reply(name, true),
                if query {
                    "not_ready"
                } else {
                    "operation_unconfirmed"
                },
                "{name}"
            );
        }
    }
}
