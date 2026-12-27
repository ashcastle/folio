#[cfg(any(not(target_os = "android"), test))]
use crate::{validate_document_bytes, DocumentFormat, PrintAccess};

/// A PDF header may follow a short transport prefix. Parsing the full document
/// belongs to the PDF editor / PDFKit, not the native file extension gate.
pub(crate) fn has_pdf_header(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(1024)]
        .windows(5)
        .any(|window| window == b"%PDF-")
}

#[cfg(any(target_os = "android", test))]
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Paper {
    width: f64,
    height: f64,
    pages: u32,
}

#[cfg(any(target_os = "android", test))]
impl Paper {
    /// Android print media is expressed in thousandths of an inch.
    fn to_mils(&self) -> Option<(u32, u32, u32)> {
        let points = 1.0..=14_400.0;
        if !points.contains(&self.width)
            || !points.contains(&self.height)
            || !(1..=i32::MAX as u32).contains(&self.pages)
        {
            return None;
        }
        let mils = |pt: f64| (pt * 1000.0 / 72.0).round() as u32;
        Some((mils(self.width), mils(self.height), self.pages))
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn print_pdf_document(
    app: tauri::AppHandle,
    bytes: crate::mobile_transfer::Payload,
    title: Option<String>,
    paper: Option<Paper>,
) -> Result<bool, String> {
    use tauri::Manager;
    let bytes = app
        .state::<crate::mobile_transfer::Transfers>()
        .consume(bytes)?;
    let name = crate::suggested_document_name(title.as_deref().unwrap_or("Folio.pdf"));
    let name = if name.to_ascii_lowercase().ends_with(".pdf") {
        name
    } else {
        "Folio.pdf".into()
    };
    let dimensions = paper.and_then(|p| p.to_mils());
    crate::android::print_pdf(app, bytes, name, dimensions).await
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub(crate) async fn print_pdf_document(
    app: tauri::AppHandle,
    access: tauri::State<'_, PrintAccess>,
    bytes: Vec<u8>,
    title: Option<String>,
) -> Result<bool, String> {
    #[cfg(not(target_os = "macos"))]
    let _ = title;
    validate_document_bytes(&bytes, DocumentFormat::Pdf)?;
    #[cfg(target_os = "macos")]
    {
        use crate::PrintGuard;
        use std::sync::atomic::Ordering;
        use tauri::Manager;

        if access
            .0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("이미 인쇄 문서를 준비 중이거나 인쇄 창이 열려 있습니다.".into());
        }
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let print_app = app.clone();
        // The callback owns the reservation until runOperation returns. Dropping
        // the IPC future must not release it while the native dialog is active.
        if app
            .run_on_main_thread(move || {
                let access = print_app.state::<PrintAccess>();
                let _guard = PrintGuard(&access.0);
                let result =
                    objc2::rc::autoreleasepool(|_| native::print(&bytes, title.as_deref()));
                let _ = sender.send(result);
            })
            .is_err()
        {
            access.0.store(false, Ordering::Release);
            return Err("PDF 인쇄 작업을 주 화면에서 시작하지 못했습니다.".into());
        }
        // There is intentionally no timeout on a user's print dialog.
        receiver
            .await
            .map_err(|_| "PDF 인쇄 작업이 중단되었습니다.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, access);
        Err("PDF 직접 인쇄는 macOS에서 지원합니다. PDF 파일을 저장한 뒤 시스템 PDF 앱에서 인쇄해 주세요.".into())
    }
}

#[cfg(test)]
#[test]
fn mobile_pdf_preserves_paper_orientation_and_rejects_invalid_hints() {
    let mut p = Paper {
        width: 595.0,
        height: 842.0,
        pages: 3,
    };
    assert_eq!(p.to_mils(), Some((8264, 11694, 3)));
    std::mem::swap(&mut p.width, &mut p.height);
    assert_eq!(p.to_mils(), Some((11694, 8264, 3)));
    p.pages = 0;
    assert_eq!(p.to_mils(), None);
    p.pages = 1;
    for size in [f64::NAN, f64::INFINITY, 0.0, -5.0, 1e20] {
        p.width = size;
        assert_eq!(p.to_mils(), None);
    }
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::{rc::Retained, AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSPrintInfo, NSPrintOperation};
    use objc2_foundation::{NSCopying, NSData};
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};

    fn document(bytes: &[u8]) -> Result<Retained<PDFDocument>, String> {
        let data = NSData::with_bytes(bytes);
        // NSData copies the bytes; the retained PDFDocument owns its parsed
        // backing data for the complete synchronous print operation.
        let document = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &data) }
            .ok_or_else(|| "PDF 문서를 읽지 못해 인쇄를 중단했습니다.".to_string())?;
        if unsafe { document.isLocked() } {
            return Err("암호로 잠긴 PDF는 인쇄할 수 없습니다.".into());
        }
        if unsafe { document.pageCount() } == 0 {
            return Err("인쇄할 PDF 페이지가 없습니다.".into());
        }
        if !unsafe { document.allowsPrinting() } {
            return Err("이 PDF는 인쇄가 허용되어 있지 않습니다.".into());
        }
        Ok(document)
    }

    pub(super) fn print(bytes: &[u8], title: Option<&str>) -> Result<bool, String> {
        let main = MainThreadMarker::new()
            .ok_or_else(|| "PDF 인쇄 작업이 주 화면에서 실행되지 않았습니다.".to_string())?;
        if NSPrintOperation::currentOperation(main).is_some() {
            return Err("이미 인쇄 창이 열려 있습니다.".into());
        }
        let document = document(bytes)?;
        let info = NSPrintInfo::sharedPrintInfo().copy();
        info.setScalingFactor(1.0);
        // PDFKit consumes the original PDF pages, including vectors, fonts and
        // annotations. It chooses orientation per page and only shrinks pages
        // larger than the paper selected in the native dialog.
        let operation = unsafe {
            document.printOperationForPrintInfo_scalingMode_autoRotate(
                Some(&info),
                PDFPrintScalingMode::PageScaleDownToFit,
                true,
                main,
            )
        }
        .ok_or_else(|| "PDF 인쇄 작업을 만들지 못했습니다.".to_string())?;
        crate::print_panel::configure(&operation, title, false);
        // The document and copied print settings remain alive until completion
        // or cancellation. No global print defaults or PDF bytes are changed.
        Ok(operation.runOperation())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn pdfkit_reads_original_pdf_text_and_rejects_an_invalid_body() {
            objc2::rc::autoreleasepool(|_| {
                let bytes = crate::pdf_print::tests::pdf_fixture("Folio vector PDF");
                let original = bytes.clone();
                let doc = document(&bytes).unwrap();
                assert_eq!(unsafe { doc.pageCount() }, 1);
                assert_eq!(
                    unsafe { doc.string() }.unwrap().to_string().trim(),
                    "Folio vector PDF"
                );
                assert_eq!(bytes, original);
                assert!(document(b"%PDF-1.7\ninvalid body").is_err());
            });
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{
        atomic_write, read_opened_document, save_as_destination, DocumentAccess, MAX_DOCUMENT_BYTES,
    };
    use std::fs;

    pub(crate) fn pdf_fixture(text: &str) -> Vec<u8> {
        let stream = format!("BT /F1 12 Tf 20 40 Td ({text}) Tj ET\n");
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>".to_string(),
            format!("<< /Length {} >>\nstream\n{stream}endstream", stream.len()),
        ];
        let mut pdf = "%PDF-1.7\n".to_string();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
        }
        let xref = pdf.len();
        pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
        for offset in offsets {
            pdf.push_str(&format!("{offset:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        ));
        pdf.into_bytes()
    }

    #[test]
    fn pdf_validation_bounds_header_search_and_input_size() {
        let pdf = pdf_fixture("PDF validation");
        assert!(validate_document_bytes(&pdf, DocumentFormat::Pdf).is_ok());
        let mut prefixed = vec![b' '; 1019];
        prefixed.extend_from_slice(&pdf);
        assert!(validate_document_bytes(&prefixed, DocumentFormat::Pdf).is_ok());
        prefixed.insert(0, b' ');
        assert!(validate_document_bytes(&prefixed, DocumentFormat::Pdf).is_err());
        for invalid in [b"".as_slice(), b"not a PDF", b"%PDF"] {
            assert!(validate_document_bytes(invalid, DocumentFormat::Pdf).is_err());
        }
        let mut large = pdf;
        large.resize(MAX_DOCUMENT_BYTES + 1, b' ');
        assert!(validate_document_bytes(&large, DocumentFormat::Pdf)
            .unwrap_err()
            .contains("32 MB"));
    }

    #[test]
    fn pdf_native_open_and_atomic_same_path_save_replace_the_entire_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("document.PDF");
        let mut original = pdf_fixture("Original longer document");
        original.extend_from_slice(&[b' '; 1024]);
        fs::write(&path, &original).unwrap();
        let (canonical, opened) = read_opened_document(&path).unwrap();
        assert_eq!(opened.bytes, original);
        let access = DocumentAccess::default();
        access.allow(&canonical).unwrap();
        assert!(access.contains(&canonical).unwrap());
        assert!(DocumentFormat::Pdf.can_save());
        assert_eq!(
            save_as_destination(&path, DocumentFormat::Pdf).unwrap(),
            canonical
        );
        let edited = pdf_fixture("Edited PDF");
        validate_document_bytes(&edited, DocumentFormat::Pdf).unwrap();
        atomic_write(&canonical, &edited).unwrap();
        assert_eq!(fs::read(&path).unwrap(), edited);
        assert_eq!(read_opened_document(&path).unwrap().1.bytes, edited);
        assert!(
            save_as_destination(&directory.path().join("wrong.docx"), DocumentFormat::Pdf).is_err()
        );
        assert_eq!(
            save_as_destination(&directory.path().join("new"), DocumentFormat::Pdf).unwrap(),
            fs::canonicalize(directory.path()).unwrap().join("new.pdf")
        );
    }
}
