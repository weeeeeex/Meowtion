//! Extract next to the destination, then swap directories on the same volume.
//! The caller holds Meowtion's normal exclusive app/relocation lock throughout.
use crate::{
    install_files::{self as files, Result},
    install_store::{self as store, Installed, Registry},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const RETRY: &str = "Close any programs using the Meowtion folder, then run Setup again to complete recovery. Keep the .meowtion-setup folder in place.";
const FAILED: &str =
    "Setup could not switch application folders. Close any programs using these files and retry.";
const CHANGED: &str =
    "The registered installation changed while Setup was open. Please start again.";
const BUSY: &str = "Choose an empty application folder. Existing files will be left in place.";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    old: Option<Installed>,
    next: Option<Installed>,
    id: u64,
    was_empty: bool,
}
impl Change {
    fn app(&self) -> Result<&Path> {
        for item in self.old.iter().chain(&self.next) {
            item.validate()?;
        }
        if let (Some(a), Some(b)) = (&self.old, &self.next) {
            if a.app != b.app || a.version == b.version || a.links != b.links {
                return Err(RETRY.into());
            }
        }
        self.old
            .as_ref()
            .or(self.next.as_ref())
            .map(|x| x.app.as_path())
            .ok_or(RETRY.into())
    }
}
fn work(app: &Path, id: u64) -> Result<PathBuf> {
    let directory = app
        .parent()
        .ok_or(BUSY)?
        .join(format!(".meowtion-setup-{id:016x}"));
    files::plain(&directory)?;
    Ok(directory)
}
pub struct Context<'a> {
    pub registry: &'a dyn Registry,
    pub control: PathBuf,
    pub menu: PathBuf,
    pub data: PathBuf,
    pub default_data: PathBuf,
}
impl Context<'_> {
    fn journal(&self) -> PathBuf {
        self.control.join("setup-transaction.json")
    }
    fn boundaries(&self, app: &Path, initial: &Path) -> Result<()> {
        files::separated(
            app,
            &[
                &self.control,
                &self.menu,
                &self.data,
                &self.default_data,
                initial,
            ],
        )?;
        files::separated(initial, &[&self.control, &self.menu])?;
        Ok(())
    }
    fn remove_links(&self, record: &Installed) -> Result<()> {
        for (i, sum) in record.links.iter().enumerate() {
            let path = store::link(&self.menu, i);
            files::plain(&path)?;
            if path.try_exists().map_err(|_| RETRY)?
                && files::digest(files::locked(&path)?)? == *sum
            {
                fs::remove_file(&path).map_err(|_| RETRY)?;
            }
        }
        let _ = fs::remove_dir(&self.menu);
        Ok(())
    }
    pub fn pending(&self) -> Result<bool> {
        let path = self.journal();
        files::plain(&path)?;
        path.try_exists().map_err(|_| RETRY.into())
    }
    pub fn recover(&self) -> Result<()> {
        if !self.pending()? {
            return Ok(());
        }
        let path = self.journal();
        let input = files::locked(&path)?;
        if input.metadata().map_err(|_| RETRY)?.len() > 128 * 1024 {
            return Err(RETRY.into());
        }
        let change: Change = serde_json::from_reader(input).map_err(|_| RETRY)?;
        let app = change.app()?;
        for record in change.old.iter().chain(&change.next) {
            self.boundaries(app, &record.initial)?;
        }
        let base = work(app, change.id)?;
        let backup = base.join("previous");
        let pending = base.join("pending");
        files::plain(&backup)?;
        files::plain(&pending)?;
        let state = self.registry.current()?;
        if state == change.next {
            if let Some(record) = &change.next {
                files::verify(app, &record.manifest)?;
            }
            if let Some(old) = &change.old {
                if change.next.is_none() {
                    self.remove_links(old)?;
                }
                files::discard_backup(&backup, &old.manifest)?;
            }
        } else if state == change.old {
            // The old registration is still authoritative. Put back the old
            // directory first, including after a crash between the two renames.
            let moved = backup.try_exists().map_err(|_| RETRY)?;
            if let Some(next) = &change.next {
                if change.old.is_none() {
                    self.remove_links(next)?;
                }
                if (moved || change.old.is_none())
                    && !pending.try_exists().map_err(|_| RETRY)?
                    && !files::empty(app)?
                {
                    files::verify(app, &next.manifest)?;
                    fs::rename(app, &pending).map_err(|_| RETRY)?;
                }
            }
            if let Some(old) = &change.old {
                if moved {
                    if app.try_exists().map_err(|_| RETRY)? {
                        return Err(RETRY.into());
                    }
                    files::verify(&backup, &old.manifest)?;
                    fs::rename(&backup, app).map_err(|_| RETRY)?;
                }
                files::verify(app, &old.manifest)?;
            } else if change.was_empty && !app.try_exists().map_err(|_| RETRY)? {
                fs::create_dir(app).map_err(|_| RETRY)?;
            }
            self.registry.register(change.old.as_ref())?;
            if let Some(next) = &change.next {
                files::discard_backup(&pending, &next.manifest)?;
            }
        } else {
            return Err(CHANGED.into());
        }
        if base.try_exists().map_err(|_| RETRY)? {
            fs::remove_dir(&base).map_err(|_| RETRY)?;
        }
        fs::remove_file(path).map_err(|_| RETRY.into())
    }
    fn commit(&self, change: Change, links: Option<[Vec<u8>; 2]>) -> Result<()> {
        let app = change.app()?;
        let base = work(app, change.id)?;
        if self.registry.checked()? != change.old || self.pending()? {
            return Err(CHANGED.into());
        }
        let journal = self.journal();
        let temp = self.control.join(format!("setup-{}.partial", change.id));
        files::create(&temp, &serde_json::to_vec(&change).map_err(|_| FAILED)?)?;
        fs::rename(temp, &journal).map_err(|_| FAILED)?;
        let result = (|| -> Result<()> {
            if change.old.is_some() {
                fs::rename(app, base.join("previous")).map_err(|_| FAILED)?;
            } else if change.was_empty {
                fs::remove_dir(app).map_err(|_| BUSY)?;
            }
            if change.next.is_some() {
                fs::rename(base.join("pending"), app).map_err(|_| FAILED)?;
            }
            if let Some(shortcuts) = links {
                files::plain(&self.menu)?;
                fs::create_dir_all(&self.menu)
                    .map_err(|_| "Cannot create the Start menu folder.")?;
                for (i, bytes) in shortcuts.iter().enumerate() {
                    files::create(&store::link(&self.menu, i), bytes)?;
                }
            }
            self.registry.register(change.next.as_ref())
        })();
        self.recover().map_err(|_| RETRY)?;
        result
    }
    pub fn install(
        &self,
        old: Option<Installed>,
        app: &Path,
        initial: &Path,
        version: &str,
        file: fs::File,
        progress: impl Fn(u32),
    ) -> Result<()> {
        self.boundaries(app, initial)?;
        if self.pending()? || self.registry.checked()? != old {
            return Err(CHANGED.into());
        }
        let mut was_empty = false;
        if let Some(prior) = &old {
            if prior.app != app
                || semver::Version::parse(version).map_err(|_| CHANGED)?
                    <= semver::Version::parse(&prior.version).map_err(|_| CHANGED)?
            {
                return Err("Select a newer version to update Meowtion.".into());
            }
            files::verify(app, &prior.manifest)?;
        } else {
            if !files::empty(app)? {
                return Err(BUSY.into());
            }
            was_empty = app.try_exists().map_err(|_| BUSY)?;
            for i in 0..2 {
                let p = store::link(&self.menu, i);
                files::plain(&p)?;
                if p.try_exists().map_err(|_| BUSY)? {
                    return Err("Existing Start menu shortcuts were found. Keep them safe and resolve the conflict before installing.".into());
                }
            }
        }
        let id = identifier();
        let base = work(app, id)?;
        fs::create_dir_all(app.parent().ok_or(BUSY)?).map_err(|_| BUSY)?;
        fs::create_dir(&base)
            .map_err(|_| "Cannot stage the package here. Choose a writable application folder.")?;
        let pending = base.join("pending");
        let mut staged_hash = None;
        let result = (|| {
            let manifest = files::extract(file, &pending, &progress)?;
            staged_hash = Some(manifest.clone());
            progress(90);
            let mut shortcuts = None;
            let links = if let Some(previous) = &old {
                previous.links.clone()
            } else {
                let pair = store::shortcuts(app, &base)?;
                let hashes = [files::digest(&pair[0][..])?, files::digest(&pair[1][..])?];
                shortcuts = Some(pair);
                hashes
            };
            let next = Installed {
                app: app.to_owned(),
                initial: initial.to_owned(),
                version: version.into(),
                manifest,
                links,
            };
            progress(95);
            self.commit(
                Change {
                    old,
                    next: Some(next),
                    id,
                    was_empty,
                },
                shortcuts,
            )
        })();
        if result.is_err() && self.pending() == Ok(false) {
            if let Some(sum) = staged_hash {
                let _ = files::discard_backup(&pending, &sum);
            }
            let _ = fs::remove_dir(&base);
        }
        result
    }
    pub fn remove(&self, old: Installed) -> Result<()> {
        self.boundaries(&old.app, &old.initial)?;
        if self.pending()? || self.registry.checked()?.as_ref() != Some(&old) {
            return Err(CHANGED.into());
        }
        files::verify(&old.app, &old.manifest)?;
        let id = identifier();
        let base = work(&old.app, id)?;
        fs::create_dir(&base).map_err(|_| FAILED)?;
        self.commit(
            Change {
                old: Some(old),
                next: None,
                id,
                was_empty: false,
            },
            None,
        )
    }
}
fn identifier() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64
}

pub fn desktop() -> Result<Context<'static>> {
    let default_data = crate::profile::default_root()?;
    let data = crate::data_location::selected_root()?.unwrap_or_else(|| default_data.clone());
    Ok(Context {
        registry: &store::User,
        control: crate::data_location::control_root()?,
        menu: store::menu()?,
        data,
        default_data,
    })
}

#[cfg(test)]
#[path = "install_tests.rs"]
mod tests;
