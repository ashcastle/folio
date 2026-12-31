use super::*;
use std::time::Instant;

const SIZE: Size = Size {
    w: 860.,
    h: 600.,
    scale: 1.5,
};

fn mouse(phase: Phase, at: Point) -> Event {
    Event::Pointer(Pointer {
        phase,
        button: Button::Left,
        at,
        delta: [0.; 2],
        clicks: 1,
        ctrl: false,
        shift: false,
        alt: false,
    })
}

fn click(s: &mut Solid, point: Point) -> Result<()> {
    s.event(mouse(Phase::Down, point))?;
    s.event(mouse(Phase::Up, point))
}

fn input(s: &mut Solid, name: &str, value: impl ToString) -> Result<()> {
    s.event(Event::Value(name.into(), value.to_string()))
}

fn run(s: &mut Solid, action: &str) -> Result<()> {
    s.event(Event::Action(action.into()))
        .with_context(|| format!("action {action} failed"))
}

fn volume(s: &mut Solid) -> Result<f64> {
    s.kernel.query("inspect.measure", json!({}))?["total"]["volume_mm3"]
        .as_f64()
        .context("missing measured volume")
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_plate() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("정밀 부품.solidcraft");
    let start = Instant::now();
    let mut s = Solid::open(None)?;
    let new = s.view(SIZE)?;
    assert!(new.scene.marks.iter().any(|m| matches!(m, Mark::Path(..))));
    let new_ms = start.elapsed().as_millis();
    run(&mut s, "box")?;
    input(&mut s, "body_name", "가공판")?;
    run(&mut s, "preview")?;
    assert_eq!(s.revision(), 0);
    assert!(!s.can_undo());
    assert_eq!(s.preview.as_ref().unwrap().bodies.len(), 1);
    assert!(s.model.bodies.is_empty());
    run(&mut s, "apply")?;
    let view = s.view(SIZE)?;
    assert!(
        view.scene
            .marks
            .iter()
            .any(|m| matches!(m, Mark::Image(..)))
    );
    let box_ms = start.elapsed().as_millis();
    let rev = s.revision();
    assert!(rev > 0 && s.can_undo());
    assert!((volume(&mut s)? - 24000.).abs() < 0.01);
    let begin = Instant::now();
    s.event(mouse(Phase::Down, [100., 90.]))?;
    for n in 0..20 {
        s.event(mouse(
            Phase::Move,
            [110. + n as f32 * 3., 100. + n as f32 * 2.],
        ))?;
        s.view(SIZE)?;
    }
    let drag = begin.elapsed().as_secs_f64() * 50.;
    s.event(mouse(Phase::Up, [170., 138.]))?;
    run(&mut s, "top")?;
    s.view(SIZE)?;
    let face = s.camera.xy([15., 20., 10.]);
    click(&mut s, face)?;
    assert!(matches!(s.selected.as_slice(), [Selection::Face { .. }]));
    assert_eq!(s.revision(), rev);
    run(&mut s, "measure")?;
    assert!(
        s.measure
            .notes
            .iter()
            .any(|line| line.contains("선택 면적") && line.contains("2400"))
    );
    run(&mut s, "hole")?;
    // A click projects from f32 canvas coordinates. Verify the pick, then
    // enter exact dimensions for a precise centre-spacing assertion below.
    assert!((s.field("x").parse::<f64>()? - 15.).abs() < 1e-4);
    assert!((s.field("y").parse::<f64>()? - 20.).abs() < 1e-4);
    input(&mut s, "x", 15)?;
    input(&mut s, "y", 20)?;
    run(&mut s, "apply")?;
    let hole = s.revision();
    let expected = 24000. - std::f64::consts::PI * 3. * 3. * 10.;
    assert!((volume(&mut s)? - expected).abs() < 0.1);
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), rev);
    s.event(Event::Redo)?;
    assert_eq!(s.revision(), hole);
    run(&mut s, "cylinder")?;
    for (key, n) in [
        ("radius", 4),
        ("height", 12),
        ("x", 45),
        ("y", 20),
        ("z", -1),
    ] {
        input(&mut s, key, n)?;
    }
    run(&mut s, "cut")?;
    run(&mut s, "apply")?;
    let expected = expected - std::f64::consts::PI * 4. * 4. * 10.;
    assert!((volume(&mut s)? - expected).abs() < 0.1);
    run(&mut s, "measure")?;
    assert!(s.measure.notes.iter().any(|s| s.contains("mm³")));
    for (i, p) in [[18., 20., 10.], [49., 20., 10.]].into_iter().enumerate() {
        let at = s.camera.xy(p);
        let Event::Pointer(mut pointer) = mouse(Phase::Down, at) else {
            unreachable!()
        };
        pointer.shift = i > 0;
        s.pointer(pointer)?;
        s.pointer(Pointer {
            phase: Phase::Up,
            ..pointer
        })?;
    }
    run(&mut s, "measure")?;
    assert!(
        s.measure
            .notes
            .iter()
            .any(|line| line.contains("중심 거리") && line.contains("30 mm")),
        "{:?}",
        s.measure
    );
    assert!(
        s.measure
            .notes
            .iter()
            .any(|line| line.contains("최소 거리") && line.contains("23 mm")),
        "{:?}",
        s.measure
    );
    let [a, b] = s
        .measure
        .witness
        .context("missing center distance endpoints")?;
    assert!((a.minus(b).norm() - 30.).abs() < 1e-6);
    run(&mut s, "home")?;
    s.view(SIZE)?;
    let saved = s.revision();
    s.write(&file, "")?;
    let preview = thumbnail(&file, SIZE).context("missing saved thumbnail")?;
    assert!(matches!(preview.scene.marks.as_slice(), [Mark::Image(..)]));
    assert!(preview.side.is_empty() && preview.toolbar.is_empty());
    let step = temp.path().join("검증.step");
    s.write(&step, "step")?;
    let png = temp.path().join("판.png");
    s.write(&png, "png")?;
    assert!(image::open(&png)?.width() >= SIZE.w as u32);
    assert_eq!(s.revision(), saved);
    s.kernel.disconnect();
    assert!((volume(&mut s)? - expected).abs() < 0.1);
    drop(s);
    for path in [&file, &step] {
        let start = Instant::now();
        let mut reopened = Solid::open(Some(path))?;
        reopened.view(SIZE)?;
        println!(
            "{} ready in {} ms",
            path.extension().unwrap().to_string_lossy(),
            start.elapsed().as_millis()
        );
        assert!((volume(&mut reopened)? - expected).abs() < 0.5);
    }
    println!("blank {new_ms} ms, first box {box_ms} ms, orbit {drag:.2} ms/frame");
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_reference_repair() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let file = tmp.path().join("모서리.sc");
    let mut source = Solid::open(None)?;
    source.change("solid.box", json!({"length":60,"width":40,"height":10}))?;
    for (edges, multiple) in [
        (json!([[30, 0, 10], [30, 40, 10]]), true),
        (json!([[30, 0, 10]]), false),
    ] {
        source.change("solid.chamfer", json!({"distance":2,"edges":edges}))?;
        source.write(&file, "")?;
        // Create the same missing edge name seen on older split-body parts.
        // Load as a plain design with no cached evaluation or thumbnail.
        let mut doc: Value = {
            let mut archive = zip::ZipArchive::new(std::fs::File::open(&file)?)?;
            serde_json::from_reader(archive.by_name("document.json")?)?
        };
        doc["features"][1]["edge_names"][0] = json!("?F1:missing|F1:top");
        let before = serde_json::to_vec(&doc)?;
        std::fs::write(&file, &before)?;
        let mut s = Solid::open(Some(&file))?;
        let original = s.revision();
        assert!(s.view(SIZE)?.status.contains("재생성 오류"));
        run(&mut s, "error.feature")?;
        assert_eq!(s.revision(), original);
        if multiple {
            assert!(s.repair.is_none());
            assert!(run(&mut s, "repair.apply").is_err());
            assert_eq!(s.revision(), original);
            source.event(Event::Undo)?;
            continue;
        }
        run(&mut s, "top")?;
        run(&mut s, "repair.pick")?;
        let face = s.camera.xy([30., 20., 10.]);
        assert!(click(&mut s, face).is_err());
        assert!(run(&mut s, "repair.apply").is_err());
        let edge = s.camera.xy([60., 20., 10.]);
        click(&mut s, edge)?;
        assert!(matches!(s.selected.as_slice(), [Selection::Edge { .. }]));
        assert!(click(&mut s, face).is_err());
        assert!(run(&mut s, "repair.apply").is_err());
        click(&mut s, edge)?;
        run(&mut s, "repair.cancel")?;
        assert_eq!(s.revision(), original);
        assert!((volume(&mut s)? - 24000.).abs() < 0.01);

        // Restore the original 60 mm edge, undo it, then use the 40 mm edge.
        run(&mut s, "repair.apply")?;
        assert!((volume(&mut s)? - 23880.).abs() < 0.01);
        assert!(s.model.features[1].error.is_none());
        s.event(Event::Undo)?;
        assert_eq!(s.revision(), original);
        run(&mut s, "error.feature")?;
        run(&mut s, "repair.pick")?;
        click(&mut s, edge)?;
        assert_eq!(s.revision(), original);
        run(&mut s, "repair.apply")?;
        assert!(s.model.features[1].error.is_none());
        let copy = tmp.path().join("복구한 모서리.solidcraft");
        s.write(&copy, "")?;
        let mut reopened = Solid::open(Some(&copy))?;
        assert!(reopened.model.features[1].error.is_none());
        assert!((volume(&mut reopened)? - 23920.).abs() < 0.01);
        assert_eq!(std::fs::read(&file)?, before);

        // An older face offset must be reattached to a face, not an edge.
        let face_file = tmp.path().join("윗면.sc");
        doc["features"][1] = json!({
            "id":2,"type":"offset_face","name":"윗면","suppressed":false,
            "distance":"2","faces":[[30,20,10]],"face_names":["?F1:top"]
        });
        std::fs::write(&face_file, serde_json::to_vec(&doc)?)?;
        let mut offset = Solid::open(Some(&face_file))?;
        offset.view(SIZE)?;
        run(&mut offset, "top")?;
        run(&mut offset, "error.feature")?;
        run(&mut offset, "repair.pick")?;
        assert!(click(&mut offset, edge).is_err());
        click(&mut offset, face)?;
        run(&mut offset, "repair.apply")?;
        assert!(offset.model.features[1].error.is_none());
        assert!((volume(&mut offset)? - 28800.).abs() < 0.01);
    }
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_sketch() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "sketch.xy")?;
    assert_eq!(s.tool, Tool::Rect);
    click(&mut s, square(-20., -10.))?;
    click(&mut s, square(20., 10.))?;
    assert_eq!(s.model.active_sketch().unwrap().profiles, 1);
    let draft = temp.path().join("복구.solidcraft");
    assert!(s.autosave(&draft)?);
    let recovery = Solid::open(Some(&draft))?;
    assert!(!recovery.model.sketches.is_empty());
    assert_eq!(recovery.model.sketches[0].profiles, 1);
    drop(recovery);
    run(&mut s, "finish")?;
    run(&mut s, "extrude")?;
    input(&mut s, "distance", "15")?;
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 12000.).abs() < 0.01);
    let feature = s.model.features.last().unwrap();
    let id = feature.id;
    let name = feature
        .inputs
        .first()
        .context("extrude has no editable parameter")?
        .0
        .clone();
    run(&mut s, &format!("feature:{id}"))?;
    input(&mut s, &format!("param:{name}"), "20")?;
    run(&mut s, "inputs")?;
    assert!((volume(&mut s)? - 16000.).abs() < 0.01);
    run(&mut s, "top")?;
    s.view(SIZE)?;
    let at = s.camera.xy([20., 0., 20.]);
    click(&mut s, at)?;
    assert!(matches!(s.selected.last(), Some(Selection::Edge { .. })));
    run(&mut s, "chamfer")?;
    run(&mut s, "apply")?;
    assert!(volume(&mut s)? < 16000.);
    let path = temp.path().join("설계.sc");
    s.write(&path, "")?;
    let mut reopened = Solid::open(Some(&path))?;
    assert_eq!(reopened.extension(), "sc");
    assert!((volume(&mut reopened)? - volume(&mut s)?).abs() < 0.1);
    let saved = reopened.revision();
    let first = reopened.model.sketches[0].feature;
    run(&mut reopened, &format!("feature:{first}"))?;
    run(&mut reopened, "edit.sketch")?;
    run(&mut reopened, "circle")?;
    input(&mut reopened, "radius", 2)?;
    run(&mut reopened, "apply")?;
    run(&mut reopened, "finish")?;
    assert_ne!(saved, reopened.revision());
    reopened.event(Event::Undo)?;
    assert_eq!(saved, reopened.revision());
    assert!((volume(&mut reopened)? - volume(&mut s)?).abs() < 0.1);
    Ok(())
}

fn square(x: f64, y: f64) -> Point {
    let mut camera = Camera {
        size: SIZE,
        ..Default::default()
    };
    camera.align(X, Y);
    camera.xy([x, y, 0.])
}

fn drag(s: &mut Solid, a: Point, b: Point) -> Result<()> {
    s.event(mouse(Phase::Down, a))?;
    s.event(mouse(Phase::Move, b))?;
    s.event(mouse(Phase::Up, b))
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_handles_clipboard_and_parts() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("부품.scprt");
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "box")?;
    let tip = s.handles().iter().find(|h| h.key == "length").unwrap().tip;
    let [a, b, _] = s.camera.project([0.; 3]);
    let [x, y, _] = s.camera.project(X.times(15.));
    drag(
        &mut s,
        tip,
        [tip[0] + (x - a) as f32, tip[1] + (y - b) as f32],
    )?;
    assert_eq!(s.field("length"), "75");
    assert!(s.preview.is_some());
    assert_eq!(s.revision(), 0);
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 30000.).abs() < 0.01);
    s.write(&path, "")?;
    let original = s.revision();
    run(&mut s, "body:0")?;
    let clip = s.copy(false)?.unwrap();
    assert_eq!(s.revision(), original);
    assert!(s.paste("arbitrary text").is_err());
    s.paste(&clip)?;
    assert_eq!(s.preview.as_ref().unwrap().bodies.len(), 2);
    assert!(s.copy);
    input(&mut s, "x", 95)?;
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 60000.).abs() < 0.01);
    run(&mut s, "body:1")?;
    run(&mut s, "delete")?;
    assert_eq!(s.model.bodies.len(), 1);
    s.event(Event::Undo)?;
    assert_eq!(s.model.bodies.len(), 2);
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), original);
    run(&mut s, "body:0")?;
    run(&mut s, "paint")?;
    input(&mut s, "opacity", 35)?;
    input(&mut s, "color", "#287bea")?;
    run(&mut s, "apply")?;
    let project = tmp.path().join("투명 부품.solidcraft");
    s.write(&project, "")?;
    let mut loaded = Solid::open(Some(&project))?;
    assert!((loaded.model.bodies[0].opacity - 0.35).abs() < 0.001);
    loaded.view(SIZE)?;
    let zip = tmp.path().join("부품.zip");
    s.write(&zip, "obj")?;
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&zip)?)?;
    assert!(archive.by_name("model.obj")?.size() > 10);
    let mut assembly = Solid::open(None)?;
    assembly.event(Event::Files("insert".into(), vec![path]))?;
    assert_eq!(assembly.model.bodies.len(), 1);
    let file = tmp.path().join("조립품.scasm");
    assembly.write(&file, "")?;
    let mut loaded = Solid::open(Some(&file))?;
    assert!((volume(&mut loaded)? - 30000.).abs() < 0.1);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_sketch_copy_and_constraints() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "sketch.xy")?;
    run(&mut s, "line")?;
    drag(&mut s, square(-20., 0.), square(20., 0.))?;
    run(&mut s, "select")?;
    click(&mut s, square(8., 0.))?;
    assert!(matches!(s.selected.last(), Some(Selection::Curve(_))));
    run(&mut s, "dimension")?;
    input(&mut s, "value", 50)?;
    run(&mut s, "apply")?;
    let sketch = s.model.active_sketch().unwrap();
    let [p, q] = [
        sketch.paths[0].first().unwrap(),
        sketch.paths[0].last().unwrap(),
    ];
    assert!((p.minus(*q).norm() - 50.).abs() < 0.01);
    // The midpoint of this dimensioned line coincides with the origin.
    let point = s.camera.xy(p.times(0.25).plus(q.times(0.75)));
    click(&mut s, point)?;
    let before = s.revision();
    let clip = s.copy(false)?.unwrap();
    assert_eq!(before, s.revision());
    s.paste(&clip)?;
    assert_eq!(s.model.active_sketch().unwrap().lines.len(), 2);
    assert_eq!(s.selected.len(), 1);
    let copied = s.revision();
    let cut = s.copy(true)?.unwrap();
    assert_eq!(s.model.active_sketch().unwrap().lines.len(), 1);
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), copied);
    s.kernel.disconnect();
    s.paste(&cut)?;
    assert_eq!(s.model.active_sketch().unwrap().lines.len(), 3);
    run(&mut s, "finish")?;
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_mesh_roundtrip() -> Result<()> {
    let root = tempfile::tempdir()?;
    let file = root.path().join("원본.stl");
    let mut source = Solid::open(None)?;
    source.view(SIZE)?;
    run(&mut source, "box")?;
    run(&mut source, "apply")?;
    source.write(&file, "stl")?;
    let original = std::fs::read(&file)?;
    let mut part = Solid::open(Some(&file))?;
    assert_eq!(part.extension(), "solidcraft");
    assert!(part.model.bodies[0].mesh);
    run(&mut part, "body:0")?;
    run(&mut part, "mesh.convert")?;
    run(&mut part, "preview")?;
    assert!(!part.preview.as_ref().unwrap().bodies[0].mesh);
    assert!(part.model.bodies[0].mesh);
    run(&mut part, "apply")?;
    assert!(!part.model.bodies[0].mesh);
    assert!((volume(&mut part)? - 24000.).abs() < 0.1);
    part.event(Event::Undo)?;
    assert!(part.model.bodies[0].mesh);
    assert_eq!(original, std::fs::read(&file)?);
    let sphere = root.path().join("곡면.stl");
    source.event(Event::Undo)?;
    run(&mut source, "sphere")?;
    run(&mut source, "apply")?;
    source.write(&sphere, "stl")?;
    let mut mesh = Solid::open(Some(&sphere))?;
    let before = mesh.model.bodies[0].facets.len();
    run(&mut mesh, "body:0")?;
    run(&mut mesh, "mesh.reduce")?;
    input(&mut mesh, "percentage", 0)?;
    assert!(run(&mut mesh, "apply").is_err());
    input(&mut mesh, "percentage", 45)?;
    run(&mut mesh, "apply")?;
    assert_eq!(mesh.model.bodies.len(), 2);
    assert!(mesh.model.bodies.iter().any(|b| b.facets.len() < before));
    assert!(mesh.model.bodies.iter().any(|b| b.facets.len() == before));
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_mass_and_interference() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    for (name, x) in [("가공판", 0), ("삽입체", 55), ("이격체", 82)] {
        run(&mut s, "box")?;
        input(&mut s, "body_name", name)?;
        input(&mut s, "x", x)?;
        run(&mut s, "apply")?;
    }
    run(&mut s, "fit")?;
    let revision = s.revision();
    run(&mut s, "center")?;
    let (at, label) = &s.measure.markers[0];
    assert_eq!(label, "질량 중심");
    assert!(at.minus([227. / 3., 20., 5.]).norm() < 1e-7);
    run(&mut s, "interference")?;
    assert_eq!(s.measure.markers.len(), 2);
    assert!(s.measure.notes.iter().any(|n| n.contains("13200 mm³")));
    run(&mut s, "body:0")?;
    run(&mut s, "center")?;
    assert!(s.measure.markers[0].0.minus([30., 20., 5.]).norm() < 1e-7);
    run(&mut s, "interference")?;
    assert_eq!(s.measure.markers.len(), 1);
    assert!(s.measure.markers[0].0.minus([57.5, 20., 5.]).norm() < 1e-7);
    assert!(s.measure.notes.iter().any(|n| n.contains("2000 mm³")));
    assert!(
        s.view(SIZE)?
            .scene
            .marks
            .iter()
            .any(|mark| { matches!(mark, Mark::Text(_, label, ..) if label == "1") })
    );
    s.set_selection(Some(Selection::Body("이격체".into())), true);
    run(&mut s, "interference")?;
    assert!(s.measure.markers.is_empty());
    assert_eq!(s.measure.notes[0], "간섭 0건");
    assert_eq!(s.revision(), revision);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_exchange_formats() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut part = Solid::open(None)?;
    part.view(SIZE)?;
    run(&mut part, "box")?;
    input(&mut part, "body_name", "가공판")?;
    run(&mut part, "apply")?;
    run(&mut part, "body:0")?;
    run(&mut part, "paint")?;
    input(&mut part, "color", "#ce3621")?;
    run(&mut part, "apply")?;
    let revision = part.revision();
    run(&mut part, "export")?;
    let controls = part.controls();
    for kind in ["step", "stl", "3mf", "3dm", "usdz", "glb", "obj"] {
        let ext = controls
            .iter()
            .find_map(|c| match c {
                Control::Export { id, ext, .. } if id == kind => Some(ext),
                _ => None,
            })
            .context("missing export option")?;
        let path = temp.path().join(format!(".folio-사본.{ext}"));
        // The host creates an empty temporary file before calling write.
        std::fs::File::create(&path)?;
        part.write(&path, kind)
            .with_context(|| format!("{kind} export"))?;
        assert_eq!(part.revision(), revision);
        let before = std::fs::read(&path)?;
        let model = if kind == "obj" {
            assert_eq!(ext, "zip");
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&before))?;
            for name in ["model.obj", "model.mtl"] {
                let mut output = std::fs::File::create(temp.path().join(name))?;
                assert!(std::io::copy(&mut zip.by_name(name)?, &mut output)? > 0);
            }
            let obj = temp.path().join("model.obj");
            assert!(std::fs::read_to_string(&obj)?.contains("mtllib model.mtl"));
            obj
        } else {
            path.clone()
        };
        let mut loaded = Solid::open(Some(&model)).with_context(|| format!("{kind} import"))?;
        assert_eq!(loaded.extension(), "solidcraft");
        assert!(loaded.model.bodies.iter().any(|b| !b.facets.is_empty()));
        assert!(
            loaded
                .view(SIZE)?
                .scene
                .marks
                .iter()
                .any(|m| matches!(m, Mark::Image(..)))
        );
        assert_eq!(before, std::fs::read(&path)?);
    }
    let cloud = temp.path().join("좌표.ply");
    std::fs::write(&cloud, b"ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n")?;
    let mut loaded = Solid::open(Some(&cloud))?;
    assert_eq!(loaded.model.clouds[0].count, 4);
    assert!(
        loaded
            .view(SIZE)?
            .scene
            .marks
            .iter()
            .any(|m| matches!(m, Mark::Image(..)))
    );
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_local_revolve_and_array() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "sketch.xz")?;
    for (key, value) in [("x", 10), ("y", 0), ("x2", 25), ("y2", 15)] {
        input(&mut s, key, value)?;
    }
    run(&mut s, "apply")?;
    run(&mut s, "finish")?;
    run(&mut s, "revolve")?;
    run(&mut s, "apply")?;
    let one = std::f64::consts::PI * (25. * 25. - 10. * 10.) * 15.;
    assert!((volume(&mut s)? - one).abs() < 0.05);
    run(&mut s, "array")?;
    input(&mut s, "count2", 2)?;
    input(&mut s, "spacing2", 65)?;
    run(&mut s, "apply")?;
    assert_eq!(s.model.bodies.len(), 6);
    assert!((volume(&mut s)? - one * 6.).abs() < 0.5);
    let all = s.camera.span;
    for point in s.model.bodies.iter().flat_map(|b| &b.points) {
        let [x, y] = s.camera.xy(point.at);
        assert!((0. ..SIZE.w).contains(&x) && (0. ..SIZE.h).contains(&y));
    }
    let revision = s.revision();
    run(&mut s, "body:1")?;
    let fit = |shift| {
        Event::Key(Key {
            key: "f".into(),
            shift,
            alt: false,
            ctrl: false,
        })
    };
    s.event(fit(true))?;
    assert!(s.camera.span < all * 0.7);
    assert_eq!(s.revision(), revision);
    s.event(fit(false))?;
    assert_eq!(s.camera.span, all);
    // Reopening this array exercises concurrent display meshing. Hidden
    // members retain their place in the browser with no triangles sent.
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("회전 배열.solidcraft");
    run(&mut s, "show:1")?;
    let view = s.view(SIZE)?;
    let toggles: Vec<_> = view
        .side
        .iter()
        .filter_map(|control| match control {
            Control::Button { id, label, .. } if id == "show:1" => Some(label.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(toggles, ["다시 표시"]);
    assert!(!s.model.bodies[1].visible);
    run(&mut s, "body:2")?;
    run(&mut s, "isolate")?;
    assert_eq!(s.model.bodies.iter().filter(|b| b.visible).count(), 1);
    assert!(s.model.bodies[2].visible);
    run(&mut s, "restore.bodies")?;
    assert_eq!(s.model.bodies.iter().filter(|b| b.visible).count(), 5);
    assert!(!s.model.bodies[1].visible);
    s.write(&path, "")?;
    let mut loaded = Solid::open(Some(&path))?;
    assert_eq!(loaded.model.bodies.len(), 6);
    for (i, (a, b)) in s.model.bodies.iter().zip(&loaded.model.bodies).enumerate() {
        assert_eq!(a.name, b.name);
        assert_eq!(a.facets.len(), b.facets.len());
        assert_eq!(b.facets.is_empty(), i == 1);
        assert_eq!(a.outlines.len(), b.outlines.len());
    }
    run(&mut loaded, "show:1")?;
    assert!(
        loaded
            .model
            .bodies
            .iter()
            .all(|b| b.visible && !b.facets.is_empty())
    );
    assert!((volume(&mut loaded)? - one * 6.).abs() < 0.5);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_parametric_counterbore() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "params")?;
    input(&mut s, "name", "plateWidth")?;
    input(&mut s, "expression", "40 mm")?;
    run(&mut s, "params.add")?;
    assert!(s.parameters.iter().any(|(name, _, _)| name == "plateWidth"));
    run(&mut s, "box")?;
    input(&mut s, "width", "plateWidth")?;
    run(&mut s, "apply")?;
    run(&mut s, "hole")?;
    for (key, value) in [("x", 20), ("y", 20), ("z", 10)] {
        input(&mut s, key, value)?;
    }
    run(&mut s, "hole.counterbore")?;
    run(&mut s, "apply")?;
    let removed = std::f64::consts::PI * (3. * 3. * 7. + 5. * 5. * 3.);
    assert!((volume(&mut s)? - (24000. - removed)).abs() < 0.05);
    run(&mut s, "params")?;
    input(&mut s, "param:plateWidth", "50 mm")?;
    run(&mut s, "inputs")?;
    assert!((volume(&mut s)? - (30000. - removed)).abs() < 0.05);
    Ok(())
}

#[test]
fn solid_tool_registry_and_assembly_units() -> Result<()> {
    let mut ids = std::collections::BTreeSet::new();
    for &(id, label, tool) in commands::TOOLS {
        assert!(ids.insert(id), "duplicate tool {id}");
        assert_eq!(tool.name(), label);
        assert!(!(tool.sketch() && tool.boolean()));
        assert!(!tool.drawing() || tool.sketch());
        let mut fields = std::collections::BTreeSet::new();
        for &(key, _, _) in tool.fields() {
            assert!(fields.insert(key), "{id}: {key}");
        }
    }
    let joint: kernel::Joint =
        serde_json::from_value(json!([17, "Hinge", "revolute", [["angle", 45.0]]]))?;
    assert_eq!(joint.id, 17);
    assert_eq!(joint.axes, [("angle".to_owned(), 45.)]);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_sweep_loft_and_path_preview() -> Result<()> {
    let mut s = Solid::open(None)?;
    let bar = s.view(SIZE)?.toolbar;
    for key in [
        "sketch",
        "sketch.xy",
        "revolve",
        "fillet",
        "chamfer",
        "assembly",
        "mirror",
        "array",
        "loft",
        "sweep",
        "zoom.in",
        "top",
        "home",
    ] {
        assert!(
            bar.iter()
                .any(|c| matches!(c,Control::Button{id,..} if id==key))
        );
    }
    for key in ["sketch", "assembly", "view", "export", "fillet", "sweep"] {
        assert!(
            bar.iter()
                .any(|c| matches!(c,Control::Button{id,panel:true,..} if id==key)),
            "{key}"
        );
    }
    run(&mut s, "view")?;
    let views = s.view(SIZE)?.toolbar;
    for key in ["wire", "smooth", "edges", "left", "bottom", "back"] {
        assert!(
            views
                .iter()
                .any(|c| matches!(c,Control::Button{id,..} if id==key)),
            "{key}"
        );
    }
    run(&mut s, "select")?;
    let span = s.camera.span;
    run(&mut s, "zoom.in")?;
    assert!(s.camera.span < span);
    run(&mut s, "zoom.out")?;
    assert!((s.camera.span - span).abs() < 1e-6);
    for id in ["sketch.xy", "circle"] {
        run(&mut s, id)?;
    }
    input(&mut s, "radius", 3)?;
    for id in ["apply", "finish", "sketch.xz", "line"] {
        run(&mut s, id)?;
    }
    input(&mut s, "x2", 0)?;
    input(&mut s, "y2", 20)?;
    for id in ["apply", "finish", "sweep"] {
        run(&mut s, id)?;
    }
    let revision = s.revision();
    run(&mut s, "preview")?;
    assert_eq!(s.preview.as_ref().unwrap().bodies.len(), 1);
    assert_eq!(s.revision(), revision);
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 180. * std::f64::consts::PI).abs() < 0.01);
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), revision);
    run(&mut s, "pipe")?;
    input(&mut s, "wall", 1)?;
    input(&mut s, "diameter", 6)?;
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 100. * std::f64::consts::PI).abs() < 0.01);

    let mut s = Solid::open(None)?;
    for (z, x, y) in [(0, 20, 10), (25, 10, 5)] {
        run(&mut s, "sketch")?;
        input(&mut s, "plane.offset", z)?;
        run(&mut s, "sketch.xy")?;
        run(&mut s, "rect.center")?;
        input(&mut s, "x2", x)?;
        input(&mut s, "y2", y)?;
        run(&mut s, "apply")?;
        run(&mut s, "finish")?;
    }
    run(&mut s, "loft")?;
    let ids: Vec<_> = s.model.sketches.iter().map(|s| s.feature).collect();
    assert!(run(&mut s, "apply").is_err());
    for id in ids {
        run(&mut s, &format!("section:{id}"))?;
    }
    run(&mut s, "apply")?;
    assert!((volume(&mut s)? - 35000. / 3.).abs() < 0.01);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_trim_and_split() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    run(&mut s, "sketch.xy")?;
    for coords in [[-20, 0, 20, 0], [0, -20, 0, 20]] {
        run(&mut s, "line")?;
        for (key, n) in ["x", "y", "x2", "y2"].into_iter().zip(coords) {
            input(&mut s, key, n)?;
        }
        run(&mut s, "apply")?;
    }
    let original = s.revision();
    run(&mut s, "trim")?;
    let at = s.camera.xy([10., 0., 0.]);
    click(&mut s, at)?;
    assert!(
        !s.model
            .active_sketch()
            .unwrap()
            .points
            .iter()
            .any(|(_, p)| p[0] > 0.1)
    );
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), original);
    run(&mut s, "break")?;
    click(&mut s, at)?;
    assert_eq!(s.model.active_sketch().unwrap().lines.len(), 3);
    let split = s.revision();
    run(&mut s, "spline")?;
    for pt in [[-20., 10.], [-10., 20.], [0., 25.]] {
        s.draw_at(pt)?;
    }
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), split);
    assert_eq!(s.anchors.len(), 2);
    s.draw_at([10., 15.])?;
    run(&mut s, "finish")?;
    assert!(s.model.active.is_none());
    assert!(s.model.sketches[0].lines.len() > 3);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_assembly_drive_roundtrip() -> Result<()> {
    let mut s = Solid::open(None)?;
    for (name, x) in [("Plate", 0), ("Arm", 100)] {
        run(&mut s, "box")?;
        input(&mut s, "body_name", name)?;
        input(&mut s, "x", x)?;
        run(&mut s, "apply")?;
    }
    for id in ["assembly", "body:0", "body:1", "components"] {
        run(&mut s, id)?;
    }
    assert_eq!(s.model.occurrences.len(), 2);
    let parts: Vec<_> = s
        .model
        .occurrences
        .iter()
        .map(|o| format!("part:{}", o.id))
        .collect();
    for id in parts {
        run(&mut s, &id)?;
    }
    run(&mut s, "kind:revolute")?;
    input(&mut s, "joint.name", "Hinge")?;
    run(&mut s, "joint.built")?;
    input(&mut s, "motion:0", 30)?;
    run(&mut s, "joint.drive")?;
    run(&mut s, "position.capture")?;
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("조립.solidcraft");
    s.write(&path, "")?;
    let mut reopened = Solid::open(Some(&path))?;
    let j = &reopened.model.joints[0];
    assert_eq!(j.name, "Hinge");
    assert!((j.axes[0].1 - 30.).abs() < 1e-5);
    let select = format!("joint:{}", j.id);
    run(&mut reopened, "assembly")?;
    run(&mut reopened, &select)?;
    run(&mut reopened, "joint.delete")?;
    assert!(reopened.model.joints.is_empty());
    reopened.event(Event::Undo)?;
    assert_eq!(reopened.model.joints.len(), 1);
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_motion_limits_and_scrub() -> Result<()> {
    let mut s = Solid::open(None)?;
    s.view(SIZE)?;
    for x in [0, 100] {
        run(&mut s, "box")?;
        input(&mut s, "x", x)?;
        run(&mut s, "component.new")?;
        run(&mut s, "apply")?;
    }
    run(&mut s, "assembly")?;
    let parts: Vec<_> = s
        .model
        .occurrences
        .iter()
        .map(|o| format!("part:{}", o.id))
        .collect();
    for id in parts {
        run(&mut s, &id)?;
    }
    run(&mut s, "kind:revolute")?;
    assert!(
        s.view(SIZE)?
            .toolbar
            .iter()
            .any(|c| matches!(c,Control::Button{id,..} if id=="joint.built"))
    );
    run(&mut s, "joint.built")?;
    let joint = s.model.joints[0].id;
    input(&mut s, "limit:0:0", -45)?;
    input(&mut s, "limit:0:1", 60)?;
    run(&mut s, "limit.set:0")?;
    input(&mut s, "motion:0", 85)?;
    run(&mut s, "joint.drive")?;
    assert!((s.model.joints[0].axes[0].1 - 60.).abs() < 1e-5);
    run(&mut s, "motion")?;
    input(&mut s, "study.name", "Hinge sweep")?;
    input(&mut s, "study.steps", 10)?;
    input(&mut s, &format!("track:{joint}:0"), "0=0, 5=30, 10=60")?;
    run(&mut s, "study.ease")?;
    run(&mut s, "study.save")?;
    let before = s.revision();
    click(&mut s, [SIZE.w * 0.5, SIZE.h - 76.])?;
    assert!((s.preview.as_ref().unwrap().joints[0].axes[0].1 - 30.).abs() < 1e-5);
    run(&mut s, "study.play")?;
    assert!(s.view(SIZE)?.repaint_ms.is_some());
    s.event(Event::Tick)?;
    assert!(s.preview.as_ref().unwrap().joints[0].axes[0].1 > 30.);
    run(&mut s, "study.play")?;
    assert!(s.view(SIZE)?.repaint_ms.is_none());
    assert_eq!(s.revision(), before);
    run(&mut s, "study.apply")?;
    assert_ne!(s.revision(), before);
    s.event(Event::Undo)?;
    assert_eq!(s.revision(), before);
    run(&mut s, "motion")?;
    run(&mut s, "study.delete")?;
    assert!(s.model.studies.is_empty());
    Ok(())
}

#[test]
#[ignore = "requires the built folio-solid worker"]
fn solid_native_nested_assembly() -> Result<()> {
    let mut s = Solid::open(None)?;
    for name in ["Frame", "Pin"] {
        run(&mut s, "assembly")?;
        input(&mut s, "part.name", name)?;
        run(&mut s, "part.create")?;
    }
    run(&mut s, "box")?;
    run(&mut s, "apply")?;
    run(&mut s, "part.root")?;
    let parent = s.model.occurrences[0].component;
    let root = format!("part:{}", s.model.occurrences[0].id);
    let pin = format!("part:{}", s.model.occurrences[1].id);
    assert_eq!(s.model.occurrences[1].parent, parent);
    for id in ["assembly", &pin, "part.unnest"] {
        run(&mut s, id)?;
    }
    assert_eq!(s.model.occurrences[1].parent, 0);
    for id in [&pin[..], &root, "part.nest"] {
        run(&mut s, id)?;
    }
    assert_eq!(s.model.occurrences[1].parent, parent);
    run(&mut s, &pin)?;
    input(&mut s, "x", 100)?;
    run(&mut s, "part.copy")?;
    assert_eq!(s.model.bodies.len(), 2);
    assert_eq!(
        s.model.occurrences[1].component,
        s.model.occurrences[2].component
    );
    s.event(Event::Undo)?;
    assert_eq!(s.model.bodies.len(), 1);
    Ok(())
}
