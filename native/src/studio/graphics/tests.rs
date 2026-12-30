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
