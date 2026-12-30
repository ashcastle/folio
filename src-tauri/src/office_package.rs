//! Bounded central-directory and local-header checks shared by the in-memory
//! import path and the streaming pre-save check. This does not inflate media.
//! The editors are responsible for XML and document validation.
use std::collections::HashSet;
#[cfg(folio_tauri)]
use std::io::{self, Read, Seek, SeekFrom};

pub(super) struct Rule<'r> {
    required: &'r [&'r [u8]],
    reject_vba: bool,
}

pub(super) fn is_zip_package(bytes: &[u8], required: &[&[u8]], reject_vba: bool) -> bool {
    Rule {
        required,
        reject_vba,
    }
    .matches(bytes)
}

#[cfg(folio_tauri)]
pub(super) const XLSX: Rule = Rule {
    required: &[b"[Content_Types].xml", b"xl/workbook.xml"],
    reject_vba: false,
};
#[cfg(folio_tauri)]
pub(super) const PPTX: Rule = Rule {
    required: &[b"[Content_Types].xml", b"ppt/presentation.xml"],
    reject_vba: true,
};
#[cfg(folio_tauri)]
pub(super) const OPEN_DOCUMENT: Rule = Rule {
    required: &[b"mimetype", b"content.xml", b"META-INF/manifest.xml"],
    reject_vba: true,
};

const END_SEARCH: usize = 22 + u16::MAX as usize;

fn word(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as usize)
}

fn dword(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

struct Directory {
    offset: usize,
    size: usize,
    count: usize,
}

impl Directory {
    fn locate(tail: &[u8], total: usize) -> Option<Self> {
        let end = (tail.len().saturating_sub(END_SEARCH)..=tail.len().checked_sub(22)?)
            .rev()
            .find(|&i| {
                tail[i..].starts_with(b"PK\x05\x06")
                    && word(tail, i + 20).is_some_and(|n| i + 22 + n == tail.len())
            })?;
        let record = &tail[end..];
        if word(record, 4)? != 0 || word(record, 6)? != 0 {
            return None;
        }
        let count = word(record, 10)?;
        let size = dword(record, 12)?;
        let offset = dword(record, 16)?;
        if count == 0
            || count == 65535
            || count != word(record, 8)?
            || offset.checked_add(size)? != total.checked_sub(record.len())?
            || count > size / 46
        {
            return None;
        }
        Some(Self {
            offset,
            size,
            count,
        })
    }

    // Emit borrowed entries. Import can check each one immediately. Streaming
    // callers sort by disk offset because directories may list files in any order.
    fn visit<'a>(
        &self,
        bytes: &'a [u8],
        rule: &Rule<'_>,
        mut accept: impl FnMut(Entry<'a>) -> bool,
    ) -> Option<bool> {
        let mut remaining = bytes.get(..self.size)?;
        let mut names = HashSet::with_capacity(self.count);
        for _ in 0..self.count {
            if !remaining.starts_with(b"PK\x01\x02")
                || word(remaining, 8)? & 1 != 0
                || word(remaining, 34)? != 0
            {
                return None;
            }
            let name_end = 46 + word(remaining, 28)?;
            let name = remaining.get(46..name_end)?;
            if rule.reject_vba
                && name
                    .rsplit(|b| *b == b'/')
                    .next()?
                    .eq_ignore_ascii_case(b"vbaProject.bin")
            {
                return None;
            }
            let entry = Entry {
                name,
                offset: dword(remaining, 42)?,
                compressed: dword(remaining, 20)?,
            };
            if entry.offset >= self.offset || !names.insert(name) || !accept(entry) {
                return None;
            }
            remaining = remaining.get(name_end + word(remaining, 30)? + word(remaining, 32)?..)?;
        }
        Some(remaining.is_empty() && rule.required.iter().all(|part| names.contains(part)))
    }
}

struct Entry<'a> {
    name: &'a [u8],
    offset: usize,
    compressed: usize,
}

impl Entry<'_> {
    fn matches(&self, local: &[u8], directory: usize) -> bool {
        let Some(extra) = word(local, 28) else {
            return false;
        };
        local.starts_with(b"PK\x03\x04")
            && word(local, 26) == Some(self.name.len())
            && local[30..].starts_with(self.name)
            && self
                .offset
                .checked_add(30 + self.name.len() + extra)
                .and_then(|start| start.checked_add(self.compressed))
                .is_some_and(|end| end <= directory)
    }
}

impl Rule<'_> {
    pub(super) fn matches(&self, bytes: &[u8]) -> bool {
        let Some(dir) = Directory::locate(bytes, bytes.len()) else {
            return false;
        };
        dir.visit(&bytes[dir.offset..], self, |e| {
            e.matches(&bytes[e.offset..], dir.offset)
        }) == Some(true)
    }

    /// Recheck an already size-bounded original without a second document-sized
    /// allocation. Feed exactly the same blocks to the version check as on open.
    #[cfg(folio_tauri)]
    pub(super) fn check_reader(
        &self,
        reader: &mut (impl Read + Seek),
        len: usize,
        mut consume: impl FnMut(&[u8]),
    ) -> io::Result<bool> {
        use super::document_io::BLOCK;
        // One header plus the longest possible name fits in the next block.
        const { assert!(BLOCK >= 30 + u16::MAX as usize) };
        let mut start = if len <= 4 * BLOCK { 0 } else { len - BLOCK };
        reader.seek(SeekFrom::Start(start as u64))?;
        let mut tail = vec![0; len - start];
        reader.read_exact(&mut tail)?;
        if start == 0 {
            for block in tail.chunks(BLOCK) {
                consume(block);
            }
            return Ok(self.matches(&tail));
        }
        let Some(dir) = Directory::locate(&tail, len) else {
            return Ok(false);
        };
        if dir.offset < start {
            // Very large directories would otherwise require both the original
            // bytes and a large table of entries. Keep the in-memory path there.
            if len - dir.offset > 1024 * 1024 {
                reader.rewind()?;
                let mut bytes = vec![0; len];
                reader.read_exact(&mut bytes)?;
                for block in bytes.chunks(BLOCK) {
                    consume(block);
                }
                return Ok(self.matches(&bytes));
            }
            start = dir.offset;
            reader.seek(SeekFrom::Start(start as u64))?;
            // Keep the original end record. The full tail is compared again
            // during the pass below to reject a directory change between reads.
            let prefix = len - start - tail.len();
            let mut extended = vec![0; len - start];
            reader.read_exact(&mut extended[..prefix])?;
            extended[prefix..].copy_from_slice(&tail);
            tail = extended;
        }
        let mut entries = Vec::with_capacity(dir.count);
        if dir.visit(&tail[dir.offset - start..], self, |entry| {
            entries.push(entry);
            true
        }) != Some(true)
        {
            return Ok(false);
        }
        entries.sort_unstable_by_key(|e| e.offset);
        let mut entries = entries.iter().peekable();
        reader.rewind()?;
        let mut window = vec![0; BLOCK * 2];
        let mut carried = 0;
        for base in (0..len).step_by(BLOCK) {
            let size = BLOCK.min(len - base);
            reader.read_exact(&mut window[carried..size])?;
            let mut filled = size;
            while let Some(entry) = entries.next_if(|e| e.offset < base + size) {
                let at = entry.offset - base;
                if at + 30 + entry.name.len() > filled {
                    let through = window.len().min(len - base);
                    reader.read_exact(&mut window[filled..through])?;
                    filled = through;
                }
                if !entry.matches(&window[at..filled], dir.offset) {
                    return Ok(false);
                }
            }
            let overlap = start.max(base);
            if overlap < base + size
                && window[overlap - base..size] != tail[overlap - start..base + size - start]
            {
                return Ok(false);
            }
            consume(&window[..size]);
            carried = filled - size;
            if carried > 0 {
                window.copy_within(size..filled, 0);
            }
        }
        Ok(entries.next().is_none())
    }
}

#[cfg(all(test, folio_tauri))]
mod tests {
    use super::*;
    use crate::document_io::{document_version, original_matches, BLOCK};
    use crate::tests::office_zip_fixture;
    use std::io::Cursor;

    // Place a local header and a long filename across a read boundary.
    // Change the directory order to exercise differing local / central order.
    fn crossing(at: usize, long: bool) -> Vec<u8> {
        let a = b"[Content_Types].xml";
        let b: &[u8] = b"xl/workbook.xml";
        let name = vec![b'x'; if long { 65535 } else { 19 }];
        let names: [&[u8]; 3] = [a, b, &name];
        let mut zip = office_zip_fixture(&names);
        let local: usize = names.iter().map(|n| n.len() + 30).sum();
        let mut dir = zip.split_off(local);
        let third = zip.split_off(60 + a.len() + b.len());
        let padding = at - zip.len();
        zip[18..22].copy_from_slice(&(padding as u32).to_le_bytes());
        zip[22..26].copy_from_slice(&(padding as u32).to_le_bytes());
        let entry = 92 + a.len() + b.len();
        let second = 46 + a.len();
        dir[second + 20..second + 24].copy_from_slice(&(padding as u32).to_le_bytes());
        dir[second + 24..second + 28].copy_from_slice(&(padding as u32).to_le_bytes());
        dir[entry + 42..entry + 46].copy_from_slice(&(at as u32).to_le_bytes());
        zip.resize(at, 0x41);
        zip.extend(third);
        let end = dir.len() - 22;
        dir[..end].rotate_left(entry);
        dir[end + 16..end + 20].copy_from_slice(&(zip.len() as u32).to_le_bytes());
        if long {
            dir[end + 20..].copy_from_slice(&65535u16.to_le_bytes());
            dir.resize(dir.len() + 65535, 0x20);
        }
        zip.extend(dir);
        zip
    }

    fn checked(rule: &Rule<'_>, bytes: &[u8]) -> bool {
        let mut read = 0;
        let ok = rule
            .check_reader(&mut Cursor::new(bytes), bytes.len(), |block| {
                assert_eq!(block.len(), BLOCK.min(bytes.len() - read));
                assert_eq!(block, &bytes[read..read + block.len()]);
                read += block.len();
            })
            .unwrap();
        if ok {
            assert_eq!(read, bytes.len());
        }
        assert_eq!(ok, rule.matches(bytes));
        ok
    }

    #[test]
    fn split_local_headers_names_comments_and_reordered_directory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("그림.xlsx");
        for long in [false, true] {
            for delta in [0, 1, 28, 30, 36, 65_530] {
                let at = 6 * BLOCK - delta;
                let mut zip = crossing(at, long);
                assert!(checked(&XLSX, &zip));
                std::fs::write(&path, &zip).unwrap();
                let original = document_version(&zip);
                assert!(original_matches(&path, &original));
                zip[3 * BLOCK] ^= 1;
                std::fs::write(&path, &zip).unwrap();
                assert!(checked(&XLSX, &zip));
                assert!(!original_matches(&path, &original));
                for offset in [at, at + 26, at + 30] {
                    zip[offset] ^= 1;
                    assert!(!checked(&XLSX, &zip));
                    zip[offset] ^= 1;
                }
                zip[at + 28..at + 30].copy_from_slice(&1u16.to_le_bytes());
                assert!(!checked(&XLSX, &zip));
                std::fs::write(&path, &zip).unwrap();
                assert!(!original_matches(&path, &document_version(&zip)));
            }
        }
    }

    #[test]
    fn both_paths_require_the_format_parts_and_reject_duplicate_names() {
        for rule in [XLSX, PPTX, OPEN_DOCUMENT] {
            let mut large = vec![b'a'; 60000];
            for count in [0, 5, 19] {
                let fillers: Vec<_> = (0..count)
                    .map(|i| {
                        large[0] = b'A' + i;
                        large.clone()
                    })
                    .collect();
                let mut parts = rule.required.to_vec();
                parts.extend(fillers.iter().map(Vec::as_slice));
                assert!(checked(&rule, &office_zip_fixture(&parts)));
                parts.push(rule.required[0]);
                assert!(!checked(&rule, &office_zip_fixture(&parts)));
                parts.pop();
                parts.push(b"subdir/VbaProject.bin");
                assert_eq!(
                    checked(&rule, &office_zip_fixture(&parts)),
                    !rule.reject_vba
                );
                parts.pop();
                parts.remove(0);
                assert!(!checked(&rule, &office_zip_fixture(&parts)));
            }
        }
    }

    #[test]
    fn directory_is_compared_against_the_same_bytes_hashed_during_the_pass() {
        struct Changed(Cursor<Vec<u8>>);
        impl Read for Changed {
            fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
                self.0.read(data)
            }
        }
        impl Seek for Changed {
            fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
                if pos == SeekFrom::Start(0) {
                    *self.0.get_mut().last_mut().unwrap() ^= 1;
                }
                self.0.seek(pos)
            }
        }
        let zip = crossing(5 * BLOCK - 1, true);
        let len = zip.len();
        assert!(checked(&XLSX, &zip));
        assert!(!XLSX
            .check_reader(&mut Changed(Cursor::new(zip)), len, |_| {})
            .unwrap());
    }
}
