//! Local vault: pages are plain `.md` files under `<vault>/pages`, attachments under `<vault>/assets`.
//!
//! Page layout rules:
//! - A leaf page `Foo` is `pages/Foo.md`.
//! - A page with subpages `Foo` is `pages/Foo/Foo.md`; its subpages are the other entries of `pages/Foo/`.
//! - The page title is the file stem; an optional emoji icon lives in YAML frontmatter (`icon: 🧢`).
//! - Hidden entries (leading `.`) are ignored.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const DEFAULT_ICON: &str = "📄";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PageNode {
    /// Title shown in the sidebar (file stem).
    pub title: String,
    /// Optional emoji icon from frontmatter.
    pub icon: Option<String>,
    /// Path relative to the vault root using forward slashes, e.g. `pages/Uni/Uni.md`.
    pub file: String,
    pub children: Vec<PageNode>,
}

#[derive(Clone, Debug)]
pub struct PageContent {
    pub icon: Option<String>,
    pub body: String,
}

/// One visible row of the flattened tree for the sidebar.
#[derive(Clone, Debug)]
pub struct FlatRow {
    pub title: String,
    pub icon: String,
    pub file: String,
    pub depth: usize,
    pub has_children: bool,
    pub expanded: bool,
    pub selected: bool,
}

pub struct Vault {
    pub root: PathBuf,
    pub pages_dir: PathBuf,
    pub assets_dir: PathBuf,
    pub meta_dir: PathBuf,
}

impl Vault {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        let pages_dir = root.join("pages");
        let assets_dir = root.join("assets");
        let meta_dir = root.join(".meowtion");
        let _ = fs::create_dir_all(&pages_dir);
        let _ = fs::create_dir_all(&assets_dir);
        let _ = fs::create_dir_all(&meta_dir);
        Self { root, pages_dir, assets_dir, meta_dir }
    }

    /// Absolute path for a vault-relative file.
    pub fn abs(&self, rel: &str) -> PathBuf {
        self.root.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR))
    }

    /// Scan the page tree.
    pub fn scan(&self) -> Vec<PageNode> {
        scan_dir(&self.root, &self.pages_dir, &self.pages_dir)
    }

    /// Flatten the tree for rendering, honouring the expanded set.
    pub fn flatten(&self, expanded: &HashSet<String>, selected: Option<&str>) -> Vec<FlatRow> {
        let nodes = self.scan();
        let mut rows = Vec::new();
        flatten_into(&nodes, expanded, selected, 0, &mut rows);
        rows
    }

    /// Read a page's body (frontmatter stripped) and icon.
    pub fn read_page(&self, file: &str) -> Result<PageContent, String> {
        let raw = fs::read_to_string(self.abs(file)).map_err(|e| format!("Read {file}: {e}"))?;
        let (icon, body) = split_frontmatter(&raw);
        Ok(PageContent { icon: icon.map(|s| s.to_owned()), body: body.to_owned() })
    }

    /// Write a page body, preserving the original frontmatter verbatim (icon, tags, status, …).
    pub fn write_body(&self, file: &str, body: &str) -> Result<(), String> {
        let path = self.abs(file);
        if let Ok(existing) = fs::read_to_string(&path) {
            if let Some(block_len) = frontmatter_span(&existing) {
                let mut out = String::with_capacity(block_len + 1 + body.len());
                out.push_str(&existing[..block_len]);
                out.push('\n');
                out.push_str(body);
                if existing == out {
                    return Ok(());
                }
                return fs::write(&path, out).map_err(|e| format!("Write {file}: {e}"));
            }
            if existing == body {
                return Ok(());
            }
        }
        fs::write(&path, body).map_err(|e| format!("Write {file}: {e}"))
    }

    /// Write a page body and icon (None = no frontmatter).
    pub fn write_page(&self, file: &str, body: &str, icon: Option<&str>) -> Result<(), String> {
        let path = self.abs(file);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
        let mut out = String::new();
        if let Some(icon) = icon.filter(|s| !s.trim().is_empty()) {
            out.push_str("---\nicon: ");
            out.push_str(icon.trim());
            out.push_str("\n---\n");
        }
        out.push_str(body);
        fs::write(&path, out).map_err(|e| format!("Write {file}: {e}"))
    }

    /// Create a new page under `parent` (None = root). Returns the new file path (vault-relative).
    pub fn create_page(&self, parent: Option<&str>, title: &str) -> Result<String, String> {
        match parent {
            None => {
                let (name, file) = unique_leaf(&self.pages_dir, &self.root, title);
                let _ = name;
                self.write_page(&file, "", None)?;
                Ok(file)
            }
            Some(parent_file) => {
                let parent_abs = self.abs(parent_file);
                if !parent_abs.is_file() {
                    return Err(format!("Parent page not found: {parent_file}"));
                }
                // Leaf page `pages/X.md` becomes a folder page `pages/X/X.md` when it gets a subpage.
                let parent_dir = parent_abs.parent().unwrap().to_path_buf();
                let stem = parent_abs.file_stem().and_then(|s| s.to_str()).unwrap_or("Page").to_string();
                let dir_name = parent_dir.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
                let parent_dir = if dir_name != stem {
                    let folder = parent_dir.join(&stem);
                    fs::create_dir_all(&folder).map_err(|e| format!("mkdir: {e}"))?;
                    let moved = folder.join(format!("{stem}.md"));
                    fs::rename(&parent_abs, &moved).map_err(|e| format!("promote page: {e}"))?;
                    folder
                } else {
                    parent_dir
                };
                let (name, rel) = unique_child(&parent_dir, &self.root, title);
                let _ = name;
                self.write_page(&rel, "", None)?;
                Ok(rel)
            }
        }
    }

    /// Copy a file into `assets/` and return its vault-relative path.
    pub fn add_asset(&self, src: &Path) -> Result<String, String> {
        let file_name = src.file_name().and_then(|s| s.to_str()).unwrap_or("file");
        let safe = sanitize(file_name);
        let mut candidate = self.assets_dir.join(&safe);
        let mut n = 2;
        while candidate.exists() {
            let stem = Path::new(&safe).file_stem().and_then(|s| s.to_str()).unwrap_or("file").to_string();
            let ext = Path::new(&safe).extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
            candidate = self.assets_dir.join(format!("{stem} {n}{ext}"));
            n += 1;
        }
        fs::copy(src, &candidate).map_err(|e| format!("copy asset: {e}"))?;
        Ok(format!("assets/{}", candidate.file_name().unwrap().to_string_lossy()))
    }

    /// Rename a page. A leaf `pages/Old.md` becomes `pages/New.md`; a folder page
    /// `pages/Old/Old.md` becomes `pages/New/New.md` (children keep their names). Returns the new
    /// vault-relative file path.
    pub fn rename_page(&self, file: &str, new_title: &str) -> Result<String, String> {
        let abs = self.abs(file);
        if !abs.is_file() {
            return Err(format!("Page not found: {file}"));
        }
        let parent_dir = abs.parent().unwrap().to_path_buf();
        let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("Page").to_string();
        let dir_name = parent_dir.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let base = sanitize(new_title);
        let is_folder_page = dir_name == stem && parent_dir != self.pages_dir;
        if is_folder_page {
            if base == dir_name {
                return Ok(file.to_string());
            }
            let parent = parent_dir.parent().unwrap().to_path_buf();
            let new_folder_name = unique_name(&base, |cand| {
                // Never rename the page file onto an existing subpage: moving the folder must not
                // let the self-file replace a child with the same name.
                let folder = parent.join(cand);
                let own = parent_dir.join(format!("{cand}.md"));
                (folder.exists() && !same_entry(&parent_dir, &folder)) || (own.exists() && !same_entry(&abs, &own))
            });
            let new_folder = parent.join(&new_folder_name);
            fs::rename(&parent_dir, &new_folder).map_err(|e| format!("rename folder: {e}"))?;
            let old_self = new_folder.join(format!("{stem}.md"));
            let new_self = new_folder.join(format!("{new_folder_name}.md"));
            if old_self != new_self && let Err(error) = fs::rename(&old_self, &new_self) {
                fs::rename(&new_folder, &parent_dir).map_err(|rollback| {
                    format!("rename page file: {error}; folder remains at {}: {rollback}", new_folder.display())
                })?;
                return Err(format!("rename page file: {error}"));
            }
            Ok(rel_path(&self.root, &new_self))
        } else {
            if base == stem {
                return Ok(file.to_string());
            }
            let new_name = unique_name(&base, |cand| {
                let md = parent_dir.join(format!("{cand}.md"));
                let folder = parent_dir.join(cand);
                (md.exists() && !same_entry(&abs, &md)) || folder.exists()
            });
            let new_abs = parent_dir.join(format!("{new_name}.md"));
            fs::rename(&abs, &new_abs).map_err(|e| format!("rename: {e}"))?;
            Ok(rel_path(&self.root, &new_abs))
        }
    }

    /// Move a page (including its subtree) into the vault trash with restore metadata.
    pub fn trash_page(&self, file: &str) -> Result<(), String> {
        self.move_to_trash(file)
    }

    /// Title for a page file.
    pub fn title_of(file: &str) -> String {
        Path::new(file).file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled").to_string()
    }
}

fn flatten_into(nodes: &[PageNode], expanded: &HashSet<String>, selected: Option<&str>, depth: usize, out: &mut Vec<FlatRow>) {
    for node in nodes {
        let has_children = !node.children.is_empty();
        let is_expanded = expanded.contains(&node.file) || !has_children;
        out.push(FlatRow {
            title: node.title.clone(),
            icon: node.icon.clone().unwrap_or_else(|| DEFAULT_ICON.to_string()),
            file: node.file.clone(),
            depth,
            has_children,
            expanded: is_expanded,
            selected: selected == Some(node.file.as_str()),
        });
        if has_children && is_expanded {
            flatten_into(&node.children, expanded, selected, depth + 1, out);
        }
    }
}

fn scan_dir(root: &Path, dir: &Path, _pages_root: &Path) -> Vec<PageNode> {
    let mut nodes = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return nodes };
    let dir_name = dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let self_file = dir.join(format!("{dir_name}.md"));
    let is_folder_page = dir != root.join("pages") && self_file.is_file();

    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|e| e.path())).collect();
    entries.sort_by(|a, b| a.file_name().unwrap_or_default().to_string_lossy().to_lowercase().cmp(&b.file_name().unwrap_or_default().to_string_lossy().to_lowercase()));

    for path in entries {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        if name.starts_with('.') {
            continue;
        }
        if path.is_file() {
            if name.ends_with(".md") {
                // Inside a folder page, the `<dir>.md` self file is not a child.
                if is_folder_page && name == format!("{dir_name}.md") {
                    continue;
                }
                let title = path.file_stem().and_then(|s| s.to_str()).unwrap_or(&name).to_string();
                let icon = read_icon(&path);
                nodes.push(PageNode { title, icon, file: rel_path(root, &path), children: Vec::new() });
            }
        } else if path.is_dir() {
            let child_dir_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let self_md = path.join(format!("{child_dir_name}.md"));
            if self_md.is_file() {
                let children = scan_dir(root, &path, _pages_root);
                let icon = read_icon(&self_md);
                nodes.push(PageNode { title: child_dir_name, icon, file: rel_path(root, &self_md), children });
            } else {
                // A plain folder without its own page: promote its pages to this level.
                let promoted = scan_dir(root, &path, _pages_root);
                nodes.extend(promoted);
            }
        }
    }
    nodes
}

fn read_icon(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    split_frontmatter(&raw).0.map(|s| s.to_owned())
}

fn rel_path(root: &Path, path: &Path) -> String {
    match path.strip_prefix(root) {
        Ok(p) => p.to_string_lossy().replace('\\', "/"),
        Err(_) => path.to_string_lossy().replace('\\', "/"),
    }
}

/// Byte length of a leading frontmatter block (`---\n…\n---`), excluding the newline that follows
/// the closing delimiter. Returns None when the file has no plausible frontmatter.
fn frontmatter_span(raw: &str) -> Option<usize> {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let rest_start = if raw.starts_with("---\r\n") {
        5
    } else if raw.starts_with("---\n") {
        4
    } else {
        return None;
    };
    let rest = &raw[rest_start..];
    let end = rest.find("\n---")?;
    let head = &rest[..end];
    let plausible = head.lines().all(|l| l.trim().is_empty() || l.contains(':'));
    if !plausible {
        return None;
    }
    let tail = &rest[end + 4..];
    if !(tail.is_empty() || tail.starts_with('\n') || tail.starts_with("\r\n")) {
        return None;
    }
    Some(rest_start + end + 4)
}

/// Split optional YAML-ish frontmatter (`---\nkey: value\n---\n`) from the body. Returns (icon, body).
pub fn split_frontmatter(raw: &str) -> (Option<&str>, &str) {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if let Some(rest) = raw.strip_prefix("---\n").or_else(|| raw.strip_prefix("---\r\n")) {
        if let Some(end) = rest.find("\n---") {
            let (head, tail) = rest.split_at(end);
            let after = &tail[4..]; // skip "\n---"
            let after = after.strip_prefix("\r\n").or_else(|| after.strip_prefix('\n')).unwrap_or(after);
            let mut icon = None;
            for line in head.lines() {
                let line = line.trim();
                if let Some(v) = line.strip_prefix("icon:") {
                    let v = v.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        icon = Some(v);
                    }
                }
            }
            // Only treat it as frontmatter when the header looks like simple `key: value` lines.
            let plausible = head.lines().all(|l| l.trim().is_empty() || l.contains(':'));
            if plausible {
                return (icon, after);
            }
        }
    }
    (None, raw)
}

// A case-only rename on Windows resolves to the existing entry. Do not treat
// names that merely compare equal on a case-sensitive volume as identical.
pub(crate) fn same_entry(a: &Path, b: &Path) -> bool {
    fs::symlink_metadata(b).is_ok_and(|meta| !is_link(&meta))
        && matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
}

fn sanitize(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    let trimmed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = trimmed.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    let trimmed = if trimmed.is_empty() { "Untitled".to_string() } else { trimmed };
    trimmed.chars().take(80).collect()
}

fn unique_name(base: &str, exists: impl Fn(&str) -> bool) -> String {
    if !exists(base) {
        return base.to_string();
    }
    for n in 2..10000 {
        let candidate = format!("{base} {n}");
        if !exists(&candidate) {
            return candidate;
        }
    }
    format!("{base} {}", std::process::id())
}

/// Unique leaf page name at the pages root. Returns (name, rel file path).
fn unique_leaf(pages_dir: &Path, root: &Path, title: &str) -> (String, String) {
    let base = sanitize(title);
    let name = unique_name(&base, |candidate| {
        let md = pages_dir.join(format!("{candidate}.md"));
        let folder_self = pages_dir.join(candidate).join(format!("{candidate}.md"));
        md.exists() || folder_self.exists()
    });
    let rel = rel_path(root, &pages_dir.join(format!("{name}.md")));
    (name, rel)
}

/// Unique child page name inside a page folder. Returns (name, rel file path).
fn unique_child(dir: &Path, root: &Path, title: &str) -> (String, String) {
    let base = sanitize(title);
    let name = unique_name(&base, |candidate| {
        let md = dir.join(format!("{candidate}.md"));
        let folder = dir.join(candidate);
        md.exists() || folder.exists()
    });
    let rel = rel_path(root, &dir.join(format!("{name}.md")));
    (name, rel)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(tag: &str) -> Vault {
        let dir = std::env::temp_dir().join(format!("notionify-vault-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Vault::new(dir)
    }

    #[test]
    fn frontmatter_round_trip() {
        let raw = "---\nicon: 🧢\n---\n# Hello\nbody";
        let (icon, body) = split_frontmatter(raw);
        assert_eq!(icon, Some("🧢"));
        assert_eq!(body, "# Hello\nbody");
        let (icon, body) = split_frontmatter("no frontmatter\n---\nstill body");
        assert_eq!(icon, None);
        assert!(body.starts_with("no frontmatter"));
    }

    #[test]
    fn create_leaf_and_subpage() {
        let v = temp_vault("sub");
        let a = v.create_page(None, "Alpha").unwrap();
        assert_eq!(a, "pages/Alpha.md");
        v.write_body(&a, "hello").unwrap();
        let b = v.create_page(Some(&a), "Beta").unwrap();
        assert_eq!(b, "pages/Alpha/Beta.md");
        assert!(v.abs("pages/Alpha/Alpha.md").is_file());
        let trees = v.scan();
        assert_eq!(trees.len(), 1);
        assert_eq!(trees[0].title, "Alpha");
        assert_eq!(trees[0].children.len(), 1);
        assert_eq!(trees[0].children[0].title, "Beta");
        assert_eq!(v.read_page(&b).unwrap().body, "");
        assert!(v.abs("pages/Alpha/Alpha.md").is_file());
        let _ = fs::remove_dir_all(&v.root);
    }

    #[test]
    fn rename_leaf_and_folder_page() {
        let v = temp_vault("rename");
        let leaf = v.create_page(None, "Old").unwrap();
        v.write_body(&leaf, "leaf body").unwrap();
        let renamed = v.rename_page(&leaf, "New Name").unwrap();
        assert_eq!(renamed, "pages/New Name.md");
        assert!(v.abs(&renamed).is_file());
        assert!(!v.abs(&leaf).is_file());
        assert_eq!(v.rename_page(&renamed, "New Name").unwrap(), "pages/New Name.md");

        let parent = v.create_page(None, "Parent").unwrap();
        let child = v.create_page(Some(&parent), "Kid").unwrap();
        assert_eq!(child, "pages/Parent/Kid.md");
        let folder_file = "pages/Parent/Parent.md";
        let new_parent = v.rename_page(folder_file, "Boss").unwrap();
        assert_eq!(new_parent, "pages/Boss/Boss.md");
        assert!(v.abs("pages/Boss/Kid.md").is_file());
        assert!(v.abs(&new_parent).is_file());
        let _ = fs::remove_dir_all(&v.root);
    }

    #[test]
    fn write_body_preserves_other_frontmatter_keys() {
        let v = temp_vault("fm");
        let file = v.create_page(None, "Meta").unwrap();
        let original = "---\nicon: 🧢\ntags: [review, pending]\nstatus: draft\n---\nBody text\n";
        fs::write(v.abs(&file), original).unwrap();
        let c = v.read_page(&file).unwrap();
        assert_eq!(c.icon.as_deref(), Some("🧢"));
        assert_eq!(c.body, "Body text\n");
        // Unchanged body -> byte-identical file.
        v.write_body(&file, "Body text\n").unwrap();
        assert_eq!(fs::read_to_string(v.abs(&file)).unwrap(), original);
        // Changed body -> frontmatter kept verbatim.
        v.write_body(&file, "New body\n").unwrap();
        assert_eq!(
            fs::read_to_string(v.abs(&file)).unwrap(),
            "---\nicon: 🧢\ntags: [review, pending]\nstatus: draft\n---\nNew body\n"
        );
        let _ = fs::remove_dir_all(&v.root);
    }

    #[test]
    fn duplicate_names_get_suffix() {
        let v = temp_vault("dup");
        assert_eq!(v.create_page(None, "Notes").unwrap(), "pages/Notes.md");
        assert_eq!(v.create_page(None, "Notes").unwrap(), "pages/Notes 2.md");
        let _ = fs::remove_dir_all(&v.root);
    }
}

// ---- Vault extensions: append this section and replace the original trash_page body. ----

use std::io::{self, Write};
use std::time::{SystemTime, UNIX_EPOCH};

const RECENT_LIMIT: usize = 12;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UiState {
    pub favorites: Vec<String>,
    /// Most recently visited page first.
    pub recents: Vec<String>,
}

impl UiState {
    pub fn load(vault: &Vault) -> Self {
        let path = vault.meta_dir.join("ui.json");
        let mut state: Self = real_dir(&vault.meta_dir, false).ok()
            .and_then(|_| regular_file(&path).ok())
            .and_then(|_| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        state.prune(vault);
        state
    }

    pub fn save(&self, vault: &Vault) -> Result<(), String> {
        real_dir(&vault.meta_dir, true)?;
        let mut state = self.clone();
        state.prune(vault);
        let bytes = serde_json::to_vec_pretty(&state).map_err(|e| format!("Encode ui.json: {e}"))?;
        let tmp = vault.meta_dir.join(format!(".ui-{}.tmp", unique_id()));
        write_new(&tmp, &bytes).map_err(|e| format!("Write ui.json: {e}"))?;
        fs::rename(&tmp, vault.meta_dir.join("ui.json")).map_err(|e| {
            let _ = fs::remove_file(tmp);
            format!("Replace ui.json: {e}")
        })
    }

    pub fn is_favorite(&self, file: &str) -> bool {
        self.favorites.iter().any(|f| f == file)
    }

    /// Returns the new starred state.
    pub fn toggle_favorite(&mut self, file: &str) -> bool {
        if self.is_favorite(file) {
            self.favorites.retain(|f| f != file);
            false
        } else if valid_page_id(file) {
            self.favorites.push(file.to_owned());
            true
        } else {
            false
        }
    }

    pub fn push_recent(&mut self, file: &str) {
        if valid_page_id(file) {
            self.recents.retain(|f| f != file);
            self.recents.insert(0, file.to_owned());
            self.recents.truncate(RECENT_LIMIT);
        }
    }

    pub fn prune(&mut self, vault: &Vault) {
        for list in [&mut self.favorites, &mut self.recents] {
            let mut seen = HashSet::new();
            list.retain(|f| seen.insert(f.clone()) && vault.checked_page(f).is_ok());
        }
        self.recents.truncate(RECENT_LIMIT);
    }

    /// Call after rename or leaf promotion, before pruning or saving.
    pub fn remap_paths(&mut self, old: &str, new: &str) {
        for list in [&mut self.favorites, &mut self.recents] {
            let mut seen = HashSet::new();
            list.retain_mut(|f| {
                remap_page_id(f, old, new);
                seen.insert(f.clone())
            });
        }
    }
}

/// Also usable for tabs and expanded rows. Only an old folder page owns descendants.
pub fn remap_page_id(file: &mut String, old: &str, new: &str) {
    if file == old {
        *file = new.to_owned();
    } else if let (Some(from), Some(to)) = (folder_page_dir(old), folder_page_dir(new)) {
        if file.strip_prefix(from).is_some_and(|rest| rest.starts_with('/')) {
            file.replace_range(..from.len(), to);
        }
    }
}

fn folder_page_dir(file: &str) -> Option<&str> {
    let (dir, name) = file.rsplit_once('/')?;
    let (_, parent) = dir.rsplit_once('/')?;
    (name.strip_suffix(".md")? == parent).then_some(dir)
}

fn valid_component(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('.') && !s.ends_with(['.', ' '])
        && !s.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !s.chars().any(char::is_control)
}

fn valid_page_id(file: &str) -> bool {
    file.starts_with("pages/") && file.ends_with(".md") && file.split('/').all(valid_component)
}

fn epoch_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn unique_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{nanos}-{}-{}", std::process::id(), SEQUENCE.fetch_add(1, Ordering::Relaxed))
}

fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut out = fs::File::create_new(path)?;
    let result = out.write_all(data).and_then(|_| out.sync_all());
    drop(out);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

// Do not follow symlinks or Windows junctions while acting on persisted IDs or copying trees.
fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 { return true; } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    meta.file_type().is_symlink()
}

fn real_dir(path: &Path, create: bool) -> Result<(), String> {
    if create {
        if let Err(e) = fs::create_dir(path) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(format!("mkdir {}: {e}", path.display()));
            }
        }
    }
    let meta = fs::symlink_metadata(path).map_err(|e| format!("Directory {}: {e}", path.display()))?;
    if meta.is_dir() && !is_link(&meta) { Ok(()) } else { Err(format!("Invalid directory: {}", path.display())) }
}

fn regular_file(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("File {}: {e}", path.display()))?;
    if meta.is_file() && !is_link(&meta) { Ok(meta) } else { Err(format!("Invalid file: {}", path.display())) }
}

impl Vault {
    fn page_parent_dir(&self, file: &str, create: bool) -> Result<PathBuf, String> {
        if !valid_page_id(file) { return Err(format!("Invalid page: {file}")); }
        let mut dir = self.root.clone();
        let (parent, _) = file.rsplit_once('/').unwrap();
        for component in parent.split('/') {
            dir.push(component);
            real_dir(&dir, create)?;
        }
        Ok(dir)
    }

    pub(crate) fn checked_page(&self, file: &str) -> Result<PathBuf, String> {
        self.page_parent_dir(file, false)?;
        let path = self.abs(file);
        regular_file(&path)?;
        Ok(path)
    }

    /// Includes the exact frontmatter, BOM and line endings, suitable for export.
    pub fn export_page_text(&self, file: &str) -> Result<String, String> {
        fs::read_to_string(self.checked_page(file)?).map_err(|e| format!("Read {file}: {e}"))
    }

    /// Update the simple `icon:` field only. Preserve tags, BOM, newlines and unsplit body.
    /// Flush the editor before calling; write_page would replace the entire header.
    pub fn set_page_icon(&self, file: &str, icon: Option<&str>) -> Result<(), String> {
        let icon = icon.map(str::trim).filter(|s| !s.is_empty());
        if icon.is_some_and(|s| s.chars().any(char::is_control)) {
            return Err("A page icon must fit on one line".into());
        }
        let raw = self.export_page_text(file)?;
        let source = raw.trim_start_matches('\u{feff}');
        let mut out = raw[..raw.len() - source.len()].to_owned();
        let nl = if source.lines().next().is_some_and(|line| source[line.len()..].starts_with("\r\n")) {
            "\r\n"
        } else {
            "\n"
        };
        let mut header = String::new();
        let mut body = source;
        if let Some(end) = frontmatter_span(source) {
            for line in source[3 + nl.len()..end - 3].split_inclusive('\n') {
                if !line.trim_start().starts_with("icon:") { header.push_str(line); }
            }
            let tail = &source[end..];
            body = tail.strip_prefix("\r\n").or_else(|| tail.strip_prefix('\n')).unwrap_or(tail);
        } else if source.starts_with("---\n") || source.starts_with("---\r\n") {
            return Err("Cannot safely edit this page's frontmatter".into());
        } else if icon.is_none() {
            return Ok(());
        }
        if let Some(value) = icon {
            header.push_str(&format!("icon: {value}{nl}"));
        }
        if !header.is_empty() { out.push_str(&format!("---{nl}{header}---{nl}")); }
        out.push_str(body);
        if out == raw { return Ok(()); }
        fs::write(self.abs(file), out).map_err(|e| format!("Write icon {file}: {e}"))
    }

    /// Only real folder pages appear as ancestors: scan_dir promotes ordinary directories.
    pub fn breadcrumbs(&self, file: &str) -> Vec<(String, String)> {
        let Ok(path) = self.checked_page(file) else { return Vec::new() };
        let mut crumbs = vec![(file.to_owned(), Self::title_of(file))];
        for dir in path.ancestors().skip(1).take_while(|p| *p != self.pages_dir) {
            let Some(name) = dir.file_name().and_then(|s| s.to_str()) else { continue };
            let own = dir.join(format!("{name}.md"));
            if own != path && regular_file(&own).is_ok() {
                crumbs.push((rel_path(&self.root, &own), name.to_owned()));
            }
        }
        crumbs.reverse();
        crumbs
    }

    pub fn parent_of(&self, file: &str) -> Option<String> {
        self.breadcrumbs(file).into_iter().rev().nth(1).map(|(id, _)| id)
    }

    pub fn duplicate_page(&self, file: &str) -> Result<String, String> {
        let page = self.checked_page(file)?;
        let folder = folder_page_dir(file).map(|dir| self.abs(dir));
        let source = folder.as_ref().unwrap_or(&page);
        let parent = source.parent().unwrap();
        let base = format!("{} copy", Self::title_of(file));
        let name = available_name(parent, &base, folder.as_deref(), None)?;
        let dest = if folder.is_some() {
            let tree = parent.join(&name);
            fs::create_dir(&tree).map_err(|e| format!("Duplicate {file}: {e}"))?;
            let new_self = tree.join(format!("{name}.md"));
            let old_self = tree.join(page.file_name().unwrap());
            if let Err(e) = copy_tree(source, &tree).and_then(|_| fs::rename(&old_self, &new_self)) {
                let _ = fs::remove_dir_all(&tree);
                return Err(format!("Duplicate folder {file}: {e}"));
            }
            new_self
        } else {
            let dest = parent.join(format!("{name}.md"));
            copy_new(source, &dest).map_err(|e| format!("Duplicate {file}: {e}"))?;
            dest
        };
        Ok(rel_path(&self.root, &dest))
    }
}

/// Reserve both the leaf and folder spellings; renaming the self page must never overwrite a child.
fn available_name(parent: &Path, base: &str, tree: Option<&Path>, original: Option<&str>) -> Result<String, String> {
    fn occupied(path: &Path) -> Result<bool, String> {
        match fs::symlink_metadata(path) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(format!("Check {}: {e}", path.display())),
        }
    }
    for n in 1..=10000 {
        let name = if n == 1 { base.to_owned() } else { format!("{base} {n}") };
        let md = format!("{name}.md");
        if occupied(&parent.join(&name))? || occupied(&parent.join(&md))? { continue; }
        if let Some(tree) = tree {
            if original != Some(name.as_str()) && (occupied(&tree.join(&md))? || occupied(&tree.join(&name))?) {
                continue;
            }
        }
        return Ok(name);
    }
    Err(format!("No available name for {base}"))
}

fn copy_new(src: &Path, dest: &Path) -> io::Result<()> {
    let mut input = fs::File::open(src)?;
    let mut output = fs::File::create_new(dest)?;
    let result = io::copy(&mut input, &mut output).and_then(|_| output.flush());
    drop(output);
    if result.is_err() { let _ = fs::remove_file(dest); }
    result
}

fn copy_tree(src: &Path, dest: &Path) -> io::Result<()> {
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let out = dest.join(entry.file_name());
        let meta = fs::symlink_metadata(&path)?;
        if is_link(&meta) || (!meta.is_file() && !meta.is_dir()) {
            return Err(io::Error::other(format!("Cannot copy {}", path.display())));
        }
        if meta.is_dir() {
            fs::create_dir(&out)?;
            copy_tree(&path, &out)?;
        } else {
            copy_new(&path, &out)?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TrashEntry {
    /// Opaque key for restore_trash/purge_trash; display title instead.
    pub id: String,
    pub original_file: String,
    pub title: String,
    pub deleted_at_ms: u64,
    pub size_bytes: u64,
}

#[derive(Serialize, Deserialize)]
struct TrashRecord {
    original_file: String,
    deleted_at_ms: u64,
}

struct TrashItem {
    record: TrashRecord,
    payload: PathBuf,
    wrapper: Option<PathBuf>,
}

impl TrashItem {
    fn cleanup(&self) {
        if let Some(dir) = &self.wrapper {
            // Remove only our metadata. Leave any unrelated files in place.
            let _ = fs::remove_file(dir.join("record.json"));
            let _ = fs::remove_dir(dir);
        }
    }
}

fn tree_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if is_link(&meta) { return 0; }
    if meta.is_file() { return meta.len(); }
    let Ok(entries) = fs::read_dir(path) else { return 0 };
    entries.flatten().map(|e| tree_bytes(&e.path())).sum()
}

impl Vault {
    fn trash_dir(&self, create: bool) -> Result<PathBuf, String> {
        real_dir(&self.meta_dir, create)?;
        let trash = self.meta_dir.join("trash");
        real_dir(&trash, create)?;
        Ok(trash)
    }

    // New layout: trash/nf-<unique>.trash/{record.json, page.md | tree/}.
    // Write the restore information first. The rename is the commit point.
    fn move_to_trash(&self, file: &str) -> Result<(), String> {
        let page = self.checked_page(file)?;
        let folder = folder_page_dir(file);
        let src = folder.map(|dir| self.abs(dir)).unwrap_or(page);
        let record = TrashRecord { original_file: file.to_owned(), deleted_at_ms: epoch_ms(SystemTime::now()) };
        let bytes = serde_json::to_vec(&record).map_err(|e| format!("Encode trash record: {e}"))?;
        let wrapper = self.trash_dir(true)?.join(format!("nf-{}.trash", unique_id()));
        fs::create_dir(&wrapper).map_err(|e| format!("Create trash item: {e}"))?;
        let dest = wrapper.join(if folder.is_some() { "tree" } else { "page.md" });
        let metadata = wrapper.join("record.json");
        if let Err(e) = write_new(&metadata, &bytes) {
            let _ = fs::remove_dir(&wrapper);
            return Err(format!("Write trash record: {e}"));
        }
        if let Err(e) = fs::rename(&src, dest) {
            let _ = fs::remove_file(metadata);
            let _ = fs::remove_dir(wrapper);
            return Err(format!("Trash {file}: {e}"));
        }
        Ok(())
    }

    fn trash_item(&self, id: &str) -> Result<TrashItem, String> {
        if !valid_component(id) { return Err("Invalid trash ID".into()); }
        let path = self.trash_dir(false)?.join(id);
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("Trash item {id}: {e}"))?;
        if is_link(&meta) { return Err("Invalid trash link".into()); }
        let item = if meta.is_dir() && id.starts_with("nf-") && id.ends_with(".trash") {
            let record_path = path.join("record.json");
            regular_file(&record_path)?;
            let bytes = fs::read(record_path).map_err(|e| format!("Read trash record: {e}"))?;
            let record: TrashRecord = serde_json::from_slice(&bytes).map_err(|e| format!("Trash record: {e}"))?;
            if !valid_page_id(&record.original_file) { return Err("Invalid restore path".into()); }
            let folder = folder_page_dir(&record.original_file).is_some();
            let payload = path.join(if folder { "tree" } else { "page.md" });
            TrashItem { record, payload, wrapper: Some(path) }
        } else {
            // Original trash_page stored a bare filename only, including any numeric suffix.
            // Also accept a loose folder with its matching self page.
            let original_file = if meta.is_file() && id.ends_with(".md") {
                format!("pages/{id}")
            } else if meta.is_dir() {
                format!("pages/{id}/{id}.md")
            } else {
                return Err("Unrecognized trash item".into());
            };
            let deleted_at_ms = meta.modified().map(epoch_ms).unwrap_or(0);
            let record = TrashRecord { original_file, deleted_at_ms };
            TrashItem { record, payload: path, wrapper: None }
        };
        if folder_page_dir(&item.record.original_file).is_some() {
            real_dir(&item.payload, false)?;
            let title = Self::title_of(&item.record.original_file);
            regular_file(&item.payload.join(format!("{title}.md")))?;
        } else {
            regular_file(&item.payload)?;
        }
        Ok(item)
    }

    /// Newest first. Incomplete moves and unrelated files are left alone.
    pub fn trash_list(&self) -> Vec<TrashEntry> {
        let Ok(trash) = self.trash_dir(false) else { return Vec::new() };
        let Ok(entries) = fs::read_dir(trash) else { return Vec::new() };
        let mut rows: Vec<_> = entries.flatten().filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            let item = self.trash_item(&id).ok()?;
            Some(TrashEntry {
                id,
                title: Self::title_of(&item.record.original_file),
                original_file: item.record.original_file,
                deleted_at_ms: item.record.deleted_at_ms,
                size_bytes: tree_bytes(&item.payload),
            })
        }).collect();
        rows.sort_by(|a, b| b.deleted_at_ms.cmp(&a.deleted_at_ms).then_with(|| a.id.cmp(&b.id)));
        rows
    }

    pub fn restore_trash(&self, id: &str) -> Result<String, String> {
        let item = self.trash_item(id)?;
        let file = &item.record.original_file;
        let title = Self::title_of(file);
        let folder = folder_page_dir(file);
        // For a folder page, choose a free sibling before creating any new self directory.
        let leaf = folder.map(|dir| format!("{dir}.md"));
        let parent = self.page_parent_dir(leaf.as_deref().unwrap_or(file), true)?;
        let tree = folder.map(|_| item.payload.as_path());
        let name = available_name(&parent, &title, tree, Some(&title))?;
        let restored = if folder.is_some() {
            let dest = parent.join(&name);
            fs::rename(&item.payload, &dest).map_err(|e| format!("Restore {file}: {e}"))?;
            let new_self = dest.join(format!("{name}.md"));
            if name != title {
                let old_self = dest.join(format!("{title}.md"));
                if let Err(e) = fs::rename(&old_self, &new_self) {
                    if let Err(rollback) = fs::rename(&dest, &item.payload) {
                        return Err(format!("Restore {file}: {e}; files remain at {}: {rollback}", dest.display()));
                    }
                    return Err(format!("Restore {file}: {e}"));
                }
            }
            new_self
        } else {
            let dest = parent.join(format!("{name}.md"));
            fs::rename(&item.payload, &dest).map_err(|e| format!("Restore {file}: {e}"))?;
            dest
        };
        item.cleanup();
        Ok(rel_path(&self.root, &restored))
    }

    /// Remove recognized trash records once their 30-day retention has expired.
    pub fn purge_expired_trash(&self, now: SystemTime) -> Result<usize,String> {
        let cutoff=epoch_ms(now).saturating_sub(30*24*60*60*1000);
        let mut count=0;
        for item in self.trash_list() {
            let Ok(entry)=self.trash_item(&item.id)else{continue};
            if entry.wrapper.is_none(){
                // Legacy bare files kept the page's old modification time,
                // which is not a deletion date. Start retention when migrated.
                let wrapper=self.trash_dir(true)?.join(format!("nf-{}.trash",unique_id()));
                if fs::create_dir(&wrapper).is_err(){continue;}
                let record=TrashRecord{original_file:entry.record.original_file.clone(),deleted_at_ms:epoch_ms(now)};
                let metadata=wrapper.join("record.json");
                let result=serde_json::to_vec(&record).map_err(|e|e.to_string()).and_then(|bytes|write_new(&metadata,&bytes).map_err(|e|e.to_string())).and_then(|_|fs::rename(&entry.payload,wrapper.join(if folder_page_dir(&record.original_file).is_some(){"tree"}else{"page.md"})).map_err(|e|e.to_string()));
                if result.is_err(){let _=fs::remove_file(metadata);let _=fs::remove_dir(wrapper);}
                continue;
            }
            if item.deleted_at_ms>0 && item.deleted_at_ms<=cutoff {
                if self.purge_trash(&item.id).is_ok(){count+=1;}
            }
        }
        Ok(count)
    }

    /// Permanent. Call only after confirming the specific item with the user.
    pub fn purge_trash(&self, id: &str) -> Result<(), String> {
        let item = self.trash_item(id)?;
        if folder_page_dir(&item.record.original_file).is_some() {
            fs::remove_dir_all(&item.payload)
        } else {
            fs::remove_file(&item.payload)
        }.map_err(|e| format!("Purge {id}: {e}"))?;
        item.cleanup();
        Ok(())
    }
}

// ---- Markdown: one small prose/link walker for both snippets and backlinks. ----

fn strip_block_marks(mut line: &str) -> &str {
    line = line.trim_start();
    while let Some(rest) = line.strip_prefix('>') { line = rest.trim_start(); }
    let numbered = line.trim_start_matches(|c: char| c.is_ascii_digit());
    if numbered.len() != line.len() {
        if let Some(rest) = numbered.strip_prefix(". ").or_else(|| numbered.strip_prefix(") ")) {
            line = rest.trim_start();
        }
    }
    for mark in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(mark) {
            line = rest.trim_start();
            break;
        }
    }
    for mark in ["[ ] ", "[x] ", "[X] "] {
        if let Some(rest) = line.strip_prefix(mark) { return rest.trim_start(); }
    }
    let heading = line.trim_start_matches('#');
    if heading.starts_with(' ') { heading.trim_start() } else { line }
}

/// Index visible prose and inline destinations; skip YAML, code fences and inline-code links.
/// Deliberately small subset of Markdown, independent of the renderer.
fn visit_markdown(markdown: &str, mut text: impl FnMut(char), mut link: impl FnMut(&str)) {
    let mut fence: Option<(char, usize)> = None;
    for raw in split_frontmatter(markdown).1.lines() {
        let mut line = strip_block_marks(raw);
        if let Some((mark, len)) = fence {
            let tail = line.trim_start_matches(mark);
            if line.len() - tail.len() >= len && tail.trim().is_empty() { fence = None; }
            continue;
        }
        if line.starts_with("```") || line.starts_with("~~~") {
            let mark = line.chars().next().unwrap();
            fence = Some((mark, line.len() - line.trim_start_matches(mark).len()));
            continue;
        }
        if line.chars().all(|c| matches!(c, '-' | '*' | '_' | ' ' | ':' | '|')) { continue; }
        let mut prev = ' ';
        while let Some(ch) = line.chars().next() {
            let rest = &line[ch.len_utf8()..];
            if ch == '`' {
                let body = line.trim_start_matches('`');
                let delimiter = &line[..line.len() - body.len()];
                if let Some((code, tail)) = body.split_once(delimiter) {
                    code.chars().for_each(&mut text);
                    line = tail;
                    prev = '`';
                    continue;
                }
            }
            if ch == '(' {
                if let Some((inside, tail)) = parenthesized(rest) {
                    let dest = link_destination(inside);
                    let bare = dest.split(['#', '?']).next().unwrap_or_default().ends_with(".md");
                    if prev == ']' || bare || dest.starts_with("page:pages/") {
                        link(dest);
                        line = tail;
                        prev = ')';
                        continue;
                    }
                }
            }
            if line.starts_with("page:pages/") && !prev.is_alphanumeric() {
                if let Some(end) = line.find(".md") {
                    let (dest, tail) = line.split_at(end + 3);
                    link(dest);
                    line = tail;
                    prev = ' ';
                    continue;
                }
            }
            match ch {
                '!' if rest.starts_with('[') => {}
                '*' | '~' | '`' | '[' | ']' => {}
                '_' if !prev.is_alphanumeric() || !rest.starts_with(char::is_alphanumeric) => {}
                '|' => text(' '),
                _ => text(ch),
            }
            prev = ch;
            line = rest;
        }
        text(' ');
    }
}

// Input starts immediately after '('. Permit literal parentheses in filenames.
fn parenthesized(rest: &str) -> Option<(&str, &str)> {
    let mut depth = 0usize;
    for (i, ch) in rest.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' if depth == 0 => return Some((&rest[..i], &rest[i + 1..])),
            ')' => depth -= 1,
            _ => {}
        }
    }
    None
}

fn link_destination(raw: &str) -> &str {
    let raw = raw.trim();
    if let Some((path, _)) = raw.strip_prefix('<').and_then(|s| s.split_once('>')) { return path; }
    for quote in ['"', '\''] {
        if raw.ends_with(quote) {
            if let Some((path, _)) = raw.rsplit_once(&format!(" {quote}")) { return path.trim_end(); }
        }
    }
    raw
}

/// Count alphanumeric runs (including Cyrillic), and each Han or kana character individually.
/// This is an estimate for unsegmented text. Inline code is visible; fenced code is excluded.
pub fn word_count(markdown: &str) -> usize {
    let mut count = 0;
    let mut in_word = false;
    visit_markdown(markdown, |ch| {
        match ch {
            '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}'
            | '\u{20000}'..='\u{323af}' | '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fa}' => {
                count += 1;
                in_word = false;
            }
            c if c.is_alphanumeric() => {
                if !in_word { count += 1; }
                in_word = true;
            }
            '\'' | '’' | '\u{300}'..='\u{36f}' => {}
            _ => in_word = false,
        }
    }, |_| {});
    count
}

/// 200 words per minute, rounded up. Empty pages take zero minutes.
pub fn reading_minutes(markdown: &str) -> usize {
    word_count(markdown).div_ceil(200)
}

/// At most max_chars Unicode scalar values, including a trailing ellipsis when truncated.
pub fn excerpt(markdown: &str, max_chars: usize) -> String {
    if max_chars == 0 { return String::new(); }
    let mut result = String::new();
    let mut pending_space = false;
    let mut used = 0;
    let mut truncated = false;
    visit_markdown(markdown, |ch| {
        if ch.is_whitespace() {
            pending_space = used > 0;
        } else if used + usize::from(pending_space) >= max_chars {
            truncated = true;
        } else {
            if pending_space {
                result.push(' ');
                used += 1;
                pending_space = false;
            }
            result.push(ch);
            used += 1;
        }
    }, |_| {});
    if truncated {
        if used == max_chars { result.pop(); }
        if result.ends_with(' ') { result.pop(); }
        result.push('…');
    }
    result
}

fn percent_decode(raw: &str) -> Option<String> {
    let mut input = raw.bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    while let Some(b) = input.next() {
        if b == b'%' {
            let hi = (input.next()? as char).to_digit(16)?;
            let lo = (input.next()? as char).to_digit(16)?;
            bytes.push((hi * 16 + lo) as u8);
        } else {
            bytes.push(b);
        }
    }
    String::from_utf8(bytes).ok()
}

/// Normalize local Markdown hrefs relative to source_file. A page: ID is vault-relative.
/// This checks syntax and containment only; verify the resulting file exists before opening.
pub fn resolve_page_link(source_file: &str, href: &str) -> Option<String> {
    if !valid_page_id(source_file) { return None; }
    let href = link_destination(href).split(['#', '?']).next()?;
    let decoded = percent_decode(href)?.replace('\\', "/");
    let mut parts = vec!["pages"];
    let relative = if let Some(id) = decoded.strip_prefix("page:") {
        id.strip_prefix("pages/")?
    } else if let Some(id) = decoded.strip_prefix("pages/").or_else(|| decoded.strip_prefix("/pages/")) {
        id
    } else {
        if decoded.starts_with('/') || decoded.contains(':') { return None; }
        let (dir, _) = source_file.rsplit_once('/')?;
        parts.extend(dir.split('/').skip(1));
        decoded.as_str()
    };
    if !relative.ends_with(".md") { return None; }
    for component in relative.split('/') {
        match component {
            "" | "." => {}
            ".." if parts.len() > 1 => { parts.pop(); }
            s if valid_component(s) => parts.push(s),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// Insertable local mention. Keep the label readable and percent-encode URL punctuation.
pub fn page_mention(file: &str) -> Option<String> {
    if !valid_page_id(file) { return None; }
    let label = Vault::title_of(file).replace('[', "\\[").replace(']', "\\]");
    let mut href = String::new();
    for byte in file.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~') {
            href.push(byte as char);
        } else {
            href.push_str(&format!("%{byte:02X}"));
        }
    }
    Some(format!("[{label}](page:{href})"))
}

impl Vault {
    /// For clicks in the rendered page: also check that a local page exists under pages/.
    pub fn linked_page(&self, source_file: &str, href: &str) -> Option<String> {
        let id = resolve_page_link(source_file, href)?;
        self.checked_page(&id).ok()?;
        Some(id)
    }

    /// One result per referring page, sorted by ID. Avoid scan()'s extra read for each icon.
    pub fn backlinks(&self, target_file: &str) -> Vec<(String, String)> {
        let mut results = Vec::new();
        if self.checked_page(target_file).is_err() { return results; }
        let mut dirs = vec![self.pages_dir.clone()];
        while let Some(dir) = dirs.pop() {
            let Ok(entries) = fs::read_dir(dir) else { continue };
            for entry in entries.flatten() {
                let Some(name) = entry.file_name().into_string().ok() else { continue };
                if !valid_component(&name) { continue; }
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else { continue };
                if is_link(&meta) { continue; }
                if meta.is_dir() {
                    dirs.push(path);
                } else if meta.is_file() && name.ends_with(".md") {
                    let source = rel_path(&self.root, &path);
                    if source == target_file { continue; }
                    let Ok(raw) = fs::read_to_string(&path) else { continue };
                    let mut found = false;
                    visit_markdown(&raw, |_| {}, |dest| {
                        found = found || resolve_page_link(&source, dest).as_deref() == Some(target_file);
                    });
                    if found { results.push((source, Self::title_of(&name))); }
                }
            }
        }
        results.sort();
        results
    }
}

#[cfg(test)]
mod ext_tests {
    use super::*;

    struct Temp(Vault);

    impl Temp {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("notionify-ext-{}", unique_id()));
            fs::create_dir(&dir).unwrap();
            Self(Vault::new(dir))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0.root); }
    }

    fn page(v: &Vault, id: &str, body: &str) {
        v.write_page(id, body, None).unwrap();
    }

    #[test]
    fn trash_retention_uses_deletion_time_and_preserves_legacy_for_a_full_period(){
        let tmp=Temp::new();let v=&tmp.0;
        page(v,"pages/Old.md","old");v.trash_page("pages/Old.md").unwrap();
        let deleted=v.trash_list()[0].deleted_at_ms;
        let retention=30*24*60*60*1000;
        assert_eq!(v.purge_expired_trash(UNIX_EPOCH+std::time::Duration::from_millis(deleted+retention-1)).unwrap(),0);
        assert_eq!(v.trash_list().len(),1);
        assert_eq!(v.purge_expired_trash(UNIX_EPOCH+std::time::Duration::from_millis(deleted+retention)).unwrap(),1);
        let trash=v.trash_dir(true).unwrap();fs::write(trash.join("Legacy.md"),"keep").unwrap();fs::write(trash.join("unrelated.txt"),"keep").unwrap();
        let future=UNIX_EPOCH+std::time::Duration::from_millis(deleted+retention*4);
        assert_eq!(v.purge_expired_trash(future).unwrap(),0);
        assert_eq!(v.trash_list().len(),1);
        assert_eq!(v.trash_list()[0].deleted_at_ms,epoch_ms(future));
        assert!(trash.join("unrelated.txt").is_file());
    }

    #[cfg(windows)]
    #[test]
    fn locked_expired_trash_does_not_block_other_cleanup(){
        use std::os::windows::fs::OpenOptionsExt;
        let tmp=Temp::new();let v=&tmp.0;
        for title in ["Locked","Free"]{let file=format!("pages/{title}.md");page(v,&file,"text");v.trash_page(&file).unwrap();}
        let rows=v.trash_list();let locked=rows.iter().find(|r|r.title=="Locked").unwrap();
        let payload=v.trash_item(&locked.id).unwrap().payload;
        let guard=fs::OpenOptions::new().read(true).share_mode(1).open(payload).unwrap();
        let after=rows.iter().map(|r|r.deleted_at_ms).max().unwrap()+31*24*60*60*1000;
        assert_eq!(v.purge_expired_trash(UNIX_EPOCH+std::time::Duration::from_millis(after)).unwrap(),1);
        assert_eq!(v.trash_list().len(),1);drop(guard);
        assert_eq!(v.purge_expired_trash(UNIX_EPOCH+std::time::Duration::from_millis(after)).unwrap(),1);
    }

    #[test]
    fn ui_state_round_trip_caps_deduplicates_and_prunes() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let mut ui = UiState::load(v);
        assert_eq!(ui, UiState::default());
        for i in 0..14 {
            let id = v.create_page(None, &format!("Page {i}")).unwrap();
            ui.push_recent(&id);
        }
        let file = "pages/Page 5.md";
        ui.push_recent(file);
        assert_eq!(ui.recents.len(), 12);
        assert_eq!(ui.recents[0], file);
        assert_eq!(ui.recents[11], "pages/Page 2.md");
        assert!(ui.toggle_favorite(file));
        assert!(ui.is_favorite(file));
        ui.save(v).unwrap();
        assert_eq!(UiState::load(v), ui);
        assert!(!ui.toggle_favorite(file));
        ui.toggle_favorite(file);
        ui.save(v).unwrap(); // replace an existing state file
        v.trash_page(file).unwrap();
        ui.prune(v);
        assert!(!ui.is_favorite(file));
        assert_eq!(ui.recents.len(), 11);
        assert_eq!(UiState::load(v), ui);
        fs::write(v.meta_dir.join("ui.json"), b"{oops").unwrap();
        assert_eq!(UiState::load(v), UiState::default());
    }

    #[test]
    fn nested_rename_and_promotion_preserve_order_and_prefix_boundaries() {
        let mut ui = UiState::default();
        let old = "pages/A/B/B.md";
        let new = "pages/A/C/C.md";
        let child = "pages/A/B/D/F.md";
        let other = "pages/A/Beta/F.md";
        for id in [old, child, other] {
            ui.toggle_favorite(id);
            ui.push_recent(id);
        }
        ui.remap_paths(old, new);
        assert_eq!(ui.favorites, [new, "pages/A/C/D/F.md", other]);
        assert_eq!(ui.recents, [other, "pages/A/C/D/F.md", new]);
        ui.remap_paths(other, "pages/A/Beta/F/F.md");
        assert_eq!(ui.recents[0], "pages/A/Beta/F/F.md");
        assert!(ui.is_favorite("pages/A/Beta/F/F.md"));
    }

    #[test]
    fn icons_keep_other_metadata_body_and_crlf() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let file = "pages/Page.md";
        let raw = "\u{feff}---\r\nicon: 🥑\r\ntags: [x]\r\n---\r\nbody\r\n\r\n";
        page(v, file, raw);
        v.set_page_icon(file, Some("📘")).unwrap();
        assert_eq!(v.read_page(file).unwrap().icon.as_deref(), Some("📘"));
        v.set_page_icon(file, None).unwrap();
        assert_eq!(v.export_page_text(file).unwrap(), raw.replace("icon: 🥑\r\n", ""));
        page(v, file, "hello");
        v.set_page_icon(file, Some("🦆")).unwrap();
        assert_eq!(v.read_page(file).unwrap().body, "hello");
        v.set_page_icon(file, None).unwrap();
        assert_eq!(v.export_page_text(file).unwrap(), "hello");
        assert!(v.set_page_icon(file, Some("x\ntags: bogus")).is_err());
    }

    #[test]
    fn duplicate_leaf_is_byte_exact_and_folder_copy_keeps_children_and_hidden_files() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let leaf = "pages/Книга.md";
        let raw = "\u{feff}---\r\nicon: 📘\r\ntags: [a]\r\n---\r\n[text](Other.md)";
        page(v, leaf, raw);
        let first = v.duplicate_page(leaf).unwrap();
        assert_eq!(first, "pages/Книга copy.md");
        assert_eq!(v.export_page_text(&first).unwrap(), raw);
        assert_eq!(v.duplicate_page(leaf).unwrap(), "pages/Книга copy 2.md");
        assert!(v.duplicate_page("pages/missing.md").is_err());

        let parent = "pages/P/A/A.md";
        page(v, parent, raw);
        page(v, "pages/P/A/B/B.md", "nested");
        page(v, "pages/P/A/B/.extra", "attached");
        page(v, "pages/P/A/A copy.md", "child must survive");
        page(v, "pages/P/A copy 2.md", "occupied leaf");
        let copied = v.duplicate_page(parent).unwrap();
        assert_eq!(copied, "pages/P/A copy 3/A copy 3.md");
        assert_eq!(v.export_page_text(&copied).unwrap(), raw);
        assert_eq!(v.read_page("pages/P/A copy 3/A copy.md").unwrap().body, "child must survive");
        assert_eq!(fs::read(v.abs("pages/P/A copy 3/B/.extra")).unwrap(), b"attached");
        assert_eq!(v.parent_of("pages/P/A copy 3/B/B.md"), Some(copied));
        assert!(v.abs(parent).is_file());
        assert!(!v.abs("pages/P/A copy 3/A.md").exists());
    }

    #[test]
    fn breadcrumbs_follow_scan_promotion_and_omit_duplicate_self() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let a = "pages/A/A.md";
        let b = "pages/A/sub/B/B.md";
        let c = "pages/A/sub/B/C.md";
        for id in ["pages/pages.md", "pages/Leaf.md", a, b, c, "pages/A/Direct.md"] {
            page(v, id, "");
        }
        assert_eq!(v.parent_of("pages/Leaf.md"), None);
        assert_eq!(v.parent_of(a), None);
        assert_eq!(v.parent_of("pages/A/Direct.md").as_deref(), Some(a));
        assert_eq!(v.parent_of(b).as_deref(), Some(a));
        assert_eq!(v.breadcrumbs(c), [(a.into(), "A".into()), (b.into(), "B".into()), (c.into(), "C".into())]);
        assert!(v.breadcrumbs("pages/A/nonexistent.md").is_empty());
    }

    #[test]
    fn markdown_prose_ignores_metadata_lists_destinations_and_fences() {
        let md = "---\nicon: 🦆\ntags: [not counted]\n---\n# **Привет**, мир!\n\
                  1. [Book](../Not%20counted.md \"title\")\n- [x] 你好 `yes`\n\
                  ```rust\nfn also_not_counted() {}\n```\n~~~\nignored\n~~~\n";
        assert_eq!(word_count(md), 6);
        assert_eq!(excerpt(md, 60), "Привет, мир! Book 你好 yes");
        assert_eq!(excerpt(md, 4), "При…");
        assert_eq!(excerpt("a b", 2), "a…");
        assert_eq!(excerpt("你好", 1), "…");
        assert_eq!(excerpt("你好", 0), "");
        assert_eq!(excerpt("**Hello**  world", 11), "Hello world");
        assert_eq!(word_count("don't stop • письмо"), 3);
        assert_eq!(reading_minutes("```\nx\n```"), 0);
        assert_eq!(reading_minutes(&"word ".repeat(200)), 1);
        assert_eq!(reading_minutes(&"word ".repeat(201)), 2);
    }

    #[test]
    fn backlinks_match_resolved_destinations_once_and_skip_examples() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let target = "pages/Uni/(МЧП) notes.md";
        let url = "%28МЧП%29%20notes.md";
        page(v, target, &format!("[self]({url})"));
        page(v, "pages/A.md", &format!("[q](Uni/{url}#abc) [q](Uni/{url})"));
        page(v, "pages/B.md", &format!("[q](page:pages/Uni/{url})"));
        page(v, "pages/C.md", &format!("see page:pages/Uni/{url}."));
        page(v, "pages/Uni/D.md", &format!("({url})"));
        page(v, "pages/Uni/sub/E.md", &format!("[q](../{url} \"Title\")"));
        page(v, "pages/Uni/F.md", "[q](<(МЧП) notes.md>)");
        page(v, "pages/Uni/No.md", &format!("---\nurl: [q]({url})\n---\n`({url})`\n~~~\n({url})\n~~~"));
        page(v, "pages/No.md", &format!("({url}) [site](https://example.org/Uni/{url})"));
        page(v, "pages/.hidden/Q.md", &format!("[q](../Uni/{url})"));
        let links = v.backlinks(target);
        assert_eq!(links.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>(), ["A", "B", "C", "D", "F", "E"]);
        assert_eq!(links[5].0, "pages/Uni/sub/E.md");
        assert_eq!(resolve_page_link("pages/A.md", "%E4%BD%A0%20x.md").as_deref(), Some("pages/你 x.md"));
        for href in ["../X.md", "page:pages/%2e%2e/X.md", "file:///X.md", "//other/X.md", "#local", "%ZZ.md"] {
            assert_eq!(resolve_page_link("pages/A.md", href), None, "{href}");
        }
    }

    #[test]
    fn mention_round_trip_through_click_and_backlinks() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let file = "pages/分类/(МЧП) #1 + 50%.md";
        let source = "pages/Sub/Source.md";
        let mention = page_mention(file).unwrap();
        let href = mention.split_once("](").unwrap().1.trim_end_matches(')');
        assert!(href.contains("%23") && href.contains("%25") && href.contains("%20"));
        assert_eq!(v.linked_page(source, href), None);
        page(v, file, "hello");
        page(v, source, &mention);
        assert_eq!(v.linked_page(source, href).as_deref(), Some(file));
        assert_eq!(v.backlinks(file), [(source.into(), "Source".into())]);
        assert!(page_mention("../outside.md").is_none());
    }

    #[test]
    fn trash_restores_nested_leaf_and_handles_a_name_collision() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let file = "pages/Parent/My note.md";
        page(v, file, "first");
        v.trash_page(file).unwrap();
        let items = v.trash_list();
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.title, "My note");
        assert_eq!(item.original_file, file);
        assert!(item.deleted_at_ms > 0);
        assert_eq!(item.size_bytes, 5);
        fs::remove_dir(v.abs("pages/Parent")).unwrap();
        assert_eq!(v.restore_trash(&item.id).unwrap(), file);
        assert!(v.trash_list().is_empty());
        v.trash_page(file).unwrap();
        page(v, file, "second");
        let restored = v.restore_trash(&v.trash_list()[0].id).unwrap();
        assert_eq!(restored, "pages/Parent/My note 2.md");
        assert_eq!(v.read_page(file).unwrap().body, "second");
        assert_eq!(v.read_page(&restored).unwrap().body, "first");
    }

    #[test]
    fn trash_restores_folder_as_unit_and_purges_by_unique_id() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let parent = "pages/Uni/A/A.md";
        page(v, parent, "own");
        page(v, "pages/Uni/A/A 2.md", "kid");
        page(v, "pages/Uni/A/B/C.md", "nested");
        v.trash_page(parent).unwrap();
        assert!(!v.abs("pages/Uni/A").exists());
        let item = v.trash_list().pop().unwrap();
        assert_eq!(item.size_bytes, 12);
        assert_eq!(v.restore_trash(&item.id).unwrap(), parent);
        v.trash_page(parent).unwrap();
        page(v, "pages/Uni/A.md", "other");
        let new_id = v.trash_list().pop().unwrap().id;
        assert_ne!(item.id, new_id);
        assert!(v.purge_trash(&item.id).is_err());
        let restored = v.restore_trash(&new_id).unwrap();
        assert_eq!(restored, "pages/Uni/A 3/A 3.md");
        assert_eq!(v.read_page("pages/Uni/A 3/B/C.md").unwrap().body, "nested");
        assert_eq!(v.read_page("pages/Uni/A 3/A 2.md").unwrap().body, "kid");
        assert_eq!(v.read_page("pages/Uni/A.md").unwrap().body, "other");
        v.trash_page(&restored).unwrap();
        v.purge_trash(&v.trash_list()[0].id).unwrap();
        assert!(v.trash_list().is_empty());
    }

    #[test]
    fn legacy_trash_and_untrusted_paths() {
        let tmp = Temp::new();
        let v = &tmp.0;
        let trash = v.trash_dir(true).unwrap();
        fs::write(trash.join("Old 2.md"), "legacy").unwrap();
        fs::write(trash.join("junk.txt"), "skip").unwrap();
        fs::create_dir(trash.join("Box")).unwrap();
        fs::write(trash.join("Box/Box.md"), "legacy folder").unwrap();
        let bad = trash.join("nf-bad.trash");
        fs::create_dir(&bad).unwrap();
        fs::write(bad.join("record.json"), br#"{"original_file":"pages/../escape.md","deleted_at_ms":1}"#).unwrap();
        fs::write(bad.join("page.md"), "escape").unwrap();
        assert_eq!(v.trash_list().len(), 2);
        assert!(v.restore_trash("nf-bad.trash").is_err());
        assert!(v.purge_trash("../ui.json").is_err());
        assert!(v.purge_trash("junk.txt").is_err());
        assert!(v.restore_trash("..\\ui.json").is_err());
        assert!(v.duplicate_page("pages/../escape.md").is_err());
        assert_eq!(v.restore_trash("Old 2.md").unwrap(), "pages/Old 2.md");
        assert_eq!(v.restore_trash("Box").unwrap(), "pages/Box/Box.md");
        assert!(bad.join("page.md").is_file());
        assert!(!v.root.join("escape.md").exists());
        assert!(v.trash_list().is_empty());
    }
}
