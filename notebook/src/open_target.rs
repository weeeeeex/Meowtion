//! Open only a validated web URL or a regular notebook attachment, using the OS association.
use std::path::Path;
pub fn open(target: &str) -> Result<(), String> {
    if target.chars().any(char::is_control) {
        return Err("Invalid link".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let text: Vec<u16> = target.encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                text.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as isize <= 32 {
            return Err("Windows could not open this link. Check its default app.".into());
        }
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        return Err("Opening links is supported on Windows".into());
    }
    Ok(())
}
pub fn web(target: &str) -> Result<(), String> {
    let url = reqwest::Url::parse(target).map_err(|_| "Invalid web link")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP and HTTPS web links can be opened".into());
    }
    open(url.as_str())
}
pub fn attachment(path: &Path) -> Result<(), String> {
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if [
        "exe",
        "com",
        "bat",
        "cmd",
        "ps1",
        "ps1xml",
        "msi",
        "msp",
        "mst",
        "scr",
        "cpl",
        "dll",
        "ocx",
        "jar",
        "js",
        "jse",
        "vbs",
        "vbe",
        "wsf",
        "wsh",
        "hta",
        "lnk",
        "url",
        "reg",
        "inf",
        "scf",
        "appref-ms",
        "application",
        "gadget",
        "pif",
        "sct",
        "chm",
        "py",
        "pyw",
        "rb",
        "pl",
        "sh",
        "php",
        "diagcab",
        "settingcontent-ms",
    ]
    .contains(&extension.as_str())
    {
        return Err(
            "This attachment is a program, script or shortcut. Open it from your file manager."
                .into(),
        );
    }
    open(path.to_str().ok_or("Invalid attachment path")?)
}
