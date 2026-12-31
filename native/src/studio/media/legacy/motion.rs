use super::*;

fn child<'a>(node: &'a Value, id: &str) -> &'a Value {
    list(&node["children"])
        .iter()
        .find(|n| n["match"] == id)
        .unwrap_or(&Value::Null)
}
fn find<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
    if node["match"] == id {
        return Some(node);
    }
    list(&node["children"])
        .iter()
        .find_map(|node| find(node, id))
}
fn dimension(v: &Value, i: usize, default: f64) -> f64 {
    if v.is_array() {
        n(&v[i], default)
    } else {
        n(v, default)
    }
}
fn channel(prop: &Value, i: usize, t: f64, default: f64) -> f64 {
    let sample = |v: &Value| dimension(&v["value"]["v"], i, default);
    let keys = list(&prop["keys"]);
    let k = keys.partition_point(|key| sec(&key["time"]) <= t);
    if k == 0 {
        return sample(keys.first().unwrap_or(prop));
    }
    let a = &keys[k - 1];
    if k == keys.len() || a["out_interp"] == "Hold" {
        return sample(a);
    }
    let b = &keys[k];
    let (start, end) = (sec(&a["time"]), sec(&b["time"]));
    let f = ((t - start) / (end - start).max(EPS)).clamp(0., 1.);
    sample(a) + (sample(b) - sample(a)) * f
}
fn transform(
    doc: &Document,
    c: &mut Clip,
    group: &Value,
    size: [f64; 2],
    offset: [f64; 2],
) -> Result<()> {
    let mut times: Vec<_> = list(&group["children"])
        .iter()
        .flat_map(|prop| list(&prop["keys"]))
        .map(|key| sec(&key["time"]))
        .collect();
    ensure!(times.len() <= MAX_POINTS, "키프레임 수가 너무 많습니다.");
    times.sort_by(f64::total_cmp);
    times.dedup_by(|a, b| (*a - *b).abs() < EPS);
    let (width, height) = (doc.width as f64, doc.height as f64);
    let get = |t: f64| {
        let p = |id, i, f| channel(child(group, id), i, t, f);
        let sx = p("scale", 0, 100.) / 100.;
        let sy = p("scale", 1, 100.) / 100.;
        let x = p("position", 0, width / 2.) + (offset[0] - p("anchor", 0, offset[0])) * sx;
        let y = p("position", 1, height / 2.) + (offset[1] - p("anchor", 1, offset[1])) * sy;
        Pose {
            x: (x * 100. / width) as f32,
            y: (y * 100. / height) as f32,
            w: ((size[0] * sx * 100. / width).abs() as f32).max(0.01),
            h: ((size[1] * sy * 100. / height).abs() as f32).max(0.01),
            angle: p("rotation", 0, 0.) as f32,
            alpha: p("opacity", 0, 100.).clamp(0., 100.) as f32,
        }
    };
    c.pose = get(c.start);
    c.keys = times
        .into_iter()
        .map(|t| Keyframe {
            at: t - c.start,
            pose: get(t),
        })
        .collect();
    Ok(())
}

pub(super) fn effect(s: &mut Session, data: &Value) -> Result<()> {
    let items = object(data, "items")?;
    let active = data["activeComp"]
        .as_u64()
        .and_then(|i| items.get(&i.to_string()));
    let Some(comp) = active
        .filter(|v| v["kind"]["type"] == "Comp")
        .or_else(|| items.values().find(|v| v["kind"]["type"] == "Comp"))
        .map(|v| &v["kind"])
    else {
        ensure!(
            items.is_empty() || !s.assets.is_empty(),
            "편집 가능한 컴포지션이 없습니다."
        );
        return Ok(());
    };
    settings(s, comp)?;
    s.doc.background = rgb(&comp["background"], 0);
    for m in list(&comp["markers"]) {
        s.doc.markers.push(Marker {
            at: sec(&m["time"]),
            length: sec(&m["duration"]),
            name: title(&m["comment"], title(&m["chapter"], "마커")).into(),
        });
    }
    let layers = list(&comp["layers"]);
    ensure!(
        layers.len() <= MAX_LAYERS as usize,
        "레이어가 너무 많습니다."
    );
    for (i, layer) in layers.iter().rev().enumerate() {
        let base = &layer["source"];
        let props = &layer["props"];
        let item = base["item"]
            .as_u64()
            .and_then(|id| items.get(&id.to_string()))
            .unwrap_or(&Value::Null);
        let media = &item["kind"];
        let label = title(&layer["name"], title(&item["name"], "레이어"));
        let start = sec(&layer["in_point"]);
        let end = sec(&layer["out_point"]);
        let mut clip = Clip::new(Source::Silence, label, start, end - start);
        clip.layer = i as u16;
        clip.picture_off = !boolean(&layer["switches"]["video"], true);
        clip.audio_off = !boolean(&layer["switches"]["audio"], true);
        clip.solo = boolean(&layer["switches"]["solo"], false);
        let mut size = [
            n(&media["width"], s.doc.width as f64),
            n(&media["height"], s.doc.height as f64),
        ];
        let mut center = [size[0] / 2., size[1] / 2.];
        match title(&base["type"], "") {
            "Solid" => {
                clip.source = Source::Shape(Shape::Box);
                clip.color = rgb(&media["color"], 0);
            }
            "Footage" => {
                clip.source = source(s, title(&media["path"], label));
                let stretch = n(&layer["stretch"], 100.);
                clip.speed = 100. / stretch.abs();
                clip.reverse = stretch < 0.;
                clip.offset = ((start - sec(&layer["start_time"])) * clip.speed).max(0.);
            }
            "Text" => {
                let v = &find(props, "sourceText").unwrap_or(&Value::Null)["value"]["v"];
                let text = title(&v["text"], label);
                clip.source = Source::Title(text.into());
                clip.color = rgb(&v["fill"], 0xffffff);
                let height = n(&v["size"], 72.);
                size = [height * text.chars().count() as f64 * 0.8, height * 1.2];
                center = [0., 0.];
            }
            "Shape" => {
                let shape = [
                    ("rect", Shape::Box),
                    ("ellipse", Shape::Ellipse),
                    ("star", Shape::Star),
                ]
                .into_iter()
                .find_map(|(k, shape)| find(props, k).map(|p| (p, shape)));
                let Some((node, shape)) = shape else { continue };
                clip.source = Source::Shape(shape);
                let shape_size = &child(node, "size")["value"]["v"];
                let position = &child(node, "position")["value"]["v"];
                let diameter = 2. * n(&child(node, "outerRadius")["value"]["v"], 100.);
                size = [n(&shape_size[0], diameter), n(&shape_size[1], diameter)];
                center = [n(&position[0], 0.), n(&position[1], 0.)];
                if let Some(fill) = find(props, "fill") {
                    clip.color = rgb(&child(fill, "color")["value"]["v"], clip.color);
                }
            }
            _ => continue,
        }
        transform(&s.doc, &mut clip, child(props, "transform"), size, center)?;
        clip.blend = match title(&layer["blend_mode"], "") {
            "Multiply" => Blend::Multiply,
            "Add" => Blend::Add,
            "Screen" => Blend::Screen,
            _ => Blend::Normal,
        };
        add(s, clip)?;
    }
    ensure!(
        layers.is_empty() || !s.doc.clips.is_empty(),
        "가져올 수 있는 레이어가 없습니다."
    );
    Ok(())
}

pub(super) fn aep(s: &mut Session, bytes: &[u8]) -> Result<()> {
    use craft_aep::{Project, ShapeItem, parse_any};
    let file = parse_any(bytes)?;
    let project = Project::new(&file).context("AEP 프로젝트를 읽을 수 없습니다.")?;
    let comp = project
        .all_items()
        .into_iter()
        .find_map(|item| item.comp())
        .context("컴포지션이 없습니다.")?;
    let header = comp.header().context("컴포지션 설정이 없습니다.")?;
    s.doc.width = header.width.into();
    s.doc.height = header.height.into();
    project::dimensions(s.doc.width, s.doc.height)?;
    s.doc.fps = header.frame_rate().unwrap_or(30.).round().clamp(1., 120.) as u32;
    let [r, g, b] = header.background;
    s.doc.background = u32::from_be_bytes([0, r, g, b]);
    let items: Vec<_> = comp.layers().collect();
    ensure!(
        items.len() <= MAX_LAYERS as usize,
        "레이어가 너무 많습니다."
    );
    for (i, layer) in items.into_iter().rev().enumerate() {
        let Some(h) = layer.header() else { continue };
        if h.is_guide() || h.is_null_object() {
            continue;
        }
        let start = h.in_point().and_then(|t| t.to_f64()).unwrap_or(0.);
        let end = h
            .out_point()
            .and_then(|t| t.to_f64())
            .or_else(|| header.duration_seconds())
            .unwrap_or(1.);
        let mut c = Clip::new(
            Source::Silence,
            layer.name().unwrap_or_else(|| h.name_copy.clone()),
            start,
            end - start,
        );
        c.layer = i as u16;
        c.solo = h.is_solo();
        c.picture_off = !h.is_video_enabled();
        c.audio_off = !h.is_audio_enabled();
        let mut size;
        if let Some(text) = layer.text_document() {
            c.color = color(text.fill_rgb());
            size = [
                text.font_size * text.text.chars().count() as f64 * 0.8,
                text.font_size * 1.2,
            ];
            c.source = Source::Title(text.text);
        } else if let Some(source_item) =
            project.layer_source(&layer).and_then(|item| item.footage())
        {
            size = [source_item.width as f64, source_item.height as f64];
            if let Some(rgb) = source_item.solid_rgb() {
                c.source = Source::Shape(Shape::Box);
                c.color = color(rgb.map(f64::from));
            } else {
                c.source = source(
                    s,
                    source_item
                        .path
                        .as_deref()
                        .or(source_item.name.as_deref())
                        .unwrap_or(&c.name),
                );
            }
        } else {
            let mut rect = None;
            for shape in layer.shape_groups().into_iter().flat_map(|g| g.items) {
                match shape {
                    ShapeItem::Rect { size: Some(d), .. } => rect = Some(d.value),
                    ShapeItem::Fill { color: Some(v), .. } => {
                        c.color = color([v.value[1], v.value[2], v.value[3]])
                    }
                    _ => {}
                }
            }
            let Some(dim) = rect else { continue };
            size = dim;
            c.source = Source::Shape(Shape::Box);
        }
        if let Some(t) = layer.transform(s.doc.width, s.doc.height) {
            c.pose.x = (t.position.value[0] * 100. / s.doc.width as f64) as f32;
            c.pose.y = (t.position.value[1] * 100. / s.doc.height as f64) as f32;
            c.pose.angle = t.rotation_degrees.value as f32;
            c.pose.alpha = t.opacity_percent.value as f32;
            size[0] *= t.scale_percent.value[0].abs() / 100.;
            size[1] *= t.scale_percent.value[1].abs() / 100.;
        }
        c.pose.w = (size[0] as f32 * 100. / s.doc.width as f32).max(0.01);
        c.pose.h = (size[1] as f32 * 100. / s.doc.height as f32).max(0.01);
        add(s, c)?;
    }
    ensure!(
        !s.doc.clips.is_empty(),
        "가져올 수 있는 AEP 레이어가 없습니다."
    );
    Ok(())
}
