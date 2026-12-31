//! Streaming animation writers. Every frame uses the preview compositor, so
//! nested crops, source timing, alpha and Korean text survive format changes.
use super::*;
use serde_json::json;
use std::{
    fs::File,
    io::{BufWriter, Cursor, Seek, SeekFrom, Write},
};

pub(super) fn write(
    s: &Session,
    r: &mut paint::Renderer,
    path: &Path,
    time: f64,
    format: &str,
) -> Result<()> {
    let d = &s.doc;
    let (w, h, fps) = (d.width, d.height, d.fps);
    let count = (d.duration() * f64::from(fps) - EPS).ceil().max(1.) as u32;
    if format != "svg" {
        ensure!(
            count <= 65535 && u64::from(count) * u64::from(w) * u64::from(h) <= 600 * 1280 * 720,
            "애니메이션이 너무 깁니다. 화면 크기나 프레임 수를 줄이세요."
        );
    }
    let mut out = BufWriter::new(File::create(path)?);
    let mut frame = |i: u32| r.frame(s, f64::from(i) / f64::from(fps), w, h, d.transparent);
    match format {
        "apng" => {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fast);
            enc.set_animated(count, 0)?;
            enc.set_frame_delay(1, fps as u16)?;
            enc.set_blend_op(png::BlendOp::Source)?;
            let mut writer = enc.write_header()?;
            for i in 0..count {
                writer.write_image_data(frame(i)?.as_raw())?;
            }
            writer.finish()?;
        }
        "webp" => {
            // VP8X + ANIM, followed by full-canvas, no-blend ANMF chunks.
            // Only the RIFF file length needs backpatching.
            let u24 = |x: u32| [x as u8, (x >> 8) as u8, (x >> 16) as u8];
            out.write_all(b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x12\0\0\0")?;
            out.write_all(&u24(w - 1))?;
            out.write_all(&u24(h - 1))?;
            out.write_all(b"ANIM\x06\0\0\0\0\0\0\0\0\0")?;
            let mut encoded = vec![];
            let ms = |n: u32| (n * 1000 + fps / 2) / fps;
            for i in 0..count {
                encoded.clear();
                image::codecs::webp::WebPEncoder::new_lossless(&mut encoded).encode(
                    frame(i)?.as_raw(),
                    w,
                    h,
                    image::ExtendedColorType::Rgba8,
                )?;
                ensure!(
                    encoded.get(12..16) == Some(b"VP8L"),
                    "WebP 프레임 형식 오류"
                );
                let chunk = &encoded[12..];
                out.write_all(b"ANMF")?;
                out.write_all(&(16 + u32::try_from(chunk.len())?).to_le_bytes())?;
                out.write_all(&[0; 6])?;
                out.write_all(&u24(w - 1))?;
                out.write_all(&u24(h - 1))?;
                out.write_all(&u24(ms(i + 1) - ms(i)))?;
                out.write_all(&[2])?;
                out.write_all(chunk)?;
            }
            let size = u32::try_from(out.stream_position()? - 8)?;
            out.seek(SeekFrom::Start(4))?;
            out.write_all(&size.to_le_bytes())?;
        }
        "lottie" => {
            // A self-contained image sequence. Adjacent identical frames share
            // a single asset and layer with a longer out point.
            ensure!(
                count <= 4096,
                "Lottie 이미지 시퀀스는 4096프레임까지 지원합니다."
            );
            write!(
                out,
                r#"{{"v":"5.12.2","fr":{fps},"w":{w},"h":{h},"ip":0,"op":{count},"ddd":0,"assets":["#
            )?;
            let mut previous = None;
            let mut starts = vec![];
            for i in 0..count {
                let image = frame(i)?;
                if previous.as_ref() == Some(&image) {
                    continue;
                }
                if !starts.is_empty() {
                    out.write_all(b",")?;
                }
                let data = png_uri(&image)?;
                write!(
                    out,
                    r#"{{"id":"f{i}","w":{w},"h":{h},"u":"","p":"{data}","e":1}}"#
                )?;
                previous = Some(image);
                starts.push(i);
            }
            out.write_all(br#"],"layers":["#)?;
            starts.push(count);
            for (i, span) in starts.windows(2).enumerate() {
                if i > 0 {
                    out.write_all(b",")?;
                }
                serde_json::to_writer(
                    &mut out,
                    &json!({"ddd":0,"ind":i+1,"ty":2,"refId":format!("f{}",span[0]),
                    "nm":format!("Frame {}",span[0]+1),"sr":1,"ip":span[0],"op":span[1],"st":0,"bm":0,
                    "ks":{"a":{"a":0,"k":[0,0,0]},"p":{"a":0,"k":[0,0,0]},"s":{"a":0,"k":[100,100,100]},
                    "o":{"a":0,"k":100},"r":{"a":0,"k":0}}}),
                )?;
            }
            out.write_all(br#"],"markers":["#)?;
            for (i, m) in d.markers.iter().enumerate() {
                if i > 0 {
                    out.write_all(b",")?;
                }
                serde_json::to_writer(
                    &mut out,
                    &json!({"tm":m.at*fps as f64,"dr":m.length*fps as f64,"cm":m.name}),
                )?;
            }
            out.write_all(b"]}")?;
        }
        "svg" => svg(s, r, d.preview_time(time), &mut out)?,
        _ => bail!("애니메이션 형식을 확인하세요."),
    }
    out.flush()?;
    Ok(())
}

fn png_uri(image: &RgbaImage) -> Result<String> {
    let mut data = Cursor::new(Vec::new());
    image.write_to(&mut data, image::ImageFormat::Png)?;
    Ok(format!(
        "data:image/png;base64,{}",
        gridcraft_engine::io::base64_encode(data.get_ref())
    ))
}

fn svg(s: &Session, r: &mut paint::Renderer, time: f64, out: &mut impl Write) -> Result<()> {
    use tiny_skia::PathSegment::*;
    let d = &s.doc;
    let (width, height) = (d.width, d.height);
    write!(
        out,
        r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width}" height="{height}" viewBox="0 0 {width} {height}">"#
    )?;
    if !d.transparent {
        write!(
            out,
            r##"<rect width="100%" height="100%" fill="#{:06x}"/>"##,
            d.background
        )?;
    }
    let solo = d.solo();
    let mut clips = d
        .clips
        .iter()
        .filter(|c| d.enabled(c, solo) && c.contains(time) && c.visual(s))
        .collect::<Vec<_>>();
    if clips
        .iter()
        .any(|c| matches!(c.source, Source::Light | Source::Adjustment))
    {
        let image = r.frame(s, time, width, height, d.transparent)?;
        write!(
            out,
            r#"<image width="{width}" height="{height}" xlink:href="{}"/></svg>"#,
            png_uri(&image)?
        )?;
        return Ok(());
    }
    let camera = d.camera(time, solo);
    clips.sort_by_key(|c| c.layer);
    let mut isolated = Session::empty(d.tool);
    isolated.assets = s.assets.clone();
    isolated.doc.width = width;
    isolated.doc.height = height;
    let mut pixels = 0u64;
    for c in clips {
        if matches!(c.source, Source::Camera) {
            continue;
        }
        let p = camera.project(c.pose_at(time));
        let (x, y, w, h) = (
            p.x * width as f32 / 100.,
            p.y * height as f32 / 100.,
            p.w * width as f32 / 100.,
            p.h * height as f32 / 100.,
        );
        let blend = match c.blend {
            Blend::Normal => "normal",
            Blend::Add => "plus-lighter",
            Blend::Screen => "screen",
            Blend::Multiply => "multiply",
        };
        let (path, fill) = match &c.source {
            Source::Shape(shape) => (paint::shape_path(*shape, w, h)?, true),
            Source::Vector(cmds, fill) => (legacy::path(cmds, w, h)?, *fill),
            Source::Stroke(points) => {
                let mut b = tiny_skia::PathBuilder::new();
                b.move_to(points[0][0] * w, points[0][1] * h);
                for [u, v] in &points[1..] {
                    b.line_to(*u * w, *v * h);
                }
                if points.len() == 1 {
                    b.line_to(points[0][0] * w + 0.01, points[0][1] * h);
                }
                (b.finish().context("펜 경로 오류")?, false)
            }
            _ => {
                pixels += u64::from(width) * u64::from(height);
                ensure!(pixels <= 256_000_000, "SVG 이미지 레이어가 너무 많습니다.");
                let mut clip = c.clone();
                clip.keys.clear();
                clip.pose = p;
                clip.blend = Blend::Normal;
                isolated.doc.clips = vec![clip];
                let image = r.frame(&isolated, time, width, height, true)?;
                write!(
                    out,
                    r#"<image width="{width}" height="{height}" style="mix-blend-mode:{blend}" xlink:href="{}"/>"#,
                    png_uri(&image)?
                )?;
                continue;
            }
        };
        write!(
            out,
            r#"<path transform="translate({x} {y}) rotate({}) translate({} {})" opacity="{}" style="mix-blend-mode:{blend}" "#,
            p.angle,
            -w / 2.,
            -h / 2.,
            p.alpha / 100. * c.visual_envelope(time)
        )?;
        if fill {
            write!(out, r##"fill="#{:06x}" fill-rule="evenodd" "##, c.color)?;
        } else {
            write!(
                out,
                r##"fill="none" stroke="#{:06x}" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round" "##,
                c.color,
                c.stroke_width * camera.zoom
            )?;
        }
        out.write_all(b"d=\"")?;
        for segment in path.segments() {
            match segment {
                MoveTo(p) => write!(out, "M{} {} ", p.x, p.y)?,
                LineTo(p) => write!(out, "L{} {} ", p.x, p.y)?,
                QuadTo(a, p) => write!(out, "Q{} {} {} {} ", a.x, a.y, p.x, p.y)?,
                CubicTo(a, b, p) => {
                    write!(out, "C{} {} {} {} {} {} ", a.x, a.y, b.x, b.y, p.x, p.y)?
                }
                Close => write!(out, "Z ")?,
            }
        }
        out.write_all(b"\"/>")?;
    }
    out.write_all(b"</svg>")?;
    Ok(())
}
