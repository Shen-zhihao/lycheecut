use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow, WindowEvent};
use webview2_com::{
    take_pwstr, ExecuteScriptCompletedHandler,
    Microsoft::Web::WebView2::Win32::ICoreWebView2Environment7,
};
use windows_core::{Interface, HSTRING, PCWSTR, PWSTR};

const PROBE_INTERVAL: Duration = Duration::from_secs(2);
const OPENING_WINDOW: Duration = Duration::from_secs(10);

pub(super) fn profile_existed(directory: &Path) -> Option<bool> {
    match fs::metadata(directory.join("EBWebView")) {
        Ok(info) => Some(info.is_dir()),
        Err(err) if err.kind() == ErrorKind::NotFound => Some(false),
        Err(_) => None,
    }
}

fn profile_status(actual: &Path, expected: &Path, existed: Option<bool>) -> &'static str {
    match (actual.canonicalize(), expected.canonicalize(), existed) {
        (Ok(actual), Ok(expected), _) if actual != expected => "different",
        (Ok(_), Ok(_), Some(true)) => "reused",
        (Ok(_), Ok(_), Some(false)) => "created",
        _ => "unknown",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum LoginPrompt {
    None,
    QrLogin,
    SecurityVerification,
    LoginTypeUnknown,
}

struct LoginObservation {
    opened: Instant,
    ready: Option<Instant>,
    interacted: bool,
    previous: LoginPrompt,
}

impl LoginObservation {
    fn new(opened: Instant) -> Self {
        Self {
            opened,
            ready: None,
            interacted: false,
            previous: LoginPrompt::None,
        }
    }

    fn sample(
        &mut self,
        now: Instant,
        prompt: LoginPrompt,
        interacted: bool,
    ) -> Option<(&'static str, u128)> {
        let ready = *self.ready.get_or_insert(now);
        self.interacted |= interacted;
        let previous = std::mem::replace(&mut self.previous, prompt);
        if prompt == LoginPrompt::None || previous == prompt {
            return None;
        }
        let phase = if self.interacted || now.duration_since(ready) >= OPENING_WINDOW {
            "during_use"
        } else {
            "on_open"
        };
        Some((phase, now.duration_since(self.opened).as_millis()))
    }
}

pub(super) fn start(
    picker: &WebviewWindow,
    window_id: uuid::Uuid,
    directory: PathBuf,
    existed: Option<bool>,
) {
    let app = picker.app_handle().clone();
    let profile_app = app.clone();
    let read_profile = picker.with_webview(move |webview| {
        let mut folder = PWSTR::null();
        let actual = webview
            .environment()
            .cast::<ICoreWebView2Environment7>()
            .and_then(|environment| unsafe { environment.UserDataFolder(&mut folder) });
        let status = if actual.is_ok() {
            profile_status(Path::new(&take_pwstr(folder)), &directory, existed)
        } else {
            "unknown"
        };
        super::trace(
            &profile_app,
            serde_json::json!({
                "window_id": window_id.to_string(), "profile_directory": status,
            }),
        );
    });
    if read_profile.is_err() {
        super::trace(
            &app,
            serde_json::json!({
                "window_id": window_id.to_string(), "profile_directory": "unknown",
            }),
        );
    }

    let (stop, closed) = mpsc::channel();
    picker.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = stop.send(());
        }
    });
    let picker = picker.clone();
    let mut observation = LoginObservation::new(Instant::now());
    let started = std::thread::Builder::new().name("douyin-login-diagnostics".into()).spawn(move || {
        let source = HSTRING::from(include_str!("douyin_login_probe.js"));
        while matches!(closed.recv_timeout(PROBE_INTERVAL), Err(mpsc::RecvTimeoutError::Timeout)) {
            let (send, reply) = mpsc::sync_channel(1);
            let source = source.clone();
            if picker.with_webview(move |webview| {
                let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else { return };
                let completed = ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
                    let sample = status.ok().and_then(|_| {
                        serde_json::from_str::<(LoginPrompt, bool)>(&value).ok()
                    });
                    let _ = send.send(sample);
                    Ok(())
                }));
                let _ = unsafe { core.ExecuteScript(PCWSTR(source.as_ptr()), &completed) };
            }).is_err() {
                break;
            }
            // A slow or closing renderer may discard a callback. Leave at most one probe pending.
            loop {
                match reply.recv_timeout(PROBE_INTERVAL) {
                    Ok(Some((prompt, interacted))) => {
                        if let Some((phase, elapsed)) = observation.sample(Instant::now(), prompt, interacted) {
                            super::trace(picker.app_handle(), serde_json::json!({
                                "window_id": window_id.to_string(), "login_prompt": prompt, "phase": phase,
                                "since_window_open_ms": elapsed,
                            }));
                        }
                        break;
                    }
                    Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => match closed.try_recv() {
                        Err(mpsc::TryRecvError::Empty) => continue,
                        _ => return,
                    },
                }
            }
        }
    });
    if started.is_err() {
        super::trace(
            &app,
            serde_json::json!({
                "window_id": window_id.to_string(), "login_observer": "unavailable",
            }),
        );
    }
}
