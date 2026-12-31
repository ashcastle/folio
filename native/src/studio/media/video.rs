//! Index compressed video at import. A seek starts at the previous sync sample,
//! retaining decoder reference pictures only for currently visible media.
use super::*;
use craft_media::{ByteSource, CodecParams, avi, isobmff as mp4, matroska, mxf};
use craft_video::{
    TrackDecoder,
    frame::{ColorFamily, Plane, Samples, VideoFrame},
    h264,
};
use std::{cell::RefCell, collections::VecDeque, fs::File};

struct Sample {
    at: f64,
    duration: f64,
    offset: u64,
    size: u32,
    key: bool,
}
struct State {
    decoder: TrackDecoder,
    next: usize,
    last: usize,
    frames: VecDeque<(usize, VideoFrame)>,
    shown: Option<(usize, Rc<tiny_skia::Pixmap>)>,
}

pub(super) struct Video {
    raw: Arc<File>,
    params: CodecParams,
    packets: Vec<Sample>,
    order: Vec<usize>,
    state: RefCell<Option<State>>,
    turns: u8,
    pub(super) duration: f64,
    pub(super) size: (u32, u32),
    pub(super) fps: u32,
    pub(super) audio: bool,
}

impl Video {
    pub(super) fn open(raw: Arc<File>, ext: &str) -> Result<Self> {
        let mut turns = 0;
        let (params, packets, audio): (_, Vec<Sample>, _) = match ext {
            "mkv" | "webm" => {
                let movie = matroska::open(&raw)?;
                let t = movie
                    .tracks
                    .iter()
                    .find(|t| t.video.is_some())
                    .context("비디오 트랙이 없습니다.")?;
                ensure!(
                    t.encodings.is_empty(),
                    "압축 헤더가 있는 Matroska 트랙은 열 수 없습니다."
                );
                let tick = t.timebase.0 as f64 / t.timebase.1 as f64;
                let packets = t
                    .samples
                    .iter()
                    .map(|s| Sample {
                        at: s.pts as f64 * tick,
                        duration: s.duration as f64 * tick,
                        offset: s.offset,
                        size: s.size,
                        key: s.keyframe,
                    })
                    .collect();
                (
                    t.codec_params(),
                    packets,
                    movie.tracks.iter().any(|t| t.audio.is_some()),
                )
            }
            "mxf" => {
                let movie = mxf::open(&raw)?;
                let t = movie
                    .tracks
                    .iter()
                    .find(|t| t.kind == mxf::TrackKind::Picture)
                    .context("비디오 트랙이 없습니다.")?;
                ensure!(t.edit_rate.is_valid(), "MXF 프레임 속도를 확인하세요.");
                let tick = 1. / t.edit_rate.as_f64();
                let packets = t
                    .samples
                    .iter()
                    .map(|s| Sample {
                        at: s.pts.saturating_sub(t.first_edit_unit()) as f64 * tick,
                        duration: tick,
                        offset: s.offset,
                        size: s.size,
                        key: s.key,
                    })
                    .collect();
                (
                    t.codec_params(),
                    packets,
                    movie.tracks.iter().any(|t| t.kind == mxf::TrackKind::Sound),
                )
            }
            "avi" => {
                let movie = avi::open(&raw)?;
                let t = movie
                    .streams
                    .iter()
                    .find(|s| s.video.is_some())
                    .context("비디오 트랙이 없습니다.")?;
                let tick = t.scale as f64 / t.rate as f64;
                let packets = t
                    .chunks
                    .iter()
                    .enumerate()
                    .map(|(i, s)| Sample {
                        at: i as f64 * tick,
                        duration: tick,
                        offset: s.offset,
                        size: s.size,
                        key: i == 0 || (s.key && t.keyframes_known),
                    })
                    .collect();
                (
                    t.codec_params(),
                    packets,
                    movie.streams.iter().any(|t| t.audio.is_some()),
                )
            }
            _ => {
                let movie = mp4::open(&raw)?;
                let t = movie
                    .tracks
                    .iter()
                    .filter(|t| t.kind == mp4::TrackKind::Video)
                    .max_by_key(|t| (t.enabled, t.samples.len()))
                    .context("비디오 트랙이 없습니다.")?;
                ensure!(
                    !t.has_mixed_descriptions(),
                    "중간에 코덱이 바뀌는 트랙은 지원하지 않습니다."
                );
                let [a, b, _, c, d, ..] = t.matrix;
                turns = if b > 0 && c < 0 {
                    1
                } else if b < 0 && c > 0 {
                    3
                } else if a < 0 && d < 0 {
                    2
                } else {
                    0
                };
                let tick = 1. / t.timescale as f64;
                let packets = t
                    .samples
                    .iter()
                    .map(|s| Sample {
                        at: s.pts.saturating_add(t.edit_offset) as f64 * tick,
                        duration: s.duration as f64 * tick,
                        offset: s.offset,
                        size: s.size,
                        key: s.is_sync,
                    })
                    .collect();
                (
                    t.codec_params(),
                    packets,
                    movie.tracks.iter().any(|t| t.kind == mp4::TrackKind::Audio),
                )
            }
        };
        ensure!(
            !packets.is_empty() && packets.len() <= 4_000_000,
            "비디오 프레임 수가 올바르지 않습니다."
        );
        let bytes = raw.metadata()?.len();
        ensure!(
            packets.iter().all(|p| p.at.is_finite()
                && p.duration.is_finite()
                && p.size <= 128 << 20
                && p.offset.saturating_add(p.size as u64) <= bytes),
            "비디오 패킷이 손상되었습니다."
        );
        let mut order: Vec<_> = (0..packets.len()).collect();
        order.sort_unstable_by(|&a, &b| packets[a].at.total_cmp(&packets[b].at).then(a.cmp(&b)));
        let last = &packets[order[order.len() - 1]];
        let interval = if last.duration > 0. {
            last.duration
        } else if order.len() > 1 {
            (last.at - packets[order[order.len() - 2]].at).clamp(1. / 240., 1.)
        } else {
            1. / 30.
        };
        let duration = last.at + interval;
        ensure!(
            duration > 0. && duration <= MAX_TIME,
            "지원하지 않는 영상 길이입니다."
        );
        let width = params.width.context("비디오 너비가 없습니다.")?;
        let height = params.height.context("비디오 높이가 없습니다.")?;
        project::dimensions(width, height)?;
        let size = if turns % 2 == 1 {
            (height, width)
        } else {
            (width, height)
        };
        let fps = (packets.len() as f64 / duration).round().clamp(1., 120.) as u32;
        let result = Self {
            raw,
            params,
            packets,
            order,
            turns,
            duration,
            size,
            fps,
            audio,
            state: RefCell::new(None),
        };
        // Fail on an unsupported codec before adding anything to the project.
        result.decoder()?;
        Ok(result)
    }

    fn decoder(&self) -> Result<TrackDecoder> {
        let mut d = TrackDecoder::with_threads(&self.params, 2)?;
        if self.params.codec == craft_media::CodecId::Mjpeg {
            d.limit_mjpeg_allocation(256 << 20)?;
        }
        Ok(d)
    }
    pub(super) fn bytes(&self) -> usize {
        self.packets.len() * (std::mem::size_of::<Sample>() + std::mem::size_of::<usize>())
    }
    pub(super) fn idle(&self) {
        self.state.borrow_mut().take();
    }
    pub(super) fn picture(&self, time: f64) -> Result<Rc<tiny_skia::Pixmap>> {
        let position = self
            .order
            .partition_point(|&i| self.packets[i].at <= time + EPS)
            .saturating_sub(1);
        let target = self.order[position];
        let mut slot = self.state.borrow_mut();
        if let Some(state) = slot.as_ref()
            && let Some((id, pix)) = &state.shown
            && *id == target
        {
            return Ok(pix.clone());
        }
        if slot.as_ref().is_none_or(|s| {
            (position < s.last || target > s.next + 32)
                && !s.frames.iter().any(|(i, _)| *i == target)
        }) {
            let next = self.packets[..=target]
                .iter()
                .rposition(|p| p.key)
                .unwrap_or(0);
            *slot = Some(State {
                decoder: self.decoder()?,
                next,
                last: position,
                frames: VecDeque::new(),
                shown: None,
            });
        }
        let state = slot.as_mut().context("비디오 디코더가 없습니다.")?;
        loop {
            if let Some((_, frame)) = state.frames.iter().find(|(id, _)| *id == target) {
                let pix = Rc::new(to_rgb(frame, self.turns)?);
                state.last = position;
                state.shown = Some((target, pix.clone()));
                return Ok(pix);
            }
            let id = state.next;
            let decoded = if let Some(s) = self.packets.get(id) {
                let mut bytes = vec![0u8; s.size as usize];
                self.raw.read_at(s.offset, &mut bytes)?;
                state.decoder.decode(&bytes, id as i64)?
            } else if id == self.packets.len() {
                state.decoder.flush()?
            } else {
                *slot = None;
                bail!("프레임 {}을 디코딩할 수 없습니다.", target + 1)
            };
            state.next += 1;
            for f in decoded {
                let idx = f.pts.map_or(id, |pts| pts as usize);
                state.frames.push_back((idx, f));
            }
            // Keep a few nearby frames for scrubbing and reordered B pictures.
            let count =
                (32 * 1024 * 1024 / (self.size.0 as usize * self.size.1 as usize * 3)).clamp(2, 12);
            while state.frames.len() > count
                && state.frames.front().is_some_and(|(i, _)| *i != target)
            {
                state.frames.pop_front();
            }
        }
    }
}

#[inline]
fn plane(p: &Plane, x: usize, y: usize) -> f32 {
    let i = y * p.stride() + x;
    match p.samples() {
        Samples::U8(data) => data[i] as f32,
        Samples::U16(data) => data[i] as f32 / (1u32 << p.bit_depth().saturating_sub(8)) as f32,
    }
}
fn to_rgb(frame: &VideoFrame, rotation: u8) -> Result<tiny_skia::Pixmap> {
    let (w, h) = (frame.width(), frame.height());
    project::dimensions(w, h)?;
    let (dw, dh) = if rotation % 2 == 1 { (h, w) } else { (w, h) };
    let mut out = tiny_skia::Pixmap::new(dw, dh).context("프레임을 할당할 수 없습니다.")?;
    let (w, h) = (w as usize, h as usize);
    let pix = out.data_mut();
    let planes = frame.planes();
    let sub = frame.subsampling();
    let full = frame.color.full_range;
    let (kr, kb) = match frame.color.matrix {
        5 | 6 => (0.299, 0.114),
        9 | 10 => (0.2627, 0.0593),
        _ => (0.2126, 0.0722),
    };
    let range = if full { 1. } else { 255. / 224. };
    let (cr, cb) = (2. * (1. - kr) * range, 2. * (1. - kb) * range);
    for y in 0..h {
        for x in 0..w {
            let i = 4 * match rotation {
                1 => x * h + (h - 1 - y),
                2 => (h - 1 - y) * w + w - 1 - x,
                3 => (w - 1 - x) * h + y,
                _ => y * w + x,
            };
            let a = frame.alpha().map_or(255., |p| plane(p, x, y));
            let mut l = plane(&planes[0], x, y);
            if !full {
                l = (l - 16.) * (255. / 219.);
            }
            let (r, g, b) = match frame.family() {
                ColorFamily::Gray => (l, l, l),
                ColorFamily::Rgb => (l, plane(&planes[1], x, y), plane(&planes[2], x, y)),
                ColorFamily::YCbCr => {
                    let (cx, cy) = (x >> sub.x, y >> sub.y);
                    let u = plane(&planes[1], cx, cy) - 128.;
                    let v = plane(&planes[2], cx, cy) - 128.;
                    (
                        l + cr * v,
                        l - (kr * cr * v + kb * cb * u) / (1. - kr - kb),
                        l + cb * u,
                    )
                }
            };
            let c = |value: f32| (value.clamp(0., 255.) * a / 255. + 0.5) as u8;
            pix[i..i + 4].copy_from_slice(&[c(r), c(g), c(b), a.round() as u8]);
        }
    }
    Ok(out)
}

/// Generate BT.709 limited-range 4:2:0, averaging all four pixels of a chroma cell.
fn yuv(img: &RgbaImage) -> [Vec<u8>; 3] {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let mut luma = Vec::with_capacity(w * h);
    let mut u = Vec::with_capacity(w * h / 4);
    let mut v = Vec::with_capacity(w * h / 4);
    for rgb in img.as_raw().as_chunks::<4>().0 {
        let y = (47 * rgb[0] as i32 + 157 * rgb[1] as i32 + 16 * rgb[2] as i32 + 128) >> 8;
        luma.push((y + 16).min(235) as u8);
    }
    for rows in img.as_raw().chunks_exact(w * 8) {
        for x in (0..w * 4).step_by(8) {
            let avg = |i| {
                let p = x + i;
                (rows[p] as i32
                    + rows[p + 4] as i32
                    + rows[p + w * 4] as i32
                    + rows[p + w * 4 + 4] as i32
                    + 2)
                    >> 2
            };
            let (r, g, b) = (avg(0), avg(1), avg(2));
            u.push((128 + ((-26 * r - 86 * g + 112 * b + 128) >> 8)) as u8);
            v.push((128 + ((112 * r - 102 * g - 10 * b + 128) >> 8)) as u8);
        }
    }
    [luma, u, v]
}

pub(super) fn write(
    s: &Session,
    renderer: &mut paint::Renderer,
    path: &Path,
    [start, end]: [f64; 2],
) -> Result<()> {
    use craft_audio::aac;
    let doc = &s.doc;
    let (w, h) = (doc.width, doc.height);
    ensure!(
        w % 2 == 0 && h % 2 == 0,
        "MP4의 가로와 세로는 짝수여야 합니다."
    );
    let frames = ((end - start) * doc.fps as f64 - EPS).ceil().max(1.) as u64;
    let mut cfg = h264::EncoderConfig::new(w, h, doc.fps, 1);
    cfg.format = h264::PacketFormat::LengthPrefixed;
    cfg.preset = h264::Preset::Speed;
    cfg.bframes = 0;
    cfg.keyint = doc.fps * 2;
    cfg.threads = 2;
    cfg.rate = h264::RateControl::Crf(19.);
    let mut enc = h264::Encoder::new(cfg)?;
    let mut options = mp4::WriterOptions::new(mp4::Brand::Mp4);
    options.movie_timescale = doc.rate;
    let mut mux = mp4::Mp4Writer::new(File::create(path)?, options)?;
    let entry = mp4::SampleEntry::avc(mp4::AvcConfig::parse(&enc.avcc())?, w as u16, h as u16);
    let video = mux.add_track(mp4::TrackConfig::new(entry, doc.fps))?;
    let mut mixer = audio::Mixer::new(s);
    let total_samples = (frames * doc.rate as u64).div_ceil(doc.fps as u64);
    let mut audio = if mixer.silent() {
        None
    } else {
        let encoder = aac::Encoder::new(aac::EncoderConfig::cbr(doc.rate, 2, 192_000))?;
        let asc = encoder.audio_specific_config();
        let mut track = mp4::TrackConfig::new(mp4::SampleEntry::aac(asc, 2, doc.rate), doc.rate);
        track.roll_distance = Some(-1);
        track.edits.push(mp4::Edit {
            segment_duration: total_samples,
            media_time: encoder.priming_samples() as i64,
            media_rate: 1 << 16,
        });
        Some((mux.add_track(track)?, encoder))
    };
    fn video_packet(p: &h264::Packet) -> mp4::WriteSample<'_> {
        mp4::WriteSample {
            data: &p.data,
            duration: 1,
            composition_offset: 0,
            is_sync: p.keyframe,
        }
    }
    let first = (start * doc.rate as f64).round() as u64;
    let last = (end * doc.rate as f64).round() as u64;
    let mut sample = first;
    for frame in 0..frames {
        let img = renderer.frame(s, start + frame as f64 / doc.fps as f64, w, h, false)?;
        let [y, u, v] = yuv(&img);
        let picture = h264::YuvFrame {
            y: &y,
            u: &u,
            v: &v,
            y_stride: w as usize,
            uv_stride: w as usize / 2,
        };
        for p in enc.encode(&picture, frame as i64)? {
            mux.write_sample(video, video_packet(&p))?;
        }
        if let Some((id, encoder)) = &mut audio {
            let to = first + ((frame + 1) * doc.rate as u64).div_ceil(doc.fps as u64);
            // A stored range may end between video frames. Pad its last AAC
            // block with silence instead of including audio beyond the Out.
            let mut channels = mixer.block(doc.rate, sample..to.min(last));
            for channel in &mut channels {
                channel.resize((to - sample) as usize, 0.);
            }
            sample = to;
            let mut packets = encoder.encode(&[&channels[0], &channels[1]]);
            if frame + 1 == frames {
                packets.extend(encoder.flush());
            }
            for packet in packets {
                mux.write_sample(
                    *id,
                    mp4::WriteSample {
                        data: &packet,
                        duration: 1024,
                        composition_offset: 0,
                        is_sync: true,
                    },
                )?;
            }
        }
    }
    for p in enc.flush() {
        mux.write_sample(video, video_packet(&p))?;
    }
    mux.finish()?;
    Ok(())
}
