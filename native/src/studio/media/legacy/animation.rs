use super::*;
use svgtypes::{SimplePathSegment as S, SimplifyingPathParser};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(in crate::studio::media) enum Command {
    Move(Point),
    Line(Point),
    Quad(Point, Point),
    Cubic(Point, Point, Point),
    Close,
}
impl Command {
    fn transform(&mut self, mut map: impl FnMut(Point) -> Point) {
        match self {
            Self::Move(a) | Self::Line(a) => *a = map(*a),
            Self::Quad(a, b) => {
                *a = map(*a);
                *b = map(*b);
            }
            Self::Cubic(a, b, c) => {
                *a = map(*a);
                *b = map(*b);
                *c = map(*c);
            }
            Self::Close => {}
        }
    }
    pub(in crate::studio::media) fn valid(&self) -> bool {
        let mut valid = true;
        self.clone().transform(|p| {
            valid &= p[0].abs() <= 5. && p[1].abs() <= 5.;
            p
        });
        valid
    }
}
pub(in crate::studio::media) fn path(
    commands: &[Command],
    w: f32,
    h: f32,
) -> Result<tiny_skia::Path> {
    let mut b = tiny_skia::PathBuilder::new();
    for command in commands {
        match *command {
            Command::Move([x, y]) => b.move_to(x * w, y * h),
            Command::Line([x, y]) => b.line_to(x * w, y * h),
            Command::Quad([a, b1], [x, y]) => b.quad_to(a * w, b1 * h, x * w, y * h),
            Command::Cubic([a, b1], [c, d], [x, y]) => {
                b.cubic_to(a * w, b1 * h, c * w, d * h, x * w, y * h)
            }
            Command::Close => b.close(),
        }
    }
    b.finish().context("애니메이션의 벡터 경로를 확인하세요.")
}

type Matrix = [f32; 6];
const ID: Matrix = [1., 0., 0., 1., 0., 0.];
fn vector(
    doc: &Document,
    mut commands: Vec<Command>,
    [a, b, c, d, e, f]: Matrix,
    filled: bool,
    mut clip: Clip,
) -> Result<Clip> {
    let mut low = [f32::INFINITY; 2];
    let mut high = [f32::NEG_INFINITY; 2];
    for item in &mut commands {
        item.transform(|[x, y]| {
            let pt = [x * a + y * c + e, x * b + y * d + f];
            for j in 0..2 {
                low[j] = low[j].min(pt[j]);
                high[j] = high[j].max(pt[j]);
            }
            pt
        });
    }
    let w = (high[0] - low[0]).max(1.);
    let h = (high[1] - low[1]).max(1.);
    clip.pose.x = (low[0] + w / 2.) * 100. / doc.width as f32;
    clip.pose.y = (low[1] + h / 2.) * 100. / doc.height as f32;
    clip.pose.w = w * 100. / doc.width as f32;
    clip.pose.h = h * 100. / doc.height as f32;
    for item in &mut commands {
        item.transform(|[x, y]| [(x - low[0]) / w, (y - low[1]) / h]);
    }
    path(&commands, 1., 1.)?;
    clip.source = Source::Vector(commands, filled);
    Ok(clip)
}
fn svg(value: &Value, available: &mut usize) -> Result<Vec<Command>> {
    let mut out = vec![];
    let point = |x: f64, y: f64| [x as f32, y as f32];
    let xy = |v: &Value| point(n(&v["x"], 0.), n(&v["y"], 0.));
    if let Some(data) = value.as_str() {
        for segment in SimplifyingPathParser::from(data) {
            ensure!(out.len() < *available, "벡터 경로가 너무 큽니다.");
            out.push(match segment? {
                S::MoveTo { x, y } => Command::Move(point(x, y)),
                S::LineTo { x, y } => Command::Line(point(x, y)),
                S::Quadratic { x1, y1, x, y } => Command::Quad(point(x1, y1), point(x, y)),
                S::CurveTo {
                    x1,
                    y1,
                    x2,
                    y2,
                    x,
                    y,
                } => Command::Cubic(point(x1, y1), point(x2, y2), point(x, y)),
                S::ClosePath => Command::Close,
            });
        }
    } else {
        for cmd in list(&value["cmds"]) {
            ensure!(out.len() < *available, "벡터 경로가 너무 큽니다.");
            let p = if let Some(v) = cmd.get("MoveTo") {
                Command::Move(xy(v))
            } else if let Some(v) = cmd.get("LineTo") {
                Command::Line(xy(v))
            } else if let Some(v) = cmd.get("QuadTo") {
                Command::Quad(xy(&v[0]), xy(&v[1]))
            } else if let Some(v) = cmd.get("CubicTo") {
                Command::Cubic(xy(&v[0]), xy(&v[1]), xy(&v[2]))
            } else if cmd == "Close" {
                Command::Close
            } else {
                continue;
            };
            out.push(p);
        }
    }
    *available -= out.len();
    Ok(out)
}

fn text_clip(doc: &Document, mut c: Clip, text: &str, x: f32, y: f32, size: f32) -> Clip {
    c.source = Source::Title(text.to_owned());
    let width = size * text.chars().count().max(1) as f32;
    c.pose.x = (x + width * 0.5) * 100. / doc.width as f32;
    c.pose.y = (y + size * 0.5) * 100. / doc.height as f32;
    c.pose.w = (width * 100. / doc.width as f32).clamp(0.01, 1000.);
    c.pose.h = (size * 120. / doc.height as f32).clamp(0.01, 1000.);
    c
}

pub(super) fn ani(s: &mut Session, root: &Value) -> Result<()> {
    ensure!(
        root["format"] == "anicraft" && (1..=6).contains(&root["version"].as_u64().unwrap_or(0)),
        "지원하는 AniCraft 프로젝트가 아닙니다."
    );
    let doc = &root["document"];
    let stage = &doc["stage"];
    settings(s, stage)?;
    s.doc.fps = n(&stage["fps"], 24.).round().clamp(1., 120.) as u32;
    s.doc.background = rgb(&stage["background"], 0xffffff);
    s.doc.transparent = n(&stage["background"]["a"], 1.) == 0.;
    let fps = f64::from(s.doc.fps);
    let mut offset = 0.;
    let mut budget = MAX_POINTS;
    let timelines = doc
        .get("timeline")
        .into_iter()
        .chain(list(&doc["scenes"]).iter().map(|v| &v["timeline"]));
    let mut found = false;
    let mut has_elements = false;
    for timeline in timelines {
        found = true;
        let mut duration = 0f64;
        for (layer_id, layer) in list(&timeline["layers"]).iter().rev().enumerate() {
            ensure!(layer_id < MAX_LAYERS as usize, "레이어가 너무 많습니다.");
            let mut tween: Option<(usize, Ease)> = None;
            for frame in list(&layer["keyframes"]) {
                let first = s.doc.clips.len();
                let local = n(&frame["start"], 0.) / fps;
                let span = n(&frame["duration"], 1.) / fps;
                duration = duration.max(local + span);
                if let Some(label) = frame["label"].as_str().filter(|s| !s.is_empty()) {
                    s.doc.markers.push(Marker {
                        at: offset + local,
                        length: 0.,
                        name: label.into(),
                    });
                }
                for elem in list(&frame["elements"]) {
                    has_elements = true;
                    let kind = &elem["kind"];
                    let name = title(&elem["name"], title(&layer["name"], "레이어"));
                    let mut c = Clip::new(Source::Silence, name, offset + local, span);
                    c.layer = layer_id as u16;
                    c.muted = !boolean(&layer["visible"], true);
                    let mut matrix = ID;
                    for (v, slot) in list(&elem["transform"]["m"]).iter().zip(matrix.iter_mut()) {
                        *slot = n(v, *slot as f64) as f32;
                    }
                    if let Some(shape) = kind.get("Shape") {
                        let path = &shape["path"];
                        let path = if let Some(id) = path.as_u64() {
                            &root["paths"][id as usize]
                        } else {
                            path
                        };
                        let data = svg(path, &mut budget)?;
                        if data.len() < 2 {
                            continue;
                        }
                        let fill = !shape["fill"].is_null();
                        let rgba = if fill {
                            &shape["fill"]["Solid"]
                        } else {
                            &shape["stroke"]["color"]
                        };
                        c.color = rgb(rgba, 0);
                        c.pose.alpha = n(&rgba["a"], 1.) as f32 * 100.;
                        c.stroke_width = (n(&shape["stroke"]["width"], 1.) as f32).clamp(0.1, 500.);
                        c = vector(&s.doc, data, matrix, fill, c)?;
                    } else if let Some(text) = kind.get("Text") {
                        c.color = rgb(&text["color"], 0);
                        c = text_clip(
                            &s.doc,
                            c,
                            title(&text["text"], ""),
                            matrix[4],
                            matrix[5],
                            n(&text["size"], 24.) as f32,
                        );
                    } else {
                        continue;
                    }
                    add(s, c)?;
                }
                // A classic tween moves matching artwork between contiguous
                // keys. Leave different drawings as independent exposures.
                let count = s.doc.clips.len() - first;
                let complete = count == list(&frame["elements"]).len();
                if let Some((start, ease)) = tween.take()
                    && complete
                    && first - start == count
                {
                    let (before, next) = s.doc.clips.split_at_mut(first);
                    for (a, b) in before[start..].iter_mut().zip(next) {
                        if a.source == b.source
                            && (a.end() - b.start).abs() <= EPS
                            && a.pose != b.pose
                        {
                            a.ease = ease;
                            a.set_pose(a.start, a.pose, true);
                            a.set_pose(a.end(), b.pose, true);
                        }
                    }
                }
                let motion = &frame["tween"];
                if complete && !motion.is_null() && motion["kind"] != "Shape" {
                    let ease = if motion["easing"] == "Linear" || motion["easing"].is_null() {
                        Ease::Linear
                    } else {
                        Ease::Smooth
                    };
                    tween = Some((first, ease));
                }
            }
        }
        offset += duration;
    }
    ensure!(found, "AniCraft 타임라인이 없습니다.");
    ensure!(
        !has_elements || !s.doc.clips.is_empty(),
        "이 AniCraft 문서에서 가져올 수 있는 도형이나 텍스트를 찾지 못했습니다."
    );
    Ok(())
}

fn attr(node: roxmltree::Node, key: &str, default: f32) -> f32 {
    node.attribute(key)
        .and_then(|s| s.parse().ok())
        .unwrap_or(default)
}
fn hex(value: Option<&str>, fallback: u32) -> u32 {
    value
        .and_then(|s| u32::from_str_radix(s.trim_start_matches('#'), 16).ok())
        .unwrap_or(fallback)
}
pub(super) fn xfl(s: &mut Session, data: &[u8]) -> Result<()> {
    let unzipped;
    let xml = if data.starts_with(b"PK") {
        unzipped = craft_xfl::Archive::open(data)?
            .read("DOMDocument.xml")?
            .context("DOMDocument.xml이 없습니다.")?;
        &unzipped[..]
    } else {
        data
    };
    ensure!(xml.len() as u64 <= LIMIT, "XFL 문서가 너무 큽니다.");
    let root = roxmltree::Document::parse(std::str::from_utf8(xml)?)?;
    let stage = root.root_element();
    ensure!(
        stage.has_tag_name("DOMDocument"),
        "XFL의 DOMDocument.xml을 여세요."
    );
    s.doc.width = attr(stage, "width", 550.) as u32;
    s.doc.height = attr(stage, "height", 400.) as u32;
    project::dimensions(s.doc.width, s.doc.height)?;
    s.doc.background = hex(stage.attribute("backgroundColor"), 0xffffff);
    s.doc.fps = attr(stage, "frameRate", 24.).round().clamp(1., 120.) as u32;
    let fps = f64::from(s.doc.fps);
    let mut budget = MAX_POINTS;
    let layers: Vec<_> = stage
        .descendants()
        .filter(|n| n.has_tag_name("DOMLayer"))
        .collect();
    ensure!(
        layers.len() <= MAX_LAYERS as usize,
        "레이어가 너무 많습니다."
    );
    for (i, layer) in layers.into_iter().rev().enumerate() {
        for frame in layer.descendants().filter(|n| n.has_tag_name("DOMFrame")) {
            let start = attr(frame, "index", 0.) as f64 / fps;
            let duration = attr(frame, "duration", 1.) as f64 / fps;
            for el in frame.descendants().filter(|n| {
                matches!(
                    n.tag_name().name(),
                    "DOMShape" | "DOMStaticText" | "DOMDynamicText"
                )
            }) {
                let mut c = Clip::new(
                    Source::Silence,
                    layer.attribute("name").unwrap_or("레이어"),
                    start,
                    duration,
                );
                c.layer = i as u16;
                c.muted = layer.attribute("visible") == Some("false");
                let mut m = ID;
                if let Some(node) = el.descendants().find(|n| n.has_tag_name("Matrix")) {
                    for (j, key) in ["a", "b", "c", "d", "tx", "ty"].iter().enumerate() {
                        m[j] = attr(node, key, m[j]);
                    }
                }
                if el.has_tag_name("DOMShape") {
                    let filled = el.descendants().any(|n| n.has_tag_name("FillStyle"));
                    if let Some(clr) = el.descendants().find(|n| n.has_tag_name("SolidColor")) {
                        c.color = hex(clr.attribute("color"), 0);
                        c.pose.alpha = attr(clr, "alpha", 1.) * 100.;
                    }
                    let mut segments = vec![];
                    for edges in el.descendants().filter_map(|n| n.attribute("edges")) {
                        let mut last = None;
                        for part in craft_xfl::edges::parse_edge_segments(edges) {
                            let a = [part.from.x, part.from.y];
                            let b = [part.to.x, part.to.y];
                            if last != Some(a) {
                                segments.push(Command::Move(a));
                            }
                            segments.push(if let Some(q) = part.control {
                                Command::Quad([q.x, q.y], b)
                            } else {
                                Command::Line(b)
                            });
                            last = Some(b);
                            ensure!(segments.len() <= budget, "XFL 도형이 너무 큽니다.");
                        }
                    }
                    if segments.is_empty() {
                        continue;
                    }
                    budget -= segments.len();
                    c = vector(&s.doc, segments, m, filled, c)?;
                } else {
                    let text: String = el
                        .descendants()
                        .filter(|n| n.has_tag_name("characters"))
                        .filter_map(|n| n.text())
                        .collect();
                    let style = el
                        .descendants()
                        .find(|n| n.has_tag_name("DOMTextAttrs"))
                        .unwrap_or(el);
                    c.color = hex(style.attribute("fillColor"), 0);
                    c = text_clip(&s.doc, c, &text, m[4], m[5], attr(style, "size", 24.));
                }
                add(s, c)?;
            }
        }
    }
    ensure!(
        !s.doc.clips.is_empty()
            || !stage
                .descendants()
                .any(|n| n.has_tag_name("elements") && n.children().any(|v| v.is_element())),
        "이 XFL 문서에서 가져올 수 있는 도형이나 텍스트를 찾지 못했습니다."
    );
    Ok(())
}
