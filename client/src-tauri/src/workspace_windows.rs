use serde::Serialize;
use tauri::{
    webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent},
    App, AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, Url, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

const MAIN: &str = "main";
const WORKSPACE_PREFIX: &str = "workspace-";
const WORKSPACE_PATH: &str = "/workspace-window.html";

#[cfg(target_os = "macos")]
fn set_titlebar_fullscreen(window: &WebviewWindow, fullscreen: bool) {
    if let Err(error) = window.eval(format!(
        "document.documentElement?.toggleAttribute('data-window-fullscreen', {fullscreen})"
    )) {
        eprintln!("无法同步窗口标题栏布局：{error}");
    }
}

#[cfg(target_os = "macos")]
fn observe_fullscreen(app: &AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::{
        NSWindowDidEnterFullScreenNotification, NSWindowWillExitFullScreenNotification,
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
    use std::ptr::NonNull;

    // 红绿灯收起后才释放空间，退出动画前就让位，避免按钮和标签重叠。
    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    // SAFETY: AppKit 的通知名为进程生命周期内有效的常量。
    let events = unsafe {
        [
            (NSWindowDidEnterFullScreenNotification, true),
            (NSWindowWillExitFullScreenNotification, false),
        ]
    };
    for (name, fullscreen) in events {
        let app = app.clone();
        let callback = RcBlock::new(move |notification: NonNull<NSNotification>| {
            // SAFETY: 通知在回调期间有效，在主队列上只比较窗口地址。
            let Some(sender) = (unsafe { notification.as_ref() }).object() else {
                return;
            };
            let sender = std::ptr::from_ref(&*sender).cast_mut().cast();
            for (label, window) in app.webview_windows() {
                if (label == MAIN || is_workspace(&label))
                    && window.ns_window().ok() == Some(sender)
                {
                    set_titlebar_fullscreen(&window, fullscreen);
                    break;
                }
            }
        });
        // SAFETY: 仅在应用启动时注册一次，通知中心持有回调，主队列执行。
        unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(name),
                None,
                Some(&queue),
                &callback,
            );
        }
    }
}

fn is_workspace(label: &str) -> bool {
    label
        .strip_prefix(WORKSPACE_PREFIX)
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
        .is_some_and(|id| label == format!("{WORKSPACE_PREFIX}{id}"))
}

fn popup_label<'a>(url: &'a Url, origin: &Url) -> Option<&'a str> {
    if url.scheme() != origin.scheme()
        || url.host_str() != origin.host_str()
        || url.port_or_known_default() != origin.port_or_known_default()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path() != WORKSPACE_PATH
    {
        return None;
    }
    url.query()?
        .strip_prefix("window=")
        .filter(|label| is_workspace(label))
}

pub(crate) fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    observe_fullscreen(app.handle());
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN)
        .ok_or("缺少主窗口配置。")?;
    let protocol_url = if cfg!(windows) {
        if config.use_https_scheme {
            "https://tauri.localhost"
        } else {
            "http://tauri.localhost"
        }
    } else {
        "tauri://localhost"
    };
    let origin = match app
        .config()
        .build
        .dev_url
        .as_ref()
        .filter(|_| tauri::is_dev())
    {
        Some(url) => url.clone(),
        None => Url::parse(protocol_url)?,
    };
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, config)?
        // 拖入本地文件不能用系统播放器页面替换工作台和未保存的工程。
        .on_navigation(|next| next.scheme() != "file")
        .on_page_load(|window, payload| {
            #[cfg(target_os = "macos")]
            if payload.event() == PageLoadEvent::Finished
                && matches!(window.is_fullscreen(), Ok(true))
            {
                set_titlebar_fullscreen(&window, true);
            }
            if payload.event() == PageLoadEvent::Started {
                crate::local_media::document_started(window.app_handle());
                #[cfg(target_os = "macos")]
                window.state::<crate::mcp::Connections>().revoke(None);
                #[cfg(target_os = "windows")]
                crate::mcp_windows::disconnect_editor();
                // A new main document cannot own portals rendered by the previous document.
                let handle = window.app_handle().clone();
                tauri::async_runtime::spawn(async move { close_workspaces(&handle) });
            }
        })
        .on_new_window(move |url, features| open_popup(&handle, &origin, url, features))
        .build()?;
    Ok(())
}

fn open_popup(
    app: &AppHandle,
    origin: &Url,
    url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let Some(label) = popup_label(&url, origin) else {
        return NewWindowResponse::Deny;
    };
    if app.get_webview_window(label).is_some() {
        return NewWindowResponse::Deny;
    }
    match create_popup(app, &url, label, features, origin.clone()) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(_) => NewWindowResponse::Deny,
    }
}

fn create_popup(
    app: &AppHandle,
    url: &Url,
    label: &str,
    features: NewWindowFeatures,
    origin: Url,
) -> tauri::Result<WebviewWindow> {
    let popup_url = url.clone();
    let popup_opener = app.clone();
    let blank = Url::parse("about:blank").map_err(tauri::Error::InvalidUrl)?;
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank))
        .window_features(features)
        .title("LycheeCut（荔剪）")
        .min_inner_size(1180.0, 640.0)
        .visible(false)
        .focused(false)
        // Showing the drag preview must preserve the source's mouse capture.
        .focusable(false)
        .disable_drag_drop_handler()
        .on_navigation(move |next| next == &popup_url || next.as_str() == "about:blank")
        .on_new_window(move |url, features| open_popup(&popup_opener, &origin, url, features));
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 25.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let window = builder.build()?;
    let handle = app.clone();
    let label = label.to_owned();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            // The opener confirms unsaved changes before closing the window and its tabs.
            let _ = handle.emit_to(
                EventTarget::webview_window(MAIN),
                "workspace-close-requested",
                label.as_str(),
            );
        }
    });
    Ok(window)
}

#[cfg(target_os = "macos")]
pub(crate) fn request_quit(app: &AppHandle) {
    if app
        .webview_windows()
        .keys()
        .any(|label| is_workspace(label))
    {
        if let Some(main) = app.get_webview_window(MAIN) {
            let _ = main.unminimize();
            let _ = main.set_focus();
            let _ = main.close();
            return;
        }
    }
    app.exit(0);
}

pub(crate) fn close_workspaces(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_workspace(&label) {
            let _ = window.destroy();
        }
    }
}

#[derive(Serialize)]
pub(crate) struct WorkspaceWindowState {
    cursor: PhysicalPosition<f64>,
    windows: Vec<WorkspaceWindowBounds>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceWindowBounds {
    label: String,
    x: f64,
    y: f64,
    outer_x: f64,
    outer_y: f64,
    scale: f64,
    visible: bool,
}

#[cfg(target_os = "macos")]
pub(crate) fn focus_editor(window: &WebviewWindow, label: &str) -> Result<(), String> {
    require_main(window)?;
    let target = if label == MAIN {
        window.clone()
    } else {
        find_workspace(window, label)?
    };
    target
        .unminimize()
        .and_then(|()| target.show())
        .and_then(|()| target.set_focusable(true))
        .and_then(|()| target.set_focus())
        .map_err(|_| "无法切换到工程窗口。".to_string())
}

fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == MAIN {
        Ok(())
    } else {
        Err("此窗口不能管理工作区。".into())
    }
}

#[tauri::command]
pub(crate) async fn workspace_windows_state(
    window: WebviewWindow,
) -> Result<WorkspaceWindowState, String> {
    require_main(&window)?;
    let app = window.app_handle();
    let cursor = app.cursor_position().map_err(|_| "无法读取鼠标位置。")?;
    // Tao scales macOS mouse coordinates using the primary display and window
    // origins using each window's display. Compare both in desktop points.
    #[cfg(target_os = "macos")]
    let cursor = {
        let scale = app
            .primary_monitor()
            .ok()
            .flatten()
            .map_or(1.0, |monitor| monitor.scale_factor());
        PhysicalPosition::new(cursor.x / scale, cursor.y / scale)
    };
    let windows = app
        .webview_windows()
        .into_iter()
        .filter_map(|(label, window)| {
            if label != MAIN && !is_workspace(&label) {
                return None;
            }
            let position = window.inner_position().ok()?;
            let outer = window.outer_position().ok()?;
            let scale = window.scale_factor().ok()?;
            let origin_scale = if cfg!(target_os = "macos") {
                scale
            } else {
                1.0
            };
            Some(WorkspaceWindowBounds {
                label,
                x: position.x as f64 / origin_scale,
                y: position.y as f64 / origin_scale,
                outer_x: outer.x as f64 / origin_scale,
                outer_y: outer.y as f64 / origin_scale,
                scale: scale / origin_scale,
                visible: window.is_visible().ok()? && !window.is_minimized().ok()?,
            })
        })
        .collect();
    Ok(WorkspaceWindowState { cursor, windows })
}

fn find_workspace(window: &WebviewWindow, label: &str) -> Result<WebviewWindow, String> {
    require_main(window)?;
    if !is_workspace(label) {
        return Err("无效的工作区窗口。".into());
    }
    window
        .get_webview_window(label)
        .ok_or_else(|| "工作区窗口已关闭。".into())
}

#[tauri::command]
pub(crate) async fn workspace_window_position(
    window: WebviewWindow,
    label: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let target = if label == MAIN {
        require_main(&window)?;
        window
    } else {
        find_workspace(&window, &label)?
    };
    #[cfg(target_os = "macos")]
    let position = tauri::LogicalPosition::new(x, y);
    #[cfg(not(target_os = "macos"))]
    let position = PhysicalPosition::new(x.round() as i32, y.round() as i32);
    target
        .set_position(position)
        .map_err(|_| "无法移动工作区窗口。".into())
}

#[tauri::command]
pub(crate) async fn workspace_window_control(
    window: WebviewWindow,
    label: String,
    action: String,
) -> Result<(), String> {
    if label == MAIN && action == "focus" {
        require_main(&window)?;
        return window
            .unminimize()
            .and_then(|()| window.set_focus())
            .map_err(|_| "无法切换到主窗口。".into());
    }
    let target = find_workspace(&window, &label)?;
    match action.as_str() {
        "show" => target.show(),
        "focus" => target.set_focusable(true).and_then(|()| target.set_focus()),
        "destroy" => target.destroy(),
        "minimize" => target.minimize(),
        "toggleMaximize" => match target.is_maximized() {
            Ok(true) => target.unmaximize(),
            Ok(false) => target.maximize(),
            Err(error) => Err(error),
        },
        "startDragging" => target.start_dragging(),
        _ => return Err("无效的窗口操作。".into()),
    }
    .map_err(|_| "窗口操作未完成，请重试。".into())
}
