//! Per-tool palette preferences. Never persist control captions, field contents
//! or command arguments. The caller chooses static IDs and checks availability
//! again at dispatch; a key in this file grants no permission to run it.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, ErrorKind, Read},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 256 * 1024;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Personal {
    pub(super) favorites: Vec<String>,
    pub(super) recent: Vec<String>,
    pub(super) sequences: Vec<Sequence>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sequence {
    pub(super) title: String,
    pub(super) steps: Vec<String>,
}

pub(super) fn valid_key(key: &str) -> bool {
    key.len() <= 96
        && key
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-:".contains(&b))
        && !key.contains("..")
}

fn valid_sequence(title: &str, steps: &[String]) -> bool {
    !title.is_empty()
        && title.trim() == title
        && title.chars().count() <= 60
        && !title.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        && (1..=32).contains(&steps.len())
        && steps.iter().all(|s| valid_key(s))
}

fn check() -> bool {
    cfg!(test) || std::env::args_os().any(|a| a == "--native-check")
}

fn path(dir: &Path, tool: &str) -> io::Result<PathBuf> {
    if !crate::studio::is_tool(tool) || !dir.is_absolute() {
        return Err(ErrorKind::InvalidInput.into());
    }
    if !fs::symlink_metadata(dir)?.is_dir() {
        return Err(ErrorKind::InvalidData.into());
    }
    let file = dir.join(format!("commands-{tool}.json"));
    match fs::symlink_metadata(&file) {
        Ok(m) if !m.is_file() || m.len() > MAX_BYTES => Err(ErrorKind::InvalidData.into()),
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
        _ => Ok(file),
    }
}

impl Personal {
    pub(super) fn read(tool: &str) -> Self {
        if check() {
            return Self::default();
        }
        crate::history::directory()
            .and_then(|d| Self::load(&d, tool).ok())
            .unwrap_or_default()
    }

    pub(super) fn save(&self, tool: &str) -> io::Result<()> {
        if check() {
            return Ok(());
        }
        let dir = crate::history::directory().ok_or(ErrorKind::NotFound)?;
        fs::create_dir_all(&dir)?;
        self.store(&dir, tool)
    }

    fn validate(&self) -> io::Result<()> {
        let list = |items: &[String], limit| {
            items.len() <= limit
                && items
                    .iter()
                    .enumerate()
                    .all(|(i, k)| valid_key(k) && !items[..i].contains(k))
        };
        if list(&self.favorites, 28)
            && list(&self.recent, 12)
            && self.sequences.len() <= 48
            && self
                .sequences
                .iter()
                .all(|s| valid_sequence(&s.title, &s.steps))
        {
            Ok(())
        } else {
            Err(ErrorKind::InvalidData.into())
        }
    }

    fn load(dir: &Path, tool: &str) -> io::Result<Self> {
        let mut data = vec![];
        fs::File::open(path(dir, tool)?)?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut data)?;
        if data.len() as u64 > MAX_BYTES {
            return Err(ErrorKind::InvalidData.into());
        }
        let p: Self = serde_json::from_slice(&data)?;
        p.validate()?;
        Ok(p)
    }

    fn store(&self, dir: &Path, tool: &str) -> io::Result<()> {
        self.validate()?;
        let file = path(dir, tool)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut tmp, self)?;
        tmp.persist(file)?;
        Ok(())
    }

    pub(super) fn toggle(&mut self, key: &str) -> bool {
        if let Some(i) = self.favorites.iter().position(|k| k == key) {
            self.favorites.remove(i);
        } else if self.favorites.len() < 28 && valid_key(key) {
            self.favorites.insert(0, key.into());
        } else {
            return false;
        }
        true
    }

    pub(super) fn used(&mut self, key: &str) {
        if valid_key(key) {
            self.recent.retain(|k| k != key);
            self.recent.insert(0, key.into());
            self.recent.truncate(12);
        }
    }

    pub(super) fn add(&mut self, title: &str, steps: &[String]) -> bool {
        let title = title.trim();
        if self.sequences.len() >= 48 || !valid_sequence(title, steps) {
            return false;
        }
        self.sequences.insert(
            0,
            Sequence {
                title: title.into(),
                steps: steps.to_vec(),
            },
        );
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palette_limits_and_recency() {
        let mut p = Personal::default();
        for i in 0..28 {
            let k = format!("action-{i}");
            assert!(p.toggle(&k));
            p.used(&k);
        }
        assert!(!p.toggle("zoom+"));
        assert!(p.toggle("action-3") && p.toggle("zoom+"));
        p.used("action-18");
        assert_eq!(p.recent.len(), 12);
        assert_eq!(&p.recent[..2], ["action-18", "action-27"]);
        assert_eq!(p.recent[11], "action-16");
        let steps = vec!["edit.duplicate".into(); 32];
        assert!(!p.add(" ", &steps) && !p.add(&"한".repeat(61), &steps));
        assert!(!p.add("x", &vec!["a".into(); 33]));
        assert!(!p.add("x", &["a".into(), "../private".into()]));
        for i in 0..48 {
            assert!(p.add(&i.to_string(), &steps));
        }
        assert!(!p.add("x", &steps));
        assert!(p.validate().is_ok());
    }

    #[test]
    fn personal_files_are_isolated_and_checked() -> io::Result<()> {
        let tmp = tempfile::tempdir()?;
        let d = tmp.path();
        let mut p = Personal::default();
        p.toggle("format.bold");
        p.store(d, "word")?;
        p.used("align:left");
        assert!(p.add("  복제  ", &["copy".into(), "copy".into()]));
        p.store(d, "word")?;
        let q = Personal::load(d, "word")?;
        assert_eq!(q.sequences[0].title, "복제");
        assert_eq!(q.sequences[0].steps, ["copy", "copy"]);
        assert_eq!(q.favorites, ["format.bold"]);
        assert_eq!(q.recent, ["align:left"]);
        assert!(Personal::load(d, "deck").is_err());
        assert!(p.store(d, "../deck").is_err());
        let file = path(d, "deck")?;
        fs::write(&file, br#"{"recent":["/tmp/file"]}"#)?;
        assert!(Personal::load(d, "deck").is_err());
        #[cfg(unix)]
        {
            fs::remove_file(&file)?;
            std::os::unix::fs::symlink(path(d, "word")?, &file)?;
            assert!(Personal::load(d, "deck").is_err() && p.store(d, "deck").is_err());
        }
        Ok(())
    }
}
