//! 后台 MCP 桥接。它拥有 Agent 的 stdio 生命周期，桌面编辑器只提供可重连的工程通道。
//! Output buffering keeps stdin EOF observable under backpressure.
use super::{
    connect,
    protocol::{self, Action, Bridge},
    transport::{self, ReadState, Reply, Request},
};
use serde_json::Value;
use std::{
    collections::VecDeque,
    io,
    os::fd::{AsRawFd, RawFd},
    os::unix::net::UnixStream,
    time::{Duration, Instant},
};
use uuid::Uuid;

const OUTPUT_HIGH_WATER: usize = 256 * 1024;
const OUTPUT_READ_WATER: usize = OUTPUT_HIGH_WATER - protocol::MAX_BYTES;
const DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const CANCEL_ACK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Mode<'a> {
    Managed,
    Once(Uuid),
    Fixed(&'a str),
    Headless(&'a str),
    LocalHeadless(&'a str, Uuid),
}

fn mode<'a>(
    identifier: &'a str,
    mut arguments: impl Iterator<Item = std::ffi::OsString>,
) -> Option<Mode<'a>> {
    let value = arguments.next()?;
    if let Some(option) = arguments.next() {
        if value != "--headless" || option != "--local" {
            return None;
        }
        let raw = arguments.next()?;
        let id = super::headless::local::id(raw.to_str()?).ok()?;
        return arguments
            .next()
            .is_none()
            .then_some(Mode::LocalHeadless(identifier, id));
    }
    match value.to_str()? {
        "--agent" => Some(Mode::Managed),
        "--pair" => Some(Mode::Fixed(identifier)),
        "--headless" => Some(Mode::Headless(identifier)),
        other => Uuid::parse_str(other)
            .ok()
            .filter(|id| !id.is_nil() && id.to_string().eq_ignore_ascii_case(other))
            .map(Mode::Once),
    }
}

struct Desktop {
    id: Uuid,
    stream: UnixStream,
    incoming: transport::Lines,
}

impl Desktop {
    fn new((id, stream): (Uuid, UnixStream)) -> Self {
        Self {
            id,
            stream,
            incoming: transport::Lines::default(),
        }
    }
}

pub fn stdio(identifier: &str) {
    let Some(mode) = mode(identifier, std::env::args_os().skip(2)) else {
        return;
    };
    if mode != Mode::Managed && std::env::var_os("LYCHEECUT_AGENT_KEY").is_some() {
        return;
    }
    let mode = if mode == Mode::Managed {
        use crate::agent_connections::{start, Route};
        match start(identifier) {
            Ok(Route::Desktop { .. }) => Mode::Fixed(identifier),
            Ok(Route::Account { .. }) => Mode::Headless(identifier),
            Ok(Route::Local { workspace, .. }) => Mode::LocalHeadless(identifier, workspace),
            Ok(Route::Pending) => Mode::Managed,
            Err(_) => return,
        }
    } else if matches!(mode, Mode::Fixed(_))
        && super::daemon::proxy_stdio(identifier).unwrap_or(false)
    {
        return;
    } else {
        mode
    };
    bridge(mode, io::stdin().as_raw_fd(), io::stdout().as_raw_fd());
}

pub(super) fn bridge(mode: Mode<'_>, input_fd: RawFd, output_fd: RawFd) {
    if transport::set_nonblocking(input_fd).is_err()
        || transport::set_nonblocking(output_fd).is_err()
    {
        return;
    }

    let mut bridge = Bridge::default();
    bridge.fixed = matches!(mode, Mode::Fixed(_));
    if let Mode::Headless(identifier) = mode {
        bridge.headless = Some(super::headless::Session::from_stdio(identifier, None));
    }
    if let Mode::LocalHeadless(identifier, id) = mode {
        bridge.headless = Some(super::headless::Session::from_stdio(identifier, Some(id)));
    }
    let mut connection: Option<Desktop> = None;
    let mut input = transport::Lines::default();
    let mut pending: Option<PendingCall> = None;
    let mut next_id = 1u64;
    let mut output = StdoutBuffer::default();
    let mut drain_until = None;

    loop {
        if drain_until.is_some_and(|end| output.is_empty() || Instant::now() >= end) {
            break;
        }
        if expire_call(&mut connection, &mut pending, &mut output, Instant::now()).is_err() {
            break;
        }

        while drain_until.is_none() && output.can_read_input() {
            let line = match input.next() {
                Ok(Some(line)) => line,
                Ok(None) => break,
                Err(_) => return,
            };
            if handle_host_line(
                &mut bridge,
                &line,
                mode,
                &mut connection,
                &mut pending,
                &mut next_id,
                &mut output,
            )
            .is_err()
            {
                return;
            }
        }

        if expire_call(&mut connection, &mut pending, &mut output, Instant::now()).is_err() {
            break;
        }

        let mut descriptors = vec![transport::readable(
            if drain_until.is_some() || !output.can_read_input() {
                -1
            } else {
                input_fd
            },
        )];
        if drain_until.is_none() {
            if let Some(stream) = connection.as_ref() {
                descriptors.push(transport::readable(stream.stream.as_raw_fd()));
            }
        }
        let stdout_index = if output.is_empty() {
            None
        } else {
            let index = descriptors.len();
            descriptors.push(transport::writable(output_fd));
            Some(index)
        };
        let timeout = pending.as_ref().map(|call| {
            call.cancel_deadline
                .map_or(call.deadline, |cancel_deadline| {
                    cancel_deadline.min(call.deadline)
                })
                .saturating_duration_since(Instant::now())
        });
        let mut timeout = timeout.or_else(|| drain_until.map(transport::remaining));
        // 空闲的已连接客户端也要在撤权后释放桌面工作区，不能占用下一次配对。
        if connection.is_some() && crate::agent_connections::current_route().is_some() {
            if !crate::agent_connections::live() {
                break;
            }
            let check = Duration::from_secs(1);
            timeout = Some(timeout.map_or(check, |time| time.min(check)));
        }
        let poll_result = transport::poll(&mut descriptors, timeout);
        if poll_result.is_err() {
            break;
        }

        // EOF closes desktop authority immediately, then drains responses already queued for stdout.
        if drain_until.is_none()
            && descriptors[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0
        {
            match input.read(input_fd, false) {
                Ok(ReadState::Data | ReadState::WouldBlock) => {}
                Ok(ReadState::Eof) | Err(_) => {
                    drain_until = Some(Instant::now() + DRAIN_TIMEOUT);
                    connection = None;
                    if let Some(call) = pending.take() {
                        if call.cancel_id.is_none() {
                            let _ = output.push(&lost_reply_response(call));
                        }
                    }
                }
            }
        }

        let socket_index = 1;
        if drain_until.is_none()
            && connection.is_some()
            && descriptors.get(socket_index).is_some_and(|descriptor| {
                descriptor.revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0
            })
        {
            if expire_call(&mut connection, &mut pending, &mut output, Instant::now()).is_err() {
                break;
            }
            if !read_desktop(&mut connection, &mut pending, &mut output).unwrap_or(false) {
                connection = None;
                if let Some(call) = pending.take() {
                    if call.cancel_id.is_none() {
                        let _ = output.push(&lost_reply_response(call));
                    }
                }
            }
        }

        if let Some(index) = stdout_index {
            if descriptors[index].revents & libc::POLLOUT != 0 {
                if output.flush(output_fd).is_err() {
                    break;
                }
            } else if descriptors[index].revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)
                != 0
            {
                break;
            }
        }
    }
}

struct PendingCall {
    session_id: Uuid,
    rpc_id: Value,
    internal_id: u64,
    name: String,
    arguments: Value,
    deadline: Instant,
    cancel_deadline: Option<Instant>,
    cancel_id: Option<u64>,
    deferred_result: Option<Value>,
}

enum Output {
    Frame(Vec<u8>, Option<Box<dyn Fn() -> bool + Send>>),
    List(Value, usize),
}

#[derive(Default)]
struct StdoutBuffer {
    queue: VecDeque<Output>,
    buffered: usize,
    offset: usize,
}

impl StdoutBuffer {
    fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }

    fn can_read_input(&self) -> bool {
        self.buffered < OUTPUT_READ_WATER
    }

    // 工具目录是静态的。排队时只存编号，避免大响应阻塞后续取消或推迟工程命令。
    fn enqueue(&mut self, entry: Output, size: usize) -> io::Result<()> {
        if self.buffered + size > OUTPUT_HIGH_WATER {
            return Err(io::Error::other("MCP output queue full"));
        }
        self.buffered += size;
        self.queue.push_back(entry);
        Ok(())
    }

    fn push(&mut self, response: &Value) -> io::Result<()> {
        self.push_checked(response, None)
    }

    fn push_checked(
        &mut self,
        response: &Value,
        permission: Option<Box<dyn Fn() -> bool + Send>>,
    ) -> io::Result<()> {
        let mut frame = serde_json::to_vec(response)?;
        if frame.len() + 1 > protocol::MAX_BYTES {
            frame = serde_json::to_vec(&Bridge::completion(
                response["id"].clone(),
                protocol::tool_result(Err("result_too_large")),
            ))?;
        }
        frame.push(b'\n');
        let size = frame.len();
        self.enqueue(Output::Frame(frame, permission), size)
    }

    fn flush(&mut self, fd: libc::c_int) -> io::Result<()> {
        let Some(front) = self.queue.front_mut() else {
            return Ok(());
        };
        if let Output::List(id, offset) = front {
            let mut frame = serde_json::to_vec(&Bridge::list_response(id.take(), *offset))?;
            frame.push(b'\n');
            self.buffered = self.buffered - protocol::MAX_ID_BYTES + frame.len();
            *front = Output::Frame(frame, None);
        }
        let Output::Frame(frame, permission) = front else {
            unreachable!()
        };
        if !crate::agent_connections::live()
            || permission.as_ref().is_some_and(|allowed| !allowed())
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let remaining = &frame[self.offset..];
        // SAFETY: the source slice remains valid for the duration of write.
        let written =
            unsafe { libc::write(fd, remaining.as_ptr().cast(), remaining.len().min(8192)) };
        if written > 0 {
            self.offset += written as usize;
            if self.offset == frame.len() {
                self.buffered -= frame.len();
                self.queue.pop_front();
                self.offset = 0;
            }
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        ) {
            Ok(())
        } else {
            Err(error)
        }
    }
}

fn handle_host_line(
    bridge: &mut Bridge,
    line: &[u8],
    mode: Mode<'_>,
    connection: &mut Option<Desktop>,
    pending: &mut Option<PendingCall>,
    next_id: &mut u64,
    output: &mut StdoutBuffer,
) -> io::Result<()> {
    match bridge.prepare(line) {
        Action::List(id, offset) => {
            output.enqueue(Output::List(id, offset), protocol::MAX_ID_BYTES)
        }
        Action::Response(Some(response)) => output.push(&response),
        Action::Response(None) => Ok(()),
        Action::Initialize { host, response } => {
            if let Mode::Once(id) = mode {
                *connection = connect(id, &host)
                    .ok()
                    .map(|stream| Desktop::new((id, stream)));
            }
            output.push(&response)
        }
        Action::Call {
            rpc_id,
            name,
            arguments,
            wait,
        } => {
            if !crate::agent_connections::allowed(&name) {
                let result = if name == "get_connection_status" {
                    protocol::disconnected_result(&name, &arguments)
                } else {
                    protocol::tool_result(Err(protocol::DENIED))
                };
                return output.push(&Bridge::completion(rpc_id, result));
            }
            if let Some(session) = bridge.headless.as_mut() {
                let (result, permission) = session.call(&name, &arguments);
                return output.push_checked(&Bridge::completion(rpc_id, result), permission);
            }
            if pending.is_some() {
                return output.push(&Bridge::completion(
                    rpc_id,
                    protocol::tool_result(Err("not_ready")),
                ));
            }
            if connection
                .as_ref()
                .is_some_and(|desktop| !transport::connected(desktop.stream.as_raw_fd()))
            {
                *connection = None;
            }
            // 探测进程只初始化和列工具。仅校验通过的状态请求可以领取唯一等待入口。
            if name == "get_connection_status" && connection.is_none() {
                if let Mode::Fixed(identifier) = mode {
                    if let Some(host) = bridge.host.as_deref() {
                        *connection = super::pairing::connect(identifier, host)
                            .ok()
                            .map(Desktop::new);
                    }
                }
            }
            let Some(desktop) = connection.as_mut() else {
                return output.push(&protocol::Bridge::completion(
                    rpc_id,
                    protocol::disconnected_result(&name, &arguments),
                ));
            };
            let session_id = desktop.id;
            let stream = &mut desktop.stream;
            let internal_id = *next_id;
            *next_id = next_id.wrapping_add(1).max(1);
            let request = Request::Call {
                session_id,
                id: internal_id,
                name: name.clone(),
                arguments: arguments.clone(),
            };
            let encoded = serde_json::to_vec(&request)?;
            if encoded.len() + 1 > transport::INTERNAL_MAX_BYTES {
                return output.push(&protocol::Bridge::completion(
                    rpc_id,
                    protocol::tool_result(Err("result_too_large")),
                ));
            }
            match transport::write_line_classified(stream, encoded, transport::INTERNAL_MAX_BYTES) {
                Ok(()) => {}
                Err(error) => {
                    *connection = None;
                    return output.push(&protocol::Bridge::completion(
                        rpc_id,
                        write_failure_result(&name, &arguments, error),
                    ));
                }
            }
            let timeout = if wait.is_zero() {
                Duration::from_secs(5)
            } else {
                wait + Duration::from_secs(5)
            };
            *pending = Some(PendingCall {
                session_id,
                rpc_id,
                internal_id,
                name,
                arguments,
                deadline: Instant::now() + timeout,
                cancel_deadline: None,
                cancel_id: None,
                deferred_result: None,
            });
            Ok(())
        }
        Action::Cancel { request_id } => {
            let Some(call) = pending.as_mut() else {
                return Ok(());
            };
            if call.name != "get_connection_status"
                || call.arguments["waitMs"].as_u64().unwrap_or(0) == 0
                || call.rpc_id != request_id
                || call.cancel_id.is_some()
                || Instant::now() >= call.deadline
            {
                return Ok(());
            }
            let Some(desktop) = connection.as_mut() else {
                *pending = None;
                return Ok(());
            };
            let session_id = desktop.id;
            let stream = &mut desktop.stream;
            let cancel_id = *next_id;
            *next_id = next_id.wrapping_add(1).max(1);
            let request = Request::CancelWait {
                session_id,
                id: cancel_id,
                wait_id: call.internal_id,
            };
            let frame = serde_json::to_vec(&request)?;
            if transport::write_line_with_limit(stream, frame, transport::INTERNAL_MAX_BYTES)
                .is_err()
            {
                *connection = None;
                *pending = None;
                return Ok(());
            }
            call.cancel_id = Some(cancel_id);
            call.cancel_deadline = Some(Instant::now() + CANCEL_ACK_TIMEOUT);
            Ok(())
        }
    }
}

fn read_desktop(
    connection: &mut Option<Desktop>,
    pending: &mut Option<PendingCall>,
    output: &mut StdoutBuffer,
) -> io::Result<bool> {
    loop {
        let Some(desktop) = connection.as_mut() else {
            return Ok(false);
        };
        let session_id = desktop.id;
        let incoming = &mut desktop.incoming;
        let state = incoming.read(desktop.stream.as_raw_fd(), true)?;
        match state {
            ReadState::WouldBlock => return Ok(true),
            ReadState::Eof => return Ok(false),
            ReadState::Data => {}
        }
        while let Some(line) = incoming.next_with_limit(transport::INTERNAL_MAX_BYTES)? {
            let reply: Reply = serde_json::from_slice(&line)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid desktop reply"))?;
            match reply {
                Reply::Call {
                    session_id: reply_session,
                    id,
                    result,
                } => {
                    if reply_session != session_id {
                        return Ok(false);
                    }
                    match accept_call_reply(pending, session_id, id, result, Instant::now()) {
                        CallReplyOutcome::Ignored | CallReplyOutcome::Deferred => {}
                        CallReplyOutcome::Complete(response) => output.push(&response)?,
                        CallReplyOutcome::Expired(response) => {
                            if let Some(response) = response {
                                output.push(&response)?;
                            }
                            *connection = None;
                            return Ok(false);
                        }
                    }
                }
                Reply::CancelWait {
                    session_id: reply_session,
                    id,
                    wait_id,
                    cancelled,
                } => {
                    if reply_session != session_id {
                        return Ok(false);
                    }
                    match accept_cancel_reply(
                        pending,
                        session_id,
                        id,
                        wait_id,
                        cancelled,
                        Instant::now(),
                    ) {
                        CancelReplyOutcome::Ignored
                        | CancelReplyOutcome::Cancelled
                        | CancelReplyOutcome::StillWaiting => {}
                        CancelReplyOutcome::Complete(response) => output.push(&response)?,
                        CancelReplyOutcome::Expired(response) => {
                            if let Some(response) = response {
                                output.push(&response)?;
                            }
                            *connection = None;
                            return Ok(false);
                        }
                    }
                }
            }
        }
    }
}

fn lost_reply_response(call: PendingCall) -> Value {
    Bridge::completion(call.rpc_id, protocol::lost_reply_result(&call.name))
}

fn write_failure_result(name: &str, arguments: &Value, error: transport::FrameWriteError) -> Value {
    match error {
        transport::FrameWriteError::NotSent => protocol::disconnected_result(name, arguments),
        transport::FrameWriteError::Partial => protocol::lost_reply_result(name),
    }
}

enum CallReplyOutcome {
    Ignored,
    Deferred,
    Complete(Value),
    Expired(Option<Value>),
}

fn accept_call_reply(
    pending: &mut Option<PendingCall>,
    session_id: Uuid,
    id: u64,
    result: Value,
    now: Instant,
) -> CallReplyOutcome {
    let Some(call) = pending.as_mut() else {
        return CallReplyOutcome::Ignored;
    };
    if call.session_id != session_id || call.internal_id != id {
        return CallReplyOutcome::Ignored;
    }
    if now >= call.deadline {
        let call = pending.take().unwrap();
        return CallReplyOutcome::Expired(
            call.cancel_id.is_none().then(|| lost_reply_response(call)),
        );
    }
    if call.cancel_id.is_some() {
        call.deferred_result = Some(result);
        return CallReplyOutcome::Deferred;
    }
    let call = pending.take().unwrap();
    CallReplyOutcome::Complete(Bridge::completion(call.rpc_id, result))
}

enum CancelReplyOutcome {
    Ignored,
    Cancelled,
    StillWaiting,
    Complete(Value),
    Expired(Option<Value>),
}

fn accept_cancel_reply(
    pending: &mut Option<PendingCall>,
    session_id: Uuid,
    id: u64,
    wait_id: u64,
    cancelled: bool,
    now: Instant,
) -> CancelReplyOutcome {
    let Some(call) = pending.as_mut() else {
        return CancelReplyOutcome::Ignored;
    };
    if call.session_id != session_id || call.cancel_id != Some(id) || call.internal_id != wait_id {
        return CancelReplyOutcome::Ignored;
    }
    if cancelled {
        *pending = None;
        return CancelReplyOutcome::Cancelled;
    }
    call.cancel_id = None;
    call.cancel_deadline = None;
    if let Some(result) = call.deferred_result.take() {
        let call = pending.take().unwrap();
        if now >= call.deadline {
            return CancelReplyOutcome::Expired(Some(lost_reply_response(call)));
        }
        return CancelReplyOutcome::Complete(Bridge::completion(call.rpc_id, result));
    }
    CancelReplyOutcome::StillWaiting
}

fn expire_call(
    connection: &mut Option<Desktop>,
    pending: &mut Option<PendingCall>,
    output: &mut StdoutBuffer,
    now: Instant,
) -> io::Result<()> {
    let expired = pending.as_ref().is_some_and(|call| {
        now >= call.deadline || call.cancel_deadline.is_some_and(|deadline| now >= deadline)
    });
    if !expired {
        return Ok(());
    }
    *connection = None;
    if let Some(call) = pending.take() {
        if call.cancel_id.is_none() {
            output.push(&lost_reply_response(call))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{io, os::fd::RawFd};

    #[test]
    fn revoked_queued_page_is_not_written() {
        use std::{
            io::Read,
            os::unix::net::UnixStream,
            sync::{
                atomic::{AtomicBool, Ordering},
                Arc,
            },
        };
        let (writer, mut reader) = UnixStream::pair().unwrap();
        reader.set_nonblocking(true).unwrap();
        let mut output = StdoutBuffer::default();
        let allowed = Arc::new(AtomicBool::new(true));
        let permission = allowed.clone();
        output
            .push_checked(
                &json!({"items":["private"]}),
                Some(Box::new(move || permission.load(Ordering::SeqCst))),
            )
            .unwrap();
        allowed.store(false, Ordering::SeqCst);
        assert!(output.flush(writer.as_raw_fd()).is_err());
        assert_eq!(
            reader.read(&mut [0; 16]).unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn headless_discovery_without_desktop() {
        assert!(matches!(
            mode("test", [std::ffi::OsString::from("--headless")].into_iter()),
            Some(Mode::Headless(_))
        ));
        assert!(mode("test", ["--headless".into(), "--pair".into()].into_iter()).is_none());
    }

    #[test]
    fn startup_is_explicit_and_does_not_fall_back_on_malformed_arguments() {
        let parse = |args: &[&str]| mode("test", args.iter().map(std::ffi::OsString::from));
        let id = Uuid::new_v4();
        assert!(
            parse(&["--agent"]).is_some(),
            "统一入口使用 --stdio --agent"
        );
        assert!(parse(&["--agent", "--headless"]).is_none());
        assert_eq!(
            parse(&["--headless", "--local", &id.to_string()]),
            Some(Mode::LocalHeadless("test", id))
        );
        assert!(parse(&["--headless", "--local", "invalid"]).is_none());
        assert!(parse(&["--headless", "--local", &id.to_string(), "--edit"]).is_none());
        assert!(parse(&["--pair", "--local", &id.to_string()]).is_none());
        assert_eq!(parse(&["--pair"]), Some(Mode::Fixed("test")));
        assert_eq!(parse(&[&id.to_string()]), Some(Mode::Once(id)));
        for invalid in [
            &[][..],
            &["--pair", "extra"],
            &[""],
            &["--unknown"],
            &["not-an-id"],
            &[&id.to_string(), "--pair"],
        ] {
            assert!(parse(invalid).is_none());
        }
    }

    #[test]
    fn fixed_configuration_binds_only_on_valid_status_and_never_replays_old_calls() {
        use std::io::{BufRead, BufReader};
        use std::os::unix::net::UnixListener;
        let identifier = Uuid::new_v4().to_string();
        let mut bridge = Bridge::default();
        bridge.fixed = true;
        let mut desktop = None;
        let mut pending = None;
        let mut next = 1;
        let mut output = StdoutBuffer::default();
        let mut host =
            |message: Value, desktop: &mut Option<Desktop>, pending: &mut Option<PendingCall>| {
                handle_host_line(
                    &mut bridge,
                    &serde_json::to_vec(&message).unwrap(),
                    Mode::Fixed(&identifier),
                    desktop,
                    pending,
                    &mut next,
                    &mut output,
                )
                .unwrap()
            };
        let call = |name: &str, args: Value| json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":args}});
        let endpoint = super::super::pairing::publish(&identifier).unwrap();
        let listener = UnixListener::bind(&endpoint.0).unwrap();
        listener.set_nonblocking(true).unwrap();
        for request in [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"Test","version":"1"},"capabilities":{},"protocolVersion":protocol::VERSION}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","method":"ping","id":2}),
            json!({"jsonrpc":"2.0","method":"tools/list","id":3}),
            call("get_connection_status", json!({"waitMs":30001})),
            call("request_export", json!({})),
        ] {
            host(request, &mut desktop, &mut pending);
            assert!(desktop.is_none() && pending.is_none());
        }
        assert!(listener.accept().is_err());
        let mut previous = None;
        for _ in 0..2 {
            host(
                call("get_connection_status", json!({})),
                &mut desktop,
                &mut pending,
            );
            let mut reader = BufReader::new(listener.accept().unwrap().0);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let hello: Value = serde_json::from_str(&line).unwrap();
            let id = super::super::pairing::channel(&hello, &identifier).unwrap();
            assert_ne!(Some(id), previous);
            previous = Some(id);
            line.clear();
            reader.read_line(&mut line).unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["name"], "get_connection_status");
            assert_eq!(request["session_id"], json!(id));
            let mut stream = reader.into_inner();
            Reply::Call {
                session_id: id,
                id: request["id"].as_u64().unwrap(),
                result: protocol::tool_result(Ok(json!({"status":"awaiting_approval"}))),
            }
            .write(&mut stream)
            .unwrap();
            assert!(
                read_desktop(&mut desktop, &mut pending, &mut StdoutBuffer::default()).unwrap()
            );
            assert!(pending.is_none());
            drop(stream);
            host(
                call("request_export", json!({})),
                &mut desktop,
                &mut pending,
            );
            assert!(desktop.is_none() && pending.is_none());
            assert!(listener.accept().is_err());
        }
    }

    fn pending_call(session_id: Uuid, deadline: Instant) -> PendingCall {
        PendingCall {
            session_id,
            rpc_id: json!(8),
            internal_id: 17,
            name: "get_connection_status".into(),
            arguments: json!({"waitMs":30000}),
            deadline,
            cancel_deadline: None,
            cancel_id: None,
            deferred_result: None,
        }
    }

    #[test]
    fn natural_completion_wins_when_cancellation_is_late_or_loses_the_race() {
        let session = Uuid::new_v4();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut before_cancel = Some(pending_call(session, deadline));
        assert!(matches!(
            accept_call_reply(
                &mut before_cancel,
                session,
                17,
                protocol::tool_result(Ok(json!({"status":"awaiting_approval"}))),
                Instant::now(),
            ),
            CallReplyOutcome::Complete(_)
        ));
        assert!(matches!(
            accept_cancel_reply(&mut before_cancel, session, 19, 17, true, Instant::now()),
            CancelReplyOutcome::Ignored
        ));

        let mut simultaneous = Some(pending_call(session, deadline));
        let call = simultaneous.as_mut().unwrap();
        call.cancel_id = Some(19);
        call.cancel_deadline = Some(deadline);
        assert!(matches!(
            accept_call_reply(
                &mut simultaneous,
                session,
                17,
                protocol::tool_result(Ok(json!({"status":"approved"}))),
                Instant::now(),
            ),
            CallReplyOutcome::Deferred
        ));
        let winner = accept_cancel_reply(&mut simultaneous, session, 19, 17, false, Instant::now());
        let CancelReplyOutcome::Complete(response) = winner else {
            panic!("natural completion must win when desktop reports cancellation missed");
        };
        assert_eq!(
            response["result"]["structuredContent"]["status"],
            "approved"
        );
        assert!(simultaneous.is_none());
    }

    #[test]
    fn matching_cancellation_wins_once_and_stale_or_repeated_replies_are_ignored() {
        let session = Uuid::new_v4();
        let mut pending = Some(pending_call(
            session,
            Instant::now() + Duration::from_secs(5),
        ));
        let call = pending.as_mut().unwrap();
        call.cancel_id = Some(19);
        call.cancel_deadline = Some(Instant::now() + Duration::from_secs(5));
        assert!(matches!(
            accept_cancel_reply(&mut pending, session, 99, 17, true, Instant::now()),
            CancelReplyOutcome::Ignored
        ));
        assert!(matches!(
            accept_cancel_reply(&mut pending, session, 19, 17, true, Instant::now()),
            CancelReplyOutcome::Cancelled
        ));
        assert!(pending.is_none());
        assert!(matches!(
            accept_call_reply(
                &mut pending,
                session,
                17,
                json!({"status":"approved"}),
                Instant::now(),
            ),
            CallReplyOutcome::Ignored
        ));
        assert!(matches!(
            accept_cancel_reply(&mut pending, session, 19, 17, true, Instant::now()),
            CancelReplyOutcome::Ignored
        ));
    }

    #[test]
    fn cancel_rejection_keeps_wait_until_its_original_deadline() {
        let session = Uuid::new_v4();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut pending = Some(pending_call(session, deadline));
        let call = pending.as_mut().unwrap();
        call.cancel_id = Some(19);
        call.cancel_deadline = Some(Instant::now() + CANCEL_ACK_TIMEOUT);
        assert!(matches!(
            accept_cancel_reply(&mut pending, session, 19, 17, false, Instant::now()),
            CancelReplyOutcome::StillWaiting
        ));
        let call = pending.as_ref().unwrap();
        assert_eq!(call.deadline, deadline);
        assert_eq!(call.cancel_id, None);
        assert_eq!(call.cancel_deadline, None);
    }

    #[test]
    fn call_reply_deadline_is_exclusive() {
        let session = Uuid::new_v4();
        let now = Instant::now();
        let deadline = now + Duration::from_secs(1);
        let mut before = Some(pending_call(session, deadline));
        assert!(matches!(
            accept_call_reply(
                &mut before,
                session,
                17,
                json!({"status":"approved"}),
                deadline - Duration::from_nanos(1)
            ),
            CallReplyOutcome::Complete(_)
        ));
        let mut exact = Some(pending_call(session, deadline));
        assert!(matches!(
            accept_call_reply(
                &mut exact,
                session,
                17,
                json!({"status":"approved"}),
                deadline
            ),
            CallReplyOutcome::Expired(Some(_))
        ));
        let mut late = Some(pending_call(session, deadline));
        assert!(matches!(
            accept_call_reply(
                &mut late,
                session,
                17,
                json!({"status":"approved"}),
                deadline + Duration::from_nanos(1)
            ),
            CallReplyOutcome::Expired(Some(_))
        ));
    }

    #[test]
    fn send_stage_preserves_permission_and_reconciliation_errors() {
        let arguments = json!({});
        for (name, error, expected) in [
            (
                "request_export",
                transport::FrameWriteError::NotSent,
                "permission_denied",
            ),
            (
                "request_export",
                transport::FrameWriteError::Partial,
                "operation_unconfirmed",
            ),
            (
                "get_capabilities",
                transport::FrameWriteError::Partial,
                "not_ready",
            ),
        ] {
            let response = write_failure_result(name, &arguments, error);
            let detail: Value =
                serde_json::from_str(response["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(detail["code"], expected, "{name}");
        }
    }

    #[test]
    fn queued_catalogs_leave_room_for_cancellation_and_drain_as_complete_lines() {
        use std::io::{BufRead, BufReader};
        let (writer, reader) = UnixStream::pair().unwrap();
        let mut output = StdoutBuffer::default();
        for id in 1..=24 {
            output
                .enqueue(Output::List(json!(id), 0), protocol::MAX_ID_BYTES)
                .unwrap();
        }
        assert!(output.buffered < protocol::MAX_BYTES);
        output
            .push(&Bridge::completion(
                json!(25),
                protocol::tool_result(Err("not_ready")),
            ))
            .unwrap();
        let drain = std::thread::spawn(move || {
            while !output.is_empty() {
                output.flush(writer.as_raw_fd()).unwrap();
            }
            assert_eq!(output.buffered, 0);
        });
        let mut lines = BufReader::new(reader).lines();
        for id in 1..=25 {
            let item: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
            assert_eq!(item["id"], id);
            if id <= 24 {
                assert_eq!(item, Bridge::list_response(json!(id), 0));
            } else {
                assert_eq!(item["result"], protocol::tool_result(Err("not_ready")));
            }
        }
        drain.join().unwrap();
    }

    #[test]
    fn stdout_backpressure_pauses_input_before_the_queue_limit() {
        let mut output = StdoutBuffer::default();
        for _ in 0..3 {
            output
                .enqueue(
                    Output::Frame(vec![0; protocol::MAX_BYTES], None),
                    protocol::MAX_BYTES,
                )
                .unwrap();
        }
        assert!(!output.can_read_input());
        assert!(output.buffered <= OUTPUT_HIGH_WATER);
    }

    #[test]
    fn eof_and_deadline_remain_observable_while_stdout_is_blocked() {
        let (input_read, input_write) = make_pipe();
        let (output_read, output_write) = make_pipe();
        transport::set_nonblocking(input_read).unwrap();
        transport::set_nonblocking(output_read).unwrap();
        transport::set_nonblocking(output_write).unwrap();

        let filler = [b'x'; 8192];
        loop {
            // SAFETY: filler is a valid initialized byte slice and the fd is a live pipe.
            let written =
                unsafe { libc::write(output_write, filler.as_ptr().cast(), filler.len()) };
            if written < 0 {
                assert_eq!(io::Error::last_os_error().kind(), io::ErrorKind::WouldBlock);
                break;
            }
        }
        assert!(!pipe_writable(output_read));
        let mut output = StdoutBuffer::default();
        let session = Uuid::new_v4();
        output
            .push(&json!({"jsonrpc":"2.0","id":"complete","result":{"text":"x".repeat(24000)}}))
            .unwrap();
        assert!(output.flush(output_write).is_ok());
        drop_fd(input_write);

        let mut descriptors = [
            transport::readable(input_read),
            transport::writable(output_write),
        ];
        transport::poll(&mut descriptors, Some(Duration::from_millis(100))).unwrap();
        assert_ne!(descriptors[0].revents & libc::POLLHUP, 0);
        assert!(output.flush(output_write).is_ok());
        assert!(!output.is_empty());

        let mut connection = None;
        let mut pending = Some(pending_call(
            session,
            Instant::now() - Duration::from_nanos(1),
        ));
        pending.as_mut().unwrap().name = "get_capabilities".into();
        expire_call(&mut connection, &mut pending, &mut output, Instant::now()).unwrap();
        assert!(pending.is_none());
        assert!(!output.is_empty());

        let mut discarded = [0u8; 8192];
        // SAFETY: the discarded buffer is valid and output_read is a nonblocking pipe.
        while unsafe { libc::read(output_read, discarded.as_mut_ptr().cast(), discarded.len()) } > 0
        {
        }
        let mut frame = Vec::new();
        while !output.is_empty() {
            output.flush(output_write).unwrap();
            loop {
                // SAFETY: frame has available capacity and the output pipe is nonblocking.
                let mut chunk = [0u8; 8192];
                let read =
                    unsafe { libc::read(output_read, chunk.as_mut_ptr().cast(), chunk.len()) };
                if read <= 0 {
                    assert_eq!(io::Error::last_os_error().kind(), io::ErrorKind::WouldBlock);
                    break;
                }
                frame.extend_from_slice(&chunk[..read as usize]);
            }
        }
        loop {
            // SAFETY: frame has available capacity and the output pipe is nonblocking.
            let mut chunk = [0u8; 8192];
            let read = unsafe { libc::read(output_read, chunk.as_mut_ptr().cast(), chunk.len()) };
            if read <= 0 {
                break;
            }
            frame.extend_from_slice(&chunk[..read as usize]);
        }
        assert!(frame.ends_with(b"\n"));
        let frames = frame.split(|byte| *byte == b'\n').collect::<Vec<_>>();
        assert_eq!(frames.len(), 3);
        let complete: Value = serde_json::from_slice(frames[0]).unwrap();
        let expired: Value = serde_json::from_slice(frames[1]).unwrap();
        assert_eq!(complete["id"], "complete");
        assert_eq!(complete["result"]["text"].as_str().unwrap().len(), 24000);
        let error: Value =
            serde_json::from_str(expired["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(error["code"], "not_ready");

        drop_fd(input_read);
        drop_fd(output_read);
        drop_fd(output_write);
    }

    fn make_pipe() -> (RawFd, RawFd) {
        let mut descriptors = [-1; 2];
        // SAFETY: descriptors points to two writable c_int values.
        assert_eq!(unsafe { libc::pipe(descriptors.as_mut_ptr()) }, 0);
        (descriptors[0], descriptors[1])
    }

    fn pipe_writable(fd: RawFd) -> bool {
        let mut descriptor = [transport::writable(fd)];
        transport::poll(&mut descriptor, Some(Duration::ZERO)).unwrap();
        descriptor[0].revents & libc::POLLOUT != 0
    }

    fn drop_fd(fd: RawFd) {
        // SAFETY: each test closes each pipe descriptor exactly once.
        assert_eq!(unsafe { libc::close(fd) }, 0);
    }
}
