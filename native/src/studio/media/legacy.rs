//! Import legacy timelines as new, editable native projects. A referenced
//! external name is deliberately just a label. Only embedded media or files
//! explicitly chosen in the relink dialog can be read.
use super::*;
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Write},
};
mod animation;
mod motion;
mod tracks;
pub(super) use animation::{Command, path};

const LIMIT: u64 = 64 << 20;
const TICKS: f64 = 254_016_000_000.;
pub(super) fn recognizes(ext: &str) -> bool {
    matches!(
        ext,
        "ecproj"
            | "ecpkg"
            | "fcproj"
            | "fcpkg"
            | "anicraft"
            | "scraft"
            | "scraftz"
            | "srt"
            | "vtt"
            | "fla"
            | "xfl"
            | "aep"
            | "aepx"
    )
}
fn file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let meta = path.metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= limit,
        "프로젝트 파일 크기를 확인하세요."
    );
    let mut data = vec![];
    File::open(path)?.take(limit + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 == meta.len(),
        "프로젝트 파일이 변경되었습니다."
    );
    Ok(data)
}
fn object<'a>(value: &'a Value, key: &str) -> Result<&'a serde_json::Map<String, Value>> {
    value
        .get(key)
        .and_then(Value::as_object)
        .context("프로젝트 구조가 올바르지 않습니다.")
}
fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}
fn n(v: &Value, fallback: f64) -> f64 {
    v.as_f64().unwrap_or(fallback)
}
fn boolean(v: &Value, default: bool) -> bool {
    v.as_bool().unwrap_or(default)
}
fn title<'a>(value: &'a Value, default: &'a str) -> &'a str {
    value.as_str().filter(|t| !t.is_empty()).unwrap_or(default)
}
fn sec(value: &Value) -> f64 {
    n(value, 0.) / TICKS
}
fn settings(s: &mut Session, settings: &Value) -> Result<()> {
    s.doc.width = n(&settings["width"], 1280.) as u32;
    s.doc.height = n(&settings["height"], 720.) as u32;
    project::dimensions(s.doc.width, s.doc.height)?;
    let rate = &settings["frame_rate"];
    let fps = n(&rate["num"], 30.) / n(&rate["den"], 1.);
    s.doc.fps = fps.round().clamp(1., 120.) as u32;
    Ok(())
}
fn color([r, g, b]: [f64; 3]) -> Color {
    let channel = |n: f64| (n.clamp(0., 1.) * 255.).round() as u32;
    channel(r) << 16 | channel(g) << 8 | channel(b)
}
fn rgb(value: &Value, default: Color) -> Color {
    match value {
        Value::Array(v) if v.len() >= 3 => color([n(&v[0], 0.), n(&v[1], 0.), n(&v[2], 0.)]),
        Value::Object(obj) if obj.contains_key("r") => {
            color([n(&value["r"], 0.), n(&value["g"], 0.), n(&value["b"], 0.)])
        }
        _ => default,
    }
}
fn file_label(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base.chars().filter(|c| !c.is_control()).take(240).collect();
    if clean.is_empty() || matches!(&*clean, "." | "..") {
        "원본 파일".into()
    } else {
        clean
    }
}
fn source(s: &Session, name: &str) -> Source {
    let name = file_label(name);
    s.assets
        .iter()
        .position(|a| a.name.eq_ignore_ascii_case(&name))
        .map_or(Source::Missing(name), Source::Media)
}
fn add(s: &mut Session, mut clip: Clip) -> Result<()> {
    if clip.start < 0. {
        if clip.end() <= 0. {
            return Ok(());
        }
        clip.trim(0., clip.end(), Some(MAX_TIME));
    }
    if let Some(length) = clip.asset(s).and_then(|a| a.length) {
        clip.length = clip.length.min((length - clip.offset) / clip.speed);
    }
    if clip.length > EPS {
        ensure!(
            s.doc.clips.len() < MAX_CLIPS,
            "프로젝트의 클립 수가 너무 많습니다."
        );
        s.doc.clips.push(clip);
    }
    Ok(())
}

pub(super) fn load(s: &mut Session, path: &Path) -> Result<String> {
    let ext = project::extension(path);
    match (s.doc.tool, ext.as_str()) {
        (Tool::Film, "srt" | "vtt") => subtitles(s, path, 0.)?,
        (Tool::Film, "fcproj" | "fcpkg") => {
            let value = portable(s, path, &ext)?;
            tracks::film(s, &value)?;
        }
        (Tool::Sound, "scraft" | "scraftz") => tracks::sound(s, path)?,
        (Tool::Effect, "ecproj" | "ecpkg") => {
            let value = portable(s, path, &ext)?;
            motion::effect(s, &value)?;
        }
        (Tool::Effect, "aep" | "aepx") => motion::aep(s, &file(path, 256 << 20)?)?,
        (Tool::Ani, "anicraft") => {
            animation::ani(s, &serde_json::from_slice(&file(path, LIMIT)?)?)?
        }
        (Tool::Ani, "xfl" | "fla") => animation::xfl(s, &file(path, 256 << 20)?)?,
        _ => bail!("도구와 프로젝트 형식이 일치하지 않습니다."),
    }
    s.doc.sort_markers();
    let missing = s
        .doc
        .clips
        .iter()
        .filter(|c| matches!(c.source, Source::Missing(_)))
        .count();
    Ok(if missing > 0 {
        format!("원본이 없는 클립 {missing}개 • 빨간 클립을 선택해 파일을 다시 연결하세요.")
    } else if matches!(ext.as_str(), "srt" | "vtt") {
        format!("자막 {}개를 가져왔습니다.", s.doc.clips.len())
    } else {
        "기본 트랙과 클립을 변환했습니다. 효과와 보간 결과를 확인하세요.".into()
    })
}

fn portable(s: &mut Session, path: &Path, ext: &str) -> Result<Value> {
    if !ext.ends_with("pkg") {
        return Ok(serde_json::from_slice(&file(path, LIMIT)?)?);
    }
    let mut reader = File::open(path)?;
    let size = reader.metadata()?.len();
    let mut head = [0u8; 12];
    reader.read_exact(&mut head)?;
    let (magic, suffix) = if ext == "fcpkg" {
        (b"OFCFILM1", "fcproj")
    } else {
        (b"OFCEFF01", "ecproj")
    };
    let length = u32::from_le_bytes(head[8..12].try_into()?) as usize;
    ensure!(
        &head[..8] == magic && length <= 131072 && size <= 512 << 20,
        "잘못된 Folio 프로젝트 묶음입니다."
    );
    let mut header = vec![0; length];
    reader.read_exact(&mut header)?;
    let entries: Vec<(String, u64)> = serde_json::from_slice(&header)?;
    ensure!(
        !entries.is_empty() && entries.len() <= 257,
        "잘못된 묶음 항목 수입니다."
    );
    let mut remaining = size
        .checked_sub(12 + length as u64)
        .context("잘못된 묶음 길이입니다.")?;
    let mut result = None;
    for (index, (name, bytes)) in entries.into_iter().enumerate() {
        ensure!(
            bytes > 0 && bytes <= remaining && file_label(&name) == name,
            "묶음 목록이 잘못되었습니다."
        );
        remaining -= bytes;
        if index == 0 {
            ensure!(
                bytes <= LIMIT && project::extension(Path::new(&name)) == suffix,
                "프로젝트 파일을 찾을 수 없습니다."
            );
            let mut document = vec![0; bytes as usize];
            reader.read_exact(&mut document)?;
            result = Some(serde_json::from_slice(&document)?);
        } else {
            ensure!(
                !s.assets.iter().any(|a| a.name == name),
                "묶음에 같은 이름의 파일이 있습니다."
            );
            s.add_source(name, (&mut reader).take(bytes), bytes)?;
        }
    }
    ensure!(remaining == 0, "잘못된 프로젝트 묶음 길이입니다.");
    result.context("편집 정보가 없습니다.")
}

fn subtitle_time(stamp: &str) -> Result<f64> {
    let normalized = stamp.trim().replace(',', ".");
    let values = normalized
        .split(':')
        .map(str::parse::<f64>)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    ensure!(
        (2..=3).contains(&values.len()) && values.iter().all(|t| t.is_finite() && *t >= 0.),
        "자막 시간 형식 오류"
    );
    Ok(values.into_iter().fold(0., |v, x| v * 60. + x))
}
pub(super) fn subtitles(s: &mut Session, path: &Path, offset: f64) -> Result<()> {
    let bytes = file(path, 8 << 20)?;
    let input = std::str::from_utf8(&bytes)?
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let before = s.doc.clips.len();
    let layer = s.doc.clips.iter().map(|c| c.layer + 1).max().unwrap_or(0);
    for block in input.split("\n\n") {
        let mut lines = block.lines();
        let Some((a, b)) = lines.find_map(|l| l.split_once("-->")) else {
            continue;
        };
        let start = subtitle_time(a)?;
        let end = subtitle_time(b.split_whitespace().next().context("자막 종료 시간 오류")?)?;
        let text = lines.collect::<Vec<_>>().join("\n");
        if text.trim().is_empty() {
            continue;
        }
        let mut clip = Clip::new(
            Source::Title(text.clone()),
            short_label(&text),
            start + offset,
            end - start,
        );
        clip.layer = layer;
        clip.color = 0xffffff;
        clip.pose.y = 84.;
        clip.pose.w = (text.chars().count() as f32 * 3.).clamp(10., 92.);
        clip.pose.h = (text.lines().count() as f32 * 8.).min(60.);
        add(s, clip)?;
    }
    ensure!(
        s.doc.clips.len() > before,
        "가져올 수 있는 자막이 없습니다."
    );
    Ok(())
}
fn short_label(text: &str) -> String {
    text.lines()
        .next()
        .unwrap_or("자막")
        .chars()
        .take(36)
        .collect()
}
pub(super) fn write_subtitles(s: &Session, path: &Path, format: &str) -> Result<()> {
    let solo = s.doc.solo();
    let mut cues: Vec<_> = s
        .doc
        .clips
        .iter()
        .filter(|c| s.doc.enabled(c, solo) && matches!(c.source, Source::Title(_)))
        .collect();
    ensure!(!cues.is_empty(), "내보낼 자막이 없습니다.");
    cues.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut f = File::create(path)?;
    if format == "vtt" {
        writeln!(f, "WEBVTT\n")?;
    }
    let stamp = |t| {
        if format == "vtt" {
            controls::stamp(t)
        } else {
            controls::stamp(t).replace('.', ",")
        }
    };
    for (i, c) in cues.into_iter().enumerate() {
        if let Source::Title(text) = &c.source {
            writeln!(
                f,
                "{}\n{} --> {}\n{text}\n",
                i + 1,
                stamp(c.start),
                stamp(c.end())
            )?;
        }
    }
    Ok(())
}
