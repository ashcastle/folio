//! Read-only GPUI print preview. Keep the generated sheets private, including
//! PDFs where printing is permitted but copying or editing is restricted.
use super::*;
use gpui::{RenderImage, img};
use pdfcraft_render::{PRINT_TAG, PageRenderer, RenderRequest};
use std::sync::Arc;

pub(super) fn supports(tool: &str) -> bool {
    matches!(
        tool,
        "word" | "grid" | "deck" | "hwp" | "pdf" | "fig" | "cad" | "design" | "vector"
    )
}
#[cfg(all(target_os = "macos", not(test)))]
fn print_pdf(bytes: &[u8]) -> Result<()> {
    use objc2::AnyThread;
    use objc2_app_kit::NSPrintInfo;
    use objc2_foundation::{MainThreadMarker, NSData};
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};
    let mtm = MainThreadMarker::new().context("인쇄를 시작할 수 없습니다.")?;
    // SAFETY: the main thread owns the system print operation. PDFKit receives
    // an immutable copy of the native engine's output and no view is embedded.
    unsafe {
        let doc = PDFDocument::initWithData(PDFDocument::alloc(), &NSData::with_bytes(bytes))
            .context("인쇄 자료를 확인하세요.")?;
        ensure!(doc.allowsPrinting(), "이 문서는 인쇄가 허용되지 않습니다.");
        let op = doc
            .printOperationForPrintInfo_scalingMode_autoRotate(
                Some(&NSPrintInfo::sharedPrintInfo()),
                PDFPrintScalingMode::PageScaleDownToFit,
                true,
                mtm,
            )
            .context("인쇄 대화 상자를 열 수 없습니다.")?;
        op.runOperation();
    }
    Ok(())
}

impl Portable {
    pub(super) fn print(&mut self, preview: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy || self.print_view.is_some() {
            return;
        }
        let task = if let Some(editor) = self.current() {
            editor.update(cx, |e, cx| e.commit_composition(w, cx));
            let doc = editor.read(cx).buffer.doc.clone();
            cx.background_spawn(async move { crate::studio::print_document(&doc) })
        } else if let Some(pane) = self.pane() {
            if !supports(pane.read(cx).id) || !pane.read(cx).ready || pane.read(cx).failed {
                return;
            }
            pane.update(cx, |p, cx| p.commit(w, cx));
            let (send, recv) = async_channel::bounded(1);
            if pane.read(cx).send.send(Request::Print(send)).is_err() {
                return;
            }
            cx.background_spawn(async move {
                recv.recv()
                    .await
                    .context("인쇄 자료를 준비할 수 없습니다.")?
            })
        } else {
            return;
        };
        self.busy = true;
        self.status = "인쇄 준비 중…".into();
        cx.notify();
        cx.spawn_in(w, async move |desk, cx| {
            let result = task.await;
            #[cfg(all(target_os = "macos", not(test)))]
            if !preview {
                let _ = desk.update_in(cx, |d, w, cx| {
                    let printed = result.and_then(|bytes| print_pdf(&bytes));
                    d.print_done(printed, w, cx);
                });
                return;
            }
            let result = cx
                .background_spawn(async move {
                    result.and_then(|data| render_page(Arc::new(data), None, 0))
                })
                .await;
            let _ = desk.update_in(cx, |d, w, cx| {
                let result = result.map(|sheet| {
                    d.print_view = Some(Preview {
                        sheet,
                        zoom: 100,
                        old_focus: w.focused(cx),
                        #[cfg(any(not(target_os = "macos"), test))]
                        devices: None,
                    });
                    w.focus(&d.focus, cx);
                });
                d.print_done(result, w, cx);
                #[cfg(any(not(target_os = "macos"), test))]
                if !preview && d.print_view.is_some() {
                    d.find_printers(w, cx);
                }
            });
        })
        .detach();
    }

    fn print_done(&mut self, result: Result<()>, w: &mut Window, cx: &mut Context<Self>) {
        self.busy = false;
        self.status.clear();
        if let Err(err) = result {
            self.issue(err, w, cx);
        }
        self.drain_files(w, cx);
        cx.notify();
    }

    pub(super) fn close_preview(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        if let Some(view) = self.print_view.take() {
            w.focus(view.old_focus.as_ref().unwrap_or(&self.focus), cx);
            self.drain_files(w, cx);
            cx.notify();
        }
    }

    fn turn_sheet(&mut self, index: usize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(view) = &self.print_view else { return };
        if self.busy || index == view.sheet.index || index >= view.sheet.sizes.len() {
            return;
        }
        self.busy = true;
        self.status = "인쇄할 쪽을 그리는 중…".into();
        let bytes = view.sheet.pdf.clone();
        let sizes = view.sheet.sizes.clone();
        cx.notify();
        cx.spawn_in(w, async move |desk, cx| {
            let next = cx
                .background_spawn(async move { render_page(bytes, Some(sizes), index) })
                .await;
            let _ = desk.update_in(cx, |d, w, cx| {
                let result = next.map(|sheet| {
                    if let Some(view) = &mut d.print_view {
                        view.sheet = sheet;
                    }
                });
                d.print_done(result, w, cx);
            });
        })
        .detach();
    }

    pub(super) fn preview_key(&mut self, e: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        let m = e.keystroke.modifiers;
        let op = match e.keystroke.key.as_str() {
            "w" if m.control || m.secondary(cx) => Op::Close,
            "escape" => Op::Close,
            "left" | "pageup" => Op::Prev,
            "right" | "pagedown" => Op::Next,
            "home" => Op::First,
            "end" => Op::Last,
            "-" => Op::Smaller,
            "=" | "+" => Op::Larger,
            "0" => Op::Fit,
            // A held shortcut must never submit a print job.
            _ => return,
        };
        self.print_op(op, w, cx)
    }

    fn print_op(&mut self, op: Op, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let Some(view) = &mut self.print_view else {
            return;
        };
        let index = view.sheet.index;
        let count = view.sheet.sizes.len();
        match op {
            Op::Close => self.close_preview(w, cx),
            Op::Next => self.turn_sheet(index + 1, w, cx),
            Op::Prev => self.turn_sheet(index.saturating_sub(1), w, cx),
            Op::First => self.turn_sheet(0, w, cx),
            Op::Last => self.turn_sheet(count - 1, w, cx),
            Op::Larger => view.zoom = (view.zoom + 25).min(300),
            Op::Smaller => view.zoom = view.zoom.saturating_sub(25).max(50),
            Op::Fit => view.zoom = 100,
            #[cfg(all(target_os = "macos", not(test)))]
            Op::Print => {
                let printed = print_pdf(&view.sheet.pdf);
                if let Err(err) = printed {
                    self.issue(err, w, cx);
                }
            }
            #[cfg(any(not(target_os = "macos"), test))]
            Op::Print => self.find_printers(w, cx),
            #[cfg(any(not(target_os = "macos"), test))]
            Op::Job(change) => self.job_change(change, w, cx),
        }
        cx.notify();
    }
}

#[derive(Clone, Copy)]
enum Op {
    Close,
    Next,
    Prev,
    First,
    Last,
    Larger,
    Smaller,
    Fit,
    Print,
    #[cfg(any(not(target_os = "macos"), test))]
    Job(spool::Change),
}

struct Sheet {
    pdf: Arc<Vec<u8>>,
    sizes: Arc<[(f32, f32)]>,
    index: usize,
    pixels: Arc<RenderImage>,
}

// Keep only the displayed raster. Fit unusually large CAD sheets into the
// same bounded buffer as a letter-size page. Do not downsample the print job.
fn render_page(pdf: Arc<Vec<u8>>, sizes: Option<Arc<[(f32, f32)]>>, index: usize) -> Result<Sheet> {
    ensure!(
        pdf.starts_with(b"%PDF-") && pdf.len() <= 256 << 20,
        "인쇄 자료를 확인하세요."
    );
    std::thread::Builder::new()
        .stack_size(16 << 20)
        .spawn(move || {
            let sizes = match sizes {
                Some(sizes) => sizes,
                None => pdfcraft_render::inspect(pdf.clone(), None)?
                    .pages
                    .iter()
                    .map(|p| (p.width, p.height))
                    .collect(),
            };
            let &(w, h) = sizes.get(index).context("인쇄할 쪽이 없습니다.")?;
            ensure!(
                w.is_finite() && h.is_finite() && w > 0. && h > 0.,
                "용지 크기를 확인하세요."
            );
            let mut renderer = PageRenderer::new(pdf.clone(), Default::default());
            let pixels = renderer.render(RenderRequest {
                page: index,
                tag: PRINT_TAG,
                scale: (1850. / w.max(h)).min(3.),
                ..Default::default()
            });
            if let Some(e) = pixels.error {
                anyhow::bail!("인쇄 미리 보기 · {e}");
            }
            ensure!(
                pixels.width > 0 && pixels.height > 0 && pixels.width.max(pixels.height) <= 2048,
                "인쇄 미리 보기 크기를 확인하세요."
            );
            let pixels = engines::render_image(pixels.width, pixels.height, &pixels.rgba);
            Ok(Sheet {
                pdf,
                sizes,
                index,
                pixels,
            })
        })?
        .join()
        .map_err(|_| anyhow!("인쇄 미리 보기를 만들 수 없습니다."))?
}

pub(super) struct Preview {
    sheet: Sheet,
    old_focus: Option<FocusHandle>,
    zoom: u16,
    #[cfg(any(not(target_os = "macos"), test))]
    devices: Option<spool::Devices>,
}
fn control(
    id: &'static str,
    icon: &'static str,
    label: &'static str,
    op: Op,
    cx: &Context<Portable>,
) -> Stateful<Div> {
    let b = div()
        .id(id)
        .debug_selector(move || id.into())
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .gap(px(5.))
        .h(px(30.))
        .px(px(7.))
        .rounded(px(4.))
        .cursor_pointer()
        .tooltip(icons::hint(label))
        .hover(|b| b.bg(rgb(0xd9eaff)))
        .child(icons::app(icon, 17.));
    #[cfg(feature = "visual-tests")]
    let b = super::qa::interactions::target(b, id);
    b.on_click(cx.listener(move |desk, _, w, cx| desk.print_op(op, w, cx)))
}
impl Preview {
    #[cfg(feature = "visual-tests")]
    pub(super) fn position(&self) -> (usize, usize, u16) {
        (self.sheet.index, self.sheet.sizes.len(), self.zoom)
    }

    pub(super) fn render(&self, w: &Window, status: &str, cx: &Context<Portable>) -> Div {
        let width = f32::from(w.viewport_size().width);
        let height = f32::from(w.viewport_size().height);
        let s = &self.sheet;
        let (pw, ph) = s.sizes[s.index];
        let extra = self.device_height();
        let fit = ((width - 58.).max(100.) / pw).min((height - 112. - extra).max(100.) / ph);
        let zoom = fit * self.zoom as f32 / 100.;
        let header = div()
            .flex()
            .items_center()
            .flex_none()
            .gap(px(3.))
            .h(px(48.))
            .px(px(12.))
            .bg(rgb(0xffffff))
            .child(icons::app("print-preview", 22.))
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("인쇄 미리 보기"),
            )
            .child(div().flex_1())
            .child(
                control("print-prev", "prev", "이전 쪽", Op::Prev, cx)
                    .when(s.index == 0, |b| b.opacity(0.36)),
            )
            .child(format!("{} / {}", s.index + 1, s.sizes.len()))
            .child(
                control("print-next", "next", "다음 쪽", Op::Next, cx)
                    .when(s.index + 1 == s.sizes.len(), |b| b.opacity(0.36)),
            )
            .child(control("print-smaller", "minus", "축소", Op::Smaller, cx))
            .child(
                control("print-fit", "fit", "쪽 맞춤", Op::Fit, cx)
                    .child(format!("{}%", self.zoom)),
            )
            .child(control("print-larger", "plus", "확대", Op::Larger, cx))
            .child(div().flex_1())
            .child(
                control("print-start", "print", "인쇄…", Op::Print, cx)
                    .bg(rgb(0xd8eaff))
                    .child("인쇄…"),
            )
            .child(control("print-close", "close", "미리 보기 닫기", Op::Close, cx).child("닫기"));
        let root = div().flex().flex_col().size_full().child(header);
        #[cfg(any(not(target_os = "macos"), test))]
        let root = root.children(self.devices.as_ref().map(|d| d.render(cx)));
        root.child(
            div()
                .id("print-paper")
                .flex_1()
                .min_h_0()
                .min_w_0()
                .overflow_scroll()
                .bg(rgb(0xdfe8f2))
                .child(
                    div()
                        .flex()
                        .justify_center()
                        .items_center()
                        .min_w_full()
                        .min_h_full()
                        .w(px(pw * zoom + 32.))
                        .h(px(ph * zoom + 32.))
                        .child(
                            div()
                                .bg(rgb(0xffffff))
                                .shadow_md()
                                .flex_none()
                                .w(px(pw * zoom))
                                .h(px(ph * zoom))
                                .child(img(s.pixels.clone()).size_full()),
                        ),
                ),
        )
        .child(
            div()
                .h(px(32.))
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .child(format!(
                    "{:.1} × {:.1} mm  ·  {}  ·  {}",
                    pw * 25.4 / 72.,
                    ph * 25.4 / 72.,
                    if pw > ph { "가로" } else { "세로" },
                    if status.is_empty() {
                        "미리 보기 전용"
                    } else {
                        status
                    }
                )),
        )
    }
    fn device_height(&self) -> f32 {
        #[cfg(any(not(target_os = "macos"), test))]
        if self.devices.is_some() {
            return 84.;
        }
        0.
    }
}

#[cfg(any(not(target_os = "macos"), test))]
mod spool;
