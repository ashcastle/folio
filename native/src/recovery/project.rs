//! Each live project owns a private directory. The only restore target is a
//! fixed local filename. Metadata never grants write access to the original.
use super::*;
use crate::studio::{
    self,
    api::{Editor, ProjectWrite},
};
use std::fs::OpenOptions;

#[derive(Serialize, Deserialize)]
struct Info {
    tool: String,
    name: String,
    extension: String,
}

pub struct Project {
    root: PathBuf,
    lock: Option<File>,
    pub id: &'static str,
    pub name: String,
    pub path: PathBuf,
}

impl Project {
    pub fn create(id: &'static str, name: &str, extension: &str) -> Result<Self> {
        Self::create_in(&directory()?, id, name, extension)
    }
    pub(crate) fn create_in(
        folder: &Path,
        id: &'static str,
        name: &str,
        extension: &str,
    ) -> Result<Self> {
        fs::create_dir_all(folder)?;
        ensure!(folder.symlink_metadata()?.is_dir(), BAD);
        ensure!(studio::is_tool(id) && valid_extension(extension), BAD);
        let mut creator = Builder::new();
        creator.prefix("tab-").rand_bytes(16).suffix(".project");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            creator.permissions(fs::Permissions::from_mode(0o700));
        }
        let tmp = creator.tempdir_in(folder)?;
        let mut lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(tmp.path().join("session"))?;
        lock.try_lock()?;
        let name = if valid_name(name) {
            name.to_owned()
        } else {
            format!("작업.{extension}")
        };
        let info = Info {
            tool: id.to_owned(),
            name: name.clone(),
            extension: extension.to_owned(),
        };
        serde_json::to_writer(&mut lock, &info)?;
        lock.sync_all()?;
        let root = tmp.keep();
        let path = root.join("revision").with_extension(extension);
        Ok(Self {
            root,
            lock: Some(lock),
            path,
            id,
            name,
        })
    }
    pub(super) fn restore(root: &Path) -> Result<Self> {
        ensure!(
            root.symlink_metadata()?.is_dir() && root.extension().is_some_and(|e| e == "project"),
            BAD
        );
        let meta = root.join("session");
        ensure!(meta.symlink_metadata()?.is_file(), BAD);
        let mut lock = OpenOptions::new().read(true).write(true).open(&meta)?;
        lock.try_lock()
            .context("다른 창에서 이 작업을 사용 중입니다.")?;
        ensure!(lock.metadata()?.len() <= HEADER_LIMIT as u64, BAD);
        let info: Info = serde_json::from_reader(&mut lock)?;
        let id = studio::tool_id(&info.tool).context(BAD)?;
        ensure!(
            valid_name(&info.name) && valid_extension(&info.extension),
            BAD
        );
        let path = root.join("revision").with_extension(info.extension);
        ensure!(path.symlink_metadata()?.is_file(), BAD);
        Ok(Self {
            root: root.to_owned(),
            lock: Some(lock),
            path,
            id,
            name: info.name,
        })
    }

    pub fn snapshot(&self, editor: &mut dyn Editor) -> Result<bool> {
        let ext = editor.extension();
        ensure!(
            valid_extension(ext) && self.path.extension().is_some_and(|s| s == ext),
            BAD
        );
        let temp = Builder::new()
            .suffix(&format!(".{ext}"))
            .tempfile_in(&self.root)?
            .into_temp_path();
        // Use the original project title for formats that store a basename.
        // The recovery file itself always goes to the fixed revision path.
        let logical = Path::new(&self.name)
            .file_name()
            .map(|name| self.root.join(name).with_extension(ext))
            .unwrap_or_else(|| self.path.clone());
        if !editor.stage_project(&temp, ProjectWrite::Recovery(&logical))? {
            return Ok(false);
        }
        let meta = temp.symlink_metadata()?;
        ensure!(meta.is_file() && meta.len() > 0, BAD);
        OpenOptions::new().write(true).open(&temp)?.sync_all()?;
        temp.persist(&self.path)?;
        Ok(true)
    }

    pub fn clear(mut self) -> Result<()> {
        // Unpublish first. Even if cleaning up media caches is interrupted the
        // original project must not reappear as an unsolicited draft.
        match fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        self.lock.take();
        fs::remove_dir_all(&self.root)?;
        Ok(())
    }
}
fn valid_extension(s: &str) -> bool {
    (1..=24).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
}
fn valid_name(s: &str) -> bool {
    (1..=1024).contains(&s.len()) && !s.contains(['/', '\\']) && !s.chars().any(char::is_control)
}
impl Drop for Project {
    fn drop(&mut self) {
        if self.lock.is_some() && matches!(self.path.try_exists(), Ok(false)) {
            self.lock.take();
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_project_is_locked_and_cannot_redirect_its_restore_path() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let tab = Project::create_in(root, "solid", "모형.sc", "sc")?;
        let folder = tab.root.clone();
        fs::write(&tab.path, b"archive")?;
        assert!(Candidate::list(root)?.is_empty());
        drop(tab);
        let draft = Candidate::list(root)?.pop().unwrap();
        assert_eq!(draft.name, "모형.sc");
        let Choice::Project(restore) = draft.open()? else {
            panic!()
        };
        assert_eq!(restore.id, "solid");
        assert_eq!(restore.path, folder.join("revision.sc"));
        drop(restore);
        fs::write(
            folder.join("session"),
            br#"{"tool":"solid","extension":"../other","name":"demo.sc"}"#,
        )?;
        assert!(draft.open().is_err());
        assert!(Candidate::list(root)?.is_empty());
        Ok(())
    }
}
