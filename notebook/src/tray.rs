use tauri::{
    AppHandle, Manager, WebviewWindow,
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const ID: &str = "notionify";

fn icon(dpi: f64) -> Image<'static> {
    macro_rules! size {
        ($n:literal) => {
            Image::new(
                include_bytes!(concat!(env!("OUT_DIR"), "/tray", stringify!($n), ".rgba")),
                $n,
                $n,
            )
        };
    }
    match (dpi * 16.).round() as u32 {
        0..=17 => size!(16),
        18..=21 => size!(20),
        22..=26 => size!(24),
        _ => size!(32),
    }
}

pub fn refresh(app: &AppHandle, dpi: f64) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_icon(icon(dpi));
    }
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_icon(Some(icon(dpi)));
    }
}

// Tao sets ICON_SMALL only. Give the shell a separate, high-resolution
// image for the taskbar and application switcher. tauri-build uses ID 32512.
#[cfg(windows)]
fn taskbar_icon(win: &WebviewWindow) {
    use windows_sys::Win32::{
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            ICON_BIG, IDI_APPLICATION, IMAGE_ICON, LR_SHARED, LoadImageW, SendMessageW, WM_SETICON,
        },
    };
    let Ok(hwnd) = win.hwnd() else { return };
    // SAFETY: the main module and shared icon live for the process lifetime;
    // the HWND belongs to the window being set up on the UI thread.
    unsafe {
        let module = GetModuleHandleW(std::ptr::null());
        if !module.is_null() {
            let big = LoadImageW(module, IDI_APPLICATION, IMAGE_ICON, 256, 256, LR_SHARED);
            if !big.is_null() {
                SendMessageW(hwnd.0, WM_SETICON, ICON_BIG as usize, big as isize);
            }
        }
    }
}

pub fn restore(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
        let _ = win.set_focus();
    }
}

pub fn close(win: &WebviewWindow) -> tauri::Result<()> {
    // A missing tray must never leave the notebook running out of reach.
    if win.app_handle().tray_by_id(ID).is_some() {
        win.hide()
    } else {
        win.destroy()
    }
}

pub fn install(win: &WebviewWindow) -> tauri::Result<()> {
    let app = win.app_handle();
    #[cfg(windows)]
    taskbar_icon(win);
    let dpi = win.scale_factor().unwrap_or(1.);
    let _ = win.set_icon(icon(dpi));
    let show = MenuItem::with_id(app, "restore", "Open Meowtion", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Meowtion", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    TrayIconBuilder::with_id(ID)
        .icon(icon(dpi))
        .tooltip("Meowtion")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                restore(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "restore" => restore(app),
            "quit" => {
                if let Some(win) = app.get_webview_window("main") {
                    // Flush the draft and the editor via the existing serialized save path.
                    // If a save fails the frontend reopens the window for recovery.
                    if win.eval("window.requestQuit?.()").is_err() {
                        restore(app);
                    }
                }
            }
            _ => (),
        })
        .build(app)?;
    Ok(())
}

// Launching the shortcut again should restore the resident window. The event
// is session-local and contains no file paths, commands or application data.
#[cfg(windows)]
pub mod instance {
    use std::{
        hash::{DefaultHasher, Hash, Hasher},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        path::Path,
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0},
        System::Threading::{CreateEventW, INFINITE, SetEvent, WaitForSingleObject},
    };

    pub fn claim(profile: &Path) -> Result<Option<OwnedHandle>, ()> {
        let mut hash = DefaultHasher::new();
        profile
            .canonicalize()
            .unwrap_or_else(|_| profile.to_owned())
            .to_string_lossy()
            .to_lowercase()
            .hash(&mut hash);
        let name: Vec<u16> = format!("Local\\Notionify-{:016x}\0", hash.finish())
            .encode_utf16()
            .collect();
        // SAFETY: name is terminated, and each successful handle is closed once.
        unsafe {
            let event = CreateEventW(std::ptr::null(), 0, 0, name.as_ptr());
            if event.is_null() {
                return Ok(None);
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                SetEvent(event);
                CloseHandle(event);
                return Err(());
            }
            Ok(Some(OwnedHandle::from_raw_handle(event)))
        }
    }
    pub fn listen(handle: OwnedHandle, app: tauri::AppHandle) {
        std::thread::spawn(move || {
            // SAFETY: the waiting thread owns the event for its lifetime.
            while unsafe { WaitForSingleObject(handle.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0
            {
                super::restore(&app);
            }
        });
    }
}
