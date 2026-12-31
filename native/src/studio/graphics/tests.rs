use super::*;
const SIZE: Size = Size {
    w: 820.,
    h: 560.,
    scale: 1.,
};

fn mark(phase: Phase, at: Point) -> Event {
    Event::Pointer(Pointer {
        phase,
        at,
        button: Button::Left,
        delta: [0.; 2],
        clicks: 1,
        ctrl: false,
        alt: false,
        shift: false,
    })
}

fn raster(view: &View) -> &RgbaImage {
    view.scene
        .marks
        .iter()
        .find_map(|m| {
            if let Mark::Image(_, image) = m {
                Some(image.as_ref())
            } else {
                None
            }
        })
        .unwrap()
}

fn exercise(id: &str, exports: &[&str]) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut board = open(id, None)?;
    let before = board.view(SIZE)?;
    assert_eq!(board.revision(), 0);
    assert!(!board.can_undo());
    board.event(Event::Action("rect".into()))?;
    for p in [
        mark(Phase::Down, [312., 216.]),
        mark(Phase::Move, [425., 304.]),
        mark(Phase::Up, [425., 304.]),
    ] {
        board.event(p)?;
    }
    let painted = board.view(SIZE)?;
    let painted_rev = board.revision();
    assert_ne!(painted_rev, 0);
    assert!(
        raster(&before) != raster(&painted),
        "{id} did not paint a rectangle"
    );
    board.event(Event::Undo)?;
    assert_eq!(board.revision(), 0);
    assert!(board.can_redo());
    assert!(
        raster(&before) == raster(&board.view(SIZE)?),
        "{id} undo changed the original"
    );
    board.event(Event::Redo)?;
    assert_eq!(board.revision(), painted_rev);
    assert!(
        raster(&painted) == raster(&board.view(SIZE)?),
        "{id} redo did not restore the scene"
    );
    let save = dir.path().join(format!("도형.{}", board.extension()));
    board.write(&save, "")?;
    let mut restored = open(id, Some(&save))?;
    let after = restored.view(SIZE)?;
    assert_eq!(restored.revision(), 0);
    assert!(
        raster(&before) != raster(&after),
        "{id} discarded the drawing when saving"
    );
    for ext in exports {
        let file = dir.path().join(format!("도형.{ext}"));
        restored
            .write(&file, ext)
            .with_context(|| format!("{id} export {ext}"))?;
        let data = std::fs::read(file)?;
        let valid = match *ext {
            "png" => data.starts_with(b"\x89PNG"),
            "jpg" => data.starts_with(&[0xff, 0xd8]),
            "svg" => data.windows(4).any(|bytes| bytes == b"<svg"),
            "pdf" => data.starts_with(b"%PDF"),
            "epub" | "idml" | "pptx" => data.starts_with(b"PK"),
            "dwg" => data.starts_with(b"AC"),
            _ => data.len() > 50,
        };
        assert!(valid, "{id} {ext} did not produce a valid header");
    }
    assert_eq!(restored.revision(), 0);
    Ok(())
}

fn roundtrip(id: &'static str, exports: &'static [&'static str]) -> Result<()> {
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(move || exercise(id, exports))?
        .join()
        .unwrap()
}
#[test]
fn cad_interaction_and_five_formats() -> Result<()> {
    // This fixture was composed here, entirely from two pointer positions.
    // The test runner cannot serve the desktop binary's --dwg-worker mode.
    cadcraft_io::dwg_worker::allow_in_process();
    roundtrip("cad", &["dwg", "pdf", "svg", "png"])
}
#[test]
fn vector_interaction_and_roundtrip() -> Result<()> {
    roundtrip("vector", &["pdf", "svg", "png"])
}
#[test]
fn fig_interaction_and_roundtrip() -> Result<()> {
    roundtrip("fig", &["png", "svg", "pdf", "fig", "jpg"])
}
#[test]
fn design_interaction_and_roundtrip() -> Result<()> {
    roundtrip("design", &["idml", "pdf", "epub", "pptx"])
}

#[test]
fn cad_cursor_stays_on_world_point_and_measurements_do_not_edit() -> Result<()> {
    let mut cad = Board::new(Box::new(cad::Cad::open(None)?));
    cad.view(SIZE)?;
    let origin = cad.camera.world([100., 200.]);
    cad.event(Event::Action("line".into()))?;
    cad.event(Event::Value("start".into(), "0,0".into()))?;
    cad.event(Event::Value("end".into(), "3, 4".into()))?;
    cad.event(Event::Action("apply".into()))?;
    cad.view(SIZE)?;
    assert_eq!(origin, cad.camera.world([100., 200.]));
    let rev = cad.revision();
    assert_ne!(rev, 0);
    cad.event(Event::Action("measure".into()))?;
    cad.event(Event::Action("apply".into()))?;
    assert!(cad.tip.contains("5.000"));
    cad.zoom(1.5, Some([100., 200.]));
    let p = cad.camera.world([100., 200.]);
    assert!((origin[0] - p[0]).abs() < 1e-5 && (origin[1] - p[1]).abs() < 1e-5);
    assert_eq!(rev, cad.revision());
    cad.event(Event::Undo)?;
    cad.event(Event::Action("circle".into()))?;
    cad.event(Event::Action("apply".into()))?;
    assert!(cad.revision() > rev);
    assert!(!cad.can_redo());
    Ok(())
}

#[test]
fn polyline_preview_cancel_close_and_single_undo() -> Result<()> {
    for id in ["cad", "vector", "fig", "design"] {
        let mut b = open(id, None)?;
        b.event(Event::Action("pline".into()))?;
        for at in [[40., 40.], [140., 40.], [140., 100.]] {
            b.event(mark(Phase::Down, at))?;
            b.event(mark(Phase::Up, at))?;
        }
        b.event(Event::Undo)?;
        assert!(b.event(Event::Action("pline.close".into())).is_err());
        assert_eq!(b.revision(), 0);
        b.event(mark(Phase::Down, [80., 120.]))?;
        b.event(mark(Phase::Up, [80., 120.]))?;
        b.event(Event::Action("pline.close".into()))?;
        assert_ne!(b.revision(), 0, "{id}");
        b.event(Event::Undo)?;
        assert_eq!(b.revision(), 0);
        b.event(mark(Phase::Down, [20., 20.]))?;
        b.event(Event::Action("select".into()))?;
        assert!(b.can_redo());
    }
    Ok(())
}

#[test]
fn cad_snap_window_trim_layers_and_history() -> Result<()> {
    let mut b = Board::new(Box::new(cad::Cad::open(None)?));
    b.camera.zoom = 10.;
    for (p, q) in [
        ([0., 0.], [10., 0.]),
        ([3., -2.], [3., 2.]),
        ([7., -2.], [7., 2.]),
    ] {
        b.args.start = p;
        b.args.end = q;
        b.apply("line")?;
    }
    let rev = b.revision();
    b.action("window")?;
    b.args.start = [-1., -3.];
    b.args.end = [11., 3.];
    b.action("apply")?;
    assert_eq!(b.model.count(), 3);
    b.action("osnap")?;
    b.action("line")?;
    let near = b.camera.screen([5.1, 0.2]);
    b.event(mark(Phase::Move, near))?;
    assert_eq!(b.pointer, [5., 0.]);
    assert_eq!(b.revision(), rev);
    b.action("trim")?;
    b.event(mark(Phase::Down, near))?;
    assert_ne!(b.revision(), rev);
    b.model.select([5., 0.], 0.1, false)?;
    assert_eq!(b.model.count(), 0);
    b.undo(false)?;
    assert_eq!(b.revision(), rev);
    b.set("layer.add", "Walls")?;
    let layer = b
        .model
        .options()
        .into_iter()
        .find_map(|c| match c {
            Control::Button { id, label, .. } if label == "Walls" => Some(id),
            _ => None,
        })
        .unwrap();
    b.action(&layer)?;
    let lock = layer.replace("layer.", "lock.");
    b.action(&lock)?;
    assert!(
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Button{id,active:true,..} if id==&lock))
    );
    Ok(())
}

#[test]
fn selected_text_content_size_and_invalid_input() -> Result<()> {
    for id in ["cad", "vector", "fig", "design"] {
        let mut b = open(id, None)?;
        b.event(Event::Action("text".into()))?;
        b.event(Event::Action("apply".into()))?;
        b.event(Event::Value("text.edit".into(), "수정 ABC".into()))?;
        let rev = b.revision();
        assert!(
            b.event(Event::Value("text.size".into(), "-1".into()))
                .is_err()
        );
        assert_eq!(b.revision(), rev);
        b.event(Event::Value("text.size".into(), "18".into()))?;
        let side = b.view(SIZE)?.side;
        for (field, want) in [("text.edit", "수정 ABC"), ("text.size", "18")] {
            assert!(
                side.iter()
                    .any(|c| matches!(c,Control::Field{id,value,..} if id==field && value==want)),
                "{id} {field}"
            );
        }
        b.event(Event::Undo)?;
        assert_eq!(b.revision(), rev);
    }
    Ok(())
}

#[test]
fn fig_diagonal_and_style_undo() -> Result<()> {
    let mut b = Board::new(Box::new(fig::Fig::open(None)?));
    b.args.start = [100., 80.];
    b.args.end = [40., 120.];
    b.apply("line")?;
    let [x, y, u, v] = b.model.selected()[0];
    assert!((x - 40.).abs() + (y - 80.).abs() + (u - 100.).abs() + (v - 120.).abs() < 0.001);
    let before = b.view(SIZE)?;
    b.set("stroke", "#ff0000")?;
    b.set("weight", "9")?;
    b.apply("style")?;
    assert_ne!(raster(&before), raster(&b.view(SIZE)?));
    b.undo(false)?;
    assert_eq!(raster(&before), raster(&b.view(SIZE)?));
    Ok(())
}

#[test]
fn edit_ranges_leave_unchanged_utf8_runs_alone() {
    assert_eq!(text_change("한글 끝", "한자 끝"), (3, 6, "자"));
    assert_eq!(text_change("A🙂B", "A🙂한B"), (5, 5, "한"));
    assert_eq!(text_change("가가", "가"), (3, 6, ""));
}

fn has_action(b: &Board, action: &str) -> bool {
    b.model
        .options()
        .iter()
        .any(|c| matches!(c,Control::Button{id,..} if id==action))
}

#[test]
fn design_select_all_and_duplicate_only_affect_the_visible_spread() -> Result<()> {
    let mut b = Board::new(Box::new(design::Design::open(None)?));
    let draw = |b: &mut Board| -> Result<()> {
        let [x, y, right, bottom] = b.model.bounds();
        let (cx, cy) = ((x + right) / 2., (y + bottom) / 2.);
        b.args.start = [cx, cy];
        b.args.end = [cx + 35., cy + 27.];
        b.apply("rect")
    };
    draw(&mut b)?;
    assert_eq!(b.model.count(), 1);
    b.action("page.add")?;
    assert_eq!(b.model.count(), 0);
    b.action("page.prev")?;
    b.action("select.all")?;
    let first = b.model.selected();
    assert_eq!(first.len(), 1);
    b.action("page.next")?;
    draw(&mut b)?;
    let before = b.revision();
    b.action("select.all")?;
    assert_eq!(b.revision(), before);
    assert_eq!(b.model.count(), 1);
    b.action("duplicate")?;
    b.action("page.prev")?;
    assert_eq!(b.model.count(), 0);
    b.undo(false)?;
    assert_eq!(
        b.model.count(),
        0,
        "undo restored a selection from another spread"
    );
    b.undo(true)?;
    assert_eq!(b.model.count(), 0);
    b.action("select.all")?;
    assert_eq!(b.model.selected(), first);
    b.action("page.next")?;
    assert_eq!(b.model.count(), 0);
    b.action("select.all")?;
    assert_eq!(b.model.count(), 2);
    b.action("delete")?;
    b.action("select.all")?;
    assert_eq!(b.model.count(), 0);
    b.action("page.prev")?;
    b.action("select.all")?;
    assert_eq!(b.model.selected(), first);
    b.action("page.copy")?;
    assert_eq!(b.model.count(), 0);
    Ok(())
}

#[test]
fn vector_appearance_buttons_add_independent_undoable_rows() -> Result<()> {
    let mut b = Board::new(Box::new(vector::Vector::open(None)?));
    let has_rows = |b: &Board, label: &str| {
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Note(text) if text==label))
    };
    assert!(!has_action(&b, "appearance.addFill"));
    b.apply("rect")?;
    assert!(has_rows(&b, "채우기 1개 · 선 1개"));
    for (cmd, label) in [
        ("appearance.addFill", "채우기 2개 · 선 1개"),
        ("appearance.addStroke", "채우기 2개 · 선 2개"),
    ] {
        assert!(has_action(&b, cmd));
        b.action(cmd)?;
        assert!(has_rows(&b, label));
    }
    b.undo(false)?;
    assert!(has_rows(&b, "채우기 2개 · 선 1개"));
    b.undo(false)?;
    assert!(has_rows(&b, "채우기 1개 · 선 1개"));
    Ok(())
}

#[test]
fn cad_block_reference_and_isolated_undo() -> Result<()> {
    let mut b = Board::new(Box::new(cad::Cad::open(None)?));
    b.args.start = [0., 0.];
    b.args.end = [20., 10.];
    b.apply("rect")?;
    b.set("block.create", "PART")?;
    assert!(has_action(&b, "block.edit"));
    let created = b.revision();
    b.action("block.choose.PART")?;
    b.set("block.scale", "2")?;
    assert_eq!(b.revision(), created);
    b.action("block.insert")?;
    let at = b.camera.screen([100., 50.]);
    b.event(mark(Phase::Down, at))?;
    b.event(mark(Phase::Up, at))?;
    let bounds = b.model.selected()[0];
    assert!((bounds[2] - bounds[0] - 40.).abs() < 1e-6);
    let inserted = b.revision();
    b.action("block.edit")?;
    assert!(!b.can_undo());
    b.args.start = [0., 0.];
    b.args.end = [100., 100.];
    b.apply("line")?;
    b.undo(false)?;
    assert_eq!(b.revision(), inserted);
    b.undo(true)?;
    let dir = tempfile::tempdir()?;
    let autosave = dir.path().join("block.dxf");
    let revision = b.revision();
    assert!(b.autosave(&autosave)?);
    assert_eq!(revision, b.revision());
    let mut recovered = cad::Cad::open(Some(&autosave))?;
    recovered.select([80., 50.], 0.1, false)?;
    assert!(recovered.selected()[0][2] > bounds[2]);
    b.action("block.discard")?;
    assert_eq!(b.revision(), inserted);
    b.model.select([80., 50.], 0.1, false)?;
    assert_eq!(b.model.selected()[0], bounds);
    b.action("block.edit")?;
    b.apply("line")?;
    b.action("block.save")?;
    b.model.select([80., 50.], 0.1, false)?;
    assert!(b.model.selected()[0][2] > bounds[2]);
    b.undo(false)?;
    assert_eq!(b.revision(), inserted);
    b.model.select([80., 50.], 0.1, false)?;
    assert_eq!(b.model.selected()[0], bounds);
    b.undo(false)?;
    assert_eq!(b.revision(), created);
    b.apply("select.all")?;
    assert_eq!(b.model.count(), 1);
    Ok(())
}

#[test]
fn cad_hatch_dimensions_and_mtext_history() -> Result<()> {
    let mut b = Board::new(Box::new(cad::Cad::open(None)?));
    b.args.start = [0., 0.];
    b.args.end = [80., 60.];
    b.apply("rect")?;
    let rev = b.revision();
    b.set("hatch.pattern", "SOLID")?;
    b.apply("hatch.boundary")?;
    assert!(has_action(&b, "hatch.edit"));
    b.set("hatch.pattern", "ANSI31")?;
    b.apply("hatch.edit")?;
    b.undo(false)?;
    b.undo(false)?;
    assert_eq!(b.revision(), rev);
    b.args.start = [10., 10.];
    b.apply("hatch")?;
    assert!(has_action(&b, "hatch.edit"));
    b.undo(false)?;
    for cmd in ["dim.horizontal", "dim.vertical", "dimradius", "dimdiameter"] {
        b.apply(cmd)?;
        assert!(
            b.model
                .options()
                .iter()
                .any(|c| matches!(c,Control::Field{id,..} if id=="text.edit")),
            "{cmd}"
        );
        b.undo(false)?;
        assert_eq!(b.revision(), rev);
    }
    let mut b = Board::new(Box::new(cad::Cad::open(None)?));
    b.args.text = "원본".into();
    b.apply("mtext")?;
    b.set("text.edit", r"변경\P두 줄")?;
    b.undo(false)?;
    b.apply("select.all")?;
    assert!(
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Field{id,value,..} if id=="text.edit"&&value=="원본"))
    );
    Ok(())
}

#[test]
fn vector_direct_pointer_drag_and_double_click() -> Result<()> {
    let mut b = Board::new(Box::new(vector::Vector::open(None)?));
    b.args.vertices = vec![[10., 10.], [110., 10.], [110., 110.]];
    b.action("pline.finish")?;
    let original = b.revision();
    b.action("node")?;
    let from = b.camera.screen([110., 10.]);
    let to = b.camera.screen([155., 30.]);
    b.event(mark(Phase::Down, from))?;
    b.event(mark(Phase::Move, to))?;
    assert_eq!(b.revision(), original);
    b.event(mark(Phase::Up, to))?;
    assert!(b.model.node_pick([155., 30.], 0.01)?);
    assert!(b.model.node_pick([10., 10.], 0.01)?);
    b.undo(false)?;
    assert_eq!(b.revision(), original);
    let Event::Pointer(mut p) = mark(Phase::Down, b.camera.screen([35., 10.])) else {
        unreachable!()
    };
    p.clicks = 2;
    b.pointer(p)?;
    assert!(b.model.node_pick([35., 10.], 0.01)?);
    b.action("node.delete")?;
    assert!(!b.model.node_pick([35., 10.], 0.01)?);
    b.undo(false)?;
    assert!(b.model.node_pick([35., 10.], 0.01)?);
    b.undo(false)?;
    assert_eq!(b.revision(), original);
    Ok(())
}

#[test]
fn cad_angular_dimension_from_selected_lines() -> Result<()> {
    let mut b = Board::new(Box::new(cad::Cad::open(None)?));
    for end in [[60., 0.], [0., 60.]] {
        b.args.end = end;
        b.apply("line")?;
    }
    b.apply("select.all")?;
    let rev = b.revision();
    b.action("dimangular")?;
    let at = b.camera.screen([25., 25.]);
    b.event(mark(Phase::Down, at))?;
    b.event(mark(Phase::Up, at))?;
    assert!(
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Field{id,..} if id=="text.edit"))
    );
    b.undo(false)?;
    b.apply("select.all")?;
    assert_eq!(b.model.count(), 2);
    assert_eq!(b.revision(), rev);
    Ok(())
}

#[test]
fn vector_tracking_undo_preserves_korean_text() -> Result<()> {
    let mut b = Board::new(Box::new(vector::Vector::open(None)?));
    b.args.text = "간격 확인".into();
    b.apply("text")?;
    let rev = b.revision();
    b.set("text.tracking", "125")?;
    assert!(
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Field{id,value,..} if id=="text.tracking"&&value=="125"))
    );
    b.undo(false)?;
    assert_eq!(b.revision(), rev);
    assert!(
        b.model.options().iter().any(
            |c| matches!(c,Control::Field{id,value,..} if id=="text.edit"&&value=="간격 확인")
        )
    );
    Ok(())
}

#[test]
fn quick_drawing_controls_commit_one_step_and_fit_without_edits() -> Result<()> {
    for (id, tool) in [
        ("cad", "spline"),
        ("fig", "arrow"),
        ("fig", "section"),
        ("design", "line"),
        ("design", "frame.ellipse"),
        ("design", "frame.polygon"),
        ("design", "pline"),
        ("vector", "star"),
    ] {
        let mut b = open(id, None)?;
        let bar = b.view(SIZE)?.toolbar;
        let has = |bar: &[Control], key: &str| {
            bar.iter()
                .any(|c| matches!(c,Control::Button{id,..} if id==key))
        };
        for key in [tool, "select.all", "zoom.in", "zoom.reset", "fit"] {
            assert!(has(&bar, key), "{id} / {key}");
        }
        b.event(Event::Action(tool.into()))?;
        if matches!(tool, "spline" | "pline") {
            for p in [[200., 200.], [405., 230.], [410., 280.], [500., 200.]] {
                b.event(mark(Phase::Down, p))?;
                b.event(mark(Phase::Up, p))?;
            }
            b.event(Event::Action("pline.finish".into()))?;
        } else {
            b.event(mark(Phase::Down, [340., 200.]))?;
            b.event(mark(Phase::Up, [455., 300.]))?;
        }
        let rev = b.revision();
        assert_ne!(rev, 0, "{id} {tool}");
        b.event(Event::Action("select".into()))?;
        assert!(has(&b.view(SIZE)?.toolbar, "fit.selection"), "{id} {tool}");
        b.event(Event::Action("fit.selection".into()))?;
        b.event(Event::Action("zoom.reset".into()))?;
        assert_eq!(b.revision(), rev);
        b.event(Event::Undo)?;
        assert_eq!(b.revision(), 0, "{id} {tool}");
    }
    Ok(())
}

#[test]
fn freehand_strokes_preview_cancel_and_commit_one_edit() -> Result<()> {
    for id in ["fig", "vector", "design"] {
        let mut b = open(id, None)?;
        let before = b.view(SIZE)?;
        b.event(Event::Action("pencil".into()))?;
        b.event(mark(Phase::Down, [110., 200.]))?;
        b.event(mark(Phase::Move, [170., 80.]))?;
        b.event(Event::Visible(false))?;
        b.event(Event::Visible(true))?;
        assert_eq!(b.revision(), 0);
        assert!(!b.can_undo());
        b.event(mark(Phase::Down, [120., 240.]))?;
        for p in [[200., 130.], [260., 110.], [370., 130.], [470., 200.]] {
            b.event(mark(Phase::Move, p))?;
            assert_eq!(b.revision(), 0);
        }
        b.event(mark(Phase::Up, [540., 240.]))?;
        assert_ne!(raster(&before), raster(&b.view(SIZE)?), "{id}");
        b.event(Event::Undo)?;
        assert_eq!(b.revision(), 0);
        assert_eq!(raster(&before), raster(&b.view(SIZE)?), "{id}");
    }
    Ok(())
}

#[test]
fn inspector_shortcuts_and_vector_layer_changes_preserve_history() -> Result<()> {
    let mut b = Board::new(Box::new(vector::Vector::open(None)?));
    b.set("layer.add", "도면 기호")?;
    let revision = b.revision();
    let view = b.view(SIZE)?;
    for key in ["layers", "export", "node", "text"] {
        assert!(
            view.toolbar
                .iter()
                .any(|c| matches!(c,Control::Button{id,panel:true,..} if id==key)),
            "{key}"
        );
    }
    b.action("layers")?;
    let view = b.view(SIZE)?;
    assert!(matches!(&view.side[1],Control::Field{id,..} if id=="layer.add"));
    let id = view
        .side
        .iter()
        .find_map(|c| match c {
            Control::Button { id, label, .. } if label == "도면 기호" => Some(id.as_str()),
            _ => None,
        })
        .context("레이어 없음")?;
    b.action(id)?;
    assert_eq!(b.revision(), revision);
    let lock = id.replace("layer.", "lock.");
    b.action(&lock)?;
    assert!(
        b.model
            .options()
            .iter()
            .any(|c| matches!(c,Control::Button{id,active:true,..} if id==&lock))
    );
    b.undo(false)?;
    assert_eq!(b.revision(), revision);
    b.action("export")?;
    assert!(matches!(b.view(SIZE)?.side[1], Control::Export { .. }));
    assert_eq!(b.revision(), revision);
    Ok(())
}
