use super::*;

fn size() -> Size {
    Size {
        w: 850.,
        h: 670.,
        scale: 1.,
    }
}
fn input(phase: Phase, at: Point, clicks: usize) -> Event {
    Event::Pointer(Pointer {
        phase,
        button: Button::Left,
        at,
        delta: [0., 0.],
        clicks,
        shift: false,
        alt: false,
        ctrl: false,
    })
}
fn action(tab: &mut Tab, id: &str) -> Result<()> {
    tab.event(Event::Action(id.into()))
}
fn value(tab: &mut Tab, id: &str, v: &str) -> Result<()> {
    tab.event(Event::Value(id.into(), v.into()))
}
fn point(tab: &mut Tab, p: Point) -> Result<Point> {
    tab.view(size())?;
    Ok(tab.ready()?.viewport.screen(p))
}
fn drag(tab: &mut Tab, a: Point, b: Point) -> Result<()> {
    let from = point(tab, a)?;
    let to = point(tab, b)?;
    tab.event(input(Phase::Down, from, 1))?;
    tab.event(input(Phase::Move, to, 1))?;
    tab.event(input(Phase::Up, to, 1))
}
fn add(tab: &mut Tab, text: &str) -> Result<()> {
    action(tab, "text")?;
    assert_eq!(tab.take_focus().as_deref(), Some("text"));
    value(tab, "text", text)
}
fn wait_search(tab: &mut Tab) -> Result<()> {
    for _ in 0..100 {
        if tab.ready()?.search.scan.is_none() {
            return Ok(());
        }
        tab.event(Event::Tick)?;
    }
    bail!("search did not finish")
}
fn image(view: View) -> Arc<image::RgbaImage> {
    view.scene
        .marks
        .into_iter()
        .find_map(|m| {
            if let Mark::Image(_, i) = m {
                Some(i)
            } else {
                None
            }
        })
        .expect("rasterized PDF page")
}

#[test]
fn korean_text_search_copy_highlight_undo_and_reopen() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("한글.pdf");
    let mut tab = Tab::open(None)?;
    assert_eq!(tab.extension(), "pdf");
    assert_eq!(tab.revision(), 0);
    let blank = image(tab.view(size())?);
    assert!(Arc::ptr_eq(&blank, &image(tab.view(size())?)));
    add(&mut tab, "한글 문서 PDF")?;
    let edited = tab.revision();
    assert!(edited > 0 && tab.can_undo());
    let written = image(tab.view(size())?);
    assert_ne!(*written, *blank);
    let text = tab.ready()?.page_text(0)?.plain_text();
    assert!(text.contains("한글"), "actual '{text}'");
    value(&mut tab, "search", "한글")?;
    wait_search(&mut tab)?;
    assert_eq!(tab.copy(false)?.as_deref(), Some("한글"));
    assert_eq!(tab.revision(), edited);
    action(&mut tab, "highlight")?;
    assert_eq!(tab.ready()?.doc().info.annotations[0].subtype, "Highlight");
    let highlighted = tab.revision();
    tab.event(Event::Undo)?;
    assert!(tab.can_redo());
    assert_eq!(tab.revision(), edited);
    assert!(tab.ready()?.doc().info.annotations.is_empty());
    tab.event(Event::Redo)?;
    assert_eq!(tab.revision(), highlighted);
    action(&mut tab, "note")?;
    drag(&mut tab, [30., 30.], [30., 30.])?;
    value(&mut tab, "comment", "한글 메모")?;
    assert!(
        tab.ready()?
            .doc()
            .info
            .annotations
            .iter()
            .any(|a| a.subtype == "Text" && a.contents.as_deref() == Some("한글 메모"))
    );
    tab.event(Event::Undo)?;
    tab.event(Event::Undo)?;
    tab.write(&path, "")?;
    let mut reopened = Tab::open(Some(&path))?;
    assert_eq!(reopened.ready()?.doc().info.annotations.len(), 1);
    value(&mut reopened, "search", "문서")?;
    assert_eq!(reopened.copy(false)?.as_deref(), Some("문서"));
    action(&mut reopened, "edit")?;
    action(&mut reopened, "object:0")?;
    value(&mut reopened, "text", "변경한 텍스트")?;
    let after = reopened.ready()?.page_text(0)?.plain_text();
    assert!(after.contains("변경한"), "{after}");
    assert!(!after.contains("문서"));
    Ok(())
}

#[test]
fn forms_annotations_and_ink_remain_editable_after_recovery() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let draft = dir.path().join("필드.pdf");
    let mut tab = Tab::open(None)?;
    action(&mut tab, "field")?;
    drag(&mut tab, [48., 80.], [280., 110.])?;
    assert_eq!(tab.take_focus().as_deref(), Some("field-value"));
    value(&mut tab, "field-value", "홍길동")?;
    action(&mut tab, "check")?;
    drag(&mut tab, [50., 150.], [70., 170.])?;
    action(&mut tab, "field-toggle")?;
    action(&mut tab, "note")?;
    drag(&mut tab, [110., 220.], [110., 220.])?;
    value(&mut tab, "comment", "확인해 주세요")?;
    action(&mut tab, "pen")?;
    drag(&mut tab, [50., 300.], [350., 440.])?;
    assert!(tab.autosave(&draft)?);
    let mut reopened = Tab::open(Some(&draft))?;
    let d = reopened.ready()?.doc();
    assert_eq!(d.form.len(), 2);
    assert_eq!(d.form[0].display_value(), "홍길동");
    assert!(d.form[1].widget_on(0));
    assert!(
        d.info
            .annotations
            .iter()
            .any(|a| a.contents.as_deref() == Some("확인해 주세요"))
    );
    assert!(d.info.annotations.iter().any(|a| a.subtype == "Ink"));
    drag(&mut reopened, [60., 161.], [60., 161.])?;
    assert!(!reopened.ready()?.doc().form[1].widget_on(0));
    action(&mut reopened, "form:0")?;
    value(&mut reopened, "field-value", "이름 변경")?;
    assert_eq!(reopened.ready()?.doc().form[0].display_value(), "이름 변경");
    for format in ["extract", "reduced"] {
        let path = dir.path().join(format!("{format}.pdf"));
        reopened.write(&path, format)?;
        let mut exported = Tab::open(Some(&path))?;
        let doc = exported.ready()?.doc();
        assert_eq!(doc.form[0].display_value(), "이름 변경");
        let cos = pdfcraft_cos::Document::open(doc.bytes.clone())?;
        let widget = cos.get(doc.form[0].widgets[0].obj);
        assert!(pdfcraft_fonts::undrawn_mark(widget.as_dict().unwrap()).is_none());
    }
    Ok(())
}

#[test]
fn rotate_text_navigation_page_ranges_merge_extract_and_compare() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let main = dir.path().join("세 쪽.pdf");
    let partial = dir.path().join("일부.pdf");
    let report = dir.path().join("비교.pdf");
    let mut tab = Tab::open(None)?;
    add(&mut tab, "Alpha")?;
    action(&mut tab, "insert")?;
    action(&mut tab, "rotate")?;
    add(&mut tab, "Beta")?;
    action(&mut tab, "insert")?;
    add(&mut tab, "Gamma")?;
    tab.write(&main, "")?;
    action(&mut tab, "first")?;
    value(&mut tab, "search", "beta")?;
    wait_search(&mut tab)?;
    assert_eq!(tab.ready()?.page, 1);
    assert_eq!(tab.ready()?.info().rotation, 90);
    assert_eq!(tab.copy(false)?.as_deref(), Some("Beta"));
    value(&mut tab, "range", "1,3")?;
    tab.write(&partial, "extract")?;
    let mut excerpt = Tab::open(Some(&partial))?;
    assert_eq!(excerpt.ready()?.count(), 2);
    assert_eq!(excerpt.ready()?.page_text(1)?.plain_text().trim(), "Gamma");
    tab.event(Event::Files("compare".into(), vec![partial.clone()]))?;
    assert!(tab.ready()?.compare.is_some());
    tab.write(&report, "report")?;
    assert!(Tab::open(Some(&report))?.ready()?.count() >= 1);
    action(&mut tab, "compare-close")?;
    action(&mut tab, "clear-search")?;
    action(&mut tab, "remove")?;
    assert_eq!(tab.ready()?.count(), 1);
    tab.event(Event::Files("drop".into(), vec![partial]))?;
    assert_eq!(tab.ready()?.count(), 3);
    action(&mut tab, "move-prev")?;
    assert_eq!(tab.ready()?.page_text(0)?.plain_text().trim(), "Alpha");
    tab.event(Event::Undo)?;
    assert_eq!(tab.ready()?.page_text(0)?.plain_text().trim(), "Beta");
    tab.event(Event::Undo)?;
    assert_eq!(tab.ready()?.count(), 1);
    Ok(())
}

#[test]
fn zoom_tiles_pointer_and_native_exports_are_real() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut tab = Tab::open(None)?;
    add(&mut tab, "Selection")?;
    let text = tab.ready()?.page_text(0)?;
    let b = text.glyphs[1].rect;
    action(&mut tab, "select")?;
    let at = point(&mut tab, [(b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5])?;
    tab.event(input(Phase::Down, at, 2))?;
    tab.event(input(Phase::Up, at, 2))?;
    assert_eq!(tab.copy(false)?.as_deref(), Some("Selection"));
    value(&mut tab, "zoom", "800")?;
    let view = tab.view(size())?;
    let tiles: Vec<_> = view
        .scene
        .marks
        .into_iter()
        .filter_map(|m| {
            if let Mark::Image(_, p) = m {
                Some(p)
            } else {
                None
            }
        })
        .collect();
    assert!(!tiles.is_empty());
    assert!(
        tiles
            .iter()
            .all(|im| im.width() <= 1024 && im.height() <= 1024)
    );
    assert!(tiles.iter().any(|im| im.pixels().any(|p| p.0[0] < 200)));
    action(&mut tab, "fit")?;
    value(&mut tab, "dpi", "72")?;
    for format in ["print", "pdf", "png", "jpg", "txt", "xfdf", "reduced"] {
        let dest = dir.path().join(format);
        tab.write(&dest, format)?;
        let data = fs::read(dest)?;
        match format {
            "print" | "pdf" | "reduced" => assert!(data.starts_with(b"%PDF")),
            "txt" => assert!(String::from_utf8(data)?.contains("Selection")),
            "xfdf" => assert!(String::from_utf8(data)?.contains("xfdf")),
            _ => assert!(image::load_from_memory(&data)?.width() > 500),
        }
    }
    Ok(())
}

#[test]
fn protected_document_stays_locked_and_enforces_permissions_after_entry() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("restricted.pdf");
    let mut tab = Tab::open(None)?;
    add(&mut tab, "Restricted")?;
    tab.ready()?.apply(Edit::Protect(engine::Protection {
        open_password: Some("open fixture".into()),
        permissions_password: Some("permissions fixture".into()),
        printing: engine::Printing::None,
        copy: false,
        changes: engine::Changes::None,
        ..Default::default()
    }))?;
    tab.write(&path, "")?;
    let mut locked = Tab::open(Some(&path))?;
    assert!(!locked.can_replace_source());
    assert_eq!(locked.take_focus().as_deref(), Some("pdf.password"));
    let out = dir.path().join("out.pdf");
    assert!(!locked.autosave(&out)?);
    assert!(!out.exists());
    assert!(locked.write(&out, "print").is_err());
    value(&mut locked, "pdf.password", "open fixture")?;
    let recovery = dir.path().join("recovery.pdf");
    if locked.autosave(&recovery)? {
        assert!(matches!(Tab::open(Some(&recovery))?, Tab::Locked(_)));
    }
    let _ = image(locked.view(size())?);
    assert!(!locked.ready()?.doc().allows_copying());
    assert!(!locked.ready()?.doc().allows_printing());
    assert!(locked.copy(false).is_err());
    for format in ["print", "png", "txt", "extract", "xfdf"] {
        assert!(
            locked.write(&out, format).is_err(),
            "unexpected export {format}"
        );
        assert!(!out.exists());
    }
    assert!(action(&mut locked, "rotate").is_err());
    assert_eq!(locked.revision(), 0);
    Ok(())
}

#[test]
fn print_copy_omits_active_content_and_document_scripts_remain_disabled() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("script.pdf");
    let print = dir.path().join("print.pdf");
    let mut clean = Tab::open(None)?;
    add(&mut clean, "Passive fixture")?;
    clean.ready()?.apply(Edit::SetDocumentScript {
        name: "empty".into(),
        script: Some("// no action".into()),
    })?;
    clean.write(&source, "")?;
    let mut tab = Tab::open(Some(&source))?;
    assert!(tab.ready()?.doc().info.has_javascript);
    assert!(!tab.ready()?.session.javascript());
    tab.write(&print, "print")?;
    #[cfg(target_os = "macos")]
    assert!(super::print(&fs::read(&source)?)?.starts_with(b"%PDF"));
    let mut printed = Tab::open(Some(&print))?;
    assert!(!printed.ready()?.doc().info.has_javascript);
    assert!(
        printed
            .ready()?
            .page_text(0)?
            .plain_text()
            .contains("Passive fixture")
    );
    Ok(())
}

#[test]
fn original_pdf_line_is_changed_without_covering_the_existing_text() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("ordinary.pdf");
    let bytes = session().create_from_text("Source", "Previous source line")?;
    fs::write(&file, &*bytes)?;
    let mut tab = Tab::open(Some(&file))?;
    let lines = tab.ready()?.doc().text_lines(0);
    let line = lines
        .iter()
        .find(|l| l.text.contains("Previous"))
        .context("line not found")?;
    let [a, b, c, d] = tab.ready()?.user_bounds(line.rect);
    action(&mut tab, "edit")?;
    let center = [(a + c) * 0.5, (b + d) * 0.5];
    drag(&mut tab, center, center)?;
    assert_eq!(tab.take_focus().as_deref(), Some("text"));
    value(&mut tab, "text", "Current source line")?;
    let text = tab.ready()?.page_text(0)?.plain_text();
    assert!(text.contains("Current source line"), "{text}");
    assert!(!text.contains("Previous"));
    tab.event(Event::Undo)?;
    assert!(tab.ready()?.page_text(0)?.plain_text().contains("Previous"));
    Ok(())
}

#[test]
fn korean_field_appearance_prints_and_survives_update_without_flattening() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let first = dir.path().join("양식.pdf");
    let updated = dir.path().join("변경.pdf");
    let print = dir.path().join("출력.pdf");
    let mut tab = Tab::open(None)?;
    action(&mut tab, "field")?;
    drag(&mut tab, [40., 95.], [360., 137.])?;
    value(&mut tab, "field-value", "홍길동 · 신청인 1")?;
    action(&mut tab, "note")?;
    drag(&mut tab, [70., 215.], [70., 215.])?;
    value(&mut tab, "comment", "저장 확인")?;
    value(&mut tab, "reply", "확인했습니다")?;
    tab.write(&first, "")?;
    let mut t = Tab::open(Some(&first))?;
    assert_eq!(
        t.ready()?.doc().form[0].display_value(),
        "홍길동 · 신청인 1"
    );
    let original = image(t.view(size())?);
    action(&mut t, "form:0")?;
    value(&mut t, "field-value", "정다현 · 수정 2")?;
    let edited = image(t.view(size())?);
    assert_ne!(original, edited);
    t.write(&updated, "")?;
    let mut reopened = Tab::open(Some(&updated))?;
    assert_eq!(
        reopened.ready()?.doc().form[0].display_value(),
        "정다현 · 수정 2"
    );
    assert!(
        reopened
            .ready()?
            .doc()
            .info
            .annotations
            .iter()
            .any(|a| a.is_reply() && a.contents.as_deref() == Some("확인했습니다"))
    );
    reopened.write(&print, "print")?;
    let mut pressed = Tab::open(Some(&print))?;
    let text = pressed.ready()?.page_text(0)?.plain_text();
    assert!(text.contains("정다현") && text.contains("수정"), "{text}");
    assert!(!text.contains("???"));
    Ok(())
}
#[test]
fn replacing_a_latin_source_line_with_hangul_edits_the_stream_once() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("본문.pdf");
    let out = dir.path().join("편집.pdf");
    fs::write(
        &file,
        &*session().create_from_text("Source", "Previous source line")?,
    )?;
    let mut t = Tab::open(Some(&file))?;
    let lines = t.ready()?.doc().text_lines(0);
    let line = lines.iter().find(|l| l.text.contains("Previous")).unwrap();
    let [a, b, c, d] = t.ready()?.user_bounds(line.rect);
    let center = [(a + c) * 0.5, (b + d) * 0.5];
    action(&mut t, "edit")?;
    drag(&mut t, center, center)?;
    value(&mut t, "text", "한글로 수정")?;
    let text = t.ready()?.page_text(0)?.plain_text();
    assert!(
        text.contains("한글로") && !text.contains("Previous"),
        "{text}"
    );
    t.event(Event::Undo)?;
    assert_eq!(t.revision(), 0);
    assert!(t.ready()?.page_text(0)?.plain_text().contains("Previous"));
    t.event(Event::Redo)?;
    t.write(&out, "")?;
    let mut reopened = Tab::open(Some(&out))?;
    let text = reopened.ready()?.page_text(0)?.plain_text();
    assert!(
        text.contains("한글로") && !text.contains("Previous"),
        "{text}"
    );
    Ok(())
}

#[test]
fn image_clip_survives_undo_and_pastes_as_pdf_artwork() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let png = dir.path().join("picture.png");
    image::RgbaImage::from_pixel(64, 48, image::Rgba([20, 120, 190, 255])).save(&png)?;
    let mut tab = Tab::open(None)?;
    tab.event(Event::Files("image".into(), vec![png]))?;
    let added = tab.revision();
    action(&mut tab, "image-copy").context("copy inserted picture")?;
    assert_eq!(tab.revision(), added);
    tab.event(Event::Undo)?;
    action(&mut tab, "image-paste")?;
    let pdf = dir.path().join("picture.pdf");
    tab.write(&pdf, "")?;
    let mut tab = Tab::open(Some(&pdf))?;
    action(&mut tab, "edit")?;
    let p = tab.ready()?;
    let images = p.doc().page_images(0);
    assert_eq!(images.len(), 1);
    let [x1, y1, x2, y2] = p.user_bounds(images[0].visible_rect.unwrap_or(images[0].rect));
    let at = point(&mut tab, [(x1 + x2) / 2., (y1 + y2) / 2.])?;
    tab.event(input(Phase::Down, at, 1))?;
    tab.event(input(Phase::Up, at, 1))?;
    action(&mut tab, "image-copy").context("copy reopened picture")?;
    action(&mut tab, "image-paste")?;
    assert_eq!(tab.ready()?.doc().page_images(0).len(), 2);
    tab.event(Event::Undo)?;
    assert_eq!(tab.ready()?.doc().page_images(0).len(), 1);
    tab.event(Event::Redo)?;
    assert_eq!(tab.ready()?.doc().page_images(0).len(), 2);
    // Both pages reuse the same picture. Change only the top placement
    // on the second page and verify persistent output, not just the overlay.
    action(&mut tab, "duplicate")?;
    let p = tab.ready()?;
    let placements = p.doc().page_images(1);
    let [x, y, r, b] = p.user_bounds(placements[1].rect);
    let centre = [(x + r) / 2., (y + b) / 2.];
    drag(&mut tab, centre, [centre[0] + 60., centre[1] + 20.])?;
    let moved = tab.ready()?.doc().page_images(1);
    assert!((moved[1].rect[0] - placements[1].rect[0] - 60.).abs() < 0.01);
    assert_eq!(moved[0].rect, placements[0].rect);
    value(&mut tab, "object-width", "110")?;
    value(&mut tab, "object-height", "75")?;
    action(&mut tab, "image-turn")?;
    action(&mut tab, "image-flip")?;
    let replacement = dir.path().join("replacement.png");
    let pixels = image::RgbaImage::from_pixel(28, 18, image::Rgba([212, 35, 80, 255]));
    pixels.save(&replacement)?;
    tab.event(Event::Files("image-replace".into(), vec![replacement]))?;
    let export = dir.path().join("export.png");
    tab.write(&export, "image-save")?;
    assert_eq!(image::open(export)?.into_rgba8(), pixels);
    action(&mut tab, "delete")?;
    assert_eq!(tab.ready()?.doc().page_images(1).len(), 1);
    tab.event(Event::Undo)?;
    let saved = dir.path().join("edited.pdf");
    tab.write(&saved, "")?;
    let mut opened = Tab::open(Some(&saved))?;
    let doc = opened.ready()?.doc();
    let source = doc.page_images(0);
    let edited = doc.page_images(1);
    assert_eq!(source.len(), 2);
    assert_eq!(edited.len(), 2);
    for image in [&source[0], &source[1], &edited[0]] {
        assert_eq!((image.width, image.height), (64, 48));
    }
    assert_eq!((edited[1].width, edited[1].height), (28, 18));
    let [a, b, c, d] = edited[1].rect;
    assert!((c - a - 75.).abs() < 0.01 && (d - b - 110.).abs() < 0.01);
    Ok(())
}

#[test]
fn stock_and_tab_local_stamps_are_editable_pdf_annotations() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("seal.png");
    image::RgbaImage::from_pixel(48, 48, image::Rgba([177, 16, 20, 220])).save(&path)?;
    let mut tab = Tab::open(None)?;
    let initial = tab.revision();
    action(&mut tab, "stamps")?;
    action(&mut tab, "stamp:10")?;
    drag(&mut tab, [30., 40.], [180., 98.])?;
    let count = |t: &mut Tab| -> Result<usize> {
        Ok(t.ready()?
            .doc()
            .info
            .annotations
            .iter()
            .filter(|a| a.subtype == "Stamp")
            .count())
    };
    assert_eq!(count(&mut tab)?, 1);
    tab.event(Event::Undo)?;
    assert_eq!(tab.revision(), initial);
    tab.event(Event::Redo)?;
    tab.event(Event::Files("stamp-import".into(), vec![path]))?;
    assert_eq!(tab.ready()?.tool, Tool::Stamp);
    drag(&mut tab, [150., 180.], [220., 250.])?;
    assert_eq!(count(&mut tab)?, 2);
    action(&mut tab, "seal-remove")?;
    assert!(tab.ready()?.stamps.is_empty());
    assert_eq!(count(&mut tab)?, 2);
    let out = dir.path().join("stamped.pdf");
    tab.write(&out, "")?;
    let mut reopened = Tab::open(Some(&out))?;
    assert_eq!(count(&mut reopened)?, 2);
    assert!(reopened.ready()?.stamps.is_empty());
    Ok(())
}

#[test]
fn toolbar_pen_delete_and_direct_page_and_search_jumps() -> Result<()> {
    let mut tab = Tab::open(None)?;
    let has = |controls: &[Control], name: &str| {
        controls
            .iter()
            .any(|c| matches!(c, Control::Button {id,..} if id==name))
    };
    assert!(!has(&tab.view(size())?.toolbar, "delete"));
    add(&mut tab, "Sample A")?;
    action(&mut tab, "insert")?;
    add(&mut tab, "Sample B")?;
    action(&mut tab, "pages")?;
    let v = tab.view(size())?;
    assert!(
        v.toolbar.iter().any(
            |c| matches!(c, Control::Button {id, panel: true, active: true, ..} if id=="pages")
        )
    );
    assert!(has(&v.side, "go:0"));
    action(&mut tab, "go:0")?;
    assert_eq!(tab.ready()?.page, 0);
    value(&mut tab, "search", "Sample")?;
    wait_search(&mut tab)?;
    assert!(has(&tab.view(size())?.side, "match:1"));
    action(&mut tab, "match:1")?;
    assert_eq!(tab.ready()?.page, 1);
    action(&mut tab, "pen")?;
    let v = tab.view(size())?;
    for id in ["pen-color:#245DC1", "pen-width:3"] {
        assert!(has(&v.toolbar, id));
        action(&mut tab, id)?;
    }
    assert_eq!(tab.ready()?.color, 0x245DC1);
    assert_eq!(tab.ready()?.weight, 3.);
    drag(&mut tab, [50., 300.], [350., 440.])?;
    assert!(has(&tab.view(size())?.toolbar, "delete"));
    action(&mut tab, "delete")?;
    assert!(tab.ready()?.doc().info.annotations.is_empty());
    tab.event(Event::Undo)?;
    assert_eq!(tab.ready()?.doc().info.annotations[0].subtype, "Ink");
    Ok(())
}
