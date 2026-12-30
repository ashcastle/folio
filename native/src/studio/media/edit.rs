//! Commands shared by buttons, fields, timeline dragging and keyboard input.
use super::*;

impl Clip {
    /// Trim in timeline coordinates. Keys remain on the underlying source time
    /// and a cut in the middle of a fade keeps its phase on both sides.
    pub(super) fn trim(&mut self, from: f64, to: f64, source_length: Option<f64>) {
        let left = from - self.start;
        let right = self.end() - to;
        if source_length.is_some() {
            let offset_change = if self.reverse { right } else { left };
            self.offset = (self.offset + offset_change * self.speed).max(0.);
        }
        self.lead = (self.lead + left).max(0.);
        self.tail = (self.tail + right).max(0.);
        for k in &mut self.keys {
            k.at -= left;
        }
        self.start = from;
        self.length = to - from;
    }
    pub(super) fn bounds(&self, source: Option<f64>) -> [f64; 2] {
        match source {
            None => [0., MAX_TIME],
            Some(total) => {
                let start = self.start - self.offset / self.speed;
                let (before, after) = if self.reverse {
                    (
                        self.end() - (total - self.offset) / self.speed,
                        self.end() + self.offset / self.speed,
                    )
                } else {
                    (start, start + total / self.speed)
                };
                [before.max(0.), after.min(MAX_TIME)]
            }
        }
    }
    fn speed(&mut self, speed: f64) -> Result<()> {
        ensure!(
            (0.05..=16.).contains(&speed),
            "속도는 5~1600%로 설정하세요."
        );
        let scale = self.speed / speed;
        self.speed = speed;
        self.length *= scale;
        self.fade_in *= scale;
        self.fade_out *= scale;
        self.lead *= scale;
        self.tail *= scale;
        for k in &mut self.keys {
            k.at *= scale;
        }
        Ok(())
    }
    fn set_crop(&mut self, crop: [f32; 4]) -> Result<()> {
        let extent = |[l, t, r, b]: [f32; 4]| [100. - l - r, 100. - t - b];
        let [w, h] = extent(crop);
        ensure!(
            crop.iter().all(|v| (0.0..100.0).contains(v)) && w >= 0.0999 && h >= 0.0999,
            "한쪽에 0.1% 이상 남도록 잘라 주세요."
        );
        let [old_w, old_h] = extent(self.crop);
        // Retain source aspect and the user's transforms at every key.
        for pose in std::iter::once(&mut self.pose).chain(self.keys.iter_mut().map(|k| &mut k.pose))
        {
            pose.w *= w / old_w;
            pose.h *= h / old_h;
        }
        self.crop = crop;
        Ok(())
    }
}

impl Media {
    pub(super) fn relink(&mut self, paths: Vec<PathBuf>) -> Result<()> {
        self.edit(|m| {
            let Some(Source::Missing(name)) = m.session.clip().map(|c| c.source.clone()) else {
                bail!("원본이 없는 클립을 선택하세요.")
            };
            let id = m
                .session
                .add_path(paths.first().context("원본을 선택하세요.")?)?;
            for c in &mut m.session.doc.clips {
                if matches!(&c.source,Source::Missing(n) if *n==name) {
                    c.source = Source::Media(id);
                }
            }
            Ok(())
        })
    }
    pub(super) fn import(&mut self, paths: Vec<PathBuf>) -> Result<()> {
        self.import_files(paths, false)
    }
    pub(super) fn import_files(&mut self, mut paths: Vec<PathBuf>, frames: bool) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let count = paths.len();
        ensure!(
            count <= MAX_ASSETS,
            "한 번에 가져올 수 있는 미디어 수를 초과했습니다."
        );
        if frames {
            paths.sort();
        } else {
            paths.sort_by_key(|p| {
                let ext = project::extension(p);
                if matches!(ext.as_str(), "srt" | "vtt") {
                    2
                } else if legacy::recognizes(&ext) || ext == self.extension() {
                    0
                } else {
                    1
                }
            });
        }
        self.edit(|m| {
            let mut at = m.doc().duration().max(m.time);
            let first = m.session.doc.clips.len();
            for path in paths {
                let ext = project::extension(&path);
                if matches!(ext.as_str(), "srt" | "vtt") && !m.sound() {
                    legacy::subtitles(&mut m.session, &path, m.time)?;
                    continue;
                }
                if ext == m.extension() || legacy::recognizes(&ext) {
                    let (mut other, message) = project::open(m.doc().tool, &path)?;
                    if !message.is_empty() {
                        m.message = message;
                    }
                    let base = m.session.assets.len();
                    if m.doc().clips.is_empty() && m.doc() == &Document::new(m.doc().tool) {
                        let mut doc = other.doc.clone();
                        doc.clips.clear();
                        m.session.doc = doc;
                    }
                    for c in &mut other.doc.clips {
                        if let Source::Media(i) = &mut c.source {
                            *i += base;
                        }
                        c.start += at;
                    }
                    m.session.assets.extend(other.assets);
                    m.session.doc.clips.extend(other.doc.clips);
                    m.session.validate()?;
                    at = m.doc().duration();
                    continue;
                }
                let id = m.session.add_path(&path)?;
                m.session.match_source(id);
                let name = &m.session.assets[id].name;
                let mut matched = false;
                for c in &mut m.session.doc.clips {
                    if matches!(&c.source,Source::Missing(n) if n.eq_ignore_ascii_case(name)) {
                        c.source = Source::Media(id);
                        matched = true;
                    }
                }
                if matched {
                    m.message = "원본 미디어를 연결했습니다.".into();
                    continue;
                }
                let mut clip = m.session.media_clip(id, at)?;
                if frames
                    || (m.doc().tool == Tool::Ani && m.cel && m.session.assets[id].length.is_none())
                {
                    ensure!(
                        m.session.assets[id].size.is_some(),
                        "연속 이미지 파일을 선택하세요."
                    );
                    clip.length = m.doc().frame();
                }
                at = clip.end();
                if let Some(warning) = &m.session.assets[id].warning {
                    m.message = warning.clone();
                }
                m.session.doc.clips.push(clip);
            }
            if let Some(clip) = m.session.doc.clips.get(first) {
                m.time = clip.start;
                m.session.selected = Some(first);
            }
            if m.message.is_empty() {
                m.message = format!("미디어 {count}개를 타임라인에 추가했습니다.");
            }
            m.pen = false;
            m.fit();
            Ok(())
        })
    }
    pub(super) fn insert(&mut self, mut clip: Clip) -> Result<()> {
        ensure!(
            self.doc().clips.len() < MAX_CLIPS,
            "클립 수가 너무 많습니다."
        );
        let highest = self
            .doc()
            .clips
            .iter()
            .filter(|c| c.end() > clip.start + EPS && c.start < clip.end() - EPS)
            .map(|c| c.layer)
            .max();
        clip.layer = highest.map_or(0, |l| (l + 1).min(MAX_LAYERS - 1));
        self.session.selected = Some(self.doc().clips.len());
        self.session.doc.clips.push(clip);
        self.range = None;
        self.reveal_selected();
        Ok(())
    }
    /// Insert audio into the chosen track. Split at the insertion point and
    /// move the following material, retaining original media offsets and fades.
    pub(super) fn insert_on_track(&mut self, mut clip: Clip) -> Result<()> {
        if let Some(current) = self.session.clip() {
            clip.layer = current.layer;
        }
        let at = clip.start;
        let mut tracks = Vec::with_capacity(self.doc().clips.len() + 2);
        for original in &self.doc().clips {
            let mut c = original.clone();
            if c.layer == clip.layer && c.end() > at + EPS {
                if c.start < at - EPS {
                    let source = c.asset(&self.session).and_then(|a| a.length);
                    let mut left = c.clone();
                    left.trim(c.start, at, source);
                    tracks.push(left);
                    c.trim(at, c.end(), source);
                }
                c.start += clip.length;
            }
            tracks.push(c);
        }
        self.session.selected = Some(tracks.len());
        tracks.push(clip);
        self.session.doc.clips = tracks;
        self.range = None;
        self.reveal_selected();
        Ok(())
    }

    fn silence(&mut self) -> Result<()> {
        if let Some([start, end]) = self.range {
            let i = self.session.selected.context("오디오 클립을 선택하세요.")?;
            let c = &self.doc().clips[i];
            let (a, b) = (c.start.max(start), c.end().min(end));
            ensure!(b > a + EPS, "클립 안의 구간을 선택하세요.");
            let source = c.asset(&self.session).and_then(|a| a.length);
            let mut pieces = Vec::new();
            for (left, right) in [(c.start, a), (a, b), (b, c.end())] {
                if right > left + EPS {
                    let mut part = c.clone();
                    part.trim(left, right, source);
                    if left == a && right == b {
                        part.muted = true;
                    }
                    pieces.push(part);
                }
            }
            self.session.selected = Some(i + usize::from(a > c.start + EPS));
            self.session.doc.clips.splice(i..=i, pieces);
            self.range = None;
            self.time = a;
            return Ok(());
        }
        let clip = self.new_clip(Source::Silence, "무음");
        self.insert_on_track(clip)
    }
    fn separate_audio(&mut self) -> Result<()> {
        let mut sound = self
            .session
            .clip()
            .context("동영상 클립을 선택하세요.")?
            .clone();
        ensure!(
            !sound.audio_off
                && sound.visual(&self.session)
                && sound
                    .asset(&self.session)
                    .is_some_and(|a| a.audio.is_some()),
            "소리가 있는 동영상 클립을 선택하세요."
        );
        sound.picture_off = true;
        sound.name = controls::short(&sound.name, 95) + " · 오디오";
        self.session.clip_mut()?.audio_off = true;
        self.insert(sound)
    }

    fn fit_picture(&mut self, fill: bool) -> Result<()> {
        let clip = self.session.clip().context("미디어를 선택하세요.")?;
        let (w, h) = clip
            .asset(&self.session)
            .and_then(|a| a.size)
            .context("영상 또는 이미지를 선택하세요.")?;
        let [l, t, r, b] = clip.crop;
        let ratio = w as f32 * (100. - l - r) / (h as f32 * (100. - t - b))
            * self.doc().height as f32
            / self.doc().width as f32;
        let mut pose = clip.pose_at(self.time);
        pose.x = 50.;
        pose.y = 50.;
        pose.w = 100. * if fill { ratio.max(1.) } else { ratio.min(1.) };
        pose.h = pose.w / ratio;
        self.session
            .clip_mut()?
            .set_pose(self.time, pose, self.keying);
        Ok(())
    }
    pub(super) fn new_clip(&self, source: Source, name: &str) -> Clip {
        let duration = if self.cel && self.doc().tool == Tool::Ani {
            self.doc().frame()
        } else {
            3.
        };
        let mut clip = Clip::new(source, name, self.doc().snap(self.time), duration);
        clip.color = self.pen_color;
        clip.stroke_width = self.pen_width;
        match clip.source {
            Source::Title(_) => {
                clip.pose.w = 46.;
                clip.pose.h = 13.;
                if self.doc().tool == Tool::Film {
                    clip.pose.y = 84.;
                }
                clip.color = if self.doc().tool == Tool::Ani {
                    0x27304c
                } else {
                    0xffffff
                };
            }
            Source::Shape(_) => {
                clip.pose.w = 22.;
                clip.pose.h = (22. * self.doc().width as f32 / self.doc().height as f32).min(90.);
            }
            _ => {}
        }
        clip
    }
    fn add(&mut self, source: Source, name: &str) -> Result<()> {
        self.pen = false;
        let clip = self.new_clip(source, name);
        self.insert(clip)
    }
    fn split(&mut self) -> Result<()> {
        let time = self.doc().snap(self.time);
        let i = self.session.selected.context("분할할 클립을 선택하세요.")?;
        let c = &self.doc().clips[i];
        ensure!(
            time > c.start + EPS && time < c.end() - EPS,
            "클립 안에 재생 헤드를 놓으세요."
        );
        let source = c.asset(&self.session).and_then(|a| a.length);
        let mut right = c.clone();
        let mut left = c.clone();
        left.trim(c.start, time, source);
        right.trim(time, c.end(), source);
        let clips = &mut self.session.doc.clips;
        clips[i] = left;
        clips.insert(i + 1, right);
        self.session.selected = Some(i + 1);
        self.range = None;
        Ok(())
    }
    fn trim_to(&mut self, action: &str) -> Result<()> {
        let c = self.session.clip().context("자를 클립을 선택하세요.")?;
        let source = c.asset(&self.session).and_then(|a| a.length);
        let [from, to] = match action {
            "in" => [self.time, c.end()],
            "out" => [c.start, self.time],
            _ => self.range.context("먼저 파형에서 구간을 선택하세요.")?,
        };
        let (from, to) = (from.max(c.start), to.min(c.end()));
        ensure!(to > from + EPS, "클립 안에서 사용할 구간을 선택하세요.");
        self.session.clip_mut()?.trim(from, to, source);
        self.range = None;
        self.time = from;
        Ok(())
    }
    fn cut_range(&mut self) -> Result<()> {
        let [a, b] = self.range.context("파형을 드래그해 구간을 지정하세요.")?;
        let i = self.session.selected.context("편집할 클립을 선택하세요.")?;
        let c = self.session.doc.clips[i].clone();
        let (from, to) = (a.max(c.start), b.min(c.end()));
        ensure!(to > from + EPS, "선택한 구간이 클립과 겹치지 않습니다.");
        let source = c.asset(&self.session).and_then(|a| a.length);
        let mut pieces = vec![];
        if from > c.start + EPS {
            let mut left = c.clone();
            left.trim(c.start, from, source);
            pieces.push(left);
        }
        if to < c.end() - EPS {
            let mut right = c.clone();
            right.trim(to, c.end(), source);
            right.start = from;
            pieces.push(right);
        }
        self.session.selected = (!pieces.is_empty()).then_some(i);
        self.session.doc.clips.splice(i..=i, pieces);
        for other in &mut self.session.doc.clips {
            if other.layer == c.layer && other.start >= c.end() - EPS {
                other.start -= to - from;
            }
        }
        self.time = from;
        self.range = None;
        Ok(())
    }
    fn crossfade(&mut self) -> Result<()> {
        let i = self.session.selected.context("뒤쪽 클립을 선택하세요.")?;
        let c = &self.doc().clips[i];
        let (j, prev) = self
            .doc()
            .clips
            .iter()
            .enumerate()
            .filter(|(_, p)| p.layer == c.layer && p.start < c.start)
            .max_by(|(_, a), (_, b)| a.start.total_cmp(&b.start))
            .context("같은 트랙의 앞 클립이 필요합니다.")?;
        let fade = (prev.length.min(c.length) / 2.).min(1.);
        let start = prev.end() - fade;
        let old_end = c.end();
        let delta = start - c.start;
        let layer = c.layer;
        let clips = &mut self.session.doc.clips;
        for (k, other) in clips.iter_mut().enumerate() {
            if k != i && other.layer == layer && other.start >= old_end - EPS {
                other.start += delta;
            }
        }
        clips[i].start = start;
        clips[i].fade_in = fade;
        clips[i].lead = 0.;
        // A foreground video fading over an opaque predecessor already produces
        // a linear dissolve, whereas both audio voices need their own ramp.
        if self.session.doc.clips[j]
            .asset(&self.session)
            .is_some_and(|a| a.audio.is_some())
        {
            let prev = &mut self.session.doc.clips[j];
            prev.fade_out = fade;
            prev.audio_only_fade_out = true;
            prev.tail = 0.;
        }
        if i < j {
            let next = self.session.doc.clips.remove(i);
            self.session.doc.clips.insert(j, next);
            self.session.selected = Some(j);
        }
        self.time = start;
        self.follow();
        Ok(())
    }
    fn keyframe(&mut self, id: &str) -> Result<()> {
        let time = self.doc().snap(self.time);
        let frame = self.doc().frame();
        let c = self.session.clip_mut()?;
        let at = (time - c.start).clamp(0., c.length);
        let pose = c.pose_at(time);
        match id {
            "key" => c.set_pose(time, pose, true),
            "unkey" => {
                c.keys.retain(|k| (k.at - at).abs() > EPS);
                if c.keys.is_empty() {
                    c.pose = pose;
                }
            }
            "ease" => {
                c.ease = match c.ease {
                    Ease::Linear => Ease::Smooth,
                    Ease::Smooth => Ease::Hold,
                    Ease::Hold => Ease::Linear,
                }
            }
            "clear-keys" => {
                c.pose = pose;
                c.keys.clear();
            }
            "enter" | "exit" | "spin" | "zoom-in" => {
                ensure!(
                    c.length > frame + EPS,
                    "모션을 적용하려면 최소 두 프레임이 필요합니다."
                );
                let mut other = pose;
                let last = (c.length - frame).max(frame).min(c.length);
                let span = last.min(0.75);
                let (a, b, from, to) = match id {
                    "enter" => {
                        other.x = -pose.w / 2.;
                        other.alpha = 0.;
                        (0., span, other, pose)
                    }
                    "exit" => {
                        other.x = 100. + pose.w / 2.;
                        other.alpha = 0.;
                        (last - span, last, pose, other)
                    }
                    "zoom-in" => {
                        other.w = (pose.w * 0.1).max(0.01);
                        other.h = (pose.h * 0.1).max(0.01);
                        (0., span, other, pose)
                    }
                    _ => {
                        other.angle += 360.;
                        (0., last, pose, other)
                    }
                };
                c.keys.retain(|k| k.at < a - EPS || k.at > b + EPS);
                c.set_pose(c.start + a, from, true);
                c.set_pose(c.start + b, to, true);
                c.ease = Ease::Smooth;
            }
            _ => bail!("알 수 없는 키프레임 명령입니다."),
        }
        Ok(())
    }
    pub(super) fn action(&mut self, id: &str) -> Result<()> {
        match id {
            "play" => return self.play(),
            "loop" => {
                let playing = self.player.is_some();
                self.stop();
                self.looping = !self.looping;
                if playing {
                    self.play()?;
                }
            }
            "home" => {
                self.seek(0.);
                self.scroll = 0.;
            }
            "end" => {
                self.seek(self.doc().duration());
                self.follow();
            }
            "prev" | "next" => {
                let step = if self.sound() {
                    0.01
                } else {
                    self.doc().frame()
                };
                self.seek(self.time + if id == "prev" { -step } else { step });
                self.follow();
            }
            "fit" => self.fit(),
            "zoom+" | "zoom-" => self.magnify(if id == "zoom+" { 0.5 } else { 2. }, self.time),
            "pen" => {
                self.pen = !self.pen;
                self.stop();
            }
            "cel" => self.cel = !self.cel,
            "onion" => self.onion = !self.onion,
            "keying" => self.keying = !self.keying,
            "clear-range" => {
                self.stop();
                self.range = None
            }
            "prev-key" | "next-key" => {
                let c = self.session.clip().context("클립을 선택하세요.")?;
                let mut keys = c
                    .keys
                    .iter()
                    .map(|k| c.start + k.at)
                    .filter(|&t| t >= c.start && t <= c.end());
                let at = if id == "prev-key" {
                    keys.rfind(|t| *t < self.time - EPS)
                } else {
                    keys.find(|t| *t > self.time + EPS)
                };
                if let Some(t) = at {
                    self.seek(t);
                    self.follow();
                }
            }
            _ => return self.edit(|m| m.command(id)),
        }
        Ok(())
    }
    fn command(&mut self, id: &str) -> Result<()> {
        if let Some(id) = id.strip_prefix("asset-") {
            let clip = self.session.media_clip(id.parse()?, self.time)?;
            return self.insert(clip);
        }
        match id {
            "remove-unused" => self.session.remove_unused(),
            "title" => {
                self.add(Source::Title("제목".into()), "제목")?;
                self.focus = Some("text".into());
            }
            "ellipse" => self.add(Source::Shape(Shape::Ellipse), "원")?,
            "rect" => self.add(Source::Shape(Shape::Box), "사각형")?,
            "star" => self.add(Source::Shape(Shape::Star), "별")?,
            "triangle" => self.add(Source::Shape(Shape::Triangle), "삼각형")?,
            "silence" => self.silence()?,
            "detach-audio" => self.separate_audio()?,
            "mute-audio" => {
                let c = self.session.clip_mut()?;
                c.audio_off = !c.audio_off;
            }
            "fit-picture" | "fill-picture" => self.fit_picture(id == "fill-picture")?,
            "reset-crop" => self.session.clip_mut()?.set_crop([0.; 4])?,
            "ripple-delete" => {
                let clip = self.session.clip().context("삭제할 클립을 선택하세요.")?;
                self.range = Some([clip.start, clip.end()]);
                self.cut_range()?;
            }
            "transparent" => self.session.doc.transparent = !self.doc().transparent,
            "delete" => {
                let i = self.session.selected.context("삭제할 클립을 선택하세요.")?;
                self.session.doc.clips.remove(i);
                self.session.selected = None;
                self.range = None;
            }
            "duplicate" | "next-cel" => {
                let mut c = self
                    .session
                    .clip()
                    .context("복제할 클립을 선택하세요.")?
                    .clone();
                c.start = c.end();
                if id == "next-cel" {
                    let length = self.doc().frame().min(c.length);
                    c.length = length;
                }
                self.time = c.start;
                self.insert(c)?;
                self.follow();
            }
            "split" => self.split()?,
            "trim" | "in" | "out" => self.trim_to(id)?,
            "cut-range" => self.cut_range()?,
            "crossfade" => self.crossfade()?,
            "mute" | "solo" | "reverse" | "up" | "down" | "blend" => {
                let c = self.session.clip_mut()?;
                match id {
                    "mute" => c.muted = !c.muted,
                    "solo" => c.solo = !c.solo,
                    "reverse" => c.reverse = !c.reverse,
                    "up" => c.layer = (c.layer + 1).min(MAX_LAYERS - 1),
                    "down" => c.layer = c.layer.saturating_sub(1),
                    _ => {
                        c.blend = match c.blend {
                            Blend::Normal => Blend::Screen,
                            Blend::Screen => Blend::Multiply,
                            Blend::Multiply => Blend::Add,
                            Blend::Add => Blend::Normal,
                        }
                    }
                }
                self.reveal_selected();
            }
            "normalize" => {
                let c = self.session.clip().context("오디오 클립을 선택하세요.")?;
                let audio = c
                    .asset(&self.session)
                    .and_then(|a| a.audio.as_ref())
                    .context("오디오가 없는 클립입니다.")?;
                let peak = audio.peak(c.offset, c.offset + c.length * c.speed);
                ensure!(peak > 0., "선택한 구간에는 소리가 없습니다.");
                self.session.clip_mut()?.gain = (-1. - 20. * peak.log10()).clamp(-96., 24.);
            }
            _ => self.keyframe(id)?,
        }
        Ok(())
    }
    pub(super) fn value(&mut self, id: &str, input: &str) -> Result<()> {
        let text = input.trim();
        match id {
            "time" => {
                self.seek(number(text)?);
                self.follow();
            }
            "pen-color" => self.pen_color = hex(text)?,
            "pen-width" => {
                let v = number(text)?;
                ensure!((0.1..=500.).contains(&v), "펜 두께는 0.1~500입니다.");
                self.pen_width = v as f32;
            }
            _ => return self.edit(|m| m.set_field(id, text)),
        }
        Ok(())
    }
    fn set_field(&mut self, id: &str, text: &str) -> Result<()> {
        let n = || number(text);
        match id {
            "width" => self.session.doc.width = text.parse()?,
            "height" => self.session.doc.height = text.parse()?,
            "fps" => self.session.doc.fps = text.parse()?,
            "rate" => self.session.doc.rate = text.parse()?,
            "background" => self.session.doc.background = hex(text)?,
            _ => {
                let time = self.doc().snap(self.time);
                let source = self
                    .session
                    .clip()
                    .and_then(|c| c.asset(&self.session))
                    .and_then(|a| a.length);
                let c = self.session.clip_mut()?;
                let mut pose = c.pose_at(time);
                match id {
                    "name" => c.name = text.into(),
                    "text" => {
                        c.name = text.chars().take(32).collect();
                        c.source = Source::Title(text.into());
                    }
                    "color" => c.color = hex(text)?,
                    "stroke" => c.stroke_width = n()? as f32,
                    "start" => {
                        c.start = n()?;
                        self.time = c.start;
                    }
                    "length" => {
                        c.trim(c.start, c.start + n()?, source);
                        c.tail = 0.;
                    }
                    "offset" => c.offset = n()?,
                    "layer" => {
                        c.layer = text
                            .parse::<u16>()?
                            .checked_sub(1)
                            .context("트랙은 1부터 시작합니다.")?
                    }
                    "speed" => c.speed(n()? / 100.)?,
                    "gain" => c.gain = n()? as f32,
                    "pan" => c.pan = n()? as f32,
                    "fade-in" => {
                        c.fade_in = n()?;
                        c.lead = 0.;
                    }
                    "fade-out" => {
                        c.fade_out = n()?;
                        c.audio_only_fade_out = false;
                        c.tail = 0.;
                    }
                    "crop-l" | "crop-t" | "crop-r" | "crop-b" => {
                        let index = match id {
                            "crop-l" => 0,
                            "crop-t" => 1,
                            "crop-r" => 2,
                            _ => 3,
                        };
                        let mut crop = c.crop;
                        crop[index] = n()? as f32;
                        c.set_crop(crop)?;
                    }
                    "brightness" => c.brightness = n()? as f32,
                    "contrast" => c.contrast = n()? as f32,
                    "saturation" => c.saturation = n()? as f32,
                    _ => {
                        let value = n()? as f32;
                        match id {
                            "x" => pose.x = value,
                            "y" => pose.y = value,
                            "w" => pose.w = value,
                            "h" => pose.h = value,
                            "angle" => pose.angle = value,
                            "alpha" => pose.alpha = value,
                            _ => bail!("지원하지 않는 속성입니다."),
                        }
                        c.set_pose(time, pose, self.keying);
                    }
                }
                if id == "start" || id == "layer" {
                    self.follow();
                    self.reveal_selected();
                }
            }
        }
        Ok(())
    }
    pub(super) fn key(&mut self, k: Key) -> Result<()> {
        let key = k.key.to_ascii_lowercase();
        let cmd = match key.as_str() {
            "space" | " " => "play",
            "home" => "home",
            "end" => "end",
            "left" | "arrowleft" if k.shift => "prev-key",
            "right" | "arrowright" if k.shift => "next-key",
            "left" | "arrowleft" => "prev",
            "right" | "arrowright" => "next",
            "backspace" | "delete" if self.range.is_some() => "cut-range",
            "backspace" | "delete" => "delete",
            "d" if k.ctrl => "duplicate",
            "s" if !k.ctrl => "split",
            "k" if !k.ctrl && !self.sound() => "key",
            "i" if !k.ctrl => "in",
            "o" if !k.ctrl => "out",
            "m" if !k.ctrl => "mute",
            "escape" => {
                self.stop();
                self.cancel_drag();
                self.pen = false;
                self.range = None;
                return Ok(());
            }
            "-" if !k.ctrl => "zoom-",
            "+" | "=" if !k.ctrl => "zoom+",
            _ => return Ok(()),
        };
        self.action(cmd)
    }
}

fn number(text: &str) -> Result<f64> {
    let n = text.parse::<f64>().context("숫자를 입력하세요.")?;
    ensure!(n.is_finite(), "유효한 숫자를 입력하세요.");
    Ok(n)
}
fn hex(text: &str) -> Result<Color> {
    let text = text.trim_start_matches('#');
    ensure!(text.len() == 6, "여섯 자리 색상 코드를 입력하세요.");
    u32::from_str_radix(text, 16).context("잘못된 색상 코드입니다.")
}
