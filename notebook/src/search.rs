use crate::{store::split, vault::Vault};
use serde_json::{Value, json};
use std::{fs, path::Path};

// scan() reads each icon before returning the page list. Walk only real directories
// here, and let the vault validate every component again when opening each page.
fn real_directory(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT includes directory junctions.
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.file_type().is_symlink()
}

pub(crate) fn visit_pages(vault: &Vault, mut visit: impl FnMut(String, &str)) {
    if !real_directory(&vault.root) {
        return;
    }
    let mut pending = vec![String::from("pages")];
    while let Some(parent) = pending.pop() {
        let dir = vault.abs(&parent);
        if !real_directory(&dir) {
            continue;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || name.contains(['\\', ':']) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let file = format!("{parent}/{name}");
            if kind.is_dir() {
                pending.push(file);
            } else if kind.is_file() && name.ends_with(".md") {
                if let Ok(raw) = vault.export_page_text(&file) {
                    visit(file, &raw);
                }
            }
        }
    }
}

// A single source character can expand to multiple characters when case changes.
// Never slice the original text at a byte offset from the folded copy.
fn fold(text: &str) -> String {
    text.to_uppercase()
}

fn snippet(body: &str, folded_offset: usize) -> String {
    let mut offset = 0;
    let mut before = 0usize;
    for c in body.chars() {
        offset += c.to_uppercase().map(char::len_utf8).sum::<usize>();
        if offset > folded_offset {
            break;
        }
        before += 1;
    }
    let skip = before.saturating_sub(28);
    let mut chars = body.chars().skip(skip);
    let window: String = chars.by_ref().take(150).collect();
    let mut text = window.split_whitespace().collect::<Vec<_>>().join(" ");
    if skip > 0 {
        text.insert(0, '…');
    }
    if chars.next().is_some() {
        text.push('…');
    }
    text
}

// Match all words, even when some are in the title and others in the body.
// Return the first relevant body offset separately so titles can show a preview.
fn rank(title: &str, body: &str, phrase: &str, words: &[&str]) -> Option<(u8, usize)> {
    let in_body = body.find(phrase);
    let score = if title == phrase {
        0
    } else if title.starts_with(phrase) {
        1
    } else if title.contains(phrase) {
        2
    } else if words.iter().all(|word| title.contains(*word)) {
        3
    } else if in_body.is_some() {
        4
    } else {
        let mut first = usize::MAX;
        for &word in words {
            if !title.contains(word) {
                first = first.min(body.find(word)?);
            }
        }
        return Some((5, first));
    };
    Some((score, in_body.unwrap_or(0)))
}

pub fn search(vault: &Vault, q: &str) -> Vec<Value> {
    let phrase = fold(&q.split_whitespace().collect::<Vec<_>>().join(" "));
    if phrase.is_empty() {
        return Vec::new();
    }
    let words: Vec<_> = phrase.split_whitespace().collect();
    let mut hits = Vec::new();
    visit_pages(vault, |file, raw| {
        let title = Vault::title_of(&file);
        let key = fold(&title);
        let (_, body, icon) = split(raw);
        let Some((score, at)) = rank(&key, &fold(body), &phrase, &words) else {
            return;
        };
        hits.push((
            (score, key, file),
            title,
            icon.map(str::to_owned),
            snippet(body, at),
        ));
    });
    hits.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    hits.into_iter().map(|((_, _, file), title, icon, snippet)| {
        json!({ "file": file, "title": title, "icon": icon, "snippet": snippet })
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_titles_first_and_requires_every_term() {
        let q = "ПРАВО ЕС";
        let words: Vec<_> = q.split_whitespace().collect();
        assert_eq!(rank(q, "", q, &words), Some((0, 0)));
        assert_eq!(rank("", q, q, &words), Some((4, 0)));
        assert_eq!(rank("ПРАВО", "ЕС", q, &words), Some((5, 0)));
        assert_eq!(rank("ПРАВО", "", q, &words), None);
    }

    #[test]
    fn excerpt_preserves_original_unicode_after_case_expansion() {
        let body = format!("{}🌱Лекция\n二", "ıﬃ".repeat(180));
        let offset = fold(&body).find(&fold("лекция")).unwrap();
        assert!(snippet(&body, offset).ends_with("🌱Лекция 二"));
    }
}
