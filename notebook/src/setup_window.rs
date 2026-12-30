//! Shared native Setup and Uninstall dialogs. The caller owns every operation;
//! this module only collects a selection or confirmation from the user.
//! No browser, managed runtime, images downloaded at setup, or custom chrome.
#![allow(unsafe_op_in_unsafe_fn)]
use std::{
    path::PathBuf,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    UI::{
        Controls::*,
        HiDpi::*,
        Input::KeyboardAndMouse::{EnableWindow, GetFocus, SetFocus},
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

const SETUP: i32 = 10;
const LICENSE: i32 = 11;
const APP: i32 = 12;
const DATA: i32 = 13;
const TERMS: i32 = 14;
const LAUNCH: i32 = 15;
const HEADING: i32 = 16;
const HINT: i32 = 17;
const DIVIDER: i32 = 18;
const NOTICE: i32 = 19;
const FOOTER: i32 = 20;
const DETAILS: i32 = 21;
const MODES: [i32; 3] = [30, 31, 32];
const BG: u32 = 0x202020;
const TILE: u32 = 0x303030;
const ACCENT: u32 = 0xffcf60; // COLORREF is BGR
const DANGER: u32 = 0x4541bf;
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Screen {
    Install,
    Migration,
    SetupMessage,
    Progress,
    Update,
    Remove,
    Review,
    Delete,
    Message,
}

pub struct Setup {
    screen: Screen,
    heading: String,
    details: String,
    options: [&'static str; 3],
    selected: Option<usize>,
    pub paths: [PathBuf; 2],
    pub launch: bool,
    existing: bool,
    license: bool,
    dpi: i32,
    fonts: [HFONT; 3],
    bg: HBRUSH,
    tile: HBRUSH,
    mica: bool,
    progress: Option<std::sync::Arc<std::sync::atomic::AtomicU32>>,
}

impl Setup {
    pub fn new(paths: [PathBuf; 2], existing: bool) -> Self {
        Self {
            screen: Screen::Install,
            heading: "Install Meowtion".into(),
            details: String::new(),
            options: [""; 3],
            selected: None,
            paths,
            existing,
            launch: false,
            license: false,
            dpi: 96,
            fonts: [null_mut(); 3],
            bg: null_mut(),
            tile: null_mut(),
            mica: false,
            progress: None,
        }
    }
    pub fn update(current: Option<&str>, target: &str) -> Self {
        let mut window = Self::new(Default::default(), true);
        window.screen = Screen::Update;
        window.heading = format!("Update Meowtion to {target}?");
        window.details = match current {
            Some(version) => format!("Installed version: {version}"),
            None => "An earlier version of Meowtion is installed.".into(),
        };
        window
    }
    fn uninstall(screen: Screen, heading: &str, details: &str) -> Self {
        let mut window = Self::new(Default::default(), false);
        window.screen = screen;
        window.heading = heading.into();
        window.details = details.into();
        window
    }
    pub fn accepted(&mut self) -> Result<bool, String> {
        match self.show() {
            0 => Ok(true),
            1602 => Ok(false),
            _ => Err("Windows could not open the Meowtion dialog.".into()),
        }
    }
    pub fn choose_removal(options: [&'static str; 3]) -> Result<Option<usize>, String> {
        let mut window = Self::uninstall(Screen::Remove, "Uninstall Meowtion", "");
        window.options = options;
        Ok(if window.accepted()? {
            window.selected
        } else {
            None
        })
    }
    pub fn confirm(heading: &str, details: &str, delete: bool) -> Result<bool, String> {
        Self::uninstall(
            if delete {
                Screen::Delete
            } else {
                Screen::Review
            },
            heading,
            details,
        )
        .accepted()
    }
    pub fn message(heading: &str, details: &str) -> Result<(), String> {
        Self::uninstall(Screen::Message, heading, details)
            .accepted()
            .map(|_| ())
    }
    pub fn information(heading: &str, details: &str) -> Result<(), String> {
        Self::uninstall(Screen::SetupMessage, heading, details)
            .accepted()
            .map(|_| ())
    }
    pub fn migration() -> Self {
        Self::uninstall(
            Screen::Migration,
            "Switch from the MSI installer",
            "1. Back up your notebook and quit Meowtion from the tray.\n2. Leave this window open. In Windows Settings → Apps → Installed apps, find Meowtion and select Uninstall.\n3. Choose Uninstall app only to keep your data.\n4. When removal finishes, return here and choose Continue.\n\nWindows may show its rollback warning during this last MSI step.",
        )
    }
    pub fn working<T: Send + 'static>(
        task: impl FnOnce(std::sync::Arc<std::sync::atomic::AtomicU32>) -> Result<T, String>
        + Send
        + 'static,
    ) -> Result<T, String> {
        use std::sync::{
            Arc,
            atomic::{AtomicU32, Ordering},
        };
        let counter = Arc::new(AtomicU32::new(0));
        let mut window =
            Self::uninstall(Screen::Progress, "Installing Meowtion", "Preparing files…");
        window.progress = Some(counter.clone());
        let worker = std::thread::spawn(move || {
            struct Done(Arc<AtomicU32>);
            impl Drop for Done {
                fn drop(&mut self) {
                    self.0.store(100, Ordering::Release);
                }
            }
            let _done = Done(counter.clone());
            task(counter)
        });
        window.show();
        worker
            .join()
            .map_err(|_| "Setup stopped. Run it again to recover.")?
    }
    fn template() -> [u32; 8] {
        // DLGTEMPLATE followed by empty menu, class and title fields. Windows
        // owns the modal loop, keyboard navigation and native caption buttons.
        let mut template = [0u32; 8];
        template[0] = WS_POPUP
            | WS_CAPTION
            | WS_SYSMENU
            | WS_MINIMIZEBOX
            | DS_CENTER as u32
            | DS_MODALFRAME as u32;
        template
    }
    pub fn show(&mut self) -> u32 {
        let template = Self::template();
        unsafe {
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let result = DialogBoxIndirectParamW(
                null_mut(),
                template.as_ptr().cast(),
                null_mut(),
                Some(proc),
                self as *mut Self as isize,
            );
            Self::dialog_result(result)
        }
    }
    fn dialog_result(result: isize) -> u32 {
        match result {
            1 => 0,
            2 => 1602,
            _ => 1603,
        }
    }
    fn initial_focus(&self) -> i32 {
        match self.screen {
            Screen::Install => SETUP,
            Screen::Remove => MODES[0],
            Screen::Message | Screen::SetupMessage => IDOK,
            Screen::Progress => SETUP,
            _ => IDCANCEL,
        }
    }
    // A default Enter command without an explicit button activation must
    // never start an upgrade. Cancel, Escape and the caption X all return 1602.
    fn update_choice(&self, id: i32, button: HWND, sender: HWND, focus: HWND) -> Option<isize> {
        match id {
            IDCANCEL => Some(2),
            IDOK if !self.license && !button.is_null() && sender == button && focus == button => {
                Some(1)
            }
            _ => None,
        }
    }
    fn px(&self, v: i32) -> i32 {
        (self.dpi * v + 48) / 96
    }
    unsafe fn init(&mut self, h: HWND) -> bool {
        self.dpi = GetDpiForWindow(h).max(96) as i32;
        self.bg = CreateSolidBrush(BG);
        self.tile = CreateSolidBrush(TILE);
        for (i, (size, weight)) in [(14, 400), (20, 600), (14, 600)].into_iter().enumerate() {
            self.fonts[i] = CreateFontW(
                -self.px(size),
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                1,
                0,
                0,
                5,
                0,
                wide("Segoe UI").as_ptr(),
            );
        }
        SetWindowTextW(
            h,
            wide(match self.screen {
                Screen::Install | Screen::SetupMessage | Screen::Migration | Screen::Progress => {
                    "Meowtion Setup"
                }
                Screen::Update => "Meowtion Update",
                _ => "Meowtion Uninstaller",
            })
            .as_ptr(),
        );
        let dark = 1i32;
        DwmSetWindowAttribute(
            h,
            DWMWA_USE_IMMERSIVE_DARK_MODE as _,
            (&dark as *const i32).cast(),
            4,
        );
        // Extend Mica from the native caption into the navigation strip. Use a
        // solid content surface for legible standard GDI controls and text.
        let kind = DWMSBT_MAINWINDOW;
        let margin = MARGINS {
            cyTopHeight: self.px(39),
            ..Default::default()
        };
        self.mica = !cfg!(test)
            && DwmSetWindowAttribute(
                h,
                DWMWA_SYSTEMBACKDROP_TYPE as _,
                (&kind as *const i32).cast(),
                4,
            ) == 0
            && DwmExtendFrameIntoClientArea(h, &margin) == 0;
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: self.px(598),
            bottom: self.px(338),
        };
        AdjustWindowRectExForDpi(
            &mut rect,
            GetWindowLongW(h, GWL_STYLE) as u32,
            0,
            GetWindowLongW(h, GWL_EXSTYLE) as u32,
            self.dpi as _,
        );
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        let mut work = RECT::default();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut work as *mut RECT).cast(), 0);
        SetWindowPos(
            h,
            null_mut(),
            (work.right + work.left - width) / 2,
            (work.bottom + work.top - height) / 2,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        let button = WS_TABSTOP | BS_OWNERDRAW as u32;
        let mut good = true;
        let mut add =
            |id: i32, class: &str, text: &str, style: u32, x, y, w, height, font: usize| {
                let item = CreateWindowExW(
                    0,
                    wide(class).as_ptr(),
                    wide(text).as_ptr(),
                    WS_CHILD | WS_VISIBLE | style,
                    self.px(x),
                    self.px(y),
                    self.px(w),
                    self.px(height),
                    h,
                    id as _,
                    null_mut(),
                    null(),
                );
                if item.is_null() {
                    good = false;
                    return;
                }
                SendMessageW(item, WM_SETFONT, self.fonts[font] as usize, 0);
                // Keep the system checkbox/radio semantics, tab order, Space,
                // arrow navigation and accessibility. Only replace their paint.
                if (id == LAUNCH || MODES.contains(&id))
                    && SetWindowSubclass(item, Some(paint_choice), 1, 0) == 0
                {
                    good = false;
                }
            };
        let (tab, width) = match self.screen {
            Screen::Install | Screen::SetupMessage | Screen::Migration | Screen::Progress => {
                ("Setup", 62)
            }
            Screen::Update => ("Update", 72),
            _ => ("Uninstall", 84),
        };
        add(SETUP, "BUTTON", tab, button, 16, 0, width, 39, 0);
        add(
            LICENSE,
            "BUTTON",
            "License",
            button,
            26 + width,
            0,
            72,
            39,
            0,
        );
        add(DIVIDER, "STATIC", "", 0, 0, 39, 598, 1, 0);
        add(FOOTER, "STATIC", "", 0, 0, 264, 598, 1, 0);
        add(HEADING, "STATIC", &self.heading, 0, 24, 55, 550, 30, 1);
        let read_only =
            WS_TABSTOP | WS_VSCROLL | (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32;
        let checkbox = WS_TABSTOP | WS_GROUP | BS_AUTOCHECKBOX as u32;
        let (action, action_width) = match self.screen {
            Screen::Install => {
                add(
                    HINT,
                    "STATIC",
                    "Choose separate folders for the app and your data.",
                    0,
                    24,
                    87,
                    550,
                    23,
                    0,
                );
                add(
                    APP,
                    "BUTTON",
                    "Application folder",
                    button,
                    24,
                    122,
                    271,
                    90,
                    0,
                );
                add(DATA, "BUTTON", "Data folder", button, 303, 122, 271, 90, 0);
                add(
                    NOTICE,
                    "STATIC",
                    "By installing, you accept the license.",
                    0,
                    24,
                    226,
                    550,
                    23,
                    0,
                );
                add(
                    LAUNCH,
                    "BUTTON",
                    "Open Meowtion after setup",
                    checkbox,
                    24,
                    280,
                    226,
                    35,
                    0,
                );
                ("Install", 100)
            }
            Screen::Progress => {
                add(HINT, "STATIC", &self.details, 0, 24, 115, 550, 30, 0);
                add(
                    DETAILS,
                    "msctls_progress32",
                    "",
                    PBS_SMOOTH as u32,
                    24,
                    154,
                    550,
                    10,
                    0,
                );
                add(
                    NOTICE,
                    "STATIC",
                    "Keep Meowtion closed until setup finishes.",
                    0,
                    24,
                    205,
                    550,
                    38,
                    0,
                );
                ("", 100)
            }
            Screen::Update => {
                add(HINT, "STATIC", &self.details, 0, 24, 87, 550, 23, 0);
                add(
                    DETAILS,
                    "STATIC",
                    "Your pages, chats and settings will stay in the same data folder.\r\nMeowtion will use its current application folder.",
                    0,
                    24,
                    133,
                    550,
                    64,
                    0,
                );
                add(
                    NOTICE,
                    "STATIC",
                    "Quit Meowtion from the system tray before updating.",
                    0,
                    24,
                    218,
                    550,
                    38,
                    0,
                );
                ("Update", 100)
            }
            Screen::Remove => {
                add(
                    HINT,
                    "STATIC",
                    "Choose what to remove. You can review your choice before continuing.",
                    0,
                    24,
                    85,
                    550,
                    23,
                    0,
                );
                for (i, id) in MODES.into_iter().enumerate() {
                    let style =
                        BS_AUTORADIOBUTTON as u32 | if i == 0 { WS_GROUP | WS_TABSTOP } else { 0 };
                    add(
                        id,
                        "BUTTON",
                        self.options[i],
                        style,
                        24,
                        114 + i as i32 * 47,
                        550,
                        41,
                        0,
                    );
                }
                ("Continue", 100)
            }
            mode => {
                let details = self.details.replace("\r\n", "\n").replace('\n', "\r\n");
                add(DETAILS, "EDIT", &details, read_only, 24, 94, 550, 151, 0);
                match mode {
                    Screen::Delete => {
                        add(
                            LAUNCH,
                            "BUTTON",
                            "I understand this is permanent",
                            checkbox,
                            24,
                            280,
                            264,
                            35,
                            0,
                        );
                        ("Delete data", 138)
                    }
                    Screen::Review => ("Uninstall app only", 158),
                    Screen::Migration => ("Continue", 112),
                    _ => ("Close", 100),
                }
            }
        };
        add(
            TERMS,
            "EDIT",
            &include_str!("../../LICENSE")
                .replace("\r\n", "\n")
                .replace('\n', "\r\n"),
            read_only | WS_GROUP,
            24,
            59,
            550,
            195,
            0,
        );
        if !matches!(
            self.screen,
            Screen::Message | Screen::SetupMessage | Screen::Progress
        ) {
            add(
                IDCANCEL,
                "BUTTON",
                "Cancel",
                button,
                466 - action_width,
                280,
                100,
                35,
                0,
            );
        }
        if self.screen != Screen::Progress {
            add(
                IDOK,
                "BUTTON",
                action,
                button,
                574 - action_width,
                280,
                action_width,
                35,
                2,
            );
        }
        if !good {
            return false;
        }
        ShowWindow(GetDlgItem(h, TERMS), SW_HIDE);
        if self.screen == Screen::Progress {
            EnableWindow(GetDlgItem(h, LICENSE), 0);
            if SetTimer(h, 1, 80, None) == 0 {
                return false;
            }
            return true;
        }
        if self.screen == Screen::Remove {
            CheckRadioButton(h, MODES[0], MODES[2], MODES[0]);
        }
        if self.screen == Screen::Delete {
            EnableWindow(GetDlgItem(h, IDOK), 0);
        }
        for control in [TERMS, DETAILS] {
            if control == DETAILS && self.screen == Screen::Update {
                continue;
            }
            let edit = GetDlgItem(h, control);
            if edit.is_null() {
                continue;
            }
            let mut bounds = RECT::default();
            GetClientRect(edit, &mut bounds);
            InflateRect(&mut bounds, -self.px(10), -self.px(7));
            SendMessageW(edit, EM_SETRECT, 0, &bounds as *const RECT as isize);
        }
        if !cfg!(test) {
            SetFocus(GetDlgItem(h, self.initial_focus()));
        }
        true
    }
    unsafe fn draw(&self, item: &DRAWITEMSTRUCT) {
        let id = item.CtlID as i32;
        let dc = item.hDC;
        let mut r = item.rcItem;
        let tab = matches!(id, SETUP | LICENSE);
        let active = tab && self.license == (id == LICENSE);
        let primary = id == IDOK;
        let destructive = primary && self.screen == Screen::Delete;
        let disabled = item.itemState & ODS_DISABLED != 0;
        let pressed = item.itemState & ODS_SELECTED != 0;
        FillRect(
            dc,
            &r,
            if tab && self.mica {
                GetStockObject(BLACK_BRUSH)
            } else {
                self.bg
            },
        );
        if !tab {
            let brush = CreateSolidBrush(if disabled {
                TILE
            } else if destructive {
                if pressed { 0x39369c } else { DANGER }
            } else if primary {
                if pressed { 0xe8b650 } else { ACCENT }
            } else if pressed {
                0x404040
            } else {
                TILE
            });
            let pen = CreatePen(
                PS_SOLID,
                1,
                if disabled {
                    0x424242
                } else if destructive {
                    DANGER
                } else if primary {
                    ACCENT
                } else {
                    0x424242
                },
            );
            let oldp = SelectObject(dc, pen);
            let oldb = SelectObject(dc, brush);
            RoundRect(dc, 0, 0, r.right, r.bottom, self.px(12), self.px(12));
            SelectObject(dc, oldp);
            SelectObject(dc, oldb);
            DeleteObject(brush);
            DeleteObject(pen);
        } else if active {
            let brush = CreateSolidBrush(ACCENT);
            FillRect(
                dc,
                &RECT {
                    left: self.px(6),
                    right: r.right - self.px(6),
                    top: r.bottom - self.px(3),
                    bottom: r.bottom,
                },
                brush,
            );
            DeleteObject(brush);
        }
        SetBkMode(dc, TRANSPARENT as _);
        let old = SelectObject(dc, self.fonts[if active || primary { 2 } else { 0 }]);
        SetTextColor(
            dc,
            if disabled {
                0x888888
            } else if primary && !destructive {
                0x151515
            } else if tab && !active {
                0xc9c9c9
            } else {
                0xfafafa
            },
        );
        let mut title = [0u16; 100];
        GetWindowTextW(item.hwndItem, title.as_mut_ptr(), 100);
        let flags = DT_CENTER | DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX;
        let folder = matches!(id, APP | DATA);
        if folder {
            r.bottom = self.px(67);
        }
        DrawTextW(dc, title.as_ptr(), -1, &mut r, flags);
        if folder {
            let label = if id == DATA && self.existing {
                "Current folder · kept on update".into()
            } else {
                self.paths[(id - APP) as usize].to_string_lossy()
            };
            let text = wide(&label);
            SetTextColor(dc, 0xbebebe);
            r = RECT {
                left: self.px(12),
                right: item.rcItem.right - self.px(12),
                top: self.px(46),
                bottom: self.px(75),
            };
            DrawTextW(dc, text.as_ptr(), -1, &mut r, flags | DT_PATH_ELLIPSIS);
        }
        SelectObject(dc, old);
        if item.itemState & ODS_FOCUS != 0 && item.itemState & ODS_NOFOCUSRECT == 0 {
            let mut focus = item.rcItem;
            InflateRect(&mut focus, -4, -4);
            DrawFocusRect(dc, &focus);
        }
    }
}
impl Drop for Setup {
    fn drop(&mut self) {
        unsafe {
            for obj in [
                self.bg,
                self.tile,
                self.fonts[0],
                self.fonts[1],
                self.fonts[2],
            ] {
                if !obj.is_null() {
                    DeleteObject(obj);
                }
            }
        }
    }
}

// Paint only the appearance. The original button procedures own input,
// checked state, notifications and accessibility, including keyboard focus.
unsafe extern "system" fn paint_choice(
    h: HWND,
    msg: u32,
    w: usize,
    l: isize,
    _id: usize,
    _data: usize,
) -> isize {
    if msg == WM_ERASEBKGND {
        return 1;
    }
    if msg != WM_PAINT && msg != WM_PRINTCLIENT {
        let result = DefSubclassProc(h, msg, w, l);
        if matches!(
            msg,
            BM_SETCHECK | BM_SETSTATE | WM_SETFOCUS | WM_KILLFOCUS | WM_UPDATEUISTATE
        ) {
            InvalidateRect(h, null(), 0);
        }
        return result;
    }
    let mut ps = PAINTSTRUCT::default();
    let dc = if msg == WM_PAINT {
        BeginPaint(h, &mut ps)
    } else {
        w as HDC
    };
    if !dc.is_null() {
        let saved = SaveDC(dc);
        let dpi = GetDpiForWindow(h).max(96) as i32;
        let px = |v: i32| (v * dpi + 48) / 96;
        let checked = SendMessageW(h, BM_GETCHECK, 0, 0) == BST_CHECKED as isize;
        let radio = MODES.contains(&GetDlgCtrlID(h));
        let mut r = RECT::default();
        GetClientRect(h, &mut r);
        let brush = GetStockObject(DC_BRUSH);
        let pen = GetStockObject(DC_PEN);
        SelectObject(dc, brush);
        SelectObject(dc, pen);
        SetDCBrushColor(dc, BG);
        FillRect(dc, &r, brush);
        if radio {
            SetDCPenColor(dc, if checked { 0x705642 } else { 0x424242 });
            SetDCBrushColor(dc, if checked { 0x3c342c } else { TILE });
            RoundRect(dc, 0, 0, r.right, r.bottom, px(12), px(12));
        }
        let x = if radio { px(13) } else { 0 };
        let size = px(17);
        let y = (r.bottom - size) / 2;
        SetDCPenColor(dc, if checked { ACCENT } else { 0xa3a3a3 });
        SetDCBrushColor(dc, if checked { ACCENT } else { 0x282828 });
        if radio {
            Ellipse(dc, x, y, x + size, y + size);
            if checked {
                SetDCBrushColor(dc, BG);
                SetDCPenColor(dc, BG);
                Ellipse(dc, x + px(5), y + px(5), x + size - px(5), y + size - px(5));
            }
        } else {
            RoundRect(dc, x, y, x + size, y + size, px(6), px(6));
            if checked {
                let tick = CreatePen(PS_SOLID, px(2), BG);
                SelectObject(dc, tick);
                MoveToEx(dc, x + px(4), y + px(8), null_mut());
                LineTo(dc, x + px(7), y + px(11));
                LineTo(dc, x + px(13), y + px(5));
                SelectObject(dc, pen);
                DeleteObject(tick);
            }
        }
        let mut label = [0u16; 256];
        GetWindowTextW(h, label.as_mut_ptr(), label.len() as i32);
        SetBkMode(dc, TRANSPARENT as _);
        SetTextColor(dc, 0xf0f0f0);
        SelectObject(dc, SendMessageW(h, WM_GETFONT, 0, 0) as HFONT);
        let mut text = r;
        text.left = x + size + px(10);
        DrawTextW(
            dc,
            label.as_ptr(),
            -1,
            &mut text,
            DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX,
        );
        if GetFocus() == h && SendMessageW(h, WM_QUERYUISTATE, 0, 0) & UISF_HIDEFOCUS as isize == 0
        {
            if radio {
                InflateRect(&mut r, -px(3), -px(3));
            } else {
                r.left = text.left - px(4);
            }
            DrawFocusRect(dc, &r);
        }
        RestoreDC(dc, saved);
    }
    if msg == WM_PAINT {
        EndPaint(h, &ps);
    }
    0
}

#[cfg(test)]
#[test]
fn hidden_setup_has_two_tabs_and_opt_in_launch() {
    let mut setup = Setup::new(
        [r"C:\Apps\Meowtion".into(), r"D:\Notes\Meowtion".into()],
        false,
    );
    // A non-visible, non-activating modeless test instance. Never invoke the
    // installer, the Explorer picker, or send input to any desktop window.
    unsafe {
        let h = CreateDialogIndirectParamW(
            null_mut(),
            Setup::template().as_ptr().cast(),
            null_mut(),
            Some(proc),
            &mut setup as *mut Setup as isize,
        );
        assert!(!h.is_null());
        assert_eq!(IsWindowVisible(h), 0);
        assert_eq!(IsDlgButtonChecked(h, LAUNCH), 0);
        let shown = |id| GetWindowLongW(GetDlgItem(h, id), GWL_STYLE) as u32 & WS_VISIBLE != 0;
        assert!(shown(APP) && shown(DATA) && !shown(TERMS));
        capture(h, &setup, "setup");
        CheckDlgButton(h, LAUNCH, BST_CHECKED);
        assert_eq!(IsDlgButtonChecked(h, LAUNCH), BST_CHECKED);
        capture(h, &setup, "setup-checked");
        SendMessageW(h, WM_COMMAND, LICENSE as _, 0);
        assert!(!shown(APP) && !shown(DATA) && shown(TERMS));
        assert!(GetWindowTextLengthW(GetDlgItem(h, TERMS)) > 1000);
        SendMessageW(h, WM_COMMAND, SETUP as _, 0);
        assert!(shown(APP) && shown(DATA) && !shown(TERMS));
        assert_eq!(IsWindowVisible(h), 0);
        DestroyWindow(h);
    }
}

#[cfg(test)]
#[test]
fn hidden_update_requires_explicit_confirmation() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    for (from, to, name) in [
        (Some("0.2.9"), "1.0.0", "update"),
        (Some("1.0.0"), "1.0.1", "update-next"),
        (None, "1.0.0", "update-unknown"),
    ] {
        let mut setup = Setup::update(from, to);
        assert_eq!(setup.initial_focus(), IDCANCEL);
        unsafe {
            let h = CreateDialogIndirectParamW(
                null_mut(),
                Setup::template().as_ptr().cast(),
                null_mut(),
                Some(proc),
                &mut setup as *mut Setup as isize,
            );
            assert!(!h.is_null());
            assert_eq!(IsWindowVisible(h), 0);
            let label = |id| {
                let mut text = [0u16; 160];
                let len = GetWindowTextW(GetDlgItem(h, id), text.as_mut_ptr(), text.len() as i32);
                String::from_utf16_lossy(&text[..len as usize])
            };
            assert_eq!(label(IDOK), "Update");
            assert_eq!(label(IDCANCEL), "Cancel");
            assert_eq!(label(HEADING), format!("Update Meowtion to {to}?"));
            assert!(label(HINT).contains(from.unwrap_or("earlier version")));
            for id in [APP, DATA, LAUNCH] {
                assert!(GetDlgItem(h, id).is_null());
            }
            let update = GetDlgItem(h, IDOK);
            let cancel = GetDlgItem(h, IDCANCEL);
            assert_ne!(IsWindowEnabled(update), 0);
            capture(h, &setup, name);
            // Model control notifications without taking focus or sending desktop input.
            assert_eq!(setup.update_choice(IDOK, update, null_mut(), update), None);
            assert_eq!(setup.update_choice(IDOK, update, update, cancel), None);
            assert_eq!(
                setup
                    .update_choice(IDCANCEL, update, null_mut(), update)
                    .map(Setup::dialog_result),
                Some(1602)
            );
            SendMessageW(h, WM_COMMAND, LICENSE as _, 0);
            assert_eq!(IsWindowEnabled(update), 0);
            assert_eq!(setup.update_choice(IDOK, update, update, update), None);
            assert_eq!(
                setup
                    .update_choice(IDCANCEL, update, cancel, cancel)
                    .map(Setup::dialog_result),
                Some(1602)
            );
            SendMessageW(h, WM_COMMAND, SETUP as _, 0);
            assert_ne!(IsWindowEnabled(update), 0);
            assert_eq!(
                setup
                    .update_choice(IDOK, update, update, update)
                    .map(Setup::dialog_result),
                Some(0)
            );
            assert_eq!(IsWindowVisible(h), 0);
            DestroyWindow(h);
        }
    }
    assert_eq!(Setup::dialog_result(-1), 1603);
    assert_eq!(Setup::dialog_result(0), 1603);
}

#[cfg(test)]
#[test]
fn hidden_native_progress() {
    unsafe {
        assert_ne!(
            InitCommonControlsEx(&INITCOMMONCONTROLSEX {
                dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
                dwICC: ICC_PROGRESS_CLASS | ICC_STANDARD_CLASSES
            }),
            0
        );
        let mut setup =
            Setup::uninstall(Screen::Progress, "Installing Meowtion", "Preparing files…");
        setup.progress = Some(std::sync::Arc::new(std::sync::atomic::AtomicU32::new(52)));
        let h = CreateDialogIndirectParamW(
            null_mut(),
            Setup::template().as_ptr().cast(),
            null_mut(),
            Some(proc),
            &mut setup as *mut Setup as isize,
        );
        assert!(!h.is_null());
        assert_eq!(IsWindowVisible(h), 0);
        SendMessageW(h, WM_TIMER, 1, 0);
        assert_eq!(SendMessageW(GetDlgItem(h, DETAILS), PBM_GETPOS, 0, 0), 52);
        assert!(GetDlgItem(h, IDOK).is_null());
        capture(h, &setup, "progress");
        DestroyWindow(h);
    }
}

#[cfg(test)]
#[test]
fn hidden_one_time_migration() {
    unsafe {
        let mut setup = Setup::migration();
        assert_eq!(setup.initial_focus(), IDCANCEL);
        let h = CreateDialogIndirectParamW(
            null_mut(),
            Setup::template().as_ptr().cast(),
            null_mut(),
            Some(proc),
            &mut setup as *mut Setup as isize,
        );
        assert!(!h.is_null());
        assert_eq!(IsWindowVisible(h), 0);
        assert!(!GetDlgItem(h, IDCANCEL).is_null());
        assert!(setup.details.contains("Uninstall app only"));
        capture(h, &setup, "migration");
        DestroyWindow(h);
    }
}

#[cfg(test)]
#[test]
fn hidden_uninstaller_defaults_and_confirmation() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    for (screen, title, text, name) in [
        (Screen::Remove, "Uninstall Meowtion", "", "uninstall"),
        (
            Screen::Review,
            "Uninstall Meowtion",
            "Meowtion will be uninstalled. All notebook pages, chats, settings and saved API credentials will be kept for a later reinstall.",
            "app-only",
        ),
        (
            Screen::Delete,
            "Uninstall Meowtion and permanently delete data",
            "Permanently delete 12 files (1.5 MiB) from:\nD:\\Example\\Meowtion\n\nBack up first. This removes pages, attachments, chats, settings, saved API keys and local AI history. Keys remain valid with providers. Manual backups and cloud Notion are unaffected.",
            "delete",
        ),
        (
            Screen::Message,
            "Finished",
            "Meowtion was uninstalled. Your data has been kept.",
            "finished",
        ),
    ] {
        let mut setup = Setup::uninstall(screen, title, text);
        setup.options = [
            "Uninstall app only — keep pages, chats, settings and API keys",
            "Uninstall app and delete data — permanently remove both",
            "Delete data only — keep Meowtion installed and reset its data",
        ];
        unsafe {
            let h = CreateDialogIndirectParamW(
                null_mut(),
                Setup::template().as_ptr().cast(),
                null_mut(),
                Some(proc),
                &mut setup as *mut Setup as isize,
            );
            assert!(!h.is_null());
            assert_eq!(IsWindowVisible(h), 0);
            capture(h, &setup, name);
            if screen == Screen::Remove {
                assert_eq!(IsDlgButtonChecked(h, MODES[0]), BST_CHECKED);
                for id in MODES {
                    CheckRadioButton(h, MODES[0], MODES[2], id);
                    assert_eq!(
                        MODES.map(|item| IsDlgButtonChecked(h, item) == BST_CHECKED),
                        MODES.map(|item| item == id)
                    );
                }
            }
            if screen == Screen::Delete {
                assert_eq!(IsWindowEnabled(GetDlgItem(h, IDOK)), 0);
                CheckDlgButton(h, LAUNCH, BST_CHECKED);
                SendMessageW(h, WM_COMMAND, LAUNCH as _, 0);
                assert_ne!(IsWindowEnabled(GetDlgItem(h, IDOK)), 0);
                capture(h, &setup, "delete-acknowledged");
                SendMessageW(h, WM_COMMAND, LICENSE as _, 0);
                assert_eq!(IsWindowEnabled(GetDlgItem(h, IDOK)), 0);
                SendMessageW(h, WM_COMMAND, SETUP as _, 0);
                assert_ne!(IsWindowEnabled(GetDlgItem(h, IDOK)), 0);
            }
            assert_eq!(IsWindowVisible(h), 0);
            DestroyWindow(h);
        }
    }
}

#[cfg(test)]
unsafe fn capture(h: HWND, setup: &Setup, name: &str) {
    if let Some(path) = std::env::var_os("MEOWTION_TEST_SETUP_IMAGE") {
        let path = PathBuf::from(path).with_file_name(format!("{name}.ppm"));
        let mut rect = RECT::default();
        GetClientRect(h, &mut rect);
        let (width, height) = (rect.right, rect.bottom);
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        let mut bits = null_mut();
        let dc = CreateCompatibleDC(null_mut());
        let bmp = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        assert!(!bits.is_null());
        let old = SelectObject(dc, bmp);
        FillRect(dc, &rect, setup.bg);
        for id in [
            SETUP, LICENSE, DIVIDER, FOOTER, HEADING, HINT, APP, DATA, LAUNCH, NOTICE, IDCANCEL,
            IDOK, MODES[0], MODES[1], MODES[2], DETAILS,
        ] {
            let child = GetDlgItem(h, id);
            if child.is_null() {
                continue;
            }
            let mut r = RECT::default();
            GetWindowRect(child, &mut r);
            let mut origin = POINT {
                x: r.left,
                y: r.top,
            };
            ScreenToClient(h, &mut origin);
            let save = SaveDC(dc);
            SetViewportOrgEx(dc, origin.x, origin.y, null_mut());
            IntersectClipRect(dc, 0, 0, r.right - r.left, r.bottom - r.top);
            SendMessageW(
                child,
                WM_PRINTCLIENT,
                dc as _,
                (PRF_CLIENT | PRF_ERASEBKGND) as _,
            );
            RestoreDC(dc, save);
        }
        GdiFlush();
        let pixels = std::slice::from_raw_parts(bits.cast::<u8>(), (width * height * 4) as usize);
        let mut ppm = format!("P6\n{width} {height}\n255\n").into_bytes();
        for p in pixels.chunks_exact(4) {
            ppm.extend_from_slice(&[p[2], p[1], p[0]]);
        }
        std::fs::write(path, ppm).unwrap();
        SelectObject(dc, old);
        DeleteObject(bmp);
        DeleteDC(dc);
    }
}

unsafe fn error(h: HWND, message: &str) {
    MessageBoxW(
        h,
        wide(message).as_ptr(),
        wide("Meowtion Setup").as_ptr(),
        MB_OK | MB_ICONWARNING,
    );
}

// The dialog callback can be re-entered by Windows. Keep all borrows short and
// never retain a mutable reference over a SendMessage or a nested modal call.
unsafe extern "system" fn proc(h: HWND, msg: u32, w: usize, l: isize) -> isize {
    if msg == WM_INITDIALOG {
        let state = l as *mut Setup;
        if !(*state).init(h) {
            EndDialog(h, -1);
            return 0;
        }
        SetWindowLongPtrW(h, GWLP_USERDATA, l);
        return 0;
    }
    let state = GetWindowLongPtrW(h, GWLP_USERDATA) as *mut Setup;
    if state.is_null() {
        return 0;
    }
    if (*state).screen == Screen::Progress {
        if msg == WM_CLOSE || msg == WM_COMMAND {
            return 1;
        }
        if msg == WM_TIMER {
            let n = (*state)
                .progress
                .as_ref()
                .unwrap()
                .load(std::sync::atomic::Ordering::Acquire);
            if n >= 100 {
                KillTimer(h, 1);
                EndDialog(h, 1);
                return 1;
            }
            let label = match n {
                0 => "Preparing files…".to_string(),
                1..=84 => format!("Copying application files · {}%", n * 100 / 85),
                85..=89 => "Verifying files…".into(),
                _ => "Finishing setup…".into(),
            };
            SetWindowTextW(GetDlgItem(h, HINT), wide(&label).as_ptr());
            SendMessageW(GetDlgItem(h, DETAILS), PBM_SETPOS, n as usize, 0);
            return 1;
        }
    }
    match msg {
        WM_CLOSE => {
            EndDialog(h, 2);
            1
        }
        WM_ERASEBKGND if (*state).mica => {
            let mut r = RECT::default();
            GetClientRect(h, &mut r);
            FillRect(w as HDC, &r, (*state).bg);
            r.bottom = (*state).px(39);
            FillRect(w as HDC, &r, GetStockObject(BLACK_BRUSH));
            1
        }
        WM_CTLCOLORDLG => (*state).bg as isize,
        WM_CTLCOLORSTATIC | WM_CTLCOLORBTN | WM_CTLCOLOREDIT => {
            let id = GetDlgCtrlID(l as HWND);
            let dc = w as HDC;
            SetTextColor(
                dc,
                if matches!(id, HINT | NOTICE) {
                    0xbfbfbf
                } else {
                    0xfafafa
                },
            );
            let tile = matches!(id, DIVIDER | FOOTER);
            SetBkColor(dc, if tile { TILE } else { BG });
            if tile {
                (*state).tile as isize
            } else {
                (*state).bg as isize
            }
        }
        WM_DRAWITEM => {
            (*state).draw(&*(l as *const DRAWITEMSTRUCT));
            1
        }
        WM_COMMAND if w >> 16 == 0 => {
            let id = (w & 65535) as i32;
            if (*state).screen == Screen::Update && matches!(id, IDOK | IDCANCEL) {
                if let Some(result) =
                    (*state).update_choice(id, GetDlgItem(h, IDOK), l as HWND, GetFocus())
                {
                    EndDialog(h, result);
                }
                return 1;
            }
            match id {
                IDCANCEL => {
                    EndDialog(h, 2);
                }
                SETUP | LICENSE => {
                    (*state).license = id == LICENSE;
                    for control in [
                        APP, DATA, HEADING, HINT, NOTICE, DETAILS, TERMS, MODES[0], MODES[1],
                        MODES[2],
                    ] {
                        let child = GetDlgItem(h, control);
                        if child.is_null() {
                            continue;
                        }
                        ShowWindow(
                            child,
                            if (id == LICENSE) == (control == TERMS) {
                                SW_SHOW
                            } else {
                                SW_HIDE
                            },
                        );
                    }
                    for control in [SETUP, LICENSE] {
                        InvalidateRect(GetDlgItem(h, control), null(), 1);
                    }
                    if !matches!(
                        (*state).screen,
                        Screen::Install | Screen::Message | Screen::SetupMessage
                    ) {
                        let allow = id == SETUP
                            && ((*state).screen != Screen::Delete
                                || IsDlgButtonChecked(h, LAUNCH) == BST_CHECKED);
                        EnableWindow(GetDlgItem(h, IDOK), allow as i32);
                    }
                }
                LAUNCH if (*state).screen == Screen::Delete => {
                    let allow = !(*state).license && IsDlgButtonChecked(h, LAUNCH) == BST_CHECKED;
                    EnableWindow(GetDlgItem(h, IDOK), allow as i32);
                }
                APP | DATA if (*state).screen == Screen::Install => {
                    if id == DATA && (*state).existing {
                        error(
                            h,
                            "Setup will keep your current data folder. You can move it later in Settings > Storage.",
                        );
                        return 1;
                    }
                    let i = (id - APP) as usize;
                    let title = if i == 0 {
                        "Choose the Meowtion application folder"
                    } else {
                        "Choose an empty data folder"
                    };
                    let initial = (*state).paths[i].clone();
                    // Run the STA picker on this thread so the owner can process modal messages.
                    match crate::folder_picker::open(h as isize, title, Some(initial)) {
                        Ok(Some(path)) => {
                            (*state).paths[i] = path;
                            InvalidateRect(GetDlgItem(h, id), null(), 1);
                        }
                        Ok(None) => {}
                        Err(_) => error(h, "Windows could not open the folder chooser."),
                    }
                }
                IDOK if (*state).screen != Screen::Install => {
                    // The confirmation must be explicit. Ignore default Enter,
                    // disabled buttons and commands while reviewing the license.
                    let action = GetDlgItem(h, IDOK);
                    if !matches!((*state).screen, Screen::Message | Screen::SetupMessage)
                        && ((*state).license || l as HWND != action || GetFocus() != action)
                    {
                        return 1;
                    }
                    if (*state).screen == Screen::Remove {
                        let selected = MODES
                            .iter()
                            .position(|&id| IsDlgButtonChecked(h, id) == BST_CHECKED);
                        if selected.is_none() {
                            return 1;
                        }
                        (*state).selected = selected;
                    }
                    if (*state).screen == Screen::Delete
                        && IsDlgButtonChecked(h, LAUNCH) != BST_CHECKED
                    {
                        return 1;
                    }
                    EndDialog(h, 1);
                }
                IDOK => {
                    let [app, data] = (&(*state).paths)
                        .each_ref()
                        .map(|p| PathBuf::from(p.to_string_lossy().to_lowercase()));
                    if !app.is_absolute()
                        || !data.is_absolute()
                        || app.starts_with(&data)
                        || data.starts_with(&app)
                    {
                        error(
                            h,
                            "Choose separate application and data folders. Neither can be inside the other.",
                        );
                        return 1;
                    }
                    (*state).launch = IsDlgButtonChecked(h, LAUNCH) == BST_CHECKED;
                    EndDialog(h, 1);
                }
                _ => return 0,
            }
            1
        }
        _ => 0,
    }
}
