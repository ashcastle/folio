//! Feature-gated exercise of the real macOS platform, without taking focus.
//! All sample files and captures live in a new disposable directory.
use crate::{
    actions::Op,
    desk::{Desk, Surface},
    document::{Document, Kind},
};
use anyhow::{Context as _, Result, ensure};
use gpui::{
    AnyWindowHandle, App, AsyncApp, Keystroke, MouseButton, MouseDownEvent, MouseUpEvent,
    PlatformInput, WindowHandle, point, px, size,
};
use image::{RgbaImage, imageops};
use objc2::{msg_send, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSBitmapImageFileType, NSView};
use objc2_foundation::NSDictionary;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
type Handle = WindowHandle<Desk>;

async fn pause(cx: &AsyncApp, ms: u64) {
    cx.background_executor()
        .timer(Duration::from_millis(ms))
        .await;
}
fn native_view(window: &gpui::Window) -> Result<Retained<NSView>> {
    let RawWindowHandle::AppKit(mac) = HasWindowHandle::window_handle(window)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .as_raw()
    else {
        anyhow::bail!("AppKit required")
    };
    // SAFETY: GPUI's macOS handle points at its live NSView on this thread.
    unsafe { Retained::retain(mac.ns_view.as_ptr().cast()).context("NSView") }
}
fn draw(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    // An occluded window has no display link. Deliver the same display
    // callback that Core Animation would send to GPUI while it is visible.
    let surface =
        AnyWindowHandle::from(handle).update(cx, |_, w, cx| -> Result<Retained<NSView>> {
            w.draw(cx).clear(cx);
            native_view(w)
        })??;
    // SAFETY: GPUI's view implements CALayerDelegate. Run outside the GPUI
    // update borrow because this callback needs to update the app itself.
    unsafe {
        let layer: Retained<AnyObject> = msg_send![&*surface, layer];
        let _: () = msg_send![&*surface,displayLayer:&*layer];
    }
    Ok(())
}
async fn settled(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
        w.simulate_next_frame(cx);
    })?;
    for _ in 0..300 {
        draw(handle, cx)?;
        pause(cx, 80).await;
        if handle.read_with(cx, |d, _| !d.busy)? {
            draw(handle, cx)?;
            pause(cx, 80).await;
            draw(handle, cx)?;
            return Ok(());
        }
    }
    anyhow::bail!("timeout while loading document")
}
// GPUI renders the Metal layer and AppKit renders text and PDFKit below it.
// Collect their actual offscreen output using the native view's window rect.
fn layer(view: &NSView, frame: &mut RgbaImage, scale: f64, tiled: bool) -> Result<()> {
    let Some(ns) = view.window() else {
        return Ok(());
    };
    if view.isHiddenOrHasHiddenAncestor() {
        return Ok(());
    }
    view.layoutSubtreeIfNeeded();
    let root = ns.contentView().context("missing content view")?;
    let bounds = view.bounds();
    let rect = view.convertRect_toView(bounds, Some(&root));
    let x = (rect.origin.x * scale).round() as i64;
    let top = if root.isFlipped() {
        rect.origin.y
    } else {
        root.bounds().size.height - rect.origin.y - rect.size.height
    };
    let y = (top * scale).round() as i64;
    let width = (rect.size.width * scale).round() as u32;
    let height = (rect.size.height * scale).round() as u32;
    if width == 0 || height == 0 {
        return Ok(());
    }
    let rep = view
        .bitmapImageRepForCachingDisplayInRect(bounds)
        .context("missing bitmap")?;
    view.cacheDisplayInRect_toBitmapImageRep(bounds, &rep);
    if tiled && let Some(root) = view.layer() {
        let graphics = objc2_app_kit::NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)
            .context("graphics")?;
        root.displayIfNeeded();
        root.renderInContext(&graphics.CGContext());
    }
    // SAFETY: capture an immutable representation of the view we own.
    let data = unsafe {
        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .context("bitmap encode")?;
    let img =
        image::load_from_memory_with_format(&data.to_vec(), image::ImageFormat::Png)?.into_rgba8();
    let img = if img.dimensions() == (width, height) {
        img
    } else {
        imageops::resize(&img, width, height, imageops::FilterType::Triangle)
    };
    eprintln!("layer {x} {y} {width} {height}");
    imageops::overlay(frame, &img, x, y);
    Ok(())
}
fn capture(handle: Handle, cx: &mut AsyncApp, out: &Path, stem: &str) -> Result<()> {
    let path = out.join(format!("{stem}.png"));
    draw(handle, cx)?;
    handle.update(cx, |d, w, _| -> Result<()> {
        let raw = w.render_to_image()?;
        let mut frame = raw.clone();
        let scale = frame.width() as f64 / f64::from(f32::from(w.viewport_size().width));
        if let Some(tab) = d.current() {
            if let Some(pdf) = &tab.pdf {
                if pdf.proof.is_none() {
                    layer(pdf.surface(), &mut frame, scale, true)?;
                }
            } else {
                if let Some(editor) = &tab.editor {
                    layer(editor.surface(), &mut frame, scale, false)?;
                }
                if let Some(preview) = &tab.preview {
                    layer(preview.surface(), &mut frame, scale, false)?;
                }
            }
        }
        if d.menu.is_some() {
            imageops::overlay(&mut frame, &raw, 0, 0);
        }
        frame.save(&path)?;
        eprintln!(
            "saved {stem} active={} count={} size={:?}",
            d.active,
            d.tabs.len(),
            frame.dimensions()
        );
        Ok(())
    })?
}
fn click(handle: Handle, cx: &mut AsyncApp, x: f32, y: f32) -> Result<()> {
    let position = point(px(x), px(y));
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
        w.dispatch_event(
            PlatformInput::MouseDown(MouseDownEvent {
                button: MouseButton::Left,
                position,
                modifiers: Default::default(),
                click_count: 1,
                first_mouse: false,
            }),
            cx,
        );
        w.dispatch_event(
            PlatformInput::MouseUp(MouseUpEvent {
                button: MouseButton::Left,
                position,
                modifiers: Default::default(),
                click_count: 1,
            }),
            cx,
        );
    })
}
fn key(handle: Handle, cx: &mut AsyncApp, name: &'static str) -> Result<()> {
    let key = Keystroke::parse(name)?;
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
        let handled = w.dispatch_keystroke(key, cx);
        eprintln!("key {name} handled {handled}");
    })
}

async fn check_panel(handle: Handle, cx: &mut AsyncApp, panel: &str, out: &Path) -> Result<()> {
    // WebKit suspends animation frames in fully occluded windows. Drawing a
    // GPUI test frame alone cannot advance an editor running in another process.
    // Order this test window without making it the key window.
    AnyWindowHandle::from(handle).update(cx, |_, window, _| -> Result<()> {
        native_view(window)?
            .window()
            .context("missing test window")?
            .orderFrontRegardless();
        Ok(())
    })??;
    let (id, test) = match panel {
        "cad" | "photo" | "texture" | "solid" | "light" | "vector" | "material" | "fig"
        | "design" | "film" | "ani" | "effect" | "sound" | "word" | "grid" | "deck" | "pdf" => (
            panel,
            "!!document.querySelector('#studio[open] iframe') && document.querySelector('#studio-progress')?.hidden === true && document.querySelector('#studio-save')?.disabled === false",
        ),
        "editor" => ("editor", "typeof window.folioCommand === 'function'"),
        "templates" => ("templates", "!!document.querySelector('dialog[open]')"),
        "file" => (
            "editor",
            "document.title.includes('파일 전달') || document.body.innerText.includes('파일 전달.md')",
        ),
        "sheet" => (
            "editor",
            r#"(() => {
                const frame=document.querySelector('iframe.spreadsheet-editor-frame');
                const sheet=frame?.contentWindow?.officerSheets;
                if (!sheet || !sheet.context().sheetCount || !frame.contentDocument.documentElement.dataset.loadMs) return false;
                if (!window.sheetPrintStarted) {
                    window.sheetPrintStarted=true;
                    sheet.printHtml().then(html => {
                        window.sheetPrinted=html.includes('도면 검토 2026');
                    }).catch(error => {document.documentElement.dataset.problem=String(error)});
                    const data=frame.contentDocument.documentElement.dataset;
                    const perf=frame.contentWindow.performance;
                    const nav=perf.getEntriesByType('navigation')[0];
                    return JSON.stringify({
                        editorMs: Math.round(nav?.domContentLoadedEventEnd ?? 0),
                        readyMs: data.readyMs,
                        importMs: data.importMs,
                        loadMs: data.loadMs,
                        phases: JSON.parse(data.loadPhases ?? '{}')
                    });
                }
                return window.sheetPrinted === true;
            })()"#,
        ),
        _ => anyhow::bail!("Unsupported test panel"),
    };
    let start = std::time::Instant::now();
    if panel == "sheet" {
        let file = out.join("시트 전달.xlsx");
        let mut doc = Document::blank(Kind::Sheet, 1)?;
        let at = doc
            .fields
            .iter()
            .position(|field| !field.read_only)
            .context("No editable cell")?;
        doc.update(at, "도면 검토 2026".into());
        doc.save(&file)?;
        handle.update(cx, |d, w, cx| d.tool(id, Some(&file), w, cx))??;
    } else if panel == "file" {
        let file = out.join("파일 전달.md");
        fs::write(&file, "# GPUI 문서 전달 확인\n")?;
        handle.update(cx, |d, w, cx| d.tool(id, Some(&file), w, cx))??;
    } else {
        // Exercise the same panel a failed native launch would open, even
        // when the separately tested modeler is present in the build.
        handle.update(cx, |d, w, cx| d.panel(id, None, w, cx))??;
    }
    for i in 0..600 {
        draw(handle, cx)?;
        let ready=handle.read_with(cx,|d,_|{
            let Some(ws)=&d.workspace else{return false};
            if ws.probe_succeeded(){return true;}
            if i%40==10 {ws.probe("({problem:document.documentElement.dataset.problem,body:document.body.innerText.slice(0,350),progress:document.querySelector('#studio-progress')?.innerText,secure:isSecureContext,hidden:document.hidden,command:typeof window.folioCommand})");}
            else{ws.probe(test);}
            false
        })?;
        if ready {
            break;
        }
        ensure!(i < 599, "{panel} was not ready");
        pause(cx, 150).await;
    }
    eprintln!("GPUI panel {panel} ready after {:?}", start.elapsed());
    if panel == "templates" {
        handle.read_with(cx, |d, _| {
            d.workspace
                .as_ref()
                .unwrap()
                .probe("document.querySelector('dialog[open]')?.close()")
        })?;
        pause(cx, 200).await;
    }
    handle.update(cx, |d, w, cx| d.run(Op::DropWorkspace, w, cx))?;
    for _ in 0..50 {
        draw(handle, cx)?;
        if handle.read_with(cx, |d, _| {
            d.surface == Surface::Home && d.workspace.is_none()
        })? {
            return Ok(());
        }
        pause(cx, 100).await;
    }
    anyhow::bail!("GPUI panel did not close")
}

async fn check_word_import(handle: Handle, out: &Path, cx: &mut AsyncApp) -> Result<()> {
    let input = out.join("가져오기.rtf");
    let output = input.with_extension("docx");
    let bytes = br"{\rtf1\ansi Folio \u-10916?\u-20992?}";
    fs::write(&input, bytes)?;
    let input = input.canonicalize()?;
    let count = handle.read_with(cx, |d, _| d.tabs.len())?;
    handle.update(cx, |d, w, cx| d.load(vec![input.clone()], w, cx))?;
    settled(handle, cx).await?;
    handle.update(cx, |d, w, _| -> Result<()> {
        let tab = d.current().context("No imported tab")?;
        let info = tab.doc.import.as_ref().context("Missing source path")?;
        ensure!(
            d.tabs.len() == count + 1
                && tab.doc.kind == Kind::Word
                && tab.doc.path.is_none()
                && tab.doc.dirty()
                && info.source == input
                && !output.exists(),
            "RTF must open as a new, unsaved DOCX"
        );
        ensure!(!info.warnings.is_empty(), "Missing conversion warning");
        let window = native_view(w)?.window().context("No AppKit window")?;
        let sheet = window.attachedSheet().context("Missing warning alert")?;
        window.endSheet_returnCode(&sheet, 1000);
        Ok(())
    })??;
    settled(handle, cx).await?;
    capture(handle, cx, out, "import-word")?;
    handle.update(cx, |d, _, _| -> Result<()> {
        let editor = d
            .current()
            .and_then(|t| t.editor.as_ref())
            .context("No editor")?;
        ensure!(editor.value().contains("Folio 한글"), "RTF text");
        editor.insert("검토 완료 ");
        d.qa_accept_save_as = true;
        Ok(())
    })??;
    key(handle, cx, "cmd-s")?;
    settled(handle, cx).await?;
    let saved = Document::open(&output)?;
    ensure!(
        fs::read(input)? == bytes
            && saved.fields[0].value.contains("검토 완료")
            && saved.fields[0].value.contains("Folio 한글")
            && handle.read_with(cx, |d, _| d.current().is_some_and(|tab| {
                tab.doc.path == saved.path && !tab.doc.dirty() && tab.doc.import.is_none()
            }))?,
        "Save As must preserve the RTF and clear the import state"
    );
    key(handle, cx, "cmd-w")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.tabs.len())? == count,
        "close saved DOCX"
    );
    Ok(())
}

async fn check_recovery(handle: Handle, out: &Path, phase: &str, cx: &mut AsyncApp) -> Result<()> {
    ensure!(
        crate::recovery::enabled(),
        "Use an isolated recovery test profile"
    );
    const SAMPLE: &str = "# 강제 종료 뒤 복구\n\n수정한 한글 문단입니다.";
    if phase == "write" {
        key(handle, cx, "cmd-t")?;
        settled(handle, cx).await?;
        handle.update(cx, |d, _, _| {
            d.current().unwrap().editor.as_ref().unwrap().insert(SAMPLE)
        })?;
        // The parent kills this process once a complete checkpoint exists.
        pause(cx, 60000).await;
        anyhow::bail!("Recovery watchdog did not terminate the writer");
    }
    ensure!(phase == "read", "Unknown recovery phase");
    for _ in 0..100 {
        if handle.read_with(cx, |d, _| !d.history.drafts.is_empty())? {
            break;
        }
        pause(cx, 50).await;
    }
    ensure!(
        handle.read_with(cx, |d, _| d.history.drafts.len() == 1)?,
        "Missing draft"
    );
    capture(handle, cx, out, "recovery-home")?;
    handle.update(cx, |d, w, cx| {
        d.home_action(crate::home::Action::Recover(0), w, cx)
    })?;
    pause(cx, 300).await;
    handle.update(cx, |_, w, _| -> Result<()> {
        let window = native_view(w)?.window().context("No AppKit window")?;
        let sheet = window.attachedSheet().context("Missing recovery alert")?;
        // GPUI tags its NSAlert buttons with their zero-based action index.
        window.endSheet_returnCode(&sheet, 0);
        Ok(())
    })??;
    settled(handle, cx).await?;
    handle.update(cx, |d, _, _| -> Result<()> {
        let tab = d
            .current()
            .with_context(|| format!("No restored tab. {}", d.status))?;
        ensure!(
            tab.doc.path.is_none() && tab.doc.dirty() && d.history.drafts.is_empty(),
            "Restored tab must be unsaved"
        );
        ensure!(
            tab.editor.as_ref().is_some_and(|e| e.value() == SAMPLE),
            "Recovered text"
        );
        d.qa_accept_save_as = true;
        Ok(())
    })??;
    capture(handle, cx, out, "recovered")?;
    key(handle, cx, "cmd-s")?;
    settled(handle, cx).await?;
    let path = handle
        .read_with(cx, |d, _| d.current()?.doc.path.clone())?
        .context("No saved recovery copy")?;
    ensure!(
        fs::read_to_string(path)? == SAMPLE
            && handle.read_with(cx, |d, _| d.current().is_some_and(|t| !t.doc.dirty()))?,
        "Save recovered copy"
    );
    Ok(())
}

async fn check_markdown(handle: Handle, out: &Path, rows: usize, cx: &mut AsyncApp) -> Result<()> {
    use objc2_foundation::NSRange;
    use std::{fmt::Write, time::Instant};

    ensure!((1..=32_768).contains(&rows), "Invalid Markdown row count");
    let mut source = String::new();
    for row in 1..=rows {
        writeln!(
            source,
            "## 검토 {row} 🚲\n\n**견적** {row}번 *품목*의 `규격`과 [도면](./drawing) 확인.\n"
        )?;
    }
    let path = out.join("대용량 견적서.md");
    fs::write(&path, &source)?;
    let input = path.canonicalize()?;
    let start = Instant::now();
    handle.update(cx, |desk, w, cx| desk.load(vec![input], w, cx))?;
    settled(handle, cx).await?;
    let opened = start.elapsed();
    eprintln!("Markdown {rows} rows opened in {opened:?}");
    let edit = Instant::now();
    handle.update(cx, |desk, _, _| -> Result<()> {
        let tab = desk.current().context("No Markdown tab")?;
        ensure!(tab.lines.len() == rows, "Incomplete Markdown outline");
        let editor = tab.editor.as_ref().context("No text view")?;
        let end = source.encode_utf16().count();
        editor.locate(NSRange::new(end, 0));
        eprintln!("End of source selected in {:?}", edit.elapsed());
        editor.insert("승인 완료");
        eprintln!("Edit applied in {:?}", edit.elapsed());
        Ok(())
    })??;
    source.push_str("승인 완료");
    key(handle, cx, "cmd-s")?;
    settled(handle, cx).await?;
    let saved = edit.elapsed();
    eprintln!("Markdown edit and save in {saved:?}");
    ensure!(
        fs::read(&path)? == source.as_bytes(),
        "Markdown save mismatch"
    );
    let expected = crate::markup::render(&source);
    handle.read_with(cx, |desk, _| -> Result<()> {
        let tab = desk.current().context("No saved tab")?;
        let preview = tab.preview.as_ref().context("No Markdown preview")?;
        ensure!(
            preview.value() == expected.text,
            "Stale or truncated preview"
        );
        ensure!(!tab.doc.dirty(), "Dirty after verified save");
        Ok(())
    })??;
    capture(handle, cx, out, "markdown")?;
    // No explicit save or focus change should be required to update a
    // deferred preview. The file must keep its previously saved contents.
    handle.update(cx, |desk, _, _| -> Result<()> {
        let tab = desk.current().context("No Markdown tab")?;
        let editor = tab.editor.as_ref().context("No saved editor")?;
        editor.locate(NSRange::new(source.encode_utf16().count(), 0));
        editor.insert(" **추가 검토**");
        Ok(())
    })??;
    for _ in 0..40 {
        pause(cx, 75).await;
        if handle.read_with(cx, |desk, _| {
            desk.current().is_some_and(|tab| {
                tab.doc.dirty()
                    && tab
                        .preview
                        .as_ref()
                        .is_some_and(|view| view.value().contains("승인 완료 추가 검토"))
            })
        })? {
            ensure!(fs::read(&path)? == source.as_bytes(), "Unexpected write");
            return Ok(());
        }
    }
    anyhow::bail!("Preview did not refresh after typing stopped")
}

// Exercise the same hit target and window lifetime as opening a blank design
// from Home. Leave closing the child to the tester after the viewport draws.
async fn check_model_clicks(handle: Handle, cx: &mut AsyncApp, count: usize) -> Result<()> {
    ensure!(count > 0, "Expected a positive launch count");
    ensure!(
        crate::tools::solid_helper().is_file(),
        "Missing native modeler"
    );
    for i in 1..=count {
        settled(handle, cx).await?;
        eprintln!("GPUI home click {i}");
        click(handle, cx, 286., 353.)?;
        ensure!(
            handle.read_with(cx, |d, _| d.status == crate::tools::MODEL_STATUS)?,
            "3D tool did not start"
        );
        let start = std::time::Instant::now();
        while handle.read_with(cx, |d, _| d.status == crate::tools::MODEL_STATUS)? {
            ensure!(
                start.elapsed() < Duration::from_secs(120),
                "Close the 3D window"
            );
            pause(cx, 50).await;
        }
        ensure!(
            handle.read_with(cx, |d, _| d.surface == Surface::Home && d.status.is_empty())?,
            "Expected to return to Home"
        );
        eprintln!("GPUI model closed {i}");
        pause(cx, 400).await;
    }
    Ok(())
}

async fn exercise(handle: Handle, out: &Path, cx: &mut AsyncApp) -> Result<()> {
    fs::create_dir(out)?;
    pause(cx, 250).await;
    settled(handle, cx).await?;
    if let Ok(phase) = std::env::var("FOLIO_CHECK_RECOVERY") {
        return check_recovery(handle, out, &phase, cx).await;
    }
    if let Ok(rows) = std::env::var("FOLIO_CHECK_MARKDOWN_ROWS") {
        return check_markdown(handle, out, rows.parse()?, cx).await;
    }
    if handle.read_with(cx, |d, _| d.surface == Surface::Home)? {
        capture(handle, cx, out, "home")?;
        if let Ok(count) = std::env::var("FOLIO_CHECK_MODEL_CLICKS") {
            return check_model_clicks(handle, cx, count.parse()?).await;
        }
        if let Ok(panels) = std::env::var("FOLIO_CHECK_PANEL") {
            for panel in panels.split(',') {
                check_panel(handle, cx, panel.trim(), out).await?;
            }
        }
        if std::env::var_os("FOLIO_CHECK_OFFICE").is_some() {
            for kind in [Kind::Word, Kind::Sheet, Kind::Slides, Kind::Hwpx, Kind::Hwp] {
                let mut doc = Document::blank(kind, 1)?;
                let at = doc
                    .fields
                    .iter()
                    .position(|field| !field.read_only)
                    .context("No editable field")?;
                let sample = "도면 검토 2026";
                doc.update(at, sample.into());
                let path = out.join(format!("검토.{}", kind.ext()));
                doc.save(&path)?;
                let reopened = Document::open(&path)?;
                ensure!(
                    &*reopened.fields[at].value == sample,
                    "Reopening {}",
                    kind.ext()
                );
                handle.update(cx, |d, w, cx| d.add(reopened, w, cx))??;
                settled(handle, cx).await?;
            }
            check_word_import(handle, out, cx).await?;
        }
        handle.update(cx, |d, w, cx| {
            d.home_action(crate::home::Action::New(Kind::Markdown), w, cx)
        })?;
        settled(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |d, _| d.current().is_some())?,
            "new Markdown from launcher"
        );
    }
    capture(handle, cx, out, "initial")?;
    let n = handle.read_with(cx, |d, _| d.tabs.len())?;
    key(handle, cx, "cmd-t")?;
    settled(handle, cx).await?;
    ensure!(handle.read_with(cx, |d, _| d.tabs.len())? == n + 1, "cmd-t");
    handle.update(cx,|d,_,_|{
        d.current().unwrap().editor.as_ref().unwrap().insert("# 주간 업무 계획\n\n## 이번 주 목표\n\n매출 자료를 **금요일**까지 정리합니다.\n\n- 견적서 검토\n- 전시 부스 준비\n- 협력사 일정 확인\n\n## 다음 회의\n\n12월 28일 월요일, 오후 두 시\n");
    })?;
    pause(cx, 290).await;
    settled(handle, cx).await?;
    capture(handle, cx, out, "markdown")?;
    handle.update(cx, |d, _, _| -> Result<()> {
        let tab = d.current().unwrap();
        ensure!(
            tab.doc.dirty() && tab.lines.len() == 3,
            "Korean revision and outline"
        );
        let file = out.join("일정.md");
        tab.doc.save(&file)?;
        ensure!(
            Document::open(&file)?.fields[0].value == tab.doc.fields[0].value,
            "round trip"
        );
        Ok(())
    })??;
    click(handle, cx, 29., 39.)?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.menu == Some(0))?,
        "open file menu"
    );
    capture(handle, cx, out, "menu")?;
    click(handle, cx, 29., 39.)?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.menu.is_none())?,
        "toggle file menu"
    );
    key(handle, cx, "f10")?;
    settled(handle, cx).await?;
    key(handle, cx, "down")?;
    ensure!(
        handle.read_with(cx, |d, _| d.menu_row == Some(0) && d.menu == Some(0))?,
        "first item"
    );
    key(handle, cx, "right")?;
    key(handle, cx, "down")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.menu == Some(1) && d.menu_row == Some(0))?,
        "keyboard edit menu"
    );
    capture(handle, cx, out, "edit-menu")?;
    key(handle, cx, "escape")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.menu.is_none())?,
        "dismiss menu"
    );
    key(handle, cx, "ctrl-shift-tab")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.active == n - 1)?,
        "previous tab"
    );
    for i in 0..n {
        handle.update(cx, |d, w, cx| d.run(Op::Tab(i), w, cx))?;
        settled(handle, cx).await?;
        let kind = handle.read_with(cx, |d, _| d.current().unwrap().doc.kind)?;
        capture(handle, cx, out, &format!("{i}-{}", kind.ext()))?;
        if matches!(kind, Kind::Hwp | Kind::Hwpx) {
            key(handle, cx, "cmd-shift-v")?;
            settled(handle, cx).await?;
            ensure!(
                handle.read_with(cx, |d, _| d.current().unwrap().pdf.is_some())?,
                "HWP preview"
            );
            pause(cx, 220).await;
            capture(handle, cx, out, &format!("{i}-preview"))?;
            key(handle, cx, "cmd-=")?;
            settled(handle, cx).await?;
            ensure!(
                handle.read_with(cx, |d, _| d
                    .current()
                    .unwrap()
                    .pdf
                    .as_ref()
                    .unwrap()
                    .proof
                    .as_ref()
                    .unwrap()
                    .zoom
                    == 120)?,
                "scale proof"
            );
            key(handle, cx, "escape")?;
            settled(handle, cx).await?;
            ensure!(
                handle.read_with(cx, |d, _| d.current().unwrap().pdf.is_none())?,
                "leave proof"
            );
        }
    }
    handle.update(cx, |d, w, cx| {
        d.run(Op::Tab(n), w, cx);
        w.resize(size(px(668.), px(476.)));
    })?;
    settled(handle, cx).await?;
    capture(handle, cx, out, "compact")?;
    ensure!(
        handle.read_with(cx, |d, _| {
            let clip = d.tab_scroll.bounds();
            let shift = d.tab_scroll.offset().x;
            d.tab_scroll.bounds_for_item(d.active).is_some_and(|r| {
                r.left() + shift >= clip.left() - px(1.)
                    && r.right() + shift <= clip.right() + px(1.)
            })
        })?,
        "Compact mode must reveal the active tab"
    );
    key(handle, cx, "cmd-n")?;
    settled(handle, cx).await?;
    ensure!(handle.read_with(cx, |d, _| d.tabs.len())? == n + 2, "cmd-n");
    key(handle, cx, "cmd-w")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.tabs.len() == n + 1
            && d.active == n
            && d.current().unwrap().doc.dirty())?,
        "cmd-w or preserved edited text"
    );
    let clean = Document::open(&out.join("일정.md"))?;
    handle.update(cx, |d, w, cx| {
        d.tabs[n].doc = clean;
        d.tabs[n].editor.as_ref().unwrap().insert("12월 결산\n");
        cx.notify();
        w.refresh();
    })?;
    let before = handle.read_with(cx, |d, _| d.tabs.len())?;
    key(handle, cx, "cmd-s")?;
    key(handle, cx, "cmd-t")?;
    settled(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.tabs.len() == before + 1)?,
        "new tab immediately after save"
    );
    key(handle, cx, "cmd-w")?;
    settled(handle, cx).await?;
    ensure!(
        Document::open(&out.join("일정.md"))?.fields[0]
            .value
            .contains("12월 결산"),
        "keyboard save"
    );
    ensure!(
        handle.read_with(cx, |d, _| d.tabs.iter().all(|t| !t.doc.dirty()))?,
        "all changes saved"
    );
    key(handle, cx, "cmd-q")?;
    pause(cx, 220).await;
    ensure!(
        handle.read_with(cx, |_, _| ()).is_err(),
        "quit closed the window"
    );
    Ok(())
}
pub fn check(handle: Handle, out: PathBuf, cx: &mut App) {
    cx.spawn(async move |cx| {
        match exercise(handle, &out, cx).await {
            Ok(()) => eprintln!("Folio native check OK"),
            Err(e) => {
                eprintln!("Folio native check FAILED {e:?}");
                std::process::exit(1);
            }
        }
        cx.update(|cx| cx.quit());
    })
    .detach();
}
