//! Route keystrokes and a simulated Finder/Explorer drop through GPUI's real
//! dispatch tree, without focusing the test window or touching the clipboard.
use super::*;
use gpui::{ExternalPaths, FileDropEvent, InputEvent, Keystroke, point};

// Release-mode visual checks cannot use the debug-only element selectors.
// Record just the requested button during a draw, using the current mask so
// a button hidden behind a scroll boundary cannot count as a successful hit.
thread_local! {
    static WANT: std::cell::Cell<Option<&'static str>> = const {std::cell::Cell::new(None)};
    static PROBE: std::cell::Cell<Option<(bool, usize)>>=const{std::cell::Cell::new(None)};
    static HANDLED: std::cell::Cell<Option<(bool,usize)>>=const{std::cell::Cell::new(None)};
    static HIT: std::cell::Cell<Option<gpui::Point<gpui::Pixels>>> = const {std::cell::Cell::new(None)};
}
pub(crate) fn target(b: gpui::Stateful<gpui::Div>, id: &str) -> gpui::Stateful<gpui::Div> {
    if WANT.get() != Some(id) {
        return b;
    }
    marker(b)
}

pub(in crate::portable) fn action_target(
    b: gpui::Stateful<gpui::Div>,
    side: bool,
    index: usize,
) -> gpui::Stateful<gpui::Div> {
    if PROBE.get() == Some((side, index)) {
        marker(b)
    } else {
        b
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

pub(super) fn locate(
    handle: Handle,
    cx: &mut AsyncApp,
    id: &'static str,
) -> Result<gpui::Point<gpui::Pixels>> {
    WANT.set(Some(id));
    HIT.set(None);
    let drawn = draw(handle, cx);
    WANT.set(None);
    drawn?;
    HIT.take()
        .with_context(|| format!("{id} 버튼이 보이지 않습니다."))
}

pub(super) fn click(handle: Handle, cx: &mut AsyncApp, id: &'static str) -> Result<()> {
    let position = locate(handle, cx, id)?;
    dispatch(handle, cx, position)?;
    eprintln!("Folio button {id} click at {position:?}");
    Ok(())
}

pub(super) fn dispatch(
    handle: Handle,
    cx: &mut AsyncApp,
    position: gpui::Point<gpui::Pixels>,
) -> Result<()> {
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

pub(super) async fn check_properties(
    handle: Handle,
    cx: &mut AsyncApp,
    out: &Path,
    tool: &str,
) -> Result<()> {
    use crate::studio::api::Control;
    let (properties, items) = handle.read_with(cx, |d, cx| -> Result<_> {
        let pane = d.pane().context("도구 누락")?.read(cx);
        let view = &pane.frame.as_ref().context("화면 누락")?.view;
        let mut items = Vec::new();
        let mut section = String::new();
        for (index, item) in view.side.iter().enumerate() {
            match item {
                Control::Section(title) => section = title.clone(),
                Control::Button { id, label, .. }
                | Control::Files { id, label, .. }
                | Control::Export { id, label, .. }
                | Control::Field { id, label, .. } => {
                    ensure!(!label.trim().is_empty(), "{tool} {id} 속성 이름 누락");
                    items.push((
                        index,
                        id.clone(),
                        label.clone(),
                        section.clone(),
                        matches!(item, Control::Field { .. }),
                        icons::action(tool, item, 17.).is_some() || icons::swatch(item).is_some(),
                    ));
                }
                _ => {}
            }
        }
        ensure!(
            items.is_empty() || pane.inspector,
            "{tool} 속성 창이 닫혀 있습니다."
        );
        Ok((pane.properties.clone(), items))
    })??;
    let initial = properties.logical_scroll_top();
    let mut hits = Vec::new();
    let mut page = 0;
    for (index, id, label, section, field, icon) in items {
        ensure!(field || icon, "{tool} {id} 속성 아이콘 누락");
        let point = match probe(handle, cx, true, index)? {
            Some(point) => point,
            None => {
                properties.scroll_to(gpui::ListOffset {
                    item_ix: index,
                    offset_in_item: px(0.),
                });
                page += 1;
                capture(handle, cx, out, &format!("{tool}-panel-{page}")).await?;
                probe(handle, cx, true, index)?
                    .with_context(|| format!("{tool} {id} 속성이 보이지 않습니다."))?
            }
        };
        hits.push(serde_json::json!({
            "index": index, "id": id, "label": label, "page": page,
            "section": section, "field": field, "icon": icon,
            "x": f32::from(point.x), "y": f32::from(point.y),
        }));
    }
    properties.scroll_to(initial);
    draw(handle, cx)?;
    std::fs::write(
        out.join(format!("{tool}-properties.json")),
        serde_json::to_vec_pretty(&hits)?,
    )?;
    eprintln!("Folio properties hit {tool} {} controls OK", hits.len());
    Ok(())
}

pub(super) fn probe(
    handle: Handle,
    cx: &mut AsyncApp,
    side: bool,
    index: usize,
) -> Result<Option<gpui::Point<gpui::Pixels>>> {
    PROBE.set(Some((side, index)));
    HIT.set(None);
    HANDLED.set(None);
    let drawn = draw(handle, cx);
    let point = HIT.take();
    let event = drawn.and_then(|()| match point {
        Some(pos) => dispatch(handle, cx, pos),
        None => Ok(()),
    });
    PROBE.set(None);
    event?;
    if point.is_some() {
        let actual = HANDLED.take();
        ensure!(
            actual == Some((side, index)),
            "클릭 대상 불일치 · {side} {index} → {actual:?}"
        );
    }
    Ok(point)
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
            if let Some(point) = probe(handle, cx, false, *index)
                .with_context(|| format!("{tool} {id} 도구 모음"))?
            {
                hits.push(serde_json::json!({
                    "index": index, "id": id, "label": label, "page": page,
                    "x": f32::from(point.x), "y": f32::from(point.y),
                }));
                break;
            }
            let x = scroll.offset().x;
            ensure!(
                x > -scroll.max_offset().x,
                "{tool} {id} 버튼을 표시할 수 없습니다."
            );
            click(handle, cx, "tools-down")?;
            ensure!(scroll.offset().x < x, "{tool} {id} 스크롤 실패");
            page += 1;
            // The main check already captures the first and second views.
            if page > 1 {
                capture(handle, cx, out, &format!("{tool}-more-{page}")).await?;
            } else if std::env::var_os("FOLIO_CHECK_PANELS").is_some() {
                capture(handle, cx, out, &format!("{tool}-more")).await?;
            }
        }
    }
    while scroll.offset().x < px(0.) {
        let x = scroll.offset().x;
        click(handle, cx, "tools-up")?;
        ensure!(scroll.offset().x > x, "{tool} 처음 위치 복귀 실패");
    }
    std::fs::write(
        out.join(format!("{tool}-buttons.json")),
        serde_json::to_vec_pretty(&hits)?,
    )?;
    eprintln!("Folio toolbar hit {tool} {} commands OK", items.len());
    Ok(())
}

/// Each formatting action must edit the source and round-trip through the
/// actual undo and redo buttons. Use the new, unsaved Markdown tab only.
pub(super) async fn markdown(handle: Handle, cx: &mut AsyncApp, out: &Path) -> Result<()> {
    let editor = handle
        .read_with(cx, |d, _| d.current().cloned())?
        .context("Markdown 탭이 없습니다.")?;
    let source = |cx: &mut AsyncApp| editor.read_with(cx, |e, _| e.buffer.text().to_string());
    let initial = source(cx);
    for &(id, _, _) in toolbar::MARKDOWN {
        click(handle, cx, id)?;
        let applied = source(cx);
        ensure!(applied != initial, "{id} 서식이 적용되지 않았습니다.");
        if id == "table" {
            capture(handle, cx, out, "markdown-table").await?;
        }
        for (op, expected) in [("undo", &initial), ("redo", &applied), ("undo", &initial)] {
            click(handle, cx, op)?;
            ensure!(&source(cx) == expected, "{id} {op} 결과가 다릅니다.");
        }
    }
    for (id, mode) in [
        ("read", MarkdownView::Read),
        ("edit", MarkdownView::Edit),
        ("split", MarkdownView::Split),
    ] {
        click(handle, cx, id)?;
        ensure!(editor.read_with(cx, |e, _| e.markdown_view() == mode));
    }
    for (id, zoom) in [("larger", 110), ("smaller", 100)] {
        click(handle, cx, id)?;
        ensure!(editor.read_with(cx, |e, _| e.zoom == zoom));
    }
    click(handle, cx, "find")?;
    ensure!(handle.read_with(cx, |d, _| d.query.is_some())?);
    capture(handle, cx, out, "markdown-find").await?;
    click(handle, cx, "hide-find")?;
    ensure!(handle.read_with(cx, |d, _| d.query.is_none())?);
    eprintln!(
        "Folio GPUI Markdown {} formats, undo, redo, views, zoom and find OK",
        toolbar::MARKDOWN.len()
    );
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

pub(super) fn type_query(handle: Handle, text: &str, cx: &mut AsyncApp) -> Result<()> {
    use gpui::EntityInputHandler;
    handle.update(cx, |desk, w, cx| -> Result<()> {
        let pane = desk.pane().context("현재 탭이 없습니다.")?.read(cx);
        ensure!(pane.searching_commands(), "명령 찾기 창이 닫혔습니다.");
        let input = pane.editing().context("입력란 누락")?.clone();
        input.update(cx, |e, cx| e.replace_text_in_range(None, text, w, cx));
        Ok(())
    })?
}

// These checks operate on a disposable copy of the design using only
// camera and grid controls. No file prompts, input devices or clipboard.
pub(super) async fn sequences(handle: Handle, cx: &mut AsyncApp, out: &Path) -> Result<()> {
    let grid = |cx: &mut AsyncApp| -> Result<bool> {
        handle.read_with(cx, |desk, cx| -> Result<_> {
            let pane = desk.pane().context("설계 탭 누락")?.read(cx);
            ensure!(pane.error.is_none(), "{:?}", pane.error);
            let frame = pane.frame.as_ref().context("프레임 누락")?;
            frame
                .view
                .toolbar
                .iter()
                .find_map(|item| match item {
                    crate::studio::api::Control::Button { id, active, .. } if id == "grid" => {
                        Some(*active)
                    }
                    _ => None,
                })
                .context("격자 버튼 누락")
        })?
    };
    let initial = grid(cx)?;
    shortcut(handle, cx, "ctrl-k")?;
    settle(handle, cx).await?;
    click(handle, cx, "start-recording")?;
    for (query, name) in [("격자 grid", "grid-search"), ("ㅈㅊㅁㅊ", "fit-search")] {
        shortcut(handle, cx, "ctrl-k")?;
        settle(handle, cx).await?;
        type_query(handle, query, cx)?;
        settle(handle, cx).await?;
        click(handle, cx, "favorite-0")?;
        capture(handle, cx, out, name).await?;
        click(handle, cx, "command-0")?;
        settle(handle, cx).await?;
        ensure!(grid(cx)? != initial, "검색된 격자를 적용하지 못했습니다.");
    }
    shortcut(handle, cx, "ctrl-k")?;
    settle(handle, cx).await?;
    click(handle, cx, "end-recording")?;
    settle(handle, cx).await?;
    type_query(handle, "격자 전환과 전체 맞춤", cx)?;
    capture(handle, cx, out, "sequence-name").await?;
    click(handle, cx, "save-sequence")?;
    capture(handle, cx, out, "sequence-list").await?;
    click(handle, cx, "command-0")?;
    settle(handle, cx).await?;
    ensure!(grid(cx)? == initial, "저장한 작업 순서 재생 실패");
    if std::env::var_os("FOLIO_CHECK_NARROW").is_none() {
        click(handle, cx, "pinned-0")?;
        settle(handle, cx).await?;
        ensure!(
            grid(cx)? == initial,
            "고정한 전체 맞춤이 다른 명령으로 바뀌었습니다."
        );
    }
    shortcut(handle, cx, "ctrl-k")?;
    settle(handle, cx).await?;
    for (id, name) in [
        ("command-recent", "recent-tools"),
        ("command-favorites", "favorites"),
        ("command-all", "design-commands"),
    ] {
        click(handle, cx, id)?;
        capture(handle, cx, out, name).await?;
    }
    click(handle, cx, "command-sequences")?;
    settle(handle, cx).await?;
    for _ in 0..2 {
        click(handle, cx, "forget-sequence-0")?;
        settle(handle, cx).await?;
    }
    capture(handle, cx, out, "sequences-empty").await?;
    click(handle, cx, "command-favorites")?;
    settle(handle, cx).await?;
    for _ in 0..2 {
        click(handle, cx, "favorite-0")?;
        settle(handle, cx).await?;
    }
    capture(handle, cx, out, "favorites-empty").await?;
    click(handle, cx, "start-recording")?;
    shortcut(handle, cx, "ctrl-k")?;
    settle(handle, cx).await?;
    click(handle, cx, "end-recording")?;
    settle(handle, cx).await?;
    click(handle, cx, "resume-recording")?;
    settle(handle, cx).await?;
    shortcut(handle, cx, "ctrl-k")?;
    settle(handle, cx).await?;
    click(handle, cx, "end-recording")?;
    settle(handle, cx).await?;
    click(handle, cx, "discard-recording")?;
    settle(handle, cx).await?;
    ensure!(grid(cx)? == initial, "격자 상태 불일치");
    eprintln!(
        "Folio GPUI favorites, initials, recent commands, record, play, delete and discard OK"
    );
    Ok(())
}
