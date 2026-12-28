//! 本机 MCP 分帧与轮询。内部协议额外容纳会话号、请求序号和消息类型。
use super::protocol::{tool_result, MAX_BYTES};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{self, Write},
    os::fd::RawFd,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(super) const INTERNAL_MAX_BYTES: usize = MAX_BYTES + 256;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum Request {
    Call {
        session_id: Uuid,
        id: u64,
        name: String,
        arguments: Value,
    },
    CancelWait {
        session_id: Uuid,
        id: u64,
        wait_id: u64,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum Reply {
    Call {
        session_id: Uuid,
        id: u64,
        result: Value,
    },
    CancelWait {
        session_id: Uuid,
        id: u64,
        wait_id: u64,
        cancelled: bool,
    },
}

impl Reply {
    pub fn write(&self, stream: impl Write) -> io::Result<()> {
        let mut frame = serde_json::to_vec(self)?;
        if frame.len() + 1 > INTERNAL_MAX_BYTES {
            if let Self::Call { session_id, id, .. } = self {
                frame = serde_json::to_vec(&Self::Call {
                    session_id: *session_id,
                    id: *id,
                    result: tool_result(Err("result_too_large")),
                })?;
            } else {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "MCP acknowledgement frame too large",
                ));
            }
        }
        write_line_with_limit(stream, frame, INTERNAL_MAX_BYTES)
    }
}

pub(super) fn write_line_with_limit(
    mut stream: impl Write,
    mut frame: Vec<u8>,
    limit: usize,
) -> io::Result<()> {
    if frame.len() + 1 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "MCP frame too large",
        ));
    }
    frame.push(b'\n');
    stream.write_all(&frame)
}

pub(super) enum FrameWriteError {
    NotSent,
    Partial,
}

pub(super) fn write_line_classified(
    stream: &mut impl Write,
    mut frame: Vec<u8>,
    limit: usize,
) -> Result<(), FrameWriteError> {
    if frame.len() + 1 > limit {
        return Err(FrameWriteError::NotSent);
    }
    frame.push(b'\n');
    let mut written = 0;
    while written < frame.len() {
        match stream.write(&frame[written..]) {
            Ok(0) => {
                return Err(if written == 0 {
                    FrameWriteError::NotSent
                } else {
                    FrameWriteError::Partial
                });
            }
            Ok(size) => written += size,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                return Err(if written == 0 {
                    FrameWriteError::NotSent
                } else {
                    FrameWriteError::Partial
                });
            }
        }
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Lines(Vec<u8>);

pub(super) enum ReadState {
    Data,
    WouldBlock,
    Eof,
}

impl Lines {
    // Read only bytes already available so another descriptor can be polled between chunks.
    pub fn read(&mut self, fd: RawFd, socket: bool) -> io::Result<ReadState> {
        let mut bytes = [0; 8192];
        // SAFETY: the destination buffer remains valid for the duration of the system call.
        let size = unsafe {
            if socket {
                libc::recv(
                    fd,
                    bytes.as_mut_ptr().cast(),
                    bytes.len(),
                    libc::MSG_DONTWAIT,
                )
            } else {
                libc::read(fd, bytes.as_mut_ptr().cast(), bytes.len())
            }
        };
        match size {
            0 => Ok(ReadState::Eof),
            n if n > 0 => {
                self.0.extend_from_slice(&bytes[..n as usize]);
                Ok(ReadState::Data)
            }
            _ => {
                let error = io::Error::last_os_error();
                match error.kind() {
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => {
                        Ok(ReadState::WouldBlock)
                    }
                    _ => Err(error),
                }
            }
        }
    }

    pub fn next(&mut self) -> io::Result<Option<Vec<u8>>> {
        self.next_with_limit(MAX_BYTES)
    }

    pub fn next_with_limit(&mut self, limit: usize) -> io::Result<Option<Vec<u8>>> {
        let end = self.0.iter().position(|&byte| byte == b'\n');
        match end {
            Some(end) if end + 1 <= limit => Ok(Some(self.0.drain(..=end).collect())),
            None if self.0.len() < limit => Ok(None),
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "MCP frame too large",
            )),
        }
    }
}

pub(super) fn set_nonblocking(fd: RawFd) -> io::Result<()> {
    // SAFETY: fcntl only reads and updates flags for this process-owned descriptor.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the flags are the value returned by F_GETFL with O_NONBLOCK added.
    if unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn readable(fd: RawFd) -> libc::pollfd {
    with_events(fd, libc::POLLIN)
}

pub(super) fn writable(fd: RawFd) -> libc::pollfd {
    with_events(fd, libc::POLLOUT)
}

pub(super) fn with_events(fd: RawFd, events: libc::c_short) -> libc::pollfd {
    libc::pollfd {
        fd,
        events,
        revents: 0,
    }
}

pub(super) fn poll(descriptors: &mut [libc::pollfd], timeout: Option<Duration>) -> io::Result<()> {
    let milliseconds = timeout.map_or(-1, |value| {
        value.as_nanos().div_ceil(1_000_000).min(i32::MAX as u128) as i32
    });
    // SAFETY: the descriptor slice remains valid for the duration of poll.
    let result = unsafe {
        libc::poll(
            descriptors.as_mut_ptr(),
            descriptors.len() as libc::nfds_t,
            milliseconds,
        )
    };
    if result < 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
        for descriptor in descriptors {
            descriptor.revents = 0;
        }
    }
    Ok(())
}

pub(super) fn connected(fd: RawFd) -> bool {
    let mut descriptor = [readable(fd)];
    if poll(&mut descriptor, Some(Duration::ZERO)).is_err()
        || descriptor[0].revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0
    {
        return false;
    }
    // SAFETY: MSG_PEEK checks the peer without consuming a protocol frame or blocking.
    let mut byte = 0u8;
    let size = unsafe {
        libc::recv(
            fd,
            (&mut byte as *mut u8).cast(),
            1,
            libc::MSG_PEEK | libc::MSG_DONTWAIT,
        )
    };
    size > 0 || (size < 0 && io::Error::last_os_error().kind() == io::ErrorKind::WouldBlock)
}

pub(super) fn remaining(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, os::fd::AsRawFd, os::unix::net::UnixStream};

    #[test]
    fn frames_survive_partial_reads_and_preserve_following_messages() {
        let (mut writer, reader) = UnixStream::pair().unwrap();
        writer.write_all(b"{\"one\":").unwrap();
        let mut lines = Lines::default();
        assert!(matches!(
            lines.read(reader.as_raw_fd(), true).unwrap(),
            ReadState::Data
        ));
        assert!(lines.next().unwrap().is_none());
        writer.write_all(b"1}\n{\"two\":2}\n").unwrap();
        assert!(matches!(
            lines.read(reader.as_raw_fd(), true).unwrap(),
            ReadState::Data
        ));
        assert_eq!(lines.next().unwrap().unwrap(), b"{\"one\":1}\n");
        assert_eq!(lines.next().unwrap().unwrap(), b"{\"two\":2}\n");
        assert!(lines.next().unwrap().is_none());
    }

    #[test]
    fn exact_limit_includes_newline_and_one_extra_byte_is_rejected() {
        let exact_payload = vec![b'a'; MAX_BYTES - 1];
        let mut exact_wire = Vec::new();
        write_line_with_limit(&mut exact_wire, exact_payload.clone(), MAX_BYTES).unwrap();
        assert_eq!(exact_wire.len(), MAX_BYTES);
        assert!(matches!(
            write_line_with_limit(&mut Vec::new(), vec![b'a'; MAX_BYTES], MAX_BYTES),
            Err(error) if error.kind() == io::ErrorKind::InvalidData
        ));

        let mut exact = Lines::default();
        exact.0.resize(MAX_BYTES - 1, b'a');
        exact.0.push(b'\n');
        assert_eq!(exact.next().unwrap().unwrap().len(), MAX_BYTES);

        let mut oversized = Lines::default();
        oversized.0.resize(MAX_BYTES, b'a');
        oversized.0.push(b'\n');
        assert_eq!(
            oversized.next().unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn utf8_split_between_reads_and_adjacent_frames_remain_intact() {
        let (mut writer, reader) = UnixStream::pair().unwrap();
        let encoded = "{\"text\":\"雪\"}\n{\"id\":2}\n".as_bytes();
        let split = encoded.iter().position(|byte| *byte == 0x9b).unwrap();
        writer.write_all(&encoded[..split]).unwrap();
        let mut lines = Lines::default();
        assert!(matches!(
            lines.read(reader.as_raw_fd(), true).unwrap(),
            ReadState::Data
        ));
        assert!(lines.next().unwrap().is_none());
        writer.write_all(&encoded[split..]).unwrap();
        assert!(matches!(
            lines.read(reader.as_raw_fd(), true).unwrap(),
            ReadState::Data
        ));
        assert_eq!(
            lines.next().unwrap().unwrap(),
            "{\"text\":\"雪\"}\n".as_bytes()
        );
        assert_eq!(lines.next().unwrap().unwrap(), b"{\"id\":2}\n");
    }

    #[test]
    fn internal_session_wrapper_allows_the_fixed_envelope_growth() {
        let session_id = Uuid::new_v4();
        let mut rpc = serde_json::json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_edit_context","arguments":{"padding":""}}});
        let size = serde_json::to_vec(&rpc).unwrap().len() + 1;
        rpc["params"]["arguments"]["padding"] = Value::String("a".repeat(MAX_BYTES - size));
        assert_eq!(serde_json::to_vec(&rpc).unwrap().len() + 1, MAX_BYTES);
        let request = Request::Call {
            session_id,
            id: u64::MAX,
            name: "get_edit_context".into(),
            arguments: rpc["params"]["arguments"].take(),
        };
        let mut wire = Vec::new();
        write_line_with_limit(
            &mut wire,
            serde_json::to_vec(&request).unwrap(),
            INTERNAL_MAX_BYTES,
        )
        .unwrap();
        assert!(wire.len() > MAX_BYTES);
        let frame = Lines(wire)
            .next_with_limit(INTERNAL_MAX_BYTES)
            .unwrap()
            .unwrap();
        assert!(matches!(
            serde_json::from_slice(&frame),
            Ok(Request::Call { id: u64::MAX, .. })
        ));
    }

    #[test]
    fn frame_write_reports_whether_any_bytes_may_have_reached_the_peer() {
        struct FailingWriter {
            remaining: usize,
        }
        impl Write for FailingWriter {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                if self.remaining == 0 {
                    return Err(io::ErrorKind::BrokenPipe.into());
                }
                let count = self.remaining.min(bytes.len());
                self.remaining -= count;
                Ok(count)
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        assert!(matches!(
            write_line_classified(
                &mut FailingWriter { remaining: 0 },
                b"frame".to_vec(),
                MAX_BYTES
            ),
            Err(FrameWriteError::NotSent)
        ));
        assert!(matches!(
            write_line_classified(
                &mut FailingWriter { remaining: 2 },
                b"frame".to_vec(),
                MAX_BYTES
            ),
            Err(FrameWriteError::Partial)
        ));
    }

    #[test]
    fn eof_is_detected_without_waiting_for_a_partial_frame() {
        let (writer, reader) = UnixStream::pair().unwrap();
        writer.shutdown(std::net::Shutdown::Write).unwrap();
        let mut lines = Lines::default();
        assert!(matches!(
            lines.read(reader.as_raw_fd(), true).unwrap(),
            ReadState::Eof
        ));
    }

    #[test]
    fn connection_probe_distinguishes_open_peer_from_eof() {
        let (local, remote) = UnixStream::pair().unwrap();
        assert!(connected(local.as_raw_fd()));
        remote.shutdown(std::net::Shutdown::Both).unwrap();
        assert!(!connected(local.as_raw_fd()));
    }
}
