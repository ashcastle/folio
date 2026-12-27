//! A document crosses WebKit as one binary message. The payload is followed by a
//! small UTF-8 metadata object and its length (little-endian). No path lookup here.
use super::DocumentFile;
use tauri::ipc::Response;

pub fn opened(file: Option<DocumentFile>) -> Result<Response, String> {
    let Some(document) = file else {
        return Ok(Response::new(Vec::<u8>::new()));
    };
    let mut bytes = document.bytes;
    #[derive(serde::Serialize)]
    struct Metadata<'a> {
        path: &'a str,
        name: &'a str,
        version: &'a str,
    }
    let header = Metadata {
        path: &document.path,
        name: &document.name,
        version: &document.version,
    };
    bytes.reserve_exact(header.path.len() + header.name.len() + header.version.len() + 48);
    packet(bytes, &header)
}

fn packet(mut bytes: Vec<u8>, header: &impl serde::Serialize) -> Result<Response, String> {
    let size = bytes.len();
    serde_json::to_writer(&mut bytes, &header).map_err(|e| e.to_string())?;
    let length = u32::try_from(bytes.len() - size).map_err(|_| "파일 경로가 너무 깁니다.")?;
    bytes.extend(length.to_le_bytes());
    debug_assert_eq!(bytes.len(), size + length as usize + 4);
    Ok(Response::new(bytes))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Destination {
    path: Option<String>,
    suggested_name: String,
    expected_version: Option<String>,
}

fn metadata(header: &str) -> Result<Destination, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let error = "문서 저장 정보가 올바르지 않습니다.";
    if header.len() > 8192 {
        return Err(error.into());
    }
    let input = STANDARD.decode(header).map_err(|_| error)?;
    serde_json::from_slice(&input).map_err(|_| error.to_owned())
}

#[tauri::command]
pub async fn save_document_bytes(
    app: tauri::AppHandle,
    access: tauri::State<'_, super::DocumentAccess>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<super::SavedFile>, String> {
    let head = request
        .headers()
        .get("x-officer-document")
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default();
    let dest = metadata(head)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("문서를 전달하지 못했습니다.".into());
    };
    // Both modes go through exactly the same access, format, version and atomic write checks.
    super::save_document_payload(
        app,
        access,
        bytes.as_slice().into(),
        dest.path,
        dest.suggested_name,
        dest.expected_version,
    )
    .await
}

fn raw<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) if bytes.len() <= super::MAX_DOCUMENT_BYTES => Ok(bytes),
        _ => Err("32 MB 이하의 문서 파일만 지원합니다.".into()),
    }
}

async fn convert(input: &[u8], format: &str) -> Result<Response, String> {
    let result = match format {
        "ppt" | "odp" => super::document_import::DocumentImportResult {
            bytes: super::presentation_import::convert(input, format).await?,
            warnings: Vec::new(),
        },
        "doc" | "rtf" | "odt" => super::document_import::convert(input, format).await?,
        _ => return Err("지원하지 않는 가져오기 형식입니다.".into()),
    };
    packet(result.bytes, &result.warnings)
}

#[tauri::command]
pub async fn convert_import_bytes(request: tauri::ipc::Request<'_>) -> Result<Response, String> {
    let format = request
        .headers()
        .get("x-officer-format")
        .and_then(|s| s.to_str().ok())
        .unwrap_or_default();
    convert(raw(&request)?, format).await
}

fn print_title(value: &str) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let error = "인쇄 제목을 확인해 주세요.";
    if value.len() > 8192 {
        return Err(error.into());
    }
    let bytes = STANDARD.decode(value).map_err(|_| error)?;
    String::from_utf8(bytes).map_err(|_| error.into())
}

#[tauri::command]
pub async fn print_pdf_bytes(
    app: tauri::AppHandle,
    access: tauri::State<'_, super::PrintAccess>,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let title = request
        .headers()
        .get("x-officer-title")
        .map(|value| print_title(value.to_str().map_err(|_| "인쇄 제목을 확인해 주세요.")?))
        .transpose()?;
    let bytes = raw(&request)?;
    super::validate_document_bytes(bytes, super::DocumentFormat::Pdf)?;
    // The main-thread print operation may outlive this IPC request.
    super::pdf_print::print_pdf_document(app, access, bytes.to_vec(), title).await
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use tauri::ipc::{InvokeResponseBody, IpcResponse};
    #[test]
    fn validates_binary_print_titles_and_imports_before_conversion() {
        let title = "도표 📊.pdf";
        assert_eq!(print_title(&STANDARD.encode(title)).unwrap(), title);
        for bad in ["!".into(), STANDARD.encode([0xff]), "AAAA".repeat(2049)] {
            assert!(print_title(&bad).is_err());
        }
        for kind in ["doc", "rtf", "odt", "ppt", "odp", "exe"] {
            assert!(tauri::async_runtime::block_on(convert(b"invalid", kind)).is_err());
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn converted_binary_has_an_independent_warnings_trailer() {
        let text = format!(
            r"{{\rtf1\ansi {} \u-10916?\u-20992?}}",
            "Officer ".repeat(2200)
        );
        let result = tauri::async_runtime::block_on(convert(text.as_bytes(), "rtf")).unwrap();
        let InvokeResponseBody::Raw(buf) = result.body().unwrap() else {
            panic!()
        };
        let end = buf.len() - 4;
        let length = u32::from_le_bytes(buf[end..].try_into().unwrap()) as usize;
        let (converted, metadata) = buf[..end].split_at(end - length);
        let _: Vec<String> = serde_json::from_slice(metadata).unwrap();
        let docx = crate::native_conversion::zip_parts(converted, &[b"word/document.xml"]).unwrap();
        let main = docx
            .iter()
            .find(|part| part.name == "word/document.xml")
            .unwrap();
        let xml = std::str::from_utf8(&main.bytes).unwrap();
        assert_eq!(xml.matches("Officer").count(), 2200);
    }

    #[test]
    fn document_and_metadata_are_separate() {
        for src in [vec![], vec![0, 255, 128, 0], vec![253; 1024 * 1024]] {
            let file = DocumentFile {
                bytes: src.clone(),
                path: "/한글/표.xlsx".into(),
                name: "표.xlsx".into(),
                version: "original".into(),
            };
            let InvokeResponseBody::Raw(buf) = opened(Some(file)).unwrap().body().unwrap() else {
                panic!()
            };
            let end = buf.len() - 4;
            let n = u32::from_le_bytes(buf[end..].try_into().unwrap()) as usize;
            assert_eq!(src, buf[..end - n]);
            let m: serde_json::Value = serde_json::from_slice(&buf[end - n..end]).unwrap();
            assert_eq!(m["name"], "표.xlsx");
            assert_eq!(m["version"], "original");
            assert_eq!(m["path"], "/한글/표.xlsx");
        }
        assert!(
            matches!(opened(None).unwrap().body().unwrap(),InvokeResponseBody::Raw(b) if b.is_empty())
        );
    }
    #[test]
    fn invalid_metadata_cannot_replace_the_body() {
        for text in [
            "!",
            "",
            &"a".repeat(8193),
            &STANDARD.encode(br#"{"suggestedName":"x","bytes":[]}"#),
        ] {
            assert!(metadata(text).is_err());
        }
        let info =
            metadata(&STANDARD.encode(r#"{"suggestedName":"기록.md","path":null}"#)).unwrap();
        assert_eq!(info.suggested_name, "기록.md");
        assert!(info.path.is_none());
    }
}
