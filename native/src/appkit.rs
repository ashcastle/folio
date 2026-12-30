//! IME, text selection and accessibility belong to AppKit. Each tab keeps
//! its own native view alive. GPUI composites only the visible pair.
use crate::markup::{Face, Layout};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Focusable, NativeView, Window};
use objc2::{AnyThread, DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSColor, NSFont, NSPrintInfo, NSScrollView, NSTextView, NSView,
};
use objc2_foundation::{
    MainThreadMarker, NSData, NSPoint, NSRange, NSRect, NSSize, NSString, NSUndoManager,
};
use objc2_pdf_kit::{PDFDocument, PDFView};
use std::{cell::Cell, ptr::NonNull};

struct InputData {
    revision: Cell<u64>,
    history: Retained<NSUndoManager>,
}

define_class!(
    // SAFETY: This main-thread AppKit subclass adds an undo manager and a
    // revision counter. Its selectors have the same signatures as NSTextView.
    #[unsafe(super(NSTextView))]
    #[name = "FolioDocumentTextView"]
    #[ivars = InputData]
    #[thread_kind = MainThreadOnly]
    struct Input;

    impl Input {
        #[unsafe(method(didChangeText))]
        fn did_change_text(&self){
            unsafe {let _:()=msg_send![super(self),didChangeText];}
            let data=self.ivars();data.revision.set(data.revision.get().wrapping_add(1));
        }
        #[unsafe(method_id(undoManager))]
        fn history(&self)->Retained<NSUndoManager>{self.ivars().history.clone()}
    }
);

fn frame() -> NSRect {
    NSRect::new(NSPoint::new(0., 0.), NSSize::new(690., 550.))
}
pub(crate) fn attach(view: &NSView, window: &mut Window, cx: &mut App) -> Result<NativeView> {
    // SAFETY: The caller supplies a newly allocated detached NSView, on the
    // main thread, retained until after the corresponding NativeView drops.
    unsafe { NativeView::new(NonNull::from(view).cast(), window, cx) }
}
fn color(value: u32) -> Retained<NSColor> {
    let c = |v| ((value >> v) & 255u32) as f64 / 255.;
    NSColor::colorWithSRGBRed_green_blue_alpha(c(16), c(8), c(0), 1.)
}
fn face(name: &str, points: f64) -> Retained<NSFont> {
    NSFont::fontWithName_size(&NSString::from_str(name), points)
        .unwrap_or_else(|| NSFont::systemFontOfSize(points))
}

pub struct Text {
    pub view: NativeView,
    _scroll: Retained<NSScrollView>,
    input: Retained<Input>,
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Edit {
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    All,
    Find,
}

impl Text {
    pub fn new(window: &mut Window, cx: &mut App) -> Result<Self> {
        let mtm = MainThreadMarker::new().context("주 스레드에서 창을 여세요.")?;
        let scroll = NSScrollView::initWithFrame(NSScrollView::alloc(mtm), frame());
        scroll.setHasVerticalScroller(true);
        scroll.setHasHorizontalScroller(false);
        scroll.setAutohidesScrollers(true);
        scroll.setBackgroundColor(&NSColor::whiteColor());
        let object = Input::alloc(mtm).set_ivars(InputData {
            history: NSUndoManager::new(mtm),
            revision: Cell::new(0),
        });
        // SAFETY: initWithFrame: is the designated NSTextView initializer.
        let input: Retained<Input> = unsafe { msg_send![super(object), initWithFrame:frame()] };
        input.setEditable(true);
        input.setSelectable(true);
        input.setRichText(false);
        input.setVerticallyResizable(true);
        input.setHorizontallyResizable(false);
        input.setMinSize(NSSize::new(0., 0.));
        input.setMaxSize(NSSize::new(1e7, 1e7));
        input.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
        input.setBackgroundColor(&NSColor::whiteColor());
        input.setTextColor(Some(&color(0x161616)));
        input.setInsertionPointColor(Some(&color(0x10234e)));
        input.setAllowsUndo(true);
        input.setUsesFindBar(true);
        input.setContinuousSpellCheckingEnabled(false);
        input.setAutomaticSpellingCorrectionEnabled(false);
        input.setAutomaticTextReplacementEnabled(false);
        input.setAutomaticQuoteSubstitutionEnabled(false);
        input.setAutomaticDashSubstitutionEnabled(false);
        input.setAutomaticLinkDetectionEnabled(false);
        input.setAutomaticDataDetectionEnabled(false);
        input.setAutomaticTextCompletionEnabled(false);
        input.setTextContainerInset(NSSize::new(22., 22.));
        // SAFETY: the view still owns the container, accessed on the main thread.
        if let Some(container) = unsafe { input.textContainer() } {
            container.setContainerSize(NSSize::new(690., 1e7));
            container.setWidthTracksTextView(true);
        }
        scroll.setDocumentView(Some(&input));
        let view = attach(&scroll, window, cx)?;
        Ok(Self {
            view,
            _scroll: scroll,
            input,
        })
    }
    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        window.focus(&self.view.focus_handle(cx), cx);
        if let Some(ns) = self.input.window() {
            ns.makeFirstResponder(Some(&self.input));
        }
    }
    pub fn set_font(&self, size: f64, mono: bool) {
        let font = if mono {
            face("Menlo", size)
        } else {
            face("AppleSDGothicNeo-Regular", size)
        };
        self.input.setFont(Some(&font));
    }
    pub fn set_text(&self, text: &str, size: f64, mono: bool, locked: bool) {
        self.input.setRichText(false);
        self.input.setEditable(!locked);
        self.input.setString(&NSString::from_str(text));
        self.set_font(size, mono);
        self.input.setTextColor(Some(&color(0x12161d)));
        self.input.ivars().history.removeAllActions();
        self.locate(NSRange::new(0, 0));
    }
    pub fn layout(&self, layout: &Layout, size: f64) {
        use objc2::runtime::AnyObject;
        use objc2_app_kit::{NSFontAttributeName, NSForegroundColorAttributeName};
        use objc2_foundation::{NSDictionary, NSMutableAttributedString};

        // Stage the formatting off-view. Calling NSTextView twice per span
        // repeatedly invalidates layout and selection for the entire preview.
        let attributes = |font: &NSFont, rgb| {
            let ink = color(rgb);
            let values: [&AnyObject; 2] = [font, &ink];
            // SAFETY: these are immutable AppKit attribute keys. Their values
            // are respectively an NSFont and an NSColor, retained by the map.
            let keys = unsafe { [NSFontAttributeName, NSForegroundColorAttributeName] };
            NSDictionary::from_slices(&keys, &values)
        };
        let visible = self._scroll.contentView().bounds().origin;
        // SAFETY: the text view owns its storage on the main thread.
        let Some(storage) = (unsafe { self.input.textStorage() }) else {
            self.set_text(&layout.text, size, false, true);
            return;
        };
        let base = attributes(&face("AppleSDGothicNeo-Regular", size), 0x12161d);
        // SAFETY: all attributes are created by the typed helper above.
        let formatted = unsafe {
            NSMutableAttributedString::initWithString_attributes(
                NSMutableAttributedString::alloc(),
                &NSString::from_str(&layout.text),
                Some(&base),
            )
        };
        let mut styles = std::collections::HashMap::new();
        formatted.beginEditing();
        for mark in &layout.marks {
            let span = NSRange::new(mark.span.start, mark.span.len());
            let style = styles.entry(mark.face).or_insert_with(|| {
                let (font, rgb) = match mark.face {
                    Face::Heading(n) => (
                        NSFont::boldSystemFontOfSize(
                            size * match n {
                                1 => 1.8,
                                2 => 1.45,
                                _ => 1.15,
                            },
                        ),
                        0x103a79,
                    ),
                    Face::Strong => (NSFont::boldSystemFontOfSize(size), 0x101827),
                    Face::Emphasis => (face("Georgia-Italic", size), 0x3d5271),
                    Face::Link => (face("AppleSDGothicNeo-Medium", size), 0x075abe),
                    Face::Quote => (face("AppleSDGothicNeo-Medium", size), 0x4c5b7e),
                    Face::Code => (face("Menlo", size * 0.92), 0x884118),
                    Face::Rule => (face("Menlo", size * 0.75), 0xbfc8d9),
                };
                attributes(&font, rgb)
            });
            // SAFETY: markup::render builds UTF-16 spans over exactly this
            // string. Apply in parser order to preserve nested formatting.
            unsafe { formatted.addAttributes_range(style, span) };
        }
        formatted.endEditing();
        self.input.setEditable(false);
        self.input.setRichText(true);
        self.input.setTextContainerInset(NSSize::new(32., 27.));
        // Clearing the previous runs first prevents AppKit from shifting
        // every remaining range on each insertion into a styled document.
        storage.beginEditing();
        storage.deleteCharactersInRange(NSRange::new(0, storage.length()));
        storage.setAttributedString(&formatted);
        storage.endEditing();
        self.input.ivars().history.removeAllActions();
        self.input.scrollPoint(visible);
    }
    pub fn focused(&self) -> bool {
        self.input
            .window()
            .and_then(|win| win.firstResponder())
            .is_some_and(|r| std::ptr::addr_eq(Retained::as_ptr(&r), Retained::as_ptr(&self.input)))
    }
    pub fn value(&self) -> String {
        self.input.string().to_string()
    }
    pub fn revision(&self) -> u64 {
        self.input.ivars().revision.get()
    }
    pub fn selection(&self) -> NSRange {
        self.input.selectedRange()
    }
    pub fn locate(&self, range: NSRange) {
        self.input.setSelectedRange(range);
        self.input.scrollRangeToVisible(range);
    }
    pub fn marked(&self) -> bool {
        // SAFETY: NSTextView implements NSTextInputClient.
        unsafe { msg_send![&*self.input, hasMarkedText] }
    }
    pub fn commit_composition(&self) {
        if self.marked() {
            unsafe {
                let _: () = msg_send![&*self.input, unmarkText];
            }
        }
    }
    pub fn insert(&self, text: &str) {
        let range = self.selection();
        let t = NSString::from_str(text);
        if self.input.isEditable()
            && self
                .input
                .shouldChangeTextInRange_replacementString(range, Some(&t))
        {
            self.input.replaceCharactersInRange_withString(range, &t);
            self.input.didChangeText();
            self.locate(NSRange::new(range.location + t.length(), 0));
        }
    }
    pub fn command(&self, action: Edit) {
        let undo = &self.input.ivars().history;
        // SAFETY: Standard responder actions on our own text view. The
        // sender is optional, no access to the clipboard outside these actions.
        unsafe {
            match action {
                Edit::Undo if undo.canUndo() => undo.undo(),
                Edit::Redo if undo.canRedo() => undo.redo(),
                Edit::Cut if self.input.isEditable() => self.input.cut(None),
                Edit::Copy => self.input.copy(None),
                Edit::Paste if self.input.isEditable() => self.input.pasteAsPlainText(None),
                Edit::All => self.input.selectAll(None),
                Edit::Find => {
                    // NSTextFinderActionShowFindInterface
                    let sender = objc2_app_kit::NSMenuItem::new(self.input.mtm());
                    sender.setTag(1);
                    let _: () = msg_send![&*self.input, performTextFinderAction:&*sender];
                }
                _ => {}
            }
        }
    }
    pub fn print(&self) {
        unsafe {
            self.input.print(None);
        }
    }
}

pub struct Page {
    pub image: std::sync::Arc<gpui::Image>,
    pub ratio: f32,
    pub zoom: i32,
    pub index: usize,
}
pub struct Pdf {
    pub view: NativeView,
    pub proof: Option<Page>,
    control: Retained<PDFView>,
    doc: Retained<PDFDocument>,
}
impl Pdf {
    pub fn new(bytes: &[u8], window: &mut Window, cx: &mut App) -> Result<Self> {
        let mtm = MainThreadMarker::new().context("주 스레드에서 창을 여세요.")?;
        // SAFETY: PDFKit retains the document and its immutable input data.
        // The document has no delegate for external actions or external URLs.
        unsafe {
            let data = NSData::with_bytes(bytes);
            let doc = PDFDocument::initWithData(PDFDocument::alloc(), &data)
                .context("PDF를 읽을 수 없습니다.")?;
            ensure!(
                !doc.isLocked() && doc.pageCount() > 0,
                "잠겨 있거나 빈 PDF입니다."
            );
            let control = PDFView::initWithFrame(PDFView::alloc(mtm), frame());
            control.setDocument(Some(&doc));
            control.setAutoScales(true);
            control.setBackgroundColor(&color(0x808080));
            Ok(Self {
                view: attach(&control, window, cx)?,
                control,
                doc,
                proof: None,
            })
        }
    }
    /// HWP proofing draws just the selected page. Keep the vector document
    /// alive for printing and avoid growing a bitmap cache as pages turn.
    pub fn render_page(&mut self, index: usize) -> Result<()> {
        use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
        use objc2_foundation::NSDictionary;
        // SAFETY: The PDF and page are retained by this main-thread view.
        unsafe {
            if index >= self.doc.pageCount() {
                return Ok(());
            }
            let page = self
                .doc
                .pageAtIndex(index)
                .context("해당 쪽을 찾지 못했습니다.")?;
            let area = page.boundsForBox(self.control.displayBox()).size;
            ensure!(
                area.width > 0. && area.height > 0.,
                "쪽 크기가 올바르지 않습니다."
            );
            let factor = (2130. / area.width.max(area.height)).min(4.);
            let thumb = page.thumbnailOfSize_forBox(
                NSSize::new(area.width * factor, area.height * factor),
                self.control.displayBox(),
            );
            let data = thumb
                .TIFFRepresentation()
                .context("쪽 이미지를 만들 수 없습니다.")?;
            let bitmap =
                NSBitmapImageRep::imageRepWithData(&data).context("쪽을 표시할 수 없습니다.")?;
            let png = bitmap
                .representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &NSDictionary::new(),
                )
                .context("미리 보기를 그릴 수 없습니다.")?
                .to_vec();
            let image = gpui::Image::from_bytes(gpui::ImageFormat::Png, png);
            let zoom = self.proof.as_ref().map_or(100, |p| p.zoom);
            self.proof = Some(Page {
                index,
                ratio: (area.width / area.height) as f32,
                zoom,
                image: std::sync::Arc::new(image),
            });
        }
        Ok(())
    }
    pub fn zoom(&mut self, step: i8) {
        if let Some(p) = &mut self.proof {
            p.zoom = if step == 0 {
                100
            } else {
                (p.zoom + i32::from(step) * 20).clamp(40, 400)
            };
            return;
        }
        unsafe {
            match step {
                1 => self.control.zoomIn(None),
                -1 => self.control.zoomOut(None),
                _ => self.control.setAutoScales(true),
            }
        }
    }
    pub fn turn(&mut self, forward: bool) -> Result<()> {
        if let Some(p) = &self.proof {
            let index = p.index.saturating_add_signed(if forward { 1 } else { -1 });
            if index != p.index {
                self.render_page(index)?;
            }
        } else {
            unsafe {
                if forward {
                    self.control.goToNextPage(None)
                } else {
                    self.control.goToPreviousPage(None)
                }
            }
        }
        Ok(())
    }
    pub fn page(&self) -> (usize, usize) {
        if let Some(p) = &self.proof {
            return (p.index + 1, unsafe { self.doc.pageCount() });
        }
        unsafe {
            (
                self.control
                    .currentPage()
                    .map_or(1, |p| self.doc.indexForPage(&p).saturating_add(1)),
                self.doc.pageCount(),
            )
        }
    }
    pub fn command(&self, op: Edit) {
        // SAFETY: PDFView handles these standard selection actions on the main thread.
        unsafe {
            match op {
                Edit::Copy => self.control.copy(None),
                Edit::All => self.control.selectAll(None),
                _ => {}
            }
        }
    }
    pub fn print(&self) -> Result<()> {
        unsafe {
            ensure!(
                self.doc.allowsPrinting(),
                "이 문서는 인쇄가 허용되지 않습니다."
            );
            let mtm = MainThreadMarker::new().context("주 스레드에서 인쇄하세요.")?;
            let operation = self
                .doc
                .printOperationForPrintInfo_scalingMode_autoRotate(
                    Some(&NSPrintInfo::sharedPrintInfo()),
                    objc2_pdf_kit::PDFPrintScalingMode::PageScaleDownToFit,
                    true,
                    mtm,
                )
                .context("인쇄 대화 상자를 열 수 없습니다.")?;
            operation.runOperation();
        }
        Ok(())
    }
}

#[cfg(feature = "visual-tests")]
impl Text {
    pub fn surface(&self) -> &NSView {
        &self._scroll
    }
}
#[cfg(feature = "visual-tests")]
impl Pdf {
    pub fn surface(&self) -> &NSView {
        &self.control
    }
}
