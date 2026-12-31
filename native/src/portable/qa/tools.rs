//! Give every tool a real edit and exercise its regular save queue. Keep all
//! fixtures beside the captures, never in the user's documents or recents.
use super::*;
use crate::studio::api::{Button, Phase, Pointer};

fn action(id: &str) -> Event {
    Event::Action(id.into())
}

/// Drawing a grid can overlap worker startup. Time the first successful
/// modeling command separately so that a fast empty tab cannot hide a slow
/// engine. Measure through GPUI draw, without the PNG readback or settling
/// delays used by the screenshot checks.
pub(super) async fn launches(
    handle: Handle,
    out: &Path,
    cx: &mut AsyncApp,
    count: usize,
) -> Result<()> {
    async fn ready(handle: Handle, cx: &mut AsyncApp, edited: bool) -> Result<()> {
        let start = Instant::now();
        loop {
            let complete = handle.read_with(cx, |desk, cx| -> Result<bool> {
                let p = desk.pane().context("3D 설계 탭이 없습니다.")?.read(cx);
                ensure!(
                    p.id == "solid" && !p.failed && p.error.is_none(),
                    "{} {:?}",
                    p.summary,
                    p.error
                );
                if !p.ready || p.pending() {
                    return Ok(false);
                }
                ensure!(p.frame.is_some() && p.dirty == edited, "3D 편집 결과 누락");
                Ok(true)
            })??;
            if complete {
                return draw(handle, cx);
            }
            ensure!(
                start.elapsed() < Duration::from_secs(90),
                "3D 편집 시간 초과"
            );
            cx.background_executor()
                .timer(Duration::from_millis(1))
                .await;
        }
    }
    if let Some(path) = std::env::var_os("FOLIO_CHECK_DESIGN") {
        use crate::storage::Fingerprint;

        // Keep the usual GPUI close and mount queues in this measurement.
        // Waiting for a screenshot between opens would hide the overlap
        // with an unfinished cache write in the previous tab.
        let path = PathBuf::from(path).canonicalize()?;
        let digest = Fingerprint::read(&path)?;
        let mut rows = None;
        for n in 1..=count {
            let start = Instant::now();
            handle.update(cx, |d, w, cx| {
                d.mount("solid", Source::File(path.clone()), false, w, cx)
            })??;
            ready(handle, cx, false).await?;
            let elapsed = start.elapsed();
            let item_count = handle.read_with(cx, |desk, cx| -> Result<_> {
                let p = desk.pane().context("설계 탭 누락")?.read(cx);
                ensure!(p.file.as_ref() == Some(&path), "다른 파일을 열었습니다.");
                let frame = p.frame.as_ref().context("설계 화면 누락")?;
                Ok(frame.view.side.len())
            })??;
            ensure!(
                item_count > 0 && *rows.get_or_insert(item_count) == item_count,
                "설계 목록 변경"
            );
            eprintln!("Folio GPUI design {n} ready {elapsed:?} inspector {item_count}");
            if n == count {
                capture(handle, cx, out, "design-ready").await?;
            }
            handle.update(cx, |d, w, cx| d.close(After::Close, w, cx))?;
            draw(handle, cx)?;
            ensure!(
                handle.read_with(cx, |d, _| d.tabs.is_empty())?,
                "설계 탭 닫기 실패"
            );
        }
        ensure!(Fingerprint::read(&path)? == digest, "설계 원본 변경");
        return Ok(());
    }
    for n in 1..=count {
        let start = Instant::now();
        handle.update(cx, |d, w, cx| d.home_action(Action::Tool("solid"), w, cx))?;
        ready(handle, cx, false).await?;
        let grid = start.elapsed();
        handle.update(cx, |d, _, cx| {
            d.pane().unwrap().update(cx, |pane, cx| {
                pane.input(action("box"), cx);
                pane.input(action("apply"), cx);
            })
        })?;
        ready(handle, cx, true).await?;
        eprintln!(
            "Folio GPUI launch {n} grid {grid:?} first solid {:?}",
            start.elapsed()
        );
        if n == 1 {
            capture(handle, cx, out, "first-solid").await?;
        }
        handle.update(cx, |d, w, cx| d.finish(After::Close, w, cx))?;
        settle(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |d, _| d.tabs.is_empty())?,
            "3D 탭 닫기 실패"
        );
    }
    Ok(())
}

/// Force real layouts with an unchanged canvas so rendering the property
/// list can be measured separately from geometry and file I/O.
pub(super) async fn inspector(handle: Handle, out: &Path, cx: &mut AsyncApp) -> Result<()> {
    for panel in ["bodies", "history"] {
        if panel == "history" {
            handle.update(cx, |d, _, cx| {
                d.pane()
                    .unwrap()
                    .update(cx, |pane, cx| pane.input(action("tree"), cx))
            })?;
            capture(handle, cx, out, "solid-history").await?;
        }
        let (rows, count) = handle.read_with(cx, |d, cx| {
            let pane = d.pane().unwrap().read(cx);
            (
                pane.properties.clone(),
                pane.frame.as_ref().unwrap().view.side.len(),
            )
        })?;
        ensure!(count > 0 && count == rows.item_count(), "속성 목록 길이");
        let visible = |index| {
            rows.bounds_for_item(index)
                .is_some_and(|b| b.intersects(&rows.viewport_bounds()))
        };
        ensure!(visible(0), "첫 속성이 표시되지 않습니다.");
        let mut times = Vec::new();
        for _ in 0..9 {
            handle.update(cx, |d, _, cx| {
                d.pane().unwrap().update(cx, |_, cx| cx.notify());
            })?;
            let begin = Instant::now();
            draw(handle, cx)?;
            times.push(begin.elapsed());
        }
        times.sort_unstable();
        eprintln!(
            "Folio GPUI {panel} inspector, {count} rows, median draw {:?}",
            times[4]
        );
        rows.scroll_to_end();
        handle.update(cx, |d, _, cx| {
            d.pane().unwrap().update(cx, |_, cx| cx.notify());
        })?;
        capture(handle, cx, out, &format!("solid-{panel}-end")).await?;
        ensure!(visible(count - 1), "마지막 속성이 표시되지 않습니다.");
    }
    Ok(())
}

fn value(id: &str, s: &str) -> Event {
    Event::Value(id.into(), s.into())
}
fn drag(phase: Phase, at: [f32; 2]) -> Event {
    Event::Pointer(Pointer {
        phase,
        at,
        button: Button::Left,
        clicks: 1,
        delta: if phase == Phase::Move {
            [113., 88.]
        } else {
            [0.; 2]
        },
        shift: false,
        alt: false,
        ctrl: false,
    })
}
fn commands(id: &str, out: &Path) -> Result<Vec<Event>> {
    let mut events = match id {
        "solid" => vec![
            action("box"),
            value("length", "64"),
            action("apply"),
            action("fit"),
        ],
        "cad" | "fig" | "vector" | "design" => vec![action("rect")],
        "photo" => vec![action("new-layer"), value("brush.color", "#dd4822")],
        "texture" => vec![action("pattern.checker"), action("new-layer")],
        "material" => vec![
            action("resolution.128"),
            action("source.checker_1"),
            action("assign.baseColor"),
        ],
        "light" | "batch" => {
            let file = out.join(format!("{id} 색상.png"));
            let sample = image::RgbaImage::from_fn(320, 200, |x, y| {
                image::Rgba([(x / 2) as u8, y as u8, (240 - y) as u8, 255])
            });
            sample.save(&file)?;
            let drop = Event::Files("drop".into(), vec![file]);
            if id == "batch" {
                vec![drop, value("width", "120"), action("output.png")]
            } else {
                vec![drop, value("tone.exposure", "0.7"), action("rotate")]
            }
        }
        "film" => vec![action("rect"), value("length", "1.25")],
        "ani" => vec![action("ellipse")],
        "effect" => vec![action("star")],
        "sound" => vec![action("silence"), value("length", "0.15")],
        "hwp" => vec![value("input", "한글 보고서"), action("format.bold")],
        "word" => vec![
            value("input", "서울 보고서"),
            action("select.all"),
            action("format.bold"),
        ],
        "grid" => vec![value(
            "clipboard.paste",
            "지역\t금액\n서울\t3\n부산\t5\n합계\t=SUM(B2:B3)",
        )],
        "deck" => vec![
            action("blank"),
            action("text"),
            value("input", "다음 발표"),
            action("rect"),
        ],
        "pdf" => vec![action("text"), value("text", "한글 문서 PDF")],
        _ => anyhow::bail!("{id} 편집 검증이 누락되었습니다."),
    };
    if matches!(id, "cad" | "fig" | "vector" | "design" | "photo") {
        events.extend([
            drag(Phase::Down, [312., 216.]),
            drag(Phase::Move, [425., 304.]),
            drag(Phase::Up, [425., 304.]),
        ]);
    }
    Ok(events)
}

async fn check_batch_close(handle: Handle, cx: &mut AsyncApp, out: &Path) -> Result<()> {
    use super::interactions::{click, shortcut};
    let active = handle.read_with(cx, |d, _| d.active)?;
    click(handle, cx, "batch-run")?;
    let started = Instant::now();
    loop {
        settle(handle, cx).await?;
        if handle.read_with(cx, |d, cx| {
            d.pane().is_some_and(|p| {
                let p = p.read(cx);
                !p.dirty
                    && p.export_warning.is_some()
                    && p.frame.as_ref().is_some_and(|f| {
                        f.view.toolbar.iter().any(
                            |c| matches!(c,crate::studio::api::Control::Export{id,..} if id=="zip"),
                        )
                    })
            })
        })? {
            break;
        }
        ensure!(
            started.elapsed() < Duration::from_secs(30),
            "일괄 변환 결과 누락"
        );
    }
    capture(handle, cx, out, "batch-result").await?;
    for quit in [false, true] {
        if quit {
            handle.update(cx, |d, w, cx| d.run(Command::Quit, w, cx))?;
        } else {
            shortcut(handle, cx, "ctrl-w")?;
        }
        draw(handle, cx)?;
        ensure!(
            handle.read_with(cx, |d, _| d.busy && d.active == active)?,
            "ZIP을 저장하기 전에 닫힘"
        );
        shortcut(handle, cx, "escape")?;
        settle(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |d, cx| d.active == active
                && d.pane()
                    .is_some_and(|p| p.read(cx).export_warning.is_some()))?,
            "닫기 취소 후 ZIP 누락"
        );
    }
    let archive = out.join("batch-result.zip");
    handle.update(cx, |d, _, cx| -> Result<()> {
        d.pane()
            .context("일괄 처리 탭 누락")?
            .read(cx)
            .send
            .send(Request::Save(Save {
                path: archive.clone(),
                format: "zip".into(),
                extension: "zip".into(),
            }))
            .map_err(|_| anyhow!("ZIP 저장 작업이 종료되었습니다."))?;
        d.busy = true;
        d.saving = true;
        d.project_save = Some((After::Stay, true));
        Ok(())
    })??;
    settle(handle, cx).await?;
    ensure!(
        !zip::ZipArchive::new(std::fs::File::open(archive)?)?.is_empty()
            && handle.read_with(cx, |d, cx| d
                .pane()
                .is_some_and(|p| p.read(cx).export_warning.is_none()))?,
        "ZIP 저장 후 닫기 상태 확인 실패"
    );
    eprintln!("Folio GPUI batch close and quit cancelled, ZIP published OK");
    Ok(())
}

pub(super) fn toolbar(
    handle: Handle,
    cx: &mut AsyncApp,
    id: &str,
) -> Result<Vec<(usize, String, String)>> {
    handle.read_with(cx, |d, cx| -> Result<Vec<_>> {
        let p = d.pane().context("도구 탭 누락")?.read(cx);
        let view = &p.frame.as_ref().context("화면 누락")?.view;
        let mut keys = Vec::new();
        let mut missing = Vec::new();
        for (index, item) in view.toolbar.iter().enumerate() {
            use crate::studio::api::Control;
            if let Control::Button { id: key, label, .. }
            | Control::Files { id: key, label, .. }
            | Control::Export { id: key, label, .. } = item
            {
                ensure!(!label.trim().is_empty(), "{id} · {key} 버튼 이름 누락");
                keys.push((index, key.clone(), label.clone()));
                if icons::action(id, item, 19.).is_none() && icons::swatch(item).is_none() {
                    missing.push(key.as_str());
                }
            }
        }
        eprintln!(
            "Folio toolbar {id} {} commands, missing {missing:?}",
            keys.len()
        );
        ensure!(
            !keys.is_empty() && missing.is_empty(),
            "{id} 도구 모음의 아이콘 누락 {missing:?}"
        );
        Ok(keys)
    })?
}

pub(super) async fn verify(
    handle: Handle,
    out: &Path,
    cx: &mut AsyncApp,
    id: &'static str,
) -> Result<()> {
    let targets = toolbar(handle, cx, id)?;
    let scroll = handle.read_with(cx, |desk, cx| {
        desk.pane().unwrap().read(cx).toolbar_scroll.clone()
    })?;
    if std::env::var_os("FOLIO_CHECK_BUTTONS").is_some() {
        super::interactions::check_commands(handle, cx, out, id, &scroll, &targets).await?;
    }
    if std::env::var_os("FOLIO_CHECK_PROPERTIES").is_some() {
        super::interactions::check_properties(handle, cx, out, id).await?;
    }
    if scroll.max_offset().x > px(0.) {
        super::interactions::click(handle, cx, "tools-down")?;
        capture(handle, cx, out, &format!("{id}-more")).await?;
        ensure!(
            scroll.offset().x < px(0.),
            "{id} 오른쪽 도구가 보이지 않습니다."
        );
        super::interactions::click(handle, cx, "tools-up")?;
        settle(handle, cx).await?;
        ensure!(scroll.offset().x == px(0.), "{id} 도구 모음 위치 복원 실패");
    }
    // A panel shortcut must bring back a hidden inspector, with the actual
    // chosen controls, rather than switching an invisible group.
    if id == "grid" {
        handle.update(cx, |desk, w, cx| {
            desk.pane()
                .unwrap()
                .update(cx, |pane, cx| pane.toggle_inspector(w, cx))
        })?;
        settle(handle, cx).await?;
        super::interactions::click(handle, cx, "cells")?;
        capture(handle, cx, out, "grid-cells").await?;
        ensure!(handle.read_with(cx,|desk,cx|{
            let p=desk.pane().unwrap().read(cx);
            p.inspector && !p.dirty && p.frame.as_ref().unwrap().view.toolbar.iter().any(|item|
                matches!(item,crate::studio::api::Control::Button{id,active:true,panel:true,..} if id=="cells"))
        })?,"닫힌 속성 창에서 셀 편집 버튼이 작동하지 않습니다.");
        super::interactions::click(handle, cx, "home")?;
        settle(handle, cx).await?;
    }
    if id == "solid" {
        super::interactions::shortcut(handle, cx, "ctrl-k")?;
        capture(handle, cx, out, "solid-commands").await?;
        ensure!(
            handle.read_with(cx, |desk, cx| desk
                .pane()
                .is_some_and(|p| p.read(cx).searching_commands()))?,
            "명령 검색이 열리지 않았습니다."
        );
        super::interactions::shortcut(handle, cx, "escape")?;
        settle(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |desk, cx| desk
                .pane()
                .is_some_and(|p| !p.read(cx).searching_commands()))?,
            "명령 검색이 닫히지 않았습니다."
        );
    }
    let mut events = commands(id, out)?;
    // These are always local drawing commands. Send the first edit through
    // GPUI hit testing and keep the document checks below as the assertion.
    let key = match id {
        "solid" => Some("box"),
        "cad" | "fig" | "vector" | "design" | "film" => Some("rect"),
        "ani" => Some("ellipse"),
        "photo" => Some("new-layer"),
        "deck" => Some("blank"),
        "pdf" => Some("text"),
        _ => None,
    };
    if let Some(key) = key {
        ensure!(matches!(events.first(),Some(Event::Action(s)) if s==key));
        super::panels::click_button(handle, cx, id, key)?;
        settle(handle, cx).await?;
        events.remove(0);
    }
    handle.update(cx, |d, _, cx| {
        d.pane().unwrap().update(cx, |pane, cx| {
            for event in events {
                pane.input(event, cx);
            }
        })
    })?;
    capture(handle, cx, out, &format!("{id}-edited")).await?;
    if matches!(id, "solid" | "ani") {
        super::interactions::exercise_edit(handle, out, cx, id).await?;
    }
    let saved = handle.update(cx, |d, w, cx| -> Result<PathBuf> {
        let pane = d.pane().unwrap();
        pane.update(cx, |p, cx| p.commit(w, cx));
        let p = pane.read(cx);
        ensure!(p.error.is_none(), "{id}: {:?}", p.error);
        ensure!(p.dirty, "{id} 편집 실패");
        let path = out.join(format!("{} 확인.{}", home::title(id), p.ext));
        p.send
            .send(Request::Save(Save {
                path: path.clone(),
                format: String::new(),
                extension: p.ext.into(),
            }))
            .map_err(|_| anyhow!("저장 작업이 종료되었습니다."))?;
        d.busy = true;
        d.saving = true;
        d.project_save = Some((After::Stay, false));
        Ok(path)
    })??;
    settle(handle, cx).await?;
    let actual = saved
        .canonicalize()
        .with_context(|| format!("{id} 저장 실패"))?;
    if id == "solid" {
        let mut project = zip::ZipArchive::new(std::fs::File::open(&actual)?)?;
        let doc: serde_json::Value = serde_json::from_reader(project.by_name("document.json")?)?;
        ensure!(
            doc["name"].as_str() == actual.file_stem().and_then(|s| s.to_str()),
            "3D 설계에 임시 파일명이 저장되었습니다."
        );
    }
    let before = crate::storage::Fingerprint::read(&actual)?;
    if id == "batch" && std::env::var_os("FOLIO_CHECK_BUTTONS").is_some() {
        check_batch_close(handle, cx, out).await?;
    }
    if std::env::var_os("FOLIO_CHECK_PRINT").is_some() && super::super::printing::supports(id) {
        super::interactions::print_preview(handle, cx, out, id).await?;
    }
    if std::env::var_os("FOLIO_CHECK_EXCHANGE").is_some()
        && let Some(target) = CopyTo::for_tool(id)
    {
        let tabs = handle.read_with(cx, |d, _| d.tabs.len())?;
        super::interactions::click(handle, cx, "send-to")?;
        settle(handle, cx).await?;
        handle.update(cx, |d, w, cx| -> Result<()> {
            let p = d.pane().context("전송 결과가 없습니다.")?.read(cx);
            ensure!(
                d.tabs.len() == tabs + 1
                    && p.id == target.editor()
                    && p.dirty
                    && p.file.is_none()
                    && p.target.is_none()
                    && p.error.is_none()
                    && p.frame.is_some(),
                "{id} → {} 사본 상태가 잘못되었습니다. {} {:?}",
                target.editor(),
                d.status,
                p.error
            );
            d.finish(After::Close, w, cx);
            Ok(())
        })??;
        ensure!(
            crate::storage::Fingerprint::read(&actual)? == before,
            "{id} 전송 시 원본이 바뀌었습니다."
        );
        eprintln!("Folio GPUI {id} → {} copy OK", target.editor());
    }
    handle.update(cx, |d, w, cx| -> Result<()> {
        let p = d.pane().unwrap().read(cx);
        ensure!(
            p.id == id && !p.dirty && p.file.as_ref() == Some(&actual),
            "{id} 저장 상태 확인 실패"
        );
        d.finish(After::Close, w, cx);
        if matches!(id, "grid" | "word" | "deck" | "pdf" | "hwp") {
            d.load(vec![actual.clone()], w, cx);
            Ok(())
        } else {
            d.mount(id, Source::File(actual.clone()), false, w, cx)
        }
    })??;
    capture(handle, cx, out, &format!("{id}-reopened")).await?;
    ensure!(
        crate::storage::Fingerprint::read(&actual)? == before,
        "{id} 파일이 열렸을 때 바뀌었습니다."
    );
    if matches!(id, "word" | "hwp" | "deck" | "grid") {
        let tabs = handle.read_with(cx, |d, _| d.tabs.len())?;
        handle.update(cx, |d, w, cx| d.run(Command::SimpleEditor, w, cx))?;
        capture(handle, cx, out, &format!("{id}-simple")).await?;
        ensure!(
            handle.read_with(cx, |d, cx| d.tabs.len() == tabs
                && d.current().is_some_and(
                    |e| e.read(cx).buffer.doc.source_path() == Some(actual.as_path())
                ))?,
            "{id} 간편 편집으로 전환할 수 없습니다."
        );
        handle.update(cx, |d, w, cx| d.run(Command::FullEditor, w, cx))?;
        settle(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |d, _| d.tabs.len() == tabs && d.pane().is_some())?
                && crate::storage::Fingerprint::read(&actual)? == before,
            "{id} 페이지 편집기로 돌아올 때 탭이나 원본이 바뀌었습니다."
        );
        eprintln!("Folio GPUI {id} full → simple → full OK");
    }
    handle.read_with(cx, |d, cx| -> Result<()> {
        let p = d.pane().unwrap().read(cx);
        ensure!(
            p.id == id && !p.dirty && p.file.as_ref() == Some(&actual),
            "{id} 열기 상태 확인 실패"
        );
        Ok(())
    })??;
    if std::env::var_os("FOLIO_CHECK_PANELS").is_some() {
        super::panels::check(handle, cx, out, id).await?;
        ensure!(
            crate::storage::Fingerprint::read(&actual)? == before,
            "{id} 패널 검사 중 저장된 파일이 바뀌었습니다."
        );
    }
    // The optional checks above can edit this in-memory test copy.
    handle.update(cx, |d, w, cx| d.finish(After::Close, w, cx))?;
    eprintln!("Folio GPUI {id} edit, save and reopen OK");
    Ok(())
}
