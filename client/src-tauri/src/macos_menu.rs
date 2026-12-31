use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID},
    AppHandle, Runtime,
};

pub(crate) const QUIT: &str = "workspace-quit";
pub(crate) const NEW_PROJECT: &str = "workspace-new-project";
pub(crate) const OPEN_PROJECT: &str = "workspace-open-project";
pub(crate) const SAVE_PROJECT: &str = "workspace-save-project";
pub(crate) const EXPORT_PROJECT: &str = "workspace-export-project";
pub(crate) const SHOW_SCRIPT: &str = "workspace-show-script";
pub(crate) const SHOW_CANVAS: &str = "workspace-show-canvas";
pub(crate) const SHOW_AI: &str = "workspace-show-ai";

pub(crate) fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    hide_system_autofill();
    let name = "LycheeCut（荔剪）";
    let about = AboutMetadata {
        name: Some(name.into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };

    let quit = MenuItem::with_id(app, QUIT, format!("退出 {name}"), true, Some("CmdOrCtrl+Q"))?;
    let new_project = MenuItem::with_id(app, NEW_PROJECT, "新建工程", true, Some("CmdOrCtrl+N"))?;
    let open_project =
        MenuItem::with_id(app, OPEN_PROJECT, "打开工程…", true, Some("CmdOrCtrl+O"))?;
    let save_project = MenuItem::with_id(app, SAVE_PROJECT, "保存工程", true, Some("CmdOrCtrl+S"))?;
    let export_project = MenuItem::with_id(app, EXPORT_PROJECT, "导出…", true, None::<&str>)?;
    let show_script = MenuItem::with_id(app, SHOW_SCRIPT, "文稿精剪", true, None::<&str>)?;
    let show_canvas = MenuItem::with_id(app, SHOW_CANVAS, "沉浸画布", true, None::<&str>)?;
    let show_ai = MenuItem::with_id(app, SHOW_AI, "AI 剪辑", true, Some("CmdOrCtrl+Shift+A"))?;
    let application = SubmenuBuilder::new(app, name)
        .about_with_text(format!("关于 {name}"), Some(about))
        .separator()
        .services_with_text("服务")
        .separator()
        .hide_with_text(format!("隐藏 {name}"))
        .hide_others_with_text("隐藏其他")
        .separator()
        .item(&quit)
        .build()?;
    let file = SubmenuBuilder::new(app, "文件")
        .item(&new_project)
        .item(&open_project)
        .item(&save_project)
        .item(&export_project)
        .separator()
        .close_window_with_text("关闭窗口")
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("复制")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .build()?;
    let view = SubmenuBuilder::new(app, "显示")
        .item(&show_script)
        .item(&show_canvas)
        .item(&show_ai)
        .separator()
        .fullscreen_with_text("切换全屏")
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "窗口")
        .minimize_with_text("最小化")
        .maximize_with_text("缩放")
        .separator()
        .close_window_with_text("关闭窗口")
        .build()?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "帮助").build()?;

    Menu::with_items(app, &[&application, &file, &edit, &view, &window, &help])
}

// AppKit 可在菜单建立之后补入「自动填充」，不改变系统偏好或其他编辑命令。
fn hide_system_autofill() {
    use block2::RcBlock;
    use objc2_app_kit::{NSMenu, NSMenuDidAddItemNotification, NSMenuDidBeginTrackingNotification};
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
    use std::ptr::NonNull;

    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    // SAFETY: AppKit 通知名在整个进程内有效。通知中心持有回调，菜单只在主队列访问。
    let events = unsafe {
        [
            NSMenuDidAddItemNotification,
            NSMenuDidBeginTrackingNotification,
        ]
    };
    for event in events {
        let callback = RcBlock::new(move |notification: NonNull<NSNotification>| {
            // SAFETY: 通知在回调期间有效，先核对发送者的类型。
            let Some(sender) = (unsafe { notification.as_ref() }).object() else {
                return;
            };
            let Some(menu) = sender.downcast_ref::<NSMenu>() else {
                return;
            };
            for index in 0..menu.numberOfItems() {
                if let Some(item) = menu.itemAtIndex(index) {
                    if item.hasSubmenu()
                        && !item.isHidden()
                        && is_autofill(&item.title().to_string())
                    {
                        item.setHidden(true);
                    }
                }
            }
        });
        // SAFETY: 在应用主菜单初始化时注册，观察者与应用同生命周期。
        unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(event),
                None,
                Some(&queue),
                &callback,
            );
        }
    }
}

fn is_autofill(title: &str) -> bool {
    matches!(
        title,
        "自动填充" | "自動填充" | "自動填寫" | "AutoFill" | "Autofill"
    )
}

#[cfg(test)]
mod tests {
    use super::is_autofill;

    #[test]
    fn only_matches_autofill() {
        for name in ["自动填充", "自動填寫", "AutoFill"] {
            assert!(is_autofill(name));
        }
        for name in [
            "复制",
            "粘贴",
            "撤销",
            "编辑",
            "自动添加本地素材",
            "AutoFill Settings",
        ] {
            assert!(!is_autofill(name));
        }
    }
}
