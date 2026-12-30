use super::*;
const SIZE: Size = Size {
    w: 820.,
    h: 540.,
    scale: 1.,
};
fn action(tab: &mut dyn Editor, id: &str) -> Result<()> {
    tab.event(Event::Action(id.into()))
        .with_context(|| id.to_owned())
}
fn value(tab: &mut dyn Editor, id: &str, text: &str) -> Result<()> {
    tab.event(Event::Value(id.into(), text.into()))
        .with_context(|| id.to_owned())
}
fn worker(f: fn() -> Result<()>) -> Result<()> {
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(f)?
        .join()
        .unwrap()
}
fn roundtrip(name: &str, tool: &mut dyn Editor, exports: &[&str]) -> Result<Box<dyn Editor>> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join(format!("한글 문서.{}", tool.extension()));
    let revision = tool.revision();
    tool.write(&path, "")?;
    assert!(std::fs::read(&path)?.starts_with(b"PK"));
    let mut second = open(name, Some(&path))?;
    assert_eq!(second.revision(), 0);
    second.view(SIZE)?;
    for &ext in exports {
        let output = temp.path().join(format!("변환.{ext}"));
        second
            .write(&output, ext)
            .with_context(|| format!("{name} export {ext}"))?;
        let data = std::fs::read(&output)?;
        assert!(
            match ext {
                "pdf" => data.starts_with(b"%PDF"),
                "png" => data.starts_with(b"\x89PNG"),
                "pptx" | "odt" => data.starts_with(b"PK"),
                "rtf" => data.starts_with(br"{\rtf"),
                _ => !data.is_empty(),
            },
            "{name} {ext}"
        );
    }
    assert_eq!(tool.revision(), revision);
    Ok(second)
}
#[test]
fn word_ime_typing_format_and_undo_save_point() -> Result<()> {
    worker(|| {
        let mut word = open("word", None)?;
        word.view(SIZE)?;
        assert!(word.text_input().is_some());
        value(&mut *word, "input", "서울")?;
        value(&mut *word, "input", " 보고서")?;
        let first = word.revision();
        assert!(first > 0);
        action(&mut *word, "select.all")?;
        assert_eq!(
            word.copy(false)?.as_deref().map(str::trim),
            Some("서울 보고서")
        );
        assert_eq!(word.revision(), first);
        action(&mut *word, "format.bold")?;
        word.view(SIZE)?;
        assert!(word.revision() > first);
        word.event(Event::Undo)?;
        assert_eq!(word.revision(), first);
        word.event(Event::Redo)?;
        let mut reopened = roundtrip("word", &mut *word, &["pdf", "txt", "rtf", "odt"])?;
        action(&mut *reopened, "select.all")?;
        assert_eq!(
            reopened.copy(false)?.as_deref().map(str::trim),
            Some("서울 보고서")
        );
        reopened.paste("새 문서\n한글 입력")?;
        reopened.view(SIZE)?;
        action(&mut *reopened, "insert.table")?;
        reopened.view(SIZE)?;
        action(&mut *reopened, "table.insertRowBelow")?;
        reopened.view(SIZE)?;
        Ok(())
    })
}

#[test]
fn word_typing_between_saves_advances_and_undo_is_exact() -> Result<()> {
    worker(|| {
        let temp = tempfile::tempdir()?;
        let mut word = open("word", None)?;
        value(&mut *word, "input", "a")?;
        let typed = word.revision();
        value(&mut *word, "input", "b")?;
        assert_ne!(word.revision(), typed);
        let saved = word.revision();
        word.write(&temp.path().join("word.docx"), "")?;
        value(&mut *word, "input", "한")?;
        assert_ne!(word.revision(), saved);
        word.event(Event::Undo)?;
        assert_eq!(word.revision(), saved);
        word.event(Event::Undo)?;
        assert_eq!(word.revision(), 0);
        Ok(())
    })
}

#[test]
fn deck_edit_text_graphics_transitions_and_save() -> Result<()> {
    worker(|| {
        let mut deck = open("deck", None)?;
        deck.view(SIZE)?;
        action(&mut *deck, "text")?;
        deck.view(SIZE)?;
        assert!(deck.text_input().is_some());
        value(&mut *deck, "input", "다음 발표")?;
        deck.view(SIZE)?;
        action(&mut *deck, "edit.selectAll")?;
        let text = deck.copy(false)?;
        ensure!(
            text.is_some_and(|s| s.contains("다음 발표")),
            "슬라이드 텍스트 복사 실패"
        );
        let saved = deck.revision();
        action(&mut *deck, "rect")?;
        deck.view(SIZE)?;
        assert!(deck.revision() > saved);
        deck.event(Event::Undo)?;
        assert_eq!(deck.revision(), saved);
        deck.event(Event::Redo)?;
        value(&mut *deck, "fill", "#4792dd")?;
        action(&mut *deck, "animation:fade")?;
        action(&mut *deck, "slide.new")?;
        action(&mut *deck, "transition:fade")?;
        value(&mut *deck, "notes", "한글 발표자 노트")?;
        action(&mut *deck, "show")?;
        let show = deck.view(SIZE)?;
        assert!(
            show.side
                .iter()
                .any(|c| matches!(c,Control::Note(s) if s=="한글 발표자 노트"))
        );
        action(&mut *deck, "stop")?;
        action(&mut *deck, "master")?;
        deck.view(SIZE)?;
        action(&mut *deck, "master")?;
        let mut reopened = roundtrip("deck", &mut *deck, &["pdf", "png", "pptx", "deckcraft"])?;
        let view = reopened.view(SIZE)?;
        assert!(view.status.contains("/ 2"));
        let temp = tempfile::tempdir()?;
        let output = temp.path().join("out.pptx");
        reopened.write(&output, "")?;
        let doc =
            deckcraft_engine::cmd::file::open_presentation("out.pptx", &std::fs::read(output)?)?;
        assert!(
            doc.slides[0]
                .shapes
                .iter()
                .any(|shape| shape.text.as_ref().is_some_and(|t| t.text() == "다음 발표"))
        );
        assert_eq!(doc.slides[1].notes_text(), "한글 발표자 노트");
        Ok(())
    })
}

#[test]
fn deck_drag_shapes_and_move_in_same_coordinates() -> Result<()> {
    worker(|| {
        let mut deck = open("deck", None)?;
        action(&mut *deck, "blank")?;
        action(&mut *deck, "tool.rect")?;
        deck.view(SIZE)?;
        let before = deck.revision();
        for (phase, at) in [
            (Phase::Down, [325., 167.]),
            (Phase::Move, [428., 258.]),
            (Phase::Up, [428., 258.]),
        ] {
            deck.event(Event::Pointer(Pointer {
                phase,
                at,
                button: Button::Left,
                clicks: 1,
                delta: [0.; 2],
                ctrl: false,
                alt: false,
                shift: false,
            }))?;
            deck.view(SIZE)?;
        }
        assert_ne!(before, deck.revision());
        deck.event(Event::Undo)?;
        assert_eq!(before, deck.revision());
        Ok(())
    })
}
