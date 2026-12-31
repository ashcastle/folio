//! Runs only in a visual-tests build. Capture actual GPUI frames without
//! activating the window or sending keyboard events to other applications.
pub(super) mod interactions;
pub(crate) use interactions::target as check_target;
mod panels;
mod restart;
mod tools;
use super::*;
use gpui::{AnyWindowHandle, App, AsyncApp, WindowHandle};
use std::time::{Duration, Instant};

type Handle = WindowHandle<Portable>;
fn draw(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    AnyWindowHandle::from(handle).update(cx, |_, w, cx| w.draw(cx).clear(cx))
}
async fn settle(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    let started = Instant::now();
    loop {
        draw(handle, cx)?;
        let ready = handle.read_with(cx, |d, cx| -> Result<bool> {
            if let Some(p) = d.pane() {
                let pane = p.read(cx);
                ensure!(
                    !pane.failed,
                    "{}: {} {:?}",
                    pane.title,
                    pane.summary,
                    pane.error
                );
                Ok(pane.ready && !pane.pending() && !d.busy)
            } else {
                Ok(!d.busy)
            }
        })??;
        if ready {
            break;
        }
        ensure!(
            started.elapsed() < Duration::from_secs(90),
            "화면 준비 시간 초과"
        );
        cx.background_executor()
            .timer(Duration::from_millis(15))
            .await;
    }
    for _ in 0..3 {
        draw(handle, cx)?;
        cx.background_executor()
            .timer(Duration::from_millis(55))
            .await;
    }
    Ok(())
}
async fn capture(handle: Handle, cx: &mut AsyncApp, out: &Path, id: &str) -> Result<()> {
    settle(handle, cx).await?;
    let frame = AnyWindowHandle::from(handle).update(cx, |_, w, _| w.render_to_image())??;
    ensure!(
        frame.width() > 500 && frame.pixels().any(|p| p != frame.get_pixel(0, 0)),
        "빈 화면"
    );
    let path = out.join(format!("{id}.png"));
    cx.background_spawn(async move { frame.save(path) }).await?;
    Ok(())
}
fn check_active_tab(handle: Handle, cx: &mut AsyncApp) -> Result<()> {
    handle.read_with(cx, |d, _| -> Result<()> {
        let i = d.active.context("현재 문서 누락")?;
        let area = d.strip.bounds();
        let tab = d.strip.bounds_for_item(i).context("문서 탭 누락")?;
        let x = tab.left() + d.strip.offset().x;
        ensure!(
            area.size.width >= px(80.)
                && x >= area.left() - px(1.)
                && x + tab.size.width <= area.right() + px(1.),
            "현재 문서 탭이 가려졌습니다. {i} {x:?} {tab:?} {area:?}"
        );
        Ok(())
    })?
}

async fn exercise(handle: Handle, out: &Path, cx: &mut AsyncApp) -> Result<()> {
    std::fs::create_dir_all(out)?;
    ensure!(
        out.read_dir()?.next().is_none(),
        "검증 결과는 빈 폴더에 저장하세요."
    );
    if let Ok(mode) = std::env::var("FOLIO_CHECK_RECOVERY") {
        return restart::run(handle, cx, out, &mode).await;
    }
    handle.update(cx, |d, _, _| d.history = History::default())?;
    capture(handle, cx, out, "home").await?;
    if let Some(count) = std::env::var_os("FOLIO_CHECK_LAUNCHES") {
        let count = count.to_string_lossy().parse::<usize>()?;
        ensure!((1..=30).contains(&count), "1~30회 사이에서 선택하세요.");
        if let Some(ms) = std::env::var_os("FOLIO_CHECK_HOME_MS") {
            let ms = ms.to_string_lossy().parse::<u64>()?;
            ensure!(ms <= 60_000, "홈 대기 시간은 60초 이하여야 합니다.");
            eprintln!("Folio GPUI home idle {ms} ms before first launch");
            cx.background_executor()
                .timer(Duration::from_millis(ms))
                .await;
        }
        return tools::launches(handle, out, cx, count).await;
    }
    if std::env::var_os("FOLIO_CHECK_LAYOUT").is_some() {
        for id in ["solid", "hwp"] {
            handle.update(cx, |d, w, cx| d.mount(id, Source::New, false, w, cx))??;
            capture(handle, cx, out, id).await?;
            check_active_tab(handle, cx)?;
        }
        interactions::click(handle, cx, "menu-button")?;
        ensure!(
            handle.read_with(cx, |d, _| d.menu.is_some())?,
            "메뉴 열기 실패"
        );
        capture(handle, cx, out, "hwp-menu").await?;
        interactions::shortcut(handle, cx, "escape")?;
        ensure!(
            handle.read_with(cx, |d, _| d.menu.is_none())?,
            "메뉴 닫기 실패"
        );
        interactions::click(handle, cx, "menu-button")?;
        interactions::click(handle, cx, "command-search")?;
        capture(handle, cx, out, "hwp-commands").await?;
        ensure!(
            handle.read_with(cx, |d, cx| d.menu.is_none()
                && d.pane().is_some_and(|p| p.read(cx).searching_commands()))?,
            "명령 찾기와 메뉴가 겹칩니다."
        );
        interactions::shortcut(handle, cx, "escape")?;
        handle.update(cx, |d, _, cx| {
            d.pane().unwrap().update(cx, |p, cx| {
                p.title = "변경 사항이 있는 이름이 아주 긴 편집 문서의 탭과 닫기 단추.hwpx".into();
                p.dirty = true;
                cx.notify();
            })
        })?;
        capture(handle, cx, out, "hwp-long").await?;
        check_active_tab(handle, cx)?;
        handle.update(cx, |d, w, cx| d.mount("word", Source::New, false, w, cx))??;
        settle(handle, cx).await?;
        interactions::shortcut(handle, cx, "ctrl-k")?;
        settle(handle, cx).await?;
        interactions::type_query(handle, "toolbar-size", cx)?;
        settle(handle, cx).await?;
        interactions::shortcut(handle, cx, "enter")?;
        capture(handle, cx, out, "word-size").await?;
        handle.read_with(cx, |d, cx| -> Result<()> {
            let p = d.pane().unwrap().read(cx);
            ensure!(
                p.editing().is_some() && !p.searching_commands(),
                "글자 크기 입력 초점 누락"
            );
            let index = p
                .frame
                .as_ref()
                .unwrap()
                .view
                .toolbar
                .iter()
                .position(|c| {
                    matches!(c,
                crate::studio::api::Control::Field{id,..} if id=="toolbar-size")
                })
                .context("입력란 누락")?;
            let bar = &p.toolbar_scroll;
            let item = bar.bounds_for_item(index).context("입력란 위치 누락")?;
            ensure!(
                bar.bounds().contains(&(item.center() + bar.offset())),
                "글자 크기 입력란이 가려졌습니다."
            );
            Ok(())
        })??;
        interactions::shortcut(handle, cx, "escape")?;
        interactions::click(handle, cx, "writing-panel")?;
        settle(handle, cx).await?;
        interactions::click(handle, cx, "command-search")?;
        capture(handle, cx, out, "word-panels").await?;
        ensure!(
            handle.read_with(cx, |d, _| d.writing.is_some())?,
            "글쓰기 창 누락"
        );
        interactions::locate(handle, cx, "start-recording")?;
        return Ok(());
    }
    let preferences = std::env::var_os("FOLIO_CHECK_PREFERENCES").is_some();
    if preferences {
        let initial = language::english();
        for english in [!initial, initial] {
            let (button, caption, name) = if english {
                ("lang-en", "Save", "home-english")
            } else {
                ("lang-ko", "저장", "home-korean")
            };
            interactions::click(handle, cx, button)?;
            ensure!(language::english() == english && language::tr("저장") == caption);
            capture(handle, cx, out, name).await?;
        }
        eprintln!("Folio GPUI home language switch and return OK");
        for (id, view) in [
            ("home-icons", home::View::Icons),
            ("home-list", home::View::List),
            ("home-tiles", home::View::Tiles),
        ] {
            interactions::click(handle, cx, id)?;
            ensure!(handle.read_with(cx, |d, _| d.launcher.view == view)?);
            capture(handle, cx, out, id).await?;
        }
        if std::env::var_os("FOLIO_CHECK_NARROW").is_none() {
            for visible in [false, true] {
                interactions::click(handle, cx, "home-tasks")?;
                ensure!(handle.read_with(cx, |d, _| d.launcher.tasks == visible)?);
                if !visible {
                    capture(handle, cx, out, "home-collapsed").await?;
                }
            }
        }
        interactions::click(handle, cx, "all-tools")?;
        ensure!(handle.read_with(cx, |d, _| d.chooser.is_some())?);
        capture(handle, cx, out, "home-search").await?;
        interactions::click(handle, cx, "back-home")?;
        ensure!(handle.read_with(cx, |d, _| d.chooser.is_none())?);
        eprintln!("Folio GPUI home views, tool search and return OK");
    }
    handle.update(cx, |d, w, cx| {
        d.show_chooser(chooser::List::Templates, w, cx)
    })?;
    capture(handle, cx, out, "templates").await?;
    for (id, kind) in [
        ("docx", Kind::Word),
        ("sheet", Kind::Sheet),
        ("slides", Kind::Slides),
        ("markdown", Kind::Markdown),
        ("hangul", Kind::Hwpx),
    ] {
        handle.update(cx, |d, w, cx| d.run(Command::New(kind), w, cx))?;
        capture(handle, cx, out, id).await?;
        check_active_tab(handle, cx)?;
        if std::env::var_os("FOLIO_CHECK_PRINT").is_some() {
            interactions::print_preview(handle, cx, out, id).await?;
        }
        if id == "markdown" {
            if std::env::var_os("FOLIO_CHECK_BUTTONS").is_some() {
                interactions::markdown(handle, cx, out).await?;
            }
            interactions::shortcut(handle, cx, "f10")?;
            interactions::shortcut(handle, cx, "right")?;
            ensure!(
                handle.read_with(cx, |d, _| d.menu.is_some())?,
                "편집 메뉴가 열리지 않았습니다."
            );
            capture(handle, cx, out, "markdown-menu").await?;
            interactions::shortcut(handle, cx, "escape")?;
            handle.update(cx, |d, w, cx| d.toggle_writing(w, cx))?;
            ensure!(
                handle.read_with(cx, |d, _| d.writing.is_some())?,
                "AI 글쓰기 패널이 열리지 않았습니다."
            );
            capture(handle, cx, out, "markdown-writing").await?;
            if preferences {
                // Opening an unconfigured panel must be local. Do not query
                // models, send text, read credentials or save a connection.
                interactions::click(handle, cx, "writing-settings")?;
                ensure!(handle.read_with(cx, |d, _| d.writing_settings_open())?);
                interactions::click(handle, cx, "Ollama")?;
                capture(handle, cx, out, "writing-settings").await?;
                interactions::click(handle, cx, "writing-dismiss")?;
                ensure!(handle.read_with(cx, |d, _| {
                    d.writing.is_some() && !d.writing_settings_open()
                })?);
                eprintln!("Folio GPUI local connection settings and cancel OK");
            }
            handle.update(cx, |d, w, cx| d.toggle_writing(w, cx))?;
        }
    }
    if let Some(path) = std::env::var_os("FOLIO_CHECK_LOADING") {
        interactions::loading(handle, out, cx, Path::new(&path)).await?;
    }
    let selected = std::env::var("FOLIO_CHECK_TOOLS").ok();
    for id in home::tools().filter(|id| {
        selected
            .as_ref()
            .is_none_or(|s| s.split(',').any(|k| k == *id))
    }) {
        handle.update(cx, |d, w, cx| d.mount(id, Source::New, false, w, cx))??;
        capture(handle, cx, out, id).await?;
        check_active_tab(handle, cx)?;
        tools::verify(handle, out, cx, id)
            .await
            .with_context(|| format!("{} 작업 확인", home::title(id)))?;
    }
    if std::env::var_os("FOLIO_CHECK_RECENT").is_some() {
        let selected = handle.read_with(cx, |d, _| d.active)?;
        interactions::shortcut(handle, cx, "ctrl-shift-o")?;
        capture(handle, cx, out, "recent").await?;
        ensure!(
            handle.read_with(cx, |d, _| d.chooser.is_some())?,
            "최근 문서 검색 열기 실패"
        );
        interactions::shortcut(handle, cx, "escape")?;
        draw(handle, cx)?;
        ensure!(
            handle.read_with(cx, |d, _| d.chooser.is_none() && d.active == selected)?,
            "최근 문서 창에서 복귀 실패"
        );
    }
    if let Some(path) = std::env::var_os("FOLIO_CHECK_DESIGN") {
        handle.update(cx, |d, w, cx| {
            d.mount("solid", Source::File(path.into()), false, w, cx)
        })??;
        capture(handle, cx, out, "solid-input").await?;
        if std::env::var_os("FOLIO_CHECK_SEQUENCES").is_some() {
            interactions::sequences(handle, cx, out).await?;
        }
        if std::env::var_os("FOLIO_CHECK_INSPECTOR").is_some() {
            tools::inspector(handle, out, cx).await?;
        }
        handle.update(cx, |d, w, cx| d.finish(After::Close, w, cx))?;
    }
    handle.update(cx, |d, w, cx| d.switch(Some(0), w, cx))?;
    draw(handle, cx)?;
    ensure!(
        handle.read_with(cx, |d, cx| d.current().is_some_and(|e| e
            .read(cx)
            .buffer
            .doc
            .kind
            == Kind::Word))?,
        "문서 탭 상태가 바뀌었습니다."
    );
    Ok(())
}

pub fn check(handle: Handle, out: PathBuf, cx: &mut App) {
    cx.spawn(async move |cx| {
        // A deliberately hidden window qualifies for App Nap even in the
        // middle of a render. Mark just the verification run as active work.
        #[cfg(target_os = "macos")]
        let activity = objc2_foundation::NSProcessInfo::processInfo()
            .beginActivityWithOptions_reason(
                objc2_foundation::NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                objc2_foundation::ns_string!("Verify Folio GPUI input and rendering"),
            );
        let result = exercise(handle, &out, cx).await;
        #[cfg(target_os = "macos")]
        // SAFETY: This is the token from the matching begin call above, ended once.
        unsafe {
            objc2_foundation::NSProcessInfo::processInfo().endActivity(&activity);
        }
        if let Err(error) = result {
            eprintln!("Folio native check FAILED {error:#}");
            std::process::exit(1);
        }
        eprintln!("Folio native check OK");
        cx.update(|cx| cx.quit());
    })
    .detach();
}
