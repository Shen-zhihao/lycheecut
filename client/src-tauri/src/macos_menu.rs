use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID},
    AppHandle, Runtime,
};

pub(crate) const QUIT: &str = "workspace-quit";

pub(crate) fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    hide_system_autofill();
    let name = "LycheeCut（荔剪）";
    let about = AboutMetadata {
        name: Some(name.into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };

    let quit = MenuItem::with_id(app, QUIT, format!("退出 {name}"), true, Some("CmdOrCtrl+Q"))?;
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
