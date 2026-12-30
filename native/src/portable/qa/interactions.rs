//! Route keystrokes and a simulated Finder/Explorer drop through GPUI's real
//! dispatch tree, without focusing the test window or touching the clipboard.
use super::*;
use gpui::{ExternalPaths, FileDropEvent, InputEvent, Keystroke, point};

fn shortcut(handle: Handle, cx: &mut AsyncApp, key: &'static str) -> Result<()> {
    draw(handle, cx)?;
    let mut stroke = Keystroke::parse(key)?;
    if cfg!(target_os = "macos") && stroke.modifiers.control && stroke.key != "tab" {
        stroke.modifiers.control = false;
        stroke.modifiers.platform = true;
    }
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
        w.dispatch_keystroke(stroke, cx);
    })
}

fn dirty(handle: Handle, cx: &mut AsyncApp, id: &str) -> Result<bool> {
    handle.read_with(cx, |desk, cx| -> Result<bool> {
        let pane = desk.pane().context("작업 탭이 없습니다.")?.read(cx);
        ensure!(pane.id == id, "다른 작업 탭으로 전환되었습니다.");
        Ok(pane.dirty)
    })?
}

/// Use an uncached, multi-second project. The first rendered model must be
/// view-only, and closing the tab must not wait for the final evaluation.
pub(super) async fn loading(
    handle: Handle,
    out: &Path,
    cx: &mut AsyncApp,
    path: &Path,
) -> Result<()> {
    use crate::storage::Fingerprint;

    let previous = handle.read_with(cx, |d, _| (d.active, d.tabs.len()))?;
    let digest = Fingerprint::read(path)?;
    let started = Instant::now();
    handle.update(cx, |d, w, cx| {
        d.mount("solid", Source::File(path.into()), false, w, cx)
    })??;
    let mut first_update = None;
    loop {
        draw(handle, cx)?;
        let visible = handle.read_with(cx, |d, cx| -> Result<bool> {
            let pane = d.pane().context("3D 설계 탭이 없습니다.")?.read(cx);
            ensure!(!pane.failed, "{} {:?}", pane.summary, pane.error);
            ensure!(
                !pane.ready && !pane.dirty,
                "설계 이력 계산 중 미리보기 누락"
            );
            if pane.summary.contains("설계 이력 계산 중") {
                ensure!(
                    pane.progress.is_some_and(|p| (0.0..=1.0).contains(&p))
                        && pane.can_cancel_open(),
                    "설계 이력 진행률 또는 열기 취소 누락"
                );
                first_update.get_or_insert_with(|| started.elapsed());
            }
            Ok(pane.frame.is_some() && first_update.is_some())
        })??;
        if visible {
            break;
        }
        ensure!(started.elapsed() < Duration::from_secs(45), "미리보기 지연");
        cx.background_executor()
            .timer(Duration::from_millis(25))
            .await;
    }
    let first_preview = started.elapsed();
    let frame = AnyWindowHandle::from(handle).update(cx, |_, w, _| w.render_to_image())??;
    let target = out.join("partial.png");
    cx.background_spawn(async move { frame.save(target) })
        .await?;
    shortcut(handle, cx, "ctrl-tab")?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, _| d.active == Some(0))?,
        "계산 중 문서 전환 실패"
    );
    shortcut(handle, cx, "ctrl-shift-tab")?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, cx| d.pane().is_some_and(|p| !p.read(cx).ready))?,
        "계산 중 탭으로 복귀 실패"
    );
    let closing = Instant::now();
    // Exercise the visible Cancel button through GPUI hit testing. The
    // keyboard Close path is exercised below on edited and unedited tabs.
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
        let position = point(w.viewport_size().width - px(42.), px(56.));
        let button = gpui::MouseButton::Left;
        w.dispatch_event(
            gpui::MouseDownEvent {
                position,
                button,
                modifiers: Default::default(),
                click_count: 1,
                first_mouse: false,
            }
            .to_platform_input(),
            cx,
        );
        w.draw(cx).clear(cx);
        w.dispatch_event(
            gpui::MouseUpEvent {
                position,
                button,
                modifiers: Default::default(),
                click_count: 1,
            }
            .to_platform_input(),
            cx,
        );
    })?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, _| !d.busy && (d.active, d.tabs.len()) == previous)?,
        "계산 중 탭 닫기 실패"
    );
    let elapsed = closing.elapsed();
    // Escape also works before the first preview or progress event.
    handle.update(cx, |d, w, cx| {
        d.mount("solid", Source::File(path.into()), false, w, cx)
    })??;
    shortcut(handle, cx, "escape")?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, _| !d.busy && (d.active, d.tabs.len()) == previous)?,
        "Esc로 파일 열기 취소 실패"
    );
    ensure!(Fingerprint::read(path)? == digest, "설계 원본 변경");
    eprintln!(
        "Folio GPUI loading, progress {first_update:?}, preview {first_preview:?}, switch, cancel in {elapsed:?}, Escape, source unchanged OK"
    );
    Ok(())
}

pub(super) async fn exercise_edit(
    handle: Handle,
    out: &Path,
    cx: &mut AsyncApp,
    id: &str,
) -> Result<()> {
    ensure!(dirty(handle, cx, id)?, "{id} 편집이 반영되지 않았습니다.");
    shortcut(handle, cx, "ctrl-z")?;
    settle(handle, cx).await?;
    ensure!(!dirty(handle, cx, id)?, "{id} 실행 취소 실패");
    shortcut(handle, cx, "ctrl-shift-z")?;
    settle(handle, cx).await?;
    ensure!(dirty(handle, cx, id)?, "{id} 다시 실행 실패");

    shortcut(handle, cx, "ctrl-w")?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, _| d.busy)?,
        "닫기 확인이 필요합니다."
    );
    shortcut(handle, cx, "escape")?;
    settle(handle, cx).await?;
    ensure!(dirty(handle, cx, id)?, "{id} 닫기 취소 실패");
    shortcut(handle, cx, "ctrl-tab")?;
    settle(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, _| d.active == Some(0))?,
        "첫 문서로 이동 실패"
    );
    shortcut(handle, cx, "ctrl-shift-tab")?;
    settle(handle, cx).await?;
    ensure!(dirty(handle, cx, id)?, "{id} 탭 전환 중 편집 손실");

    let file = out.join(format!("{id} 메모.md"));
    std::fs::write(&file, "검토 메모")?;
    let position = point(px(385.), px(260.));
    for event in [
        FileDropEvent::Entered {
            position,
            paths: ExternalPaths([file].into_iter().collect()),
        },
        FileDropEvent::Pending { position },
        FileDropEvent::Submit { position },
        FileDropEvent::Ended,
    ] {
        AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
            w.dispatch_event(event.to_platform_input(), cx);
        })?;
        draw(handle, cx)?;
    }
    settle(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, cx| d.current().is_some_and(|e| e
            .read(cx)
            .buffer
            .text()
            == "검토 메모"))?,
        "{id} 문서 드롭 실패"
    );
    shortcut(handle, cx, "ctrl-w")?;
    settle(handle, cx).await?;
    ensure!(dirty(handle, cx, id)?, "{id} 드롭 중 변경 손실");
    eprintln!("Folio GPUI {id} undo, redo, cancel close, tab switching and drop OK");
    Ok(())
}
