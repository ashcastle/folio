//! Native Film, Ani, Effect and Sound tools. Each open tab owns its project,
//! decode state and playback stream. The GPUI thread receives only a Scene.
use super::api::*;
use anyhow::{Context, Result, bail, ensure};
use arrangement::{Marker, Track};
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    rc::Rc,
    sync::Arc,
    time::Instant,
};

mod animation;
mod arrangement;
mod audio;
mod composite;
mod controls;
mod edit;
mod legacy;
mod lottie;
mod paint;
mod project;
mod recording;
#[cfg(test)]
mod tests;
mod timeline;
mod video;

pub(super) fn accepts_asset(id: &str, ext: &str) -> bool {
    matches!(
        ext,
        "wav" | "mp3" | "m4a" | "aac" | "flac" | "ogg" | "opus" | "aiff" | "aif" | "mid" | "midi"
    ) || (id != "sound" && project::visual_asset(ext))
}

const MAX_TIME: f64 = 86_400.0;
const MAX_LAYERS: u16 = 128;
const MAX_CLIPS: usize = 16_384;
const MAX_POINTS: usize = 250_000;
const MAX_ASSETS: usize = 1024;
const MAX_DIMENSION: u32 = 8192;
const MAX_PIXELS: u64 = 33_554_432;
const MAX_DECODED: usize = 768 << 20;
const EPS: f64 = 1e-7;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Film,
    Ani,
    Effect,
    Sound,
}

impl Tool {
    fn extension(self) -> &'static str {
        match self {
            Self::Film => "ofvideo",
            Self::Ani => "ofani",
            Self::Effect => "ofmotion",
            Self::Sound => "ofaudio",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Film => "영상",
            Self::Ani => "애니메이션",
            Self::Effect => "모션 그래픽",
            Self::Sound => "오디오",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Shape {
    Box,
    Ellipse,
    Star,
    Triangle,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum Source {
    Media(usize),
    Missing(String),
    Vector(Vec<legacy::Command>, bool),
    Title(String),
    Shape(Shape),
    Stroke(Vec<Point>),
    Camera,
    Light,
    Adjustment,
    Silence,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
enum Blend {
    Normal,
    Screen,
    Multiply,
    Add,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
enum Ease {
    Linear,
    Smooth,
    Hold,
}

/// Centre and dimensions in percent of composition size. Time values throughout
/// the model are seconds. Only video edits snap to the composition frame grid.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
struct Pose {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    angle: f32,
    alpha: f32,
}

impl Pose {
    fn mix(self, to: Self, f: f32) -> Self {
        let lerp = |a: f32, b: f32| a + (b - a) * f;
        Self {
            x: lerp(self.x, to.x),
            y: lerp(self.y, to.y),
            w: lerp(self.w, to.w),
            h: lerp(self.h, to.h),
            angle: lerp(self.angle, to.angle),
            alpha: lerp(self.alpha, to.alpha),
        }
    }
    fn valid(self) -> bool {
        self.x.abs() <= 2000.
            && self.y.abs() <= 2000.
            && (0.01..=2000.).contains(&self.w)
            && (0.01..=2000.).contains(&self.h)
            && self.angle.abs() <= 36_000.
            && (0.0..=100.).contains(&self.alpha)
    }
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
struct Keyframe {
    at: f64,
    pose: Pose,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Clip {
    name: String,
    source: Source,
    layer: u16,
    start: f64,
    length: f64,
    offset: f64,
    speed: f64,
    reverse: bool,
    muted: bool,
    audio_off: bool,
    picture_off: bool,
    solo: bool,
    gain: f32,
    pan: f32,
    fade_in: f64,
    fade_out: f64,
    #[serde(default)]
    audio_only_fade_out: bool,
    #[serde(default)]
    fx: audio::Effects,
    lead: f64,
    tail: f64,
    pose: Pose,
    keys: Vec<Keyframe>,
    ease: Ease,
    color: Color,
    blend: Blend,
    brightness: f32,
    contrast: f32,
    saturation: f32,
    stroke_width: f32,
    /// Non-destructive source crop in percent, left/top/right/bottom.
    #[serde(default)]
    crop: [f32; 4],
}

impl Clip {
    fn new(source: Source, name: impl Into<String>, start: f64, length: f64) -> Self {
        Self {
            source,
            name: name.into(),
            layer: 0,
            start,
            length,
            offset: 0.,
            speed: 1.,
            reverse: false,
            muted: false,
            audio_off: false,
            picture_off: false,
            solo: false,
            gain: 0.,
            pan: 0.,
            fade_in: 0.,
            fade_out: 0.,
            audio_only_fade_out: false,
            fx: audio::Effects::default(),
            lead: 0.,
            tail: 0.,
            pose: Pose {
                x: 50.,
                y: 50.,
                w: 100.,
                h: 100.,
                angle: 0.,
                alpha: 100.,
            },
            keys: Vec::new(),
            ease: Ease::Linear,
            color: 0x65b7fe,
            blend: Blend::Normal,
            brightness: 0.,
            contrast: 100.,
            saturation: 100.,
            stroke_width: 7.,
            crop: [0.; 4],
        }
    }
    fn end(&self) -> f64 {
        self.start + self.length
    }
    fn contains(&self, time: f64) -> bool {
        // Appending cels by duration and rendering frame n/fps can put the
        // same boundary on opposite sides of a floating-point rounding error.
        time + EPS >= self.start && time + EPS < self.end()
    }
    fn source_time(&self, time: f64) -> f64 {
        let dt = if self.reverse {
            self.end() - time
        } else {
            time - self.start
        };
        self.offset + dt.clamp(0., self.length) * self.speed
    }
    fn asset<'a>(&self, session: &'a Session) -> Option<&'a project::Asset> {
        if let Source::Media(i) = self.source {
            session.assets.get(i).map(Rc::as_ref)
        } else {
            None
        }
    }
    fn visual(&self, session: &Session) -> bool {
        if self.picture_off {
            return false;
        }
        match self.source {
            Source::Missing(_) | Source::Silence => false,
            Source::Media(_) => self.asset(session).is_some_and(|a| a.size.is_some()),
            _ => true,
        }
    }
    fn pose_at(&self, time: f64) -> Pose {
        let local = time - self.start;
        let i = self.keys.partition_point(|k| k.at <= local + EPS);
        match (
            i.checked_sub(1).and_then(|j| self.keys.get(j)),
            self.keys.get(i),
        ) {
            (None, None) => self.pose,
            (Some(k), None) | (None, Some(k)) => k.pose,
            (Some(a), Some(b)) => {
                let t = ((local - a.at) / (b.at - a.at)).clamp(0., 1.) as f32;
                a.pose.mix(
                    b.pose,
                    match self.ease {
                        Ease::Linear => t,
                        Ease::Hold => 0.,
                        Ease::Smooth => t * t * (3. - 2. * t),
                    },
                )
            }
        }
    }
    fn set_pose(&mut self, time: f64, pose: Pose, key: bool) {
        if self.keys.is_empty() && !key {
            self.pose = pose;
            return;
        }
        let at = (time - self.start).clamp(0., self.length);
        let i = self.keys.partition_point(|k| k.at < at - EPS);
        if let Some(k) = self.keys.get_mut(i).filter(|k| (k.at - at).abs() <= EPS) {
            k.pose = pose;
        } else {
            self.keys.insert(i, Keyframe { at, pose });
        }
    }
    fn envelope(&self, time: f64) -> f32 {
        envelope(
            time - self.start + self.lead,
            self.length + self.lead + self.tail,
            self.fade_in,
            self.fade_out,
        )
    }
    fn visual_envelope(&self, time: f64) -> f32 {
        if self.audio_only_fade_out {
            envelope(
                time - self.start + self.lead,
                self.length + self.lead + self.tail,
                self.fade_in,
                0.,
            )
        } else {
            self.envelope(time)
        }
    }
}

fn envelope(t: f64, length: f64, fade_in: f64, fade_out: f64) -> f32 {
    let left = if fade_in > 0. { t / fade_in } else { 1. };
    let right = if fade_out > 0. {
        (length - t) / fade_out
    } else {
        1.
    };
    left.min(right).clamp(0., 1.) as f32
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Document {
    tool: Tool,
    width: u32,
    height: u32,
    fps: u32,
    rate: u32,
    background: Color,
    transparent: bool,
    clips: Vec<Clip>,
    #[serde(default)]
    tracks: std::collections::BTreeMap<u16, Track>,
    #[serde(default)]
    markers: Vec<Marker>,
}
impl Document {
    fn new(tool: Tool) -> Self {
        Self {
            tool,
            width: 1280,
            height: 720,
            fps: if tool == Tool::Ani { 24 } else { 30 },
            rate: 48_000,
            background: if tool == Tool::Ani {
                0xffffff
            } else {
                0x0e1420
            },
            transparent: false,
            clips: vec![],
            tracks: Default::default(),
            markers: vec![],
        }
    }
    fn duration(&self) -> f64 {
        self.clips.iter().map(Clip::end).fold(0., f64::max)
    }
    fn frame(&self) -> f64 {
        1. / f64::from(if self.tool == Tool::Sound {
            self.rate
        } else {
            self.fps
        })
    }
    fn snap(&self, time: f64) -> f64 {
        (time / self.frame()).round() * self.frame()
    }
    fn preview_time(&self, time: f64) -> f64 {
        let last = (self.duration() - EPS).max(0.);
        ((time.min(last) + EPS / 2.) / self.frame()).floor() * self.frame()
    }
    fn solo(&self) -> bool {
        self.clips
            .iter()
            .any(|c| c.solo || self.track(c.layer).solo)
    }
}

#[derive(Clone)]
struct Session {
    doc: Document,
    assets: Vec<Rc<project::Asset>>,
    selected: Option<usize>,
    lane: Option<u16>,
    revision: u64,
}
impl Session {
    fn empty(tool: Tool) -> Self {
        Self {
            doc: Document::new(tool),
            assets: vec![],
            selected: None,
            lane: None,
            revision: 0,
        }
    }
    fn clip(&self) -> Option<&Clip> {
        self.selected.and_then(|i| self.doc.clips.get(i))
    }
    fn clip_mut(&mut self) -> Result<&mut Clip> {
        self.selected
            .and_then(|i| self.doc.clips.get_mut(i))
            .context("먼저 클립을 선택하세요.")
    }
    fn decoded_bytes(&self) -> usize {
        self.assets.iter().map(|a| a.decoded_bytes()).sum()
    }
    fn used_assets(&self) -> Vec<bool> {
        let mut used = vec![false; self.assets.len()];
        for c in &self.doc.clips {
            if let Source::Media(i) = c.source {
                used[i] = true;
            }
        }
        used
    }
    fn remove_unused(&mut self) {
        let used = self.used_assets();
        let mut remap = vec![0; used.len()];
        let mut kept = vec![];
        for (i, asset) in self.assets.drain(..).enumerate() {
            if used[i] {
                remap[i] = kept.len();
                kept.push(asset);
            } else {
                asset.idle();
            }
        }
        for c in &mut self.doc.clips {
            if let Source::Media(i) = &mut c.source {
                *i = remap[*i];
            }
        }
        self.assets = kept;
    }
}

struct Clipboard {
    text: String,
    clip: Clip,
    asset: Option<Rc<project::Asset>>,
}
struct Media {
    session: Session,
    native_source: bool,
    history: Vec<Session>,
    future: Vec<Session>,
    next_rev: u64,
    time: f64,
    looping: bool,
    snapping: bool,
    player: Option<audio::Player>,
    recorder: Option<recording::Recorder>,
    layout: timeline::Layout,
    waveforms: timeline::Waveforms,
    drag: Option<timeline::Drag>,
    zoom: f64,
    scroll: f64,
    top: u16,
    range: Option<[f64; 2]>,
    keying: bool,
    pen: bool,
    cel: bool,
    onion: bool,
    pen_color: Color,
    pen_width: f32,
    panel: controls::Panel,
    renderer: paint::Renderer,
    cached: Option<paint::Preview>,
    message: String,
    clipboard: Option<Clipboard>,
    focus: Option<String>,
}

fn tool(id: &str) -> Result<Tool> {
    Ok(match id {
        "film" => Tool::Film,
        "effect" => Tool::Effect,
        "sound" => Tool::Sound,
        "ani" => Tool::Ani,
        _ => bail!("지원하지 않는 미디어 도구입니다."),
    })
}
pub fn open(id: &str, path: Option<&Path>) -> Result<Box<dyn Editor>> {
    Ok(Box::new(Media::new(tool(id)?, path)?))
}
pub fn restore(id: &str, path: &Path) -> Result<Box<dyn Editor>> {
    let tool = tool(id)?;
    let mut media = Media::new(tool, None)?;
    media.session = project::restore(tool, path)?;
    media.fit();
    Ok(Box::new(media))
}

impl Media {
    fn new(tool: Tool, path: Option<&Path>) -> Result<Self> {
        let (session, message) = if let Some(path) = path {
            project::open(tool, path)?
        } else {
            (Session::empty(tool), String::new())
        };
        let mut m = Self {
            session,
            native_source: path.is_some_and(|p| project::extension(p) == tool.extension()),
            history: vec![],
            future: vec![],
            next_rev: 1,
            time: 0.,
            looping: false,
            snapping: tool == Tool::Film,
            player: None,
            recorder: None,
            layout: timeline::Layout::default(),
            waveforms: timeline::Waveforms::default(),
            drag: None,
            zoom: 1.,
            scroll: 0.,
            top: 0,
            range: None,
            keying: false,
            pen: false,
            cel: false,
            onion: false,
            pen_color: if tool == Tool::Ani {
                0x2444ba
            } else {
                0x91d6fb
            },
            pen_width: 7.,
            panel: controls::Panel::default(),
            renderer: paint::Renderer::default(),
            cached: None,
            message,
            clipboard: None,
            focus: None,
        };
        m.fit();
        Ok(m)
    }
    fn doc(&self) -> &Document {
        &self.session.doc
    }
    fn sound(&self) -> bool {
        self.doc().tool == Tool::Sound
    }
    fn stop(&mut self) {
        self.player = None;
    }
    fn seek(&mut self, time: f64) {
        self.stop();
        self.time = self.doc().snap(time).clamp(0., MAX_TIME);
    }
    fn play(&mut self) -> Result<()> {
        if self.player.is_some() {
            self.tick()?;
            self.stop();
            return Ok(());
        }
        let window = audio::Window::new(self.doc().duration(), self.range, self.looping)?;
        self.time = window.start(self.time);
        self.player = Some(
            match audio::Player::start(&self.session, self.time, window) {
                Ok(p) => p,
                Err(e)
                    if !self.sound()
                        && self.doc().clips.iter().any(|c| c.visual(&self.session)) =>
                {
                    self.message = format!("소리 없이 미리보기 · {e}");
                    audio::Player::visual(self.time, window)
                }
                Err(e) => return Err(e),
            },
        );
        Ok(())
    }
    fn tick(&mut self) -> Result<()> {
        if let Some(p) = &self.player {
            let (at, done) = match p.time() {
                Ok(t) => t,
                Err(e) => {
                    self.stop();
                    return Err(e);
                }
            };
            self.time = at;
            if done {
                self.stop();
            }
            self.follow();
        }
        Ok(())
    }
    fn undo(&mut self, redo: bool) {
        self.stop();
        self.cancel_drag();
        let (from, to) = if redo {
            (&mut self.future, &mut self.history)
        } else {
            (&mut self.history, &mut self.future)
        };
        if let Some(prev) = from.pop() {
            to.push(std::mem::replace(&mut self.session, prev));
            self.time = self.time.min(self.doc().duration());
            self.range = None;
            self.cached = None;
            self.follow();
        }
    }
    fn commit(&mut self, before: Session) -> Result<()> {
        if let Err(e) = self.session.validate() {
            self.session = before;
            self.cached = None;
            return Err(e);
        }
        if before.doc == self.session.doc && before.assets.len() == self.session.assets.len() {
            return Ok(());
        }
        self.history.push(before);
        // Count each shared media asset only once. Repeated purges and
        // imports must not leave an unbounded number of decoded files in undo.
        let mut retained = self
            .session
            .assets
            .iter()
            .map(Rc::as_ptr)
            .collect::<std::collections::HashSet<_>>();
        let active = retained.len();
        let (mut decoded, mut disk) = (0usize, 0u64);
        let mut weight = 0usize;
        let keep = self
            .history
            .iter()
            .rev()
            .take(80)
            .take_while(|s| {
                for asset in &s.assets {
                    if retained.insert(Rc::as_ptr(asset)) {
                        decoded += asset.decoded_bytes();
                        disk += asset.bytes;
                    }
                }
                weight += s
                    .doc
                    .markers
                    .iter()
                    .map(|m| std::mem::size_of::<Marker>() + m.name.len())
                    .sum::<usize>()
                    + s.doc
                        .tracks
                        .values()
                        .map(|t| std::mem::size_of::<Track>() + t.name.len())
                        .sum::<usize>();
                weight += s
                    .doc
                    .clips
                    .iter()
                    .map(|c| {
                        std::mem::size_of::<Clip>()
                            + c.name.len()
                            + c.keys.len() * std::mem::size_of::<Keyframe>()
                            + match &c.source {
                                Source::Stroke(p) => p.len() * std::mem::size_of::<Point>(),
                                Source::Vector(p, _) => {
                                    p.len() * std::mem::size_of::<legacy::Command>()
                                }
                                Source::Title(t) | Source::Missing(t) => t.len(),
                                _ => 0,
                            }
                    })
                    .sum::<usize>();
                weight <= 64 << 20
                    && retained.len() <= active + MAX_ASSETS
                    && decoded <= MAX_DECODED
                    && disk <= project::MAX_PAYLOAD
            })
            .count()
            .max(1);
        self.history
            .drain(..self.history.len().saturating_sub(keep));
        self.future.clear();
        self.session.revision = self.next_rev;
        self.next_rev += 1;
        self.cached = None;
        self.stop();
        Ok(())
    }
    fn edit(&mut self, operation: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        self.stop();
        self.cancel_drag();
        let before = self.session.clone();
        let time = self.time;
        let range = self.range;
        let result = match operation(self) {
            Ok(()) => self.commit(before),
            Err(e) => {
                self.session = before;
                Err(e)
            }
        };
        if result.is_err() {
            self.time = time;
            self.range = range;
        }
        result
    }
}

impl Editor for Media {
    fn extension(&self) -> &'static str {
        self.doc().tool.extension()
    }
    fn can_replace_source(&self) -> bool {
        self.native_source
    }
    fn revision(&self) -> u64 {
        if self.recorder.is_some() {
            u64::MAX
        } else {
            self.session.revision
        }
    }
    fn can_undo(&self) -> bool {
        self.recorder.is_none() && !self.history.is_empty()
    }
    fn can_redo(&self) -> bool {
        self.recorder.is_none() && !self.future.is_empty()
    }
    fn event(&mut self, event: Event) -> Result<()> {
        if !matches!(
            event,
            Event::Tick
                | Event::Pointer(Pointer {
                    phase: Phase::Move,
                    ..
                })
                | Event::Visible(_)
        ) {
            self.message.clear();
        }
        if matches!(&event, Event::Action(id) if id=="record") {
            return self.toggle_recording();
        }
        if let Some(recorder) = self.recorder.as_ref() {
            match &event {
                Event::Tick if recorder.is_finished() => return self.finish_recording(),
                Event::Key(k) if matches!(k.key.as_str(), "space" | " " | "escape") => {
                    return self.finish_recording();
                }
                Event::Visible(false) => self.finish_recording()?,
                Event::Files(..) => bail!("먼저 녹음을 끝내세요."),
                _ => return Ok(()),
            }
        }
        match event {
            Event::Action(id) => self.action(&id)?,
            Event::Value(id, value) => self.value(&id, &value)?,
            Event::Files(id, paths) if id == "relink" => self.relink(paths)?,
            Event::Files(id, paths) if id == "import-frames" => self.import_files(paths, true)?,
            Event::Files(_, paths) => self.import(paths)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) => self.key(k)?,
            Event::Undo => self.undo(false),
            Event::Redo => self.undo(true),
            Event::Tick => self.tick()?,
            Event::Visible(false) => {
                self.stop();
                self.cancel_drag();
                self.cached = None;
                self.waveforms = timeline::Waveforms::default();
                for a in &self.session.assets {
                    a.idle();
                }
            }
            Event::Visible(true) => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        self.draw(size)
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        ensure!(self.recorder.is_none(), "먼저 녹음을 끝내세요.");
        let Some(mut clip) = self.session.clip().cloned() else {
            return Ok(None);
        };
        let asset = match clip.source {
            Source::Media(i) => Some(self.session.assets[i].clone()),
            _ => None,
        };
        if let Some([a, b]) = self.range {
            let (a, b) = (a.max(clip.start), b.min(clip.end()));
            ensure!(b > a + EPS, "클립 범위 안에서 선택하세요.");
            clip.trim(a, b, asset.as_ref().and_then(|v| v.length));
        }
        let text = match &clip.source {
            Source::Title(t) => t.clone(),
            _ => clip.name.clone(),
        };
        if cut {
            self.action(if self.range.is_some() {
                "cut-range"
            } else {
                "delete"
            })?;
        }
        self.clipboard = Some(Clipboard {
            text: text.clone(),
            clip,
            asset,
        });
        Ok(Some(text))
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        ensure!(self.recorder.is_none(), "먼저 녹음을 끝내세요.");
        self.edit(|m| {
            let clip = if let Some(data) = m.clipboard.as_ref().filter(|v| v.text == text) {
                let mut c = data.clip.clone();
                c.start = m.time;
                if let Some(asset) = data.asset.as_ref() {
                    let i = m
                        .session
                        .assets
                        .iter()
                        .position(|a| Rc::ptr_eq(a, asset))
                        .unwrap_or_else(|| {
                            m.session.assets.push(asset.clone());
                            m.session.assets.len() - 1
                        });
                    c.source = Source::Media(i);
                }
                c
            } else {
                ensure!(
                    !m.sound() && !text.trim().is_empty() && text.len() <= 4096,
                    "붙여넣을 클립을 먼저 복사하세요."
                );
                m.new_clip(Source::Title(text.into()), &controls::short(text, 30))
            };
            if m.sound() {
                m.insert_on_track(clip)
            } else {
                m.insert(clip)
            }
        })
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.drag.is_some() || self.recorder.is_some() {
            return Ok(false);
        }
        self.session.validate()?;
        project::recoverable(&self.session, path)?;
        Ok(true)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        self.finish_recording()?;
        self.stop();
        self.cancel_drag();
        self.session.validate()?;
        if format.is_empty() {
            return project::write(&self.session, path);
        }
        ensure!(!self.doc().clips.is_empty(), "내보낼 클립이 없습니다.");
        let solo = self.doc().solo();
        let interval = if format.starts_with("range-") {
            self.selection()?
        } else {
            [0., self.doc().duration()]
        };
        ensure!(
            !self
                .doc()
                .clips
                .iter()
                .any(|c| matches!(c.source, Source::Missing(_))
                    && self.doc().enabled(c, solo)
                    && c.start < interval[1]
                    && c.end() > interval[0]),
            "미디어를 다시 연결하거나 누락된 클립을 비활성화하세요."
        );
        match format {
            "srt" | "vtt" => legacy::write_subtitles(&self.session, path, format),
            "wav" | "flac" | "mp3" | "m4a" => audio::write(&self.session, path, format, None),
            "range-wav" => audio::write(&self.session, path, "wav", Some(interval)),
            "mp4" | "range-mp4" if !self.sound() => {
                video::write(&self.session, &mut self.renderer, path, interval)
            }
            "vector-lottie" if !self.sound() => {
                lottie::write(&self.session, &mut self.renderer, path)
            }
            "apng" | "webp" | "lottie" | "svg" if !self.sound() => {
                animation::write(&self.session, &mut self.renderer, path, self.time, format)
            }
            "png" | "gif" | "frames" if !self.sound() => {
                self.renderer.write(&self.session, path, self.time, format)
            }
            _ => bail!("지원하지 않는 내보내기 형식입니다."),
        }
    }
}
