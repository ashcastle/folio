use super::super::check::*;
use super::*;
use tempfile::tempdir;

#[test]
fn embedded_generators_and_native_package_roundtrip() -> Result<()> {
    let tmp = tempdir()?;
    let mut editor = Material::open(None)?;
    editor.event(action("resolution.128"))?;
    let view = editor.view(SIZE)?;
    assert!(
        view.scene
            .marks
            .iter()
            .any(|m| matches!(m,Mark::Image(_,img) if img.width()>120))
    );
    let preview = editor.render.as_ref().unwrap();
    preview.require_outputs()?;
    assert_eq!(preview.maps.len(), 4);
    let original = preview.maps[&Channel::BaseColor].clone();
    assert!(
        original.pixels().any(|p| p != &original[(0, 0)]),
        "The default material should show a pattern"
    );
    editor.event(field("param.gradient@color1", "#27790f"))?;
    editor.view(SIZE)?;
    let edited = editor.render.as_ref().unwrap().maps[&Channel::BaseColor].clone();
    assert!(edited != original);
    editor.event(action("insert.param.gradient"))?;
    editor.event(action("remove.param.gradient@1"))?;
    editor.view(SIZE)?;
    let preview = editor.render.as_ref().unwrap().maps[&Channel::BaseColor].clone();
    for (fmt, ext) in [("", "mcraft"), ("mcmat", "mcmat"), ("sbs", "sbs")] {
        let path = tmp.path().join(format!("surface.{ext}"));
        editor.write(&path, fmt)?;
        let mut again = Material::open(Some(&path))?;
        assert!(
            again.can_replace_source(),
            "{ext} {:?}",
            again.model().warning
        );
        again.view(SIZE)?;
        let actual = again.render.as_ref().unwrap();
        actual.require_outputs()?;
        assert_eq!(actual.maps.len(), 4);
        assert!(
            preview == actual.maps[&Channel::BaseColor],
            "{ext} pixel mismatch"
        );
        assert_eq!(
            again.model().graph().connections.len(),
            editor.model().graph().connections.len()
        );
    }
    let zip = tmp.path().join("maps.zip");
    editor.write(&zip, "maps")?;
    let parts = archive::unpack(&fs::read(zip)?)?;
    assert!(parts.contains_key("normal.png") && parts.contains_key("roughness.png"));
    let color = raster::decode(&parts["baseColor.png"], "png")?.into_rgba8();
    assert!(*preview == color);
    Ok(())
}

#[test]
fn material_drags_group_undo_and_reject_graph_cycles() -> Result<()> {
    let mut doc = Material::open(None)?;
    doc.view(SIZE)?;
    let id = doc.model().id()?;
    let before = doc.model().node()?.pos;
    let [x, y, w, h] = doc
        .layout
        .cards
        .iter()
        .find(|card| card.id == id)
        .unwrap()
        .rect;
    for (dx, phase) in [
        (0., Phase::Down),
        (8., Phase::Move),
        (22., Phase::Move),
        (28., Phase::Up),
    ] {
        doc.event(pointer(phase, [x + w * 0.5 + dx, y + h * 0.5]))?;
    }
    assert_ne!(doc.model().node()?.pos, before);
    assert!(doc.render.is_some());
    doc.event(Event::Undo)?;
    assert_eq!(doc.model().node()?.pos, before);
    assert_eq!(doc.revision(), 0);
    doc.event(Event::Redo)?;
    assert_ne!(doc.model().node()?.pos, before);
    doc.event(action("add.blur"))?;
    let blurred = doc.model().id()?;
    assert_eq!(
        doc.model().graph().input_of(blurred, "input").unwrap().from,
        id
    );
    doc.event(action("wire.output"))?;
    doc.event(action(&format!("select.{}", id.0)))?;
    let before = doc.revision();
    assert!(doc.event(action("connect.input")).is_err());
    assert_eq!(doc.revision(), before);
    assert_ne!(
        doc.model().graph().input_of(id, "input").unwrap().from,
        blurred
    );
    Ok(())
}

#[test]
fn uniform_color_to_texture_and_standalone_bitmap() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("albedo.png");
    let mut doc = Material::open(None)?;
    doc.event(action("resolution.128"))?;
    doc.event(action("add.uniform"))?;
    doc.event(field("param.color", "#52c9ab"))?;
    doc.event(action("assign.baseColor"))?;
    doc.write(&path, "png")?;
    let exported = image::open(&path)?.into_rgba8();
    assert_eq!(exported.dimensions(), (128, 128));
    assert_eq!(exported[(0, 0)].0, [82, 201, 171, 255]);
    png(&path, 128, 128)?;
    doc.event(Event::Files("drop".into(), vec![path.clone()]))?;
    doc.event(action("assign.baseColor"))?;
    fs::remove_file(&path)?;
    for (fmt, ext) in [("", "mcraft"), ("mcmat", "mcmat")] {
        let project = dir.path().join(format!("packed.{ext}"));
        doc.write(&project, fmt)?;
        let maps = maps_from(&fs::read(&project)?, ext, 128)?;
        let image = &maps[&Channel::BaseColor];
        assert!(image[(100, 100)][0] > image[(20, 20)][0]);
        assert_eq!(image.dimensions(), (128, 128));
        let mut t = super::super::texture::Texture::open(None)?;
        t.event(field("resolution", "128"))?;
        t.event(Event::Files("drop".into(), vec![project]))?;
        assert!(t.can_undo());
    }
    Ok(())
}

#[test]
fn bundled_generator_and_dynamic_properties_are_editable() -> Result<()> {
    let mut doc = Material::open(None)?;
    doc.event(action("resolution.128"))?;
    doc.event(action("source.checker_1"))?;
    doc.event(action("assign.baseColor"))?;
    doc.view(SIZE)?;
    let initial = doc.render.as_ref().unwrap().maps[&Channel::BaseColor].clone();
    doc.event(action("toggle.param.Rotate_45_Degrees"))?;
    doc.view(SIZE)?;
    assert!(doc.render.as_ref().unwrap().maps[&Channel::BaseColor] != initial);
    doc.event(action("add.blur"))?;
    doc.event(field("param.intensity", "4.5"))?;
    let before = doc.revision();
    assert!(doc.event(field("param.intensity", "NaN")).is_err());
    assert!(doc.event(action("source.../nonlibrary.sbs")).is_err());
    assert_eq!(doc.revision(), before);
    doc.event(action("add.curve"))?;
    doc.event(action("insert.param.curve"))?;
    doc.event(field("param.curve@point1", "0.5, 0.7"))?;
    doc.event(action("assign.roughness"))?;
    doc.view(SIZE)?;
    doc.render.as_ref().unwrap().require_outputs()?;
    Ok(())
}

#[test]
fn packaged_functions_resolve_but_unrecognized_references_do_not() -> Result<()> {
    let bytes = formats::sbs::library::read("sbs://cells_4.sbs").map_err(anyhow::Error::msg)?;
    let model = Model::read(&bytes, "mcraft")?;
    assert!(
        model
            .package
            .dependencies
            .contains_key("sbs://functions.sbs")
    );
    let cooked = engine::render(&model, 64, &Mutex::new(eval::Cache::new(32 * MIB)), true)?;
    cooked.require_outputs()?;
    let mut altered = model.package.clone();
    let instance = altered.graphs[0].instances_mut().next().unwrap();
    instance.package = "file:///nonexistent/private.sbs".into();
    let source = formats::sbs::write_sbs(&altered)?;
    let unknown = Model::read(&source, "sbs")?;
    assert!(unknown.warning.is_some());
    assert!(
        unknown
            .package
            .dependencies
            .keys()
            .all(|s| s.starts_with("sbs://"))
    );
    Ok(())
}

#[test]
fn selected_graph_reopens_and_can_be_used_in_texture() -> Result<()> {
    let mut doc = Material::open(None)?;
    doc.event(action("new-graph"))?;
    doc.event(action("resolution.128"))?;
    doc.event(field("param.color", "#e07846"))?;
    let project = doc.model().project_bytes()?;
    let reopened = Model::read(&project, "mcraft")?;
    assert_eq!(reopened.graph().sbs_path(), doc.model().graph().sbs_path());
    assert_eq!(reopened.node()?.def, "uniform");
    let maps = maps_from(&project, "mcraft", 128)?;
    assert_eq!(maps[&Channel::BaseColor][(0, 0)].0, [224, 120, 70, 255]);
    Ok(())
}

#[test]
fn sixteen_bit_height_path_never_passes_through_display_pixels() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("height.png");
    let original = image::ImageBuffer::from_fn(128u32, 128u32, |x, y| {
        image::Luma([1 + (x + y * 128) as u16])
    });
    original.save(&path)?;
    let mut editor = Material::open(None)?;
    editor.event(action("resolution.128"))?;
    editor.event(Event::Files("drop".into(), vec![path.clone()]))?;
    editor.event(action("assign.height"))?;
    let work = dir.path().join("bump.mcraft");
    editor.write(&work, "")?;
    fs::remove_file(&path)?;
    let mut again = Material::open(Some(&work))?;
    let bitmap = &again.model().package.resources.first().unwrap().bytes;
    let raw = image::load_from_memory(bitmap.as_slice())?;
    assert_eq!(raw.color(), image::ColorType::L16);
    assert!(raw.to_luma16() == original);
    again.event(action("channel.height"))?;
    again.write(&path, "png16")?;
    let result = image::open(&path)?;
    assert!(result.color().bits_per_pixel() >= 16);
    let distinct = result
        .to_luma16()
        .pixels()
        .map(|v| v[0])
        .collect::<std::collections::BTreeSet<_>>();
    assert!(
        distinct.len() > 256,
        "only {} distinct values",
        distinct.len()
    );
    let zip = dir.path().join("maps.zip");
    again.write(&zip, "maps16")?;
    let archive = archive::unpack(&fs::read(zip)?)?;
    assert!(archive.contains_key("baseColor.png"));
    assert!(archive["height.png"] == fs::read(path)?);
    Ok(())
}

#[test]
fn dropped_material_instances_embed_graphs_and_bitmaps_in_private_namespaces() -> Result<()> {
    let dir = tempdir()?;
    let image = dir.path().join("base.png");
    png(&image, 128, 128)?;
    let mut source = Material::open(None)?;
    source.event(action("resolution.128"))?;
    source.event(Event::Files("drop".into(), vec![image.clone()]))?;
    source.event(action("assign.baseColor"))?;
    source.view(SIZE)?;
    let original = source.render.as_ref().unwrap().maps[&Channel::BaseColor].clone();
    let mat = dir.path().join("source.mcraft");
    source.write(&mat, "")?;
    fs::remove_file(&image)?;

    let mut destination = Material::open(None)?;
    destination.event(action("resolution.128"))?;
    destination.event(Event::Files("drop".into(), vec![mat.clone(), mat.clone()]))?;
    fs::remove_file(mat)?;
    assert_eq!(destination.model().package.dependencies.len(), 2);
    destination.event(action("assign.roughness"))?;
    let instance = destination.model().id()?;
    assert!(
        destination
            .model()
            .graph()
            .connections
            .iter()
            .any(|e| e.from == instance && e.from_port == "roughness")
    );
    destination.event(action("assign.baseColor"))?;
    destination.view(SIZE)?;
    let render = destination.render.as_ref().unwrap();
    render.require_outputs()?;
    assert!(render.maps[&Channel::BaseColor] == original);
    let combined = dir.path().join("combined.mcraft");
    destination.write(&combined, "")?;
    let mut again = Material::open(Some(&combined))?;
    assert!(again.can_replace_source(), "{:?}", again.model().warning);
    again.view(SIZE)?;
    let render = again.render.as_ref().unwrap();
    render.require_outputs()?;
    assert!(render.maps[&Channel::BaseColor] == original);
    Ok(())
}

#[test]
fn opening_an_image_creates_a_portable_bitmap_graph_and_rewires_atomically() -> Result<()> {
    let dir = tempdir()?;
    let image = dir.path().join("sample.png");
    png(&image, 128, 64)?;
    let mut doc = Material::open(Some(&image))?;
    fs::remove_file(&image)?;
    let src = doc.model().id()?;
    assert_eq!(doc.model().graph().size_px(), [128, 64]);
    doc.event(field("graph-name", "Sample"))?;
    doc.event(field("width", "64"))?;
    doc.event(action("add.blur"))?;
    let old = doc.model().id()?;
    doc.event(action("duplicate-unlinked"))?;
    let new = doc.model().id()?;
    assert!(doc.model().graph().input_of(new, "input").is_none());
    doc.pending = Some(Wire {
        from: src,
        output: doc.model().first_output(src)?,
        detach: Some((old, "input".into())),
    });
    doc.event(action("connect.input"))?;
    assert!(doc.model().graph().input_of(old, "input").is_none());
    assert_eq!(
        doc.model().graph().input_of(new, "input").unwrap().from,
        src
    );
    doc.event(Event::Undo)?;
    assert!(doc.model().graph().input_of(old, "input").is_some());
    let path = dir.path().join("bitmap.mcraft");
    doc.write(&path, "")?;
    let mut again = Material::open(Some(&path))?;
    assert_eq!(again.model().graph().name, "Sample");
    assert_eq!(again.model().graph().size_px(), [64; 2]);
    again.view(SIZE)?;
    assert_eq!(again.model().package.resources.len(), 1);
    assert!(
        again.render.as_ref().unwrap().maps[&Channel::BaseColor]
            .pixels()
            .any(|p| p[0] > 100)
    );
    Ok(())
}

#[test]
fn group_annotations_move_together_and_reopen_in_sbs() -> Result<()> {
    let mut doc = Material::open(None)?;
    doc.event(action("new-graph"))?;
    doc.event(action("add-comment"))?;
    doc.event(field("item-text", "Albedo & 표면"))?;
    doc.event(field("item-x", "198"))?;
    doc.event(field("item-y", "20"))?;
    doc.event(action("select-all"))?;
    doc.event(action("add-frame"))?;
    doc.event(field("item-text", "처리 <1>"))?;
    doc.event(field("item-color", "#287CB1"))?;
    doc.event(field("item-description", "첫 단계"))?;
    doc.view(SIZE)?;
    let frame = doc.model().graph().frames[0].rect;
    let [x, y, w, _] = doc.layout.screen(frame);
    let start = [x + w / 2., y + 8.];
    doc.event(pointer(Phase::Down, start))?;
    doc.event(pointer(Phase::Move, [start[0] + 5., start[1] + 8.]))?;
    doc.event(pointer(Phase::Up, [start[0] + 30., start[1] + 8.]))?;
    let g = doc.model().graph();
    let dx = g.frames[0].rect[0] - frame[0];
    assert!(dx > 0.);
    assert!((g.nodes[0].pos[0] - dx).abs() < 0.001);
    assert!((g.comments[0].pos[0] - 198. - dx).abs() < 0.001);
    let reopened = Model::read(&doc.model().project_bytes()?, "mcraft")?;
    assert_eq!(reopened.graph().comments[0].text, "Albedo & 표면");
    assert_eq!(reopened.graph().frames[0].title, "처리 <1>");
    assert_eq!(reopened.graph().frames[0].description, "첫 단계");
    doc.event(Event::Undo)?;
    assert_eq!(doc.model().graph().frames[0].rect, frame);
    assert_eq!(doc.model().graph().nodes[0].pos, [0., 0.]);
    doc.event(action("frame-contents"))?;
    assert_eq!(doc.model().selection().len(), 2);
    doc.event(action("annotation.0"))?;
    doc.event(action("delete"))?;
    assert!(doc.model().graph().frames.is_empty());
    assert_eq!(doc.model().graph().nodes.len(), 2);
    Ok(())
}

#[test]
fn multi_node_alignment_linked_copies_and_graph_templates() -> Result<()> {
    let mut doc = Material::open(None)?;
    doc.event(action("empty-graph"))?;
    for name in ["uniform", "blur", "normal"] {
        doc.event(action(&format!("add.{name}")))?;
    }
    doc.event(action("select-all"))?;
    let ids = doc.model().selection();
    doc.event(action("align.left"))?;
    doc.event(action("align.vdistribute"))?;
    let g = doc.model().graph();
    assert_eq!(g.nodes[0].pos[0], g.nodes[2].pos[0]);
    assert!(g.nodes[2].pos[1] > g.nodes[1].pos[1]);
    doc.event(action("duplicate"))?;
    let copies = doc.model().selection();
    assert_eq!(copies.len(), 3);
    let g = doc.model().graph();
    assert_eq!(g.input_of(copies[1], "input").unwrap().from, copies[0]);
    assert_ne!(copies[0], ids[0]);
    doc.event(action("delete"))?;
    assert_eq!(doc.model().graph().nodes.len(), 3);
    doc.event(Event::Undo)?;
    assert_eq!(doc.model().selection(), copies);
    doc.event(action(&format!("select.{}", ids[1].0)))?;
    doc.event(action("select-downstream"))?;
    doc.event(action("duplicate-unlinked"))?;
    let ids = doc.model().selection();
    let g = doc.model().graph();
    assert!(g.input_of(ids[0], "input").is_none());
    assert_eq!(g.input_of(ids[1], "input").unwrap().from, ids[0]);
    doc.event(action("pbr-graph"))?;
    doc.event(action("duplicate-graph"))?;
    assert_eq!(doc.model().graph().connections.len(), 6);
    let maps = maps_from(&doc.model().project_bytes()?, "mcraft", 64)?;
    for ch in [
        Channel::BaseColor,
        Channel::Normal,
        Channel::Roughness,
        Channel::Metallic,
        Channel::Height,
        Channel::AmbientOcclusion,
    ] {
        assert!(maps.contains_key(&ch), "{ch:?}");
    }
    Ok(())
}
