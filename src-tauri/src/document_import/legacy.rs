//! Validate legacy inputs before invoking a macOS conversion engine.
use super::is_rtf_input;
#[cfg(target_os = "macos")]
use super::DocumentFormat;
#[cfg(target_os = "macos")]
use crate::native_conversion::preflight_odf;
use crate::native_conversion::{
    bad, u16_at, u32_at, EXTERNAL, INVALID, MAX_ENTRIES, MAX_EXPANDED, PROTECTED,
};
use std::io::{Cursor, Read};
use std::io::{Seek, SeekFrom};

struct DocInspection<'a> {
    cursor: Cursor<std::borrow::Cow<'a, [u8]>>,
    changed_sector: Option<std::ops::Range<u64>>,
    opened: std::rc::Rc<std::cell::Cell<bool>>,
}
impl Read for DocInspection<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let at = self.cursor.position();
        if self.opened.get()
            && self
                .changed_sector
                .as_ref()
                .is_some_and(|r| at < r.end && at.saturating_add(buf.len() as u64) > r.start)
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "MiniFAT overlaps a document stream",
            ));
        }
        self.cursor.read(buf)
    }
}
impl Seek for DocInspection<'_> {
    fn seek(&mut self, position: SeekFrom) -> std::io::Result<u64> {
        self.cursor.seek(position)
    }
}

fn open_doc_compound(bytes: &[u8]) -> Result<cfb::CompoundFile<DocInspection<'_>>, String> {
    let opened = std::rc::Rc::new(std::cell::Cell::new(false));
    let options = cfb::OpenOptions::new().max_buffer_size(64 * 1024);
    if let Ok(file) = options.open_with(DocInspection {
        cursor: Cursor::new(std::borrow::Cow::Borrowed(bytes)),
        changed_sector: None,
        opened: opened.clone(),
    }) {
        return Ok(file);
    }
    // macOS textutil writes one unused, zero-filled MiniFAT sector even though
    // every nonempty stream uses normal FAT sectors. Normalize only that known
    // unused metadata in an inspection copy. The converter still gets the exact
    // original bytes, and any real small stream makes this path ineligible.
    if u16_at(bytes, 26)? != 3
        || u16_at(bytes, 30)? != 9
        || u32_at(bytes, 56)? != 4096
        || u32_at(bytes, 64)? != 1
        || u32_at(bytes, 72)? != 0
    {
        return bad();
    }
    let offset = u32_at(bytes, 60)?
        .checked_add(1)
        .and_then(|n| n.checked_mul(512))
        .ok_or(INVALID)?;
    let end = offset.checked_add(512).ok_or(INVALID)?;
    // The single repaired MiniFAT may not also be a normal FAT sector. Extended
    // DIFAT is intentionally outside this narrow producer-compatibility path.
    for at in (76..512).step_by(4) {
        if u32_at(bytes, at)? == u32_at(bytes, 60)? {
            return bad();
        }
    }
    if !bytes
        .get(offset..end)
        .ok_or(INVALID)?
        .iter()
        .all(|&b| b == 0)
    {
        return bad();
    }
    let mut inspection = bytes.to_vec();
    inspection[offset..end].fill(0xff);
    let file = cfb::OpenOptions::new()
        .max_buffer_size(64 * 1024)
        .open_with(DocInspection {
            cursor: Cursor::new(std::borrow::Cow::Owned(inspection)),
            changed_sector: Some(offset as u64..end as u64),
            opened: opened.clone(),
        })
        .map_err(|_| INVALID)?;
    let entries: Vec<_> = file.walk().take(MAX_ENTRIES + 1).collect();
    if entries.len() > MAX_ENTRIES
        || entries
            .iter()
            .any(|e| e.is_stream() && !e.is_empty() && e.len() < 4096)
    {
        return bad();
    }
    // All later stream reads reject this changed sector. Thus WordDocument and
    // the protection-bearing Table bytes are exactly the original bytes.
    opened.set(true);
    Ok(file)
}

// Check the binary Word protection metadata before either converter sees it.
// Word97+ FIB/DOP locations follow MS-DOC FibBase/FibRgFcLcb97/DopBase.
fn preflight_doc(bytes: &[u8]) -> Result<(), String> {
    let mut file = open_doc_compound(bytes)?;
    let entries: Vec<_> = file.walk().take(MAX_ENTRIES + 1).collect();
    if entries.len() > MAX_ENTRIES {
        return bad();
    }
    let mut total = 0usize;
    let mut streams = std::collections::HashMap::new();
    for entry in entries {
        let name = entry.name().to_ascii_lowercase();
        if name.contains("vba")
            || matches!(
                name.as_str(),
                "macros"
                    | "objectpool"
                    | "_signatures"
                    | "\u{5}digitalsignature"
                    | "\u{6}dataspaces"
                    | "encryptioninfo"
                    | "encryptedpackage"
            )
        {
            return Err(PROTECTED.into());
        }
        if !entry.is_stream() {
            continue;
        }
        let length = usize::try_from(entry.len()).map_err(|_| INVALID)?;
        total = total.checked_add(length).ok_or(INVALID)?;
        if length > crate::MAX_DOCUMENT_BYTES || total > MAX_EXPANDED {
            return bad();
        }
        if entry.path().parent() == Some(std::path::Path::new("/"))
            && matches!(name.as_str(), "worddocument" | "0table" | "1table")
        {
            let mut data = Vec::new();
            file.open_stream(entry.path())
                .map_err(|_| INVALID)?
                .take(length as u64 + 1)
                .read_to_end(&mut data)
                .map_err(|_| INVALID)?;
            if data.len() != length {
                return bad();
            }
            streams.insert(name, data);
        }
    }
    let document = streams.get("worddocument").ok_or(INVALID)?;
    if u16_at(document, 0)? != 0xa5ec || u16_at(document, 2)? < 0xc1 {
        return Err(
            "Word 97 이후 형식의 DOC 파일만 가져올 수 있습니다. DOCX 사본을 사용해 주세요.".into(),
        );
    }
    let flags = u16_at(document, 10)?;
    if flags & 0x0900 != 0 {
        return Err(PROTECTED.into());
    }
    let table = streams
        .get(if flags & 0x0200 != 0 {
            "1table"
        } else {
            "0table"
        })
        .ok_or(INVALID)?;
    let at = 34usize
        .checked_add(u16_at(document, 32)?.checked_mul(2).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    let at = at
        .checked_add(2)
        .and_then(|n| n.checked_add(u16_at(document, at).ok()?.checked_mul(4)?))
        .ok_or(INVALID)?;
    if u16_at(document, at)? < 32 {
        return bad();
    }
    let pair = at.checked_add(2 + 31 * 8).ok_or(INVALID)?;
    let offset = u32_at(document, pair)?;
    let length = u32_at(document, pair + 4)?;
    let dop = table
        .get(offset..offset.checked_add(length).ok_or(INVALID)?)
        .ok_or(INVALID)?;
    if dop.len() < 84 {
        return bad();
    }
    if dop[6] & 0x10 != 0 || dop[7] & 0x62 != 0 {
        return Err(PROTECTED.into());
    }
    Ok(())
}

fn check_rtf_field(bytes: &[u8]) -> Result<(), String> {
    let bytes = bytes.trim_ascii_start();
    // Word table formulas only calculate local values/bookmark references.
    // Any nested field still passes the same independent fldinst check.
    if bytes.starts_with(b"=") {
        return Ok(());
    }
    let count = bytes.iter().take_while(|b| b.is_ascii_alphabetic()).count();
    let command = std::str::from_utf8(&bytes[..count])
        .map_err(|_| INVALID)?
        .to_ascii_uppercase();
    // Unrecognized or encoded instructions fail closed. Ordinary Unicode body
    // text and pictures are unaffected; no complete RTF rendering parser is needed.
    if command == "HYPERLINK" {
        let value = bytes[count..].trim_ascii_start();
        let bookmark = value
            .strip_prefix(br"\\l")
            .or_else(|| value.strip_prefix(br"\l"));
        let (value, local) =
            if bookmark.is_some_and(|v| v.first().is_some_and(u8::is_ascii_whitespace)) {
                (bookmark.ok_or(EXTERNAL)?.trim_ascii_start(), true)
            } else {
                (value, false)
            };
        let value = value.strip_prefix(b"\"").ok_or(EXTERNAL)?;
        let end = value.iter().position(|&b| b == b'"').ok_or(EXTERNAL)?;
        if value[..end].contains(&b'\\') {
            return Err(EXTERNAL.into());
        }
        if local || value[..end].starts_with(b"#") {
            return Ok(());
        }
        let url = tauri::Url::parse(std::str::from_utf8(&value[..end]).map_err(|_| EXTERNAL)?)
            .map_err(|_| EXTERNAL)?;
        return if matches!(url.scheme(), "https" | "http" | "mailto") {
            Ok(())
        } else {
            Err(EXTERNAL.into())
        };
    }
    if !matches!(
        command.as_str(),
        "PAGE"
            | "NUMPAGES"
            | "SECTION"
            | "SECTIONPAGES"
            | "DATE"
            | "TIME"
            | "CREATEDATE"
            | "SAVEDATE"
            | "PRINTDATE"
            | "AUTHOR"
            | "TITLE"
            | "SUBJECT"
            | "KEYWORDS"
            | "FILENAME"
            | "REF"
            | "PAGEREF"
            | "SEQ"
            | "TOC"
            | "INDEX"
            | "SYMBOL"
            | "FORMTEXT"
            | "FORMCHECKBOX"
            | "FORMDROPDOWN"
    ) {
        return Err(PROTECTED.into());
    }
    Ok(())
}

fn preflight_rtf(bytes: &[u8]) -> Result<(), String> {
    let bytes = bytes
        .strip_prefix(&[0xef, 0xbb, 0xbf])
        .unwrap_or(bytes)
        .trim_ascii();
    if !is_rtf_input(bytes) {
        return bad();
    }
    let mut at = 0usize;
    let mut depth = 0usize;
    let mut controls = 0usize;
    while at < bytes.len() {
        match bytes[at] {
            b'{' => {
                depth += 1;
                if depth > 256 {
                    return bad();
                }
                at += 1;
            }
            b'}' => {
                depth = depth.checked_sub(1).ok_or(INVALID)?;
                at += 1;
                if depth == 0 && !bytes[at..].trim_ascii().is_empty() {
                    return bad();
                }
            }
            b'\\' => {
                at += 1;
                let first = *bytes.get(at).ok_or(INVALID)?;
                if !first.is_ascii_alphabetic() {
                    at += if first == b'\'' { 3 } else { 1 };
                    if at > bytes.len() {
                        return bad();
                    }
                    continue;
                }
                let start = at;
                while bytes.get(at).is_some_and(u8::is_ascii_alphabetic) {
                    at += 1;
                }
                controls += 1;
                if controls > 1_000_000 || at - start > 64 {
                    return bad();
                }
                let name = std::str::from_utf8(&bytes[start..at])
                    .map_err(|_| INVALID)?
                    .to_ascii_lowercase();
                let number_start = at;
                if bytes.get(at) == Some(&b'-') {
                    at += 1;
                }
                while bytes.get(at).is_some_and(u8::is_ascii_digit) {
                    at += 1;
                }
                let number = if at > number_start {
                    Some(
                        std::str::from_utf8(&bytes[number_start..at])
                            .map_err(|_| INVALID)?
                            .parse::<i64>()
                            .map_err(|_| INVALID)?,
                    )
                } else {
                    None
                };
                if bytes.get(at) == Some(&b' ') {
                    at += 1;
                }
                if name == "bin" {
                    let length = usize::try_from(number.ok_or(INVALID)?).map_err(|_| INVALID)?;
                    at = at.checked_add(length).ok_or(INVALID)?;
                    if at > bytes.len() {
                        return bad();
                    }
                    continue;
                }
                if matches!(
                    name.as_str(),
                    "object"
                        | "objdata"
                        | "objemb"
                        | "objlink"
                        | "objautlink"
                        | "objocx"
                        | "ffentrymcr"
                        | "ffexitmcr"
                        | "password"
                        | "passwordhash"
                        | "writereservation"
                        | "writereservhash"
                ) {
                    return Err(PROTECTED.into());
                }
                if matches!(
                    name.as_str(),
                    "formprot"
                        | "revprot"
                        | "annotprot"
                        | "readprot"
                        | "allprot"
                        | "enforceprot"
                        | "stylelock"
                        | "stylelockenforced"
                        | "protsection"
                ) && number != Some(0)
                {
                    return Err(PROTECTED.into());
                }
                if matches!(name.as_str(), "template" | "filetbl" | "file" | "fontfile") {
                    return Err(EXTERNAL.into());
                }
                if name == "fldinst" {
                    check_rtf_field(&bytes[at..])?;
                }
            }
            _ => {
                if depth == 0 && !bytes[at].is_ascii_whitespace() {
                    return bad();
                }
                at += 1;
            }
        }
    }
    if depth != 0 {
        return bad();
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn preflight(bytes: &[u8], format: DocumentFormat) -> Result<(), String> {
    match format {
        DocumentFormat::Doc if !is_rtf_input(bytes) => preflight_doc(bytes),
        DocumentFormat::Doc | DocumentFormat::Rtf => preflight_rtf(bytes),
        DocumentFormat::Odt => preflight_odf(bytes, b"application/vnd.oasis.opendocument.text"),
        _ => bad(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rtf_protection_and_active_fields_are_rejected_but_normal_fields_survive() {
        for field in [
            r#"HYPERLINK \\l "bookmark""#,
            r#"HYPERLINK \l "bookmark""#,
            r##"HYPERLINK "#bookmark""##,
            r#"HYPERLINK "https://example.com/""#,
            "= SUM(ABOVE)",
            "PAGE",
            "NUMPAGES",
        ] {
            let source =
                format!(r"{{\rtf1\ansi {{\field{{\*\fldinst {field}}}{{\fldrslt Result}}}}}} ");
            assert!(preflight_rtf(source.as_bytes()).is_ok(), "{field}");
        }
        for control in [
            r"\formprot",
            r"\revprot",
            r"\passwordhash123",
            r"\writereservation",
            r"\object",
            r"\objdata",
            r"\ffentrymcr",
            r"\template",
            r"\filetbl",
        ] {
            assert!(
                preflight_rtf(format!(r"{{\rtf1\ansi{control} text}}").as_bytes()).is_err(),
                "{control}"
            );
        }
        for field in [
            r#"INCLUDETEXT "file:///private/secret""#,
            r#"DDEAUTO server topic item"#,
            r#"HYPERLINK "file:///private/secret""#,
            r"\u68?DEAUTO server",
            r"\'44DEAUTO server",
        ] {
            let source = format!(r"{{\rtf1{{\field{{\*\fldinst {field}}}{{\fldrslt x}}}}}}");
            assert!(preflight_rtf(source.as_bytes()).is_err(), "{field}");
        }
        assert!(preflight_rtf(br"{\rtf1\ansi Literal \\object text \formprot0}").is_ok());
        assert!(preflight_rtf(br"{\rtf1\bin999 x}").is_err());
    }

    fn binary_doc(flags: u16, dop6: u8, dop7: u8, blocked_stream: Option<&str>) -> Vec<u8> {
        use std::io::Write;
        let mut document = vec![0u8; 512];
        document[0..2].copy_from_slice(&0xa5ecu16.to_le_bytes());
        document[2..4].copy_from_slice(&0xc1u16.to_le_bytes());
        document[10..12].copy_from_slice(&flags.to_le_bytes());
        document[32..34].copy_from_slice(&14u16.to_le_bytes());
        document[62..64].copy_from_slice(&22u16.to_le_bytes());
        document[152..154].copy_from_slice(&32u16.to_le_bytes());
        document[406..410].copy_from_slice(&84u32.to_le_bytes());
        let mut table = vec![0u8; 84];
        table[6] = dop6;
        table[7] = dop7;
        let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        file.create_stream("/WordDocument")
            .unwrap()
            .write_all(&document)
            .unwrap();
        file.create_stream(if flags & 0x0200 != 0 {
            "/1Table"
        } else {
            "/0Table"
        })
        .unwrap()
        .write_all(&table)
        .unwrap();
        if let Some(name) = blocked_stream {
            file.create_stream(name)
                .unwrap()
                .write_all(b"blocked")
                .unwrap();
        }
        file.into_inner().into_inner()
    }

    #[test]
    fn doc_checks_encryption_write_password_dop_locks_macros_and_signatures() {
        for flags in [0, 0x0200, 0x0400, 0x8000] {
            assert!(preflight_doc(&binary_doc(flags, 0, 0, None)).is_ok());
        }
        for flags in [0x0100, 0x0800, 0x8100] {
            assert!(preflight_doc(&binary_doc(flags, 0, 0, None)).is_err());
        }
        for (a, b) in [(0x10, 0), (0, 0x02), (0, 0x20), (0, 0x40)] {
            assert!(preflight_doc(&binary_doc(0, a, b, None)).is_err());
        }
        for name in [
            "/Macros",
            "/VBA",
            "/_signatures",
            "/EncryptionInfo",
            "/ObjectPool",
        ] {
            assert!(preflight_doc(&binary_doc(0, 0, 0, Some(name))).is_err());
        }
    }

    #[test]
    fn zero_minifat_compatibility_never_accepts_a_real_small_stream() {
        use std::io::Write;
        let mut file =
            cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new()))
                .unwrap();
        file.create_stream("/small")
            .unwrap()
            .write_all(&[42; 128])
            .unwrap();
        let mut bytes = file.into_inner().into_inner();
        let sector = 1usize << u16_at(&bytes, 30).unwrap();
        assert_eq!(sector, 512);
        assert_eq!(u32_at(&bytes, 64).unwrap(), 1);
        let start = (u32_at(&bytes, 60).unwrap() + 1) * sector;
        bytes[start..start + sector].fill(0);
        assert!(open_doc_compound(&bytes).is_err());
        assert!(
            bytes[start..start + sector].iter().all(|&b| b == 0),
            "inspection never mutates source bytes"
        );
    }
}
