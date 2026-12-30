//! The companion script force-quits the process after both journals are
//! durable. The next process opens them through the GPUI recovery prompt.
use super::*;
use gpui::EntityInputHandler;

const REPORT: &str = "복구할 한글 보고서 🎨";

pub(super) async fn run(handle: Handle, cx: &mut AsyncApp, out: &Path, mode: &str) -> Result<()> {
    ensure!(
        cfg!(target_os = "macos") && recovery::enabled(),
        "복구 검사는 격리된 임시 홈 폴더에서 실행하세요."
    );
    if mode == "write" {
        handle.update(cx, |d, w, cx| {
            d.run(Command::New(Kind::Markdown), w, cx);
            d.current().unwrap().update(cx, |editor, cx| {
                editor.replace_text_in_range(None, REPORT, w, cx)
            });
            d.mount("ani", Source::New, false, w, cx)
        })??;
        settle(handle, cx).await?;
        handle.update(cx, |d, _, cx| {
            d.pane()
                .unwrap()
                .update(cx, |p, cx| p.input(Event::Action("ellipse".into()), cx))
        })?;
        settle(handle, cx).await?;
        ensure!(
            handle.read_with(cx, |d, cx| d.tabs.len() == 2
                && d.tabs.iter().all(|t| t.dirty(cx)))?,
            "검사할 변경 내용이 없습니다."
        );
        cx.background_executor()
            .timer(Duration::from_secs(120))
            .await;
        anyhow::bail!("검사 도중에 프로세스 종료가 필요합니다.");
    }
    ensure!(mode == "read", "복구 검사 모드가 잘못되었습니다.");
    let start = Instant::now();
    while handle.read_with(cx, |d, _| d.history.drafts.len())? != 2 {
        ensure!(
            start.elapsed() < Duration::from_secs(20),
            "문서와 프로젝트의 복구본이 모두 필요합니다."
        );
        draw(handle, cx)?;
        cx.background_executor()
            .timer(Duration::from_millis(50))
            .await;
    }
    capture(handle, cx, out, "recovery").await?;
    for _ in 0..2 {
        handle.update(cx, |d, w, cx| d.home_action(Action::Recover(0), w, cx))?;
        draw(handle, cx)?;
        AnyWindowHandle::from(handle).update(cx, |_, w, cx| {
            w.dispatch_keystroke(gpui::Keystroke::parse("enter").unwrap(), cx)
        })?;
        settle(handle, cx).await?;
        let project = handle.read_with(cx, |d, _| d.pane().is_some())?;
        if project {
            let path = out.join("다시 연 작업.ofani");
            capture(handle, cx, out, "recovered-project").await?;
            handle.update(cx, |d, _, cx| -> Result<()> {
                let p = d.pane().unwrap().read(cx);
                ensure!(
                    p.id == "ani"
                        && p.dirty
                        && p.target.is_none()
                        && p.file.is_none()
                        && p.summary.contains("클립 1개"),
                    "복구 프로젝트 경로 또는 클립 불일치"
                );
                p.send
                    .send(Request::Save(Save {
                        path: path.clone(),
                        format: String::new(),
                        extension: p.ext.into(),
                    }))
                    .map_err(|_| anyhow!("저장 실패"))?;
                d.saving = true;
                d.busy = true;
                d.project_save = Some((After::Stay, false));
                Ok(())
            })??;
            settle(handle, cx).await?;
            ensure!(
                path.is_file()
                    && handle.read_with(cx, |d, cx| !d.pane().unwrap().read(cx).dirty)?,
                "복구 작업 저장 실패"
            );
        } else {
            let path = out.join("다시 연 문서.md");
            capture(handle, cx, out, "recovered-document").await?;
            handle.update(cx, |d, _, cx| -> Result<()> {
                let editor = d.current().context("문서 탭이 없습니다.")?.clone();
                editor.update(cx, |e, cx| -> Result<()> {
                    ensure!(
                        e.buffer.text() == REPORT
                            && e.buffer.doc.dirty()
                            && e.buffer.doc.path.is_none(),
                        "복구한 본문 불일치"
                    );
                    e.accept_save(e.buffer.doc.save(&path)?, cx);
                    Ok(())
                })?;
                d.record_draft(&editor, cx);
                Ok(())
            })??;
            ensure!(
                std::fs::read_to_string(path)? == REPORT,
                "복구한 내용이 디스크와 다릅니다."
            );
        }
        handle.update(cx, |d, w, cx| d.finish(After::Close, w, cx))?;
    }
    ensure!(
        handle.read_with(cx, |d, _| d.history.drafts.is_empty() && d.tabs.is_empty())?,
        "복구한 항목이 남아 있습니다."
    );
    Ok(())
}
