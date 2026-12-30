//! Read-only legacy presentation import through an isolated local LibreOffice.
//! No source path is accepted and the returned PPTX is always a new document.
use crate::MAX_DOCUMENT_BYTES;
#[cfg(test)]
use std::collections::HashSet;
use std::io::{Cursor, Read};

use crate::native_conversion::{
    bad, preflight_odf, u16_at, u32_at, INVALID, MAX_ENTRIES, MAX_EXPANDED, PROTECTED,
};
#[cfg(test)]
use crate::native_conversion::{odp_xml, ZipPart};
fn inspect_cfb(
    bytes: &[u8],
    ppt: bool,
    expanded: &mut usize,
    depth: usize,
) -> Result<Option<Vec<u8>>, String> {
    if depth > 4 {
        return Err(PROTECTED.into());
    }
    // LibreOffice writes valid readable PPT files with noncanonical red/black
    // directory coloring. Keep cfb's normal bounds/cycle checks, not its strict
    // conformance checks for directory balancing and unused padding.
    let mut file = cfb::OpenOptions::new()
        .max_buffer_size(64 * 1024)
        .open_with(Cursor::new(bytes))
        .map_err(|_| INVALID)?;
    let entries: Vec<_> = file.walk().take(MAX_ENTRIES + 1).collect();
    if entries.len() > MAX_ENTRIES {
        return Err("복합 문서 항목 수가 제한을 초과합니다.".into());
    }
    let mut current = None;
    let mut document = None;
    for entry in entries {
        let name = entry.name().to_ascii_lowercase();
        if name.contains("vba")
            || matches!(
                name.as_str(),
                "_signatures" | "\u{5}digitalsignature" | "encryptioninfo" | "encryptedpackage"
            )
        {
            return Err(PROTECTED.into());
        }
        if !entry.is_stream() {
            continue;
        }
        let length = usize::try_from(entry.len()).map_err(|_| INVALID)?;
        *expanded = expanded.checked_add(length).ok_or(INVALID)?;
        if length > MAX_DOCUMENT_BYTES || *expanded > MAX_EXPANDED {
            return Err("복합 문서 압축 해제 크기 제한을 초과합니다.".into());
        }
        let mut data = Vec::new();
        file.open_stream(entry.path())
            .map_err(|_| INVALID)?
            .take(length as u64 + 1)
            .read_to_end(&mut data)
            .map_err(|_| INVALID)?;
        if data.len() != length {
            return bad();
        }
        if entry.path() == std::path::Path::new("/Current User") {
            current = Some(data);
        } else if entry.path() == std::path::Path::new("/PowerPoint Document") {
            document = Some(data);
        } else if data.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
            inspect_cfb(&data, false, expanded, depth + 1)?;
        }
    }
    if ppt {
        let current = current.ok_or(INVALID)?;
        if u16_at(&current, 2)? != 4086 || u32_at(&current, 8)? != 20 {
            return bad();
        }
        if u32_at(&current, 12)? != 0xe391c05f {
            return Err(PROTECTED.into());
        }
        if document.is_none() {
            return bad();
        }
    }
    Ok(document)
}

fn ppt_records(
    bytes: &[u8],
    expanded: &mut usize,
    count: &mut usize,
    depth: usize,
) -> Result<(), String> {
    if depth > 128 {
        return Err("PPT 개체 중첩 제한을 초과합니다.".into());
    }
    let mut at = 0usize;
    while at < bytes.len() {
        *count += 1;
        if *count > 200_000 {
            return Err("PPT 개체 수가 제한을 초과합니다.".into());
        }
        let flags = u16_at(bytes, at)?;
        let kind = u16_at(bytes, at + 2)?;
        let length = u32_at(bytes, at + 4)?;
        let end = at
            .checked_add(8)
            .and_then(|n| n.checked_add(length))
            .ok_or(INVALID)?;
        let data = bytes.get(at + 8..end).ok_or(INVALID)?;
        // MS-PPT VBAInfoAtom and CryptSession10Container.
        if kind == 1024 && (length != 12 || u32_at(data, 4)? != 0) || kind == 12052 {
            return Err(PROTECTED.into());
        }
        if kind == 4113 {
            // ExOleObjStg: optionally compressed embedded CFB.
            let payload = if flags >> 4 == 1 {
                let size = u32_at(data, 0)?;
                if size > MAX_DOCUMENT_BYTES
                    || expanded.checked_add(size).is_none_or(|n| n > MAX_EXPANDED)
                {
                    return Err("PPT 포함 개체의 압축 해제 크기가 제한을 초과합니다.".into());
                }
                let mut decoded = Vec::new();
                flate2::read::ZlibDecoder::new(&data[4..])
                    .take(size as u64 + 1)
                    .read_to_end(&mut decoded)
                    .map_err(|_| INVALID)?;
                if decoded.len() != size {
                    return bad();
                }
                decoded
            } else if flags >> 4 == 0 {
                data.to_vec()
            } else {
                return bad();
            };
            inspect_cfb(&payload, false, expanded, 1)?;
        } else if flags & 0xf == 0xf {
            ppt_records(data, expanded, count, depth + 1)?;
        }
        at = end;
    }
    Ok(())
}

pub(crate) fn preflight(bytes: &[u8], format: &str) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_DOCUMENT_BYTES {
        return Err("32MB 이하의 PPT 또는 ODP 파일을 선택하세요.".into());
    }
    match format {
        "odp" => preflight_odf(bytes, b"application/vnd.oasis.opendocument.presentation"),
        "ppt" => {
            let mut expanded = 0;
            let document = inspect_cfb(bytes, true, &mut expanded, 0)?.ok_or(INVALID)?;
            ppt_records(&document, &mut expanded, &mut 0, 0)
        }
        _ => Err("PPT 또는 ODP 파일만 PPTX로 가져올 수 있습니다.".into()),
    }
}

#[cfg(folio_tauri)]
#[tauri::command]
pub(crate) async fn convert_presentation_import(
    bytes: Vec<u8>,
    format: String,
) -> Result<Vec<u8>, String> {
    convert(&bytes, &format).await
}

pub(crate) async fn convert(bytes: &[u8], format: &str) -> Result<Vec<u8>, String> {
    let format = format.to_ascii_lowercase();
    preflight(bytes, &format)?;
    #[cfg(target_os = "macos")]
    {
        crate::native_conversion::native::convert(
            bytes,
            &format,
            crate::native_conversion::OutputKind::Pptx,
        )
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("PPT·ODP 가져오기는 LibreOffice가 설치된 macOS Folio에서 지원합니다. PPTX로 저장한 뒤 열어 주세요.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut result = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let offset = result.len() as u32;
            let mut local = vec![0u8; 30];
            local[..4].copy_from_slice(b"PK\x03\x04");
            local[4..6].copy_from_slice(&20u16.to_le_bytes());
            local[18..22].copy_from_slice(&(data.len() as u32).to_le_bytes());
            local[22..26].copy_from_slice(&(data.len() as u32).to_le_bytes());
            local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
            result.extend(local);
            result.extend(name.as_bytes());
            result.extend(*data);
            let mut record = vec![0u8; 46];
            record[..4].copy_from_slice(b"PK\x01\x02");
            record[20..24].copy_from_slice(&(data.len() as u32).to_le_bytes());
            record[24..28].copy_from_slice(&(data.len() as u32).to_le_bytes());
            record[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
            record[42..46].copy_from_slice(&offset.to_le_bytes());
            central.extend(record);
            central.extend(name.as_bytes());
        }
        let mut end = vec![0u8; 22];
        end[..4].copy_from_slice(b"PK\x05\x06");
        end[8..10].copy_from_slice(&(entries.len() as u16).to_le_bytes());
        end[10..12].copy_from_slice(&(entries.len() as u16).to_le_bytes());
        end[12..16].copy_from_slice(&(central.len() as u32).to_le_bytes());
        end[16..20].copy_from_slice(&(result.len() as u32).to_le_bytes());
        result.extend(central);
        result.extend(end);
        result
    }

    fn odp(content: &str, extra: Option<(&str, &[u8])>) -> Vec<u8> {
        let mut parts = vec![
            (
                "mimetype",
                b"application/vnd.oasis.opendocument.presentation".as_slice(),
            ),
            ("content.xml", content.as_bytes()),
            ("META-INF/manifest.xml", b"<manifest/>".as_slice()),
        ];
        if let Some(extra) = extra {
            parts.push(extra);
        }
        zip(&parts)
    }

    #[test]
    fn odp_allows_embedded_resources_and_nonautomatic_web_hyperlinks() {
        let content = r##"<root xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="Pictures/signature.png"/><image xlink:href="./ObjectReplacements/"/><a xlink:href="https://example.com/?x=1&amp;y=2"/><a xlink:href="#page1"/></root>"##;
        assert!(preflight(
            &odp(content, Some(("Pictures/signature.png", b"image"))),
            "odp"
        )
        .is_ok());
        let part = ZipPart {
            name: "Object1/content.xml",
            bytes: std::borrow::Cow::Borrowed(br#"<root><image href="../Pictures/a.png"/></root>"#),
        };
        assert!(odp_xml(&part, &HashSet::from(["Pictures/a.png"])).is_ok());
    }

    #[test]
    fn odp_rejects_external_loads_scripts_encryption_and_signatures() {
        for content in [
            r#"<root><image href="https://example.com/a.png"/></root>"#,
            r#"<root><image href="file:///private/test.png"/></root>"#,
            r#"<root><image href="%2e%2e/private.png"/></root>"#,
            r#"<root><a href="https://example.com/" actuate="onLoad"/></root>"#,
            r#"<root base="https://example.com/"><image href="Pictures/a.png"/></root>"#,
            "<root><script/></root>",
            "<root><event-listener/></root>",
            "<root><encryption-data/></root>",
            "<root><Signature/></root>",
            "<root><object-ole/></root>",
            "<root><dde-source/></root>",
            "<!DOCTYPE root [<!ENTITY x SYSTEM 'file:///private/test'>]><root>&x;</root>",
        ] {
            assert!(preflight(&odp(content, None), "odp").is_err(), "{content}");
        }
        for name in [
            "Basic/script.xml",
            "Scripts/python/code.py",
            "META-INF/documentsignatures.xml",
        ] {
            assert!(
                preflight(&odp("<root/>", Some((name, b"<root/>"))), "odp").is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn odp_rejects_bad_xml_depth_and_package_sizes_before_conversion() {
        for content in ["", "<root>", "<root/><root/>", "<root>&unknown;</root>"] {
            assert!(preflight(&odp(content, None), "odp").is_err());
        }
        assert!(preflight(
            &odp(
                &format!("{}{}", "<x>".repeat(130), "</x>".repeat(130)),
                None
            ),
            "odp"
        )
        .is_err());
        let mut bomb = odp("<root/>", None);
        let at = bomb.windows(4).position(|p| p == b"PK\x01\x02").unwrap();
        bomb[at + 24..at + 28].copy_from_slice(&((MAX_EXPANDED + 1) as u32).to_le_bytes());
        assert!(preflight(&bomb, "odp").unwrap_err().contains("128MB"));
        assert!(preflight(&odp("<root/>", Some(("../escape.xml", b"<root/>"))), "odp").is_err());
    }

    fn record(kind: u16, flags: u16, data: &[u8]) -> Vec<u8> {
        let mut bytes = flags.to_le_bytes().to_vec();
        bytes.extend(kind.to_le_bytes());
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
        bytes
    }

    fn ppt(document: &[u8], encrypted: bool, extra: Option<(&str, &[u8])>) -> Vec<u8> {
        let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
        let mut current = vec![0u8; 20];
        current[..4].copy_from_slice(&20u32.to_le_bytes());
        current[4..8]
            .copy_from_slice(&(if encrypted { 0xf3d1c4dfu32 } else { 0xe391c05f }).to_le_bytes());
        file.create_stream("/Current User")
            .unwrap()
            .write_all(&record(4086, 0, &current))
            .unwrap();
        file.create_stream("/PowerPoint Document")
            .unwrap()
            .write_all(document)
            .unwrap();
        if let Some((name, data)) = extra {
            file.create_stream(name).unwrap().write_all(data).unwrap();
        }
        file.into_inner().into_inner()
    }

    #[test]
    fn ppt_rejects_encryption_macro_atoms_and_signature_streams() {
        let no_macro = record(1024, 0, &[0; 12]);
        assert!(preflight(&ppt(&no_macro, false, None), "ppt").is_ok());
        assert!(preflight(&ppt(&no_macro, true, None), "ppt")
            .unwrap_err()
            .contains("암호"));
        let mut macro_atom = [0u8; 12];
        macro_atom[4] = 1;
        let macro_record = record(1024, 0, &macro_atom);
        assert!(preflight(&ppt(&record(1023, 15, &macro_record), false, None), "ppt").is_err());
        for name in ["/_signatures", "/VBA", "/EncryptionInfo"] {
            assert!(preflight(&ppt(&no_macro, false, Some((name, b"protected"))), "ppt").is_err());
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn valid_legacy_presentations_report_missing_local_converter() {
        if crate::native_conversion::libreoffice_available() {
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        for (format, bytes) in [
            ("ppt", ppt(&record(1024, 0, &[0; 12]), false, None)),
            ("odp", odp("<root/>", None)),
        ] {
            let error = runtime.block_on(convert(&bytes, format)).unwrap_err();
            assert!(error.contains("LibreOffice"), "{format}: {error}");
        }
    }

    #[test]
    fn ppt_rejects_compressed_nested_macros_and_bombs() {
        let nested = ppt(&[], false, Some(("/VBA", b"macro")));
        let mut encoder =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(&nested).unwrap();
        let mut payload = (nested.len() as u32).to_le_bytes().to_vec();
        payload.extend(encoder.finish().unwrap());
        assert!(preflight(&ppt(&record(4113, 16, &payload), false, None), "ppt").is_err());
        assert!(preflight(
            &ppt(
                &record(4113, 16, &((MAX_DOCUMENT_BYTES + 1) as u32).to_le_bytes()),
                false,
                None
            ),
            "ppt"
        )
        .is_err());
        assert!(preflight(&ppt(&[0, 1, 2], false, None), "ppt").is_err());
    }
}

#[cfg(all(test, target_os = "macos", folio_tauri))]
mod native_fixture_tests {
    use super::*;
    use crate::native_conversion::zip_parts;
    use std::{fs, path::Path};
    #[test]
    fn native_presentation_fixtures_convert_locally_without_changing_sources() {
        if !crate::native_conversion::libreoffice_available() {
            return;
        }
        tauri::async_runtime::block_on(async {
            for format in ["ppt", "odp"] {
                let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join(format!("../output/formats/presentation-import.{format}"));
                if !path.is_file() {
                    continue;
                }
                let before = fs::read(&path).unwrap();
                if format == "ppt" {
                    let mut budget = 0;
                    let doc = inspect_cfb(&before, true, &mut budget, 0)
                        .expect("real PPT CFB preflight")
                        .unwrap();
                    ppt_records(&doc, &mut budget, &mut 0, 0).expect("real PPT record preflight");
                }
                let result = convert_presentation_import(before.clone(), format.into())
                    .await
                    .unwrap_or_else(|e| panic!("{format}: {e}"));
                let parts =
                    zip_parts(&result, &[b"[Content_Types].xml", b"ppt/presentation.xml"]).unwrap();
                let slides: Vec<_> = parts
                    .iter()
                    .filter(|p| p.name.starts_with("ppt/slides/slide") && p.name.ends_with(".xml"))
                    .collect();
                assert_eq!(slides.len(), 3, "{format}: all slides survive");
                let text = slides
                    .iter()
                    .map(|p| String::from_utf8_lossy(&p.bytes))
                    .collect::<Vec<_>>()
                    .join("\n");
                assert!(
                    text.contains("프레젠테이션") || text.contains("한글"),
                    "{format}: Korean survives"
                );
                assert!(text.contains("<a:tbl"), "{format}: table survives");
                assert_eq!(
                    fs::read(path).unwrap(),
                    before,
                    "{format}: original remains intact"
                );
            }
        });
    }
}
