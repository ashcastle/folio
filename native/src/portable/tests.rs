use super::*;
use gpui::{ExternalPaths, FileDropEvent, TestAppContext, VisualTestContext, point, size};

fn redraw(cx: &mut VisualTestContext) {
    cx.run_until_parked();
    cx.update(|w, cx| w.draw(cx).clear(cx));
    cx.run_until_parked();
}

fn setup(cx: &mut TestAppContext) -> (Entity<Portable>, &mut VisualTestContext) {
    let (view, cx) = cx.add_window_view(|w, cx| {
        let mut desk = Portable::new(vec![], w, cx);
        desk.history = History::default();
        desk
    });
    redraw(cx);
    (view, cx)
}

#[gpui::test]
fn closing_or_quitting_during_project_restore_waits_for_the_worker(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    for after in [After::Close, After::Quit] {
        let (desk, cx) = setup(cx);
        let project =
            recovery::Project::create_in(dir.path(), "ani", "복구할 작업", "ofani").unwrap();
        // Hold the UI turn until after Close. Worker notifications are
        // asynchronous, so this reproduces the race without a timed sleep.
        desk.update_in(cx, |d, w, cx| {
            d.mount("ani", Source::Recovery(project), false, w, cx)
                .unwrap();
            d.close(after, w, cx);
            assert!(d.waiting == Some(after) && d.busy);
            assert!(d.tabs[0].dirty(cx) && d.tabs[0].pending(cx));
            // The GPUI test scheduler accepts wakeups only from this thread.
            // Disconnect the fixture before the GUI can start awaiting the
            // real worker, which may finish after the test context is gone.
            d.active = None;
            d.tabs.pop().unwrap().clear(cx);
        });
        cx.run_until_parked();
    }
}

#[gpui::test]
fn tabs_keyboard_editing_dirty_cancel_save_and_reopen(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("편집.md");
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b enter c d");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "ab\ncd"
    );
    cx.simulate_keystrokes("ctrl-n");
    redraw(cx);
    cx.simulate_keystrokes("e f ctrl-tab");
    redraw(cx);
    assert_eq!(desk.read_with(cx, |d, _| d.active), Some(0));
    cx.simulate_keystrokes("ctrl-w");
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("취소");
    redraw(cx);
    assert_eq!(desk.read_with(cx, |d, _| d.tabs.len()), 2);
    cx.simulate_keystrokes("ctrl-s");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| Some(path.clone()));
    redraw(cx);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "ab\ncd");
    cx.simulate_keystrokes("ctrl-w");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "ef"
    );
    cx.simulate_keystrokes("ctrl-o");
    assert!(cx.did_prompt_for_paths());
    cx.simulate_path_prompt_response(|_| Some(vec![path]));
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "ab\ncd"
    );
    assert!(!cx.simulate_close());
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("취소");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "ef"
    );
}

#[gpui::test]
fn query_input_searches_without_polluting_document_or_undo(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b a b ctrl-f");
    redraw(cx);
    cx.simulate_keystrokes("a b enter");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.text(), "abab");
        assert_eq!(b.selection.range(), 0..2);
    });
    cx.simulate_keystrokes("enter escape");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(d.query.is_none());
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.selection.range(), 2..4);
    });
    cx.simulate_keystrokes("ctrl-b");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.text(), "ab**ab**");
        assert_eq!(&b.text()[b.selection.range()], "ab");
    });
    cx.simulate_keystrokes("ctrl-z ctrl-z");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.current().unwrap().read(cx).buffer.text(), "aba");
    });
}

// GPUI records debug selectors in debug test builds only.
#[cfg(debug_assertions)]
#[gpui::test]
fn toolbar_clicks_reach_the_document_and_open_menus_at_minimum_width(cx: &mut TestAppContext) {
    fn click(cx: &mut VisualTestContext, id: &'static str, width: f32, height: f32) {
        let bounds = cx
            .debug_bounds(id)
            .unwrap_or_else(|| panic!("Missing {id}"));
        let center = bounds.center();
        assert!(
            center.x >= px(0.)
                && center.x < px(width)
                && center.y >= px(0.)
                && center.y < px(height),
            "{id}: {bounds:?}"
        );
        cx.simulate_click(center, Default::default());
        redraw(cx);
    }
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b ctrl-a");
    redraw(cx);
    for (width, height) in [(1180., 784.), (625., 380.)] {
        cx.simulate_resize(size(px(width), px(height)));
        redraw(cx);
        for id in ["menu-button", "writing-panel"] {
            let b = cx.debug_bounds(id).unwrap();
            assert_eq!(b.size.height, px(28.));
            assert_eq!(b.size.width <= px(26.), width < 900.);
            assert!(b.bottom() <= px(38.));
        }
        click(cx, "doc-bold", width, height);
        desk.read_with(cx, |d, cx| {
            assert_eq!(d.current().unwrap().read(cx).buffer.text(), "**ab**")
        });
        click(cx, "doc-undo", width, height);
        desk.read_with(cx, |d, cx| {
            assert_eq!(d.current().unwrap().read(cx).buffer.text(), "ab")
        });
        click(cx, "menu-button", width, height);
        click(cx, "menu-보기", width, height);
        assert!(desk.read_with(cx, |d, _| d.menu.is_some()));
        click(cx, "item-읽기", width, height);
        assert!(desk.read_with(cx, |d, cx| d.menu.is_none()
            && d.current().unwrap().read(cx).reading));
        click(cx, "doc-edit", width, height);
        assert!(desk.read_with(cx, |d, cx| !d.current().unwrap().read(cx).reading));
        click(cx, "writing-panel", width, height);
        assert!(desk.read_with(cx, |d, _| d.writing.is_some()));
        click(cx, "writing-panel", width, height);
        assert!(desk.read_with(cx, |d, _| d.writing.is_none()));
        cx.simulate_keystrokes("ctrl-a");
        redraw(cx);
    }
}

#[cfg(debug_assertions)]
#[gpui::test]
fn compact_english_menu_reaches_last_command_and_dismisses(cx: &mut TestAppContext) {
    language::in_english(|| {
        let (desk, cx) = setup(cx);
        cx.simulate_resize(size(px(625.), px(380.)));
        cx.simulate_keystrokes("ctrl-t");
        redraw(cx);
        let button = cx.debug_bounds("menu-button").unwrap().center();
        cx.simulate_click(button, Default::default());
        redraw(cx);
        desk.update_in(cx, |d, w, cx| {
            assert!(d.current().unwrap().read(cx).focus.is_focused(w));
        });
        let file = cx.debug_bounds("menu-파일").unwrap();
        let help = cx.debug_bounds("menu-도움말").unwrap();
        let first = cx.debug_bounds("item-새 Word 문서").unwrap();
        assert!(file.top() >= px(38.) && help.bottom() <= px(380.));
        assert!(help.top() > file.bottom() && file.right() < first.left());
        assert!(first.right() <= px(625.));
        cx.simulate_keystrokes("up");
        redraw(cx);
        let last = cx.debug_bounds("item-시작 화면").unwrap();
        assert!(last.top() >= px(38.) && last.bottom() <= px(380.));
        // A fresh command list must not inherit the previous scroll offset.
        cx.simulate_click(help.center(), Default::default());
        redraw(cx);
        let shortcuts = cx.debug_bounds("item-키보드 단축키").unwrap();
        assert_eq!(shortcuts.top(), first.top());
        cx.simulate_click(button, Default::default());
        redraw(cx);
        assert!(desk.read_with(cx, |d, _| d.menu.is_none()));
        cx.simulate_keystrokes("f10");
        redraw(cx);
        cx.simulate_click(point(px(601.), px(170.)), Default::default());
        redraw(cx);
        assert!(desk.read_with(cx, |d, _| d.menu.is_none()));
        desk.update_in(cx, |d, w, cx| {
            assert!(d.current().unwrap().read(cx).focus.is_focused(w));
        });
        cx.simulate_keystrokes("f10 f10 a");
        redraw(cx);
        desk.read_with(cx, |d, cx| {
            assert_eq!(d.current().unwrap().read(cx).buffer.text(), "a")
        });
    });
}

#[gpui::test]
fn menu_navigation_and_markdown_read_mode_preserve_text_and_undo(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_resize(size(px(625.), px(380.)));
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b f10");
    redraw(cx);
    assert!(desk.read_with(cx, |d, _| d.menu.is_some()));
    // Exercise every top-level menu, including the studio launch icons.
    for _ in 0..8 {
        cx.simulate_keystrokes("right");
        redraw(cx);
    }
    cx.simulate_keystrokes("escape");
    redraw(cx);
    assert!(desk.read_with(cx, |d, _| d.menu.is_none()));
    cx.simulate_keystrokes("f10 right right down down down down down enter");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(d.menu.is_none());
        assert!(d.current().unwrap().read(cx).reading);
    });
    cx.simulate_keystrokes("z");
    redraw(cx);
    desk.update_in(cx, |d, w, cx| {
        let e = d.current().unwrap().read(cx);
        assert_eq!(e.buffer.text(), "ab");
        d.run(Command::Markdown(MarkdownView::Edit), w, cx);
    });
    redraw(cx);
    cx.simulate_keystrokes("c");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let e = d.current().unwrap().read(cx);
        assert!(!e.reading && e.preview.is_none());
        assert_eq!(e.buffer.text(), "abc");
    });
    cx.simulate_keystrokes("ctrl-z");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.current().unwrap().read(cx).buffer.text(), "ab")
    });
}

#[gpui::test]
fn markdown_preview_follows_tab_and_resizes(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_resize(size(px(1000.), px(700.)));
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b ctrl-a ctrl-i");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let e = d.current().unwrap().read(cx);
        assert!(e.preview.is_some());
        assert_eq!(e.buffer.text(), "*ab*");
    });
    cx.simulate_resize(size(px(625.), px(380.)));
    redraw(cx);
    cx.simulate_keystrokes("ctrl-shift-v");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(d.current().unwrap().read(cx).preview.is_none());
    });
    cx.simulate_keystrokes("ctrl-shift-v ctrl-n");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(d.current().unwrap().read(cx).preview.is_none());
    });
    cx.simulate_keystrokes("ctrl-tab");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(d.current().unwrap().read(cx).preview.is_some());
    });
}

#[gpui::test]
fn dropping_files_on_home_and_editor_preserves_unsaved_work(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("초안.md");
    let other = dir.path().join("첨부.txt");
    std::fs::write(&path, "문서").unwrap();
    std::fs::write(&other, "메모").unwrap();
    let (desk, cx) = setup(cx);
    let position = point(px(150.), px(155.));
    let drop_paths = |cx: &mut VisualTestContext, files: Vec<PathBuf>| {
        cx.simulate_event(FileDropEvent::Entered {
            position,
            paths: ExternalPaths(files.into_iter().collect()),
        });
        redraw(cx);
        cx.simulate_event(FileDropEvent::Pending { position });
        cx.simulate_event(FileDropEvent::Submit { position });
        cx.simulate_event(FileDropEvent::Ended);
        redraw(cx);
    };
    drop_paths(cx, vec![path.clone()]);
    desk.read_with(cx, |d, _| assert_eq!(d.active, Some(0), "{}", d.status));
    cx.simulate_keystrokes("end a");
    redraw(cx);
    drop_paths(cx, vec![other, path.clone()]);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.tabs.len(), 2, "{}", d.status);
        assert_eq!(d.active, Some(0));
        let buffer = &d.current().unwrap().read(cx).buffer;
        assert!(buffer.doc.dirty());
        assert_eq!(buffer.text(), "문서a");
    });
    cx.simulate_keystrokes("ctrl-w");
    cx.simulate_prompt_answer("저장");
    redraw(cx);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "문서a");
    assert_eq!(desk.read_with(cx, |d, _| d.tabs.len()), 1);
}

#[gpui::test]
fn sheet_navigation_undo_and_narrow_layout(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_resize(size(px(625.), px(380.)));
    desk.update_in(cx, |d, w, cx| {
        d.home_action(Action::New(Kind::Sheet), w, cx)
    });
    redraw(cx);
    cx.simulate_keystrokes("a tab b enter c");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.doc.fields[0].value.as_ref(), "a");
        assert_eq!(b.doc.fields[1].value.as_ref(), "b");
        assert_eq!(b.index, 9);
        assert_eq!(b.text(), "c");
    });
    cx.simulate_keystrokes("ctrl-z");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        ""
    );
    cx.simulate_keystrokes("ctrl-y");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "c"
    );
}

#[gpui::test]
fn composing_hangul_survives_tab_switch_save_and_undo(cx: &mut TestAppContext) {
    use gpui::EntityInputHandler;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("한글");
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-n");
    redraw(cx);
    let first = desk.read_with(cx, |d, _| d.current().unwrap().clone());
    first.update_in(cx, |editor, w, cx| {
        for syllable in ["ㅎ", "하", "한"] {
            editor.replace_and_mark_text_in_range(None, syllable, Some(0..1), w, cx);
        }
        assert_eq!(editor.marked_text_range(w, cx), Some(0..1));
    });
    redraw(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("ctrl-tab");
    redraw(cx);
    cx.simulate_keystrokes("a");
    redraw(cx);
    first.read_with(cx, |e, _| {
        assert!(e.buffer.marked.is_none());
        assert_eq!(e.buffer.text(), "한a");
    });
    cx.simulate_keystrokes("ctrl-z ctrl-z");
    redraw(cx);
    first.read_with(cx, |e, _| assert!(e.buffer.text().is_empty()));
    cx.simulate_keystrokes("ctrl-y ctrl-s");
    cx.simulate_new_path_selection(|_| Some(path.clone()));
    redraw(cx);
    let saved = Document::open(&path.with_extension("txt")).unwrap();
    assert_eq!(&*saved.fields[0].value, "한");
}

#[gpui::test]
fn tab_request_during_save_runs_once_and_only_after_success(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("먼저 저장.md");
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t a ctrl-s ctrl-t");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| None);
    redraw(cx);
    assert_eq!(desk.read_with(cx, |d, _| d.tabs.len()), 1);
    cx.simulate_keystrokes("ctrl-s ctrl-t");
    cx.simulate_new_path_selection(|_| Some(path.clone()));
    redraw(cx);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "a");
    desk.read_with(cx, |d, _| {
        assert_eq!(d.tabs.len(), 2);
        assert_eq!(d.active, Some(1));
        assert!(d.after_save.is_none());
    });
}

#[gpui::test]
fn quitting_during_save_still_checks_remaining_dirty_tabs(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("두 번째.txt");
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a ctrl-n");
    redraw(cx);
    cx.simulate_keystrokes("b ctrl-s ctrl-q");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| Some(path.clone()));
    redraw(cx);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "b");
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("취소");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.tabs.len(), 1);
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.text(), "a");
        assert!(b.doc.dirty());
    });
    cx.simulate_keystrokes("ctrl-q");
    cx.simulate_prompt_answer("저장");
    cx.run_until_parked();
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_new_path_selection(|_| None);
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert!(!d.busy && d.after_save.is_none());
        let b = &d.current().unwrap().read(cx).buffer;
        assert!(b.doc.dirty() && b.doc.path.is_none());
        assert_eq!(b.text(), "a");
    });
    let final_path = dir.path().join("첫 번째.md");
    cx.simulate_keystrokes("ctrl-q");
    cx.simulate_prompt_answer("저장");
    cx.run_until_parked();
    cx.simulate_new_path_selection(|_| Some(final_path.clone()));
    cx.run_until_parked();
    assert!(cx.windows().is_empty());
    assert_eq!(std::fs::read_to_string(final_path).unwrap(), "a");
}

fn write_two_sheets(path: &Path) -> Result<()> {
    use zip::{ZipWriter, write::SimpleFileOptions};
    let mut zip = ZipWriter::new(std::fs::File::create(path)?);
    let worksheet = r#"<worksheet><sheetData><row r="1"><c r="A1"/><c r="B1"/></row><row r="2"><c r="B2"/></row></sheetData></worksheet>"#;
    for (name, body) in [
        ("[Content_Types].xml", "<Types/>"),
        (
            "xl/workbook.xml",
            r#"<workbook xmlns:r="urn:relationships"><sheets><sheet name="회의" r:id="rId2"/><sheet name="견적" r:id="rId1"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>"#,
        ),
        ("xl/worksheets/sheet1.xml", worksheet),
        ("xl/worksheets/sheet2.xml", worksheet),
    ] {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(body.as_bytes())?;
    }
    zip.finish()?;
    Ok(())
}

#[gpui::test]
fn blocked_legacy_files_show_native_guidance_before_opening_a_tool(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("보호된 문서.DOC");
    let original = br"{\rtf1\ansi\object blocked}";
    std::fs::write(&path, original).unwrap();
    let (desk, cx) = setup(cx);
    desk.update_in(cx, |d, w, cx| {
        d.load(
            vec![
                path.clone(),
                dir.path().join("발표.PPT"),
                dir.path().join("도표.odp"),
            ],
            w,
            cx,
        )
    });
    redraw(cx);
    assert!(cx.has_pending_prompt());
    desk.read_with(cx, |d, _| {
        assert!(d.tabs.is_empty());
        assert!(!d.busy);
        assert!(
            d.status.contains(crate::native_conversion::PROTECTED),
            "{}",
            d.status
        );
        #[cfg(not(target_os = "macos"))]
        assert_eq!(d.status.matches("PPTX").count(), 2);
        #[cfg(target_os = "macos")]
        assert!(d.status.contains("발표.PPT") && d.status.contains("도표.odp"));
    });
    cx.simulate_prompt_answer("확인");
    redraw(cx);
    assert_eq!(std::fs::read(&path).unwrap(), original);
}

#[gpui::test]
fn reopening_a_workbook_switches_to_its_unsaved_tab_without_reparsing(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("두 시트.xlsx");
    std::fs::create_dir(dir.path().join("nested")).unwrap();
    let alias = dir.path().join("nested").join("..").join("두 시트.xlsx");
    write_two_sheets(&source).unwrap();
    let (desk, cx) = setup(cx);
    desk.update_in(cx, |d, w, cx| d.load_as(vec![source.clone()], true, w, cx));
    redraw(cx);
    cx.simulate_keystrokes("ctrl-pagedown a ctrl-t");
    redraw(cx);
    // An external rewrite would fail the package parser. Reopening the
    // current tab is safe; the normal save-time revision guard still applies.
    std::fs::write(&source, b"external change").unwrap();
    desk.update_in(cx, |d, w, cx| d.load(vec![alias], w, cx));
    redraw(cx);
    assert!(!cx.has_pending_prompt());
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.tabs.len(), 2);
        assert_eq!(d.active, Some(0));
        let buffer = &d.current().unwrap().read(cx).buffer;
        assert_eq!(buffer.doc.fields[buffer.index].label, "견적 · A1");
        assert!(buffer.doc.dirty());
        assert_eq!(buffer.text(), "a");
    });
    cx.simulate_keystrokes("ctrl-s");
    redraw(cx);
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("확인");
    assert_eq!(std::fs::read(source).unwrap(), b"external change");
}

#[gpui::test]
fn later_edits_on_multiple_sheets_abort_quit_and_save_to_the_correct_copy(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("원본.xlsx");
    let copy = dir.path().join("사본.xlsx");
    write_two_sheets(&source).unwrap();
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-alt-o");
    cx.simulate_path_prompt_response(|_| Some(vec![source.clone()]));
    redraw(cx);
    cx.simulate_keystrokes("a tab b enter c ctrl-pagedown d tab e ctrl-pageup");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.doc.fields[b.index].label, "회의 · B2");
        assert_eq!(b.text(), "c");
    });
    cx.simulate_keystrokes("ctrl-shift-s");
    assert!(cx.did_prompt_for_new_path());
    cx.simulate_keystrokes("ctrl-pagedown f ctrl-pageup g ctrl-q");
    cx.simulate_new_path_selection(|_| Some(copy.clone()));
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.doc.fields[4].label, "견적 · B1");
        assert_eq!(&*b.doc.fields[4].value, "f");
        assert_eq!(b.text(), "g");
        assert!(b.doc.dirty());
        assert!(!d.busy && d.after_save.is_none());
    });
    let snapshot = Document::open(&copy).unwrap();
    assert_eq!(&*snapshot.fields[2].value, "c");
    assert_eq!(&*snapshot.fields[4].value, "e");
    cx.simulate_keystrokes("ctrl-s");
    redraw(cx);
    let final_copy = Document::open(&copy).unwrap();
    assert_eq!(&*final_copy.fields[2].value, "g");
    assert_eq!(&*final_copy.fields[4].value, "f");
    let original = Document::open(&source).unwrap();
    assert!(original.fields.iter().all(|f| f.value.is_empty()));
}

#[gpui::test]
fn conflicting_tab_save_and_external_write_cannot_discard_either_revision(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("열린 문서.txt");
    let second = dir.path().join("두 번째 사본.txt");
    let incoming = dir.path().join("별도 문서.txt");
    std::fs::write(&first, "원본").unwrap();
    std::fs::write(&incoming, "나중에 열기").unwrap();
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-o");
    cx.simulate_path_prompt_response(|_| Some(vec![first.clone()]));
    redraw(cx);
    cx.simulate_keystrokes("end a ctrl-n");
    redraw(cx);
    cx.simulate_keystrokes("b ctrl-s");
    cx.simulate_new_path_selection(|_| Some(first.clone()));
    redraw(cx);
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("확인");
    redraw(cx);
    assert_eq!(std::fs::read_to_string(&first).unwrap(), "원본");
    desk.read_with(cx, |d, cx| {
        assert!(d.tabs.iter().all(|t| t.dirty(cx)));
        assert_eq!(d.current().unwrap().read(cx).buffer.text(), "b");
    });
    cx.simulate_keystrokes("ctrl-s");
    desk.update_in(cx, |d, w, cx| d.load(vec![incoming.clone()], w, cx));
    cx.simulate_new_path_selection(|_| Some(second.clone()));
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.tabs.len(), 3);
        assert!(d.queued.is_empty());
        assert_eq!(d.current().unwrap().read(cx).buffer.text(), "나중에 열기");
    });
    assert_eq!(std::fs::read_to_string(second).unwrap(), "b");
    std::fs::write(&first, "다른").unwrap();
    cx.simulate_keystrokes("ctrl-tab");
    redraw(cx);
    cx.simulate_keystrokes("ctrl-s");
    redraw(cx);
    assert!(cx.has_pending_prompt());
    cx.simulate_prompt_answer("확인");
    redraw(cx);
    assert_eq!(std::fs::read_to_string(first).unwrap(), "다른");
    desk.read_with(cx, |d, cx| {
        let b = &d.current().unwrap().read(cx).buffer;
        assert_eq!(b.text(), "원본a");
        assert!(b.doc.dirty());
    });
}

#[gpui::test]
fn recovery_prompt_can_be_cancelled_and_a_recovered_file_always_uses_save_as(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let pending = dir.path().join("recovery");
    let original = dir.path().join("원본.md");
    std::fs::write(&original, "처음").unwrap();
    let mut doc = Document::open(&original).unwrap();
    doc.update(0, "중단된 문서".to_owned());
    let draft = recovery::test_entry(&pending, &doc);
    let (desk, cx) = setup(cx);
    desk.update_in(cx, |d, w, cx| {
        d.history.drafts.push(draft);
        d.home_action(Action::Recover(0), w, cx);
    });
    cx.simulate_prompt_answer("취소");
    redraw(cx);
    assert_eq!(desk.read_with(cx, |d, _| d.history.drafts.len()), 1);
    desk.update_in(cx, |d, w, cx| d.home_action(Action::Recover(0), w, cx));
    cx.simulate_prompt_answer("복구본 열기");
    redraw(cx);
    assert!(desk.read_with(cx, |d, cx| {
        let doc = &d.current().unwrap().read(cx).buffer.doc;
        doc.path.is_none() && doc.dirty() && d.history.drafts.is_empty()
    }));
    cx.simulate_keystrokes("ctrl-s");
    assert!(cx.did_prompt_for_new_path());
    let output = dir.path().join("별도 사본.md");
    cx.simulate_new_path_selection(|_| Some(output.clone()));
    redraw(cx);
    assert_eq!(std::fs::read_to_string(original).unwrap(), "처음");
    assert_eq!(std::fs::read_to_string(output).unwrap(), "중단된 문서");
    assert_eq!(std::fs::read_dir(pending).unwrap().count(), 0);
}

#[gpui::test]
fn prompt_keyboard_preserves_action_indices_and_restores_focus(cx: &mut TestAppContext) {
    let (_desk, cx) = setup(cx);
    cx.update(|_, cx| prompt::install(cx));
    for (keys, expected) in [
        ("enter", 0),
        ("tab enter", 1),
        ("shift-tab escape", 1),
        ("right right enter", 2),
        ("left space", 2),
    ] {
        let (focus, mut result) = cx.update(|w, cx| {
            let focus = w.focused(cx).unwrap();
            let result = w.prompt(
                PromptLevel::Info,
                "한글 문서를 복구할까요?",
                Some("저장하지 않은 변경 사항을 확인하세요."),
                &[
                    gpui::PromptButton::ok("열기"),
                    gpui::PromptButton::cancel("취소"),
                    gpui::PromptButton::new("삭제"),
                ],
                cx,
            );
            (focus, result)
        });
        redraw(cx);
        cx.simulate_keystrokes(keys);
        redraw(cx);
        assert_eq!(result.try_recv().unwrap(), Some(expected), "{keys}");
        cx.update(|w, _| {
            assert!(!w.has_active_prompt());
            assert!(focus.is_focused(w));
        });
    }
}

#[gpui::test]
fn large_text_pages_keep_input_bounds_and_undo_across_the_whole_document(cx: &mut TestAppContext) {
    use gpui::{Bounds, EntityInputHandler};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("긴 파일.txt");
    let source = "123 가격표 🍊\n".repeat(8192) + "마지막";
    std::fs::write(&path, &source).unwrap();
    let (desk, cx) = setup(cx);
    desk.update_in(cx, |desk, w, cx| {
        desk.add(Document::open(&path).unwrap(), w, cx).unwrap()
    });
    redraw(cx);
    let view = desk.read_with(cx, |d, _| d.current().unwrap().clone());
    for key in ["ctrl-end", "ctrl-home", "ctrl-end"] {
        cx.simulate_keystrokes(key);
        redraw(cx);
        redraw(cx);
        let at = if key == "ctrl-end" {
            source.encode_utf16().count()
        } else {
            0
        };
        view.update_in(cx, |editor, w, cx| {
            let caret = editor
                .bounds_for_range(at..at, Bounds::default(), w, cx)
                .expect("caret in measured item");
            assert!(
                caret.top() >= px(0.) && caret.top() < w.viewport_size().height,
                "{key} {caret:?}"
            );
            assert_eq!(
                editor.character_index_for_point(caret.center(), w, cx),
                Some(at)
            );
        });
    }
    view.update_in(cx, |editor, w, cx| {
        for syllable in ["ㅎ", "하", "한"] {
            editor.replace_and_mark_text_in_range(None, syllable, Some(0..1), w, cx);
        }
        editor.commit_composition(w, cx);
    });
    redraw(cx);
    cx.simulate_keystrokes("ctrl-s");
    redraw(cx);
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        source.clone() + "한"
    );
    cx.simulate_keystrokes("ctrl-a x");
    redraw(cx);
    view.read_with(cx, |editor, _| assert_eq!(editor.buffer.text(), "x"));
    cx.simulate_keystrokes("ctrl-z");
    redraw(cx);
    view.read_with(cx, |editor, _| {
        assert_eq!(editor.buffer.text(), source.clone() + "한")
    });
}

#[gpui::test]
fn masked_inspector_handles_ime_and_unicode_without_exposing_plaintext(cx: &mut TestAppContext) {
    use gpui::EntityInputHandler;
    let doc = Document::blank(Kind::Text, 0).unwrap();
    let (field, cx) = cx.add_window_view(|_, cx| {
        let mut input = Editor::search_field(doc, cx);
        input.mask();
        input
    });
    field.update_in(cx, |editor, w, cx| {
        editor.focus_query(None, w, cx);
        editor.replace_text_in_range(None, "a💾", w, cx);
        for s in ["ㅎ", "하", "한"] {
            editor.replace_and_mark_text_in_range(None, s, Some(1..1), w, cx);
        }
        editor.unmark_text(w, cx);
        let mut actual = None;
        assert_eq!(
            editor.text_for_range(0..3, &mut actual, w, cx).as_deref(),
            Some("•••")
        );
        assert_eq!(actual, Some(0..3));
        editor.replace_text_in_range(Some(1..2), "🔐!", w, cx);
        editor.replace_text_in_range(None, "\n", w, cx);
        assert_eq!(editor.buffer.text(), "••••");
        cx.write_to_clipboard(gpui::ClipboardItem::new_string("그대로".into()));
    });
    redraw(cx);
    cx.simulate_keystrokes("ctrl-a ctrl-c ctrl-x ctrl-z ctrl-y end backspace");
    redraw(cx);
    field.update_in(cx, |editor, _, cx| {
        assert_eq!(
            cx.read_from_clipboard()
                .and_then(|item| item.text())
                .as_deref(),
            Some("그대로")
        );
        assert_eq!(editor.buffer.text(), "•••");
        assert_eq!(editor.take_value(), "a🔐!");
        assert!(editor.buffer.text().is_empty());
        assert!(editor.take_value().is_empty());
    });
    field.update_in(cx, |editor, w, cx| {
        // Reuse a masked connection field after taking the previous value.
        editor.replace_text_in_range(None, &"a".repeat(16_384), w, cx);
        editor.replace_text_in_range(Some(0..3), "한", w, cx);
        editor.replace_text_in_range(None, "x", w, cx);
        assert_eq!(editor.take_value(), format!("한{}", "a".repeat(16_381)));
        assert!(editor.buffer.text().is_empty());
    });
}

#[gpui::test]
fn find_replace_toolbar_and_keyboard_keep_one_document_undo(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_resize(size(px(620.), px(428.)));
    cx.simulate_keystrokes("ctrl-t a b a ctrl-f a tab z");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.query.as_ref().unwrap().read(cx).buffer.text(), "a");
        assert_eq!(d.replacement.as_ref().unwrap().read(cx).buffer.text(), "z");
    });
    cx.simulate_keystrokes("ctrl-enter escape");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.current().unwrap().read(cx).buffer.text(), "zbz");
        assert!(d.query.is_none() && d.replacement.is_none());
    });
    cx.simulate_keystrokes("ctrl-z");
    redraw(cx);
    assert_eq!(
        desk.read_with(cx, |d, cx| d
            .current()
            .unwrap()
            .read(cx)
            .buffer
            .text()
            .to_owned()),
        "aba"
    );
}
#[gpui::test]
fn recent_search_uses_path_words_keyboard_and_keeps_the_previous_tab(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let dir = dir.path().canonicalize().unwrap();
    let alpha = dir.join("blue-first.md");
    let nested = dir.join("review");
    std::fs::create_dir(&nested).unwrap();
    let beta = nested.join("blue-final.txt");
    std::fs::write(&alpha, "alpha").unwrap();
    std::fs::write(&beta, "beta").unwrap();
    let (desk, cx) = setup(cx);
    desk.update(cx,|d,_|{
        d.history.entries=[&alpha,&beta].into_iter().map(|path|
            serde_json::from_value(serde_json::json!({"path":path,"name":path.file_name().unwrap().to_str().unwrap(),"time":1})).unwrap()
        ).collect();
    });
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("a b ctrl-shift-o");
    redraw(cx);
    assert!(desk.read_with(cx, |d, _| d.chooser.is_some()));
    cx.simulate_keystrokes("down escape");
    redraw(cx);
    assert!(desk.read_with(cx, |d, cx| d.active == Some(0)
        && d.tabs[0].dirty(cx)
        && d.chooser.is_none()));
    cx.simulate_keystrokes("ctrl-shift-o");
    redraw(cx);
    cx.simulate_keystrokes("r e v i e w space t x t enter");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.active, Some(1));
        assert_eq!(d.tabs[1].path(cx), Some(beta.as_path()));
        assert!(d.tabs[0].dirty(cx));
    });
    cx.simulate_keystrokes("ctrl-shift-o");
    redraw(cx);
    cx.simulate_keystrokes("down enter");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        assert_eq!(d.tabs.len(), 2);
        assert_eq!(d.tabs[1].path(cx), Some(beta.as_path()));
        assert_eq!(d.active, Some(1));
    });
}

#[gpui::test]
fn in_window_file_menu_can_create_a_binary_hwp_and_keeps_hwpx_separate(cx: &mut TestAppContext) {
    let (desk, cx) = setup(cx);
    cx.simulate_keystrokes("ctrl-t");
    redraw(cx);
    cx.simulate_keystrokes("f10 down down enter");
    redraw(cx);
    desk.read_with(cx, |d, cx| {
        let doc = &d.current().unwrap().read(cx).buffer.doc;
        assert_eq!(doc.kind, Kind::Hwp);
        assert!(doc.bytes().unwrap().starts_with(&[0xd0, 0xcf, 0x11, 0xe0]));
        assert_eq!(d.tabs.len(), 2);
    });
}
