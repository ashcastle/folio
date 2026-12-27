//! Vector printing for explicitly paginated documents with different paper sizes.
//! WK's normal print operation uses one NSPrintInfo size for the entire document.

use crate::PrintPage;
#[cfg(any(target_os = "macos", test))]
use serde::Deserialize;

const MAX_PAGES: usize = 1000;
#[cfg(any(target_os = "macos", test))]
const CSS_PIXELS_PER_MM: f64 = 96.0 / 25.4;
#[cfg(any(target_os = "macos", test))]
const RECT_TOLERANCE: f64 = 2.0;
#[cfg(any(target_os = "macos", test))]
const INVALID_LAYOUT: &str = "인쇄 페이지의 크기 또는 배치가 올바르지 않습니다.";

pub(crate) fn validate_pages(pages: &[PrintPage]) -> Result<(), String> {
    if pages.is_empty() || pages.len() > MAX_PAGES {
        return Err("한 번에 1~1000쪽까지 인쇄할 수 있습니다.".into());
    }
    for page in pages {
        page.validate()?;
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, Deserialize)]
struct PrintRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(any(target_os = "macos", test))]
fn validate_rects(pages: &[PrintPage], rects: &[PrintRect]) -> Result<(), String> {
    validate_pages(pages)?;
    if rects.len() != pages.len() {
        return Err(INVALID_LAYOUT.into());
    }
    let mut bottom = 0.0;
    for (page, rect) in pages.iter().zip(rects) {
        if [rect.x, rect.y, rect.width, rect.height]
            .iter()
            .any(|value| !value.is_finite())
            || rect.x.abs() > RECT_TOLERANCE
            || (rect.y - bottom).abs() > RECT_TOLERANCE
            || rect.width <= 0.0
            || rect.height <= 0.0
            || (rect.width - page.width * CSS_PIXELS_PER_MM).abs() > RECT_TOLERANCE
            || (rect.height - page.height * CSS_PIXELS_PER_MM).abs() > RECT_TOLERANCE
        {
            return Err(INVALID_LAYOUT.into());
        }
        bottom = rect.y + rect.height;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) use native::{prepare, print};

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use crate::{html_print_completion, MAX_DOCUMENT_BYTES};
    use block2::RcBlock;
    use objc2::{
        define_class, msg_send, rc::Retained, AnyThread, DefinedClass, MainThreadMarker,
        MainThreadOnly,
    };
    use objc2_app_kit::{
        NSGraphicsContext, NSPaperOrientation, NSPrintInfo, NSPrintOperation, NSView, NSWindow,
    };
    use objc2_core_foundation::{CFData, CFDictionary, CFMutableData};
    use objc2_core_graphics::{
        kCGPDFContextMediaBox, CGContext, CGDataConsumer, CGDataProvider, CGPDFBox,
        CGPDFContextBeginPage, CGPDFContextClose, CGPDFContextCreate, CGPDFContextEndPage,
        CGPDFDocument, CGPDFPage,
    };
    use objc2_foundation::{
        NSCopying, NSData, NSError, NSObjectProtocol, NSPoint, NSRange, NSRect, NSSize,
    };
    use objc2_pdf_kit::{PDFDisplayBox, PDFDocument};
    use objc2_web_kit::{WKPDFConfiguration, WKWebView};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::Sender;
    use std::time::{Duration, Instant};

    const PREPARE_ERROR: &str = "인쇄용 벡터 PDF를 준비하지 못했습니다.";
    const SIZE_ERROR: &str = "인쇄용 PDF가 32 MB 제한을 초과했습니다.";
    const TIMEOUT_ERROR: &str = "인쇄용 PDF를 30초 안에 준비하지 못했습니다.";
    const PREPARE_TIMEOUT: Duration = Duration::from_secs(30);
    static MERGE_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

    struct MergeReservation;

    impl MergeReservation {
        fn acquire() -> Result<Self, String> {
            MERGE_IN_PROGRESS
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .map(|_| Self)
                .map_err(|_| {
                    "이전 인쇄 PDF 처리가 마무리 중입니다. 잠시 후 다시 시도해 주세요.".into()
                })
        }
    }

    impl Drop for MergeReservation {
        fn drop(&mut self) {
            MERGE_IN_PROGRESS.store(false, Ordering::Release);
        }
    }
    const RECT_SCRIPT: &str = r#"(() => [...document.querySelectorAll('.officer-print-page')].map(element => {
      const rect = element.getBoundingClientRect();
      return {x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height};
    }))()"#;

    async fn page_rects(window: &tauri::WebviewWindow) -> Result<Vec<PrintRect>, String> {
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        window
            .eval_with_callback(RECT_SCRIPT, move |snapshot| {
                let _ = sender.try_send(snapshot);
            })
            .map_err(|_| INVALID_LAYOUT.to_string())?;
        let snapshot = receiver.recv().await.ok_or(INVALID_LAYOUT)?;
        serde_json::from_str(&snapshot).map_err(|_| INVALID_LAYOUT.into())
    }

    async fn capture_page(
        window: &tauri::WebviewWindow,
        rect: PrintRect,
    ) -> Result<Vec<u8>, String> {
        let (sender, mut receiver) = tokio::sync::mpsc::channel(1);
        window
            .with_webview(move |platform| {
                let result = (|| {
                    let main = MainThreadMarker::new().ok_or(PREPARE_ERROR)?;
                    let view = unsafe { Retained::retain(platform.inner().cast::<WKWebView>()) }
                        .ok_or(PREPARE_ERROR)?;
                    if !view.respondsToSelector(
                        objc2::sel!(createPDFWithConfiguration:completionHandler:),
                    ) {
                        return Err("쪽별 용지 크기 인쇄에는 macOS 11 이상이 필요합니다.".into());
                    }
                    let configuration = unsafe { WKPDFConfiguration::new(main) };
                    unsafe {
                        configuration.setRect(NSRect::new(
                            NSPoint::new(rect.x, rect.y),
                            NSSize::new(rect.width, rect.height),
                        ));
                    }
                    let completed = sender.clone();
                    let block = RcBlock::new(move |data: *mut NSData, error: *mut NSError| {
                        let result = if !error.is_null() || data.is_null() {
                            Err(PREPARE_ERROR.into())
                        } else {
                            let data = unsafe { &*data };
                            if data.length() > MAX_DOCUMENT_BYTES {
                                Err(SIZE_ERROR.into())
                            } else {
                                let bytes = data.to_vec();
                                if bytes.starts_with(b"%PDF-") {
                                    Ok(bytes)
                                } else {
                                    Err(PREPARE_ERROR.into())
                                }
                            }
                        };
                        let _ = completed.try_send(result);
                    });
                    unsafe {
                        view.createPDFWithConfiguration_completionHandler(
                            Some(&configuration),
                            &block,
                        );
                    }
                    Ok::<_, String>(())
                })();
                if let Err(error) = result {
                    let _ = sender.try_send(Err(error));
                }
            })
            .map_err(|_| PREPARE_ERROR.to_string())?;
        receiver
            .recv()
            .await
            .ok_or_else(|| PREPARE_ERROR.to_string())?
    }

    /// Uses the actual source MediaBox, since WK rounds CSS rect dimensions when
    /// creating a PDF. Replaying its vector page preserves text and embedded fonts.
    fn merge(
        pages: &[PrintPage],
        captures: &[Vec<u8>],
        deadline: Instant,
    ) -> Result<Vec<u8>, String> {
        validate_pages(pages)?;
        if pages.len() != captures.len()
            || captures.iter().map(Vec::len).sum::<usize>() > MAX_DOCUMENT_BYTES
        {
            return Err(PREPARE_ERROR.into());
        }
        let output = CFMutableData::new(None, 0).ok_or(PREPARE_ERROR)?;
        let consumer = CGDataConsumer::with_cf_data(Some(&output)).ok_or(PREPARE_ERROR)?;
        let context = unsafe { CGPDFContextCreate(Some(&consumer), std::ptr::null(), None) }
            .ok_or(PREPARE_ERROR)?;
        // Always close the context, including validation/size failures.
        let result = (|| {
            for (page, bytes) in pages.iter().zip(captures) {
                if Instant::now() >= deadline {
                    return Err(TIMEOUT_ERROR.into());
                }
                if !bytes.starts_with(b"%PDF-") {
                    return Err(PREPARE_ERROR.into());
                }
                let source = CFData::from_bytes(bytes);
                let provider = CGDataProvider::with_cf_data(Some(&source)).ok_or(PREPARE_ERROR)?;
                let document =
                    CGPDFDocument::with_provider(Some(&provider)).ok_or(PREPARE_ERROR)?;
                if CGPDFDocument::number_of_pages(Some(&document)) != 1 {
                    return Err(PREPARE_ERROR.to_string());
                }
                let source_page = CGPDFDocument::page(Some(&document), 1).ok_or(PREPARE_ERROR)?;
                let source_box = CGPDFPage::box_rect(Some(&source_page), CGPDFBox::MediaBox);
                if !source_box.size.width.is_finite()
                    || !source_box.size.height.is_finite()
                    || source_box.size.width <= 0.0
                    || source_box.size.height <= 0.0
                {
                    return Err(PREPARE_ERROR.into());
                }
                let target = NSRect::new(
                    NSPoint::ZERO,
                    NSSize::new(page.width * 72.0 / 25.4, page.height * 72.0 / 25.4),
                );
                let box_bytes = unsafe {
                    std::slice::from_raw_parts(
                        (&target as *const NSRect).cast::<u8>(),
                        std::mem::size_of::<NSRect>(),
                    )
                };
                let box_data = CFData::from_bytes(box_bytes);
                let info =
                    CFDictionary::from_slices(&[unsafe { kCGPDFContextMediaBox }], &[&*box_data]);
                unsafe { CGPDFContextBeginPage(Some(&context), Some(info.as_opaque())) };
                CGContext::save_g_state(Some(&context));
                CGContext::scale_ctm(
                    Some(&context),
                    target.size.width / source_box.size.width,
                    target.size.height / source_box.size.height,
                );
                CGContext::translate_ctm(
                    Some(&context),
                    -source_box.origin.x,
                    -source_box.origin.y,
                );
                CGContext::draw_pdf_page(Some(&context), Some(&source_page));
                CGContext::restore_g_state(Some(&context));
                CGPDFContextEndPage(Some(&context));
                if output.len() > MAX_DOCUMENT_BYTES {
                    return Err(SIZE_ERROR.into());
                }
            }
            Ok(())
        })();
        CGPDFContextClose(Some(&context));
        result?;
        if Instant::now() >= deadline {
            return Err(TIMEOUT_ERROR.into());
        }
        if output.len() > MAX_DOCUMENT_BYTES {
            return Err(SIZE_ERROR.into());
        }
        Ok(output.to_vec())
    }

    pub(crate) async fn prepare(
        window: &tauri::WebviewWindow,
        pages: &[PrintPage],
    ) -> Result<Vec<u8>, String> {
        let deadline = Instant::now() + PREPARE_TIMEOUT;
        tokio::time::timeout(PREPARE_TIMEOUT, async {
            let reservation = MergeReservation::acquire()?;
            let rects = page_rects(window).await?;
            validate_rects(pages, &rects)?;
            let mut captures = Vec::with_capacity(rects.len());
            let mut total = 0usize;
            for rect in rects {
                let bytes = capture_page(window, rect).await?;
                total += bytes.len();
                if total > MAX_DOCUMENT_BYTES {
                    return Err(SIZE_ERROR.into());
                }
                captures.push(bytes);
            }
            let pages = pages.to_vec();
            // A single CG call cannot be cancelled safely. The worker owns the
            // reservation even if this await times out, preventing accumulation
            // of abandoned workers. Between pages it observes the same deadline.
            tauri::async_runtime::spawn_blocking(move || {
                let _reservation = reservation;
                merge(&pages, &captures, deadline)
            })
            .await
            .map_err(|_| PREPARE_ERROR.to_string())?
        })
        .await
        .map_err(|_| TIMEOUT_ERROR.to_string())?
    }

    struct PrintViewState {
        document: Retained<PDFDocument>,
        mixed_paper: bool,
    }

    define_class!(
        #[unsafe(super = NSView)]
        #[thread_kind = MainThreadOnly]
        #[ivars = PrintViewState]
        struct OfficerMixedPrintView;

        unsafe impl NSObjectProtocol for OfficerMixedPrintView {}

        impl OfficerMixedPrintView {
            #[unsafe(method(knowsPageRange:))]
            fn knows_page_range(&self, range: *mut NSRange) -> bool {
                if range.is_null() {
                    false
                } else {
                    unsafe { *range = NSRange::new(1, self.ivars().document.pageCount()); }
                    true
                }
            }

            #[unsafe(method(rectForPage:))]
            fn rect_for_page(&self, page: isize) -> NSRect {
                self.configure(page).unwrap_or(NSRect::ZERO)
            }

            #[unsafe(method(locationOfPrintRect:))]
            fn location_of_print_rect(&self, rect: NSRect) -> NSPoint {
                if let Some(operation) = NSPrintOperation::currentOperation(self.mtm()) {
                    let info = operation.printInfo();
                    full_page_origin(rect.size, info.paperSize(), info.scalingFactor(), info.leftMargin(), info.topMargin())
                } else {
                    NSPoint::ZERO
                }
            }

            #[unsafe(method(beginPageInRect:atPlacement:))]
            fn begin_page(&self, rect: NSRect, location: NSPoint) {
                if let Some(operation) = NSPrintOperation::currentOperation(self.mtm()) {
                    self.configure(operation.currentPage());
                }
                unsafe { let _: () = msg_send![super(self), beginPageInRect: rect, atPlacement: location]; }
            }

            #[unsafe(method(drawRect:))]
            fn draw_rect(&self, _rect: NSRect) {
                let Some(operation) = NSPrintOperation::currentOperation(self.mtm()) else { return; };
                let Some(index) = operation.currentPage().checked_sub(1).and_then(|v| usize::try_from(v).ok()) else { return; };
                let Some(page) = (unsafe { self.ivars().document.pageAtIndex(index) }) else { return; };
                let Some(graphics) = NSGraphicsContext::currentContext() else { return; };
                let context = graphics.CGContext();
                let scale = operation.printInfo().scalingFactor();
                // AppKit does not apply NSPrintInfo scaling to a view supplying
                // its own page range. Preserve the user's print-panel choice.
                CGContext::save_g_state(Some(&context));
                CGContext::scale_ctm(Some(&context), scale, scale);
                unsafe { page.drawWithBox_toContext(PDFDisplayBox::MediaBox, &context); }
                CGContext::restore_g_state(Some(&context));
            }
        }
    );

    fn full_page_origin(page: NSSize, paper: NSSize, scale: f64, left: f64, top: f64) -> NSPoint {
        // The PDF already contains document margins. NSView's default placement
        // adds the printer's imageable inset even with zero NSPrintInfo margins,
        // shifting content and clipping footers. Use only explicitly selected
        // margins and compensate for AppKit rounding paper dimensions to points.
        NSPoint::new(left, paper.height - top - page.height * scale)
    }

    impl OfficerMixedPrintView {
        fn configure(&self, page: isize) -> Option<NSRect> {
            let index = usize::try_from(page.checked_sub(1)?).ok()?;
            let pdf_page = unsafe { self.ivars().document.pageAtIndex(index) }?;
            let bounds = unsafe { pdf_page.boundsForBox(PDFDisplayBox::MediaBox) };
            // For uniform documents the user may choose paper in the panel.
            // Only switch paper per page for genuinely mixed layouts.
            if self.ivars().mixed_paper {
                if let Some(operation) = NSPrintOperation::currentOperation(self.mtm()) {
                    set_paper(&operation.printInfo(), bounds.size);
                }
            }
            Some(bounds)
        }
    }

    fn set_paper(info: &NSPrintInfo, size: NSSize) {
        info.setPaperSize(NSSize::new(
            size.width.min(size.height),
            size.width.max(size.height),
        ));
        info.setOrientation(if size.width > size.height {
            NSPaperOrientation::Landscape
        } else {
            NSPaperOrientation::Portrait
        });
    }

    pub(crate) fn print(
        platform: tauri::webview::PlatformWebview,
        parent: &tauri::WebviewWindow,
        bytes: &[u8],
        title: Option<&str>,
        sender: Sender<Result<bool, String>>,
    ) -> Result<(), String> {
        let main = MainThreadMarker::new().ok_or(PREPARE_ERROR)?;
        if NSPrintOperation::currentOperation(main).is_some() {
            return Err("이미 인쇄 창이 열려 있습니다.".into());
        }
        let webview = unsafe { Retained::retain(platform.inner().cast::<WKWebView>()) }
            .ok_or(PREPARE_ERROR)?;
        let pointer = parent.ns_window().map_err(|_| PREPARE_ERROR)?;
        let parent =
            unsafe { Retained::retain(pointer.cast::<NSWindow>()) }.ok_or(PREPARE_ERROR)?;
        let data = NSData::with_bytes(bytes);
        let document = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &data) }
            .ok_or(PREPARE_ERROR)?;
        let first = unsafe { document.pageAtIndex(0) }.ok_or(PREPARE_ERROR)?;
        let bounds = unsafe { first.boundsForBox(PDFDisplayBox::MediaBox) };
        // The view must contain the largest width and height. A first-page-sized
        // frame can clip a later landscape page before drawRect is called.
        let mut frame = bounds;
        let mut mixed_paper = false;
        for index in 1..unsafe { document.pageCount() } {
            let page = unsafe { document.pageAtIndex(index) }.ok_or(PREPARE_ERROR)?;
            let page_bounds = unsafe { page.boundsForBox(PDFDisplayBox::MediaBox) };
            mixed_paper |= (page_bounds.size.width - bounds.size.width).abs() > 0.1
                || (page_bounds.size.height - bounds.size.height).abs() > 0.1;
            frame.size.width = frame.size.width.max(page_bounds.size.width);
            frame.size.height = frame.size.height.max(page_bounds.size.height);
        }
        let allocated = OfficerMixedPrintView::alloc(main).set_ivars(PrintViewState {
            document,
            mixed_paper,
        });
        let view: Retained<OfficerMixedPrintView> =
            unsafe { msg_send![super(allocated), initWithFrame: frame] };
        let info = NSPrintInfo::sharedPrintInfo().copy();
        set_paper(&info, bounds.size);
        info.setTopMargin(0.0);
        info.setRightMargin(0.0);
        info.setBottomMargin(0.0);
        info.setLeftMargin(0.0);
        info.setScalingFactor(1.0);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);
        let operation = NSPrintOperation::printOperationWithView_printInfo(&view, &info);
        crate::print_panel::configure(&operation, title, mixed_paper);
        // This view draws an already complete PDF and does not wait on WK.
        // Keeping AppKit callbacks on main also respects NSView's thread contract.
        html_print_completion::start(main, operation, webview, parent, sender, false);
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn physical_page_origin_preserves_top_edge_margins_and_user_scale() {
            let portrait = NSSize::new(595.3011, 841.9011);
            let paper = NSSize::new(595.0, 842.0);
            let origin = full_page_origin(portrait, paper, 1.0, 0.0, 0.0);
            assert_eq!(origin.x, 0.0);
            assert!((origin.y - 0.0989).abs() < 0.00001);
            let landscape = full_page_origin(
                NSSize::new(841.9011, 595.3011),
                NSSize::new(842.0, 595.0),
                1.0,
                0.0,
                0.0,
            );
            assert!((landscape.y + 0.3011).abs() < 0.00001);
            let scaled = full_page_origin(portrait, paper, 0.5, 12.0, 8.0);
            assert_eq!(scaled.x, 12.0);
            assert!((paper.height - (scaled.y + portrait.height * 0.5) - 8.0).abs() < 0.00001);
        }

        fn vector_pdf() -> Vec<u8> {
            let output = CFMutableData::new(None, 0).unwrap();
            let consumer = CGDataConsumer::with_cf_data(Some(&output)).unwrap();
            let rect = NSRect::new(NSPoint::ZERO, NSSize::new(300.0, 400.0));
            let context = unsafe { CGPDFContextCreate(Some(&consumer), &rect, None) }.unwrap();
            unsafe { CGPDFContextBeginPage(Some(&context), None) };
            CGContext::set_rgb_fill_color(Some(&context), 0.2, 0.4, 0.8, 1.0);
            CGContext::fill_rect(
                Some(&context),
                NSRect::new(NSPoint::new(10.0, 10.0), NSSize::new(100.0, 100.0)),
            );
            CGPDFContextEndPage(Some(&context));
            CGPDFContextClose(Some(&context));
            output.to_vec()
        }

        #[test]
        fn merged_vector_pages_keep_distinct_physical_sizes() {
            let input = vector_pdf();
            let original = input.clone();
            let pages = [
                PrintPage {
                    width: 210.0,
                    height: 297.0,
                },
                PrintPage {
                    width: 297.0,
                    height: 210.0,
                },
            ];
            let deadline = Instant::now() + PREPARE_TIMEOUT;
            let bytes = merge(&pages, &[input.clone(), input.clone()], deadline).unwrap();
            let data = CFData::from_bytes(&bytes);
            let provider = CGDataProvider::with_cf_data(Some(&data)).unwrap();
            let document = CGPDFDocument::with_provider(Some(&provider)).unwrap();
            assert_eq!(CGPDFDocument::number_of_pages(Some(&document)), 2);
            for (index, expected) in pages.iter().enumerate() {
                let page = CGPDFDocument::page(Some(&document), index + 1).unwrap();
                let rect = CGPDFPage::box_rect(Some(&page), CGPDFBox::MediaBox);
                assert!((rect.size.width - expected.width * 72.0 / 25.4).abs() < 0.01);
                assert!((rect.size.height - expected.height * 72.0 / 25.4).abs() < 0.01);
            }
            assert_eq!(input, original);
            assert!(merge(&pages, &[b"not a PDF".to_vec(), original], deadline).is_err());
            assert!(merge(&pages[..1], &[bytes], deadline).is_err());
            assert_eq!(
                merge(&pages[..1], &[input], Instant::now()).unwrap_err(),
                TIMEOUT_ERROR
            );
        }

        #[test]
        fn pending_merge_keeps_reservation_until_worker_owns_and_releases_it() {
            let reservation = MergeReservation::acquire().unwrap();
            let (ready, waiting) = std::sync::mpsc::channel();
            let (finish, proceed) = std::sync::mpsc::channel();
            let worker = std::thread::spawn(move || {
                let _reservation = reservation;
                ready.send(()).unwrap();
                proceed.recv().unwrap();
            });
            waiting.recv().unwrap();
            assert!(MergeReservation::acquire().is_err());
            finish.send(()).unwrap();
            worker.join().unwrap();
            assert!(MergeReservation::acquire().is_ok());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_rects_must_match_bounded_physical_pages_in_order() {
        let pages = [
            PrintPage::default(),
            PrintPage {
                width: 297.0,
                height: 210.0,
            },
        ];
        let mut rects = [
            PrintRect {
                x: 0.0,
                y: 0.0,
                width: 210.0 * CSS_PIXELS_PER_MM,
                height: 297.0 * CSS_PIXELS_PER_MM,
            },
            PrintRect {
                x: 0.0,
                y: 297.0 * CSS_PIXELS_PER_MM,
                width: 297.0 * CSS_PIXELS_PER_MM,
                height: 210.0 * CSS_PIXELS_PER_MM,
            },
        ];
        assert!(validate_rects(&pages, &rects).is_ok());
        assert!(validate_rects(&pages, &rects[..1]).is_err());
        rects[1].y -= 10.0;
        assert!(validate_rects(&pages, &rects).is_err());
        rects[1].y += 10.0;
        rects[0].width = f64::NAN;
        assert!(validate_rects(&pages, &rects).is_err());
        assert!(validate_pages(&[]).is_err());
        assert!(validate_pages(&vec![pages[0]; MAX_PAGES + 1]).is_err());
        assert!(validate_pages(&[PrintPage {
            width: f64::INFINITY,
            height: 297.0
        }])
        .is_err());
    }
}
