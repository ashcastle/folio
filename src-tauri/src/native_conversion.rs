//! Shared bounded package inspection and isolated, local Office conversion.
pub(crate) const MAX_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;
use quick_xml::{events::Event, Reader};
use std::borrow::Cow;
use std::collections::HashSet;
use std::io::Read;
pub(crate) const MAX_ENTRIES: usize = 5_000;
pub(crate) const MAX_EXPANDED: usize = 128 * 1024 * 1024;
const MAX_XML: usize = 16 * 1024 * 1024;
const MAX_ALL_XML: usize = 64 * 1024 * 1024;
pub(crate) const INVALID: &str =
    "문서가 손상되었거나 지원하지 않는 구조입니다. 원본은 변경하지 않았습니다.";
pub(crate) const PROTECTED: &str = "암호·매크로·전자서명 또는 활성 콘텐츠가 있는 문서는 가져올 수 없습니다. 보호되지 않은 Office 사본을 사용해 주세요.";
pub(crate) const EXTERNAL: &str = "외부 그림·파일 또는 자동 실행 링크가 있는 문서는 가져올 수 없습니다. 연결된 자료를 포함한 Office 사본을 사용해 주세요.";

pub(crate) fn bad<T>() -> Result<T, String> {
    Err(INVALID.into())
}
pub(crate) fn u16_at(bytes: &[u8], at: usize) -> Result<usize, String> {
    Ok(u16::from_le_bytes(
        bytes
            .get(at..at + 2)
            .ok_or(INVALID)?
            .try_into()
            .map_err(|_| INVALID)?,
    ) as usize)
}
pub(crate) fn u32_at(bytes: &[u8], at: usize) -> Result<usize, String> {
    Ok(u32::from_le_bytes(
        bytes
            .get(at..at + 4)
            .ok_or(INVALID)?
            .try_into()
            .map_err(|_| INVALID)?,
    ) as usize)
}

pub(crate) struct ZipPart<'a> {
    pub(crate) name: &'a str,
    pub(crate) bytes: Cow<'a, [u8]>,
}

// Inspect both declared sizes and actual bounded inflate, before LibreOffice
// gets the package. A ZIP signature alone does not constrain a decompression bomb.
pub(crate) fn zip_parts<'a>(
    bytes: &'a [u8],
    required: &[&[u8]],
) -> Result<Vec<ZipPart<'a>>, String> {
    if !crate::is_zip_package(bytes, required, true) {
        return bad();
    }
    let end = (bytes.len().saturating_sub(65_557)..=bytes.len() - 22)
        .rev()
        .find(|&at| {
            bytes.get(at..at + 4) == Some(b"PK\x05\x06")
                && u16_at(bytes, at + 20).is_ok_and(|n| at + 22 + n == bytes.len())
        })
        .ok_or(INVALID)?;
    let count = u16_at(bytes, end + 10)?;
    if count > MAX_ENTRIES {
        return Err("ZIP 항목이 5000개를 초과합니다.".into());
    }
    let mut at = u32_at(bytes, end + 16)?;
    let mut total = 0usize;
    let mut xml_total = 0usize;
    let mut names = HashSet::with_capacity(count);
    let mut parts = Vec::with_capacity(count);
    for _ in 0..count {
        let flags = u16_at(bytes, at + 8)?;
        let method = u16_at(bytes, at + 10)?;
        let compressed = u32_at(bytes, at + 20)?;
        let expanded = u32_at(bytes, at + 24)?;
        let name_len = u16_at(bytes, at + 28)?;
        let local = u32_at(bytes, at + 42)?;
        let name = std::str::from_utf8(bytes.get(at + 46..at + 46 + name_len).ok_or(INVALID)?)
            .map_err(|_| INVALID)?;
        if flags & 0x2041 != 0
            || !matches!(method, 0 | 8)
            || expanded == u32::MAX as usize
            || compressed == u32::MAX as usize
        {
            return Err(PROTECTED.into());
        }
        if name.starts_with('/')
            || name.contains(['\\', '\0', ':'])
            || name.split('/').any(|p| p == ".." || p == ".")
            || !names.insert(name.to_ascii_lowercase())
        {
            return bad();
        }
        total = total.checked_add(expanded).ok_or(INVALID)?;
        if total > MAX_EXPANDED {
            return Err("압축 해제한 문서가 128MB를 초과합니다.".into());
        }
        let is_xml = name.ends_with(".xml") || name.ends_with(".rels");
        if is_xml {
            xml_total = xml_total.checked_add(expanded).ok_or(INVALID)?;
            if expanded > MAX_XML || xml_total > MAX_ALL_XML {
                return Err("문서 XML 크기 제한을 초과합니다.".into());
            }
        }
        if flags != u16_at(bytes, local + 6)? || method != u16_at(bytes, local + 8)? {
            return bad();
        }
        let start = local + 30 + u16_at(bytes, local + 26)? + u16_at(bytes, local + 28)?;
        let payload = bytes
            .get(start..start.checked_add(compressed).ok_or(INVALID)?)
            .ok_or(INVALID)?;
        // A stored XML part can borrow the input directly. Media is never
        // retained, but compressed entries must still pass bounded inflation.
        let keep = is_xml || name == "mimetype";
        let mut decoded = Cow::Borrowed(&[][..]);
        let actual = match method {
            0 => {
                if keep {
                    decoded = Cow::Borrowed(payload);
                }
                payload.len() as u64
            }
            8 => {
                let mut stream =
                    flate2::bufread::DeflateDecoder::new(payload).take(expanded as u64 + 1);
                if keep {
                    // Never trust the full declared size for a reservation.
                    let mut output = Vec::with_capacity((expanded + 1).min(64 * 1024));
                    let actual = stream.read_to_end(&mut output).map_err(|_| INVALID)?;
                    decoded = Cow::Owned(output);
                    actual as u64
                } else {
                    std::io::copy(&mut stream, &mut std::io::sink()).map_err(|_| INVALID)?
                }
            }
            _ => unreachable!(),
        };
        if actual != expanded as u64 {
            return Err("ZIP의 실제 압축 해제 크기가 올바르지 않습니다.".into());
        }
        parts.push(ZipPart {
            name,
            bytes: decoded,
        });
        at += 46 + name_len + u16_at(bytes, at + 30)? + u16_at(bytes, at + 32)?;
    }
    Ok(parts)
}

fn decoded_href(value: &str) -> Result<String, String> {
    let mut result = Vec::new();
    let bytes = value.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = std::str::from_utf8(bytes.get(at + 1..at + 3).ok_or(EXTERNAL)?)
                .map_err(|_| EXTERNAL)?;
            result.push(u8::from_str_radix(hex, 16).map_err(|_| EXTERNAL)?);
            at += 3;
        } else {
            result.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(result).map_err(|_| EXTERNAL.into())
}

pub(crate) fn odp_xml(part: &ZipPart<'_>, names: &HashSet<&str>) -> Result<(), String> {
    let source = std::str::from_utf8(&part.bytes).map_err(|_| INVALID)?;
    let mut reader = Reader::from_str(source);
    let mut depth = 0usize;
    let mut nodes = 0usize;
    let mut roots = 0usize;
    loop {
        let event = reader.read_event().map_err(|_| INVALID)?;
        let starts = matches!(event, Event::Start(_));
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                nodes += 1;
                if depth == 0 {
                    roots += 1;
                }
                if starts {
                    depth += 1;
                }
                if roots > 1 || nodes > 200_000 || depth > 128 {
                    return Err("문서 XML 구조 제한을 초과합니다.".into());
                }
                let local = e.local_name();
                let tag = local.as_ref();
                if matches!(
                    tag,
                    "encryption-data"
                        | "encrypted-key"
                        | "Signature"
                        | "script"
                        | "event-listener"
                        | "plugin"
                        | "applet"
                        | "floating-frame"
                        | "object-ole"
                        | "dde-source"
                        | "dde-link"
                ) {
                    return Err(PROTECTED.into());
                }
                for attr in e.attributes() {
                    let attr = attr.map_err(|_| INVALID)?;
                    let key = attr.key.local_name();
                    let key = key.as_ref();
                    let value = attr
                        .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        .map_err(|_| INVALID)?;
                    if (matches!(key, "protected" | "protection")
                        && matches!(value.as_ref(), "true" | "1"))
                        || (key == "protection-key" && !value.is_empty())
                    {
                        return Err(PROTECTED.into());
                    }
                    if key == "base" && !value.is_empty() {
                        return Err(EXTERNAL.into());
                    }
                    if key == "actuate" && value == "onLoad" && tag == "a" {
                        return Err(EXTERNAL.into());
                    }
                    if key == "media-type" && value.contains("oleobject") {
                        return Err(PROTECTED.into());
                    }
                    if key != "href" || value.is_empty() || value.starts_with('#') {
                        continue;
                    }
                    let href = decoded_href(&value)?;
                    if tag == "a"
                        && crate::Url::parse(&href)
                            .is_ok_and(|url| matches!(url.scheme(), "https" | "http" | "mailto"))
                    {
                        continue;
                    }
                    let relative = href
                        .strip_prefix("./")
                        .unwrap_or(&href)
                        .split('#')
                        .next()
                        .ok_or(EXTERNAL)?;
                    if relative.starts_with('/') || relative.contains([':', '\\', '\0']) {
                        return Err(EXTERNAL.into());
                    }
                    let base = part.name.rsplit_once('/').map_or("", |(base, _)| base);
                    let mut segments: Vec<&str> =
                        base.split('/').filter(|p| !p.is_empty()).collect();
                    for segment in relative.split('/') {
                        match segment {
                            "" | "." => {}
                            ".." => {
                                if segments.pop().is_none() {
                                    return Err(EXTERNAL.into());
                                }
                            }
                            _ => segments.push(segment),
                        }
                    }
                    let resolved = segments.join("/");
                    // LibreOffice emits this empty fallback image for an OLE
                    // object excluded by DisableActiveContent. It is a folder,
                    // not a resource to fetch from outside the package.
                    if tag == "image" && relative == "ObjectReplacements/" {
                        continue;
                    }
                    if !names.contains(resolved.as_str())
                        && !names
                            .iter()
                            .any(|name| name.starts_with(&format!("{resolved}/")))
                    {
                        return Err(EXTERNAL.into());
                    }
                }
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or(INVALID)?;
            }
            Event::DocType(ref e)
                if part.name == "META-INF/manifest.xml"
                    && e.as_ref().trim()
                        == r#"manifest:manifest PUBLIC "-//OpenOffice.org//DTD Manifest 1.0//EN" "Manifest.dtd""# =>
            {
                // CocoaODFWriter emits this fixed legacy declaration. It has no
                // internal subset/entities; all other DTDs remain rejected and
                // both converters still run without external resource access.
            }
            Event::DocType(_) | Event::PI(_) => return Err(PROTECTED.into()),
            Event::GeneralRef(e) => {
                let entity = e.as_ref();
                quick_xml::escape::unescape(&format!("&{entity};")).map_err(|_| INVALID)?;
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 || roots != 1 {
        return bad();
    }
    Ok(())
}

pub(crate) fn preflight_odf(bytes: &[u8], mime: &[u8]) -> Result<(), String> {
    let parts = zip_parts(
        bytes,
        &[b"mimetype", b"content.xml", b"META-INF/manifest.xml"],
    )?;
    if parts
        .iter()
        .find(|p| p.name == "mimetype")
        .map(|p| p.bytes.as_ref())
        != Some(mime)
    {
        return bad();
    }
    let names: HashSet<&str> = parts.iter().map(|p| p.name).collect();
    for part in &parts {
        let lower = part.name.to_ascii_lowercase();
        if lower.starts_with("basic/")
            || lower.starts_with("scripts/")
            || (lower.starts_with("meta-inf/") && lower.ends_with("signatures.xml"))
            || lower.ends_with("vba.bin")
        {
            return Err(PROTECTED.into());
        }
        if part.name.ends_with(".xml") {
            odp_xml(part, &names)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
pub(crate) enum OutputKind {
    Docx,
    Pptx,
}
#[cfg(target_os = "macos")]
impl OutputKind {
    fn main_part(self) -> &'static [u8] {
        match self {
            Self::Docx => b"word/document.xml",
            Self::Pptx => b"ppt/presentation.xml",
        }
    }
    fn extension(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Pptx => "pptx",
        }
    }
    fn filter(self) -> &'static str {
        match self {
            Self::Docx => "docx:Office Open XML Text",
            Self::Pptx => "pptx:Impress MS PowerPoint 2007 XML",
        }
    }
}
#[cfg(target_os = "macos")]
pub(crate) fn libreoffice_available() -> bool {
    std::path::Path::new(native::LIBREOFFICE).is_file()
}

#[cfg(any(target_os = "macos", test))]
fn check_output_parts(parts: &[ZipPart<'_>]) -> Result<(), String> {
    for part in parts {
        let lower = part.name.to_ascii_lowercase();
        if lower.starts_with("_xmlsignatures/") || lower.ends_with("vbaproject.bin") {
            return Err(PROTECTED.into());
        }
        if !(part.name.ends_with(".rels")
            || part.name == "word/settings.xml"
            || part.name == "[Content_Types].xml")
        {
            continue;
        }
        let source = std::str::from_utf8(&part.bytes).map_err(|_| INVALID)?;
        let mut reader = Reader::from_str(source);
        loop {
            match reader.read_event().map_err(|_| INVALID)? {
                Event::Start(e) | Event::Empty(e) => {
                    let local = e.local_name();
                    let tag = local.as_ref();
                    let mut attrs = std::collections::HashMap::new();
                    for attr in e.attributes() {
                        let attr = attr.map_err(|_| INVALID)?;
                        attrs.insert(
                            attr.key.local_name().as_ref().to_string(),
                            attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                .map_err(|_| INVALID)?
                                .into_owned(),
                        );
                    }
                    if (tag == "writeProtection" && attrs.keys().any(|key| key != "recommended"))
                        || (tag == "documentProtection"
                            && attrs
                                .get("enforcement")
                                .is_none_or(|v| !matches!(v.as_str(), "0" | "false" | "off")))
                    {
                        return Err(PROTECTED.into());
                    }
                    if attrs
                        .get("ContentType")
                        .is_some_and(|v| v.to_ascii_lowercase().contains("macroenabled"))
                    {
                        return Err(PROTECTED.into());
                    }
                    if tag == "Relationship"
                        && attrs
                            .get("TargetMode")
                            .is_some_and(|v| v.eq_ignore_ascii_case("External"))
                    {
                        if !attrs.get("Type").is_some_and(|v| v.ends_with("/hyperlink")) {
                            return Err(EXTERNAL.into());
                        }
                        let url = attrs
                            .get("Target")
                            .and_then(|v| crate::Url::parse(v).ok())
                            .ok_or(EXTERNAL)?;
                        if !matches!(url.scheme(), "https" | "http" | "mailto") {
                            return Err(EXTERNAL.into());
                        }
                    }
                }
                Event::DocType(_) | Event::PI(_) => return Err(PROTECTED.into()),
                Event::Eof => break,
                _ => {}
            }
        }
    }
    Ok(())
}

#[cfg(all(test, folio_tauri))]
mod protection_tests {
    use super::*;

    #[test]
    fn borrowed_and_streamed_entries_preserve_data_and_enforce_actual_sizes() {
        for deflated in [false, true] {
            for name in [
                b"content.xml".as_slice(),
                b"Pictures/photo.jpg",
                b"mimetype",
            ] {
                let length = 65539;
                let mut package = crate::tests::media_package(name, deflated, length);
                let parts = zip_parts(&package, &[name]).unwrap();
                let part = &parts[0];
                if name.ends_with(b".jpg") {
                    assert!(part.bytes.is_empty());
                } else {
                    assert_eq!(part.bytes.len(), length);
                    assert!(part.bytes.iter().all(|b| *b == 42));
                    assert_eq!(matches!(part.bytes, Cow::Owned(_)), deflated);
                }
                let cen = package.len() - (22 + 46 + name.len());
                for actual in [length - 1, length + 1] {
                    package[cen + 24..cen + 28].copy_from_slice(&(actual as u32).to_le_bytes());
                    assert!(zip_parts(&package, &[name]).is_err());
                }
            }
        }
    }

    #[test]
    fn readonly_recommendations_are_allowed_but_output_protection_is_not() {
        let part = |xml: &str| ZipPart {
            name: "word/settings.xml",
            bytes: Cow::Owned(xml.as_bytes().to_vec()),
        };
        assert!(check_output_parts(&[part(
            r#"<settings><writeProtection recommended="true"/></settings>"#
        )])
        .is_ok());
        assert!(check_output_parts(&[part(
            r#"<settings><documentProtection enforcement="0"/></settings>"#
        )])
        .is_ok());
        for xml in [
            r#"<settings><writeProtection hash="abcd"/></settings>"#,
            r#"<settings><documentProtection enforcement="true"/></settings>"#,
        ] {
            assert!(check_output_parts(&[part(xml)]).is_err());
        }
    }

    #[test]
    fn odf_editing_protection_and_external_output_resources_are_rejected() {
        for xml in [
            r#"<root protected="true"/>"#,
            r#"<root protection-key="abcd"/>"#,
        ] {
            assert!(odp_xml(
                &ZipPart {
                    name: "content.xml",
                    bytes: Cow::Borrowed(xml.as_bytes())
                },
                &HashSet::new()
            )
            .is_err());
        }
        let part = |kind: &str, target: &str| {
            ZipPart { name: "word/_rels/document.xml.rels", bytes: format!(r#"<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" TargetMode="External" Target="{target}"/></Relationships>"#).into_bytes().into() }
        };
        assert!(check_output_parts(&[part("hyperlink", "https://example.com/")]).is_ok());
        assert!(check_output_parts(&[part("image", "https://example.com/a.png")]).is_err());
        assert!(check_output_parts(&[part("hyperlink", "file:///private/secret")]).is_err());
    }
}
#[cfg(target_os = "macos")]
pub(crate) mod native {
    use super::*;
    use std::os::unix::process::CommandExt;
    use std::{
        fs,
        path::Path,
        process::{Child, Command, Stdio},
        time::Duration,
    };
    pub(crate) const LIBREOFFICE: &str = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
    const SANDBOX: &str = "/usr/bin/sandbox-exec";
    const ERROR: &str = "문서를 변환하지 못했습니다. 암호·손상 또는 지원하지 않는 내용을 확인해 주세요. 원본은 변경하지 않았습니다.";
    static CONVERSION: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

    pub(crate) struct ConversionProcess(pub(crate) Child);
    impl Drop for ConversionProcess {
        fn drop(&mut self) {
            unsafe extern "C" {
                fn kill(pid: i32, signal: i32) -> i32;
            }
            // This group was created for this one conversion. Never target any
            // existing LibreOffice instance or the user's normal profile.
            unsafe {
                kill(-(self.0.id() as i32), 9);
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn quoted_path(path: &Path) -> Result<String, String> {
        let path = path.to_str().ok_or(ERROR)?;
        Ok(format!(
            "\"{}\"",
            path.replace('\\', "\\\\").replace('"', "\\\"")
        ))
    }

    fn sandbox_profile(root: &Path) -> Result<String, String> {
        // macOS and LibreOffice inspect each ancestor directory while resolving
        // the private temporary path. Allow only those directories themselves,
        // never their other files or descendant contents.
        let ancestors = root
            .ancestors()
            .skip(1)
            .map(|path| quoted_path(path).map(|p| format!("(literal {p})")))
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        let root = quoted_path(root)?;
        Ok(format!(
            r#"(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(deny file-read-data)
(allow file-read-data {ancestors} (subpath "/Applications/LibreOffice.app") (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/private/etc") (subpath "/private/var/db") (subpath "/Library/Fonts") (subpath "/Library/Application Support/LibreOffice") (subpath {root}) (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))
(deny file-write*)
(allow file-write* (subpath {root}) (literal "/dev/null"))"#
        ))
    }

    pub(crate) async fn wait(
        mut process: ConversionProcess,
        output: &Path,
        timeout: Duration,
    ) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if fs::metadata(output).is_ok_and(|meta| meta.len() > MAX_DOCUMENT_BYTES as u64) {
                return Err("변환한 문서가 32MB를 초과합니다.".into());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(
                    "문서 변환 시간이 30초를 초과했습니다. 원본은 변경하지 않았습니다.".into(),
                );
            }
            if let Some(status) = process.0.try_wait().map_err(|_| ERROR)? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(ERROR.into())
                };
            }
            tokio::time::sleep_until(
                (tokio::time::Instant::now() + Duration::from_millis(25)).min(deadline),
            )
            .await;
        }
    }

    pub(crate) fn read_output(path: &Path, kind: OutputKind) -> Result<Vec<u8>, String> {
        let file = fs::File::open(path).map_err(|_| ERROR)?;
        let metadata = file.metadata().map_err(|_| ERROR)?;
        let len = metadata.len();
        if !metadata.is_file() {
            return Err(ERROR.into());
        }
        if len > MAX_DOCUMENT_BYTES as u64 {
            return Err("변환한 문서가 32MB를 초과합니다.".into());
        }
        // Keep room for the conversion warnings attached by the binary IPC.
        let mut bytes = Vec::with_capacity(len as usize + 512);
        file.take(len + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| ERROR)?;
        if bytes.len() as u64 != len
            || !crate::is_zip_package(&bytes, &[b"[Content_Types].xml", kind.main_part()], true)
        {
            return Err(ERROR.into());
        }
        let parts = zip_parts(&bytes, &[b"[Content_Types].xml", kind.main_part()])?;
        check_output_parts(&parts)?;
        Ok(bytes)
    }

    pub(crate) async fn run_textutil(
        input: &Path,
        output: &Path,
        input_format: &str,
        output_format: &str,
    ) -> Result<(), String> {
        let root = input
            .parent()
            .ok_or(ERROR)?
            .canonicalize()
            .map_err(|_| ERROR)?;
        if output
            .parent()
            .ok_or(ERROR)?
            .canonicalize()
            .map_err(|_| ERROR)?
            != root
        {
            return Err(ERROR.into());
        }
        // Foundation otherwise creates an atomic replacement directory in the
        // user's global TemporaryItems. Keep all writes inside our own folder.
        let output_file = fs::File::create(output).map_err(|_| ERROR)?;
        let process = Command::new(SANDBOX)
            .args([
                "-p",
                &sandbox_profile(&root)?,
                "/usr/bin/textutil",
                "-convert",
                output_format,
                "-format",
                input_format,
                "-noload",
                "-nostore",
                "-stdout",
            ])
            .arg("--")
            .arg(input)
            .current_dir(&root)
            .env("TMPDIR", &root)
            .stdin(Stdio::null())
            .stdout(Stdio::from(output_file))
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|_| ERROR)?;
        wait(ConversionProcess(process), output, Duration::from_secs(30)).await
    }

    pub(crate) async fn convert(
        bytes: &[u8],
        format: &str,
        kind: OutputKind,
    ) -> Result<Vec<u8>, String> {
        if !Path::new(LIBREOFFICE).is_file() {
            return Err(
                "Office 사본으로 가져오려면 /Applications에 LibreOffice를 설치해 주세요.".into(),
            );
        }
        if !Path::new(SANDBOX).is_file() {
            return Err("이 macOS에서는 격리된 문서 변환을 실행할 수 없습니다. Office 사본을 사용해 주세요.".into());
        }
        let _permit = CONVERSION
            .acquire()
            .await
            .map_err(|_| "다른 문서를 변환 중입니다. 완료 후 다시 시도해 주세요.")?;
        // The AF_UNIX IPC path must fit macOS's short sockaddr_un limit.
        // A private directory under /private/tmp keeps all IPC inside the sandbox.
        let directory = tempfile::Builder::new()
            .prefix("officer-")
            .tempdir_in("/private/tmp")
            .map_err(|_| ERROR)?;
        let root = directory.path().canonicalize().map_err(|_| ERROR)?;
        let input = root.join(format!("source.{format}"));
        let output_dir = root.join("output");
        let profile = root.join("profile");
        let temp = root.join("tmp");
        fs::create_dir_all(profile.join("user")).map_err(|_| ERROR)?;
        fs::create_dir(&output_dir).map_err(|_| ERROR)?;
        fs::create_dir(&temp).map_err(|_| ERROR)?;
        let properties = [
            "DisableMacrosExecution",
            "DisableActiveContent",
            "DisablePythonRuntime",
            "DisableOLEAutomation",
            "BlockUntrustedRefererLinks",
        ]
        .map(|name| format!("<prop oor:name=\"{name}\" oor:op=\"fuse\"><value>true</value></prop>"))
        .join("");
        fs::write(profile.join("user/registrymodifications.xcu"), format!("<?xml version=\"1.0\"?><oor:items xmlns:oor=\"http://openoffice.org/2001/registry\"><item oor:path=\"/org.openoffice.Office.Common/Security/Scripting\">{properties}</item></oor:items>")).map_err(|_| ERROR)?;
        fs::write(&input, bytes).map_err(|_| ERROR)?;
        let profile_url = crate::Url::from_directory_path(&profile).map_err(|_| ERROR)?;
        let child = Command::new(SANDBOX)
            .args(["-p", &sandbox_profile(&root)?, LIBREOFFICE])
            .arg(format!("-env:UserInstallation={profile_url}"))
            .arg(format!("-env:OSL_SOCKET_PATH={}", root.display()))
            .args([
                "--headless",
                "--norestore",
                "--nodefault",
                "--convert-to",
                kind.filter(),
                "--outdir",
            ])
            .arg(&output_dir)
            .arg(&input)
            .env("TMPDIR", &temp)
            .current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|_| ERROR)?;
        let output = output_dir.join(format!("source.{}", kind.extension()));
        wait(ConversionProcess(child), &output, Duration::from_secs(30)).await?;
        read_output(&output, kind)
    }

    #[cfg(all(test, folio_tauri))]
    mod tests {
        use super::*;

        #[test]
        fn sandbox_blocks_ip_access_and_unrelated_local_files() {
            use std::net::TcpListener;
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path().canonicalize().unwrap();
            let other = tempfile::tempdir().unwrap();
            let outside = other.path().join("private.txt");
            fs::write(&outside, b"private test content").unwrap();
            let inside = root.join("allowed.txt");
            fs::write(&inside, b"allowed").unwrap();
            let policy = sandbox_profile(&root).unwrap();
            let run = |program: &str, arguments: &[&std::ffi::OsStr]| {
                Command::new(SANDBOX)
                    .args(["-p", &policy, program])
                    .args(arguments)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .unwrap()
            };
            assert!(run("/bin/cat", &[inside.as_os_str()]).success());
            assert!(!run("/bin/cat", &[outside.as_os_str()]).success());
            assert!(!run(
                "/bin/sh",
                &[
                    "-c".as_ref(),
                    "echo changed > \"$1\"".as_ref(),
                    "officer-test".as_ref(),
                    outside.as_os_str()
                ]
            )
            .success());
            assert_eq!(fs::read(&outside).unwrap(), b"private test content");
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}/", listener.local_addr().unwrap());
            assert!(!run(
                "/usr/bin/curl",
                &[
                    "--noproxy".as_ref(),
                    "*".as_ref(),
                    "--max-time".as_ref(),
                    "1".as_ref(),
                    url.as_ref()
                ]
            )
            .success());
            assert_eq!(
                listener.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }

        fn owned_group(root: &Path) -> (ConversionProcess, u32) {
            let pidfile = root.join("helper.pid");
            let child = Command::new("/bin/sh")
                .args(["-c", "sleep 20 & echo $! > \"$1\"; wait", "officer-test"])
                .arg(&pidfile)
                .process_group(0)
                .spawn()
                .unwrap();
            let process = ConversionProcess(child);
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            let helper = loop {
                if let Some(pid) = fs::read_to_string(&pidfile)
                    .ok()
                    .and_then(|text| text.trim().parse::<u32>().ok())
                {
                    break pid;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "helper PID was not published"
                );
                std::thread::sleep(Duration::from_millis(10));
            };
            (process, helper)
        }

        fn assert_terminated(pid: u32) {
            // wait() reaps the group leader. Its helpers can still be exiting
            // when macOS first reports their status under heavy CPU load.
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            loop {
                let output = Command::new("/bin/ps")
                    .args(["-o", "stat=", "-p", &pid.to_string()])
                    .output()
                    .unwrap();
                let status = String::from_utf8_lossy(&output.stdout);
                if status.trim().is_empty() || status.trim().starts_with('Z') {
                    return;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "owned helper {pid} is still running: {status}"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        #[test]
        fn timeout_and_cancellation_terminate_only_owned_process_groups() {
            let directory = tempfile::tempdir().unwrap();
            let (unrelated, unrelated_helper) = owned_group(directory.path());
            let child_dir = tempfile::tempdir().unwrap();
            let (process, helper) = owned_group(child_dir.path());
            let leader = process.0.id();
            let output = child_dir.path().join("missing.pptx");
            let error =
                tauri::async_runtime::block_on(wait(process, &output, Duration::ZERO)).unwrap_err();
            assert!(error.contains("30초"));
            assert_terminated(leader);
            assert_terminated(helper);
            let cancel_dir = tempfile::tempdir().unwrap();
            let (process, helper) = owned_group(cancel_dir.path());
            // Dropping the pending command owns and drops the whole process guard.
            drop(wait(process, &output, Duration::from_secs(30)));
            assert_terminated(helper);
            assert!(Command::new("/bin/kill")
                .args(["-0", &unrelated_helper.to_string()])
                .status()
                .unwrap()
                .success());
            drop(unrelated);
        }

        #[test]
        fn conversion_output_must_exist_be_bounded_and_be_pptx() {
            let directory = tempfile::tempdir().unwrap();
            let output = directory.path().join("result.pptx");
            assert!(read_output(&output, OutputKind::Pptx).is_err());
            fs::write(&output, b"not a presentation").unwrap();
            assert!(read_output(&output, OutputKind::Pptx).is_err());
            fs::File::create(&output)
                .unwrap()
                .set_len(MAX_DOCUMENT_BYTES as u64 + 1)
                .unwrap();
            assert!(read_output(&output, OutputKind::Pptx)
                .unwrap_err()
                .contains("32MB"));
        }
    }
}
