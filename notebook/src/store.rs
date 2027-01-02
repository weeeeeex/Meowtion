//! Filesystem boundary for the notebook UI. Page IDs always use vault-relative `/` paths.
use crate::vault::{PageNode, Vault};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
mod moves;
pub use moves::MoveHistory;
pub mod imports;

// Keep the revision check and commit together across concurrent host requests.
static STORE: Mutex<()> = Mutex::new(());
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
// The desktop and standalone MCP may run together. Keep revision checks and
// writes serialized across processes, as well as across threads.
fn cross_lock(vault:&Vault)->Result<fs::File,String>{
    check(&vault.root,true)?;check(&vault.meta_dir,true)?;
    let path=vault.meta_dir.join("store.lock");
    if path.try_exists().map_err(|_|"Cannot inspect notebook lock")?{check(&path,false)?;}
    let file=fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path).map_err(|_|"Cannot open notebook lock")?;
    file.lock().map_err(|_|"Cannot lock notebook")?;Ok(file)
}
const CONFLICT: &str = "Conflict: this page changed on disk. Reload it before saving.";

fn arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Expected a string for {key}"))
}

fn nullable<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        Some(Value::Null) => Ok(None),
        None if key == "parent" => Ok(None), // Recovery copies default to the vault root.
        _ => arg(args, key).map(Some),
    }
}

pub(crate) fn component(name: &str) -> bool {
    if name.is_empty()
        || name.starts_with('.')
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    // DOS device aliases also apply with an extension and in nested directories.
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    meta.file_type().is_symlink()
}

fn check(path: &Path, directory: bool) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if link(&meta)
        || !(if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        })
    {
        return Err(format!("Invalid vault path: {}", path.display()));
    }
    Ok(())
}

fn page(vault: &Vault, file: &str) -> Result<PathBuf, String> {
    if !file.starts_with("pages/") || !file.ends_with(".md") || !file.split('/').all(component) {
        return Err("Invalid page path".into());
    }
    let mut path = vault.root.clone();
    let mut parts = file.split('/').peekable();
    while let Some(name) = parts.next() {
        path.push(name);
        check(&path, parts.peek().is_some())?;
    }
    Ok(path)
}

// Tree refreshes and import previews need only the frontmatter. In particular,
// don't allocate a whole one-line note just to check for the opening delimiter.
fn page_header(vault: &Vault, file: &str) -> Option<String> {
    let mut reader = BufReader::new(fs::File::open(vault.checked_page(file).ok()?).ok()?);
    let mut header = String::new();
    reader.by_ref().take(9).read_line(&mut header).ok()?;
    if !matches!(header.strip_prefix('\u{feff}').unwrap_or(&header), "---\n" | "---\r\n") {
        return None;
    }
    loop {
        let start = header.len();
        if reader.read_line(&mut header).ok()? == 0 {
            return None;
        }
        if header[start..].trim_end() == "---" {
            return Some(header);
        }
    }
}

// Vault::scan follows links. Walk only real directories and promote ordinary folders
// exactly as the vault does, skipping the folder's self page when collecting children.
fn tree(vault: &Vault, dir: &str, icons: bool) -> Result<Vec<PageNode>, String> {
    tree_at(vault, dir, icons, &mut Default::default())
}

fn tree_at(vault: &Vault, dir: &str, icons: bool, positions:&mut std::collections::HashMap<String,usize>) -> Result<Vec<PageNode>, String> {
    let path = vault.abs(dir);
    check(&path, true)?;
    let mut entries = fs::read_dir(path)
        .map_err(|e| format!("Read {dir}: {e}"))?
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| component(name))
        .collect::<Vec<_>>();
    entries.sort_by_cached_key(|name| name.to_lowercase());
    let mut nodes = Vec::new();
    for name in entries {
        let file = format!("{dir}/{name}");
        let Ok(meta) = fs::symlink_metadata(vault.abs(&file)) else {
            continue;
        };
        if link(&meta) {
            continue;
        }
        if meta.is_dir() {
            let mut children = tree_at(vault, &file, icons, positions)?;
            let own = format!("{file}/{name}.md");
            if let Some(i) = children.iter().position(|p| p.file == own) {
                let mut node = children.remove(i);
                node.children = children;
                nodes.push(node);
            } else {
                nodes.extend(children);
            }
        } else if meta.is_file() && name.ends_with(".md") {
            let icon = if icons {
                page_header(vault, &file).and_then(|raw| {
                    let (header, _, icon) = split(&raw);
                    if let Some(n) = header.lines().find_map(|s| s.strip_prefix("notion_position:")?.trim().parse().ok()) {
                        positions.insert(file.clone(), n);
                    }
                    icon.map(str::to_owned)
                })
            } else {
                None
            };
            nodes.push(PageNode {
                title: Vault::title_of(&file),
                file,
                icon,
                children: vec![],
            });
        }
    }
    // Keep manual pages alphabetical; imported siblings carry their own order
    // through a rename and use the parent page's position for a whole folder.
    if !positions.is_empty() {
        nodes.sort_by_key(|node|positions.get(&node.file).copied().unwrap_or(usize::MAX));
    }
    Ok(nodes)
}

// Return the exact prefix (including BOM and delimiter line endings), Markdown and icon.
// A header can contain lists, comments and indented values. Only edit top-level icon keys.
pub(crate) fn split(raw: &str) -> (&str, &str, Option<&str>) {
    let source = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let plain = (&raw[..raw.len() - source.len()], source, None);
    let Some(rest) = source
        .strip_prefix("---\n")
        .or_else(|| source.strip_prefix("---\r\n"))
    else {
        return plain;
    };
    let mut icon = None;
    let mut has_key = false;
    let mut len = raw.len() - rest.len();
    for line in rest.split_inclusive('\n') {
        len += line.len();
        let line = line.trim_end();
        if line == "---" {
            if !has_key && !rest.starts_with("---") {
                return plain;
            }
            return (&raw[..len], &raw[len..], icon);
        }
        has_key |= !line.starts_with('#') && line.contains(':');
        if let Some(value) = line.strip_prefix("icon:") {
            let value = value.trim().trim_matches(['\'', '"']);
            icon = (!value.is_empty()).then_some(value);
        } else if !line.is_empty()
            && !line.starts_with(['#', ' ', '\t', '-'])
            && !line.contains(':')
        {
            return plain;
        }
    }
    plain
}

fn revision(raw: &str) -> String {
    let mut hash = DefaultHasher::new();
    raw.hash(&mut hash);
    format!("{:x}-{:016x}", raw.len(), hash.finish())
}

fn doc(file: &str, raw: &str) -> Value {
    let (_, body, icon) = split(raw);
    json!({"file":file, "body":body, "icon":icon, "revision":revision(raw)})
}

fn with_icon(raw: &str, icon: Option<&str>) -> Result<String, String> {
    let icon = icon.map(str::trim).filter(|s| !s.is_empty());
    if icon.is_some_and(|s| s.chars().any(char::is_control)) {
        return Err("The page icon must fit on one line".into());
    }
    let (prefix, body, current) = split(raw);
    if current == icon {
        return Ok(raw.to_owned());
    }
    let bom = if raw.starts_with('\u{feff}') {
        "\u{feff}"
    } else {
        ""
    };
    let nl = if raw
        .split_once('\n')
        .is_some_and(|(first, _)| first.ends_with('\r'))
    {
        "\r\n"
    } else {
        "\n"
    };
    let mut header = String::new();
    for line in prefix[bom.len()..].split_inclusive('\n').skip(1) {
        if line.trim_end() != "---" && !line.starts_with("icon:") {
            header.push_str(line);
        }
    }
    if let Some(value) = icon {
        header.push_str(&format!("icon: {value}{nl}"));
    }
    if header.is_empty() {
        return Ok(format!("{bom}{body}"));
    }
    Ok(format!("{bom}---{nl}{header}---{nl}{body}"))
}

fn replace(vault: &Vault, file: &str, before: &str, after: &str) -> Result<(), String> {
    if before == after {
        return Ok(());
    }
    let path = if file == "AGENTS.md" {
        vault.root.join(file)
    } else {
        page(vault, file)?
    };
    let tmp = path.with_file_name(format!(
        ".save-{}-{}.tmp",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let mut out = fs::File::create_new(&tmp).map_err(|e| format!("Stage {file}: {e}"))?;
    let result = (|| {
        out.write_all(after.as_bytes())
            .and_then(|_| out.sync_all())
            .map_err(|e| format!("Save {file}: {e}"))?;
        drop(out);
        // An external editor may have written during staging.
        let current = if file == "AGENTS.md" {
            instructions(vault)?
        } else {
            vault.export_page_text(file)?
        };
        if current != before {
            return Err(CONFLICT.to_owned());
        }
        fs::rename(&tmp, path).map_err(|e| format!("Replace {file}: {e}"))
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn title(input: &str) -> Result<String, String> {
    let name = input.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Ok("Untitled".into());
    }
    if !component(&name) {
        return Err("Invalid page title".into());
    }
    // Match the vault's title limit even for a prefixed recovery copy.
    let shortened: String = name.chars().take(80).collect();
    Ok(shortened.trim_end_matches(['.', ' ']).to_owned())
}

pub(crate) fn validate_document(args:&Value)->Result<(),String>{
    title(arg(args,"title")?)?;
    if args.get("body").is_some(){arg(args,"body")?;}
    if args.get("icon").is_some(){with_icon("",nullable(args,"icon")?)?;}
    Ok(())
}

fn occupied(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true), // includes dangling links
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("Check {}: {e}", path.display())),
    }
}

fn free_name(dir: &Path, base: &str, subtree: Option<&Path>) -> Result<String, String> {
    for n in 1..=10000 {
        let name = if n == 1 {
            base.to_owned()
        } else {
            format!("{base} {n}")
        };
        let md = format!("{name}.md");
        if occupied(&dir.join(&md))? || occupied(&dir.join(&name))? {
            continue;
        }
        // Keeping a folder's current name also keeps its own .md file in place.
        if let Some(tree) = subtree
            && tree.file_name().and_then(|s| s.to_str()) != Some(name.as_str())
        {
            if occupied(&tree.join(&md))? || occupied(&tree.join(&name))? {
                continue;
            }
        }
        return Ok(name);
    }
    Err("No available page name".into())
}

fn folder_page(vault: &Vault, path: &Path) -> bool {
    let dir = path.parent().unwrap();
    dir != vault.pages_dir && dir.file_name() == path.file_stem()
}

// Adding the first child promotes X.md to X/X.md. Roll that back if the child
// cannot be created or moved, so a failed command doesn't invalidate page IDs.
fn with_page_dir<T>(
    vault: &Vault,
    parent: Option<&str>,
    action: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    check(&vault.pages_dir, true)?;
    let mut dir = vault.pages_dir.clone();
    let mut promotion = None;
    if let Some(parent) = parent {
        let path = page(vault, parent)?;
        dir = path.parent().unwrap().to_owned();
        if !folder_page(vault, &path) {
            let stem = Vault::title_of(parent);
            if !component(&stem) {
                return Err("Invalid parent title".into());
            }
            dir.push(stem);
            // A preexisting directory may be a junction or contain an unrelated self page.
            fs::create_dir(&dir).map_err(|e| format!("Create page folder: {e}"))?;
            let dest = dir.join(path.file_name().unwrap());
            if let Err(e) = fs::rename(&path, &dest) {
                let _ = fs::remove_dir(&dir);
                return Err(format!("Promote {parent}: {e}"));
            }
            promotion = Some((path, dest));
        }
    }
    let result = action(&dir);
    if result.is_err() {
        if let Some((original, moved)) = promotion {
            fs::rename(moved, original)
                .map_err(|e| format!("Could not undo page promotion: {e}"))?;
            let _ = fs::remove_dir(dir);
        }
    }
    result
}

fn page_id(vault: &Vault, path: &Path) -> String {
    path.strip_prefix(&vault.root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/")
}

fn create(vault: &Vault, parent: Option<&str>, name: &str) -> Result<String, String> {
    with_page_dir(vault, parent, |dir| {
        let name = free_name(dir, name, None)?;
        let path = dir.join(format!("{name}.md"));
        fs::File::create_new(&path).map_err(|e| format!("Create {name}: {e}"))?;
        Ok(page_id(vault, &path))
    })
}

fn remap_children(nodes: &[PageNode], old: &str, new: &str, paths: &mut Value) {
    for child in nodes {
        paths[&child.file] = Value::String(child.file.replacen(old, new, 1));
        remap_children(&child.children, old, new, paths);
    }
}

// The selection and cycle checks are shared by single and batch moves in moves.rs.
fn move_node(vault: &Vault, node: &PageNode, parent: Option<&str>) -> Result<Value, String> {
    let file = node.file.as_str();
    let path = page(vault, file)?;
    if !component(&node.title) {
        return Err("Invalid page title".into());
    }

    let folder = folder_page(vault, &path).then(|| path.parent().unwrap());
    with_page_dir(vault, parent, |dir| {
        let name = free_name(dir, &node.title, folder)?;
        let mut paths = json!({});
        if let Some(id) = parent {
            let own = page_id(vault, &dir.join(id.rsplit('/').next().unwrap()));
            if own != id {
                paths[id] = Value::String(own);
            }
        }
        let next = if let Some(source) = folder {
            let dest = dir.join(&name);
            let own = dest.join(format!("{name}.md"));
            fs::rename(source, &dest).map_err(|e| format!("Move folder {file}: {e}"))?;
            if name != node.title
                && let Err(e) = fs::rename(dest.join(path.file_name().unwrap()), &own)
            {
                fs::rename(&dest, source)
                    .map_err(|err| format!("Could not undo folder move: {err}"))?;
                return Err(format!("Move page {file}: {e}"));
            }
            remap_children(
                &node.children,
                &page_id(vault, source),
                &page_id(vault, &dest),
                &mut paths,
            );
            own
        } else {
            let dest = dir.join(format!("{name}.md"));
            fs::rename(&path, &dest).map_err(|e| format!("Move page {file}: {e}"))?;
            dest
        };
        paths[file] = Value::String(page_id(vault, &next));
        Ok(paths)
    })
}

// Try the previous target or source IDs only after normal link resolution
// failed. No Markdown (including hand-written links) is rewritten on move.
fn moved_link(vault: &Vault, file: &str, href: &str, paths: &Value) -> Option<String> {
    let paths = paths.as_object()?;
    let resolve = |source: &str| {
        let id = crate::vault::resolve_page_link(source, href)?;
        let next = paths.get(&id).and_then(Value::as_str).unwrap_or(&id);
        page(vault, next).ok()?;
        Some(next.to_owned())
    };
    resolve(file).or_else(|| {
        paths
            .iter()
            .filter(|(_, next)| next.as_str() == Some(file))
            .find_map(|(old, _)| resolve(old))
    })
}

fn rename(vault: &Vault, file: &str, name: &str) -> Result<String, String> {
    let path = page(vault, file)?;
    let old_title = Vault::title_of(file);
    if old_title == name {
        return Ok(file.to_owned());
    }
    let dir = path.parent().unwrap();
    let folder = folder_page(vault, &path);
    let name = if old_title.to_lowercase() == name.to_lowercase()
        && crate::vault::same_entry(&path, &dir.join(format!("{name}.md")))
        && (!folder || crate::vault::same_entry(dir, &dir.with_file_name(name)))
    {
        name.to_owned()
    } else if folder {
        free_name(dir.parent().unwrap(), name, Some(dir))?
    } else {
        free_name(dir, name, None)?
    };
    // The shared rename function truncates longer inputs before selecting a destination.
    if name.chars().count() > 80 {
        return Err("Choose a shorter page title".into());
    }
    let new_file = vault.rename_page(file, &name)?;
    // A manually written heading can differ from the filename. Only follow the
    // rename when the heading tracked the old filename exactly.
    let raw = vault.export_page_text(&new_file)?;
    let (prefix, body, _) = split(&raw);
    let line = body.lines().next().unwrap_or_default();
    if line.strip_prefix("# ") == Some(&old_title) {
        let updated = format!(
            "{prefix}# {}{}",
            Vault::title_of(&new_file),
            &body[line.len()..]
        );
        if let Err(err) = replace(vault, &new_file, &raw, &updated) {
            // Keep the new file visible if another editor changed its contents.
            if err != CONFLICT {
                return Err(format!(
                    "Renamed to {new_file}, but could not update its heading: {err}"
                ));
            }
        }
    }
    Ok(new_file)
}

fn page_metadata(vault: &Vault, nodes: Vec<PageNode>) -> Vec<Value> {
    nodes
        .into_iter()
        .map(|node| {
            let modified = fs::symlink_metadata(vault.abs(&node.file))
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            json!({"file":node.file,"title":node.title,"icon":node.icon,"modified":modified,
               "children":page_metadata(vault,node.children)})
        })
        .collect()
}

fn encode(name: &str) -> String {
    let mut out = String::new();
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub(crate) fn decode(name: &str) -> Option<String> {
    let mut bytes = name.bytes();
    let mut buf = Vec::new();
    while let Some(b) = bytes.next() {
        buf.push(if b == b'%' {
            let hi = (bytes.next()? as char).to_digit(16)?;
            let lo = (bytes.next()? as char).to_digit(16)?;
            (hi * 16 + lo) as u8
        } else {
            b
        });
    }
    String::from_utf8(buf).ok().filter(|s| component(s))
}

fn upload(vault: &Vault, file: &str, name: &str, data: &str) -> Result<String, String> {
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| "Invalid attachment data")?;
    save_attachment(vault,file,name,&bytes)
}

pub fn save_attachment(vault:&Vault, file:&str, name:&str, bytes:&[u8]) -> Result<String, String> {
    page(vault, file)?;
    check(&vault.assets_dir, true)?;
    if !component(name) {
        return Err("Invalid attachment name".into());
    }
    let (stem, ext) = name.rfind('.').map_or((name, ""), |i| name.split_at(i));
    for n in 1..=10000 {
        let candidate = if n == 1 {
            name.to_owned()
        } else {
            format!("{stem} {n}{ext}")
        };
        let path = vault.assets_dir.join(&candidate);
        let mut output = match fs::File::create_new(&path) {
            Ok(out) => out,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Create attachment: {e}")),
        };
        if let Err(e) = output.write_all(bytes).and_then(|_| output.sync_all()) {
            drop(output);
            let _ = fs::remove_file(path);
            return Err(format!("Save attachment: {e}"));
        }
        let up = "../".repeat(file.matches('/').count());
        return Ok(format!("{up}assets/{}", encode(&candidate)));
    }
    Err("No available attachment name".into())
}

fn attachment(vault: &Vault, file: &str, url: &str) -> Result<PathBuf, String> {
    if !file.is_empty() {page(vault, file)?;}
    check(&vault.assets_dir, true)?;
    let mut url = url.split(['?', '#']).next().unwrap_or_default();
    // Accept vault-relative assets/ and links made before a leaf became a folder.
    for _ in 0..file.matches('/').count() {
        if let Some(rest) = url.strip_prefix("../") {
            url = rest;
        } else {
            break;
        }
    }
    let relative = url
        .strip_prefix("assets/")
        .ok_or("Invalid attachment URL")?;
    let mut path = vault.assets_dir.clone();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(decode(part).ok_or("Invalid attachment path")?);
        check(&path, parts.peek().is_some())?;
    }
    Ok(path)
}

fn asset(vault: &Vault, file: &str, url: &str) -> Result<String, String> {
    let path=attachment(vault,file,url)?;
    if file.is_empty() && fs::metadata(&path).map_err(|_|"Missing icon")?.len()>1_048_576 {
        return Err("Page icon is too large".into());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return Err("Unsupported image type".into()),
    };
    let data = fs::read(path).map_err(|e| format!("Read attachment: {e}"))?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(data)))
}

pub fn agent_write(vault: &Vault, file: &str, body: &str) -> Result<Option<String>, String> {
    let _guard = STORE.lock().map_err(|_| "Store lock failed")?;
    let _process=cross_lock(vault)?;
    if !file.starts_with("pages/") || !file.ends_with(".md") || !file.split('/').all(component) {
        return Err("Expected a Markdown page".into());
    }
    let mut path = vault.root.clone();
    let mut parts = file.split('/').peekable();
    while let Some(name) = parts.next() {
        path.push(name);
        if parts.peek().is_some() {
            check(&path, true)?;
        }
    }
    if occupied(&path)? {
        check(&path, false)?;
        let before = vault.export_page_text(file)?;
        replace(vault, file, &before, body)?;
        return Ok(Some(before));
    }
    let mut new = fs::File::create_new(&path).map_err(|e| format!("Create page: {e}"))?;
    if let Err(e) = new.write_all(body.as_bytes()).and_then(|_| new.sync_all()) {
        drop(new);
        let _ = fs::remove_file(&path);
        return Err(format!("Save page: {e}"));
    }
    Ok(None)
}

fn instructions(vault: &Vault) -> Result<String, String> {
    let path = vault.root.join("AGENTS.md");
    if !occupied(&path)? {
        return Ok(String::new());
    }
    check(&path, false)?;
    fs::read_to_string(&path).map_err(|e| format!("Read AGENTS.md: {e}"))
}

// Only the unchanged, previously shipped 0.2.6 seed qualifies for migration.
// User-edited rules, missing files and unmapped legacy versions are left alone.
pub fn upgrade_stock_rules(vault:&Vault) -> Result<(),String> {
    use sha2::{Digest,Sha256};
    let file = vault.root.join("AGENTS.md");
    if !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file() && m.len()==699) {return Ok(());}
    check(&vault.root, true)?;
    let previous=instructions(vault)?;
    if format!("{:x}",Sha256::digest(previous.as_bytes()))=="5bb54857a98db49a1aca9dfb3ad705f12ea10880b51c0349e621644feb24f392" {
        replace(vault,"AGENTS.md",&previous,include_str!("../resources/AGENTS.md"))?;
    }
    Ok(())
}

// Keep the notebook portable: one ordinary Markdown file, with a separator
// only while personal instructions exist. Never infer ownership from prose.
const PERSONAL: &str = "\n\n<!-- meowtion:personal-instructions -->\n\n";
const PERSONAL_CRLF: &str = "\r\n\r\n<!-- meowtion:personal-instructions -->\r\n\r\n";

fn instruction_parts(raw: &str) -> (&str, &str) {
    let lf = raw.find(PERSONAL).map(|n| (n, PERSONAL));
    let crlf = raw.find(PERSONAL_CRLF).map(|n| (n, PERSONAL_CRLF));
    match lf.into_iter().chain(crlf).min_by_key(|&(n, _)| n) {
        Some((n, separator)) => (&raw[..n], &raw[n + separator.len()..]),
        None => (raw, ""),
    }
}

fn instruction_text(rules: &str, personal: &str) -> Result<String, String> {
    if rules.contains("<!-- meowtion:personal-instructions -->") {
        return Err("The personal instructions separator is reserved. Remove it from the rules before saving.".into());
    }
    if personal.is_empty() { return Ok(rules.to_owned()); }
    let separator = if rules.contains("\r\n") { PERSONAL_CRLF } else { PERSONAL };
    Ok(format!("{rules}{separator}{personal}"))
}

pub fn handle(vault: &Vault, op: &str, args: &Value) -> Result<Value, String> {
    let _guard = STORE.lock().map_err(|_| "Store lock failed")?;
    let _process=cross_lock(vault)?;
    check(&vault.root, true)?;
    let file = || arg(args, "file");
    let result = match op {
        "instructions" | "saveInstructions" => {
            let raw = instructions(vault)?;
            if op == "instructions" {
                let (rules, personal) = instruction_parts(&raw);
                json!({"body":personal, "rules":rules, "revision":revision(&raw)})
            }
            else {
                if arg(args,"revision")? != revision(&raw) {return Err(CONFLICT.into());}
                let next = instruction_text(arg(args, "rules")?, arg(args, "body")?)?;
                replace(vault,"AGENTS.md",&raw,&next)?;
                Value::Null
            }
        }
        "revert" => {
            let file = file()?;
            let path = page(vault,file)?;
            let raw = vault.export_page_text(file)?;
            if raw != arg(args,"after")? {return Err("This page has changed since the AI edit. Your current text was kept.".into());}
            if let Some(before) = args["before"].as_str() {
                replace(vault,file,&raw,before)?;
            } else if args.get("before") == Some(&Value::Null) && !folder_page(vault,&path) {
                vault.trash_page(file)?;
            } else {return Err("Cannot revert a parent page with subpages.".into());}
            Value::Null
        }
        "tree" => Value::Array(page_metadata(vault,tree(vault, "pages", true)?)),
        "read" | "write" | "icon" | "updateDocument" => {
            let file = file()?;
            page(vault, file)?;
            let raw = vault.export_page_text(file)?;
            let out = match op {
                "write" | "updateDocument" => {
                    if arg(args, "revision")? != revision(&raw) {
                        return Err(CONFLICT.into());
                    }
                    let (prefix, _, _) = split(&raw);
                    // If the editor itself added a header, it still displays that
                    // exact prefix. Only preserve the part outside the editor.
                    let prefix = match args["inlineHeader"].as_str() {
                        Some(header) => prefix.strip_suffix(header).ok_or(CONFLICT)?,
                        None => prefix,
                    };
                    let body = arg(args, "body")?;
                    let separator = if !prefix.ends_with('\n')
                        && prefix.trim_end().ends_with("---")
                        && !body.is_empty()
                    {
                        if prefix.contains("\r\n") { "\r\n" } else { "\n" }
                    } else {
                        ""
                    };
                    let next=format!("{prefix}{separator}{body}");
                    if op=="updateDocument" && args.get("icon").is_some(){with_icon(&next,nullable(args,"icon")?)?}else{next}
                }
                "icon" => {
                    if args["revision"].as_str().is_some_and(|value| value != revision(&raw)) {
                        return Err(CONFLICT.into());
                    }
                    with_icon(&raw, nullable(args, "icon")?)?
                },
                _ => return Ok(doc(file, &raw)),
            };
            replace(vault, file, &raw, &out)?;
            doc(file, &out)
        }
        "create" => Value::String(create(
            vault,
            nullable(args, "parent")?,
            &title(arg(args, "title")?)?,
        )?),
        "createDocument"=>{
            validate_document(args)?;
            let raw=if args.get("icon").is_some(){with_icon(args["body"].as_str().unwrap_or_default(),nullable(args,"icon")?)?}else{args["body"].as_str().unwrap_or_default().into()};
            let name=title(arg(args,"title")?)?;
            let file=with_page_dir(vault,nullable(args,"parent")?,|dir|{
                let name=free_name(dir,&name,None)?;let path=dir.join(format!("{name}.md"));
                let mut file=fs::File::create_new(&path).map_err(|e|e.to_string())?;
                let result=file.write_all(raw.as_bytes()).and_then(|_|file.sync_all());drop(file);
                if let Err(e)=result{let _=fs::remove_file(path);return Err(e.to_string())}Ok(page_id(vault,&path))
            })?;
            doc(&file,&raw)
        }
        "rename" => Value::String(rename(vault, file()?, &title(arg(args, "title")?)?)?),
        "move" => moves::move_one(vault, file()?, nullable(args, "parent")?)?,
        "followMoved" => json!(moved_link(vault, file()?, arg(args, "href")?, &args["paths"])),
        "duplicate" | "trash" => {
            let file = file()?;
            page(vault, file)?;
            if op == "duplicate" {
                Value::String(vault.duplicate_page(file)?)
            } else {
                vault.trash_page(file)?;
                Value::Null
            }
        }
        "cleanupTrash"=>json!(vault.purge_expired_trash(std::time::SystemTime::now())?),
        "purgeTrash" => {
            vault.purge_trash(arg(args,"id")?)?;
            Value::Null
        }
        "trashList" => {
            let _=vault.purge_expired_trash(std::time::SystemTime::now());
            Value::Array(
            vault
                .trash_list()
                .into_iter()
                .map(|item| json!({"id":item.id, "title":item.title, "original_file":item.original_file,"deleted_at_ms":item.deleted_at_ms}))
                .collect(),
        )},
        "restore" => {
            let id = arg(args, "id")?;
            if !component(id) {
                return Err("Invalid trash ID".into());
            }
            Value::String(vault.restore_trash(id)?)
        }
        "upload" => Value::String(upload(vault, file()?, arg(args, "name")?, arg(args, "data")?)?),
        "asset" => Value::String(asset(vault, file()?, arg(args, "url")?)?),
        "iconAsset" => Value::String(asset(vault, "", arg(args, "url")?)?),
        "openAsset" | "revealAsset" => {
            let path=attachment(vault,file()?,arg(args,"url")?)?;
            if std::env::var_os("NOTIONIFY_TEST_HIDDEN").is_none(){
                crate::open_target::attachment(&path)?;
            }
            Value::Null
        }
        _ => return Err(format!("Unknown store operation: {op}")),
    };
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(Vault);

    impl Temp {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "notebook-store-{}-{}",
                std::process::id(),
                SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Self(Vault::new(dir))
        }

        fn call(&self, op: &str, args: Value) -> Value {
            handle(&self.0, op, &args).unwrap()
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.root);
        }
    }

    #[test]
    fn agent_captures_exact_versions_and_protects_manually_changed_pages() {
        let t = Temp::new();
        assert!(agent_write(&t.0, "pages/../AGENTS.md", "bad").is_err());
        assert!(agent_write(&t.0, "AGENTS.md", "bad").is_err());
        let file = "pages/Created.md";
        assert_eq!(agent_write(&t.0, file, "new").unwrap(), None);
        assert_eq!(
            agent_write(&t.0, file, "edited").unwrap().as_deref(),
            Some("new")
        );
        let add = json!({"file":file,"before":null,"after":"new"});
        assert!(handle(&t.0, "revert", &add).is_err());
        t.call(
            "revert",
            json!({"file":file,"before":"new","after":"edited"}),
        );
        t.call("revert", add);
        assert!(!t.0.abs(file).exists());
    }

    #[test]
    fn revision_checked_instructions_and_revert() {
        let t = Temp::new();
        let doc = t.call("instructions", json!({}));
        let edit = json!({"rules":doc["rules"],"body":"Instructions","revision":doc["revision"]});
        t.call("saveInstructions", edit.clone());
        assert!(handle(&t.0, "saveInstructions", &edit).is_err());
        assert_eq!(t.call("instructions", json!({}))["body"], "Instructions");
        t.0.write_page("pages/First.md", "content", None).unwrap();
        let change = json!({"file":"pages/First.md","before":"earlier","after":"content"});
        t.call("revert", change.clone());
        assert!(handle(&t.0, "revert", &change).is_err());
        assert_eq!(
            t.call("read", json!({"file":"pages/First.md"}))["body"],
            "earlier"
        );
    }

    #[test]
    fn only_the_exact_previous_stock_rules_are_upgraded() {
        let t=Temp::new();
        let file=t.0.root.join("AGENTS.md");
        let custom="x".repeat(699);
        fs::write(&file,&custom).unwrap();
        upgrade_stock_rules(&t.0).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(),custom);
        if let Some(previous)=std::env::var_os("MEOWTION_TEST_026_SEED") {
            fs::copy(previous,&file).unwrap();
            upgrade_stock_rules(&t.0).unwrap();
            assert_eq!(fs::read(&file).unwrap(),include_bytes!("../resources/AGENTS.md"));
        }
    }

    #[test]
    fn instructions_preserve_the_exact_seed_and_replace_only_the_personal_suffix() {
        let t = Temp::new();
        let path = t.0.root.join("AGENTS.md");
        let seed = include_str!("../resources/AGENTS.md");
        fs::write(&path, seed).unwrap();
        let mut doc = t.call("instructions", json!({}));
        assert_eq!(doc["rules"], seed);
        assert_eq!(doc["body"], "");
        for text in ["First request", "Second request\n\nAll languages: 🐈", ""] {
            doc["body"] = json!(text);
            t.call("saveInstructions", doc.clone());
            let raw = fs::read_to_string(&path).unwrap();
            assert!(raw.starts_with(seed) && raw.ends_with(text));
            assert!(!raw.contains("First request") || text == "First request");
            doc = t.call("instructions", json!({}));
            assert_eq!(doc["body"], text);
            assert_eq!(doc["rules"], seed);
        }
        assert_eq!(fs::read(&path).unwrap(), seed.as_bytes());
        doc["body"] = json!("My extra rules");
        doc["rules"] = json!("# Customized\r\n\r\nRules\r\n");
        t.call("saveInstructions",doc.clone());
        let changed = t.call("instructions",json!({}));
        assert_eq!(changed["body"],doc["body"]);
        assert_eq!(changed["rules"],doc["rules"]);
        fs::write(&path, "External change").unwrap();
        assert!(handle(&t.0, "saveInstructions", &changed).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "External change");
    }

    #[test]
    fn unmarked_custom_notebooks_and_marker_like_personal_prose_roundtrip() {
        let old = "\u{feff}Keep my old instructions.\r\n";
        assert_eq!(instruction_parts(old), (old, ""));
        let custom = format!("Sample:{PERSONAL}inside my text");
        let combined = instruction_text(old, &custom).unwrap();
        assert_eq!(instruction_parts(&combined), (old, custom.as_str()));
        assert!(instruction_text(&custom, "text").is_err());
        assert_eq!(instruction_parts(""), ("", ""));
    }

    #[test]
    fn changing_only_capitalization_does_not_add_a_collision_suffix() {
        let t = Temp::new();
        for (before, after) in [("pages/note.md", "pages/Note.md"), ("pages/box/box.md", "pages/Box/Box.md")] {
            let old = Vault::title_of(before);
            let title = Vault::title_of(after);
            t.0.write_page(before, &format!("# {old}\nbody"), None).unwrap();
            assert_eq!(t.call("rename", json!({"file":before,"title":title})), after);
            assert_eq!(t.0.export_page_text(after).unwrap(), format!("# {title}\nbody"));
        }
    }

    #[test]
    fn rename_tracks_matching_headings_only() {
        let t = Temp::new();
        t.0.write_page("pages/First.md", "# First\r\n\r\nText", Some("📖"))
            .unwrap();
        t.call("rename", json!({"file":"pages/First.md","title":"Next"}));
        let next = t.call("read", json!({"file":"pages/Next.md"}));
        assert_eq!(next["icon"], "📖");
        assert_eq!(next["body"], "# Next\r\n\r\nText");
        t.0.write_page("pages/First.md", "# Different title\n", None)
            .unwrap();
        t.call("rename", json!({"file":"pages/First.md","title":"Other"}));
        assert_eq!(
            t.call("read", json!({"file":"pages/Other.md"}))["body"],
            "# Different title\n"
        );
    }

    #[test]
    fn edits_preserve_yaml_bom_heading_and_detect_external_changes() {
        let t = Temp::new();
        let file = "pages/Note.md";
        let header = "\u{feff}---\r\nicon: 🥑\r\n# metadata\r\ntags:\r\n  - first\r\n---\r\n";
        let body = "# Note\r\ntext\r\n";
        t.0.write_page(file, &format!("{header}{body}"), None)
            .unwrap();
        let read = t.call("read", json!({"file":file}));
        assert_eq!(read["body"], body);
        assert_eq!(read["icon"], "🥑");
        let write = json!({"file":file, "revision":read["revision"], "body":"# Note\nupdated"});
        let saved = t.call("write", write.clone());
        assert_ne!(saved["revision"], read["revision"]);
        assert_eq!(
            t.0.export_page_text(file).unwrap(),
            format!("{header}# Note\nupdated")
        );
        assert!(
            handle(&t.0, "write", &write)
                .unwrap_err()
                .contains("Conflict")
        );
        let changed = t.call("icon", json!({"file":file,"icon":"🎨"}));
        assert_eq!(changed["body"], saved["body"]);
        assert_eq!(changed["icon"], "🎨");
        assert_ne!(changed["revision"], saved["revision"]);
        assert!(
            handle(
                &t.0,
                "icon",
                &json!({"file":file,"icon":"x\ntags: injected"})
            )
            .is_err()
        );
        let clear = t.call("icon", json!({"file":file,"icon":null}));
        assert!(clear["icon"].is_null());
        let raw = t.0.export_page_text(file).unwrap();
        assert_eq!(
            raw,
            format!("{}# Note\nupdated", header.replace("icon: 🥑\r\n", ""))
        );
        let other = raw.replace("first", "other");
        fs::write(t.0.abs(file), &other).unwrap();
        assert!(handle(&t.0, "write", &clear).is_err());
        assert_eq!(t.0.export_page_text(file).unwrap(), other);
        assert_eq!(fs::read_dir(&t.0.pages_dir).unwrap().count(), 1);
    }

    #[test]
    fn header_at_eof_gets_a_separator_only_when_needed() {
        let t = Temp::new();
        let file = "pages/Empty.md";
        let header = "---\r\nstatus: draft\r\n---";
        t.0.write_page(file, header, None).unwrap();
        let mut doc = t.call("read", json!({"file":file}));
        assert_eq!(doc["body"], "");
        t.call("write", doc.clone());
        assert_eq!(t.0.export_page_text(file).unwrap(), header);
        doc["body"] = json!("# Empty");
        assert_eq!(t.call("write", doc)["body"], "# Empty");
        assert_eq!(
            t.0.export_page_text(file).unwrap(),
            format!("{header}\r\n# Empty")
        );
    }

    #[test]
    fn recovery_create_accepts_omitted_parent_and_long_titles() {
        let t = Temp::new();
        let name = format!("Recovered {}", "x".repeat(80));
        let id = t.call("create", json!({"title":name}));
        assert_eq!(id, format!("pages/Recovered {}.md", "x".repeat(70)));
        assert_eq!(t.call("read", json!({"file":id}))["body"], "");
    }

    #[test]
    fn page_lifecycle_matches_vault_ids_and_restores_subtree() {
        let t = Temp::new();
        let parent = t.call("create", json!({"parent":null, "title":"Parent"}));
        assert_eq!(parent, "pages/Parent.md");
        let child = t.call("create", json!({"parent":parent, "title":"Kid"}));
        assert_eq!(child, "pages/Parent/Kid.md");
        let tree = t.call("tree", json!({}));
        assert_eq!(tree, json!(page_metadata(&t.0, t.0.scan())));
        assert!(tree[0]["modified"].as_u64().unwrap() > 0);
        assert_eq!(tree[0]["file"], "pages/Parent/Parent.md");
        assert_eq!(tree[0]["children"][0]["file"], child);
        let renamed = t.call("rename", json!({"file":tree[0]["file"], "title":"Kid"}));
        assert_eq!(renamed, "pages/Kid 2/Kid 2.md");
        let copy = t.call("duplicate", json!({"file":renamed}));
        assert_eq!(copy, "pages/Kid 2 copy/Kid 2 copy.md");
        assert!(t.call("trash", json!({"file":copy})).is_null());
        let list = t.call("trashList", json!({}));
        assert_eq!(list[0]["title"], "Kid 2 copy");
        assert_eq!(list[0]["original_file"], copy);
        assert_eq!(t.call("restore", json!({"id":list[0]["id"]})), copy);
        assert!(t.0.abs("pages/Kid 2 copy/Kid.md").is_file());
        assert_eq!(t.call("trashList", json!({})), json!([]));
    }

    #[test]
    fn import_stages_new_folders_and_never_overwrites_existing_notes() {
        use zip::write::SimpleFileOptions;
        let t=Temp::new();
        let mut export=zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        export.start_file("Pages/Hello.md",SimpleFileOptions::default()).unwrap();
        export.write_all(b"# Hello").unwrap();
        export.start_file("Pages/note.pdf",SimpleFileOptions::default()).unwrap();
        export.write_all(b"Example attachment").unwrap();
        let bytes=export.finish().unwrap().into_inner();
        let mut archive=imports::Archive::default();
        let result=archive.inspect("s",&bytes).unwrap();
        assert_eq!(result[0]["text"],"# Hello");
        assert!(!t.0.abs("pages/Notion").exists());
        let args=json!({"session":"s","name":"Notion","files":[
            {"path":"pages/Notion.md","text":"# Notion"},
            {"path":"pages/Hello.md","text":"---\nnotion_id: abc\n---\n# Hello"},
            {"path":"assets/note.pdf","index":1}]});
        let mut bad=args.clone();
        bad["files"][2]["path"]=json!("assets/../AGENTS.md");
        assert!(archive.commit(&t.0,&bad).is_err());
        assert!(!t.0.abs("pages/Notion").exists() && !t.0.abs("assets/Notion").exists());
        assert_eq!(archive.commit(&t.0,&args).unwrap(),"pages/Notion/Notion.md");
        assert_eq!(fs::read(t.0.abs("assets/Notion/note.pdf")).unwrap(),b"Example attachment");
        assert_eq!(imports::info(&t.0).unwrap()["ids"],json!(["abc"]));
        fs::write(t.0.abs("pages/Notion/Hello.md"),"personal edit").unwrap();
        archive.inspect("s",&bytes).unwrap();
        assert!(archive.commit(&t.0,&args).is_err());
        assert_eq!(fs::read(t.0.abs("pages/Notion/Hello.md")).unwrap(),b"personal edit");
        archive.discard("s");
        assert!(archive.inspect("s",b"not a ZIP").is_err());
    }

    #[test]
    fn editor_created_header_is_not_duplicated_on_followup_saves() {
        let t = Temp::new();
        let file = "pages/Heading.md";
        t.0.write_page(file, "\u{feff}body", None).unwrap();
        let mut doc = t.call("read", json!({"file":file}));
        let header = "---\nicon: 🌱\n---\n";
        doc["body"] = json!(format!("{header}body"));
        let mut next = t.call("write", doc);
        next["body"] = json!(format!("{header}new"));
        next["inlineHeader"] = json!(header);
        t.call("write", next);
        assert_eq!(t.0.export_page_text(file).unwrap(), format!("\u{feff}{header}new"));
    }

    #[test]
    fn tree_metadata_reads_only_the_header_even_with_long_unicode_lines() {
        let t = Temp::new();
        let file = "pages/Header.md";
        let header = "\u{feff}---\r\nicon: 🌱\r\nnotion_position: 5\r\n---\r\n";
        let text = "👋".repeat(20000);
        t.0.write_page(file, &format!("{header}{text}"), None).unwrap();
        assert_eq!(page_header(&t.0, file).as_deref(), Some(header));
        assert_eq!(t.call("tree", json!({}))[0]["icon"], "🌱");
        fs::write(t.0.abs(file), text).unwrap();
        assert!(page_header(&t.0, file).is_none());
        fs::write(t.0.abs(file), "---\nicon: 📘\n---").unwrap();
        assert_eq!(t.call("tree", json!({}))[0]["icon"], "📘");
    }

    #[test]
    fn search_uses_the_same_frontmatter_as_the_editor() {
        let t = Temp::new();
        let file = "pages/Example.md";
        let raw = "\u{feff}---\r\ntags:\r\n  - private-label\r\nicon: 🌱\r\n---\r\nBody phrase";
        t.0.write_page(file, raw, None).unwrap();
        assert!(crate::search::search(&t.0, "private-label").is_empty());
        let results = crate::search::search(&t.0, "phrase");
        assert_eq!(results[0]["icon"], "🌱");
        assert_eq!(results[0]["snippet"], "Body phrase");
    }

    #[test]
    fn group_move_skips_existing_siblings_and_checks_every_id_first() {
        let t = Temp::new();
        let mut moves = MoveHistory::default();
        let parent = "pages/Box/Box.md";
        let sibling = "pages/Box/Sub/A.md";
        let other = "pages/A.md";
        for id in [parent, sibling, other] {
            t.0.write_page(id, id, None).unwrap();
        }
        let bad = json!({"parent":parent,"files":[other,"pages/Missing.md"]});
        assert!(moves.perform(&t.0, &bad, false).is_err());
        let args = json!({"parent":parent,"files":[other,sibling,other]});
        let moved = moves.perform(&t.0, &args, false).unwrap();
        assert_eq!(moved, json!({"pages/A.md":"pages/Box/A.md"}));
        moves.perform(&t.0, &Value::Null, true).unwrap();
        for file in [other, sibling] {
            assert_eq!(t.0.export_page_text(file).unwrap(), file);
        }
    }

    #[test]
    fn group_drag_undo_restores_promotions_collisions_and_keeps_new_edits() {
        let t = Temp::new();
        let mut moves = MoveHistory::default();
        for f in ["pages/Box.md","pages/A/A.md","pages/A/X.md","pages/B/X.md"] {
            t.0.write_page(f, "text", None).unwrap();
        }
        let args = json!({"files":["pages/A/A.md","pages/A/X.md","pages/B/X.md"],"parent":"pages/Box.md"});
        let result = moves.perform(&t.0,&args,false).unwrap();
        assert_eq!(result["pages/A/X.md"],"pages/Box/A/X.md");
        assert_eq!(result["pages/B/X.md"],"pages/Box/X.md");
        fs::write(t.0.abs("pages/Box/X.md"), "edited").unwrap();
        fs::write(t.0.abs("pages/Box.md"), "occupied").unwrap();
        assert!(moves.perform(&t.0,&Value::Null,true).is_err());
        assert!(t.0.abs("pages/Box/A/X.md").exists() && t.0.abs("pages/Box/X.md").exists());
        fs::remove_file(t.0.abs("pages/Box.md")).unwrap();
        let inverse = moves.perform(&t.0,&Value::Null,true).unwrap();
        assert_eq!(inverse["pages/Box/Box.md"],"pages/Box.md");
        assert!(!t.0.abs("pages/Box").exists());
        assert_eq!(fs::read_to_string(t.0.abs("pages/B/X.md")).unwrap(),"edited");
        let invalid = json!({"files":["pages/A/A.md","pages/B/X.md"],"parent":"pages/A/X.md"});
        assert!(moves.perform(&t.0,&invalid,false).is_err());
    }

    #[test]
    fn move_promotes_destination_and_returns_entire_tree_to_root() {
        let t = Temp::new();
        let parent = "pages/Учёба.md";
        let folder = "pages/Notes/Notes.md";
        let branch = "pages/Notes/Sub/Sub.md";
        let leaf = "pages/Notes/Sub/Day.md";
        let raw = "\u{feff}---\r\nicon: 🥑\r\n---\r\n# Notes\r\n[Visit](../Учёба.md)";
        for (id, body) in [
            (parent, "parent"),
            (folder, raw),
            (branch, "sub"),
            (leaf, "day"),
        ] {
            t.0.write_page(id, body, None).unwrap();
        }
        let moved = t.call("move", json!({"file":folder,"parent":parent}));
        assert_eq!(
            moved,
            json!({
                "pages/Учёба.md":"pages/Учёба/Учёба.md",
                "pages/Notes/Notes.md":"pages/Учёба/Notes/Notes.md",
                "pages/Notes/Sub/Sub.md":"pages/Учёба/Notes/Sub/Sub.md",
                "pages/Notes/Sub/Day.md":"pages/Учёба/Notes/Sub/Day.md"
            })
        );
        assert!(!t.0.abs("pages/Notes").exists());
        assert!(!t.0.abs(parent).exists());
        let tree = t.call("tree", json!({}));
        assert_eq!(
            tree[0]["children"][0]["children"][0]["children"][0]["file"],
            moved[leaf]
        );
        assert_eq!(
            t.0.export_page_text(moved[folder].as_str().unwrap())
                .unwrap(),
            raw
        );
        assert_eq!(
            t.call(
                "followMoved",
                json!({"file":moved[folder],"href":"../Учёба.md","paths":moved})
            ),
            moved[parent]
        );
        assert_eq!(
            t.call(
                "followMoved",
                json!({"file":moved[parent],"href":"pages/Notes/Sub/Day.md","paths":moved})
            ),
            moved[leaf]
        );
        let back = t.call("move", json!({"file":moved[folder],"parent":null}));
        assert_eq!(back["pages/Учёба/Notes/Sub/Day.md"], leaf);
        assert_eq!(t.0.export_page_text(leaf).unwrap(), "day");
        assert_eq!(t.0.export_page_text(folder).unwrap(), raw);
        assert_eq!(
            t.0.export_page_text("pages/Учёба/Учёба.md").unwrap(),
            "parent"
        );
    }

    #[test]
    fn move_reserves_folder_leaf_and_own_page_names_without_overwriting() {
        let t = Temp::new();
        let parent = "pages/Box/Box.md";
        let file = "pages/X/X.md";
        for (id, text) in [
            (parent, "box"),
            (file, "source"),
            ("pages/X/X 2.md", "own child"),
            ("pages/Box/X.md", "existing"),
            ("pages/Box/X 3/X 3.md", "existing tree"),
            ("pages/Box/Box 2.md", "same title"),
            ("pages/Box 2.md", "root"),
        ] {
            t.0.write_page(id, text, None).unwrap();
        }
        let moved = t.call("move", json!({"file":file,"parent":parent}));
        assert_eq!(moved[file], "pages/Box/X 4/X 4.md");
        assert_eq!(moved["pages/X/X 2.md"], "pages/Box/X 4/X 2.md");
        assert_eq!(
            t.0.export_page_text("pages/Box/X 4/X 2.md").unwrap(),
            "own child"
        );
        assert_eq!(
            t.0.export_page_text("pages/Box/X 4/X 4.md").unwrap(),
            "source"
        );
        assert_eq!(t.0.export_page_text("pages/Box/X.md").unwrap(), "existing");
        assert_eq!(
            t.0.export_page_text("pages/Box/X 3/X 3.md").unwrap(),
            "existing tree"
        );
        let leaf = t.call("move", json!({"file":"pages/Box/Box 2.md","parent":null}));
        assert_eq!(leaf["pages/Box/Box 2.md"], "pages/Box 2 2.md");
        assert_eq!(t.0.export_page_text("pages/Box 2.md").unwrap(), "root");
    }

    #[test]
    fn move_rejects_cycles_and_invalid_ids_before_modifying_the_tree() {
        let t = Temp::new();
        let parent = "pages/Box/Box.md";
        let child = "pages/Box/Deep/Child.md";
        t.0.write_page(parent, "parent", None).unwrap();
        t.0.write_page(child, "child", None).unwrap();
        for (file, dest) in [
            (parent, parent),
            (parent, child),
            (child, "pages/../Box.md"),
            (child, "pages/Missing.md"),
            ("pages/Box/box.md", child),
            ("../secret.md", child),
        ] {
            assert!(handle(&t.0, "move", &json!({"file":file,"parent":dest})).is_err());
        }
        assert_eq!(
            t.call("move", json!({"file":child,"parent":parent})),
            json!({})
        );
        assert_eq!(
            t.call("move", json!({"file":parent,"parent":null})),
            json!({})
        );
        assert!(!t.0.abs("pages/Box/Deep/Child").exists());
        assert_eq!(t.0.export_page_text(child).unwrap(), "child");
        let failed: Result<(), String> = with_page_dir(&t.0, Some(child), |_| Err("failed".into()));
        assert!(failed.is_err());
        assert_eq!(t.0.export_page_text(child).unwrap(), "child");
        assert!(!t.0.abs("pages/Box/Deep/Child").exists());
    }

    #[test]
    fn attachments_are_relative_encoded_and_never_overwritten() {
        let t = Temp::new();
        let file = "pages/Box/Note.md";
        t.0.write_page(file, "", None).unwrap();
        let mut args = json!({"file":file,"name":"x #(%).PNG","data":"AQID"});
        let url = t.call("upload", args.clone());
        assert_eq!(url, "../../assets/x%20%23%28%25%29.PNG");
        args["data"] = json!("BAUG");
        let next = t.call("upload", args);
        assert_ne!(url, next);
        assert_eq!(
            t.call("asset", json!({"file":file,"url":url})),
            "data:image/png;base64,AQID"
        );
        assert_eq!(
            t.call("asset", json!({"file":file,"url":next})),
            "data:image/png;base64,BAUG"
        );
        for url in [
            "../../../assets/x.png",
            "../../assets/%2e%2e/secret.png",
            "assets/a%2fb.png",
            "file:///x.png",
            "../../pages/Box/Note.md",
            "assets/x.png:stream",
        ] {
            assert!(handle(&t.0, "asset", &json!({"file":file,"url":url})).is_err());
        }
    }

    #[test]
    fn reject_invalid_paths_and_device_names() {
        let t = Temp::new();
        let file = t.0.create_page(None, "Page").unwrap();
        for name in [
            "..",
            "../escape",
            "C:\\escape",
            "x/y",
            "file:ads",
            "NUL",
            "com1.png",
            ".hidden",
        ] {
            assert!(handle(&t.0, "create", &json!({"parent":null,"title":name})).is_err());
            assert!(handle(&t.0, "rename", &json!({"file":file,"title":name})).is_err());
            assert!(
                handle(
                    &t.0,
                    "upload",
                    &json!({"file":file,"name":name,"data":"AQID"})
                )
                .is_err()
            );
        }
        for invalid in [
            "pages/../pages/Page.md",
            "pages\\Page.md",
            "pages//Page.md",
            "/pages/Page.md",
            "pages/Page.md:Page.md",
        ] {
            assert!(handle(&t.0, "read", &json!({"file":invalid})).is_err());
        }
        assert!(handle(&t.0, "restore", &json!({"id":"../ui.json"})).is_err());
        assert!(t.0.abs(&file).is_file());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn linked_directories_are_skipped_and_cannot_receive_writes() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as symlink_dir;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir;
        let t = Temp::new();
        let outside = Temp::new();
        outside.0.create_page(None, "Secret").unwrap();
        let file = t.0.create_page(None, "Box").unwrap();
        if let Err(e) = symlink_dir(&outside.0.pages_dir, t.0.abs("pages/Box")) {
            #[cfg(windows)]
            if e.raw_os_error() == Some(1314) {
                return;
            } // symlink privilege unavailable
            panic!("{e}");
        }
        let tree = t.call("tree", json!({}));
        assert_eq!(tree.as_array().unwrap().len(), 1);
        assert_eq!(tree[0]["file"], file);
        assert!(handle(&t.0, "read", &json!({"file":"pages/Box/Secret.md"})).is_err());
        assert!(handle(&t.0, "create", &json!({"parent":file,"title":"Bad"})).is_err());
        let other = t.0.create_page(None, "Other").unwrap();
        for dest in [file.as_str(), "pages/Box/Secret.md"] {
            assert!(handle(&t.0, "move", &json!({"file":other,"parent":dest})).is_err());
        }
        assert!(t.0.abs(&other).is_file());
        assert!(!outside.0.abs("pages/Other.md").exists());
        assert!(!outside.0.abs("pages/Bad.md").exists());
        symlink_dir(&outside.0.pages_dir, t.0.assets_dir.join("link")).unwrap();
        fs::write(outside.0.pages_dir.join("x.png"), "outside").unwrap();
        assert!(
            handle(
                &t.0,
                "asset",
                &json!({"file":file,"url":"../assets/link/x.png"})
            )
            .is_err()
        );
    }
}
