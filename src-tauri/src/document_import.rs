#[cfg(any(target_os = "macos", test, not(folio_tauri)))]
#[path = "document_import/legacy.rs"]
pub(crate) mod legacy;

#[derive(serde::Serialize)]
pub(crate) struct DocumentImportResult {
    pub(crate) bytes: Vec<u8>,
    pub(crate) warnings: Vec<String>,
}

/// Match the browser's UTF-8/CP949 fallback without interpreting legacy Korean
/// bytes as UTF-8. UTF-16 is accepted only with a BOM or the HTML/XML marker
/// recognized by the frontend; malformed code units and binary NULs are rejected.
#[cfg(folio_tauri)]
pub(super) fn utf16_payload(bytes: &[u8]) -> Option<(&[u8], bool)> {
    if bytes.starts_with(&[0xff, 0xfe]) {
        Some((&bytes[2..], true))
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        Some((&bytes[2..], false))
    } else if bytes.starts_with(&[b'<', 0]) {
        Some((bytes, true))
    } else if bytes.starts_with(&[0, b'<']) {
        Some((bytes, false))
    } else {
        None
    }
}

#[cfg(folio_tauri)]
pub(super) fn valid_byte_text(bytes: &[u8]) -> bool {
    // Bytes >= 0x80 may belong to CP949/EUC-KR. The frontend owns decoding.
    // A fixed-size reduction gives LLVM an independent, vectorizable loop.
    #[inline]
    fn bad(b: u8) -> bool {
        (b == 127) | ((b < 32) & (b != 9) & (b != 10) & (b != 12) & (b != 13))
    }
    let mut blocks = bytes.chunks_exact(64);
    !blocks.any(|chunk| chunk.iter().fold(false, |invalid, &b| invalid | bad(b)))
        && !blocks.remainder().iter().copied().any(bad)
}

/// Validate aligned UTF-16 blocks without materializing a second copy. The
/// only state carried to the next block is a pending high surrogate.
#[cfg(folio_tauri)]
pub(super) struct Utf16Text {
    little: bool,
    needs_low: bool,
}

#[cfg(folio_tauri)]
impl Utf16Text {
    pub(super) fn new(little: bool) -> Self {
        Self {
            little,
            needs_low: false,
        }
    }

    pub(super) fn complete(&self) -> bool {
        !self.needs_low
    }

    pub(super) fn push(&mut self, block: &[u8]) -> bool {
        let (units, tail) = block.as_chunks::<2>();
        if !tail.is_empty() {
            return false;
        }
        if self.little {
            self.check(units, u16::from_le_bytes)
        } else {
            self.check(units, u16::from_be_bytes)
        }
    }

    fn check(&mut self, units: &[[u8; 2]], decode: impl Fn([u8; 2]) -> u16) -> bool {
        // Unicode control characters are C0 and C1. Permit the same four
        // whitespace characters as the byte scanner. Keep surrogate handling
        // out of the common vectorizable path for plain text and Hangul.
        #[inline]
        fn forbidden(u: u16) -> bool {
            ((u < 32) & (u != 9) & (u != 10) & (u != 12) & (u != 13))
                | (u.wrapping_sub(0x7f) <= 0x20)
        }
        for group in units.chunks(32) {
            if !self.needs_low
                && group.len() == 32
                && !group.iter().fold(false, |flag, &pair| {
                    let u = decode(pair);
                    flag | forbidden(u) | ((u & 0xf800) == 0xd800)
                })
            {
                continue;
            }
            for &pair in group {
                let u = decode(pair);
                if forbidden(u) || self.needs_low != ((u & 0xfc00) == 0xdc00) {
                    return false;
                }
                self.needs_low = (u & 0xfc00) == 0xd800;
            }
        }
        true
    }
}

#[cfg(folio_tauri)]
pub(crate) fn is_text_input(bytes: &[u8]) -> bool {
    if let Some((payload, little_endian)) = utf16_payload(bytes) {
        let mut stream = Utf16Text::new(little_endian);
        return stream.push(payload) && stream.complete();
    }
    !bytes.is_empty() && valid_byte_text(bytes)
}

pub(crate) fn is_rtf_input(bytes: &[u8]) -> bool {
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let start = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    bytes[start..].starts_with(b"{\\rtf")
}

/// Imports a byte copy only. LibreOffice Writer is preferred when installed;
/// the system fallback reports its fidelity limits. Neither engine receives the
/// source filename or overwrite capability, and callers save a new DOCX.
#[cfg(folio_tauri)]
#[tauri::command]
pub(crate) async fn convert_document_import(
    bytes: Vec<u8>,
    format: String,
) -> Result<DocumentImportResult, String> {
    convert(&bytes, &format).await
}

pub(crate) fn validate_input(bytes: &[u8], format: &str) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("빈 파일은 열 수 없습니다.".into());
    }
    if bytes.len() > crate::MAX_DOCUMENT_BYTES {
        return Err("32 MB 이하의 문서 파일만 지원합니다.".into());
    }
    let matches = match format {
        "doc" => {
            bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
                || is_rtf_input(bytes)
        }
        "rtf" => is_rtf_input(bytes),
        "odt" => bytes.starts_with(b"PK\x03\x04"),
        _ => return Err("DOC, RTF, ODT 파일만 DOCX로 가져올 수 있습니다.".into()),
    };
    if matches {
        Ok(())
    } else {
        Err(format!("파일 내용이 .{format} 형식과 일치하지 않습니다."))
    }
}

pub(crate) async fn convert(bytes: &[u8], format: &str) -> Result<DocumentImportResult, String> {
    let format = format.to_ascii_lowercase();
    validate_input(bytes, &format)?;
    #[cfg(target_os = "macos")]
    {
        native::convert(bytes, &format).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("DOC·RTF·ODT 가져오기는 macOS에서 지원합니다. DOCX로 저장한 뒤 열어 주세요.".into())
    }
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use crate::native_conversion::{libreoffice_available, native as converter, OutputKind};
    #[cfg(all(test, folio_tauri))]
    use crate::{
        native_conversion::native::{wait as wait_for_conversion, ConversionProcess},
        MAX_DOCUMENT_BYTES,
    };
    use std::{fs, path::Path};
    #[cfg(all(test, folio_tauri))]
    use std::{fs::File, process::Command, time::Duration};

    async fn run_textutil(
        input: &Path,
        output: &Path,
        input_format: &str,
        output_format: &str,
    ) -> Result<(), String> {
        converter::run_textutil(input, output, input_format, output_format).await
    }

    fn read_docx(output: &Path) -> Result<Vec<u8>, String> {
        converter::read_output(output, OutputKind::Docx)
    }

    pub(super) async fn convert(
        bytes: &[u8],
        format: &str,
    ) -> Result<DocumentImportResult, String> {
        convert_with_engine(bytes, format, libreoffice_available()).await
    }

    async fn convert_with_engine(
        bytes: &[u8],
        format: &str,
        use_libreoffice: bool,
    ) -> Result<DocumentImportResult, String> {
        // Both engines are gated identically; a rejected input or failed Writer
        // conversion must never be retried through a less capable converter.
        legacy::preflight(bytes, format)?;
        let input_format = if format == "doc" && is_rtf_input(bytes) {
            "rtf"
        } else {
            format
        };
        if use_libreoffice {
            let bytes = converter::convert(bytes, input_format, OutputKind::Docx).await?;
            return Ok(DocumentImportResult {
                bytes,
                warnings: Vec::new(),
            });
        }
        let directory = tempfile::Builder::new()
            .prefix("officer-import-")
            .tempdir()
            .map_err(|_| "문서 변환용 임시 폴더를 만들지 못했습니다.")?;
        let input = directory.path().join(format!("source.{input_format}"));
        let output = directory.path().join("converted.docx");
        fs::write(&input, bytes).map_err(|_| "문서 변환용 사본을 만들지 못했습니다.")?;
        run_textutil(&input, &output, input_format, "docx").await?;
        Ok(DocumentImportResult {
            bytes: read_docx(&output)?,
            warnings: vec!["LibreOffice가 설치되어 있지 않아 macOS 기본 변환기를 사용했습니다. 표·그림·머리말·꼬리말·구역과 쪽 배치가 빠지거나 바뀔 수 있습니다. 원본은 유지되며 새 DOCX 사본으로 저장합니다.".into()],
        })
    }

    #[cfg(all(test, folio_tauri))]
    mod tests {
        use super::*;

        fn xml_text(bytes: &[u8]) -> String {
            let mut reader = quick_xml::Reader::from_str(std::str::from_utf8(bytes).unwrap());
            let mut result = String::new();
            loop {
                match reader.read_event().unwrap() {
                    quick_xml::events::Event::Text(e) => result.push_str(e.as_ref()),
                    quick_xml::events::Event::Eof => break,
                    _ => {}
                }
            }
            result
        }

        #[test]
        fn writer_import_retains_rich_fixture_structure_and_original_bytes() {
            if !libreoffice_available() {
                return;
            }
            tauri::async_runtime::block_on(async {
                let root = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../output/formats/writer-import-comparison");
                for format in ["doc", "rtf", "odt"] {
                    let source = root.join(format!("reference.{format}"));
                    if !source.is_file() {
                        continue;
                    }
                    let before = fs::read(&source).unwrap();
                    let result = convert_document_import(before.clone(), format.into())
                        .await
                        .unwrap_or_else(|e| panic!("{format}: {e}"));
                    assert!(result.warnings.is_empty());
                    let parts = crate::native_conversion::zip_parts(
                        &result.bytes,
                        &[b"word/document.xml", b"[Content_Types].xml"],
                    )
                    .unwrap();
                    let document = &parts
                        .iter()
                        .find(|p| p.name == "word/document.xml")
                        .unwrap()
                        .bytes;
                    let xml = std::str::from_utf8(document).unwrap();
                    let mut reader = quick_xml::Reader::from_str(xml);
                    let mut tables = 0;
                    let mut sections = 0;
                    loop {
                        match reader.read_event().unwrap() {
                            quick_xml::events::Event::Start(e) => match e.local_name().as_ref() {
                                "tbl" => tables += 1,
                                "sectPr" => sections += 1,
                                _ => {}
                            },
                            quick_xml::events::Event::Eof => break,
                            _ => {}
                        }
                    }
                    assert_eq!((tables, sections), (2, 2), "{format}: tables and sections");
                    assert_eq!(
                        parts
                            .iter()
                            .filter(|p| p.name.starts_with("word/media/"))
                            .count(),
                        1
                    );
                    let text = xml_text(document);
                    assert!(
                        text.contains("한글 문서 보존 비교")
                            && text.contains("두 번째 구역")
                            && text.contains("120,000원")
                    );
                    let headers = parts
                        .iter()
                        .filter(|p| {
                            p.name.starts_with("word/header") || p.name.starts_with("word/footer")
                        })
                        .map(|p| xml_text(&p.bytes))
                        .collect::<Vec<_>>()
                        .join("\n");
                    assert!(
                        headers.contains("첫 구역 머리말")
                            && headers.contains("둘째 구역 머리말")
                            && headers.contains("둘째 구역 꼬리말")
                    );
                    assert_eq!(fs::read(source).unwrap(), before);
                    if std::env::var_os("OFFICER_WRITE_IMPORT_FIXTURES").is_some() {
                        fs::write(root.join(format!("native-{format}.docx")), result.bytes)
                            .unwrap();
                    }
                }
            });
        }

        #[test]
        fn textutil_fallback_reports_loss_and_uses_the_same_protection_gate() {
            tauri::async_runtime::block_on(async {
                let source = br"{\rtf1\ansi Fallback \u-10916?\u-20992?}";
                let result = convert_with_engine(source, "rtf", false).await.unwrap();
                assert_eq!(result.warnings.len(), 1);
                assert!(result.warnings[0].contains("표·그림·머리말"));
                assert!(crate::is_zip_package(
                    &result.bytes,
                    &[b"word/document.xml", b"[Content_Types].xml"],
                    true
                ));
                for use_libreoffice in [false, true] {
                    let protected = br"{\rtf1\ansi\formprot Protected}";
                    assert!(convert_with_engine(protected, "rtf", use_libreoffice)
                        .await
                        .is_err());
                }
            });
        }

        #[test]
        fn native_doc_rtf_odt_imports_roundtrip_text_without_changing_sources() {
            tauri::async_runtime::block_on(async {
                let directory = tempfile::tempdir().unwrap();
                let rtf = directory.path().join("fixture.rtf");
                let text = "Officer import 한글 문서 123";
                let escaped: String = text
                    .encode_utf16()
                    .map(|unit| format!("\\u{}?", unit as i16))
                    .collect();
                let source = format!(
                    "{{\\rtf1\\ansi\\deff0{{\\fonttbl{{\\f0 Helvetica;}}}}\\f0\\fs24 {escaped}}}"
                );
                fs::write(&rtf, source).unwrap();
                for format in ["doc", "rtf", "odt"] {
                    let path = if format == "rtf" {
                        rtf.clone()
                    } else {
                        let path = directory.path().join(format!("fixture.{format}"));
                        run_textutil(&rtf, &path, "rtf", format).await.unwrap();
                        path
                    };
                    let before = fs::read(&path).unwrap();
                    let bytes = convert_document_import(before.clone(), format.into())
                        .await
                        .unwrap()
                        .bytes;
                    assert!(bytes.starts_with(b"PK\x03\x04"), "{format} returns DOCX");
                    assert_eq!(
                        fs::read(&path).unwrap(),
                        before,
                        "{format} original is unchanged"
                    );
                    let docx = directory.path().join(format!("converted-{format}.docx"));
                    let plain = directory.path().join(format!("converted-{format}.txt"));
                    fs::write(&docx, bytes).unwrap();
                    run_textutil(&docx, &plain, "docx", "txt").await.unwrap();
                    assert_eq!(
                        fs::read_to_string(&plain)
                            .unwrap()
                            .trim()
                            .trim_start_matches('\u{200f}'),
                        text,
                        "{format} retains Korean and ASCII text"
                    );
                }
            });
        }

        #[test]
        fn native_doc_named_rtf_import_uses_the_rtf_parser_and_keeps_the_original() {
            tauri::async_runtime::block_on(async {
                let directory = tempfile::tempdir().unwrap();
                let original = directory.path().join("rtf-export.doc");
                let source = br"{\rtf1\ansi RTF disguised as DOC \u-10916?\u-20992?}";
                fs::write(&original, source).unwrap();
                let (_, opened) = crate::read_opened_document(&original).unwrap();
                let bytes = convert_document_import(opened.bytes, "doc".into())
                    .await
                    .unwrap()
                    .bytes;
                let docx = directory.path().join("converted.docx");
                let plain = directory.path().join("converted.txt");
                fs::write(&docx, bytes).unwrap();
                run_textutil(&docx, &plain, "docx", "txt").await.unwrap();
                assert_eq!(
                    fs::read_to_string(plain)
                        .unwrap()
                        .trim()
                        .trim_start_matches('\u{200f}'),
                    "RTF disguised as DOC 한글"
                );
                assert_eq!(fs::read(original).unwrap(), source);
            });
        }

        #[test]
        fn native_import_rejects_bad_outputs_and_enforces_size_and_timeout() {
            use std::os::unix::process::CommandExt;
            let directory = tempfile::tempdir().unwrap();
            let output = directory.path().join("output.docx");
            fs::write(&output, b"not a DOCX").unwrap();
            assert!(read_docx(&output).is_err());
            File::create(&output)
                .unwrap()
                .set_len(MAX_DOCUMENT_BYTES as u64 + 1)
                .unwrap();
            assert!(read_docx(&output).unwrap_err().contains("32MB"));
            fs::remove_file(&output).unwrap();
            let process = Command::new("/bin/sleep")
                .arg("10")
                .process_group(0)
                .spawn()
                .unwrap();
            let started = std::time::Instant::now();
            let error = tauri::async_runtime::block_on(wait_for_conversion(
                ConversionProcess(process),
                &output,
                Duration::ZERO,
            ))
            .unwrap_err();
            assert!(error.contains("30초"));
            assert!(
                started.elapsed() < Duration::from_secs(2),
                "timeout kills and reaps the child"
            );
        }
    }
}

#[cfg(all(test, folio_tauri))]
mod tests {
    use super::*;

    #[test]
    fn import_command_rejects_unlisted_formats_and_invalid_containers() {
        for (format, bytes) in [
            ("html", b"<p>text</p>".to_vec()),
            ("doc", b"plain text".to_vec()),
            ("rtf", b"plain text".to_vec()),
            ("odt", b"plain text".to_vec()),
            ("rtf", Vec::new()),
        ] {
            assert!(
                tauri::async_runtime::block_on(convert_document_import(bytes, format.into()))
                    .is_err(),
                "{format}"
            );
        }
    }
}
