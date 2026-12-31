//! Only an explicit record action starts input. Poll Recorder::is_finished
//! on ticks for device failures and limits. Dropping the handle cancels.
use super::*;
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use craft_audio::{EncodeFormat, EncodeOptions, FileEncoder};
use std::{
    io::Seek,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

// Independent of the project's decoded asset limit. Reserve once off the
// callback thread. Mono takes use one plane, even though playback is stereo.
const MAX_CAPTURE: usize = 128 << 20;

struct Take {
    rate: u32,
    planes: Vec<Vec<f32>>,
    limit: usize,
}

impl Take {
    fn new(rate: u32, channels: usize, budget: usize, start: f64) -> Result<Self> {
        ensure!(
            (1..=768_000).contains(&rate) && channels > 0,
            "입력 장치 설정 오류"
        );
        let count = channels.min(2);
        // Audio::blocks budgets nine bytes per decoded stereo frame.
        let limit = (budget / 9)
            .min(MAX_CAPTURE / (count * size_of::<f32>()))
            .min(((MAX_TIME - start) * rate as f64).floor() as usize);
        ensure!(limit > 0, "녹음할 공간이 부족합니다.");
        let mut planes = Vec::new();
        for _ in 0..count {
            let mut plane = Vec::new();
            plane.try_reserve_exact(limit)?;
            planes.push(plane);
        }
        Ok(Self {
            rate,
            planes,
            limit,
        })
    }

    fn append<T: SizedSample>(&mut self, data: &[T], channels: usize) -> bool
    where
        f32: FromSample<T>,
    {
        if !data.len().is_multiple_of(channels)
            || data.len() / channels > self.limit - self.planes[0].len()
        {
            return false;
        }
        for frame in data.chunks_exact(channels) {
            for (plane, &sample) in self.planes.iter_mut().zip(frame) {
                let value = sample.to_sample::<f32>();
                if !value.is_finite() {
                    return false;
                }
                plane.push(value.clamp(-1., 1.));
            }
        }
        true
    }

    fn wav(self) -> Result<std::fs::File> {
        let frames = self.planes[0].len();
        ensure!(frames > 0, "녹음된 오디오가 없습니다.");
        let mut encoder = FileEncoder::new(
            tempfile::tempfile()?,
            &EncodeOptions::new(EncodeFormat::Wav),
            self.rate,
            self.planes.len() as u16,
        )?;
        for first in (0..frames).step_by(4096) {
            let end = (first + 4096).min(frames);
            let block = self
                .planes
                .iter()
                .map(|p| &p[first..end])
                .collect::<Vec<_>>();
            encoder.write(&block, end - first)?;
        }
        let mut file = encoder.finish()?;
        file.rewind()?;
        Ok(file)
    }
}

#[derive(Default)]
struct Meter {
    elapsed: AtomicU32,
    peak: AtomicU32,
    full: AtomicBool,
    interrupted: AtomicBool,
}
impl Meter {
    fn push<T: SizedSample>(&self, take: &mut Take, data: &[T], channels: usize) -> bool
    where
        f32: FromSample<T>,
    {
        if !data.len().is_multiple_of(channels) {
            return false;
        }
        let start = take.planes[0].len();
        let count = (take.limit - start).min(data.len() / channels);
        if !take.append(&data[..count * channels], channels) {
            // Discard an invalid callback as a whole, retaining all earlier
            // complete channel pairs if the device fails part-way through.
            for plane in &mut take.planes {
                plane.truncate(start);
            }
            return false;
        }
        let peak = take
            .planes
            .iter()
            .flat_map(|p| &p[start..])
            .fold(0f32, |a, x| a.max(x.abs()));
        self.peak.fetch_max(peak.to_bits(), Ordering::Relaxed);
        self.elapsed.store(
            ((start + count) as u64 * 1000 / u64::from(take.rate)) as u32,
            Ordering::Relaxed,
        );
        if start + count == take.limit {
            self.full.store(true, Ordering::Release);
        }
        true
    }
}

struct Input {
    meter: Arc<Meter>,
    take: Mutex<Option<Take>>,
    failed: AtomicBool,
}

impl Input {
    fn stream<T: SizedSample>(
        self_arc: &Arc<Self>,
        device: &cpal::Device,
        config: cpal::StreamConfig,
    ) -> Result<cpal::Stream>
    where
        f32: FromSample<T>,
    {
        let channels = usize::from(config.channels);
        let input = self_arc.clone();
        let errors = self_arc.clone();
        Ok(device.build_input_stream(
            config,
            move |data: &[T], _| {
                if input.failed.load(Ordering::Acquire) {
                    return;
                }
                if !input.take.try_lock().is_ok_and(|mut slot| {
                    slot.as_mut()
                        .is_none_or(|take| input.meter.push(take, data, channels))
                }) {
                    input.failed.store(true, Ordering::Release);
                }
            },
            move |err| {
                // A scheduling warning alone loses no samples. An input xrun does.
                if err.kind() != cpal::ErrorKind::RealtimeDenied {
                    errors.failed.store(true, Ordering::Release);
                }
            },
            None,
        )?)
    }
}

pub(super) struct Recorder {
    meter: Arc<Meter>,
    layer: u16,
    start: f64,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<Result<Take>>>,
}

impl Recorder {
    pub(super) fn level(&self) -> (f64, f32) {
        let elapsed = self.meter.elapsed.load(Ordering::Relaxed) as f64 / 1000.;
        let peak = f32::from_bits(self.meter.peak.swap(0, Ordering::Relaxed));
        (elapsed, peak)
    }

    pub(super) fn is_finished(&self) -> bool {
        self.worker.as_ref().is_none_or(JoinHandle::is_finished)
    }

    fn stop(&self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        }
    }

    // Keep device discovery, stream ownership and destruction on one thread.
    // Neither callback may pause or drop the backend that invoked it.
    fn capture(
        stop: Arc<AtomicBool>,
        meter: Arc<Meter>,
        budget: usize,
        start: f64,
    ) -> Result<Take> {
        ensure!(!stop.load(Ordering::Acquire), "녹음이 취소되었습니다.");
        let device = cpal::default_host()
            .default_input_device()
            .context("입력 장치가 없습니다.")?;
        let supported = device.default_input_config()?;
        let config = supported.config();
        let input = Arc::new(Input {
            meter,
            take: Mutex::new(Some(Take::new(
                config.sample_rate,
                usize::from(config.channels),
                budget,
                start,
            )?)),
            failed: AtomicBool::new(false),
        });
        ensure!(!stop.load(Ordering::Acquire), "녹음이 취소되었습니다.");
        macro_rules! open {
            ($ty:ty) => {
                Input::stream::<$ty>(&input, &device, config)?
            };
        }
        let stream = match supported.sample_format() {
            SampleFormat::F32 => open!(f32),
            SampleFormat::F64 => open!(f64),
            SampleFormat::I8 => open!(i8),
            SampleFormat::I16 => open!(i16),
            SampleFormat::I24 => open!(cpal::I24),
            SampleFormat::I32 => open!(i32),
            SampleFormat::I64 => open!(i64),
            SampleFormat::U8 => open!(u8),
            SampleFormat::U16 => open!(u16),
            SampleFormat::U24 => open!(cpal::U24),
            SampleFormat::U32 => open!(u32),
            SampleFormat::U64 => open!(u64),
            format => bail!("지원하지 않는 입력 장치 형식입니다. {format}"),
        };
        ensure!(!stop.load(Ordering::Acquire), "녹음이 취소되었습니다.");
        stream.play()?;
        while !stop.load(Ordering::Acquire)
            && !input.failed.load(Ordering::Acquire)
            && !input.meter.full.load(Ordering::Acquire)
        {
            thread::park_timeout(Duration::from_millis(50));
        }
        drop(stream);
        // A backend monitor may still own a callback after stream teardown.
        // Detach the planes without depending on its reference count.
        let take = input
            .take
            .lock()
            .map_err(|_| anyhow::anyhow!("녹음 데이터 오류"))?
            .take()
            .context("녹음 데이터가 없습니다.")?;
        if input.failed.load(Ordering::Acquire) {
            ensure!(
                !take.planes[0].is_empty(),
                "입력 장치 오류로 녹음을 중단했습니다."
            );
            input.meter.interrupted.store(true, Ordering::Release);
        }
        Ok(take)
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Media {
    pub(super) fn toggle_recording(&mut self) -> Result<()> {
        if self.recorder.is_some() {
            return self.finish_recording();
        }
        ensure!(self.sound(), "오디오 프로젝트에서만 녹음할 수 있습니다.");
        self.stop();
        self.cancel_drag();
        let start = self.time;
        let layer = self.session.layer().unwrap_or(0);
        let budget = MAX_DECODED.saturating_sub(self.session.decoded_bytes());
        ensure!(
            (0.0..MAX_TIME).contains(&start)
                && layer < MAX_LAYERS
                && budget >= 9
                && self.doc().clips.len() < MAX_CLIPS
                && self.session.assets.len() < MAX_ASSETS,
            "녹음할 공간이 부족합니다."
        );
        let stop = Arc::new(AtomicBool::new(false));
        let signal = stop.clone();
        let meter = Arc::new(Meter::default());
        let progress = meter.clone();
        let worker = thread::Builder::new()
            .name("sound-input".into())
            .spawn(move || Recorder::capture(signal, progress, budget, start))?;
        self.recorder = Some(Recorder {
            meter,
            layer,
            start,
            stop,
            worker: Some(worker),
        });
        Ok(())
    }

    pub(super) fn finish_recording(&mut self) -> Result<()> {
        let Some(mut recorder) = self.recorder.take() else {
            return Ok(());
        };
        recorder.stop();
        let worker = recorder.worker.take().context("녹음 작업이 없습니다.")?;
        // Startup may still be inside a system permission dialog. Never
        // wait indefinitely on the editor thread for a driver to return.
        let deadline = Instant::now() + Duration::from_secs(2);
        while !worker.is_finished() {
            ensure!(
                Instant::now() < deadline,
                "입력 장치 응답 시간이 초과되어 녹음을 취소했습니다."
            );
            thread::sleep(Duration::from_millis(2));
        }
        let take = worker
            .join()
            .map_err(|_| anyhow::anyhow!("입력 장치가 예기치 않게 종료되었습니다."))??;
        let file = take.wav()?;
        let bytes = file.metadata()?.len();
        self.edit(|m| {
            let name = format!("녹음 {}.wav", m.session.assets.len() + 1);
            let id = m.session.add_source(name, file, bytes)?;
            let mut clip = m.session.media_clip(id, recorder.start)?;
            clip.layer = recorder.layer;
            m.time = clip.end();
            m.range = None;
            m.session.lane = Some(clip.layer);
            m.session.selected = Some(m.session.doc.clips.len());
            m.session.doc.clips.push(clip);
            Ok(())
        })?;
        if recorder.meter.interrupted.load(Ordering::Acquire) {
            self.message =
                "입력 장치 오류로 중단됐습니다. 오류 발생 전까지의 녹음을 추가했습니다.".into();
        } else if recorder.meter.full.load(Ordering::Acquire) {
            self.message = "녹음 한도에 도달해 지금까지 녹음한 소리를 추가했습니다.".into();
        }
        self.reveal_selected();
        self.follow();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Inject a completed worker. No test invokes the device startup path.
    fn synthetic(result: Result<Take>, layer: u16, start: f64) -> Recorder {
        Recorder {
            meter: Arc::new(Meter::default()),
            layer,
            start,
            stop: Arc::new(AtomicBool::new(false)),
            worker: Some(thread::spawn(move || result)),
        }
    }

    fn impulse() -> Result<Take> {
        let mut take = Take::new(48_000, 1, 4800 * 9, 0.)?;
        let mut samples = vec![0i16; 4800];
        samples[4251] = -16384;
        assert!(take.append(&samples, 1));
        Ok(take)
    }

    #[test]
    fn meter_stops_at_the_last_complete_frame_and_commits_on_hide() -> Result<()> {
        let mut take = Take::new(1000, 2, 27, 0.)?;
        let mut m = Media::new(Tool::Sound, None)?;
        let meter = Arc::new(Meter::default());
        assert!(meter.push(&mut take, &[0f32, 0., 0., -0.75, 0., 0., 1., 1.], 2));
        assert_eq!(take.planes[0].len(), 3);
        let mut interrupted = Take::new(1000, 2, 27, 0.)?;
        let fault_meter = Meter::default();
        assert!(fault_meter.push(&mut interrupted, &[0f32, 0.25], 2));
        assert!(!fault_meter.push(&mut interrupted, &[0f32, f32::NAN], 2));
        assert_eq!(interrupted.planes, [vec![0.], vec![0.25]]);
        assert!(meter.full.load(Ordering::Acquire));
        let mut r = synthetic(Ok(impulse()?), 0, 0.);
        r.meter = meter;
        assert_eq!(r.level(), (0.003, 0.75));
        assert_eq!(r.level().1, 0.);
        m.recorder = Some(r);
        assert!(!m.can_undo());
        m.event(Event::Visible(false))?;
        assert!(m.recorder.is_none() && m.can_undo());
        assert_eq!(m.doc().clips.len(), 1);
        Ok(())
    }

    #[test]
    fn bounded_whole_frames() -> Result<()> {
        let mut take = Take::new(48_000, 3, 18, 0.)?;
        assert!(!take.append(&[0.5f32], 3));
        assert!(take.append(&[0.25f32, 0., 0., 0., -0.5, 0.], 3));
        assert!(!take.append(&[0f32, 0., 0.], 3));
        assert_eq!(take.planes, [vec![0.25, 0.], vec![0., -0.5]]);
        assert!(Take::new(48_000, 1, 8, 0.).is_err());
        assert!(Take::new(48_000, 1, 18, MAX_TIME).is_err());
        Ok(())
    }

    #[test]
    fn overlapping_take_is_one_edit_and_embeds_audio() -> Result<()> {
        let mut m = Media::new(Tool::Sound, None)?;
        m.recorder = Some(synthetic(Ok(impulse()?), 3, 1.));
        m.finish_recording()?;
        let original = m.doc().clone();
        m.recorder = Some(synthetic(Ok(impulse()?), 3, 1.05));
        m.session.selected = None;
        m.session.lane = Some(7);
        m.time = 9.;
        m.finish_recording()?;
        assert_eq!(m.session.selected, Some(1));
        assert_eq!(m.doc().clips[1].layer, 3);
        assert_eq!(m.doc().clips[1].start, 1.05);
        assert!((m.time - 1.15).abs() < EPS);
        m.undo(false);
        assert!(m.doc() == &original);
        assert_eq!(m.session.assets.len(), 1);
        m.undo(true);
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("take.ofaudio");
        project::write(&m.session, &path)?;
        let (saved, _) = project::open(Tool::Sound, &path)?;
        assert!(saved.doc == *m.doc());
        assert_eq!(saved.assets.len(), 2);
        let mut mixer = audio::Mixer::new(&saved);
        for start in [1., 1.05] {
            let pair = mixer.sample(start + 4251. / 48_000.);
            assert!(pair.iter().all(|v| (v + 0.5).abs() < 0.001));
        }
        Ok(())
    }

    #[test]
    fn empty_failed_cancelled_and_invalid_takes_leave_no_edit() -> Result<()> {
        let mut m = Media::new(Tool::Sound, None)?;
        let before = m.doc().clone();
        for recorder in [
            synthetic(Take::new(48_000, 1, 9, 0.), 0, 0.),
            synthetic(Err(anyhow::anyhow!("input error")), 0, 0.),
            synthetic(Ok(impulse()?), 0, MAX_TIME),
        ] {
            m.recorder = Some(recorder);
            assert!(m.finish_recording().is_err());
            assert!(m.recorder.is_none());
        }
        let recorder = synthetic(Ok(impulse()?), 0, 0.);
        let stop = recorder.stop.clone();
        m.recorder = Some(recorder);
        drop(m.recorder.take());
        assert!(stop.load(Ordering::Acquire));
        m.finish_recording()?;
        assert!(m.doc() == &before);
        assert!(m.session.assets.is_empty() && m.history.is_empty());
        Ok(())
    }
}
