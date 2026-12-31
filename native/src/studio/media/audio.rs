//! Project-time stereo mixer used both by CPAL and the export encoders.
//! Hardware is only opened when a user requests playback with audible tracks.
use super::*;
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use craft_audio::{DecodeOptions, Decoder, EncodeFormat, EncodeOptions, FileEncoder};
use std::fs::File;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

const PEAK_BLOCK: usize = 256;
/// A nanosecond absorbs rounding in project-time additions while staying
/// far below one sample, including at the maximum supported source rate.
const TIME_ROUNDING: f64 = 1e-9;
pub(super) struct Audio {
    rate: u32,
    samples: Vec<[f32; 2]>,
    peaks: Vec<f32>,
}

impl Audio {
    pub(super) fn decode(source: Arc<File>, ext: &str, budget: usize) -> Result<Arc<Audio>> {
        match ext {
            "mid" | "midi" => return Self::midi(source, budget),
            "avi" => return Self::avi(source, budget),
            "mxf" => return Self::mxf(source, budget),
            _ => {}
        }
        let mut decoder = Decoder::open(source, Some(ext), &DecodeOptions::default())?;
        Self::blocks(decoder.info().sample_rate, budget, || {
            Ok(decoder.next_block()?)
        })
    }
    fn blocks(
        rate: u32,
        budget: usize,
        mut next: impl FnMut() -> Result<Option<craft_audio::AudioBuffer>>,
    ) -> Result<Arc<Audio>> {
        ensure!((1..=768_000).contains(&rate), "잘못된 샘플 레이트입니다.");
        let cap = budget / (8 + 1);
        let mut samples: Vec<[f32; 2]> = Vec::new();
        while let Some(block) = next()? {
            let n = block.frames();
            ensure!(
                samples.len() + n <= cap,
                "디코딩한 오디오가 프로젝트의 메모리 한도를 초과합니다."
            );
            ensure!(
                block.sample_rate == rate
                    && !block.channels.is_empty()
                    && block.channels.iter().all(|ch| ch.len() == n),
                "일정하지 않은 오디오 형식입니다."
            );
            let channels = &block.channels;
            if samples.capacity() - samples.len() < n {
                samples.try_reserve_exact(n.max(262_144).min(cap - samples.len()))?;
            }
            for i in 0..n {
                let mut left = channels[0][i];
                let mut right = channels.get(1).unwrap_or(&channels[0])[i];
                // Centre goes to both speakers, surrounds to their respective side.
                if channels.len() > 2 {
                    let center = if channels.len() == 4 {
                        0.
                    } else {
                        channels[2][i] * std::f32::consts::FRAC_1_SQRT_2
                    };
                    left += center;
                    right += center;
                    let surround = match channels.len() {
                        4 => 2,
                        5 => 3,
                        _ => 4,
                    };
                    for (n, ch) in channels.iter().skip(surround).enumerate() {
                        if n % 2 == 0 {
                            left += ch[i] * std::f32::consts::FRAC_1_SQRT_2;
                        } else {
                            right += ch[i] * std::f32::consts::FRAC_1_SQRT_2;
                        }
                    }
                }
                let finite = |f: f32| {
                    if f.is_finite() {
                        f.clamp(-16., 16.)
                    } else {
                        0.
                    }
                };
                samples.push([finite(left), finite(right)]);
            }
        }
        ensure!(!samples.is_empty(), "오디오 데이터가 비어 있습니다.");
        let peaks = samples.chunks(PEAK_BLOCK).map(max_sample).collect();
        Ok(Arc::new(Self {
            rate,
            samples,
            peaks,
        }))
    }
    pub(super) fn bytes(&self) -> usize {
        self.samples.len() * 8 + self.peaks.len() * 4
    }
    pub(super) fn duration(&self) -> f64 {
        self.samples.len() as f64 / self.rate as f64
    }
    pub(super) fn peak(&self, start: f64, end: f64) -> f32 {
        let sample = |t: f64| ((t * self.rate as f64) as usize).min(self.samples.len());
        let lo = sample(start.min(end));
        let hi = sample(start.max(end)).max(lo + 1).min(self.samples.len());
        let a = lo.div_ceil(PEAK_BLOCK);
        let b = hi / PEAK_BLOCK;
        if a >= b {
            return max_sample(&self.samples[lo..hi]);
        }
        max_sample(&self.samples[lo..a * PEAK_BLOCK])
            .max(max_sample(&self.samples[b * PEAK_BLOCK..hi]))
            .max(self.peaks[a..b].iter().copied().fold(0., f32::max))
    }
    fn sample(&self, at: f64) -> [f32; 2] {
        let i = at as usize;
        let Some(&a) = self.samples.get(i) else {
            return [0., 0.];
        };
        let b = self.samples.get(i + 1).copied().unwrap_or(a);
        let f = at.fract() as f32;
        [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
    }
}

fn max_sample(samples: &[[f32; 2]]) -> f32 {
    samples
        .iter()
        .map(|s| s[0].abs().max(s[1].abs()))
        .fold(0., f32::max)
}
pub(super) fn gain(db: f32) -> f32 {
    10f32.powf(db / 20.)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(super) struct Effects {
    pub width: f32,
    pub invert: bool,
    pub swap: bool,
    pub delay_ms: f64,
    pub repeat: u8,
    pub echo: f32,
}
impl Default for Effects {
    fn default() -> Self {
        Self {
            width: 100.,
            invert: false,
            swap: false,
            delay_ms: 180.,
            repeat: 3,
            echo: 0.,
        }
    }
}

struct Voice {
    fx: Effects,
    start: f64,
    length: f64,
    offset: f64,
    speed: f64,
    left: f32,
    right: f32,
    mono: bool,
    fade_in: f64,
    fade_out: f64,
    lead: f64,
    tail: f64,
    audio: Arc<Audio>,
}

impl Voice {
    // Read echo taps from the source, so a seek, a range export and a split
    // all give the same samples without needing a mutable ring buffer.
    fn process(&self, local: f64) -> [f32; 2] {
        let source = |t: f64| self.audio.sample((self.offset + t * self.speed).max(0.));
        let mut pair = source(local);
        if self.fx.echo > 0. {
            let mut gain = 1.;
            for i in 1..=self.fx.repeat {
                let t = local - f64::from(i) * self.fx.delay_ms / 1000.;
                if t + self.lead < -TIME_ROUNDING {
                    break;
                }
                let p = source(t);
                gain *= self.fx.echo / 100.;
                pair[0] += p[0] * gain;
                pair[1] += p[1] * gain;
            }
        }
        if self.mono || self.fx.width != 100. {
            let mid = (pair[0] + pair[1]) * 0.5;
            let side = if self.mono {
                0.
            } else {
                (pair[0] - pair[1]) * self.fx.width / 200.
            };
            pair = [mid + side, mid - side];
        }
        if self.fx.swap {
            pair.swap(0, 1);
        }
        if self.fx.invert {
            pair = pair.map(|x| -x);
        }
        pair
    }
}

/// Sorted voices and an active set keep per-sample work proportional to audible
/// layers. The audio callback has no file I/O, allocation or locks.
pub(super) struct Mixer {
    voices: Vec<Voice>,
    active: Vec<usize>,
    next: usize,
    last: f64,
}

impl Mixer {
    pub(super) fn new(s: &Session) -> Self {
        let solo = s.doc.solo();
        let mut voices = Vec::new();
        for c in &s.doc.clips {
            if c.audio_off || !s.doc.enabled(c, solo) {
                continue;
            }
            let Some(audio) = c.asset(s).and_then(|a| a.audio.clone()) else {
                continue;
            };
            let track = s.doc.track(c.layer);
            let gain = gain(c.gain + track.gain);
            let [pan, balance] = [c.pan / 100., track.pan / 100.];
            let (offset, speed) = if c.reverse {
                (
                    (c.offset + c.length * c.speed) * audio.rate as f64 - 1.,
                    -c.speed,
                )
            } else {
                (c.offset * audio.rate as f64, c.speed)
            };
            voices.push(Voice {
                fx: c.fx,
                start: c.start,
                length: c.length,
                offset,
                speed: speed * audio.rate as f64,
                mono: track.mono,
                left: gain * (1. - pan.max(0.)) * (1. - balance.max(0.)),
                right: gain * (1. + pan.min(0.)) * (1. + balance.min(0.)),
                fade_in: c.fade_in,
                fade_out: c.fade_out,
                lead: c.lead,
                tail: c.tail,
                audio,
            });
        }
        voices.sort_by(|a, b| a.start.total_cmp(&b.start));
        Self {
            active: Vec::with_capacity(voices.len()),
            voices,
            next: 0,
            last: -1.,
        }
    }
    pub(super) fn silent(&self) -> bool {
        self.voices.is_empty()
    }
    pub(super) fn sample(&mut self, t: f64) -> [f32; 2] {
        if t < self.last {
            self.active.clear();
            self.next = 0;
        }
        self.last = t;
        while self.next < self.voices.len() && self.voices[self.next].start <= t + TIME_ROUNDING {
            self.active.push(self.next);
            self.next += 1;
        }
        let mut mix = [0f32; 2];
        self.active.retain(|&i| {
            let v = &self.voices[i];
            let local = (t - v.start).max(0.);
            if local + TIME_ROUNDING >= v.length {
                return false;
            }
            let p = v.process(local);
            let env = envelope(
                local + v.lead,
                v.length + v.lead + v.tail,
                v.fade_in,
                v.fade_out,
            );
            mix[0] += p[0] * v.left * env;
            mix[1] += p[1] * v.right * env;
            true
        });
        mix.map(|s| s.clamp(-1., 1.))
    }
    pub(super) fn block(&mut self, rate: u32, range: std::ops::Range<u64>) -> [Vec<f32>; 2] {
        let mut out = [
            Vec::with_capacity(range.size_hint().0),
            Vec::with_capacity(range.size_hint().0),
        ];
        for i in range {
            let [l, r] = self.sample(i as f64 / rate as f64);
            out[0].push(l);
            out[1].push(r);
        }
        out
    }
}

/// One project-time interval for both the hardware callback and the playhead.
/// A selection loops back to its own start, including when resumed mid-range.
#[derive(Clone, Copy)]
pub(super) struct Window {
    low: f64,
    high: f64,
    repeat: bool,
}
impl Window {
    pub(super) fn new(duration: f64, range: Option<[f64; 2]>, repeat: bool) -> Result<Self> {
        let [low, high] = range.unwrap_or([0., duration]);
        let (low, high) = (low.max(0.), high.min(duration));
        ensure!(high > low + EPS, "재생 범위에 클립을 추가하세요.");
        Ok(Self { low, high, repeat })
    }
    pub(super) fn start(self, position: f64) -> f64 {
        if position < self.low || position >= self.high - EPS {
            self.low
        } else {
            position
        }
    }
    pub(super) fn position(self, time: f64) -> (f64, bool) {
        if time + TIME_ROUNDING < self.high {
            (time, false)
        } else if self.repeat {
            let wrapped = self.low + (time - self.low) % (self.high - self.low);
            (
                if wrapped + TIME_ROUNDING >= self.high {
                    self.low
                } else {
                    wrapped
                },
                false,
            )
        } else {
            (self.high, true)
        }
    }
}

struct Clock {
    frames: AtomicU64,
    failed: AtomicBool,
    rate: f64,
    start: f64,
    window: Window,
}
pub(super) struct Player {
    origin: Instant,
    start: f64,
    window: Window,
    output: Option<(cpal::Stream, Arc<Clock>)>,
}

impl Player {
    pub(super) fn visual(start: f64, window: Window) -> Self {
        Self {
            origin: Instant::now(),
            start,
            window,
            output: None,
        }
    }
    pub(super) fn start(s: &Session, start: f64, window: Window) -> Result<Self> {
        let mixer = Mixer::new(s);
        let output = if mixer.silent() {
            None
        } else {
            Some(
                device_stream(mixer, start, window)
                    .context("오디오 출력 장치를 열 수 없습니다.")?,
            )
        };
        Ok(Self {
            output,
            ..Self::visual(start, window)
        })
    }
    pub(super) fn time(&self) -> Result<(f64, bool)> {
        let elapsed = if let Some((_, c)) = &self.output {
            ensure!(
                !c.failed.load(Ordering::Relaxed),
                "오디오 출력이 중단되었습니다."
            );
            c.frames.load(Ordering::Relaxed) as f64 / c.rate
        } else {
            self.origin.elapsed().as_secs_f64()
        };
        Ok(self.window.position(self.start + elapsed))
    }
}

fn device_stream(mixer: Mixer, start: f64, window: Window) -> Result<(cpal::Stream, Arc<Clock>)> {
    let device = cpal::default_host()
        .default_output_device()
        .context("출력 장치가 없습니다.")?;
    let config = device.default_output_config()?;
    let format = config.sample_format();
    let config = config.config();
    ensure!(
        config.channels > 0 && config.sample_rate > 0,
        "출력 장치 설정 오류"
    );
    let clock = Arc::new(Clock {
        frames: AtomicU64::new(0),
        failed: AtomicBool::new(false),
        rate: config.sample_rate as f64,
        start,
        window,
    });
    macro_rules! output {
        ($ty:ty) => {
            output::<$ty>(&device, config, mixer, clock.clone())?
        };
    }
    let stream = match format {
        SampleFormat::F32 => output!(f32),
        SampleFormat::F64 => output!(f64),
        SampleFormat::I16 => output!(i16),
        SampleFormat::I32 => output!(i32),
        SampleFormat::I64 => output!(i64),
        SampleFormat::I24 => output!(cpal::I24),
        SampleFormat::U16 => output!(u16),
        SampleFormat::U24 => output!(cpal::U24),
        SampleFormat::U32 => output!(u32),
        SampleFormat::U64 => output!(u64),
        SampleFormat::U8 => output!(u8),
        SampleFormat::I8 => output!(i8),
        _ => bail!("지원하지 않는 출력 장치 형식입니다. {format}"),
    };
    stream.play()?;
    Ok((stream, clock))
}
fn output<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    mut mixer: Mixer,
    clock: Arc<Clock>,
) -> Result<cpal::Stream> {
    let channels = usize::from(config.channels);
    let failure = clock.clone();
    let mut frame = 0u64;
    Ok(device.build_output_stream(
        config,
        move |out: &mut [T], info| {
            // These frames are queued ahead of the output device. Only mark
            // audible frames complete, or stopping the stream clips its tail.
            let ts = info.timestamp();
            let queued =
                (ts.playback.duration_since(ts.callback).as_secs_f64() * clock.rate).round() as u64;
            clock
                .frames
                .fetch_max(frame.saturating_sub(queued), Ordering::Relaxed);
            for group in out.chunks_exact_mut(channels) {
                let pos = clock.start + frame as f64 / clock.rate;
                let (time, done) = clock.window.position(pos);
                let [l, r] = if done { [0.; 2] } else { mixer.sample(time) };
                if channels == 1 {
                    group[0] = T::from_sample((l + r) * 0.5);
                } else {
                    group[0] = T::from_sample(l);
                    group[1] = T::from_sample(r);
                    group[2..].fill(T::from_sample(0.));
                }
                frame += 1;
            }
        },
        move |err| {
            if !matches!(
                err.kind(),
                cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied
            ) {
                failure.failed.store(true, Ordering::Relaxed);
            }
        },
        None,
    )?)
}

pub(super) fn write(s: &Session, path: &Path, format: &str, range: Option<[f64; 2]>) -> Result<()> {
    let options = match format {
        "flac" => EncodeOptions::new(EncodeFormat::Flac),
        "m4a" => EncodeOptions::new(EncodeFormat::Aac).with_bitrate(192_000),
        "mp3" => EncodeOptions::new(EncodeFormat::Mp3).with_bitrate(192_000),
        _ => EncodeOptions::new(EncodeFormat::Wav),
    };
    let mut mixer = Mixer::new(s);
    let rate = s.doc.rate;
    let window = Window::new(s.doc.duration(), range, false)?;
    let first = (window.low * rate as f64).round() as u64;
    let frames = (window.high * rate as f64).round() as u64;
    ensure!(frames > first, "내보낼 오디오가 없습니다.");
    let mut encoder = FileEncoder::new(File::create(path)?, &options, rate, 2)?;
    for start in (first..frames).step_by(4096) {
        let end = frames.min(start + 4096);
        let channels = mixer.block(rate, start..end);
        encoder.write(&channels, (end - start) as usize)?;
    }
    encoder.finish()?;
    Ok(())
}

impl Audio {
    fn avi(raw: Arc<File>, budget: usize) -> Result<Arc<Self>> {
        let movie = craft_media::avi::open(&raw)?;
        let (id, t) = movie
            .streams
            .iter()
            .enumerate()
            .find(|(_, t)| t.audio.is_some())
            .context("AVI 오디오 트랙이 없습니다.")?;
        ensure!(
            t.chunks.iter().all(|c| c.size <= 32 << 20),
            "AVI 오디오 패킷이 너무 큽니다."
        );
        let mut decoder = craft_audio::TrackDecoder::new(&t.codec_params(), &[])?;
        let mut next = 0;
        Self::blocks(decoder.sample_rate(), budget, || {
            if next >= t.chunks.len() {
                return Ok(None);
            }
            let data = movie.read_chunk(&raw, id, next)?;
            next += 1;
            Ok(Some(decoder.decode(&data)?))
        })
    }

    fn mxf(raw: Arc<File>, budget: usize) -> Result<Arc<Self>> {
        let movie = craft_media::mxf::open(&raw)?;
        let (id, t) = movie
            .tracks
            .iter()
            .enumerate()
            .find(|(_, t)| t.sound.is_some())
            .context("MXF 오디오 트랙이 없습니다.")?;
        let rate = t
            .codec_params()
            .sample_rate
            .context("MXF 샘플 레이트가 없습니다.")?;
        let mut next = 0;
        Self::blocks(rate, budget, || {
            if next >= t.stored_sample_frames() {
                return Ok(None);
            }
            let count = (t.stored_sample_frames() - next).min(4096);
            let channels = movie.read_pcm(&raw, id, next, count as usize)?;
            next += count;
            Ok(Some(craft_audio::AudioBuffer {
                sample_rate: rate,
                channels,
            }))
        })
    }

    /// Preview an imported user's MIDI file using its note events, velocities,
    /// and tempo map. The original event stream stays untouched in the project.
    fn midi(raw: Arc<File>, budget: usize) -> Result<Arc<Self>> {
        use craft_media::ByteSource;
        ensure!(raw.len() <= 32 << 20, "MIDI 파일이 너무 큽니다.");
        let mut bytes = vec![0; raw.len() as usize];
        raw.read_at(0, &mut bytes)?;
        let mut source = craft_midi::read_smf(&bytes)?;
        source.tempos.sort_by_key(|e| e.0);
        let mut times = vec![(0i64, 0f64, 120f64)];
        let ppq = f64::from(craft_midi::PPQ);
        for (tick, bpm) in source.tempos {
            ensure!(
                bpm.is_finite() && bpm > 0. && tick >= 0,
                "MIDI 템포를 확인하세요."
            );
            let (a, t, prev) = times[times.len() - 1];
            times.push((tick, t + (tick - a) as f64 * 60. / (ppq * prev), bpm));
        }
        let rate = 48_000;
        let frame = |tick: i64| {
            let index = times.partition_point(|e| e.0 <= tick).saturating_sub(1);
            let (origin, t, bpm) = times[index];
            ((t + tick.saturating_sub(origin) as f64 * 60. / (ppq * bpm)) * rate as f64).round()
                as usize
        };
        let mut samples = Vec::<[f32; 2]>::new();
        let mut work = budget;
        for note in source.tracks.into_iter().flat_map(|t| t.sequence.notes) {
            let start = frame(note.start);
            let end = frame(note.end());
            ensure!(
                end <= budget / 9 && end >= start,
                "MIDI 재생 길이가 너무 깁니다."
            );
            work = work
                .checked_sub(end - start)
                .context("MIDI 동시 발음 수가 너무 많습니다.")?;
            if samples.len() < end {
                samples.resize(end, [0.; 2]);
            }
            let pitch = 440. * 2f32.powf((note.pitch as f32 - 69.) / 12.);
            let phase = std::f32::consts::TAU * pitch / rate as f32;
            let volume = note.velocity as f32 / 127. * 0.18;
            for (i, point) in samples[start..end].iter_mut().enumerate() {
                let ramp = (i as f32 / 96.)
                    .min((end - start - i) as f32 / 480.)
                    .min(1.);
                let value = (phase * i as f32).sin() * ramp * volume;
                point[0] += value;
                point[1] += value;
            }
        }
        ensure!(!samples.is_empty(), "재생할 MIDI 이벤트가 없습니다.");
        let peaks = samples.chunks(PEAK_BLOCK).map(max_sample).collect();
        Ok(Arc::new(Self {
            rate,
            samples,
            peaks,
        }))
    }
}
