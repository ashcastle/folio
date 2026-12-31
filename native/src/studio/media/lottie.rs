//! Lottie paths retain independent layers. Sampling the project frame grid
//! preserves nonlinear key interpolation, trims, fades and the active camera.
use super::*;
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{BufWriter, Write},
};
use tiny_skia::{PathBuilder, PathSegment};

#[derive(Default, Serialize)]
struct Contour {
    v: Vec<Point>,
    i: Vec<Point>,
    o: Vec<Point>,
    c: bool,
}

impl Contour {
    fn point(&mut self, p: tiny_skia::Point) {
        self.v.push([p.x, p.y]);
        self.i.push([0., 0.]);
        self.o.push([0., 0.]);
    }
    fn curve(&mut self, a: tiny_skia::Point, b: tiny_skia::Point, p: tiny_skia::Point, f: f32) {
        if let (Some([x, y]), Some(out)) = (self.v.last(), self.o.last_mut()) {
            *out = [(a.x - x) * f, (a.y - y) * f];
        }
        self.point(p);
        *self.i.last_mut().unwrap() = [(b.x - p.x) * f, (b.y - p.y) * f];
    }
    fn finish(&mut self, shapes: &mut Vec<Value>) {
        if self.v.len() > 1 {
            shapes.push(json!({"ty":"sh","ks":{"a":0,"k":self},"d":1}));
        }
        *self = Self::default();
    }
}

fn shapes(path: &tiny_skia::Path, c: &Clip, keys: &[Sample]) -> Vec<Value> {
    use PathSegment::*;
    let mut shapes = vec![];
    let mut contour = Contour::default();
    for segment in path.segments() {
        match segment {
            MoveTo(p) => {
                contour.finish(&mut shapes);
                contour.point(p);
            }
            LineTo(p) => contour.point(p),
            QuadTo(a, p) => contour.curve(a, a, p, 2. / 3.),
            CubicTo(a, b, p) => contour.curve(a, b, p, 1.),
            Close => contour.c = true,
        }
    }
    contour.finish(&mut shapes);
    let color = [16, 8, 0].map(|shift| ((c.color >> shift) & 255) as f32 / 255.);
    let color = json!({"a":0,"k":[color[0],color[1],color[2],1]});
    if matches!(c.source, Source::Stroke(_) | Source::Vector(_, false)) {
        let width = property(keys, |s| {
            [c.stroke_width * s.zoom * 100. / (s.scale[0] * s.scale[1]).sqrt()]
        });
        shapes.push(json!({"ty":"st","lc":2,"lj":2,"c":color,"o":{"a":0,"k":100},"w":width}));
    } else {
        shapes.push(json!({"ty":"fl","r":2,"c":color,"o":{"a":0,"k":100}}));
    }
    shapes
}

struct Sample {
    frame: u32,
    position: [f32; 3],
    scale: [f32; 3],
    zoom: f32,
    angle: f32,
    alpha: f32,
}

fn property<const N: usize>(keys: &[Sample], get: impl Fn(&Sample) -> [f32; N]) -> Value {
    let first = get(&keys[0]);
    if keys.iter().skip(1).all(|s| get(s) == first) {
        return if N == 1 {
            json!({"a":0,"k":first[0]})
        } else {
            json!({"a":0,"k":first.as_slice()})
        };
    }
    let mut previous = None;
    let mut changes = Vec::new();
    for sample in keys {
        let value = get(sample);
        if previous != Some(value) {
            changes.push(json!({"t":sample.frame,"s":value.as_slice(),"h":1}));
            previous = Some(value);
        }
    }
    json!({"a":1,"k":changes})
}

fn geometry(
    c: &Clip,
    d: &Document,
    r: &mut paint::Renderer,
) -> Result<(tiny_skia::Path, f32, f32)> {
    let (w, h) = (d.width as f32, d.height as f32);
    let path = match &c.source {
        Source::Title(t) => return r.title_path(t),
        Source::Shape(shape) => paint::shape_path(*shape, w, h)?,
        Source::Vector(commands, _) => legacy::path(commands, w, h)?,
        Source::Stroke(points) => {
            let mut b = PathBuilder::new();
            b.move_to(points[0][0] * w, points[0][1] * h);
            for [x, y] in &points[1..] {
                b.line_to(*x * w, *y * h);
            }
            if points.len() == 1 {
                b.line_to(points[0][0] * w + 0.01, points[0][1] * h);
            }
            b.finish().context("펜 경로 오류")?
        }
        _ => bail!("사진·영상·조명·색상 조정은 Lottie PNG 시퀀스로 내보내세요."),
    };
    Ok((path, w, h))
}

pub(super) fn write(s: &Session, r: &mut paint::Renderer, path: &Path) -> Result<()> {
    let d = &s.doc;
    let fps = d.fps as f64;
    let frame = |time: f64| ((time - EPS) * fps).ceil() as u32;
    let count = frame(d.duration()).max(1);
    let solo = d.solo();
    let mut clips = d
        .clips
        .iter()
        .filter(|c| d.enabled(c, solo) && c.visual(s) && !matches!(c.source, Source::Camera))
        .collect::<Vec<_>>();
    ensure!(!clips.is_empty(), "벡터 레이어가 없습니다.");
    ensure!(
        clips.iter().all(|c| !matches!(
            c.source,
            Source::Media(_) | Source::Light | Source::Adjustment
        )),
        "사진·영상·조명·색상 조정은 Lottie PNG 시퀀스로 내보내세요."
    );
    ensure!(
        count <= 16384 && (count as usize) * d.clips.len() <= 2_000_000,
        "벡터 애니메이션의 프레임이나 레이어를 줄이세요."
    );
    let cameras = (0..count)
        .map(|n| d.camera(n as f64 / fps, solo))
        .collect::<Vec<_>>();
    clips.sort_by_key(|c| c.layer);
    let (w, h) = (d.width, d.height);
    let mut out = BufWriter::new(File::create(path)?);
    write!(
        out,
        r#"{{"v":"5.12.2","fr":{fps},"w":{w},"h":{h},"ip":0,"op":{count},"ddd":0,"assets":[],"layers":["#
    )?;
    let mut index = 0;
    let mut points = 0;
    for c in clips.into_iter().rev() {
        let (ip, op) = (frame(c.start), frame(c.end()));
        if ip >= op {
            continue;
        }
        let (path, pw, ph) = geometry(c, d, r)?;
        points += path.points().len();
        ensure!(points <= MAX_POINTS, "벡터 경로가 너무 복잡합니다.");
        let keys = (ip..op)
            .map(|frame| {
                let t = frame as f64 / fps;
                let camera = cameras[frame as usize];
                let p = camera.project(c.pose_at(t));
                let (mut sx, mut sy) = (p.w * w as f32 / pw, p.h * h as f32 / ph);
                if matches!(c.source, Source::Title(_)) {
                    sx = sx.min(sy);
                    sy = sx;
                }
                Sample {
                    frame,
                    position: [p.x * w as f32 / 100., p.y * h as f32 / 100., 0.],
                    scale: [sx, sy, 100.],
                    angle: p.angle,
                    alpha: p.alpha * c.visual_envelope(t),
                    zoom: camera.zoom,
                }
            })
            .collect::<Vec<_>>();
        let bm = match c.blend {
            Blend::Normal => 0,
            Blend::Multiply => 1,
            Blend::Screen => 2,
            Blend::Add => 16,
        };
        let ks = json!({"a":{"a":0,"k":[pw/2.,ph/2.,0]},"p":property(&keys,|s|s.position),
            "s":property(&keys,|s|s.scale),"o":property(&keys,|s|[s.alpha]),"r":property(&keys,|s|[s.angle])});
        if index > 0 {
            out.write_all(b",")?;
        }
        index += 1;
        serde_json::to_writer(
            &mut out,
            &json!({"ty":4,"ind":index,"ddd":0,"nm":c.name,
            "ip":ip,"op":op,"st":0,"sr":1,"bm":bm,"ks":ks,"shapes":shapes(&path,c,&keys)}),
        )?;
    }
    ensure!(index > 0, "벡터 레이어가 프레임을 포함하지 않습니다.");
    if !d.transparent {
        out.write_all(b",")?;
        serde_json::to_writer(
            &mut out,
            &json!({"ty":1,"ind":index+1,"nm":"배경","sw":w,"sh":h,"sc":format!("#{:06x}",d.background),
            "ddd":0,"ip":0,"op":count,"st":0,"sr":1,"bm":0,"ks":{"a":{"a":0,"k":[0,0,0]},"p":{"a":0,"k":[0,0,0]},
            "s":{"a":0,"k":[100,100,100]},"o":{"a":0,"k":100},"r":{"a":0,"k":0}}}),
        )?;
    }
    out.write_all(br#"],"markers":["#)?;
    for (i, m) in d.markers.iter().enumerate() {
        if i > 0 {
            out.write_all(b",")?;
        }
        serde_json::to_writer(
            &mut out,
            &json!({"tm":m.at*fps,"dr":m.length*fps,"cm":m.name}),
        )?;
    }
    out.write_all(b"]}")?;
    out.flush()?;
    Ok(())
}
