//! Route keystrokes and a simulated Finder/Explorer drop through GPUI's real
//! dispatch tree, without focusing the test window or touching the clipboard.
use super::*;
use gpui::{ExternalPaths, FileDropEvent, InputEvent, Keystroke, point};

// Release-mode visual checks cannot use the debug-only element selectors.
// Record just the requested button during a draw, using the current mask so
// a button hidden behind a scroll boundary cannot count as a successful hit.
thread_local! {
    static WANT: std::cell::Cell<Option<&'static str>> = const {std::cell::Cell::new(None)};
    static PROBE: std::cell::Cell<Option<usize>>=const{std::cell::Cell::new(None)};
    static HANDLED: std::cell::Cell<Option<(bool,usize)>>=const{std::cell::Cell::new(None)};
    static HIT: std::cell::Cell<Option<gpui::Point<gpui::Pixels>>> = const {std::cell::Cell::new(None)};
}
pub(in crate::portable) fn target(
    b: gpui::Stateful<gpui::Div>,
    id: &str,
) -> gpui::Stateful<gpui::Div> {
    if WANT.get() != Some(id) {
        return b;
    }
    marker(b)
}

pub(in crate::portable) fn toolbar_target(
    b: gpui::Stateful<gpui::Div>,
    id: &str,
    index: usize,
) -> gpui::Stateful<gpui::Div> {
    if PROBE.get() == Some(index) {
        marker(b)
    } else {
        target(b, id)
    }
}

// Stop at the command boundary for hit-testing. Dispatching arbitrary file,
// export or recording commands would open system dialogs or access devices.
pub(in crate::portable) fn intercepted(side: bool, index: usize) -> bool {
    if PROBE.get().is_none() {
        return false;
    }
    HANDLED.set(Some((side, index)));
    true
}

fn marker(b: gpui::Stateful<gpui::Div>) -> gpui::Stateful<gpui::Div> {
    b.child(
        gpui::canvas(
            |_, _, _| (),
            |bounds, _, w, _| {
                let p = bounds.center();
                if bounds.size.width > px(8.)
                    && bounds.size.height > px(8.)
                    && w.content_mask().bounds.contains(&p)
                {
                    HIT.set(Some(p));
                }
            },
        )
        .absolute()
        .inset_0(),
    )
}

pub(super) fn click(handle: Handle, cx: &mut AsyncApp, id: &'static str) -> Result<()> {
    WANT.set(Some(id));
    HIT.set(None);
    let drawn = draw(handle, cx);
    WANT.set(None);
    drawn?;
    let position = HIT
        .take()
        .with_context(|| format!("{id} 버튼이 보이지 않습니다."))?;
    dispatch(handle, cx, position)?;
    eprintln!("Folio button {id} click at {position:?}");
    Ok(())
}

fn dispatch(handle: Handle, cx: &mut AsyncApp, position: gpui::Point<gpui::Pixels>) -> Result<()> {
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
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
    Ok(())
}

pub(super) async fn check_commands(
    handle: Handle,
    cx: &mut AsyncApp,
    out: &Path,
    tool: &str,
    scroll: &ScrollHandle,
    items: &[(usize, String, String)],
) -> Result<()> {
    let mut hits = Vec::with_capacity(items.len());
    let mut page = 0;
    for (index, id, label) in items {
        loop {
            PROBE.set(Some(*index));
            HIT.set(None);
            HANDLED.set(None);
            let drawn = draw(handle, cx);
            let position = HIT.take();
            let event = drawn.and_then(|()| match position {
                Some(pos) => dispatch(handle, cx, pos),
                None => Ok(()),
            });
            PROBE.set(None);
            event?;
            if let Some(point) = position {
                let actual = HANDLED.take();
                ensure!(
                    actual == Some((false, *index)),
                    "{tool} {id} 클릭 대상 불일치 · {actual:?}"
                );
                hits.push(serde_json::json!({
                    "index": index, "id": id, "label": label, "page": page,
                    "x": f32::from(point.x), "y": f32::from(point.y),
                }));
                break;
            }
            let y = scroll.offset().y;
            ensure!(
                y > -scroll.max_offset().y,
                "{tool} {id} 버튼을 표시할 수 없습니다."
            );
            click(handle, cx, "tools-down")?;
            ensure!(scroll.offset().y < y, "{tool} {id} 스크롤 실패");
            page += 1;
            // The main check already captures the first and second views.
            if page > 1 {
                capture(handle, cx, out, &format!("{tool}-more-{page}")).await?;
            }
        }
    }
    while scroll.offset().y < px(0.) {
        let y = scroll.offset().y;
        click(handle, cx, "tools-up")?;
        ensure!(scroll.offset().y > y, "{tool} 첫 행 복귀 실패");
    }
    std::fs::write(
        out.join(format!("{tool}-buttons.json")),
        serde_json::to_vec_pretty(&hits)?,
    )?;
    eprintln!("Folio toolbar hit {tool} {} commands OK", items.len());
    Ok(())
}

pub(super) fn shortcut(handle: Handle, cx: &mut AsyncApp, key: &'static str) -> Result<()> {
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
    click(handle, cx, "cancel-open")?;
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

/// Exercise only the in-process preview. Never inspect queues or start a job.
pub(super) async fn print_preview(
    handle: Handle,
    cx: &mut AsyncApp,
    out: &Path,
    source: &str,
) -> Result<()> {
    let initial = handle.read_with(cx, |d, cx| {
        (
            d.active,
            d.tabs.len(),
            d.active.is_some_and(|i| d.tabs[i].dirty(cx)),
        )
    })?;
    click(handle, cx, "print-preview")?;
    capture(handle, cx, out, &format!("print-{source}")).await?;
    let pos = |cx: &mut AsyncApp| -> Result<(usize, usize, u16)> {
        handle.read_with(cx, |d, _| {
            d.print_view
                .as_ref()
                .map(|p| p.position())
                .with_context(|| format!("{source} 인쇄 미리 보기 누락 · {}", d.status))
        })?
    };
    let (index, count, zoom) = pos(cx)?;
    ensure!(index == 0 && count > 0 && zoom == 100, "첫 쪽 확인 실패");
    click(handle, cx, "print-larger")?;
    ensure!(pos(cx)?.2 == 125, "미리 보기 확대 실패");
    click(handle, cx, "print-fit")?;
    ensure!(pos(cx)?.2 == 100, "쪽 맞춤 실패");
    if count > 1 {
        click(handle, cx, "print-next")?;
        settle(handle, cx).await?;
        ensure!(pos(cx)?.0 == 1, "다음 쪽 표시 실패");
        click(handle, cx, "print-prev")?;
        settle(handle, cx).await?;
        ensure!(pos(cx)?.0 == 0, "이전 쪽 표시 실패");
    }
    click(handle, cx, "print-close")?;
    settle(handle, cx).await?;
    ensure!(
        handle.read_with(cx, |d, cx| d.print_view.is_none()
            && initial
                == (
                    d.active,
                    d.tabs.len(),
                    d.active.is_some_and(|i| d.tabs[i].dirty(cx))
                ))?,
        "인쇄 미리 보기로 원본 상태가 바뀌었습니다."
    );
    eprintln!("Folio GPUI {source} print preview {count} sheets OK");
    Ok(())
}
