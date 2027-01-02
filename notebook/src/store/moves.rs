use super::*;
use std::collections::HashSet;

// Only the host can create an undo record. A drag is one entry, even across
// several parents. Remember renames, never copies of editable page contents.
#[derive(Default)]
pub struct MoveHistory(Vec<Batch>);

#[derive(Default)]
struct Batch {
    steps: Vec<(PathBuf, PathBuf)>,
    promoted: Option<PathBuf>,
    paths: serde_json::Map<String, Value>,
}

// Validate the whole selection before moving anything. Reuse this snapshot for
// every independent root; only the destination ID can change on promotion.
fn selection<'a>(
    tree: &'a [PageNode],
    selected: &HashSet<&str>,
    target: Option<&str>,
) -> Result<Vec<&'a PageNode>, String> {
    let mut roots = Vec::new();
    let mut count = 0;
    let mut found = target.is_none();
    let mut stack: Vec<_> = tree.iter().rev().map(|p| (p, false, None)).collect();
    while let Some((node, covered, parent)) = stack.pop() {
        let id = node.file.as_str();
        let chosen = selected.contains(id);
        if chosen {
            count += 1;
            if !covered && target != parent {
                roots.push(node);
            }
        }
        if target == Some(id) {
            if chosen || covered {
                return Err("Choose a location outside the selected pages.".into());
            }
            found = true;
        }
        stack.extend(node.children.iter().rev().map(|p| (p, chosen || covered, Some(id))));
    }
    if count != selected.len() {
        return Err("A selected page is no longer available.".into());
    }
    if !found {
        return Err("Destination page not found".into());
    }
    Ok(roots)
}

pub(super) fn move_one(vault: &Vault, file: &str, parent: Option<&str>) -> Result<Value, String> {
    let tree = tree(vault, "pages", false)?;
    match selection(&tree, &HashSet::from([file]), parent)?.first() {
        Some(node) => move_node(vault, node, parent),
        None => Ok(json!({})),
    }
}

fn rename_checked(vault: &Vault, from: &Path, to: &Path) -> Result<(), String> {
    for path in [from, to] {
        let mut dir = vault.pages_dir.clone();
        check(&dir, true)?;
        for part in path
            .parent()
            .unwrap()
            .strip_prefix(&dir)
            .map_err(|_| "Invalid move")?
        {
            dir.push(part);
            check(&dir, true)?;
        }
    }
    let meta = fs::symlink_metadata(from).map_err(|_| "The moved page is no longer available.")?;
    if link(&meta) || occupied(to)? {
        return Err("A page now occupies the original location. Nothing was replaced.".into());
    }
    fs::rename(from, to).map_err(|e| format!("Restore page location: {e}"))
}

impl Batch {
    fn undo(&self, vault: &Vault) -> Result<Value, String> {
        let mut done = self.steps.len();
        let result = (|| {
            for (old, new) in self.steps.iter().rev() {
                rename_checked(vault, new, old)?;
                done -= 1;
            }
            if let Some(dir) = &self.promoted {
                // An unrelated new child must never be deleted by Ctrl+Z.
                fs::remove_dir(dir)
                    .map_err(|_| "The destination folder now contains other files.")?;
            }
            Ok(())
        })();
        if let Err(reason) = result {
            for (old, new) in &self.steps[done..] {
                rename_checked(vault, old, new)
                    .map_err(|e| format!("Undo interrupted. Check the page tree: {e}"))?;
            }
            return Err(reason);
        }
        Ok(Value::Object(
            self.paths
                .iter()
                .map(|(a, b)| (b.as_str().unwrap().to_owned(), json!(a)))
                .collect(),
        ))
    }

    fn apply(
        &mut self,
        vault: &Vault,
        node: &PageNode,
        target: &mut Option<String>,
    ) -> Result<(), String> {
        let file = node.file.as_str();
        let source = vault.abs(file);
        let result = move_node(vault, node, target.as_deref())?;
        let Some(id) = result[file].as_str() else {
            return Ok(());
        };
        if let Some(parent) = target
            && let Some(own) = result[parent.as_str()].as_str()
        {
            let new = vault.abs(own);
            self.promoted = new.parent().map(Path::to_owned);
            self.steps.push((vault.abs(parent), new));
            *parent = own.to_owned();
        }
        let dest = vault.abs(id);
        if folder_page(vault, &source) {
            let dir = dest.parent().unwrap();
            self.steps
                .push((source.parent().unwrap().to_owned(), dir.to_owned()));
            let moved = dir.join(source.file_name().unwrap());
            if moved != dest {
                self.steps.push((moved, dest))
            }
        } else {
            self.steps.push((source, dest));
        }
        self.paths.extend(result.as_object().unwrap().clone());
        Ok(())
    }
}

impl MoveHistory {
    pub fn perform(&mut self, vault: &Vault, args: &Value, undo: bool) -> Result<Value, String> {
        let _guard = STORE.lock().map_err(|_| "Store lock failed")?;
        let _process=cross_lock(vault)?;
        check(&vault.root, true)?;
        if undo {
            let Some(batch) = self.0.last() else {
                return Ok(json!({}));
            };
            for id in batch.paths.values() {
                page(vault, id.as_str().unwrap())?;
            }
            let inverse = batch.undo(vault)?;
            self.0.pop();
            return Ok(inverse);
        }
        let selected = args["files"]
            .as_array()
            .ok_or("Select pages to move")?
            .iter()
            .map(|v| v.as_str().ok_or("Invalid selection"))
            .collect::<Result<HashSet<_>, _>>()?;
        let mut target = nullable(args, "parent")?.map(str::to_owned);
        let tree = tree(vault, "pages", false)?;
        let roots = selection(&tree, &selected, target.as_deref())?;
        let mut batch = Batch::default();
        for node in roots {
            if let Err(error) = batch.apply(vault, node, &mut target) {
                batch.undo(vault)?;
                return Err(error);
            }
        }
        let result = Value::Object(batch.paths.clone());
        if !batch.steps.is_empty() {
            if self.0.len() == 48 {
                self.0.remove(0);
            }
            self.0.push(batch);
        }
        Ok(result)
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}
