//! Project files are handled as data. ZIP paths stay in memory and are never
//! resolved against the machine's filesystem, including linked mesh resources.
use super::*;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Cursor, Read, Write},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

pub(super) const LIMIT: usize = 512 * MIB;
pub(super) type Parts = BTreeMap<String, Vec<u8>>;

pub(super) fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub(super) fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}

pub(super) fn safe_name(value: &str) -> String {
    let name: String = value
        .chars()
        .take(120)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_matches([' ', '.']);
    if name.is_empty() {
        "Folio".into()
    } else {
        name.into()
    }
}

pub(super) fn read(path: &Path) -> Result<Vec<u8>> {
    let meta = path.metadata().context("선택한 파일을 확인하세요.")?;
    ensure!(
        meta.is_file() && meta.len() <= LIMIT as u64,
        "512MB 이하의 파일을 선택하세요."
    );
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)?
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        !bytes.is_empty() && bytes.len() <= LIMIT,
        "파일이 비었거나 너무 큽니다."
    );
    Ok(bytes)
}

fn safe_part(path: &str) -> bool {
    path.len() <= 4096
        && !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

pub(super) fn unpack(data: &[u8]) -> Result<Parts> {
    let mut zip = ZipArchive::new(Cursor::new(data)).context("프로젝트를 읽을 수 없습니다.")?;
    ensure!(zip.len() <= 8192, "프로젝트에 파일이 너무 많습니다.");
    let mut remaining = LIMIT as u64;
    let mut parts = Parts::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let key = entry.name();
        ensure!(
            safe_part(key) && !entry.is_symlink() && !entry.encrypted() && !parts.contains_key(key),
            "프로젝트 안의 파일 경로를 확인하세요."
        );
        let size = entry.size();
        ensure!(
            size <= remaining,
            "프로젝트의 압축 해제 크기가 512MB를 넘습니다."
        );
        let mut bytes = Vec::with_capacity(size.min(MIB as u64) as usize);
        (&mut entry).take(size + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 == size, "불완전한 프로젝트 파일입니다.");
        parts.insert(entry.name().to_owned(), bytes);
        remaining -= size;
    }
    Ok(parts)
}

/// Stream batch output so a folder of photos need not be held as a single
/// expanded archive on top of all its originals.
pub(super) struct Writer {
    zip: ZipWriter<File>,
    remaining: usize,
}

impl Writer {
    pub(super) fn create(path: &Path) -> Result<Self> {
        Ok(Self::new(File::create(path)?))
    }
    pub(super) fn new(file: File) -> Self {
        Self {
            zip: ZipWriter::new(file),
            remaining: LIMIT,
        }
    }
    pub(super) fn put(&mut self, name: &str, bytes: &[u8], compress: bool) -> Result<()> {
        ensure!(safe_part(name), "내보낼 파일 이름을 확인하세요.");
        ensure!(
            bytes.len() <= self.remaining,
            "프로젝트가 512MB를 넘습니다. 사진 수나 해상도를 줄여 주세요."
        );
        let method = if compress {
            CompressionMethod::Deflated
        } else {
            CompressionMethod::Stored
        };
        self.zip.start_file(
            name,
            SimpleFileOptions::default().compression_method(method),
        )?;
        self.zip.write_all(bytes)?;
        self.remaining -= bytes.len();
        Ok(())
    }
    pub(super) fn finish(self) -> Result<()> {
        let file = self.zip.finish()?;
        ensure!(
            file.metadata()?.len() <= LIMIT as u64,
            "파일이 512MB를 넘습니다."
        );
        Ok(())
    }
}
