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
        "word" => vec![
            value("input", "서울 보고서"),
            action("select.all"),
            action("format.bold"),
        ],
        "grid" => vec![value(
            "clipboard.paste",
            "지역\t금액\n서울\t3\n부산\t5\n합계\t=SUM(B2:B3)",
        )],
        "deck" => vec![action("text"), value("input", "다음 발표"), action("rect")],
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

pub(super) async fn verify(
    handle: Handle,
    out: &Path,
    cx: &mut AsyncApp,
    id: &'static str,
) -> Result<()> {
    let events = commands(id, out)?;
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
    handle.update(cx, |d, w, cx| -> Result<()> {
        let p = d.pane().unwrap().read(cx);
        ensure!(
            !p.dirty && p.file.as_ref() == Some(&actual),
            "{id} 저장 상태 확인 실패"
        );
        d.finish(After::Close, w, cx);
        d.mount(id, Source::File(actual.clone()), false, w, cx)
    })??;
    capture(handle, cx, out, &format!("{id}-reopened")).await?;
    ensure!(
        crate::storage::Fingerprint::read(&actual)? == before,
        "{id} 파일이 열렸을 때 바뀌었습니다."
    );
    handle.update(cx, |d, w, cx| -> Result<()> {
        let p = d.pane().unwrap().read(cx);
        ensure!(
            !p.dirty && p.file.as_ref() == Some(&actual),
            "{id} 열기 상태 확인 실패"
        );
        d.finish(After::Close, w, cx);
        Ok(())
    })??;
    eprintln!("Folio GPUI {id} edit, save and reopen OK");
    Ok(())
}
