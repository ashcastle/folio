//! Keep the same on-disk schema as existing Folio installations. Only the
//! native side can reopen a file, and only if it is still at its original path.
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
const LIMIT: usize = 12;
#[derive(Serialize, Deserialize)]
pub struct Entry {
    path: PathBuf,
    pub name: String,
    time: u64,
}
impl Entry {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}
#[derive(Default)]
pub struct History {
    pub entries: Vec<Entry>,
    pub drafts: Vec<crate::recovery::Candidate>,
    location: Option<PathBuf>,
}

pub(crate) fn directory() -> Option<PathBuf> {
    let dir = |key| std::env::var_os(key).map(PathBuf::from);
    #[cfg(target_os = "windows")]
    let base = dir("LOCALAPPDATA")?;
    #[cfg(target_os = "macos")]
    let base = dir("HOME")?.join("Library/Application Support");
    #[cfg(target_os = "linux")]
    let base = dir("XDG_DATA_HOME").or_else(|| dir("HOME").map(|p| p.join(".local/share")))?;
    base.is_absolute().then(|| base.join("com.estimate.editor"))
}

impl History {
    pub fn load() -> Self {
        let Some(base) = directory() else {
            return Self::default();
        };
        Self::from_file(base.join("recent-documents.json"))
    }
    fn from_file(file: PathBuf) -> Self {
        let mut entries: Vec<Entry> = match std::fs::symlink_metadata(&file) {
            Ok(m) if m.is_file() && m.len() <= 256 * 1024 => {
                let Some(list) = std::fs::read(&file)
                    .ok()
                    .and_then(|s| serde_json::from_slice(&s).ok())
                else {
                    return Self::default();
                };
                list
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            _ => return Self::default(),
        };
        entries.retain(|e| {
            e.path.is_absolute() && e.path.file_name().is_some_and(|s| s == e.name.as_str())
        });
        entries.truncate(LIMIT);
        Self {
            entries,
            location: Some(file),
            drafts: Vec::new(),
        }
    }
    fn write(&self) -> std::io::Result<()> {
        let Some(file) = &self.location else {
            return Ok(());
        };
        let parent = file.parent().unwrap();
        std::fs::create_dir_all(parent)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        tmp.write_all(&serde_json::to_vec(&self.entries)?)?;
        tmp.persist(file)?;
        Ok(())
    }
    fn resolve(path: &Path) -> Option<PathBuf> {
        let resolved = path.canonicalize().ok()?;
        (resolved == path && resolved.is_file()).then_some(resolved)
    }
    pub fn lookup(&self, index: usize, cx: &gpui::App) -> gpui::Task<Option<PathBuf>> {
        // A recent file can live on a disconnected network drive. Resolve
        // the exact entry picked, even if another file opens in the meantime.
        let path = self.entries.get(index).map(|e| e.path.clone());
        cx.background_executor()
            .spawn(async move { Self::resolve(path.as_deref()?) })
    }
    pub fn record(&mut self, path: &Path) {
        if let Ok(path) = path.canonicalize()
            && path.is_file()
        {
            self.record_opened(path);
        }
    }
    /// A canonical file path already checked by the background launcher.
    pub fn record_opened(&mut self, path: PathBuf) {
        if std::env::temp_dir()
            .canonicalize()
            .is_ok_and(|dir| path.starts_with(dir))
            || !path.is_absolute()
        {
            return;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            return;
        };
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.entries.retain(|e| e.path != path);
        self.entries.insert(0, Entry { path, name, time });
        self.entries.truncate(LIMIT);
        let _ = self.write();
    }
    pub fn forget(&mut self, index: usize) {
        if index < self.entries.len() {
            self.entries.remove(index);
            let _ = self.write();
        }
    }
    pub fn clear(&mut self) {
        self.entries.clear();
        let _ = self.write();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recent_models_cannot_redirect_to_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().canonicalize().unwrap();
        let model = folder.join("부품.solidcraft");
        std::fs::write(&model, b"model").unwrap();
        assert_eq!(History::resolve(&model).as_ref(), Some(&model));
        let moved = folder.join("다른 부품.solidcraft");
        std::fs::rename(&model, &moved).unwrap();
        assert!(History::resolve(&model).is_none());
        assert!(History::resolve(&folder).is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&moved, &model).unwrap();
            assert!(History::resolve(&model).is_none());
        }
    }

    #[test]
    fn remove_history_not_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("문서.md");
        std::fs::write(&path, "원문").unwrap();
        let db = dir.path().join("recent.json");
        let path = path.canonicalize().unwrap();
        std::fs::write(
            &db,
            serde_json::to_vec(&[Entry {
                path: path.clone(),
                name: "문서.md".into(),
                time: 7,
            }])
            .unwrap(),
        )
        .unwrap();
        let mut history = History::from_file(db.clone());
        assert_eq!(
            History::resolve(&history.entries[0].path),
            Some(path.clone())
        );
        history.forget(0);
        assert!(History::from_file(db).entries.is_empty());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "원문");
    }
}
