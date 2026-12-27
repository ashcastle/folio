//! Same-process change detection. Timestamps may change when a sync service
//! moves an unchanged document, so compare the content immediately before persist.
use super::{
    document_import, office_package, read_document, validate_document_bytes, DocumentFormat,
    MAX_DOCUMENT_BYTES,
};
use foldhash::quality::{FoldHasher, RandomState};
use std::fs::File;
use std::hash::{BuildHasher, Hasher};
use std::io::Read;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard};

pub(super) const BLOCK: usize = 128 * 1024;

// The UI only echoes this version inside the running app. Share a random seed
// across async workers, never across launches. This detects accidental edits,
// and is independent of file permissions and cryptographic integrity checks.
static VERSION_STATE: LazyLock<RandomState> = LazyLock::new(RandomState::default);

// Only serialize the last version check and rename. A bounded set of locks
// avoids retaining document paths after close or blocking all file writes.
pub(super) fn commit_guard(path: &Path) -> MutexGuard<'static, ()> {
    static LOCKS: [Mutex<()>; 32] = [const { Mutex::new(()) }; 32];
    LOCKS[VERSION_STATE.hash_one(path) as usize % LOCKS.len()]
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn tag(len: usize, hash: FoldHasher<'_>) -> String {
    format!("{len}-{:016x}", hash.finish())
}

pub(super) fn document_version(bytes: &[u8]) -> String {
    let mut hash = VERSION_STATE.build_hasher();
    // Keep the write boundaries identical to the file reader. The Hasher API
    // does not promise equivalence for arbitrary subdivisions of the input.
    for block in bytes.chunks(BLOCK) {
        hash.write(block);
    }
    tag(bytes.len(), hash)
}

pub(super) fn original_matches(path: &Path, expected: &str) -> bool {
    let Ok(before) = path.symlink_metadata() else {
        return false;
    };
    before.is_file() && matches!(compare(path, expected), Ok(true)) && still_current(path, &before)
}

// An external editor may replace the directory entry while we read the old
// descriptor. Fail closed if the file changed during that comparison.
fn still_current(path: &Path, before: &std::fs::Metadata) -> bool {
    let Ok(after) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() {
            return false;
        }
    }
    after.is_file()
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
}

fn compare(path: &Path, expected: &str) -> std::io::Result<bool> {
    let Ok(format) = DocumentFormat::from_path(path) else {
        return Ok(false);
    };
    let text = matches!(
        format,
        DocumentFormat::Csv
            | DocumentFormat::Tsv
            | DocumentFormat::Txt
            | DocumentFormat::Md
            | DocumentFormat::Html
    );
    let package = match format {
        DocumentFormat::Xlsx => Some(office_package::XLSX),
        DocumentFormat::Pptx => Some(office_package::PPTX),
        DocumentFormat::Ods | DocumentFormat::Odp => Some(office_package::OPEN_DOCUMENT),
        _ => None,
    };
    // Keep the original validators for compound-file and legacy formats.
    if !text
        && package.is_none()
        && !matches!(
            format,
            DocumentFormat::Docx | DocumentFormat::Hwpx | DocumentFormat::Odt | DocumentFormat::Pdf
        )
    {
        return Ok(read_document(path).is_ok_and(|bytes| document_version(&bytes) == expected));
    }
    let mut file = File::open(path)?;
    let metadata = file.metadata()?;
    let len = metadata.len();
    if !metadata.is_file()
        || len > MAX_DOCUMENT_BYTES as u64
        || expected
            .split_once('-')
            .and_then(|(n, _)| n.parse::<u64>().ok())
            != Some(len)
    {
        return Ok(false);
    }
    let len = len as usize;
    let mut hash = VERSION_STATE.build_hasher();
    if let Some(rule) = package {
        let valid = rule.check_reader(&mut file, len, |bytes| hash.write(bytes))?;
        return Ok(valid && file.read(&mut [0])? == 0 && tag(len, hash) == expected);
    }
    let mut buffer = vec![0; len.min(BLOCK)];
    if len == 0 && validate_document_bytes(&[], format).is_err() {
        return Ok(false);
    }
    let mut utf16 = None;
    for offset in (0..len).step_by(BLOCK) {
        let block = &mut buffer[..(len - offset).min(BLOCK)];
        file.read_exact(block)?;
        if text {
            let mut payload = &block[..];
            if offset == 0 {
                if let Some((data, little)) = document_import::utf16_payload(block) {
                    utf16 = Some(document_import::Utf16Text::new(little));
                    payload = data;
                }
            }
            let valid = match &mut utf16 {
                Some(stream) => stream.push(payload),
                None => document_import::valid_byte_text(payload),
            };
            if !valid {
                return Ok(false);
            }
        } else if offset == 0 && validate_document_bytes(block, format).is_err() {
            // The supported binary validators inspect at most the first KiB.
            return Ok(false);
        }
        hash.write(block);
    }
    if utf16.is_some_and(|stream| !stream.complete()) {
        return Ok(false);
    }
    // Reject truncation (read_exact above) and growth after the metadata read.
    Ok(file.read(&mut [0])? == 0 && tag(len, hash) == expected)
}

#[cfg(not(target_os = "android"))]
pub(super) async fn persist(
    path: std::path::PathBuf,
    bytes: std::borrow::Cow<'_, [u8]>,
    expected: Option<String>,
) -> Result<String, String> {
    let write = move |data: &[u8]| {
        super::checked_write(&path, data, expected.as_deref())?;
        Ok(document_version(data))
    };
    // A raw IPC body lives until the command completes. On Tauri's multi-thread
    // runtime another worker can take over while this worker writes that slice.
    // A single-thread executor still delegates the write to a blocking worker.
    if matches!(bytes, std::borrow::Cow::Borrowed(_))
        && tokio::runtime::Handle::try_current()
            .is_ok_and(|rt| rt.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        return tokio::task::block_in_place(|| write(&bytes));
    }
    let owned = bytes.into_owned();
    tauri::async_runtime::spawn_blocking(move || write(&owned))
        .await
        .map_err(|_| "문서 저장 작업을 완료하지 못했습니다.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_text_is_consistent_across_alignment_and_control_boundaries() {
        for len in [1, 9, 63, 64, 65, 127, 128, 129, 257] {
            for value in 0..=255u8 {
                let mut bytes = vec![b' '; len];
                bytes[len - 1] = value;
                let ch = char::from(value);
                let valid =
                    value >= 0x80 || !ch.is_control() || matches!(ch, '\t' | '\n' | '\r' | '\u{c}');
                assert_eq!(document_import::valid_byte_text(&bytes), valid);
                bytes.reverse();
                assert_eq!(document_import::valid_byte_text(&bytes), valid);
            }
        }
    }

    #[test]
    fn streamed_versions_recheck_length_content_and_format() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("한글.md");
        for n in [0, 1, 2, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK + 1] {
            let mut data = vec![b'x'; n];
            std::fs::write(&path, &data).unwrap();
            let expected = document_version(&data);
            assert!(original_matches(&path, &expected));
            // An open and the subsequent save may run on different workers.
            std::thread::scope(|scope| {
                let recheck = scope.spawn(|| original_matches(&path, &expected));
                assert!(recheck.join().unwrap());
            });
            if n > 0 {
                data[n - 1] = b'y';
                std::fs::write(&path, &data).unwrap();
                assert!(!original_matches(&path, &expected));
                data[n - 1] = 0;
                std::fs::write(&path, &data).unwrap();
                assert!(!original_matches(&path, &document_version(&data)));
            }
            data.push(b'x');
            std::fs::write(&path, &data).unwrap();
            assert!(!original_matches(&path, &expected));
        }
        for extension in ["docx", "hwpx", "odt", "pdf", "xlsx", "pptx", "hwp"] {
            let path = path.with_extension(extension);
            std::fs::write(&path, b"invalid").unwrap();
            assert!(!original_matches(&path, &document_version(b"invalid")));
        }
    }

    #[test]
    #[cfg(unix)]
    fn same_size_replacement_during_comparison_is_not_a_match() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("원본.md");
        let other = folder.path().join("임시.md");
        std::fs::write(&path, b"old").unwrap();
        let original = path.metadata().unwrap();
        assert!(still_current(&path, &original));
        std::fs::write(&other, b"new").unwrap();
        File::options()
            .write(true)
            .open(&other)
            .unwrap()
            .set_modified(original.modified().unwrap())
            .unwrap();
        std::fs::rename(other, &path).unwrap();
        assert!(!still_current(&path, &original));
    }

    #[test]
    fn concurrent_saves_with_one_base_version_only_commit_once() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap().join("내역.md");
        let data = vec![b'z'; BLOCK * 32];
        std::fs::write(&path, &data).unwrap();
        let version = document_version(&data);
        let start = std::sync::Barrier::new(6);
        let save = |i: u8| {
            start.wait();
            let value = [b'a' + i];
            match super::super::checked_write(&path, &value, Some(&version)) {
                Ok(()) => Some(value),
                Err(reason) => {
                    assert_eq!(reason, super::super::DOCUMENT_CHANGED);
                    None
                }
            }
        };
        let saved = std::thread::scope(|scope| {
            let tasks: Vec<_> = (0..6).map(|i| scope.spawn(move || save(i))).collect();
            tasks
                .into_iter()
                .filter_map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(saved.len(), 1);
        assert_eq!(std::fs::read(&path).unwrap(), saved[0]);
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn version_detects_same_length_edits_across_blocks() {
        let mut input = vec![b'a'; BLOCK * 3 + 11];
        input[BLOCK..2 * BLOCK].fill(b'b');
        let version = document_version(&input);
        for offset in [0, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 3 * BLOCK + 10] {
            input[offset] = b'z';
            assert_ne!(version, document_version(&input));
            input[offset] = if (BLOCK..2 * BLOCK).contains(&offset) {
                b'b'
            } else {
                b'a'
            };
        }
        assert_eq!(version, document_version(&input));
        input[..2 * BLOCK].rotate_left(BLOCK);
        assert_ne!(version, document_version(&input));
    }

    #[test]
    fn utf16_scanner_matches_the_standard_decoder_for_every_unit() {
        for little in [true, false] {
            let encode = if little {
                u16::to_le_bytes
            } else {
                u16::to_be_bytes
            };
            let mut block = [0; 64];
            for pair in block.chunks_exact_mut(2) {
                pair.copy_from_slice(&encode(0xd55c));
            }
            for unit in 0..=u16::MAX {
                let allowed = char::decode_utf16([unit])
                    .next()
                    .unwrap()
                    .is_ok_and(|ch| !ch.is_control() || matches!(ch, '\t' | '\n' | '\r' | '\u{c}'));
                let offset = 2 * (unit as usize % 32);
                block[offset..offset + 2].copy_from_slice(&encode(unit));
                let mut stream = document_import::Utf16Text::new(little);
                assert_eq!(
                    stream.push(&block) && stream.complete(),
                    allowed,
                    "{unit:#x}"
                );
                block[offset..offset + 2].copy_from_slice(&encode(0xd55c));
            }
        }
    }

    #[test]
    fn utf16_split_pairs_truncation_and_controls_match_in_memory_validation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("단위 경계.md");
        for little in [true, false] {
            let encode = if little {
                u16::to_le_bytes
            } else {
                u16::to_be_bytes
            };
            for (last, next, valid) in [
                (0xd800, 0xdc00, true),
                (0xdbff, 0xdfff, true),
                (0xd83d, 0xde80, true),
                (0xd800, 0xd55c, false),
                (0xac00, 0xdc00, false),
                (0xd800, 0xdbff, false),
                (0xd55c, 0x7f, false),
                (0xd55c, 0x9f, false),
                (0xd55c, 0x000a, true),
            ] {
                let mut bytes = encode(0xac00).repeat(BLOCK / 2 + 32);
                bytes[0..2].copy_from_slice(&encode(0xfeff));
                bytes[BLOCK - 2..BLOCK].copy_from_slice(&encode(last));
                bytes[BLOCK..BLOCK + 2].copy_from_slice(&encode(next));
                for (n, accepted) in [
                    (bytes.len(), valid),
                    (BLOCK + 1, false),
                    (BLOCK, last < 0xd800),
                ] {
                    let input = &bytes[..n];
                    std::fs::write(&path, input).unwrap();
                    assert_eq!(document_import::is_text_input(input), accepted);
                    assert_eq!(original_matches(&path, &document_version(input)), accepted);
                }
            }
        }
    }

    #[test]
    fn utf16_pairs_and_binary_prefixes_survive_block_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let mut utf16 = vec![0xff, 0xfe];
        for _ in 0..BLOCK / 2 - 2 {
            utf16.extend_from_slice(&[0x41, 0]);
        }
        utf16.extend_from_slice(&[0x3d, 0xd8, 0x00, 0xde]);
        for (name, bytes) in [
            ("note.md", utf16),
            (
                "표.hwpx",
                [b"PK\x03\x04".as_slice(), &vec![0; BLOCK]].concat(),
            ),
            (
                "test.pdf",
                [b"%PDF-1.7".as_slice(), &vec![0; BLOCK]].concat(),
            ),
        ] {
            let path = dir.path().join(name);
            std::fs::write(&path, &bytes).unwrap();
            assert!(original_matches(&path, &document_version(&bytes)));
        }
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn commands_keep_the_payload_and_reject_concurrent_changes() {
        for (multi, borrowed) in [(true, true), (false, true), (true, false)] {
            let rt = if multi {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .build()
                    .unwrap()
            } else {
                tokio::runtime::Builder::new_current_thread()
                    .build()
                    .unwrap()
            };
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().canonicalize().unwrap().join("테스트.md");
            let content = "한글".repeat(BLOCK);
            let body = if borrowed {
                std::borrow::Cow::Borrowed(content.as_bytes())
            } else {
                std::borrow::Cow::Owned(content.as_bytes().to_vec())
            };
            let version = rt.block_on(persist(path.clone(), body, None)).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), content.as_bytes());
            std::fs::write(&path, b"changed").unwrap();
            let result = rt.block_on(persist(
                path.clone(),
                content.as_bytes().into(),
                Some(version),
            ));
            assert_eq!(result.unwrap_err(), super::super::DOCUMENT_CHANGED);
            assert_eq!(std::fs::read(path).unwrap(), b"changed");
        }
    }
}
