//! Feature-gated exercise of the real macOS platform, without taking focus.
//! All sample files and captures live in a new disposable directory.
use crate::{
    actions::Op,
    desk::Desk,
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
fn draw(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    // An occluded window has no display link. Deliver the same display
    // callback that Core Animation would send to GPUI while it is visible.
    let surface =
        AnyWindowHandle::from(handle).update(cx, |_, w, cx| -> Result<Retained<NSView>> {
            w.draw(cx).clear(cx);
            let RawWindowHandle::AppKit(mac) = HasWindowHandle::window_handle(w)
                .map_err(|e| anyhow::anyhow!("{e}"))?
                .as_raw()
            else {
                anyhow::bail!("AppKit required")
            };
            // SAFETY: GPUI's macOS handle points at its live NSView on this thread.
            unsafe { Retained::retain(mac.ns_view.as_ptr().cast()).context("NSView") }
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
        if handle.read_with(cx, |d, _| !d.busy && d.current().is_some())? {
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
        let tab = d.current().context("no active tab")?;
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

async fn exercise(handle: Handle, out: &Path, cx: &mut AsyncApp) -> Result<()> {
    fs::create_dir(out)?;
    pause(cx, 250).await;
    settled(handle, cx).await?;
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
    key(handle, cx, "cmd-s")?;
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
