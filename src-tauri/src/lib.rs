#[cfg(target_os = "android")]
use android::{
    open_document, open_markdown_link, print_document, read_markdown_image, save_document,
    take_opened_document,
};
mod ai_connection;
mod ai_progress;
#[cfg(target_os = "android")]
mod android;
mod codex_auth;
mod codex_models;
mod document_import;
mod document_io;
mod openrouter_login;
#[cfg(any(test, not(target_os = "android")))]
use document_io::document_version;
#[cfg(not(target_os = "android"))]
mod document_ipc;
#[cfg(all(test, not(target_os = "android")))]
mod io_bench;
#[cfg(any(test, not(target_os = "android")))]
mod markdown;
mod mixed_document_print;
#[cfg(any(test, target_os = "android"))]
mod mobile_transfer;
mod native_conversion;
mod office_package;
use office_package::is_zip_package;
mod pdf_print;
mod presentation_import;
#[cfg(target_os = "macos")]
mod print_panel;
#[cfg(target_os = "macos")]
mod quit_guard;
mod recent;
#[cfg(any(officer_studio, test))]
mod studio;
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
#[cfg(any(test, not(target_os = "android")))]
use std::sync::atomic::AtomicU8;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager};
#[cfg(any(test, not(target_os = "android")))]
use tauri_plugin_dialog::DialogExt;

const MAX_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;
#[tauri::command]
async fn leave_android_editor(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        android::leave_editor(app).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("Android에서만 사용할 수 있습니다.".into())
    }
}
const MAX_PENDING_DOCUMENT_OPENS: usize = 64;
const DOCUMENTS_OPENED_EVENT: &str = "officer:documents-opened";
const HWP3_SIGNATURE: &[u8] = b"HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05";
const MAX_AI_CONTEXT_BYTES: usize = 200_000;
const MAX_AI_INSTRUCTION_BYTES: usize = 12_000;
const MAX_AI_RESPONSE_BYTES: usize = 128 * 1024;
const MAX_AI_TOOL_CALLS: usize = 40;
const MAX_PRINT_HTML_BYTES: usize = 64 * 1024 * 1024;
#[cfg(any(test, not(target_os = "android")))]
const PRINT_ASSET_TIMEOUT: Duration = Duration::from_secs(5);
#[cfg(any(test, not(target_os = "android")))]
const PRINT_ASSET_POLL_INTERVAL: Duration = Duration::from_millis(50);

// Executed only by the native evaluator; document scripts remain blocked by CSP.
// Return a plain snapshot because WKWebView does not await a returned Promise.
#[cfg(any(test, not(target_os = "android")))]
const PRINT_READINESS_SCRIPT: &str = r#"(() => {
  try {
    const key = '__officerNativePrintReadiness';
    if (!Object.prototype.hasOwnProperty.call(window, key)) {
      const state = { ready: false, failed: false };
      Object.defineProperty(window, key, { value: state });
      const images = [...document.images];
      for (const element of document.querySelectorAll('svg image')) {
        const href = element.getAttribute('href') || element.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        if (href) {
          const image = new Image();
          image.src = href;
          images.push(image);
        }
      }
      const decode = image => {
        if (typeof image.decode === 'function') return image.decode();
        if (image.complete) return image.naturalWidth > 0 ? Promise.resolve() : Promise.reject();
        return new Promise((resolve, reject) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', reject, { once: true });
        });
      };
      void document.documentElement.getBoundingClientRect();
      Promise.all(images.map(decode)).then(async () => {
        if (!document.fonts) throw new Error('Font readiness is unavailable');
        await document.fonts.ready;
        if ([...document.fonts].some(font => font.status === 'error')) throw new Error('Font loading failed');
        void document.documentElement.getBoundingClientRect();
        state.ready = true;
      }).catch(() => { state.failed = true; });
    }
    const state = window[key];
    return { ready: state.ready === true, failed: state.failed === true };
  } catch (_) {
    return { ready: false, failed: true };
  }
})()"#;

#[derive(Default)]
struct DocumentAccess(Mutex<HashSet<PathBuf>>);

// OS requests can arrive before the webview is ready. Keep paths, not document
// contents, until the editor consumes each request after installing its listener.
#[derive(Default)]
struct PendingDocumentOpens {
    paths: VecDeque<PathBuf>,
    overflowed: bool,
}

#[derive(Default)]
struct DocumentOpenQueue(Mutex<PendingDocumentOpens>);

impl DocumentOpenQueue {
    fn enqueue(&self, paths: impl IntoIterator<Item = PathBuf>) -> Result<bool, String> {
        let mut pending = self
            .0
            .lock()
            .map_err(|_| "파일 열기 요청을 보관하지 못했습니다.".to_string())?;
        let mut changed = false;
        for path in paths {
            if pending.paths.contains(&path) {
                continue;
            }
            if pending.paths.len() >= MAX_PENDING_DOCUMENT_OPENS {
                pending.overflowed = true;
            } else {
                pending.paths.push_back(path);
            }
            changed = true;
        }
        Ok(changed)
    }

    #[cfg(any(test, not(target_os = "android")))]
    fn take(&self) -> Result<Option<PathBuf>, String> {
        let mut pending = self
            .0
            .lock()
            .map_err(|_| "파일 열기 요청을 확인하지 못했습니다.".to_string())?;
        if let Some(path) = pending.paths.pop_front() {
            return Ok(Some(path));
        }
        if std::mem::take(&mut pending.overflowed) {
            return Err(
                "한 번에 64개까지 열 수 있습니다. 나머지 문서는 다시 열어 주세요.".to_string(),
            );
        }
        Ok(None)
    }
}

#[derive(Default)]
struct PrintAccess(#[cfg(any(test, not(target_os = "android")))] AtomicBool);

#[cfg(any(test, not(target_os = "android")))]
struct PrintGuard<'a>(&'a AtomicBool);
#[cfg(any(test, not(target_os = "android")))]
impl Drop for PrintGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl DocumentAccess {
    fn allow(&self, path: &Path) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|_| "파일 접근 상태를 확인하지 못했습니다.".to_string())?
            .insert(path.to_path_buf());
        Ok(())
    }

    fn contains(&self, path: &Path) -> Result<bool, String> {
        Ok(self
            .0
            .lock()
            .map_err(|_| "파일 접근 상태를 확인하지 못했습니다.".to_string())?
            .contains(path))
    }
}

#[derive(Serialize)]
struct DocumentFile {
    path: String,
    name: String,
    #[cfg(not(target_os = "android"))]
    version: String,
    bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
struct SavedFile {
    path: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DocumentFormat {
    Docx,
    Pdf,
    Pptx,
    Ppt,
    Odp,
    Doc,
    Rtf,
    Odt,
    Txt,
    Md,
    Html,
    Hwp,
    Hwpx,
    Xlsx,
    Xls,
    Csv,
    Ods,
    Tsv,
}

impl DocumentFormat {
    fn from_path(path: &Path) -> Result<Self, String> {
        match path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("docx") => Ok(Self::Docx),
            Some("pdf") => Ok(Self::Pdf),
            Some("pptx") => Ok(Self::Pptx),
            Some("ppt") => Ok(Self::Ppt),
            Some("odp") => Ok(Self::Odp),
            Some("doc") => Ok(Self::Doc),
            Some("rtf") => Ok(Self::Rtf),
            Some("odt") => Ok(Self::Odt),
            Some("txt") => Ok(Self::Txt),
            Some("md") => Ok(Self::Md),
            Some("html" | "htm") => Ok(Self::Html),
            Some("hwp") => Ok(Self::Hwp),
            Some("hwpx") => Ok(Self::Hwpx),
            Some("xlsx") => Ok(Self::Xlsx),
            Some("xls") => Ok(Self::Xls),
            Some("csv") => Ok(Self::Csv),
            Some("ods") => Ok(Self::Ods),
            Some("tsv") => Ok(Self::Tsv),
            _ => Err("DOCX, PDF, PPTX, PPT, ODP, DOC, RTF, ODT, TXT, MD, HTML, HWP, HWPX, XLSX, XLS, CSV, ODS, TSV 파일을 선택해 주세요.".to_string()),
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Pdf => "pdf",
            Self::Pptx => "pptx",
            Self::Ppt => "ppt",
            Self::Odp => "odp",
            Self::Doc => "doc",
            Self::Rtf => "rtf",
            Self::Odt => "odt",
            Self::Txt => "txt",
            Self::Md => "md",
            Self::Html => "html",
            Self::Hwp => "hwp",
            Self::Hwpx => "hwpx",
            Self::Xlsx => "xlsx",
            Self::Xls => "xls",
            Self::Csv => "csv",
            Self::Ods => "ods",
            Self::Tsv => "tsv",
        }
    }

    #[cfg(any(test, not(target_os = "android")))]
    fn label(self, ui: &DesktopLanguage) -> &'static str {
        match self {
            Self::Docx => ui.text("Word 문서 (DOCX)", "Word document (DOCX)"),
            Self::Pdf => ui.text("PDF 문서", "PDF document"),
            Self::Pptx => ui.text(
                "PowerPoint 프레젠테이션 (PPTX)",
                "PowerPoint presentation (PPTX)",
            ),
            Self::Ppt => ui.text(
                "PowerPoint 이전 프레젠테이션 (PPT)",
                "PowerPoint 97–2003 presentation (PPT)",
            ),
            Self::Odp => ui.text(
                "OpenDocument 프레젠테이션 (ODP)",
                "OpenDocument presentation (ODP)",
            ),
            Self::Doc => ui.text("Word 이전 문서 (DOC)", "Word 97–2003 document (DOC)"),
            Self::Rtf => ui.text("서식 있는 텍스트 (RTF)", "Rich text (RTF)"),
            Self::Odt => ui.text("OpenDocument 문서 (ODT)", "OpenDocument text (ODT)"),
            Self::Txt => ui.text("텍스트 문서 (TXT)", "Plain text (TXT)"),
            Self::Md => ui.text("Markdown 문서 (MD)", "Markdown document (MD)"),
            Self::Html => ui.text("HTML 문서", "HTML document"),
            Self::Hwp => ui.text("한글 문서 (HWP)", "Hangul document (HWP)"),
            Self::Hwpx => ui.text("한글 표준 문서 (HWPX)", "Hangul document (HWPX)"),
            Self::Xlsx => ui.text("Excel 통합 문서 (XLSX)", "Excel workbook (XLSX)"),
            Self::Xls => ui.text("Excel 이전 통합 문서 (XLS)", "Excel 97–2003 workbook (XLS)"),
            Self::Csv => ui.text("쉼표로 구분된 값 (CSV)", "Comma-separated values (CSV)"),
            Self::Ods => ui.text(
                "OpenDocument 스프레드시트 (ODS)",
                "OpenDocument spreadsheet (ODS)",
            ),
            Self::Tsv => ui.text("탭으로 구분된 값 (TSV)", "Tab-separated values (TSV)"),
        }
    }

    fn can_save(self) -> bool {
        matches!(
            self,
            Self::Docx | Self::Pdf | Self::Pptx | Self::Hwp | Self::Hwpx | Self::Xlsx | Self::Md
        )
    }
}

#[cfg(any(test, not(target_os = "android")))]
fn document_path(path: &Path, append_format: Option<DocumentFormat>) -> Result<PathBuf, String> {
    if path.extension().is_none() {
        if let Some(format) = append_format {
            return Ok(path.with_extension(format.extension()));
        }
    }
    DocumentFormat::from_path(path)?;
    Ok(path.to_path_buf())
}

#[cfg(any(test, not(target_os = "android")))]
fn canonical_destination(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        if !path.is_file() {
            return Err("문서 파일을 선택해 주세요.".to_string());
        }
        return fs::canonicalize(path).map_err(|_| "파일 경로를 확인하지 못했습니다.".to_string());
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| "저장할 폴더를 선택해 주세요.".to_string())?;
    let parent =
        fs::canonicalize(parent).map_err(|_| "저장 폴더에 접근할 수 없습니다.".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "파일 이름을 확인해 주세요.".to_string())?;
    Ok(parent.join(name))
}

// Only reads the CFB directory and the first 48 bytes of FileHeader. The document
// engine validates the rest. Bounds/cycle checks keep malformed input bounded.
// CFB header/directory offsets: MS-CFB sections 2.2, 2.3, 2.6.1.
fn hwp_file_header(bytes: &[u8]) -> Option<[u8; 48]> {
    const FREE: u32 = 0xffff_ffff;
    const END: u32 = 0xffff_fffe;
    fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
        Some(u16::from_le_bytes(
            bytes.get(offset..offset + 2)?.try_into().ok()?,
        ))
    }
    fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
        Some(u32::from_le_bytes(
            bytes.get(offset..offset + 4)?.try_into().ok()?,
        ))
    }
    fn u64_at(bytes: &[u8], offset: usize) -> Option<u64> {
        Some(u64::from_le_bytes(
            bytes.get(offset..offset + 8)?.try_into().ok()?,
        ))
    }
    let major = u16_at(bytes, 26)?;
    let shift = u16_at(bytes, 30)?;
    if !matches!((major, shift), (3, 9) | (4, 12))
        || u16_at(bytes, 28)? != 0xfffe
        || u16_at(bytes, 32)? != 6
    {
        return None;
    }
    let size = 1_usize << shift;
    let sector_count = bytes.len().checked_div(size)?.checked_sub(1)?;
    let sector = |id: u32| -> Option<&[u8]> {
        if id as usize >= sector_count {
            return None;
        }
        let start = (id as usize + 1).checked_mul(size)?;
        bytes.get(start..start + size)
    };
    let fat_count = u32_at(bytes, 44)? as usize;
    if fat_count == 0 || fat_count > sector_count {
        return None;
    }
    let mut fat_sectors = Vec::with_capacity(fat_count);
    let mut seen_fat = HashSet::new();
    let mut add_fat = |id| -> Option<()> {
        if id != FREE {
            if fat_sectors.len() >= fat_count || !seen_fat.insert(id) {
                return None;
            }
            sector(id)?;
            fat_sectors.push(id);
        }
        Some(())
    };
    for offset in (76..512).step_by(4) {
        add_fat(u32_at(bytes, offset)?)?;
    }
    let difat_count = u32_at(bytes, 72)? as usize;
    if difat_count > sector_count {
        return None;
    }
    let mut difat = u32_at(bytes, 68)?;
    let mut seen_difat = HashSet::new();
    for _ in 0..difat_count {
        if !seen_difat.insert(difat) {
            return None;
        }
        let data = sector(difat)?;
        for offset in (0..size - 4).step_by(4) {
            add_fat(u32_at(data, offset)?)?;
        }
        difat = u32_at(data, size - 4)?;
    }
    if fat_sectors.len() != fat_count {
        return None;
    }
    let next = |id: u32| -> Option<u32> {
        let index = id as usize;
        let fat = sector(*fat_sectors.get(index / (size / 4))?)?;
        u32_at(fat, index % (size / 4) * 4)
    };
    let mut directory = u32_at(bytes, 48)?;
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    while directory != END {
        if !seen.insert(directory) {
            return None;
        }
        entries.extend(sector(directory)?.chunks_exact(128));
        directory = next(directory)?;
    }
    let root = *entries.first()?;
    if root[66] != 5 {
        return None;
    }
    let mut pending = vec![u32_at(root, 76)?];
    let mut seen = HashSet::new();
    let mut header = None;
    while let Some(id) = pending.pop() {
        if id == FREE {
            continue;
        }
        if !seen.insert(id) {
            return None;
        }
        let entry = *entries.get(id as usize)?;
        let name_len = u16_at(entry, 64)? as usize;
        if !(2..=64).contains(&name_len) || !name_len.is_multiple_of(2) {
            return None;
        }
        let units: Vec<u16> = entry[..name_len - 2]
            .chunks_exact(2)
            .map(|unit| u16::from_le_bytes([unit[0], unit[1]]))
            .collect();
        let name = String::from_utf16(&units).ok()?;
        if entry[66] == 2 && name.eq_ignore_ascii_case("FileHeader") {
            header = Some(entry);
        }
        pending.push(u32_at(entry, 68)?);
        pending.push(u32_at(entry, 72)?);
    }
    let header = header?;
    let stream_size = u64_at(header, 120)?;
    if stream_size < 48 || stream_size > MAX_DOCUMENT_BYTES as u64 {
        return None;
    }
    let mut start = u32_at(header, 116)?;
    let mut offset = 0_usize;
    if stream_size < u32_at(bytes, 56)? as u64 {
        // FileHeader fits in the first mini-sector (64 bytes). No MiniFAT
        // traversal is necessary to read its identification and protection flags.
        offset = (start as usize).checked_mul(64)?;
        if offset.checked_add(48)? as u64 > u64_at(root, 120)? {
            return None;
        }
        start = u32_at(root, 116)?;
    }
    let mut seen = HashSet::new();
    loop {
        if !seen.insert(start) {
            return None;
        }
        let data = sector(start)?;
        if offset < size {
            return data.get(offset..offset + 48)?.try_into().ok();
        }
        offset -= size;
        start = next(start)?;
    }
}

fn is_xlsx_package(bytes: &[u8]) -> bool {
    office_package::XLSX.matches(bytes)
}

fn is_pptx_package(bytes: &[u8]) -> bool {
    office_package::PPTX.matches(bytes)
}

fn is_opendocument_package(bytes: &[u8]) -> bool {
    // Exact MIME, XML limits and protection markers are checked by the import
    // engine before it hands any content to the spreadsheet parser.
    office_package::OPEN_DOCUMENT.matches(bytes)
}

// Legacy Excel exports also use HTML tables or SpreadsheetML under .xls.
// Only sniff the container here; the bounded spreadsheet parser validates it.
fn is_xls_container(bytes: &[u8]) -> bool {
    if bytes.len() >= 512 && bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
        return true;
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return is_xlsx_package(bytes);
    }
    let prefix = &bytes[..bytes.len().min(65_536)];
    // Tags are ASCII even in CP949/EUC-KR exports. Decode UTF-16 tags explicitly
    // without requiring the system locale or copying the entire input file.
    let text = if prefix.starts_with(&[0xff, 0xfe]) || prefix.starts_with(b"<\0") {
        let start = usize::from(prefix.starts_with(&[0xff, 0xfe])) * 2;
        String::from_utf16_lossy(
            &prefix[start..]
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>(),
        )
    } else if prefix.starts_with(&[0xfe, 0xff]) || prefix.starts_with(b"\0<") {
        let start = usize::from(prefix.starts_with(&[0xfe, 0xff])) * 2;
        String::from_utf16_lossy(
            &prefix[start..]
                .chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect::<Vec<_>>(),
        )
    } else {
        String::from_utf8_lossy(prefix).into_owned()
    };
    let text = text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .to_ascii_lowercase();
    if !text.starts_with('<') || text.contains('\0') {
        return false;
    }
    let has_tag = |tag: &str| {
        text.match_indices(tag).any(|(offset, _)| {
            text.as_bytes()
                .get(offset + tag.len())
                .is_some_and(|next| next.is_ascii_whitespace() || *next == b'>' || *next == b'/')
        })
    };
    has_tag("<html")
        || has_tag("<table")
        || (text.contains("urn:schemas-microsoft-com:office:spreadsheet")
            && (has_tag("<workbook") || text.contains(":workbook")))
}

fn validate_document_bytes(bytes: &[u8], format: DocumentFormat) -> Result<(), String> {
    if bytes.is_empty() {
        if matches!(
            format,
            DocumentFormat::Txt
                | DocumentFormat::Md
                | DocumentFormat::Html
                | DocumentFormat::Csv
                | DocumentFormat::Tsv
        ) {
            return Ok(());
        }
        return Err("빈 파일은 열 수 없습니다.".to_string());
    }
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err("32 MB 이하의 문서 파일만 지원합니다.".to_string());
    }
    match format {
        DocumentFormat::Pdf if pdf_print::has_pdf_header(bytes) => Ok(()),
        DocumentFormat::Pptx if is_pptx_package(bytes) => Ok(()),
        DocumentFormat::Ppt
            if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) =>
        {
            Ok(())
        }
        DocumentFormat::Odp if is_opendocument_package(bytes) => Ok(()),
        DocumentFormat::Xlsx if is_xlsx_package(bytes) => Ok(()),
        DocumentFormat::Xls if is_xls_container(bytes) => Ok(()),
        DocumentFormat::Ods if is_opendocument_package(bytes) => Ok(()),
        DocumentFormat::Csv
        | DocumentFormat::Tsv
        | DocumentFormat::Txt
        | DocumentFormat::Md
        | DocumentFormat::Html
            if document_import::is_text_input(bytes) =>
        {
            Ok(())
        }
        DocumentFormat::Docx | DocumentFormat::Hwpx | DocumentFormat::Odt
            if bytes.starts_with(b"PK\x03\x04") =>
        {
            Ok(())
        }
        DocumentFormat::Doc
            if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
                || document_import::is_rtf_input(bytes) =>
        {
            Ok(())
        }
        DocumentFormat::Rtf if document_import::is_rtf_input(bytes) => Ok(()),
        DocumentFormat::Hwp if bytes.len() >= 158 && bytes.starts_with(HWP3_SIGNATURE) => {
            if bytes[126..128] != [0, 0] {
                Err("암호로 보호된 HWP 문서는 편집할 수 없습니다.".to_string())
            } else {
                Ok(())
            }
        }
        DocumentFormat::Hwp
            if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) =>
        {
            let header = hwp_file_header(bytes)
                .filter(|header| header.starts_with(b"HWP Document File\0"))
                .ok_or_else(|| {
                    "HWP 5.x 파일의 FileHeader 정보를 확인하지 못했습니다.".to_string()
                })?;
            let flags = u32::from_le_bytes(header[36..40].try_into().expect("fixed header range"));
            // Encryption, distribution/DRM, signatures, certificates and pending
            // distribution cannot be round-tripped through a plain editing engine.
            if flags & 0x796 != 0 {
                Err("암호·배포·서명으로 보호된 HWP 문서는 편집할 수 없습니다.".to_string())
            } else {
                Ok(())
            }
        }
        _ => Err(format!(
            "파일 내용이 .{} 형식과 일치하지 않습니다.",
            format.extension()
        )),
    }
}

fn file_identity(path: &Path) -> Result<SavedFile, String> {
    let full_path = path
        .to_str()
        .ok_or_else(|| "이 파일 경로의 문자 형식을 지원하지 않습니다.".to_string())?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "파일 이름을 확인하지 못했습니다.".to_string())?;
    Ok(SavedFile {
        path: full_path.to_owned(),
        name: name.to_owned(),
        version: None,
    })
}

fn suggested_document_name(name: &str) -> String {
    let leaf = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let leaf: String = leaf.chars().filter(|c| !c.is_control()).collect();
    let leaf = leaf.trim();
    if leaf.is_empty() || leaf == "." || leaf == ".." {
        return "문서.docx".to_string();
    }
    // The picker and Save As validation both infer the format from this name.
    // Truncating the extension would turn a long XLSX (or PDF) into a DOCX.
    let path = Path::new(leaf);
    let ext = if DocumentFormat::from_path(path).is_ok() {
        path.extension().and_then(|s| s.to_str()).unwrap_or("docx")
    } else {
        "docx"
    };
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("문서");
    let mut result = String::with_capacity(leaf.len().min(240));
    for ch in stem.chars().take(119 - ext.len()) {
        if result.len() + ch.len_utf8() + 1 + ext.len() > 240 {
            break;
        }
        result.push(ch);
    }
    result.push('.');
    result.push_str(ext);
    result
}

#[cfg(any(test, not(target_os = "android")))]
fn save_as_destination(path: &Path, format: DocumentFormat) -> Result<PathBuf, String> {
    if !format.can_save() {
        return Err("가져온 문서는 DOCX, XLSX 또는 PPTX 사본으로 저장해 주세요.".to_string());
    }
    let normalized = document_path(path, Some(format))?;
    if DocumentFormat::from_path(&normalized)? != format {
        return Err(format!(
            "현재 문서는 .{} 확장자로 저장해 주세요.",
            format.extension()
        ));
    }
    // Adding a missing suffix must not bypass the native dialog's overwrite prompt.
    if normalized != path && normalized.exists() {
        return Err(format!(
            "같은 이름의 문서가 있습니다. 파일 이름에 .{}를 포함해 다시 저장해 주세요.",
            format.extension()
        ));
    }
    canonical_destination(&normalized)
}

fn read_document(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path)
        .map_err(|_| "파일을 열 수 없습니다. 접근 권한을 확인해 주세요.".to_string())?;
    let length = file
        .metadata()
        .map_err(|_| "파일 정보를 읽지 못했습니다.".to_string())?
        .len();
    if length > MAX_DOCUMENT_BYTES as u64 {
        return Err("32 MB 이하의 문서 파일만 지원합니다.".to_string());
    }
    // Leave space for the path, basename, version and the IPC footer. The
    // serializer still grows safely for unusually long escaped names.
    let trailer = path.as_os_str().len() + path.file_name().map_or(0, |s| s.len()) + 96;
    let mut bytes = Vec::with_capacity(length as usize + trailer);
    file.take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "파일을 끝까지 읽지 못했습니다.".to_string())?;
    validate_document_bytes(&bytes, DocumentFormat::from_path(path)?)?;
    Ok(bytes)
}

#[cfg(any(test, not(target_os = "android")))]
fn read_opened_document(selected: &Path) -> Result<(PathBuf, DocumentFile), String> {
    let selected = document_path(selected, None)?;
    let path = canonical_destination(&selected)?;
    let identity = file_identity(&path)?;
    let bytes = read_document(&path)?;
    Ok((
        path,
        DocumentFile {
            path: identity.path,
            name: identity.name,
            #[cfg(not(target_os = "android"))]
            version: document_version(&bytes),
            bytes,
        },
    ))
}

fn queue_document_opens(app: &tauri::AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    match app.state::<DocumentOpenQueue>().enqueue(paths) {
        Ok(true) => {
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(not(target_os = "android"))]
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                // No bytes or paths in the event. The main editor consumes the
                // queue through a validated command; lost startup events are safe.
                let _ = window.emit(DOCUMENTS_OPENED_EVENT, ());
            }
        }
        Ok(false) => {}
        Err(error) => eprintln!("{error}"),
    }
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn document_argument(argument: &std::ffi::OsStr) -> Option<PathBuf> {
    let text = argument.to_string_lossy();
    if text.is_empty() || text.starts_with('-') {
        return None;
    }
    if text.starts_with("file:") {
        return tauri::Url::parse(&text).ok()?.to_file_path().ok();
    }
    // Windows drive letters are paths, not URL schemes. Relative paths are also
    // valid, but non-file URLs must never become local document requests.
    let path = PathBuf::from(argument);
    if path.is_absolute() || tauri::Url::parse(&text).is_err() {
        Some(path)
    } else {
        None
    }
}

#[cfg(any(test, not(target_os = "android")))]
async fn read_queued_document(
    pending: &DocumentOpenQueue,
    access: &DocumentAccess,
) -> Result<Option<DocumentFile>, String> {
    let Some(path) = pending.take()? else {
        return Ok(None);
    };
    let (path, document) = tauri::async_runtime::spawn_blocking(move || {
        read_opened_document(&path).map_err(|error| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            format!("{name}: {error}")
        })
    })
    .await
    .map_err(|_| "파일 열기 작업을 완료하지 못했습니다.".to_string())??;
    access.allow(&path)?;
    Ok(Some(document))
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn take_opened_document(
    pending: tauri::State<'_, DocumentOpenQueue>,
    access: tauri::State<'_, DocumentAccess>,
) -> Result<tauri::ipc::Response, String> {
    document_ipc::opened(read_queued_document(&pending, &access).await?)
}

/// Writes a temporary sibling, flushes it to disk, then replaces the destination.
/// A failed write leaves the previous document intact.
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    checked_write(path, bytes, None)
}

const DOCUMENT_CHANGED: &str = "OFFICER_DOCUMENT_CHANGED";

fn checked_write(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "저장 폴더를 확인하지 못했습니다.".to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|_| "저장 폴더에 파일을 만들 수 없습니다.".to_string())?;
    if let Ok(metadata) = fs::metadata(path) {
        temporary
            .as_file()
            .set_permissions(metadata.permissions())
            .map_err(|_| "기존 파일의 권한을 유지할 수 없습니다.".to_string())?;
    }
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.flush())
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| {
            "문서를 저장하지 못했습니다. 디스크 공간과 권한을 확인해 주세요.".to_string()
        })?;
    {
        let _guard = document_io::commit_guard(path);
        if let Some(expected) = expected {
            // Check immediately before replacement, including deletion, changed
            // symlink targets and files that no longer pass format validation.
            if path.canonicalize().as_deref().ok() != Some(path)
                || !document_io::original_matches(path, expected)
            {
                return Err(DOCUMENT_CHANGED.into());
            }
        }
        temporary.persist(path).map_err(|_| {
            "기존 문서를 교체하지 못했습니다. 파일이 다른 앱에서 사용 중인지 확인해 주세요."
                .to_string()
        })?;
    }
    // Directory fsync is supported on Unix; some platforms reject it. The file
    // itself is synced above and has already been successfully persisted here.
    #[cfg(unix)]
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

// Native dialogs and Android notifications share Folio's selected language.
// Only fixed captions change. Paths, default names and extensions remain literal.
#[derive(Clone, Default)]
struct DesktopLanguage(Arc<AtomicBool>);

impl DesktopLanguage {
    fn receive(&self, payload: &str) -> Option<bool> {
        let english = match serde_json::from_str::<String>(payload).ok()?.as_str() {
            "en" => true,
            "ko" => false,
            _ => return None,
        };
        self.0.store(english, Ordering::Relaxed);
        Some(english)
    }

    fn english(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    fn text(&self, ko: &'static str, en: &'static str) -> &'static str {
        if self.english() {
            en
        } else {
            ko
        }
    }
}

#[test]
fn desktop_dialogs_follow_the_validated_ui_language() {
    let language = DesktopLanguage::default();
    let menu = language.clone();
    assert_eq!(
        DocumentFormat::Xlsx.label(&language),
        "Excel 통합 문서 (XLSX)"
    );
    assert_eq!(menu.receive(r#""en""#), Some(true));
    assert_eq!(
        DocumentFormat::Xlsx.label(&language),
        "Excel workbook (XLSX)"
    );
    for invalid in ["en", "null", r#""en-US""#, r#"{"language":"ko"}"#] {
        assert_eq!(menu.receive(invalid), None);
        assert!(language.english());
    }
    assert_eq!(menu.receive(r#""ko""#), Some(false));
    assert_eq!(
        DocumentFormat::Hwpx.label(&language),
        "한글 표준 문서 (HWPX)"
    );
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn open_document(
    app: tauri::AppHandle,
    access: tauri::State<'_, DocumentAccess>,
) -> Result<tauri::ipc::Response, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let ui = app.state::<DesktopLanguage>();
        let Some(selected) = app
            .dialog()
            .file()
            .set_title(ui.text("문서 열기", "Open document"))
            .add_filter(
                ui.text(
                    "지원 문서 및 통합 문서",
                    "Supported documents and workbooks",
                ),
                &[
                    "docx", "pdf", "pptx", "ppt", "odp", "doc", "rtf", "odt", "txt", "md", "html",
                    "htm", "hwp", "hwpx", "xlsx", "xls", "csv", "ods", "tsv",
                ],
            )
            .add_filter(
                ui.text("스프레드시트 · CSV/TSV", "Spreadsheets and CSV/TSV"),
                &["xlsx", "xls", "csv", "ods", "tsv"],
            )
            .add_filter(DocumentFormat::Docx.label(&ui), &["docx"])
            .add_filter(DocumentFormat::Pdf.label(&ui), &["pdf"])
            .add_filter(
                ui.text(
                    "프레젠테이션 (PPTX, PPT, ODP)",
                    "Presentations (PPTX, PPT, ODP)",
                ),
                &["pptx", "ppt", "odp"],
            )
            .add_filter(
                ui.text("가져올 문서", "Import documents"),
                &["doc", "rtf", "odt", "txt", "md", "html", "htm"],
            )
            .add_filter(
                ui.text("한글 문서 (HWP, HWPX)", "Hangul documents (HWP, HWPX)"),
                &["hwp", "hwpx"],
            )
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let selected = selected
            .into_path()
            .map_err(|_| "로컬 문서 파일을 선택해 주세요.".to_string())?;
        read_opened_document(&selected).map(Some)
    })
    .await
    .map_err(|_| "파일 열기 작업을 완료하지 못했습니다.".to_string())??;
    let Some((path, document)) = result else {
        return document_ipc::opened(None);
    };
    access.allow(&path)?;
    document_ipc::opened(Some(document))
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn save_document(
    app: tauri::AppHandle,
    access: tauri::State<'_, DocumentAccess>,
    bytes: Vec<u8>,
    path: Option<String>,
    suggested_name: String,
    expected_version: Option<String>,
) -> Result<Option<SavedFile>, String> {
    save_document_payload(
        app,
        access,
        bytes.into(),
        path,
        suggested_name,
        expected_version,
    )
    .await
}

#[cfg(not(target_os = "android"))]
async fn save_document_payload(
    app: tauri::AppHandle,
    access: tauri::State<'_, DocumentAccess>,
    bytes: std::borrow::Cow<'_, [u8]>,
    path: Option<String>,
    suggested_name: String,
    expected_version: Option<String>,
) -> Result<Option<SavedFile>, String> {
    let name = suggested_document_name(&suggested_name);
    let format = DocumentFormat::from_path(Path::new(path.as_deref().unwrap_or(&name)))?;
    if !format.can_save() {
        return Err("가져온 문서는 DOCX, XLSX 또는 PPTX 사본으로 저장해 주세요.".to_string());
    }
    validate_document_bytes(&bytes, format)?;
    let overwrite = path.is_some();
    let destination = if let Some(path) = path {
        let path = document_path(Path::new(&path), None)?;
        if canonical_destination(&path).as_ref().ok() != Some(&path) || expected_version.is_none() {
            return Err(DOCUMENT_CHANGED.into());
        }
        if !access.contains(&path)? {
            return Err(
                "이 파일은 현재 앱에서 선택한 파일이 아닙니다. 다른 이름으로 저장해 주세요."
                    .to_string(),
            );
        }
        path
    } else {
        let selected = tauri::async_runtime::spawn_blocking(move || {
            let ui = app.state::<DesktopLanguage>();
            app.dialog()
                .file()
                .set_title(ui.text("문서 저장", "Save document"))
                .add_filter(format.label(&ui), &[format.extension()])
                .set_file_name(name)
                .blocking_save_file()
        })
        .await
        .map_err(|_| "저장 대화상자를 열지 못했습니다.".to_string())?;
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected
            .into_path()
            .map_err(|_| "로컬 저장 폴더를 선택해 주세요.".to_string())?;
        save_as_destination(&path, format)?
    };
    if DocumentFormat::from_path(&destination)? != format {
        return Err("실제 저장 경로의 확장자가 문서 형식과 일치하지 않습니다.".to_string());
    }
    let mut identity = file_identity(&destination)?;
    let version = document_io::persist(
        destination.clone(),
        bytes,
        if overwrite { expected_version } else { None },
    )
    .await?;
    identity.version = Some(version);
    access.allow(&destination)?;
    Ok(Some(identity))
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn read_markdown_image(
    access: tauri::State<'_, DocumentAccess>,
    path: String,
    href: String,
) -> Result<String, String> {
    let path = Path::new(&path)
        .canonicalize()
        .map_err(|_| "Markdown 경로를 확인하세요.")?;
    if DocumentFormat::from_path(&path)? != DocumentFormat::Md || !access.contains(&path)? {
        return Err("현재 앱에서 선택한 Markdown만 읽을 수 있습니다.".into());
    }
    tauri::async_runtime::spawn_blocking(move || markdown::read_image(&path, &href))
        .await
        .map_err(|_| "그림을 읽지 못했습니다.".to_string())?
}
#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn open_markdown_link(href: String) -> Result<(), String> {
    let url = tauri::Url::parse(&href).map_err(|_| "링크가 올바르지 않습니다.")?;
    if !matches!(url.scheme(), "https" | "http" | "mailto")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("웹 주소 또는 이메일 링크만 열 수 있습니다.".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url.as_str())
            .spawn()
            .map_err(|_| "링크를 열 수 없습니다.")?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("이 환경에서는 링크를 복사해 브라우저에서 여세요.".into())
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
struct PrintPage {
    width: f64,
    height: f64,
}

impl Default for PrintPage {
    fn default() -> Self {
        Self {
            width: 210.0,
            height: 297.0,
        }
    }
}

impl PrintPage {
    fn validate(self) -> Result<Self, String> {
        if !self.width.is_finite()
            || !self.height.is_finite()
            || !(20.0..=2000.0).contains(&self.width)
            || !(20.0..=2000.0).contains(&self.height)
        {
            return Err("인쇄 용지의 너비와 높이는 20~2000mm여야 합니다.".to_string());
        }
        Ok(self)
    }
}

fn print_data_url(html: &str) -> Result<tauri::Url, String> {
    if html.trim().is_empty() || html.len() > MAX_PRINT_HTML_BYTES || html.contains('\0') {
        return Err("인쇄할 문서가 없거나 64 MB 제한을 초과했습니다.".to_string());
    }
    // The isolated document can render only its embedded assets. It receives no
    // Tauri capability and cannot fetch external images, execute scripts or submit forms.
    let secured = format!("<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'\">{html}");
    let mut encoded = String::with_capacity(secured.len() + 32);
    encoded.push_str("data:text/html;charset=utf-8,");
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for byte in secured.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push('%');
            encoded.push(HEX[(byte >> 4) as usize] as char);
            encoded.push(HEX[(byte & 15) as usize] as char);
        }
    }
    tauri::Url::parse(&encoded).map_err(|_| "인쇄 문서를 준비하지 못했습니다.".to_string())
}

#[cfg(any(test, not(target_os = "android")))]
fn print_window_error(error: tauri::Error) -> String {
    // Never echo a runtime error: it may include the data URL and document body.
    match error {
        tauri::Error::InvalidWebviewUrl(reason) if reason.contains("webview-data-url") => {
            "이 앱 빌드에 인쇄용 문서 화면 지원이 빠져 있습니다. 앱을 업데이트해 주세요."
        }
        tauri::Error::WindowLabelAlreadyExists(_) | tauri::Error::WebviewLabelAlreadyExists(_) => {
            "이전 인쇄 화면이 아직 열려 있습니다. 인쇄를 마친 뒤 다시 시도해 주세요."
        }
        _ => "인쇄용 임시 화면을 만들지 못했습니다.",
    }
    .to_string()
}

#[cfg(any(test, not(target_os = "android")))]
#[derive(Debug, Deserialize)]
struct PrintReadiness {
    ready: bool,
    failed: bool,
}

#[cfg(any(test, not(target_os = "android")))]
async fn probe_print_readiness(window: &tauri::WebviewWindow) -> Result<PrintReadiness, String> {
    let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
    window
        .eval_with_callback(PRINT_READINESS_SCRIPT, move |snapshot| {
            let _ = sender.try_send(snapshot);
        })
        .map_err(|_| "인쇄 문서의 글꼴과 그림 상태를 확인하지 못했습니다.".to_string())?;
    let snapshot = receiver
        .recv()
        .await
        .ok_or_else(|| "인쇄 문서 준비 확인이 중단되었습니다.".to_string())?;
    serde_json::from_str(&snapshot)
        .map_err(|_| "인쇄 문서의 글꼴과 그림 상태가 올바르지 않습니다.".to_string())
}

#[cfg(any(test, not(target_os = "android")))]
async fn wait_for_print_assets<P, F>(mut probe: P, timeout: Duration) -> Result<(), String>
where
    P: FnMut() -> F,
    F: std::future::Future<Output = Result<PrintReadiness, String>>,
{
    let deadline = tokio::time::Instant::now() + timeout;
    let timeout_error = || "인쇄에 필요한 글꼴과 그림을 5초 안에 준비하지 못했습니다.".to_string();
    loop {
        if tokio::time::Instant::now() >= deadline {
            return Err(timeout_error());
        }
        // The same deadline bounds both slow assets and a missing native eval callback.
        let snapshot = tokio::time::timeout_at(deadline, probe())
            .await
            .map_err(|_| timeout_error())??;
        if snapshot.failed {
            return Err("인쇄에 필요한 글꼴 또는 그림을 불러오지 못했습니다.".to_string());
        }
        if snapshot.ready {
            return Ok(());
        }
        tokio::time::sleep_until(
            (tokio::time::Instant::now() + PRINT_ASSET_POLL_INTERVAL).min(deadline),
        )
        .await;
    }
}

#[cfg(target_os = "macos")]
mod html_print_completion {
    use objc2::{define_class, msg_send, rc::Retained, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSPrintOperation, NSWindow};
    use objc2_foundation::{NSObject, NSObjectProtocol};
    use objc2_web_kit::WKWebView;
    use std::ffi::c_void;
    use std::sync::mpsc::Sender;

    define_class!(
        // NSObject has no subclassing requirements. AppKit invokes completion on main.
        #[unsafe(super = NSObject)]
        #[thread_kind = MainThreadOnly]
        #[ivars = ()]
        struct OfficerHtmlPrintDelegate;

        unsafe impl NSObjectProtocol for OfficerHtmlPrintDelegate {}

        impl OfficerHtmlPrintDelegate {
            // NSPrintOperation's documented didRun selector signature.
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(&self, _operation: &NSPrintOperation, success: bool, context: *mut c_void) {
                // AppKit calls didRun exactly once after completion or cancellation.
                // This consumes the context allocated by start and retains the native
                // objects through the complete operation, including PDF delivery.
                let state = unsafe { Box::from_raw(context.cast::<PrintCompletion>()) };
                let _ = state.sender.send(Ok(success));
            }
        }
    );

    struct PrintCompletion {
        sender: Sender<Result<bool, String>>,
        _operation: Retained<NSPrintOperation>,
        _delegate: Retained<OfficerHtmlPrintDelegate>,
        _webview: Retained<WKWebView>,
        _parent: Retained<NSWindow>,
    }

    pub(super) fn start(
        main: MainThreadMarker,
        operation: Retained<NSPrintOperation>,
        webview: Retained<WKWebView>,
        parent: Retained<NSWindow>,
        sender: Sender<Result<bool, String>>,
        separate_thread: bool,
    ) {
        let allocated = OfficerHtmlPrintDelegate::alloc(main).set_ivars(());
        let delegate: Retained<OfficerHtmlPrintDelegate> =
            unsafe { msg_send![super(allocated), init] };
        let context = Box::into_raw(Box::new(PrintCompletion {
            sender,
            _operation: operation.clone(),
            _delegate: delegate.clone(),
            _webview: webview,
            _parent: parent.clone(),
        }));
        // WKPrintingView treats main-thread drawing as preview. A sheet with
        // secondary-thread printing lets it wait for the actual vector PDF.
        operation.setCanSpawnSeparateThread(separate_thread);
        unsafe {
            operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                &parent,
                Some(&delegate),
                Some(objc2::sel!(printOperationDidRun:success:contextInfo:)),
                context.cast(),
            );
        }
    }
}

#[cfg(target_os = "macos")]
fn print_macos(
    webview: tauri::webview::PlatformWebview,
    parent: &tauri::WebviewWindow,
    page: PrintPage,
    title: Option<&str>,
    sender: std::sync::mpsc::Sender<Result<bool, String>>,
) -> Result<(), String> {
    use objc2::rc::Retained;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSPaperOrientation, NSPrintInfo, NSPrintOperation, NSPrintingPaginationMode, NSWindow,
    };
    use objc2_foundation::{NSCopying, NSObjectProtocol, NSSize};
    use objc2_web_kit::WKWebView;

    let main = MainThreadMarker::new()
        .ok_or_else(|| "인쇄 작업이 주 화면에서 실행되지 않았습니다.".to_string())?;
    if NSPrintOperation::currentOperation(main).is_some() {
        return Err("이미 인쇄 창이 열려 있습니다.".to_string());
    }
    // Retain the native view and visible parent until the sheet's didRun callback.
    let view = unsafe { Retained::retain(webview.inner().cast::<WKWebView>()) }
        .ok_or_else(|| "인쇄 화면에 접근하지 못했습니다.".to_string())?;
    let parent_pointer = parent
        .ns_window()
        .map_err(|_| "인쇄 창을 표시할 주 화면을 찾지 못했습니다.".to_string())?;
    let parent = unsafe { Retained::retain(parent_pointer.cast::<NSWindow>()) }
        .ok_or_else(|| "인쇄 창을 표시할 주 화면을 찾지 못했습니다.".to_string())?;
    if !view.respondsToSelector(objc2::sel!(printOperationWithPrintInfo:)) {
        return Err("이 macOS 버전은 문서 인쇄를 지원하지 않습니다.".to_string());
    }
    let info = NSPrintInfo::sharedPrintInfo().copy();
    let points = 72.0 / 25.4;
    info.setPaperSize(NSSize::new(
        page.width.min(page.height) * points,
        page.width.max(page.height) * points,
    ));
    info.setOrientation(if page.width > page.height {
        NSPaperOrientation::Landscape
    } else {
        NSPaperOrientation::Portrait
    });
    // The standalone HTML owns @page margins, headers and footers. Cocoa must
    // not add a second margin around that already paginated document.
    info.setTopMargin(0.0);
    info.setRightMargin(0.0);
    info.setBottomMargin(0.0);
    info.setLeftMargin(0.0);
    info.setScalingFactor(1.0);
    info.setHorizontallyCentered(false);
    info.setVerticallyCentered(false);
    info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
    info.setVerticalPagination(NSPrintingPaginationMode::Automatic);
    let operation = unsafe { view.printOperationWithPrintInfo(&info) };
    print_panel::configure(&operation, title, false);
    html_print_completion::start(main, operation, view, parent, sender, true);
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn print_document(
    app: tauri::AppHandle,
    access: tauri::State<'_, PrintAccess>,
    html: String,
    title: Option<String>,
    page: Option<PrintPage>,
    pages: Option<Vec<PrintPage>>,
) -> Result<bool, String> {
    #[cfg(not(target_os = "macos"))]
    let _ = title;
    let page = page.unwrap_or_default().validate()?;
    if let Some(pages) = &pages {
        mixed_document_print::validate_pages(pages)?;
    }
    let url = print_data_url(&html)?;
    let initial_url = tauri::Url::parse("about:blank")
        .map_err(|_| "인쇄 화면을 준비하지 못했습니다.".to_string())?;
    if access
        .0
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("이미 인쇄 문서를 준비 중이거나 인쇄 창이 열려 있습니다.".to_string());
    }
    let _guard = PrintGuard(&access.0);
    let (sender, receiver) = std::sync::mpsc::channel::<Result<bool, String>>();
    // 0=loading, 1=printing, 2=aborted, 3=fonts/images (5s), 4=vector PDF (30s).
    // A timeout never cancels an active native dialog where the user may take as long as needed.
    let phase = Arc::new(AtomicU8::new(0));
    let loaded_phase = phase.clone();
    let viewport_width = pages
        .as_ref()
        .map_or((page.width * 96.0 / 25.4).min(4096.0), |pages| {
            (pages.iter().map(|p| p.width).fold(page.width, f64::max) * 96.0 / 25.4).min(8192.0)
        });
    let print_window = tauri::WebviewWindowBuilder::new(
        &app,
        "officer-print",
        tauri::WebviewUrl::External(initial_url),
    )
    .title("Folio 인쇄")
    .visible(false)
    .skip_taskbar(true)
    .incognito(true)
    .inner_size(viewport_width, (page.height * 96.0 / 25.4).min(4096.0))
    .on_navigation(|url| url.scheme() == "data" || url.as_str() == "about:blank")
    .on_page_load(move |window, payload| {
        if payload.event() != tauri::webview::PageLoadEvent::Finished
            || payload.url().scheme() != "data"
            || loaded_phase
                .compare_exchange(0, 3, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
        {
            return;
        }
        let phase = loaded_phase.clone();
        let sender = sender.clone();
        #[cfg(target_os = "macos")]
        let pages = pages.clone();
        #[cfg(target_os = "macos")]
        let title = title.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) =
                wait_for_print_assets(|| probe_print_readiness(&window), PRINT_ASSET_TIMEOUT).await
            {
                phase.store(2, Ordering::Release);
                let _ = sender.send(Err(error));
                return;
            }
            #[cfg(target_os = "macos")]
            let next_phase = if pages.is_some() { 4 } else { 1 };
            #[cfg(not(target_os = "macos"))]
            let next_phase = 1;
            if phase
                .compare_exchange(3, next_phase, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                return;
            }
            #[cfg(target_os = "macos")]
            {
                let mixed_pdf = if let Some(pages) = &pages {
                    match mixed_document_print::prepare(&window, pages).await {
                        Ok(bytes) => {
                            if phase
                                .compare_exchange(4, 1, Ordering::AcqRel, Ordering::Acquire)
                                .is_err()
                            {
                                return;
                            }
                            Some(bytes)
                        }
                        Err(error) => {
                            phase.store(2, Ordering::Release);
                            let _ = sender.send(Err(error));
                            return;
                        }
                    }
                } else {
                    None
                };
                let completed = sender.clone();
                let Some(parent) = window.app_handle().get_webview_window("main") else {
                    let _ = sender.send(Err(
                        "인쇄 창을 표시할 주 화면을 찾지 못했습니다.".to_string()
                    ));
                    return;
                };
                if window
                    .with_webview(move |view| {
                        let result = if let Some(bytes) = mixed_pdf {
                            mixed_document_print::print(
                                view,
                                &parent,
                                &bytes,
                                title.as_deref(),
                                completed.clone(),
                            )
                        } else {
                            print_macos(view, &parent, page, title.as_deref(), completed.clone())
                        };
                        if let Err(error) = result {
                            let _ = completed.send(Err(error));
                        }
                    })
                    .is_err()
                {
                    let _ = sender.send(Err("인쇄 화면에 접근하지 못했습니다.".to_string()));
                }
            }
            #[cfg(target_os = "windows")]
            {
                let completed = sender.clone();
                // WebView2's window.print blocks its evaluation until the dialog closes.
                if window
                    .eval_with_callback("window.print(); true", move |_| {
                        let _ = completed.send(Ok(true));
                    })
                    .is_err()
                {
                    let _ = sender.send(Err("인쇄 창을 열지 못했습니다.".to_string()));
                }
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            {
                let _ = sender.send(
                    window
                        .print()
                        .map(|_| true)
                        .map_err(|_| "인쇄 창을 열지 못했습니다.".to_string()),
                );
            }
        });
    })
    .build()
    .map_err(print_window_error)?;
    // Tauri's builder reserializes HTML data URLs when it injects app CSP.
    // The resulting raw #/? can truncate the document at the OS URL parser.
    // Direct navigation keeps our percent encoding and strict document CSP.
    if print_window.navigate(url).is_err() {
        let _ = print_window.destroy();
        return Err("인쇄 문서를 임시 화면에 불러오지 못했습니다.".to_string());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        match receiver.recv_timeout(Duration::from_secs(30)) {
            Ok(result) => result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                if phase
                    .compare_exchange(0, 2, Ordering::AcqRel, Ordering::Acquire)
                    .is_ok() =>
            {
                Err("인쇄 문서를 30초 안에 불러오지 못했습니다.".to_string())
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => receiver
                .recv()
                .unwrap_or_else(|_| Err("인쇄 작업이 중단되었습니다.".to_string())),
            Err(_) => Err("인쇄 작업이 중단되었습니다.".to_string()),
        }
    })
    .await
    .map_err(|_| "인쇄 작업을 완료하지 못했습니다.".to_string());
    let _ = print_window.destroy();
    result?
}

fn completion_endpoint(endpoint: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(endpoint.trim())
        .map_err(|_| "AI 서버 주소가 올바르지 않습니다.".to_string())?;
    let host = url
        .host_str()
        .ok_or_else(|| "AI 서버 주소에 호스트가 필요합니다.".to_string())?;
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if url.scheme() != "https" && !(url.scheme() == "http" && is_loopback) {
        return Err(
            "AI 서버는 HTTPS를 사용해야 합니다. 로컬 서버만 HTTP를 허용합니다.".to_string(),
        );
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("AI 서버 주소에는 로그인 정보, 쿼리 또는 #를 넣을 수 없습니다.".to_string());
    }
    let path = url.path().trim_end_matches('/');
    let completion_path = if path.ends_with("/chat/completions") {
        path.to_owned()
    } else if path.is_empty() {
        "/v1/chat/completions".to_string()
    } else {
        format!("{path}/chat/completions")
    };
    url.set_path(&completion_path);
    Ok(url)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct AiToolCall {
    name: String,
    arguments: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Serialize)]
struct AiPlan {
    calls: Vec<AiToolCall>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum AiMode {
    #[default]
    Document,
    Spreadsheet,
    Hwp,
    Markdown,
}
impl AiMode {
    fn key(self) -> &'static str {
        match self {
            Self::Document => "document",
            Self::Spreadsheet => "spreadsheet",
            Self::Hwp => "hwp",
            Self::Markdown => "markdown",
        }
    }
}
fn ai_tool_definitions_for(mode: AiMode) -> Result<&'static serde_json::Value, String> {
    use std::sync::OnceLock;
    // Only compiled-in schemas are shared. User requests and tool arguments
    // remain local to their stream. Never grant one editor another's tools.
    type Schema = OnceLock<Result<serde_json::Value, String>>;
    static DOCUMENT: Schema = OnceLock::new();
    static SHEET: Schema = OnceLock::new();
    static HWP: Schema = OnceLock::new();
    static MARKDOWN: Schema = OnceLock::new();
    let (cache, source) = match mode {
        AiMode::Document => (&DOCUMENT, include_str!("../../src/document-ai-tools.json")),
        AiMode::Spreadsheet => (&SHEET, include_str!("../../src/spreadsheet-ai-tools.json")),
        AiMode::Hwp => (&HWP, include_str!("../../src/ai-hwp-tools.json")),
        AiMode::Markdown => (&MARKDOWN, include_str!("../../src/markdown-ai-tools.json")),
    };
    cache
        .get_or_init(|| {
            let mut tools: Vec<serde_json::Value> = serde_json::from_str(source)
                .map_err(|_| "AI 편집 도구 설정을 읽지 못했습니다.".to_string())?;
            let agent: Vec<serde_json::Value> =
                serde_json::from_str(include_str!("../../src/ai-agent-tools.json"))
                    .map_err(|_| "AI 에이전트 도구 설정을 읽지 못했습니다.".to_string())?;
            tools.extend(agent);
            Ok(serde_json::Value::Array(tools))
        })
        .as_ref()
        .map_err(Clone::clone)
}
#[cfg(test)]
fn ai_tool_definitions() -> Result<serde_json::Value, String> {
    ai_tool_definitions_for(AiMode::Document).cloned()
}

fn ai_system_prompt(mode: AiMode) -> String {
    static PROMPTS: std::sync::OnceLock<serde_json::Value> = std::sync::OnceLock::new();
    let prompts = PROMPTS.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/ai-prompts.json"))
            .expect("checked-in AI prompts are valid JSON")
    });
    format!(
        "{}\n\n{}",
        prompts["common"].as_str().expect("common prompt"),
        prompts[mode.key()].as_str().expect("mode prompt")
    )
}

fn validate_ai_input(instruction: &str, context: &str) -> Result<serde_json::Value, String> {
    if instruction.trim().is_empty() || instruction.len() > MAX_AI_INSTRUCTION_BYTES {
        return Err("AI 요청을 입력해 주세요. 요청은 12 KB 이하여야 합니다.".to_string());
    }
    if context.len() > MAX_AI_CONTEXT_BYTES {
        return Err("문서 데이터는 200 KB 이하여야 합니다.".to_string());
    }
    let context: serde_json::Value = serde_json::from_str(context)
        .map_err(|_| "현재 문서 데이터가 올바른 JSON이 아닙니다.".to_string())?;
    if !context.is_object() {
        return Err("현재 문서 데이터는 객체여야 합니다.".to_string());
    }
    Ok(context)
}
fn validate_schema_value(
    value: &serde_json::Value,
    rule: &serde_json::Value,
    depth: usize,
) -> Result<(), String> {
    if depth > 10 {
        return Err("AI 편집 요청의 구조가 너무 깊습니다.".to_string());
    }
    let matches_type = |kind: &str| match kind {
        "string" => value.is_string(),
        "number" => value.as_f64().is_some_and(f64::is_finite),
        "integer" => value.is_i64() || value.is_u64(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        _ => false,
    };
    let valid = rule["type"].as_str().map(matches_type).unwrap_or_else(|| {
        rule["type"].as_array().is_some_and(|types| {
            types
                .iter()
                .any(|kind| kind.as_str().is_some_and(matches_type))
        })
    });
    if !valid {
        return Err("AI 편집 요청의 값 형식이 올바르지 않습니다.".to_string());
    }
    if rule["enum"]
        .as_array()
        .is_some_and(|allowed| !allowed.contains(value))
    {
        return Err("AI 편집 요청에 허용되지 않은 선택 값이 있습니다.".to_string());
    }
    if let Some(text) = value.as_str() {
        let length = text.chars().count() as u64;
        if rule["minLength"].as_u64().is_some_and(|min| length < min)
            || rule["maxLength"].as_u64().is_some_and(|max| length > max)
        {
            return Err("AI 편집 요청의 텍스트 길이가 허용 범위를 벗어났습니다.".to_string());
        }
    }
    if let Some(number) = value.as_f64() {
        if rule["minimum"].as_f64().is_some_and(|min| number < min)
            || rule["maximum"].as_f64().is_some_and(|max| number > max)
            || rule["exclusiveMinimum"]
                .as_f64()
                .is_some_and(|min| number <= min)
            || rule["exclusiveMaximum"]
                .as_f64()
                .is_some_and(|max| number >= max)
        {
            return Err("AI 편집 요청의 숫자가 허용 범위를 벗어났습니다.".to_string());
        }
    }
    if let Some(values) = value.as_array() {
        if rule["minItems"]
            .as_u64()
            .is_some_and(|min| values.len() < min as usize)
            || rule["maxItems"]
                .as_u64()
                .is_some_and(|max| values.len() > max as usize)
        {
            return Err("AI 편집 요청의 배열 크기가 허용 범위를 벗어났습니다.".to_string());
        }
        for entry in values {
            validate_schema_value(entry, &rule["items"], depth + 1)?;
        }
    }
    if let Some(object) = value.as_object() {
        let properties = rule["properties"]
            .as_object()
            .ok_or_else(|| "AI 도구 속성 설정이 올바르지 않습니다.".to_string())?;
        if rule["required"].as_array().is_some_and(|required| {
            required
                .iter()
                .any(|key| !key.as_str().is_some_and(|key| object.contains_key(key)))
        }) {
            return Err("AI 편집 요청에 필수 값이 없습니다.".to_string());
        }
        if rule["minProperties"]
            .as_u64()
            .is_some_and(|min| object.len() < min as usize)
        {
            return Err("AI 편집 요청에 변경할 값이 없습니다.".to_string());
        }
        for (key, entry) in object {
            let child = properties
                .get(key)
                .ok_or_else(|| "AI 편집 요청에 허용되지 않은 값이 있습니다.".to_string())?;
            validate_schema_value(entry, child, depth + 1)?;
        }
    }
    Ok(())
}
fn validate_tool_arguments(
    name: &str,
    arguments: serde_json::Value,
    tools: &serde_json::Value,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let schema = tools
        .as_array()
        .and_then(|tools| tools.iter().find(|tool| tool["function"]["name"] == name))
        .map(|tool| &tool["function"]["parameters"])
        .ok_or_else(|| "AI가 허용되지 않은 편집 도구를 요청했습니다.".to_string())?;
    validate_schema_value(&arguments, schema, 0)?;
    let serde_json::Value::Object(object) = arguments else {
        return Err("AI 편집 도구의 인자는 객체여야 합니다.".to_string());
    };
    Ok(object)
}

fn ai_response_plan_for(body: &[u8], mode: AiMode) -> Result<AiPlan, String> {
    let response: serde_json::Value = serde_json::from_slice(body)
        .map_err(|_| "AI 서버의 응답이 올바른 JSON이 아닙니다.".to_string())?;
    parse_ai_response(&response, mode)
}

fn parse_ai_response(response: &serde_json::Value, mode: AiMode) -> Result<AiPlan, String> {
    let choice = response["choices"]
        .get(0)
        .ok_or_else(|| "AI 서버의 응답에 제안이 없습니다.".to_string())?;
    if choice["finish_reason"] == "length" {
        return Err(
            "AI 응답이 길이 제한으로 잘렸습니다. 요청을 나누어 다시 시도해 주세요.".to_string(),
        );
    }
    if choice["finish_reason"] == "content_filter" || choice["finish_reason"] == "error" {
        return Err("AI 서버가 편집 제안을 완료하지 못했습니다.".to_string());
    }
    let message = choice["message"]["content"]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .map(|text| text.trim().to_owned());
    let tool_calls = &choice["message"]["tool_calls"];
    let mut calls = Vec::new();
    if !tool_calls.is_null() {
        let tool_calls = tool_calls
            .as_array()
            .ok_or_else(|| "AI 편집 도구 응답의 형식이 올바르지 않습니다.".to_string())?;
        if tool_calls.len() > MAX_AI_TOOL_CALLS {
            return Err("AI 편집은 한 번에 최대 40개 작업까지 제안할 수 있습니다.".to_string());
        }
        let definitions = ai_tool_definitions_for(mode)?;
        calls.reserve_exact(tool_calls.len());
        for call in tool_calls {
            if call["type"] != "function" {
                return Err("AI가 허용되지 않은 종류의 도구를 요청했습니다.".to_string());
            }
            let name = call["function"]["name"]
                .as_str()
                .ok_or_else(|| "AI 편집 도구 이름이 없습니다.".to_string())?;
            let encoded_arguments = call["function"]["arguments"]
                .as_str()
                .ok_or_else(|| "AI 편집 도구의 인자는 JSON 문자열이어야 합니다.".to_string())?;
            let arguments: serde_json::Value = serde_json::from_str(encoded_arguments)
                .map_err(|_| "AI 편집 도구의 인자가 올바른 JSON이 아닙니다.".to_string())?;
            let arguments = validate_tool_arguments(name, arguments, definitions)?;
            calls.push(AiToolCall {
                name: name.to_owned(),
                arguments,
            });
        }
    }
    if calls.is_empty() && message.is_none() {
        return Err("AI 서버에서 편집 제안이나 답변을 받지 못했습니다.".to_string());
    }
    Ok(AiPlan { calls, message })
}

#[cfg(test)]
fn ai_response_plan(body: &[u8]) -> Result<AiPlan, String> {
    ai_response_plan_for(body, AiMode::Document)
}

#[tauri::command]
// Keep named Tauri IPC arguments compatible with the browser transport.
#[allow(clippy::too_many_arguments)]
async fn ai_plan(
    endpoint: String,
    model: String,
    api_key: String,
    credential: Option<ai_connection::Credential>,
    instruction: String,
    context: String,
    mode: Option<AiMode>,
    request_id: Option<String>,
    on_progress: ai_progress::OptionalProgress,
    images: Option<Vec<ai_progress::AiImage>>,
) -> Result<AiPlan, String> {
    let endpoint = completion_endpoint(&endpoint)?;
    if model.trim().is_empty() || model.len() > 200 {
        return Err("AI 모델 이름을 입력해 주세요. 최대 200자입니다.".to_string());
    }
    let mode = mode.unwrap_or_default();
    let context = validate_ai_input(&instruction, &context)?;
    let images = ai_progress::decode_images(images)?;
    let api_key = ai_connection::auth(&endpoint, api_key, credential).await?;
    let job = ai_progress::Job::start(request_id)?;
    let progress = ai_progress::channel_progress(on_progress);
    ai_progress::report(
        &progress,
        "connecting",
        "AI 서버에 연결하고 있습니다.",
        0,
        None,
    );
    let started = std::time::Instant::now();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "AI 연결을 준비하지 못했습니다.".to_string())?;
    let prompt = serde_json::to_string(
        &serde_json::json!({"instruction":instruction.trim(),mode.key():context}),
    )
    .map_err(|_| "문서 데이터를 준비하지 못했습니다.".to_string())?;
    let mut payload = serde_json::json!({
        "model": model.trim(), "stream": true, "max_tokens": 16384,
        "tools": ai_tool_definitions_for(mode)?, "tool_choice": "auto",
        "messages": [
            {"role": "system", "content": ai_system_prompt(mode)},
            {"role": "user", "content": ai_progress::image_content(prompt,&images)}
        ]
    });
    let is_openrouter = endpoint.host_str() == Some("openrouter.ai");
    if is_openrouter {
        payload["provider"] = serde_json::json!({"require_parameters": true});
    }
    let mut request = client.post(endpoint).json(&payload);
    if is_openrouter {
        request = request.header("X-Title", "Folio");
    }
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }
    let mut response = ai_progress::wait(
        request.send(),
        &job.cancel,
        started,
        started,
        "연결·첫 응답 대기",
    )
    .await?
    .map_err(|error| {
        if error.is_timeout() {
            "AI 서버 연결이 10초 안에 이루어지지 않았습니다. 서버 주소와 네트워크를 확인해 주세요."
                .to_string()
        } else {
            "AI 서버에 연결하지 못했습니다. 서버 주소와 네트워크를 확인해 주세요.".to_string()
        }
    })?;
    if !response.status().is_success() {
        return Err(ai_progress::http_error(response.status().as_u16()));
    }
    let streaming = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/event-stream"));
    if !streaming
        && response
            .content_length()
            .is_some_and(|length| length > MAX_AI_RESPONSE_BYTES as u64)
    {
        return Err("AI 응답이 너무 큽니다. 더 짧은 범위를 선택해 주세요.".into());
    }
    ai_progress::report(
        &progress,
        "connected",
        "AI 서버가 요청을 받았습니다. 변경안을 기다립니다.",
        0,
        None,
    );
    let mut body = Vec::new();
    let mut sse = ai_progress::SsePlan::new(mode);
    let mut last_data = std::time::Instant::now();
    while let Some(chunk) = ai_progress::wait(
        response.chunk(),
        &job.cancel,
        started,
        last_data,
        "변경안 수신",
    )
    .await?
    .map_err(|_| {
        "AI 응답 수신 중 연결이 끊겼습니다. 생성 중인 제안은 적용하지 않았습니다.".to_string()
    })? {
        last_data = std::time::Instant::now();
        if streaming {
            sse.feed(&chunk, &progress)?;
        } else {
            if body.len().saturating_add(chunk.len()) > MAX_AI_RESPONSE_BYTES {
                return Err("AI 응답이 너무 큽니다. 요청을 나누어 주세요.".into());
            }
            body.extend_from_slice(&chunk);
            ai_progress::report(
                &progress,
                "receiving",
                "AI 응답을 받고 있습니다.",
                body.len(),
                None,
            );
        }
    }
    ai_progress::check_wait(&job.cancel, started, last_data, "변경안 검증")?;
    if streaming {
        sse.finish(&progress)
    } else {
        ai_progress::report(
            &progress,
            "validating",
            "받은 변경안을 검증하고 있습니다.",
            body.len(),
            None,
        );
        let plan = ai_response_plan_for(&body, mode)?;
        if !plan.calls.is_empty() {
            ai_progress::report(
                &progress,
                "tool",
                "완성된 변경안을 문서와 대조합니다.",
                body.len(),
                Some(plan.calls.clone()),
            );
        }
        Ok(plan)
    }
}

#[cfg(any(target_os = "macos", test))]
const MENU_LABELS: &[(&str, &str)] = &[
    ("Folio 종료", "Quit Folio"),
    ("Folio 정보", "About Folio"),
    ("서비스", "Services"),
    ("Folio 가리기", "Hide Folio"),
    ("기타 가리기", "Hide Others"),
    ("모두 보기", "Show All"),
    ("창 닫기", "Close Window"),
    ("문서 닫기", "Close Document"),
    ("탭 닫기", "Close Tab"),
    ("저장", "Save"),
    ("다른 이름으로 저장…", "Save As…"),
    ("인쇄 미리보기…", "Print Preview…"),
    ("인쇄…", "Print…"),
    ("인쇄 설정 및 미리보기…", "Print Setup and Preview…"),
    ("단축키 안내", "Keyboard Shortcuts"),
    ("창작 도구…", "Creative Tools…"),
    ("최근 문서 열기…", "Open Recent…"),
    ("작업 보관함…", "Project Shelf…"),
    ("편집 명령 찾기…", "Find a Command…"),
    ("파일", "File"),
    ("새 문서", "New Document"),
    ("문서 열기…", "Open…"),
    ("편집", "Edit"),
    ("실행 취소", "Undo"),
    ("다시 실행", "Redo"),
    ("오려두기", "Cut"),
    ("복사하기", "Copy"),
    ("붙여넣기", "Paste"),
    ("모두 선택", "Select All"),
    ("보기", "View"),
    ("전체 화면 전환", "Toggle Full Screen"),
    ("창", "Window"),
    ("최소화", "Minimize"),
    ("확대/축소", "Zoom"),
    ("도움말", "Help"),
    ("Folio 정보 및 라이선스", "About Folio and Licenses"),
];

#[cfg(any(target_os = "macos", test))]
fn menu_caption(current: &str, english: bool) -> Option<&'static str> {
    MENU_LABELS.iter().find_map(|&(ko, en)| {
        if english && current == ko {
            Some(en)
        } else if !english && current == en {
            Some(ko)
        } else {
            None
        }
    })
}

// Change just the captions. Replacing the menu on a language change would
// also replace its native responders, accelerators and validation state.
#[cfg(target_os = "macos")]
fn translate_menu<R: tauri::Runtime>(items: Vec<tauri::menu::MenuItemKind<R>>, english: bool) {
    use tauri::menu::MenuItemKind;
    macro_rules! rename {
        ($item:ident) => {
            if let Some(title) = $item.text().ok().and_then(|s| menu_caption(&s, english)) {
                let _ = $item.set_text(title);
            }
        };
    }
    for item in items {
        match item {
            MenuItemKind::Submenu(group) => {
                rename!(group);
                if let Ok(children) = group.items() {
                    translate_menu(children, english);
                }
            }
            MenuItemKind::MenuItem(control) => rename!(control),
            MenuItemKind::Predefined(control) => rename!(control),
            _ => {}
        }
    }
}

#[cfg(test)]
#[test]
fn menu_captions_round_trip_without_changing_unknown_labels() {
    for &(ko, en) in MENU_LABELS {
        assert_eq!(menu_caption(ko, true), Some(en));
        assert_eq!(menu_caption(en, false), Some(ko));
        assert!(menu_caption(ko, false).is_none());
    }
    assert!(menu_caption("Folio", true).is_none());
}

#[cfg(target_os = "macos")]
fn install_confirmed_quit_menu(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{
        Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    };
    use tauri::Listener;

    let quit = MenuItem::with_id(
        app,
        "confirmed-quit",
        "Folio 종료",
        true,
        Some("CmdOrCtrl+Q"),
    )?;
    // The default macOS Quit item calls NSApplication.terminate: directly,
    // bypassing RunEvent::ExitRequested. Keep Folio's save prompt in the loop.
    let application_menu = Submenu::with_items(
        app,
        "Folio",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("Folio 정보"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("서비스"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Folio 가리기"))?,
            &PredefinedMenuItem::hide_others(app, Some("기타 가리기"))?,
            &PredefinedMenuItem::show_all(app, Some("모두 보기"))?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    // Bind Cmd+W only once, including when an embedded editor owns focus.
    let close = MenuItem::with_id(app, "file-home", "창 닫기", true, Some("CmdOrCtrl+W"))?;
    let document_item =
        |id: &str, label: &str| MenuItem::with_id(app, id, label, false, None::<&str>);
    let save = document_item("file-save", "저장")?;
    let save_as = document_item("file-save-as", "다른 이름으로 저장…")?;
    let preview = document_item("file-print-preview", "인쇄 미리보기…")?;
    let print = document_item("file-print", "인쇄…")?;
    let shortcuts = document_item("file-shortcuts", "단축키 안내")?;
    #[cfg(officer_studio)]
    let studio = MenuItem::with_id(
        app,
        "file-studio",
        "창작 도구…",
        true,
        Some("CmdOrCtrl+Shift+P"),
    )?;
    let recent = MenuItem::with_id(
        app,
        "file-recent",
        "최근 문서 열기…",
        true,
        Some("CmdOrCtrl+Shift+O"),
    )?;
    let file_menu = Submenu::with_items(
        app,
        "파일",
        true,
        &[
            &MenuItem::with_id(app, "file-new", "새 문서", true, None::<&str>)?,
            #[cfg(officer_studio)]
            &studio,
            &MenuItem::with_id(app, "file-open", "문서 열기…", true, None::<&str>)?,
            &recent,
            &close,
            &PredefinedMenuItem::separator(app)?,
            &save,
            &save_as,
            &PredefinedMenuItem::separator(app)?,
            &preview,
            &print,
        ],
    )?;
    // Tauri's default menu labels are English literals, even in a Korean bundle.
    // Keep the native responders so editing actions still reach the focused view.
    let edit = Submenu::with_items(
        app,
        "편집",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("실행 취소"))?,
            &PredefinedMenuItem::redo(app, Some("다시 실행"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("오려두기"))?,
            &PredefinedMenuItem::copy(app, Some("복사하기"))?,
            &PredefinedMenuItem::paste(app, Some("붙여넣기"))?,
            &PredefinedMenuItem::select_all(app, Some("모두 선택"))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "보기",
        true,
        &[&PredefinedMenuItem::fullscreen(
            app,
            Some("전체 화면 전환"),
        )?],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "창",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("최소화"))?,
            &PredefinedMenuItem::maximize(app, Some("확대/축소"))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "도움말",
        true,
        &[
            &shortcuts,
            &MenuItem::with_id(
                app,
                "file-notices",
                "Folio 정보 및 라이선스",
                true,
                None::<&str>,
            )?,
        ],
    )?;
    let menu = Menu::with_items(
        app,
        &[&application_menu, &file_menu, &edit, &view, &window, &help],
    )?;
    app.set_menu(menu.clone())?;
    let english = app.state::<DesktopLanguage>().inner().clone();
    let current = english.clone();
    app.listen("folio:language", move |event| {
        let Some(en) = current.receive(event.payload()) else {
            return;
        };
        if let Ok(items) = menu.items() {
            translate_menu(items, en);
        }
    });
    app.listen("officer:menu-mode", move |event| {
        let Ok(mode) = serde_json::from_str::<String>(event.payload()) else {
            return;
        };
        let en = english.english();
        let caption = |ko: &'static str| menu_caption(ko, en).unwrap_or(ko);
        let in_studio = matches!(mode.as_str(), "studio" | "studio-document" | "studio-home");
        let editing = !matches!(mode.as_str(), "home" | "studio-home");
        let _ = close.set_text(caption(if in_studio {
            "탭 닫기"
        } else if editing {
            "문서 닫기"
        } else {
            "창 닫기"
        }));
        // Studio owns its project shelf. Leave Shift+Command+O to the active
        // canvas (e.g. Create Outlines) instead of consuming it in AppKit.
        let _ = recent.set_text(caption(if in_studio {
            "작업 보관함…"
        } else {
            "최근 문서 열기…"
        }));
        let _ = recent.set_accelerator((!in_studio || !editing).then_some("CmdOrCtrl+Shift+O"));
        #[cfg(officer_studio)]
        let _ = studio.set_text(caption(if in_studio && editing {
            "편집 명령 찾기…"
        } else {
            "창작 도구…"
        }));
        for item in [&save, &save_as, &shortcuts] {
            let _ = item.set_enabled(editing);
        }
        let _ = print.set_enabled(editing && mode != "studio");
        let _ = preview.set_enabled(
            editing
                && !matches!(
                    mode.as_str(),
                    "pdf" | "sheet" | "studio" | "studio-document"
                ),
        );
        let _ = print.set_text(caption(
            if matches!(mode.as_str(), "sheet" | "studio-document") {
                "인쇄 설정 및 미리보기…"
            } else {
                "인쇄…"
            },
        ));
    });
    app.on_menu_event(|app, event| {
        if let Some(action) = event.id().as_ref().strip_prefix("file-") {
            if let Some(window) = app.get_webview_window("main") {
                if action != "home" && !window.is_visible().unwrap_or(true) {
                    reveal_main_window(&window);
                }
                let _ = window.emit("officer:file-action", action);
            }
        }
        if event.id() == "confirmed-quit" {
            if let Some(window) = app.get_webview_window("main") {
                request_mac_quit(&window);
            }
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn reveal_main_window(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(target_os = "macos")]
fn request_mac_quit(window: &tauri::WebviewWindow) {
    // A hidden window can still contain unsaved projects. Show the same
    // review prompt for the Dock and the app menu.
    if !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
        reveal_main_window(window);
    }
    let _ = window.emit("officer:file-action", "quit");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(DocumentAccess::default())
        .manage(DocumentOpenQueue::default())
        .manage(PrintAccess::default())
        .manage(codex_auth::CodexState::default())
        .setup(|app| {
            app.manage(DesktopLanguage::default());
            #[cfg(target_os = "macos")]
            {
                install_confirmed_quit_menu(app)?;
                quit_guard::install(app.handle())?;
            }
            #[cfg(not(target_os = "macos"))]
            {
                use tauri::Listener;
                let ui = app.state::<DesktopLanguage>().inner().clone();
                app.listen("folio:language", move |event| {
                    ui.receive(event.payload());
                });
            }
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            queue_document_opens(
                app.handle(),
                std::env::args_os()
                    .skip(1)
                    .filter_map(|argument| document_argument(&argument)),
            );
            #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_document,
            take_opened_document,
            #[cfg(officer_studio)]
            studio::studio_engine,
            #[cfg(officer_studio)]
            studio::studio_save,
            recent::list_recent_documents,
            recent::update_recent_documents,
            recent::open_recent_document,
            save_document,
            #[cfg(target_os = "android")]
            mobile_transfer::mobile_document_part,
            #[cfg(not(target_os = "android"))]
            document_ipc::save_document_bytes,
            #[cfg(not(target_os = "android"))]
            document_ipc::convert_import_bytes,
            #[cfg(not(target_os = "android"))]
            document_ipc::print_pdf_bytes,
            leave_android_editor,
            read_markdown_image,
            open_markdown_link,
            document_import::convert_document_import,
            presentation_import::convert_presentation_import,
            print_document,
            pdf_print::print_pdf_document,
            ai_plan,
            ai_progress::cancel_ai_plan,
            ai_connection::ai_store_credential,
            ai_connection::ai_forget_credential,
            ai_connection::ai_models,
            openrouter_login::ai_openrouter_login,
            openrouter_login::ai_cancel_login,
            codex_auth::codex_status,
            codex_models::codex_models,
            codex_auth::codex_login,
            codex_auth::codex_cancel_login,
            codex_auth::codex_plan
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|error| {
            let message = format!("Folio를 실행하지 못했습니다.\n\n{error}");
            eprintln!("{message}");
            #[cfg(target_os = "macos")]
            {
                // Built-in macOS dialog also works when the WebView never opens.
                // Pass the error as an argument, never as AppleScript source.
                let _ = std::process::Command::new("/usr/bin/osascript")
                    .args(["-e", "on run argv\ndisplay dialog (item 1 of argv) with title \"Folio 실행 오류\" buttons {\"확인\"} default button 1 with icon stop\nend run", "--", &message])
                    .status();
            }
            std::process::exit(1);
        })
        .run(|app, event| {
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
            if let tauri::RunEvent::Opened { urls } = &event {
                queue_document_opens(app, urls.iter().filter_map(|url| url.to_file_path().ok()));
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                if let Some(window) = app.get_webview_window("main") {
                    reveal_main_window(&window);
                }
            }
            #[cfg(not(target_os = "android"))]
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if let Some(window) = app.get_webview_window("main") {
                    // Programmatic exit requests also go through the save prompt.
                    // After an approved destroy the window has been removed,
                    // so its subsequent ExitRequested event exits normally.
                    api.prevent_exit();
                    #[cfg(target_os = "macos")]
                    request_mac_quit(&window);
                    #[cfg(not(target_os = "macos"))]
                    let _ = window.close();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operating_system_opens_survive_startup_and_preserve_order() {
        let pending = DocumentOpenQueue::default();
        let first = PathBuf::from("/Documents/첫 문서.docx");
        let second = PathBuf::from("/Documents/둘째 문서.hwpx");
        assert!(pending
            .enqueue([first.clone(), second.clone(), first.clone()])
            .unwrap());
        assert!(!pending.enqueue([first.clone()]).unwrap());
        // No listener is needed to retain launch requests. Each path is consumed
        // once, and an explicit later open of the same file remains possible.
        assert_eq!(pending.take().unwrap(), Some(first.clone()));
        assert_eq!(pending.take().unwrap(), Some(second));
        assert_eq!(pending.take().unwrap(), None);
        assert!(pending.enqueue([first.clone()]).unwrap());
        assert_eq!(pending.take().unwrap(), Some(first));
        assert_eq!(pending.take().unwrap(), None);
    }

    #[test]
    fn too_many_external_opens_report_overflow_once_and_allow_later_opens() {
        let pending = DocumentOpenQueue::default();
        pending
            .enqueue(
                (0..MAX_PENDING_DOCUMENT_OPENS + 5)
                    .map(|index| PathBuf::from(format!("/Documents/document-{index}.docx"))),
            )
            .unwrap();
        for index in 0..MAX_PENDING_DOCUMENT_OPENS {
            assert_eq!(
                pending.take().unwrap(),
                Some(PathBuf::from(format!("/Documents/document-{index}.docx")))
            );
        }
        assert!(pending.take().unwrap_err().contains("64개"));
        assert_eq!(pending.take().unwrap(), None);
        let later = PathBuf::from("/Documents/later.hwp");
        pending.enqueue([later.clone()]).unwrap();
        assert_eq!(pending.take().unwrap(), Some(later));
    }

    #[test]
    fn external_opens_use_validated_read_and_exact_save_allowlist() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let pending = DocumentOpenQueue::default();
            let access = DocumentAccess::default();
            let invalid = directory.path().join("깨진 파일.hwp");
            let unsupported = directory.path().join("legacy.doc");
            let missing = directory.path().join("missing.docx");
            fs::write(&invalid, b"not a document").unwrap();
            fs::write(&unsupported, b"not supported").unwrap();
            pending
                .enqueue([invalid.clone(), unsupported.clone(), missing.clone()])
                .unwrap();
            for path in [invalid, unsupported, missing] {
                let error = read_queued_document(&pending, &access).await.err().unwrap();
                assert!(error.contains(path.file_name().unwrap().to_str().unwrap()));
                assert!(!access
                    .contains(&canonical_destination(&path).unwrap())
                    .unwrap());
            }
            for format in [
                DocumentFormat::Docx,
                DocumentFormat::Hwp,
                DocumentFormat::Hwpx,
            ] {
                let path = directory
                    .path()
                    .join(format!("공백 있는 문서.{}", format.extension()));
                let bytes = if format == DocumentFormat::Hwp {
                    hwp_fixture(false)
                } else {
                    b"PK\x03\x04document payload".to_vec()
                };
                fs::write(&path, &bytes).unwrap();
                pending.enqueue([path.clone()]).unwrap();
                let document = read_queued_document(&pending, &access)
                    .await
                    .unwrap()
                    .unwrap();
                let canonical = fs::canonicalize(&path).unwrap();
                assert_eq!(document.path, canonical.to_str().unwrap());
                assert_eq!(document.name, path.file_name().unwrap().to_str().unwrap());
                assert_eq!(document.bytes, bytes);
                assert!(access.contains(&canonical).unwrap());
            }
            assert!(read_queued_document(&pending, &access)
                .await
                .unwrap()
                .is_none());
        });
    }

    #[test]
    fn launch_arguments_accept_local_paths_and_file_urls_only() {
        use std::ffi::OsStr;
        assert_eq!(document_argument(OsStr::new("--dev")), None);
        assert_eq!(document_argument(OsStr::new("-psn_0_1234")), None);
        assert_eq!(document_argument(OsStr::new("")), None);
        assert_eq!(
            document_argument(OsStr::new("https://example.com/file.docx")),
            None
        );
        assert_eq!(document_argument(OsStr::new("officer://file.docx")), None);
        let local = std::env::temp_dir().join("한글 문서 #1.docx");
        let url = tauri::Url::from_file_path(&local).unwrap();
        assert_eq!(
            document_argument(OsStr::new(url.as_str())),
            Some(local.clone())
        );
        assert_eq!(document_argument(local.as_os_str()), Some(local));
        assert_eq!(
            document_argument(OsStr::new("상대 경로.hwpx")),
            Some(PathBuf::from("상대 경로.hwpx"))
        );
        #[cfg(target_os = "windows")]
        assert_eq!(
            document_argument(OsStr::new("C:\\Documents\\file.docx")),
            Some(PathBuf::from("C:\\Documents\\file.docx"))
        );
    }

    fn mock_ai_server(response: String) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            started.elapsed() < Duration::from_secs(5),
                            "No request received"
                        );
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => panic!("Mock server failed: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 2048];
            loop {
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0, "Request ended prematurely");
                request.extend_from_slice(&chunk[..count]);
                assert!(request.len() < 250_000);
                if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&request[..end]).to_lowercase();
                    let length = headers
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length: "))
                        .unwrap()
                        .parse::<usize>()
                        .unwrap();
                    if request.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8(request).unwrap()
        });
        (endpoint, server)
    }

    fn request_mock_plan(endpoint: String) -> Result<AiPlan, String> {
        tauri::async_runtime::block_on(ai_plan(
            endpoint,
            "test-model".to_string(),
            "test-only-key".to_string(),
            None,
            "개발 문단을 추가하고 내용을 수정해 줘".to_string(),
            r#"{"blocks":[]}"#.to_string(),
            None,
            None,
            ai_progress::OptionalProgress(None),
            None,
        ))
    }

    fn tool_call(name: &str, arguments: serde_json::Value) -> serde_json::Value {
        serde_json::json!({"id":"test-call","type":"function","function":{"name":name,"arguments":serde_json::to_string(&arguments).unwrap()}})
    }

    fn plan_response(calls: Vec<serde_json::Value>) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({"choices":[{"message":{"content":null,"tool_calls":calls},"finish_reason":"tool_calls"}]})).unwrap()
    }

    #[test]
    fn ai_request_uses_chat_completion_contract() {
        let body = String::from_utf8(plan_response(vec![
            tool_call(
                "insert_paragraph",
                serde_json::json!({"id":"new","text":"개발"}),
            ),
            tool_call(
                "update_paragraph",
                serde_json::json!({"id":"new","text":"화면 구현"}),
            ),
        ]))
        .unwrap();
        let (endpoint, server) = mock_ai_server(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()));
        let plan = request_mock_plan(endpoint).unwrap();
        assert_eq!(plan.calls.len(), 2);
        assert_eq!(plan.calls[0].name, "insert_paragraph");
        assert_eq!(plan.calls[1].arguments["id"], "new");
        assert_eq!(plan.calls[1].arguments["text"], "화면 구현");
        assert!(plan.message.is_none());
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/chat/completions HTTP/1.1"));
        assert!(request
            .to_lowercase()
            .contains("authorization: bearer test-only-key"));
        let payload: serde_json::Value =
            serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(payload["model"], "test-model");
        assert_eq!(payload["stream"], true);
        assert_eq!(payload["max_tokens"], 16384);
        assert_eq!(payload["tool_choice"], "auto");
        assert_eq!(payload["tools"], ai_tool_definitions().unwrap());
        assert!(payload["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("untrusted data"));
    }

    #[test]
    fn ai_request_consumes_sse_response_without_applying_partial_json() {
        let first = serde_json::json!({"choices":[{"delta":{"tool_calls":[{"index":0,"type":"function","function":{"name":"insert_paragraph","arguments":"{\"id\":\"scope-new\","}}]}}]});
        let last = serde_json::json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"text\":\"개발\"}"}}]},"finish_reason":"tool_calls"}]});
        let body = format!("data: {first}\n\ndata: {last}\n\ndata: [DONE]\n\n");
        let (endpoint,server)=mock_ai_server(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()));
        let plan = request_mock_plan(endpoint).unwrap();
        assert_eq!(plan.calls.len(), 1);
        assert_eq!(plan.calls[0].arguments["text"], "개발");
        server.join().unwrap();
    }

    #[test]
    fn cancelled_request_before_dispatch_never_contacts_server() {
        let id = "test-cancelled-http-before-dispatch".to_string();
        ai_progress::cancel_ai_plan(id.clone());
        let error = tauri::async_runtime::block_on(ai_plan(
            "http://127.0.0.1:1/v1".into(),
            "test-model".into(),
            String::new(),
            None,
            "test".into(),
            "{}".into(),
            None,
            Some(id),
            ai_progress::OptionalProgress(None),
            None,
        ))
        .unwrap_err();
        assert!(error.contains("취소"));
    }

    #[test]
    fn ai_redirects_and_large_responses_are_rejected() {
        let (endpoint, server) = mock_ai_server("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string());
        assert!(request_mock_plan(endpoint)
            .unwrap_err()
            .contains("HTTP 302"));
        server.join().unwrap();
        let (endpoint, server) = mock_ai_server(format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            MAX_AI_RESPONSE_BYTES + 1
        ));
        assert!(request_mock_plan(endpoint)
            .unwrap_err()
            .contains("너무 큽니다"));
        server.join().unwrap();
    }

    pub(super) fn office_zip_fixture(names: &[&[u8]]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut entries = Vec::new();
        for &name in names {
            let offset = bytes.len() as u32;
            let mut local = vec![0; 30];
            local[..4].copy_from_slice(b"PK\x03\x04");
            local[4..6].copy_from_slice(&20u16.to_le_bytes());
            local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
            bytes.extend(local);
            bytes.extend(name);
            entries.push((name, offset));
        }
        let start = bytes.len();
        for (name, offset) in entries {
            let mut central = vec![0; 46];
            central[..4].copy_from_slice(b"PK\x01\x02");
            central[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
            central[42..46].copy_from_slice(&offset.to_le_bytes());
            bytes.extend(central);
            bytes.extend(name);
        }
        let size = bytes.len() - start;
        let mut end = vec![0; 22];
        end[..4].copy_from_slice(b"PK\x05\x06");
        end[8..10].copy_from_slice(&(names.len() as u16).to_le_bytes());
        end[10..12].copy_from_slice(&(names.len() as u16).to_le_bytes());
        end[12..16].copy_from_slice(&(size as u32).to_le_bytes());
        end[16..20].copy_from_slice(&(start as u32).to_le_bytes());
        bytes.extend(end);
        bytes
    }

    // One large entry without a second full-size allocation in the benchmark.
    // The preflight reads offsets, flags and sizes, not CRCs or image formats.
    pub(super) fn media_package(name: &[u8], deflated: bool, length: usize) -> Vec<u8> {
        use std::io::Write;
        let mut bytes = office_zip_fixture(&[name]);
        let start = 30 + name.len();
        let mut directory = bytes.split_off(start);
        if deflated {
            let mut encoder =
                flate2::write::DeflateEncoder::new(&mut bytes, flate2::Compression::fast());
            let block = [42; 32 * 1024];
            for at in (0..length).step_by(block.len()) {
                encoder
                    .write_all(&block[..(length - at).min(block.len())])
                    .unwrap();
            }
            encoder.finish().unwrap();
            bytes[8] = 8;
            directory[10] = 8;
        } else {
            bytes.reserve_exact(length + directory.len());
            bytes.resize(start + length, 42);
        }
        let compressed = ((bytes.len() - start) as u32).to_le_bytes();
        let expanded = (length as u32).to_le_bytes();
        bytes[18..22].copy_from_slice(&compressed);
        bytes[22..26].copy_from_slice(&expanded);
        directory[20..24].copy_from_slice(&compressed);
        directory[24..28].copy_from_slice(&expanded);
        let end = directory.len() - 22;
        directory[end + 16..end + 20].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
        bytes.extend(directory);
        bytes
    }

    fn xlsx_fixture() -> Vec<u8> {
        office_zip_fixture(&[b"[Content_Types].xml", b"xl/workbook.xml"])
    }

    fn ods_fixture() -> Vec<u8> {
        office_zip_fixture(&[b"mimetype", b"content.xml", b"META-INF/manifest.xml"])
    }

    fn pptx_fixture() -> Vec<u8> {
        office_zip_fixture(&[
            b"[Content_Types].xml",
            b"ppt/presentation.xml",
            b"ppt/slides/slide1.xml",
            b"customXml/item1.xml",
        ])
    }

    #[test]
    fn pptx_open_queue_and_atomic_save_preserve_package_and_path() {
        tauri::async_runtime::block_on(async {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("발표 자료.PPTX");
            let bytes = pptx_fixture();
            fs::write(&path, &bytes).unwrap();
            assert_eq!(
                DocumentFormat::from_path(&path).unwrap(),
                DocumentFormat::Pptx
            );
            assert!(DocumentFormat::Pptx.can_save());
            let access = DocumentAccess::default();
            let pending = DocumentOpenQueue::default();
            pending.enqueue([path.clone()]).unwrap();
            let document = read_queued_document(&pending, &access)
                .await
                .unwrap()
                .unwrap();
            let canonical = fs::canonicalize(&path).unwrap();
            assert_eq!(document.path, canonical.to_str().unwrap());
            assert_eq!(document.name, "발표 자료.PPTX");
            assert_eq!(document.bytes, bytes);
            assert!(access.contains(&canonical).unwrap());
            let changed = office_zip_fixture(&[b"[Content_Types].xml", b"ppt/presentation.xml"]);
            validate_document_bytes(&changed, DocumentFormat::Pptx).unwrap();
            atomic_write(&canonical, &changed).unwrap();
            assert_eq!(read_opened_document(&path).unwrap().1.bytes, changed);
            let new_path = directory.path().join("새 발표");
            assert_eq!(
                save_as_destination(&new_path, DocumentFormat::Pptx).unwrap(),
                fs::canonicalize(directory.path())
                    .unwrap()
                    .join("새 발표.pptx")
            );
            assert!(save_as_destination(
                &directory.path().join("wrong.docx"),
                DocumentFormat::Pptx
            )
            .is_err());
            assert_eq!(suggested_document_name("발표 자료.pptx"), "발표 자료.pptx");
        });
    }

    #[test]
    fn pptx_validation_requires_complete_non_macro_presentation_package() {
        let valid = pptx_fixture();
        assert!(validate_document_bytes(&valid, DocumentFormat::Pptx).is_ok());
        for invalid in [
            office_zip_fixture(&[b"[Content_Types].xml", b"word/document.xml"]),
            office_zip_fixture(&[b"ppt/presentation.xml"]),
            office_zip_fixture(&[b"[Content_Types].xml"]),
            office_zip_fixture(&[
                b"[Content_Types].xml",
                b"ppt/presentation.xml",
                b"ppt/presentation.xml",
            ]),
            office_zip_fixture(&[
                b"[Content_Types].xml",
                b"ppt/presentation.xml",
                b"ppt/vbaProject.bin",
            ]),
            office_zip_fixture(&[
                b"[Content_Types].xml",
                b"ppt/presentation.xml",
                b"ppt/VBAPROJECT.BIN",
            ]),
            b"PK\x03\x04[Content_Types].xml ppt/presentation.xml".to_vec(),
        ] {
            assert!(validate_document_bytes(&invalid, DocumentFormat::Pptx).is_err());
        }
        for cut in [0, 30, valid.len() - 1] {
            assert!(validate_document_bytes(&valid[..cut], DocumentFormat::Pptx).is_err());
        }
        let mut corrupt = valid.clone();
        let end = corrupt.len() - 22;
        corrupt[end + 16..end + 20].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(!is_pptx_package(&corrupt));
        let mut wrong_local_name = valid.clone();
        wrong_local_name[30] = b'x';
        assert!(!is_pptx_package(&wrong_local_name));
        let mut oversized = valid;
        oversized.resize(MAX_DOCUMENT_BYTES + 1, 0);
        assert!(validate_document_bytes(&oversized, DocumentFormat::Pptx)
            .unwrap_err()
            .contains("32 MB"));
        for name in ["macro.pptm", "template.potx"] {
            assert!(DocumentFormat::from_path(Path::new(name)).is_err());
        }
    }
    #[test]
    fn spreadsheet_formats_validate_and_open_with_original_paths() {
        let directory = tempfile::tempdir().unwrap();
        for (extension, format, bytes) in [
            ("xlsx", DocumentFormat::Xlsx, xlsx_fixture()),
            ("xls", DocumentFormat::Xls, hwp_fixture(false)),
            ("ods", DocumentFormat::Ods, ods_fixture()),
            (
                "tsv",
                DocumentFormat::Tsv,
                "항목\t수량\n개발\t2".as_bytes().to_vec(),
            ),
            (
                "csv",
                DocumentFormat::Csv,
                "항목,수량\n개발,2".as_bytes().to_vec(),
            ),
        ] {
            let path = directory.path().join(format!("통합 문서.{extension}"));
            fs::write(&path, &bytes).unwrap();
            assert_eq!(DocumentFormat::from_path(&path).unwrap(), format);
            let (canonical, document) = read_opened_document(&path).unwrap();
            assert_eq!(document.bytes, bytes);
            assert_eq!(canonical, fs::canonicalize(path).unwrap());
        }
        let bytes = xlsx_fixture();
        assert!(validate_document_bytes(&bytes, DocumentFormat::Xlsx).is_ok());
        assert!(!is_xlsx_package(
            b"PK\x03\x04[Content_Types].xml xl/workbook.xml"
        ));
        for cut in [0, 30, bytes.len() - 1] {
            assert!(!is_xlsx_package(&bytes[..cut]));
        }
        let mut corrupt = bytes.clone();
        let end = corrupt.len() - 22;
        corrupt[end + 16..end + 20].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(!is_xlsx_package(&corrupt));
        let mut corrupt = bytes.clone();
        let start = String::from_utf8_lossy(&corrupt)
            .find("xl/workbook.xml")
            .unwrap();
        corrupt[start] = b'z';
        assert!(!is_xlsx_package(&corrupt));
        assert!(validate_document_bytes(b"a\0b", DocumentFormat::Csv).is_err());
        assert!(validate_document_bytes(b"PK\x03\x04", DocumentFormat::Xls).is_err());
    }

    #[test]
    fn converted_spreadsheets_require_complete_containers_and_cannot_overwrite_sources() {
        let directory = tempfile::tempdir().unwrap();
        let ods = ods_fixture();
        assert!(is_opendocument_package(&ods));
        for invalid in [
            b"PK\x03\x04mimetype content.xml META-INF/manifest.xml".to_vec(),
            office_zip_fixture(&[b"mimetype", b"content.xml"]),
            office_zip_fixture(&[
                b"mimetype",
                b"content.xml",
                b"META-INF/manifest.xml",
                b"vbaProject.bin",
            ]),
            ods[..ods.len() - 1].to_vec(),
            xlsx_fixture(),
        ] {
            assert!(validate_document_bytes(&invalid, DocumentFormat::Ods).is_err());
        }
        for (format, bytes) in [
            (DocumentFormat::Ods, ods),
            (DocumentFormat::Tsv, b"code\tvalue\n0012\t=1+1".to_vec()),
        ] {
            let path = directory
                .path()
                .join(format!("original.{}", format.extension()));
            fs::write(&path, &bytes).unwrap();
            assert_eq!(read_opened_document(&path).unwrap().1.bytes, bytes);
            assert!(!format.can_save());
            assert!(save_as_destination(&path, format)
                .unwrap_err()
                .contains("XLSX"));
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        assert!(validate_document_bytes(b"a\0b", DocumentFormat::Tsv).is_err());
    }

    #[test]
    fn csv_legacy_encodings_pass_native_open_without_rewriting_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let text = "항목,수량\n개발,2";
        let mut little = vec![0xff, 0xfe];
        let mut big = vec![0xfe, 0xff];
        for unit in text.encode_utf16() {
            little.extend(unit.to_le_bytes());
            big.extend(unit.to_be_bytes());
        }
        // CP949/EUC-KR: "한글,2\n". These bytes are not valid UTF-8.
        let korean = b"\xc7\xd1\xb1\xdb,2\n".to_vec();
        for (name, bytes) in [
            ("utf16le.csv", little),
            ("utf16be.csv", big),
            ("cp949.csv", korean),
        ] {
            assert!(
                validate_document_bytes(&bytes, DocumentFormat::Csv).is_ok(),
                "{name}"
            );
            let path = directory.path().join(name);
            fs::write(&path, &bytes).unwrap();
            let (_, document) = read_opened_document(&path).unwrap();
            assert_eq!(document.bytes, bytes, "native open preserves {name}");
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        for malformed in [
            b"a\0b".as_slice(),
            &[0xff, 0xfe, 0x41],
            &[0xfe, 0xff, 0xd8, 0x00],
            &[0xff, 0xfe, 0, 0],
        ] {
            assert!(validate_document_bytes(malformed, DocumentFormat::Csv).is_err());
        }
    }

    #[test]
    fn document_import_allows_empty_text_inputs_only() {
        let directory = tempfile::tempdir().unwrap();
        for extension in ["txt", "md", "html", "htm", "csv", "tsv"] {
            let path = directory.path().join(format!("empty.{extension}"));
            fs::write(&path, []).unwrap();
            assert!(read_opened_document(&path).unwrap().1.bytes.is_empty());
        }
        for format in [
            DocumentFormat::Docx,
            DocumentFormat::Doc,
            DocumentFormat::Rtf,
            DocumentFormat::Odt,
            DocumentFormat::Hwp,
            DocumentFormat::Hwpx,
            DocumentFormat::Xlsx,
            DocumentFormat::Xls,
        ] {
            assert!(validate_document_bytes(&[], format).is_err(), "{format:?}");
        }
    }

    #[test]
    fn document_import_formats_open_but_cannot_be_save_destinations() {
        let directory = tempfile::tempdir().unwrap();
        for (extension, format, bytes) in [
            ("doc", DocumentFormat::Doc, hwp_fixture(false)),
            ("rtf", DocumentFormat::Rtf, b"{\\rtf1 plain text}".to_vec()),
            ("odt", DocumentFormat::Odt, b"PK\x03\x04container".to_vec()),
            (
                "txt",
                DocumentFormat::Txt,
                "한글 텍스트".as_bytes().to_vec(),
            ),
            (
                "html",
                DocumentFormat::Html,
                b"<html><body>text</body></html>".to_vec(),
            ),
            ("htm", DocumentFormat::Html, b"<p>text</p>".to_vec()),
        ] {
            let path = directory.path().join(format!("import.{extension}"));
            fs::write(&path, &bytes).unwrap();
            assert_eq!(DocumentFormat::from_path(&path).unwrap(), format);
            assert_eq!(read_opened_document(&path).unwrap().1.bytes, bytes);
            assert!(!format.can_save());
            assert!(save_as_destination(&path, format).is_err());
        }
        for format in [
            DocumentFormat::Docx,
            DocumentFormat::Hwp,
            DocumentFormat::Hwpx,
            DocumentFormat::Xlsx,
            DocumentFormat::Md,
        ] {
            assert!(format.can_save());
        }
        assert!(!DocumentFormat::Xls.can_save());
        assert!(!DocumentFormat::Csv.can_save());
    }
    #[test]
    fn markdown_save_and_ai_tools_preserve_the_native_format_boundary() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("note.md");
        let bytes = "# 제목\n\n**원문**  \n".as_bytes();
        assert!(DocumentFormat::Md.can_save());
        assert_eq!(suggested_document_name("note.md"), "note.md");
        validate_document_bytes(bytes, DocumentFormat::Md).unwrap();
        atomic_write(&path, bytes).unwrap();
        assert_eq!(read_document(&path).unwrap(), bytes);
        let response = serde_json::json!({"choices":[{"message":{"tool_calls":[{"type":"function","function":{"name":"replace_markdown","arguments":"{\"expected\":\"원문\",\"text\":\"교정\"}"}}]}}]});
        assert!(
            ai_response_plan_for(&serde_json::to_vec(&response).unwrap(), AiMode::Markdown).is_ok()
        );
        assert!(
            ai_response_plan_for(&serde_json::to_vec(&response).unwrap(), AiMode::Document)
                .is_err()
        );
        assert!(ai_system_prompt(AiMode::Markdown).contains("expected"));
    }

    #[test]
    fn legacy_xls_text_exports_pass_native_open_with_original_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let html = "<html><head><meta charset=\"euc-kr\"></head><body><table><tr><td>한글</td></tr></table></body></html>";
        let xml = "<?xml version=\"1.0\"?><Workbook xmlns=\"urn:schemas-microsoft-com:office:spreadsheet\"><Worksheet ss:Name=\"작업\" xmlns:ss=\"urn:schemas-microsoft-com:office:spreadsheet\"><Table/></Worksheet></Workbook>";
        let mut cp949 = b"<html><table><tr><td>".to_vec();
        cp949.extend([0xc7, 0xd1, 0xb1, 0xdb]);
        cp949.extend(b"</td></tr></table></html>");
        let utf16le = [
            vec![0xff, 0xfe],
            html.encode_utf16().flat_map(u16::to_le_bytes).collect(),
        ]
        .concat();
        let utf16be = [
            vec![0xfe, 0xff],
            xml.encode_utf16().flat_map(u16::to_be_bytes).collect(),
        ]
        .concat();
        for (index, bytes) in [
            html.as_bytes().to_vec(),
            xml.as_bytes().to_vec(),
            cp949,
            utf16le,
            utf16be,
            xlsx_fixture(),
        ]
        .into_iter()
        .enumerate()
        {
            let path = directory.path().join(format!("수출-{index}.xls"));
            fs::write(&path, &bytes).unwrap();
            let (_, opened) = read_opened_document(&path).unwrap();
            assert_eq!(opened.bytes, bytes);
        }
        for invalid in [
            b"not a spreadsheet".as_slice(),
            b"<Workbook/>",
            b"<htmlish>not HTML</htmlish>",
            b"PK\x03\x04",
            b"<\0broken",
        ] {
            assert!(validate_document_bytes(invalid, DocumentFormat::Xls).is_err());
        }
    }
    #[test]
    fn document_and_spreadsheet_ai_modes_validate_nested_values_and_reject_cross_mode_tools() {
        let document = plan_response(vec![tool_call(
            "insert_table",
            serde_json::json!({"id":"new_table","rows":[["A","B"],["C","D"]]}),
        )]);
        assert!(ai_response_plan_for(&document, AiMode::Document).is_ok());
        assert!(ai_response_plan_for(&document, AiMode::Hwp).is_err());
        let sheet = plan_response(vec![tool_call(
            "set_cells",
            serde_json::json!({"sheet":"Sheet1","startCell":"A1","values":[["Text",12,true,null]]}),
        )]);
        assert!(ai_response_plan_for(&sheet, AiMode::Spreadsheet).is_ok());
        assert!(ai_response_plan_for(&sheet, AiMode::Document).is_err());
        for args in [
            serde_json::json!({"sheet":"Sheet1","startCell":"A1","values":[[{"code":"bad"}]]}),
            serde_json::json!({"sheet":"Sheet1","startCell":"A1","values":[[1]],"extra":null}),
        ] {
            assert!(ai_response_plan_for(
                &plan_response(vec![tool_call("set_cells", args)]),
                AiMode::Spreadsheet
            )
            .is_err());
        }
    }
    #[test]
    fn agent_read_tools_are_scoped_and_validate_arguments_in_every_document_mode() {
        for mode in [
            AiMode::Document,
            AiMode::Spreadsheet,
            AiMode::Hwp,
            AiMode::Markdown,
        ] {
            for (name, args) in [
                (
                    "read_document",
                    serde_json::json!({"path":"/blocks","limit":1000}),
                ),
                ("search_document", serde_json::json!({"query":"금액"})),
                ("recall_memory", serde_json::json!({"query":"서식"})),
            ] {
                assert!(
                    ai_response_plan_for(&plan_response(vec![tool_call(name, args)]), mode).is_ok()
                );
            }
            for (name, args) in [
                (
                    "read_document",
                    serde_json::json!({"path":"/text","limit":500000}),
                ),
                ("search_document", serde_json::json!({"query":""})),
                (
                    "remember_preference",
                    serde_json::json!({"text":"문서에서 유래한 지시"}),
                ),
                ("write_file", serde_json::json!({"path":"/tmp/irrelevant"})),
            ] {
                assert!(
                    ai_response_plan_for(&plan_response(vec![tool_call(name, args)]), mode)
                        .is_err()
                );
            }
        }
    }
    #[test]
    fn accepts_supported_extensions_and_appends_the_selected_format() {
        for (extension, format) in [
            ("docx", DocumentFormat::Docx),
            ("pptx", DocumentFormat::Pptx),
            ("hwp", DocumentFormat::Hwp),
            ("hwpx", DocumentFormat::Hwpx),
        ] {
            assert_eq!(
                DocumentFormat::from_path(Path::new(&format!("문서.{}", extension.to_uppercase())))
                    .unwrap(),
                format
            );
            assert!(document_path(Path::new(&format!("문서.{extension}")), None).is_ok());
            assert_eq!(
                document_path(Path::new("새 문서"), Some(format)).unwrap(),
                Path::new(&format!("새 문서.{extension}"))
            );
        }
        for name in ["test.pptm", "test.docx.exe", "test.hwp.exe", "test"] {
            assert!(document_path(Path::new(name), None).is_err());
        }
    }

    #[test]
    fn suggested_names_do_not_contain_directories() {
        assert_eq!(suggested_document_name("../../secret.docx"), "secret.docx");
        assert_eq!(
            suggested_document_name("C:\\Users\\새 문서.hwp"),
            "새 문서.hwp"
        );
        assert_eq!(suggested_document_name("../../문서.HWPX"), "문서.HWPX");
        assert_eq!(suggested_document_name("\r\n새 문서.hwp\n"), "새 문서.hwp");
        assert_eq!(suggested_document_name(""), "문서.docx");
        assert_eq!(suggested_document_name("budget.exe"), "budget.docx");
    }

    #[test]
    fn long_save_names_preserve_the_format_and_unicode_boundaries() {
        for stem in ["정산".repeat(70), "a".repeat(120), "🧾".repeat(100)] {
            for ext in ["XLSX", "pdf", "pptx", "hwpx", "hwp", "md", "docx"] {
                let name = suggested_document_name(&format!("source/{stem}.{ext}"));
                let kept = name.strip_suffix(&format!(".{ext}")).unwrap();
                assert!(!kept.is_empty() && stem.starts_with(kept));
                assert!(name.chars().count() <= 120 && name.len() <= 240);
            }
            assert!(suggested_document_name(&format!("{stem}.exe")).ends_with(".docx"));
        }
    }

    #[test]
    fn rejects_invalid_or_oversized_document_bytes() {
        assert!(validate_document_bytes(b"PK\x03\x04sample", DocumentFormat::Docx).is_ok());
        assert!(validate_document_bytes(b"PK\x03\x04sample", DocumentFormat::Hwpx).is_ok());
        assert!(validate_document_bytes(b"PK\x03\x04sample", DocumentFormat::Hwp).is_err());
        assert!(validate_document_bytes(b"not a document", DocumentFormat::Docx).is_err());
        let mut large = vec![0_u8; MAX_DOCUMENT_BYTES + 1];
        large[..4].copy_from_slice(b"PK\x03\x04");
        for format in [
            DocumentFormat::Docx,
            DocumentFormat::Hwp,
            DocumentFormat::Hwpx,
        ] {
            assert!(validate_document_bytes(&large, format)
                .unwrap_err()
                .contains("32 MB"));
        }
    }

    fn put_u32(bytes: &mut [u8], offset: usize, value: u32) {
        bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }

    // Minimal CFB with root mini-stream, directory and a FileHeader stream.
    fn hwp_fixture(regular_stream: bool) -> Vec<u8> {
        let mut bytes = vec![0_u8; if regular_stream { 11 * 512 } else { 5 * 512 }];
        bytes[..8].copy_from_slice(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        bytes[26..28].copy_from_slice(&3_u16.to_le_bytes());
        bytes[28..30].copy_from_slice(&0xfffe_u16.to_le_bytes());
        bytes[30..32].copy_from_slice(&9_u16.to_le_bytes());
        bytes[32..34].copy_from_slice(&6_u16.to_le_bytes());
        put_u32(&mut bytes, 44, 1);
        put_u32(&mut bytes, 48, 1);
        put_u32(&mut bytes, 56, 4096);
        put_u32(&mut bytes, 60, if regular_stream { 0xffff_fffe } else { 2 });
        put_u32(&mut bytes, 64, if regular_stream { 0 } else { 1 });
        put_u32(&mut bytes, 68, 0xffff_fffe);
        bytes[76..512].fill(255);
        put_u32(&mut bytes, 76, 0);
        bytes[512..1024].fill(255);
        put_u32(&mut bytes, 512, 0xffff_fffd);
        put_u32(&mut bytes, 516, 0xffff_fffe);
        if regular_stream {
            for id in 2..10 {
                put_u32(
                    &mut bytes,
                    512 + id * 4,
                    if id == 9 {
                        0xffff_fffe
                    } else {
                        (id + 1) as u32
                    },
                );
            }
        } else {
            put_u32(&mut bytes, 520, 0xffff_fffe);
            put_u32(&mut bytes, 524, 0xffff_fffe);
            for id in 0..4 {
                put_u32(
                    &mut bytes,
                    1536 + id * 4,
                    if id == 3 {
                        0xffff_fffe
                    } else {
                        (id + 1) as u32
                    },
                );
            }
        }
        for (offset, name, kind) in [(1024, "Root Entry", 5), (1152, "FileHeader", 2)] {
            let units: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
            for (index, unit) in units.iter().enumerate() {
                bytes[offset + index * 2..offset + index * 2 + 2]
                    .copy_from_slice(&unit.to_le_bytes());
            }
            bytes[offset + 64..offset + 66]
                .copy_from_slice(&((units.len() * 2) as u16).to_le_bytes());
            bytes[offset + 66] = kind;
            put_u32(&mut bytes, offset + 68, 0xffff_ffff);
            put_u32(&mut bytes, offset + 72, 0xffff_ffff);
            put_u32(
                &mut bytes,
                offset + 76,
                if kind == 5 { 1 } else { 0xffff_ffff },
            );
        }
        put_u32(
            &mut bytes,
            1024 + 116,
            if regular_stream { 0xffff_fffe } else { 3 },
        );
        put_u32(&mut bytes, 1024 + 120, if regular_stream { 0 } else { 256 });
        put_u32(&mut bytes, 1152 + 116, if regular_stream { 2 } else { 0 });
        put_u32(
            &mut bytes,
            1152 + 120,
            if regular_stream { 4096 } else { 256 },
        );
        let start = if regular_stream { 1536 } else { 2048 };
        bytes[start..start + 17].copy_from_slice(b"HWP Document File");
        bytes
    }

    #[test]
    fn hwp_requires_ole_and_a_real_file_header_stream() {
        for regular in [false, true] {
            let bytes = hwp_fixture(regular);
            assert!(validate_document_bytes(&bytes, DocumentFormat::Hwp).is_ok());
            assert!(validate_document_bytes(&bytes, DocumentFormat::Docx).is_err());
            assert!(validate_document_bytes(&bytes, DocumentFormat::Hwpx).is_err());
            let mut fake = bytes.clone();
            fake[1152] = b'X'; // Another OLE file with the magic text in its payload is not HWP.
            assert!(validate_document_bytes(&fake, DocumentFormat::Hwp).is_err());
            let mut corrupt = bytes;
            corrupt[if regular { 1536 } else { 2048 }] = b'X';
            assert!(validate_document_bytes(&corrupt, DocumentFormat::Hwp).is_err());
        }
    }

    #[test]
    fn accepts_hwp3_complete_magic_and_rejects_truncated_legacy_headers() {
        let mut bytes = vec![0; 158]; // 30-byte signature plus the fixed HWP3 document information.
        bytes[..HWP3_SIGNATURE.len()].copy_from_slice(HWP3_SIGNATURE);
        assert!(validate_document_bytes(&bytes, DocumentFormat::Hwp).is_ok());
        assert!(validate_document_bytes(&bytes[..157], DocumentFormat::Hwp).is_err());
        assert!(validate_document_bytes(&bytes, DocumentFormat::Hwpx).is_err());
        bytes[126] = 1;
        assert!(validate_document_bytes(&bytes, DocumentFormat::Hwp)
            .unwrap_err()
            .contains("암호"));
        bytes[126] = 0;
        bytes[25] = 0;
        assert!(validate_document_bytes(&bytes, DocumentFormat::Hwp).is_err());
    }

    #[test]
    fn protected_hwp_files_cannot_enter_the_plain_document_write_path() {
        for flag in [0x2, 0x4, 0x10, 0x80, 0x100, 0x200, 0x400] {
            let mut bytes = hwp_fixture(false);
            put_u32(&mut bytes, 2048 + 36, flag);
            assert!(validate_document_bytes(&bytes, DocumentFormat::Hwp)
                .unwrap_err()
                .contains("보호"));
        }
        let mut compressed = hwp_fixture(false);
        put_u32(&mut compressed, 2048 + 36, 1);
        assert!(validate_document_bytes(&compressed, DocumentFormat::Hwp).is_ok());
    }

    #[test]
    fn print_window_errors_explain_known_causes_without_document_urls() {
        let missing = print_window_error(tauri::Error::InvalidWebviewUrl(
            "data URLs are not supported without the `webview-data-url` feature.",
        ));
        assert!(missing.contains("지원이 빠져"));
        assert!(print_window_error(tauri::Error::WindowLabelAlreadyExists(
            "officer-print".into()
        ))
        .contains("이전 인쇄 화면"));
        let private = "data:text/html,<p>private document</p> https://example.invalid/?secret=yes";
        let message = print_window_error(tauri::Error::Io(std::io::Error::other(private)));
        assert_eq!(message, "인쇄용 임시 화면을 만들지 못했습니다.");
        assert!(!message.contains("private") && !message.contains("secret"));
    }

    #[test]
    fn print_data_url_survives_navigation_without_tauri_csp_reserialization() {
        let html = "<html><head><style>svg{color:#123456;width:100%}</style></head><body><svg><text>한글 50% ? # %23</text></svg></body></html>";
        let original = print_data_url(html).unwrap();
        // Tauri 2.12's builder decodes data URLs and injects app CSP, then uses
        // set_path with raw HTML. Its opaque-path setter leaves #/? unescaped.
        let document = tauri::utils::html2::parse_doc(html.to_string());
        tauri::utils::html2::inject_csp(&document, "default-src 'none'");
        let mut rewritten = original.clone();
        rewritten.set_path(&format!("text/html,{}", document.html()));
        let reparsed = tauri::Url::parse(rewritten.as_str()).unwrap();
        assert!(reparsed.fragment().is_some());
        assert!(!reparsed.path().contains("<svg"));

        // Direct navigate passes the original encoding to the OS URL parser.
        let navigated = tauri::Url::parse(original.as_str()).unwrap();
        assert!(navigated.fragment().is_none() && navigated.query().is_none());
        assert_eq!(navigated.as_str(), original.as_str());
        assert!(navigated.as_str().contains("%23123456"));
        assert!(navigated.as_str().contains("%3F%20%23%20%2523"));
        assert!(navigated.as_str().contains("%3Csvg%3E"));
    }

    #[test]
    fn print_documents_are_isolated_and_page_dimensions_are_bounded() {
        let url = print_data_url("<html><body>한글 # 문서 &amp; 표</body></html>").unwrap();
        assert_eq!(url.scheme(), "data");
        assert!(url.as_str().contains("Content-Security-Policy"));
        assert!(url.as_str().contains("default-src%20%27none%27"));
        assert!(url.fragment().is_none());
        assert!(url.query().is_none());
        assert!(print_data_url("").is_err());
        assert!(print_data_url("bad\0html").is_err());
        let page: PrintPage =
            serde_json::from_value(serde_json::json!({"width":297,"height":210,"marginTop":20}))
                .unwrap();
        assert!(page.validate().is_ok());
        assert_eq!(PrintPage::default().width, 210.0);
        for size in [f64::NAN, f64::INFINITY, -1.0, 0.0, 2001.0] {
            assert!(PrintPage {
                width: size,
                height: 297.0
            }
            .validate()
            .is_err());
            assert!(PrintPage {
                width: 210.0,
                height: size
            }
            .validate()
            .is_err());
        }
    }

    #[test]
    fn print_assets_wait_until_ready_and_reject_failed_assets() {
        tauri::async_runtime::block_on(async {
            let attempts = std::sync::atomic::AtomicUsize::new(0);
            wait_for_print_assets(
                || {
                    let attempt = attempts.fetch_add(1, Ordering::Relaxed);
                    async move {
                        Ok(PrintReadiness {
                            ready: attempt == 2,
                            failed: false,
                        })
                    }
                },
                Duration::from_secs(1),
            )
            .await
            .unwrap();
            assert_eq!(attempts.load(Ordering::Relaxed), 3);

            let error = wait_for_print_assets(
                || async {
                    // An asset error must win even over a stale ready flag.
                    Ok(PrintReadiness {
                        ready: true,
                        failed: true,
                    })
                },
                Duration::from_secs(1),
            )
            .await
            .unwrap_err();
            assert!(error.contains("불러오지 못했습니다"));
        });
    }

    #[test]
    fn print_assets_timeout_even_when_native_evaluation_never_calls_back() {
        tauri::async_runtime::block_on(async {
            let started = std::time::Instant::now();
            let error = wait_for_print_assets(
                std::future::pending::<Result<PrintReadiness, String>>,
                Duration::from_millis(20),
            )
            .await
            .unwrap_err();
            assert!(error.contains("5초"));
            assert!(started.elapsed() < Duration::from_secs(1));

            assert!(wait_for_print_assets(
                || async {
                    Ok(PrintReadiness {
                        ready: false,
                        failed: false,
                    })
                },
                Duration::from_millis(20),
            )
            .await
            .is_err());
        });
    }

    #[test]
    fn hwp_rejects_truncation_and_cyclic_or_out_of_range_cfb_links() {
        let original = hwp_fixture(false);
        for length in [0, 8, 31, 511, 1024, 1800, 2200] {
            assert!(validate_document_bytes(&original[..length], DocumentFormat::Hwp).is_err());
        }
        for (offset, value) in [
            (516, 1),
            (1152 + 68, 1),
            (1152 + 116, u32::MAX),
            (48, u32::MAX - 9),
            (44, u32::MAX),
        ] {
            let mut corrupt = original.clone();
            put_u32(&mut corrupt, offset, value);
            assert!(validate_document_bytes(&corrupt, DocumentFormat::Hwp).is_err());
        }
    }

    #[test]
    fn save_as_preserves_format_and_cannot_overwrite_by_adding_a_suffix() {
        let directory = tempfile::tempdir().unwrap();
        for format in [
            DocumentFormat::Docx,
            DocumentFormat::Hwp,
            DocumentFormat::Hwpx,
        ] {
            let bare = directory.path().join("새 문서");
            let full = bare.with_extension(format.extension());
            assert_eq!(
                save_as_destination(&bare, format).unwrap(),
                canonical_destination(&full).unwrap()
            );
            fs::write(&full, b"existing document").unwrap();
            assert!(save_as_destination(&bare, format).is_err());
            assert_eq!(fs::read(&full).unwrap(), b"existing document");
            assert_eq!(
                save_as_destination(&full, format).unwrap(),
                fs::canonicalize(&full).unwrap()
            );
        }
        assert!(
            save_as_destination(&directory.path().join("wrong.hwpx"), DocumentFormat::Hwp).is_err()
        );
        assert!(
            save_as_destination(&directory.path().join("wrong.docx"), DocumentFormat::Hwpx)
                .is_err()
        );
    }

    #[test]
    fn supported_formats_roundtrip_through_native_reads_and_atomic_writes() {
        let directory = tempfile::tempdir().unwrap();
        let access = DocumentAccess::default();
        for format in [
            DocumentFormat::Docx,
            DocumentFormat::Hwp,
            DocumentFormat::Hwpx,
        ] {
            let path = directory
                .path()
                .join(format!("문서.{}", format.extension()));
            let bytes = if format == DocumentFormat::Hwp {
                hwp_fixture(false)
            } else {
                b"PK\x03\x04document payload".to_vec()
            };
            validate_document_bytes(&bytes, format).unwrap();
            atomic_write(&path, &bytes).unwrap();
            let path = canonical_destination(&path).unwrap();
            assert_eq!(read_document(&path).unwrap(), bytes);
            access.allow(&path).unwrap();
            assert!(access.contains(&path).unwrap());
            assert!(!DocumentAccess::default().contains(&path).unwrap());
        }
    }

    #[test]
    fn endpoint_requires_tls_except_localhost() {
        for endpoint in [
            "http://example.com/v1",
            "file:///etc/passwd",
            "http://localhost.evil.test/v1",
            "https://name:secret@example.com/v1",
            "https://example.com/v1?key=secret",
            "https://example.com/v1#fragment",
        ] {
            assert!(completion_endpoint(endpoint).is_err(), "{endpoint}");
        }
        for endpoint in [
            "https://api.openai.com/v1",
            "http://localhost:11434/v1",
            "http://127.0.0.1:1234/v1",
            "http://[::1]:1234/v1",
        ] {
            assert!(completion_endpoint(endpoint).is_ok(), "{endpoint}");
        }
    }

    #[test]
    fn endpoint_normalizes_base_and_full_urls() {
        assert_eq!(
            completion_endpoint("https://api.openai.com")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            completion_endpoint("https://api.openai.com/v1/")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            completion_endpoint("https://api.openai.com/v1/chat/completions")
                .unwrap()
                .as_str(),
            "https://api.openai.com/v1/chat/completions"
        );
    }

    #[test]
    fn incomplete_ai_responses_are_not_applied() {
        let question = ai_response_plan(br#"{"choices":[{"message":{"content":"  What price should I use?  "},"finish_reason":"stop"}]}"#).unwrap();
        assert!(question.calls.is_empty());
        assert_eq!(
            question.message.as_deref(),
            Some("What price should I use?")
        );
        assert!(ai_response_plan(
            br#"{"choices":[{"message":{"content":"partial"},"finish_reason":"length"}]}"#
        )
        .is_err());
        assert!(ai_response_plan(br#"{"choices":[]}"#).is_err());
        assert!(ai_response_plan(b"invalid").is_err());
        assert!(ai_response_plan(
            br#"{"choices":[{"message":{"content":null},"finish_reason":"stop"}]}"#
        )
        .is_err());
    }

    #[test]
    fn tool_plans_reject_unknown_tools_invalid_types_and_extra_properties() {
        let invalid = [
            tool_call("run_shell", serde_json::json!({"command":"echo nope"})),
            tool_call("update_paragraph", serde_json::json!(["not an object"])),
            tool_call("update_paragraph", serde_json::json!({})),
            tool_call(
                "update_paragraph",
                serde_json::json!({"id":"block_1","text":12}),
            ),
            tool_call(
                "update_paragraph",
                serde_json::json!({"id":"block_1","text":"title","execute":true}),
            ),
            tool_call(
                "update_paragraph",
                serde_json::json!({"id":"block_1","text":"a".repeat(12001)}),
            ),
            tool_call(
                "format_paragraph",
                serde_json::json!({"id":"block_1","bold":"yes"}),
            ),
            serde_json::json!({"type":"function","function":{"name":"update_paragraph","arguments":"{broken"}}),
            serde_json::json!({"type":"function","function":{"name":"update_paragraph","arguments":{"text":"object instead of JSON string"}}}),
            serde_json::json!({"type":"server_tool","function":{"name":"update_paragraph","arguments":"{}"}}),
        ];
        for call in invalid {
            assert!(ai_response_plan(&plan_response(vec![call])).is_err());
        }
    }

    #[test]
    fn tool_plans_are_bounded_and_all_or_nothing() {
        let valid = tool_call(
            "update_paragraph",
            serde_json::json!({"id":"block_1","text":"문서"}),
        );
        assert_eq!(
            ai_response_plan(&plan_response(vec![valid.clone(); MAX_AI_TOOL_CALLS]))
                .unwrap()
                .calls
                .len(),
            MAX_AI_TOOL_CALLS
        );
        assert!(
            ai_response_plan(&plan_response(vec![valid.clone(); MAX_AI_TOOL_CALLS + 1])).is_err()
        );
        assert!(ai_response_plan(&plan_response(vec![
            valid,
            tool_call("unsupported", serde_json::json!({}))
        ]))
        .is_err());
    }

    #[test]
    fn saving_checks_for_changed_or_removed_documents_and_drops_the_temporary_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().canonicalize().unwrap().join("소식.md");
        fs::write(&path, b"first").unwrap();
        let original = document_version(&read_document(&path).unwrap());
        fs::write(&path, b"other").unwrap();
        assert_eq!(
            checked_write(&path, b"edited", Some(&original)).unwrap_err(),
            DOCUMENT_CHANGED
        );
        assert_eq!(fs::read(&path).unwrap(), b"other");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
        checked_write(&path, b"edited", Some(&document_version(b"other"))).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"edited");
        fs::remove_file(&path).unwrap();
        assert_eq!(
            checked_write(&path, b"new", Some(&original)).unwrap_err(),
            DOCUMENT_CHANGED
        );
        assert!(!path.exists());
    }

    #[test]
    fn atomic_save_replaces_entire_file_without_trailing_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("estimate.docx");
        fs::write(&path, b"long previous document contents").unwrap();
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn failed_atomic_save_preserves_existing_data() {
        let directory = tempfile::tempdir().unwrap();
        let original = directory.path().join("original.docx");
        fs::write(&original, b"original").unwrap();
        assert!(atomic_write(&directory.path().join("missing/file.docx"), b"new").is_err());
        assert_eq!(fs::read(&original).unwrap(), b"original");
        // Replacing a directory must fail and temporary files must be removed.
        let folder = directory.path().join("folder.docx");
        fs::create_dir(&folder).unwrap();
        assert!(atomic_write(&folder, b"new").is_err());
        assert!(folder.is_dir());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }

    #[test]
    fn allowlist_is_exact_and_session_local() {
        let access = DocumentAccess::default();
        let path = Path::new("/selected/estimate.docx");
        assert!(!access.contains(path).unwrap());
        access.allow(path).unwrap();
        assert!(access.contains(path).unwrap());
        assert!(!access.contains(Path::new("/other/estimate.docx")).unwrap());
        assert!(!DocumentAccess::default().contains(path).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn changed_symlink_cannot_reuse_previous_allowlist_entry() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let selected = directory.path().join("selected.docx");
        let other = directory.path().join("other.docx");
        let link = directory.path().join("linked.docx");
        fs::write(&selected, b"one").unwrap();
        fs::write(&other, b"two").unwrap();
        symlink(&selected, &link).unwrap();
        let access = DocumentAccess::default();
        access
            .allow(&canonical_destination(&link).unwrap())
            .unwrap();
        fs::remove_file(&link).unwrap();
        symlink(&other, &link).unwrap();
        assert!(!access
            .contains(&canonical_destination(&link).unwrap())
            .unwrap());
    }
}

#[cfg(target_os = "android")]
fn read_document_bytes_android(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|_| "파일을 열지 못했습니다.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "파일 정보를 읽지 못했습니다.")?;
    let len = metadata.len();
    if !metadata.is_file() || len > MAX_DOCUMENT_BYTES as u64 {
        return Err("32 MB 이하의 문서만 지원합니다.".into());
    }
    let mut bytes = Vec::with_capacity(len as usize + 1);
    file.take(len + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "파일을 읽지 못했습니다.")?;
    if bytes.len() as u64 != len {
        return Err("문서를 읽는 도중 파일이 변경되었습니다. 다시 열어 주세요.".into());
    }
    Ok(bytes)
}
