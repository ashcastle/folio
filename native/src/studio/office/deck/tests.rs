use super::*;

fn worker(test: fn() -> Result<()>) -> Result<()> {
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(test)?
        .join()
        .unwrap()
}

#[test]
fn outline_duplicate_move_and_notes_in_pptx() -> Result<()> {
    worker(|| {
        let dir = tempfile::tempdir()?;
        let mut deck = Deck::open(None)?;
        let outline = dir.path().join("자료.md");
        std::fs::write(
            &outline,
            "# 겨울 전시\n- 서울 전시장\n# 다음 순서\n- 참가 신청",
        )?;
        let before = deck.session.doc()?.doc.slides.len();
        deck.event(Event::Files("deck.outline".into(), vec![outline]))?;
        assert_eq!(deck.session.doc()?.doc.slides.len(), before + 2);
        let first = deck.session.doc()?.selection.slide;
        deck.set("notes", "발표자 노트".into())?;
        deck.action("transition:split")?;
        deck.set("transition.timing", "850".into())?;
        deck.action("slide.duplicate")?;
        assert_eq!(
            deck.session.doc()?.current_slide().unwrap().notes_text(),
            "발표자 노트"
        );
        deck.set("slide.notes", "복제본".into())?;
        let revision = deck.revision();
        deck.set("slide.move", "1".into())?;
        assert_eq!(deck.session.doc()?.doc.slides[0].notes_text(), "복제본");
        deck.event(Event::Undo)?;
        assert_eq!(deck.revision(), revision);
        assert_eq!(
            deck.session.doc()?.doc.slides[first].notes_text(),
            "발표자 노트"
        );
        deck.event(Event::Redo)?;
        let path = dir.path().join("전시.pptx");
        deck.write(&path, "pptx")?;
        let opened = Deck::open(Some(&path))?;
        let slides = &opened.session.doc()?.doc.slides;
        assert_eq!(slides.len(), before + 3);
        assert_eq!(slides[0].notes_text(), "복제본");
        assert_eq!(slides[first + 1].notes_text(), "발표자 노트");
        assert!(slides[0].shapes.iter().any(|s| {
            s.text
                .as_ref()
                .is_some_and(|t| t.text().contains("겨울 전시"))
        }));
        assert_eq!(slides[0].transition.as_ref().unwrap().kind, "split");
        Ok(())
    })
}

#[test]
fn picture_and_text_edits_survive_project_restore() -> Result<()> {
    worker(|| {
        let dir = tempfile::tempdir()?;
        let mut deck = Deck::open(None)?;
        deck.action("blank")?;
        let index = deck.session.doc()?.selection.slide;
        let png = dir.path().join("source.png");
        deck.write(&png, "png")?;
        deck.event(Event::Files("picture".into(), vec![png]))?;
        deck.set("shape.aspectWidth", "72".into())?;
        let original = deck.revision();
        deck.action("picture.compress")?;
        assert_ne!(original, deck.revision());
        deck.event(Event::Undo)?;
        assert_eq!(original, deck.revision());
        deck.event(Event::Redo)?;
        deck.set("x", "45".into())?;
        deck.action("align:left")?;
        deck.action("picture.gray")?;
        let revision = deck.revision();
        assert!(deck.set("picture.crop", "50 0 50 0".into()).is_err());
        assert_eq!(revision, deck.revision());
        deck.set("picture.crop", "10 5 0 0".into())?;
        deck.event(Event::Undo)?;
        assert_eq!(revision, deck.revision());
        deck.event(Event::Redo)?;
        deck.action("text")?;
        deck.set("highlight", "#ffee00".into())?;
        deck.action("format.strikethrough")?;
        let path = dir.path().join("slides.deckcraft");
        deck.write(&path, "deckcraft")?;
        let opened = Deck::open(Some(&path))?;
        let shapes = &opened.session.doc()?.doc.slides[index].shapes;
        let picture = shapes
            .iter()
            .find(|s| matches!(s.kind, deckcraft_model::ShapeKind::Picture { .. }))
            .unwrap();
        assert!(picture.xfrm.as_ref().unwrap().x.abs() < 1e-6);
        let deckcraft_model::ShapeKind::Picture { fill } = &picture.kind else {
            unreachable!()
        };
        assert!(fill.adjust.grayscale);
        assert_eq!(fill.crop, [0.1, 0.05, 0., 0.]);
        assert!(
            shapes
                .iter()
                .filter_map(|s| s.text.as_ref())
                .flat_map(|t| &t.paragraphs)
                .flat_map(|p| &p.runs)
                .any(|r| r.props.highlight.is_some() && r.props.strike.is_some())
        );
        Ok(())
    })
}

#[test]
fn deck_show_range_and_independent_shape_bounds_survive_pptx() -> Result<()> {
    worker(|| {
        let mut d = Deck::open(None)?;
        d.action("blank")?;
        let i = d.session.doc()?.selection.slide;
        d.action("rect")?;
        for (key, value) in [
            ("x", "31"),
            ("w", "144"),
            ("h", "72"),
            ("shape.aspectWidth", "72"),
            ("shape.angle", "30"),
            ("shape.altText", "실험 결과"),
        ] {
            d.set(key, value.into())?;
        }
        d.action("ellipse")?;
        d.set("x", "210".into())?;
        d.set("h", "98".into())?;
        d.action("edit.selectAll")?;
        let before = d.revision();
        d.set("w", "100".into())?;
        d.event(Event::Undo)?;
        assert_eq!(d.revision(), before);
        d.event(Event::Redo)?;
        assert!(d.set("show.range", "0-1".into()).is_err());
        let page = i as u32 + 1;
        d.set("show.range", format!("{page}-{page}"))?;
        d.action("show.loop")?;
        d.action("show.start")?;
        d.action("next")?;
        assert_eq!(d.playback.as_ref().unwrap().order, [i]);
        d.action("stop")?;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("range.pptx");
        d.write(&path, "pptx")?;
        let mut opened = Deck::open(Some(&path))?;
        let doc = &opened.session.doc()?.doc;
        assert_eq!(doc.show.range, Some((page, page)));
        assert!(doc.show.loop_until_esc);
        let shapes = &doc.slides[i].shapes;
        assert_eq!(shapes[0].descr, "실험 결과");
        let a = shapes[0].xfrm.as_ref().unwrap();
        let b = shapes[1].xfrm.as_ref().unwrap();
        assert_eq!((a.x, a.w, a.h, a.rot), (31., 100., 36., 30.));
        assert_eq!((b.x, b.w, b.h), (210., 100., 98.));
        opened.action("show.all")?;
        assert_eq!(opened.session.doc()?.doc.show.range, None);
        Ok(())
    })
}

#[test]
fn toolbar_and_presenter_skip_hidden_slides() -> Result<()> {
    worker(|| {
        let mut deck = Deck::open(None)?;
        deck.action("blank")?;
        let hidden = deck.session.doc()?.selection.slide;
        deck.action("slide.hide")?;
        deck.action("blank")?;
        deck.action("transition:fade")?;
        deck.set("notes", "발표 메모".into())?;
        deck.action("visible.prev")?;
        assert_eq!(deck.session.doc()?.selection.slide, hidden - 1);
        deck.action("visible.next")?;
        assert_eq!(deck.session.doc()?.selection.slide, hidden + 1);
        deck.action("prev")?;
        assert_eq!(deck.session.doc()?.selection.slide, hidden);
        deck.action("show.presenter")?;
        assert_eq!(deck.playback.as_ref().unwrap().transition, 0.);
        let view = deck.controls(Scene::new(0), true, deck.session.doc()?);
        assert!(
            view.side
                .iter()
                .any(|c| matches!(c, Control::Note(n) if n=="발표 메모"))
        );
        deck.action("stop")?;
        deck.action("text")?;
        let view = deck.controls(Scene::new(0), false, deck.session.doc()?);
        for expected in [
            "visible.next",
            "show.rehearse",
            "format.bold",
            "arrange.bringToFront",
            "table",
            "chart",
            "slide.new",
        ] {
            assert!(
                view.toolbar
                    .iter()
                    .any(|c| matches!(c, Control::Button{id,..} if id==expected)),
                "{expected}"
            );
        }
        Ok(())
    })
}

#[test]
fn rehearsal_accumulates_visits_and_cancel_preserves_timings() -> Result<()> {
    worker(|| {
        let mut deck = Deck::open(None)?;
        deck.action("blank")?;
        deck.run("show.setup", json!({"from":1,"to":2,"useTimings":true}))?;
        deck.action("show.rehearse")?;
        for action in ["next", "prev", "stop"] {
            let show = deck.playback.as_mut().unwrap();
            assert!(show.advance.is_none());
            show.clock -= std::time::Duration::from_secs(2);
            deck.action(action)?;
        }
        let times = |deck: &Deck| -> Result<Vec<u32>> {
            Ok(deck
                .session
                .doc()?
                .doc
                .slides
                .iter()
                .filter_map(|s| s.transition.as_ref()?.advance_after_ms)
                .collect())
        };
        let measured = times(&deck)?;
        assert_eq!(measured.len(), 2);
        assert!(measured[0] >= 4000 && measured[1] >= 2000);
        deck.action("show.rehearse")?;
        deck.action("next")?;
        deck.action("show.cancel")?;
        assert_eq!(times(&deck)?, measured);
        deck.action("show.start")?;
        let show = deck.playback.as_mut().unwrap();
        show.clock -= std::time::Duration::from_secs_f64(show.advance.unwrap() + 1.);
        deck.frame(Size {
            w: 320.,
            h: 180.,
            scale: 1.,
        })?;
        assert_eq!(deck.session.doc()?.selection.slide, 1);
        assert!(deck.playback.as_ref().unwrap().advance.is_none());
        deck.action("prev")?;
        deck.action("stop")?;
        deck.set("transition.after", String::new())?;
        assert_eq!(times(&deck)?, measured[1..]);
        deck.event(Event::Undo)?;
        assert_eq!(times(&deck)?, measured);
        Ok(())
    })
}

#[test]
fn deck_chart_editor_preserves_series_and_portrait_layout_in_pptx() -> Result<()> {
    worker(|| {
        use deckcraft_model::{ShapeKind, chart::ChartType};
        let mut d = Deck::open(None)?;
        d.action("portrait")?;
        d.action("chart")?;
        let v = d.controls(Scene::new(0), false, d.session.doc()?);
        for action in [
            "chart.edit",
            "chart.type:line",
            "chart.add",
            "chart.labels",
            "zoom.in",
            "zoom.out",
        ] {
            assert!(
                v.toolbar
                    .iter()
                    .chain(&v.side)
                    .any(|c| matches!(c,Control::Button{id,..} if id==action)),
                "{action}"
            );
        }
        d.action("chart.type:stackedColumn")?;
        d.action("chart.type:line")?;
        d.action("chart.grid")?;
        d.set("chart.title", "분기별 비교".into())?;
        d.set("chart.categories", "봄 | 여름 | 가을 | 겨울".into())?;
        d.set("chart.name", "올해".into())?;
        d.set("chart.values", "1, 2.5, 0, -4".into())?;
        let before = d.revision();
        assert!(d.set("chart.values", "1,NaN,2".into()).is_err());
        assert_eq!(d.revision(), before);
        d.action("chart.add")?;
        d.set("chart.name", "작년".into())?;
        d.set("chart.values", "4,7,9,3".into())?;
        d.action("chart.remove")?;
        d.event(Event::Undo)?;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("chart.pptx");
        d.write(&path, "pptx")?;
        let reopened = Deck::open(Some(&path))?;
        let doc = &reopened.session.doc()?.doc;
        assert!(doc.slide_size.width < doc.slide_size.height);
        let chart = doc.slides[0]
            .shapes
            .iter()
            .find_map(|s| match &s.kind {
                ShapeKind::Chart(c) => Some(c),
                _ => None,
            })
            .context("missing chart")?;
        assert_eq!(chart.kind, ChartType::Line);
        assert!(!chart.gridlines);
        assert_eq!(chart.title.as_deref(), Some("분기별 비교"));
        assert_eq!(chart.categories, ["봄", "여름", "가을", "겨울"]);
        assert_eq!(chart.series.len(), 2);
        assert_eq!(
            chart.series[0].values,
            [Some(1.), Some(2.5), Some(0.), Some(-4.)]
        );
        assert_eq!(chart.series[1].name, "작년");
        assert_eq!(chart.series[1].values[1], Some(7.));
        Ok(())
    })
}

#[test]
fn deck_find_selects_table_cells_and_notes_and_replaces_in_one_undo() -> Result<()> {
    worker(|| {
        let mut d = Deck::open(None)?;
        d.action("table")?;
        let view = d.controls(Scene::new(0), false, d.session.doc()?);
        assert!(
            view.side
                .iter()
                .any(|c| matches!(c,Control::Button{id,..} if id=="table.insertRowBelow"))
        );
        d.action("table.insertRowBelow")?;
        d.action("table.insertColumnRight")?;
        d.action("table.insertRowAbove")?;
        d.action("table.insertColumnLeft")?;
        let shape = d.session.doc()?.selected_shapes()[0];
        let deckcraft_model::ShapeKind::Table(t) = &shape.kind else {
            bail!("missing table")
        };
        assert_eq!((t.n_rows(), t.n_cols()), (5, 5));
        d.run("text.edit", json!({"cell":[2,1]}))?;
        d.set("input", "행사 안내".into())?;
        d.action("blank")?;
        d.set("notes", "다음 행사".into())?;
        let before = d.revision();
        d.action("find")?;
        assert_eq!(d.take_focus().as_deref(), Some("query"));
        d.set("query", "행사".into())?;
        let sel = &d.session.doc()?.selection;
        let text = sel.text.as_ref().context("missing text selection")?;
        assert_eq!(
            (sel.slide, text.cell, text.anchor, text.caret),
            (0, Some((2, 1)), (0, 0), (0, 2))
        );
        d.action("next-match")?;
        let sel = &d.session.doc()?.selection;
        assert!(sel.text.as_ref().is_some_and(|t| t.notes));
        assert_eq!(sel.slide, 1);
        d.action("prev-match")?;
        assert_eq!(d.revision(), before);
        d.set("replacement", "공연".into())?;
        d.action("replace-all")?;
        assert_eq!(d.session.doc()?.doc.slides[1].notes_text(), "다음 공연");
        assert_eq!(
            d.run("text.find", json!({"text":"공연"}))?
                .as_array()
                .unwrap()
                .len(),
            2
        );
        d.event(Event::Undo)?;
        assert_eq!(d.session.doc()?.doc.slides[1].notes_text(), "다음 행사");
        assert_eq!(
            d.run("text.find", json!({"text":"행사"}))?
                .as_array()
                .unwrap()
                .len(),
            2
        );
        Ok(())
    })
}

#[test]
fn deck_export_buttons_write_slideshow_and_readable_outlines() -> Result<()> {
    worker(|| {
        use std::io::Read;
        let dir = tempfile::tempdir()?;
        let mut d = Deck::open(None)?;
        d.set("deck.outline", "# Quarterly review\n- 서울 지점".into())?;
        let revision = d.revision();
        let view = d.controls(Scene::new(0), false, d.session.doc()?);
        for format in ["ppsx", "rtf", "txt"] {
            let ext = view
                .side
                .iter()
                .find_map(|c| match c {
                    Control::Export { id, ext, .. } if id == format => Some(ext),
                    _ => None,
                })
                .with_context(|| format!("missing {format} export"))?;
            assert_eq!(ext, format);
            let name = format!("review.{ext}");
            let path = dir.path().join(&name);
            d.write(&path, format)?;
            let bytes = std::fs::read(path)?;
            match format {
                "ppsx" => {
                    let mut package = zip::ZipArchive::new(std::io::Cursor::new(&bytes))?;
                    let mut types = String::new();
                    package
                        .by_name("[Content_Types].xml")?
                        .read_to_string(&mut types)?;
                    assert!(types.contains("presentationml.slideshow.main+xml"));
                }
                "rtf" => assert!(bytes.starts_with(br"{\rtf")),
                _ => assert!(std::str::from_utf8(&bytes)?.contains("서울 지점")),
            }
            let doc = file::open_presentation(&name, &bytes)?;
            assert!(
                doc.slides
                    .iter()
                    .any(|s| s.title().contains("Quarterly review")
                        && s.shapes.iter().any(|shape| shape
                            .text
                            .as_ref()
                            .is_some_and(|t| t.text().contains("서울 지점")))),
                "{format}"
            );
        }
        assert_eq!(d.revision(), revision);
        Ok(())
    })
}

#[test]
fn deck_animation_buttons_change_selected_objects_and_clear_only_their_effects() -> Result<()> {
    worker(|| {
        let mut d = Deck::open(None)?;
        d.action("blank")?;
        assert!(d.action("animation:spin").is_err());
        d.action("rect")?;
        d.action("animation:fade")?;
        d.action("ellipse")?;
        let selected = d.session.doc()?.selection.shapes[0];
        let side = d.controls(Scene::new(0), false, d.session.doc()?).side;
        for effect in ["appear", "wipe", "spin", "pulse"] {
            let action = format!("animation:{effect}");
            assert!(
                side.iter()
                    .any(|c| matches!(c,Control::Button{id,..} if id==&action))
            );
            d.action(&action)?;
            let last = d
                .session
                .doc()?
                .current_slide()
                .unwrap()
                .animations
                .last()
                .unwrap();
            assert_eq!((last.shape, last.effect.as_str()), (selected, effect));
            // Evaluate the newly added step alone so a prior effect cannot
            // make a missing effect look as though it changed the slide.
            let mut slide = d.session.doc()?.current_slide().unwrap().clone();
            slide.animations = vec![last.clone()];
            let size = d.session.doc()?.doc.slide_size;
            let timeline = deckcraft_anim::Timeline::new(&slide, size.width, size.height);
            let mid = timeline.state(selected, None, 0, timeline.step_duration(0) * 0.5);
            match effect {
                "appear" => {
                    assert!(!timeline.state(selected, None, 0, 0.).visible);
                    assert!(mid.visible);
                }
                "wipe" => assert!(mid.clip.is_some()),
                "spin" => assert!(mid.rotate.abs() > 0.),
                "pulse" => assert!(mid.scale_x > 1.),
                _ => unreachable!(),
            }
        }
        let revision = d.revision();
        assert!(d.action("animation:not-an-effect").is_err());
        assert_eq!(d.revision(), revision);
        d.action("animation.clear")?;
        let effects = &d.session.doc()?.current_slide().unwrap().animations;
        assert_eq!(effects.len(), 1);
        assert_eq!(effects[0].effect, "fade");
        assert_ne!(effects[0].shape, selected);
        d.event(Event::Undo)?;
        assert_eq!(
            d.session.doc()?.current_slide().unwrap().animations.len(),
            5
        );
        Ok(())
    })
}

#[test]
fn custom_show_order_preserves_repeats_and_undo_after_reopen() -> Result<()> {
    worker(|| {
        let mut d = Deck::open(None)?;
        d.action("blank")?;
        d.action("blank")?;
        let before = d.revision();
        d.set("show.name", "소개".into())?;
        for value in ["0,1", "2,1,", "1,9999", "-1"] {
            d.set("show.order", value.into())?;
            assert!(d.action("show.add").is_err());
            assert_eq!(d.revision(), before);
        }
        d.set("show.order", "3, 1，2, 3".into())?;
        d.action("show.add")?;
        d.event(Event::Undo)?;
        assert!(d.session.doc()?.doc.custom_shows.is_empty());
        d.event(Event::Redo)?;
        d.action("show.custom:0")?;
        d.action("show.start")?;
        assert_eq!(d.playback.as_ref().unwrap().order, [2, 0, 1, 2]);
        d.action("stop")?;
        let folder = tempfile::tempdir()?;
        let path = folder.path().join("소개.pptx");
        d.write(&path, "pptx")?;
        let mut d = Deck::open(Some(&path))?;
        d.action("show.load")?;
        assert_eq!(d.show_order, "3, 1, 2, 3");
        assert_eq!(d.show_name, "소개");
        assert!(d.action("show.add").is_err());
        assert!(d.action("show.delete").is_err());
        d.set("show.order", "1,3".into())?;
        d.action("show.update")?;
        assert_eq!(deckcraft_anim::show_order(&d.session.doc()?.doc), [0, 2]);
        d.event(Event::Undo)?;
        assert_eq!(
            deckcraft_anim::show_order(&d.session.doc()?.doc),
            [2, 0, 1, 2]
        );
        d.set("show.name", "복사".into())?;
        d.action("show.add")?;
        d.action("show.custom:1")?;
        d.action("show.load")?;
        assert_eq!(d.show_order, "3, 1, 2, 3");
        d.action("show.all")?;
        d.action("show.delete")?;
        assert_eq!(d.session.doc()?.doc.custom_shows.len(), 1);
        d.event(Event::Undo)?;
        assert_eq!(d.session.doc()?.doc.custom_shows.len(), 2);
        Ok(())
    })
}
