//! Track settings stay on the lane when clips move. Markers can also recall
//! time selections. Whole-timeline edits move both ends of stored selections.
use super::*;

#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
pub(super) struct Track {
    pub name: String,
    pub gain: f32,
    pub pan: f32,
    pub muted: bool,
    pub solo: bool,
    #[serde(default)]
    pub mono: bool,
    #[serde(default)]
    pub sync_unlocked: bool,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Marker {
    pub at: f64,
    pub length: f64,
    pub name: String,
}
impl Document {
    pub(super) fn track(&self, layer: u16) -> &Track {
        static UNITY: Track = Track {
            name: String::new(),
            gain: 0.,
            pan: 0.,
            muted: false,
            solo: false,
            mono: false,
            sync_unlocked: false,
        };
        self.tracks.get(&layer).unwrap_or(&UNITY)
    }
    pub(super) fn enabled(&self, clip: &Clip, solo: bool) -> bool {
        let track = self.track(clip.layer);
        !clip.muted && !track.muted && (!solo || clip.solo || track.solo)
    }
    pub(super) fn validate_arrangement(&self) -> Result<()> {
        ensure!(
            self.tracks.iter().all(|(layer, t)| *layer < MAX_LAYERS
                && (-96.0..=24.).contains(&t.gain)
                && t.pan.abs() <= 100.
                && t.name.len() <= 1024),
            "트랙 번호, 이름, 볼륨 또는 패닝을 확인하세요."
        );
        ensure!(
            self.markers.len() <= 4096
                && self.markers.iter().all(|m| m.name.len() <= 1024
                    && m.at >= 0.
                    && m.length >= 0.
                    && m.at + m.length <= MAX_TIME)
                && self.markers.windows(2).all(|w| w[0].at <= w[1].at),
            "마커 시간이나 이름을 확인하세요."
        );
        Ok(())
    }
    pub(super) fn sort_markers(&mut self) {
        self.markers.sort_by(|a, b| a.at.total_cmp(&b.at));
    }
}
impl Session {
    pub(super) fn layer(&self) -> Option<u16> {
        self.clip().map(|c| c.layer).or(self.lane)
    }
    pub(super) fn selected_track(&mut self) -> Result<&mut Track> {
        let layer = self.layer().context("트랙을 선택하세요.")?;
        Ok(self.doc.tracks.entry(layer).or_default())
    }
}

impl Media {
    pub(super) fn navigate_edit(&mut self, previous: bool) {
        let edges = self.doc().clips.iter().flat_map(|c| [c.start, c.end()]);
        let next = if previous {
            edges.filter(|&t| t < self.time - EPS).fold(0., f64::max)
        } else {
            edges
                .filter(|&t| t > self.time + EPS)
                .fold(self.doc().duration(), f64::min)
        };
        // Preserve exact boundaries even when imported footage does not end on a frame.
        self.stop();
        self.time = next;
        self.follow();
    }

    pub(super) fn close_gap(&mut self) -> Result<()> {
        let lane = self
            .session
            .layer()
            .context("당길 트랙의 빈 곳을 클릭하세요.")?;
        let doc = &mut self.session.doc;
        let mut start = 0_f64;
        let mut end = f64::INFINITY;
        for c in doc.clips.iter().filter(|c| c.layer == lane) {
            ensure!(!c.contains(self.time), "클립 사이의 빈 곳을 클릭하세요.");
            if c.end() <= self.time + EPS {
                start = start.max(c.end());
            } else {
                end = end.min(c.start);
            }
        }
        ensure!(
            end.is_finite() && end > start + EPS,
            "당길 다음 클립이 없습니다."
        );
        let moves =
            |layer| layer == lane || doc.tracks.get(&layer).is_none_or(|t| !t.sync_unlocked);
        if let Some(c) = doc.clips.iter().find(|c| {
            c.layer != lane && moves(c.layer) && c.end() > start + EPS && c.start < end - EPS
        }) {
            bail!(
                "{}번 트랙과 겹칩니다. 믹서에서 해당 트랙의 동기화 잠금을 해제하세요.",
                c.layer + 1
            );
        }
        for c in &mut doc.clips {
            if moves(c.layer) && c.start >= end - EPS {
                c.start = (c.start - end).max(0.) + start;
            }
        }
        self.time = start;
        self.range = None;
        self.follow();
        Ok(())
    }

    pub(super) fn add_tracks(&mut self, podcast: bool) -> Result<()> {
        let first = self
            .doc()
            .clips
            .iter()
            .map(|c| c.layer)
            .chain(self.doc().tracks.keys().copied())
            .max()
            .map_or(0, |l| l + 1);
        let tracks: &[(&str, bool)] = if podcast {
            &[("진행자", true), ("게스트", true), ("배경 음악", false)]
        } else if self.doc().tool == Tool::Film {
            &[("영상", false)]
        } else {
            &[("오디오", false)]
        };
        ensure!(
            first as usize + tracks.len() <= MAX_LAYERS as usize,
            "트랙 수가 너무 많습니다."
        );
        for (i, &(name, mono)) in tracks.iter().enumerate() {
            self.session.doc.tracks.insert(
                first + i as u16,
                Track {
                    name: name.into(),
                    mono,
                    ..Track::default()
                },
            );
        }
        self.session.selected = None;
        self.session.lane = Some(first);
        self.range = None;
        if self.sound() {
            self.time = 0.;
            self.scroll = 0.;
            self.top = first;
        } else {
            self.reveal_selected();
        }
        self.message = "트랙 번호를 클릭한 뒤 해당 트랙에 미디어를 추가하세요.".into();
        Ok(())
    }
    pub(super) fn range_boundary(&mut self, end: bool, time: f64) -> Result<()> {
        let duration = self.doc().duration();
        ensure!(
            time >= 0. && time <= duration + 0.000005,
            "타임라인 안의 위치를 선택하세요."
        );
        let t = self.doc().snap(time).min(duration);
        let [mut a, mut b] = self.range.unwrap_or([0., duration]);
        // Setting an In after an Out (or vice versa) clears the opposite
        // boundary. A missing boundary uses the corresponding timeline edge.
        if end {
            b = t;
            if b <= a + EPS {
                a = 0.;
            }
        } else {
            a = t;
            if a >= b - EPS {
                b = duration;
            }
        }
        ensure!(b > a + EPS, "구간의 시작과 끝을 확인하세요.");
        self.stop();
        self.range = Some([a, b]);
        self.time = t;
        self.follow();
        Ok(())
    }
    pub(super) fn selection(&self) -> Result<[f64; 2]> {
        let [a, b] = self
            .range
            .context("Shift 키를 누르고 시간 눈금 위를 드래그하세요.")?;
        let b = b.min(self.doc().duration());
        ensure!(a >= 0. && b > a + EPS, "타임라인 안의 구간을 선택하세요.");
        Ok([a, b])
    }
    pub(super) fn marker_index(&self) -> Option<usize> {
        let markers = &self.doc().markers;
        let i = markers.partition_point(|m| m.at < self.time - EPS);
        (markers.get(i)?.at <= self.time + EPS).then_some(i)
    }
    pub(super) fn recall_marker(&mut self, index: usize) {
        self.stop();
        let m = &self.doc().markers[index];
        let (at, length) = (m.at, m.length);
        self.range = (length > EPS).then_some([at, at + length]);
        self.time = at;
        self.follow();
    }
    pub(super) fn navigate_marker(&mut self, prev: bool) {
        let markers = &self.doc().markers;
        let i = if prev {
            markers
                .partition_point(|m| m.at < self.time - EPS)
                .checked_sub(1)
        } else {
            let pos = markers.partition_point(|m| m.at <= self.time + EPS);
            (pos < markers.len()).then_some(pos)
        };
        if let Some(i) = i {
            self.recall_marker(i);
        }
    }
    pub(super) fn mark(&mut self, remove: bool) -> Result<()> {
        let [at, end] = if self.range.is_some() && !remove {
            self.selection()?
        } else {
            [self.time, self.time]
        };
        self.time = at;
        let index = self.marker_index();
        let doc = &mut self.session.doc;
        if remove {
            doc.markers
                .remove(index.context("마커 위치로 이동하세요.")?);
        } else {
            if let Some(i) = index {
                if end > at {
                    doc.markers[i].length = end - at;
                }
            } else {
                let name = format!("마커 {}", doc.markers.len() + 1);
                doc.markers.push(Marker {
                    at,
                    length: end - at,
                    name,
                });
                doc.sort_markers();
            }
            self.focus = Some("marker-name".into());
        }
        Ok(())
    }
    /// A range operation acts on every layer. Split each intersecting source
    /// before translating time so reverse playback, fades and keys keep phase.
    pub(super) fn ripple_range(&mut self, keep: bool) -> Result<()> {
        let [a, b] = self.selection()?;
        let mut clips = Vec::new();
        let mut selected = None;
        for (i, c) in self.doc().clips.iter().enumerate() {
            let source = c.asset(&self.session).and_then(|a| a.length);
            let mut append = |start: f64, end: f64, shift: f64| {
                let (lo, hi) = (c.start.max(start), c.end().min(end));
                if hi <= lo + EPS {
                    return;
                }
                let mut part = c.clone();
                part.trim(lo, hi, source);
                part.start = (part.start - shift).max(0.);
                if self.session.selected == Some(i) {
                    selected = Some(clips.len());
                }
                clips.push(part);
            };
            if keep {
                append(a, b, a);
            } else {
                append(0., a, 0.);
                append(b, MAX_TIME, b - a);
            }
        }
        let doc = &mut self.session.doc;
        let map = |t: f64| {
            if keep {
                t.clamp(a, b) - a
            } else {
                t - (t - a).clamp(0., b - a)
            }
        };
        doc.markers.retain_mut(|m| {
            let end = m.at + m.length;
            let active = if keep {
                m.at < b && (m.at >= a || end > a)
            } else {
                m.at < a || m.at >= b || end > b
            };
            m.at = map(m.at);
            m.length = (map(end) - m.at).max(0.);
            active
        });
        doc.clips = clips;
        self.session.selected = selected;
        self.time = if keep { 0. } else { a.min(doc.duration()) };
        self.range = None;
        self.follow();
        Ok(())
    }
}
