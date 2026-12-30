//! One guarded atomic replacement path for every kind of tab. Projects can be
//! larger than memory. Retain a digest, never an extra in-memory copy.
use anyhow::{Context, Result, ensure};
use std::{
    fs::{File, Metadata},
    io::Read,
    path::Path,
    sync::Mutex,
};
use tempfile::TempPath;

const CHANGED: &str = "다른 앱에서 원본을 변경했습니다. 다른 이름으로 저장하세요.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Fingerprint {
    len: u64,
    sha: [u8; 32],
}
impl Fingerprint {
    pub fn bytes(bytes: &[u8]) -> Self {
        use sha2::{Digest, Sha256};
        Self {
            len: bytes.len() as u64,
            sha: Sha256::digest(bytes).into(),
        }
    }
    pub fn read(path: &Path) -> Result<Self> {
        let meta = path.symlink_metadata()?;
        ensure!(meta.is_file(), "일반 파일만 열 수 있습니다.");
        let source = File::open(path)?;
        let hash = Self::stream(&source, meta.len())?;
        check_entry(path, &meta)?;
        Ok(hash)
    }
    fn stream(source: &File, len: u64) -> Result<Self> {
        #[cfg(any(target_arch = "x86_64", windows))]
        let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
        #[cfg(not(any(target_arch = "x86_64", windows)))]
        use sha2::{Digest, Sha256};
        #[cfg(not(any(target_arch = "x86_64", windows)))]
        let mut hash = Sha256::new();
        let mut bytes = vec![0u8; 128 * 1024];
        let mut input = source.take(len.saturating_add(1));
        loop {
            let count = input.read(&mut bytes)?;
            if count == 0 {
                break;
            }
            hash.update(&bytes[..count]);
        }
        ensure!(input.limit() == 1, CHANGED);
        #[cfg(any(target_arch = "x86_64", windows))]
        let sha = hash.finish().as_ref().try_into().unwrap();
        #[cfg(not(any(target_arch = "x86_64", windows)))]
        let sha = hash.finalize().into();
        Ok(Self { len, sha })
    }
}
pub fn check_entry(path: &Path, before: &Metadata) -> Result<()> {
    let after = path.symlink_metadata()?;
    ensure!(
        after.is_file()
            && before.is_file()
            && after.len() == before.len()
            && after.modified().ok() == before.modified().ok()
            && after.permissions() == before.permissions(),
        CHANGED
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            after.dev() == before.dev()
                && after.ino() == before.ino()
                && after.ctime() == before.ctime()
                && after.ctime_nsec() == before.ctime_nsec(),
            CHANGED
        );
    }
    Ok(())
}
pub fn check_source(path: &Path, before: &Metadata, expected: Fingerprint) -> Result<File> {
    ensure!(before.len() == expected.len, CHANGED);
    let source = File::open(path).context("원본을 확인할 수 없습니다.")?;
    #[cfg(unix)]
    source
        .try_lock()
        .context("다른 작업에서 이 파일을 저장하고 있습니다.")?;
    ensure!(
        Fingerprint::stream(&source, before.len())? == expected,
        CHANGED
    );
    check_entry(path, before)?;
    Ok(source)
}

pub fn commit(temp: TempPath, path: &Path, previous: Option<Fingerprint>) -> Result<()> {
    ensure!(
        temp.symlink_metadata()?.is_file(),
        "저장 파일을 확인하세요."
    );
    let file = File::options().write(true).open(&temp)?;
    if let Some(original) = previous {
        let meta = path.symlink_metadata()?;
        ensure!(meta.is_file(), "원본 경로가 바뀌었습니다.");
        ensure!(
            !meta.permissions().readonly(),
            "읽기 전용 파일은 새 이름으로 저장하세요."
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::{MetadataExt, PermissionsExt};
            ensure!(
                meta.nlink() == 1,
                "하드 링크가 있는 파일은 새 이름으로 저장하세요."
            );
            file.set_permissions(std::fs::Permissions::from_mode(meta.mode() & 0o777))?;
        }
        file.sync_all()?;
        drop(file);
        // Serialize the final validation and replacement even across different editors.
        static COMMIT: Mutex<()> = Mutex::new(());
        let _guard = COMMIT.lock().unwrap_or_else(|e| e.into_inner());
        let _lock = check_source(path, &meta, original)?;
        #[cfg(not(unix))]
        drop(_lock);
        temp.persist(path)?;
    } else {
        file.sync_all()?;
        drop(file);
        temp.persist_noclobber(path)
            .context("같은 이름이 있거나 쓰기 권한이 없습니다. 다른 이름으로 저장하세요.")?;
    }
    Ok(())
}
