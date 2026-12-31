//! A private, length-framed pipe per tab. The worker retains the exact B-rep,
//! feature history, constraints and links. Only display geometry crosses into
//! GPUI. Orbiting, panning, zooming and selecting never wait for a round trip.
use super::math::{P2, P3};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex, Weak,
        mpsc::{self, Sender, SyncSender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime},
};

const MAX_HEADER: usize = 16 << 20;
const MAX_MODEL: usize = 512 << 20;
const NO_INDEX: u32 = u32::MAX;
const POINT_BYTES: usize = 3 * 8;
const VERTEX_BYTES: usize = POINT_BYTES + 3 * 4;
const FACET_BYTES: usize = 4 * 4;
const EDGE_HEADER: usize = 2 * 4;

#[derive(Default, Deserialize)]
pub(super) struct Model {
    pub revision: u64,
    #[serde(default)]
    recomputed: usize,
    pub undo: bool,
    pub redo: bool,
    pub active: Option<u64>,
    pub features: Vec<Feature>,
    pub bodies: Vec<Body>,
    pub sketches: Vec<Sketch>,
    pub clouds: Vec<Cloud>,
    #[serde(default)]
    pub occurrences: Vec<Occurrence>,
    #[serde(default)]
    pub active_component: u64,
    #[serde(default)]
    pub studies: Vec<(u64, String, u32)>,
    #[serde(default)]
    pub joints: Vec<Joint>,
}

#[derive(Deserialize)]
pub(super) struct Occurrence {
    pub id: u64,
    pub name: String,
    pub grounded: bool,
    #[serde(default)]
    pub component: u64,
    #[serde(default)]
    pub parent: u64,
}

#[derive(Deserialize)]
pub(super) struct Joint {
    pub id: u64,
    pub name: String,
    pub kind: String,
    pub axes: Vec<(String, f64)>,
    #[serde(default)]
    pub limits: Vec<Option<[String; 2]>>,
}

#[derive(Deserialize)]
pub(super) struct Feature {
    pub id: u64,
    pub name: String,
    pub kind: String,
    pub suppressed: bool,
    pub inputs: Vec<(String, String, String)>,
    pub error: Option<String>,
    pub warning: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Sketch {
    pub feature: u64,
    pub visible: bool,
    pub profiles: usize,
    pub origin: P3,
    pub x: P3,
    pub y: P3,
    pub lines: Vec<(String, bool, bool)>,
    pub points: Vec<(String, P2)>,
    pub dof: usize,
    #[serde(skip)]
    pub paths: Vec<Vec<P3>>,
}

#[derive(Deserialize)]
pub(super) struct Cloud {
    pub name: String,
    pub count: usize,
    pub total: usize,
    #[serde(skip)]
    pub points: Vec<(P3, [u8; 3])>,
}

#[derive(Deserialize)]
pub(super) struct Body {
    pub name: String,
    pub feature: u64,
    pub visible: bool,
    pub mesh: bool,
    pub color: Option<[f32; 3]>,
    pub opacity: f32,
    pub faces: Vec<(u32, [u8; 3], f32)>,
    vertices: usize,
    triangles: usize,
    edges: usize,
    #[serde(skip)]
    pub points: Vec<Vertex>,
    #[serde(skip)]
    pub facets: Vec<Facet>,
    #[serde(skip)]
    pub outlines: Vec<Edge>,
    #[serde(skip)]
    pub bounds: Option<[P3; 2]>,
}

#[cfg_attr(test, derive(Debug, PartialEq))]
pub(super) struct Vertex {
    pub at: P3,
    pub normal: [f32; 3],
}

#[cfg_attr(test, derive(Debug, PartialEq))]
pub(super) struct Facet {
    pub vertices: [u32; 3],
    pub face: u32,
}

#[cfg_attr(test, derive(Debug, PartialEq))]
pub(super) struct Edge {
    pub index: Option<u32>,
    pub path: Vec<P3>,
}

impl Body {
    fn read_drawing(&mut self, data: &mut Cursor<'_>) -> Result<()> {
        self.points = data.read_many(self.vertices, VERTEX_BYTES, |data| {
            let at = data.point()?;
            let normal = [data.float()?, data.float()?, data.float()?];
            ensure!(normal.iter().all(|n| n.is_finite()), "잘못된 면 방향");
            Ok(Vertex { at, normal })
        })?;
        self.facets = data.read_many(self.triangles, FACET_BYTES, |data| {
            let vertices = [data.word()?, data.word()?, data.word()?];
            ensure!(
                vertices.iter().all(|&i| (i as usize) < self.vertices),
                "잘못된 면 정보"
            );
            Ok(Facet {
                vertices,
                face: data.word()?,
            })
        })?;
        self.outlines = data.read_many(self.edges, EDGE_HEADER, |data| {
            let id = data.word()?;
            Ok(Edge {
                index: (id != NO_INDEX).then_some(id),
                path: data.line()?,
            })
        })?;
        self.bounds = super::math::bounds(
            self.points
                .iter()
                .map(|v| v.at)
                .chain(self.outlines.iter().flat_map(|e| e.path.iter().copied())),
        );

        Ok(())
    }
}

impl Model {
    pub fn body(&self, name: &str) -> Option<&Body> {
        self.bodies.iter().find(|b| b.name == name)
    }

    pub fn feature(&self, id: u64) -> Option<&Feature> {
        self.features.iter().find(|f| f.id == id)
    }

    pub fn sketch(&self, id: u64) -> Option<&Sketch> {
        self.sketches.iter().find(|s| s.feature == id)
    }

    pub fn active_sketch(&self) -> Option<&Sketch> {
        self.active.and_then(|id| self.sketch(id))
    }

    fn decode(frame: Frame) -> Result<Self> {
        let mut model: Self = serde_json::from_value(frame.head)?;
        let mut data = Cursor(&frame.bytes);
        // Locate each body's byte range before decoding it. Point clouds and
        // sketches follow all bodies and continue using the original cursor.
        if frame.bytes.len() >= 1 << 20
            && model.bodies.len() >= 4
            && rayon::current_num_threads() > 1
        {
            use rayon::prelude::*;
            let mut drawings = Vec::new();
            drawings.try_reserve_exact(model.bodies.len())?;
            for body in &model.bodies {
                drawings.push(data.split_body(body)?);
            }
            model.bodies.par_iter_mut().zip(drawings).try_for_each(
                |(body, mut drawing)| -> Result<()> {
                    body.read_drawing(&mut drawing)?;
                    ensure!(
                        drawing.0.is_empty(),
                        "3D 표시 데이터 길이가 일치하지 않습니다."
                    );
                    Ok(())
                },
            )?;
        } else {
            for body in &mut model.bodies {
                body.read_drawing(&mut data)?;
            }
        }
        for sketch in &mut model.sketches {
            sketch.paths = data.read_many(sketch.lines.len(), 4, |d| d.line())?;
        }
        for cloud in &mut model.clouds {
            cloud.points = data.read_many(cloud.count, 27, |d| Ok((d.point()?, d.take()?)))?;
        }
        ensure!(
            data.0.is_empty(),
            "3D 표시 데이터 길이가 일치하지 않습니다."
        );
        Ok(model)
    }
}

struct Cursor<'a>(&'a [u8]);

impl Cursor<'_> {
    fn skip(&mut self, count: usize, stride: usize) -> Result<()> {
        ensure!(count <= self.0.len() / stride, "잘린 3D 표시 데이터");
        self.0 = &self.0[count * stride..];
        Ok(())
    }

    fn split_body(&mut self, body: &Body) -> Result<Self> {
        let start = self.0;
        self.skip(body.vertices, VERTEX_BYTES)?;
        self.skip(body.triangles, FACET_BYTES)?;
        ensure!(
            body.edges <= self.0.len() / EDGE_HEADER,
            "잘린 3D 표시 데이터"
        );
        for _ in 0..body.edges {
            self.word()?; // Edge ID
            let points = self.word()? as usize;
            self.skip(points, POINT_BYTES)?;
        }
        Ok(Self(&start[..start.len() - self.0.len()]))
    }

    fn read_many<T>(
        &mut self,
        n: usize,
        stride: usize,
        read: impl Fn(&mut Self) -> Result<T>,
    ) -> Result<Vec<T>> {
        ensure!(n <= self.0.len() / stride, "잘린 3D 표시 데이터");
        let mut out = Vec::new();
        out.try_reserve_exact(n)?;
        for _ in 0..n {
            out.push(read(self)?);
        }
        Ok(out)
    }

    fn take<const N: usize>(&mut self) -> Result<[u8; N]> {
        let (head, rest) = self
            .0
            .split_first_chunk::<N>()
            .context("잘린 3D 표시 데이터")?;
        self.0 = rest;
        Ok(*head)
    }

    fn word(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.take()?))
    }
    fn float(&mut self) -> Result<f32> {
        Ok(f32::from_le_bytes(self.take()?))
    }
    fn point(&mut self) -> Result<P3> {
        let p = [
            f64::from_le_bytes(self.take()?),
            f64::from_le_bytes(self.take()?),
            f64::from_le_bytes(self.take()?),
        ];
        ensure!(p.iter().all(|v| v.is_finite()), "잘못된 점 좌표");
        Ok(p)
    }
    fn line(&mut self) -> Result<Vec<P3>> {
        let n = self.word()? as usize;
        self.read_many(n, POINT_BYTES, |data| data.point())
    }
}

struct Frame {
    head: Value,
    bytes: Vec<u8>,
}

impl Frame {
    fn read(mut pipe: impl Read) -> Result<Self> {
        let mut length = [0; 4];
        pipe.read_exact(&mut length)?;
        let n = u32::from_le_bytes(length) as usize;
        ensure!((1..=MAX_HEADER).contains(&n), "잘못된 3D 응답 길이");
        let mut header = vec![0; n];
        pipe.read_exact(&mut header)?;
        let head: Value = serde_json::from_slice(&header)?;
        ensure!(head["v"] == 1, "3D 모듈 버전이 일치하지 않습니다.");
        let size = head["bytes"]
            .as_u64()
            .context("3D 응답에 데이터 길이가 없습니다.")?;
        if head["progress"] == true {
            ensure!(size == 0 || size == 512 * 384 * 4, "3D 미리보기 크기 오류");
        }
        ensure!(size <= MAX_MODEL as u64, "표시할 3D 형상이 너무 큽니다.");
        let mut bytes = Vec::new();
        bytes.try_reserve_exact(size as usize)?;
        bytes.resize(size as usize, 0);
        pipe.read_exact(&mut bytes)?;
        Ok(Self { head, bytes })
    }

    fn checked(self) -> Result<Self> {
        if let Some(error) = self.head["error"].as_str() {
            bail!("3D 설계 · {error}");
        }
        Ok(self)
    }
}

type Call = (Vec<u8>, SyncSender<Result<Frame>>);
// A None notification only polls the tab's liveness. Pixels in an update
// are for display while evaluating and never enter Model::decode or history.
pub(super) enum Update {
    FinishingCache,
    Loading {
        features: [usize; 2],
        work: Option<[usize; 2]>,
        rgba: Vec<u8>,
    },
}
pub(super) type Report<'a> = dyn FnMut(Option<Update>) -> bool + 'a;
struct Worker {
    child: Child,
    tx: Option<Sender<Call>>,
    reader: Option<JoinHandle<()>>,
}

// A fresh installation can take seconds to answer even an empty request.
// During that first request a 3D tab can take ownership of this process,
// including its I/O queue. Once the reply arrives an unused worker exits.
// No document, credentials or user command ever enter this slot.
#[derive(Default)]
struct FirstLaunch(Mutex<Option<(PathBuf, Worker)>>);

static HOME: FirstLaunch = FirstLaunch(Mutex::new(None));

impl FirstLaunch {
    fn begin(&self, path: &Path) -> Result<mpsc::Receiver<Result<Frame>>> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let worker = Worker::start(path)?;
        let reply = worker.submit(&json!({"op":"state"}))?;
        *slot = Some((path.to_owned(), worker));
        Ok(reply)
    }

    fn take(&self, path: &Path) -> Option<Worker> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take_if(|(bin, _)| bin == path)
            .map(|(_, worker)| worker)
    }
}

pub(crate) fn prepare_home() {
    // Only the initial home screen calls this, after GPUI has drawn it.
    // Starting or reaping a child must never block the window thread.
    let _ = thread::Builder::new()
        .name("folio-solid-ready".into())
        .spawn(|| {
            let path = crate::tools::solid_helper();
            let start = Instant::now();
            if let Ok(receiver) = HOME.begin(&path) {
                let ready = receiver.recv_timeout(Duration::from_secs(30));
                let unused = HOME.take(&path);
                // A tab now owns this queue. Dropping the first receiver
                // before its reply would terminate the tab's I/O thread.
                if unused.is_none() && matches!(ready, Err(mpsc::RecvTimeoutError::Timeout)) {
                    let _ = receiver.recv();
                }
                if std::env::var_os("FOLIO_PROFILE").is_some() {
                    eprintln!(
                        "Folio 3D initial check in {:?}, ready {}, claimed {}.",
                        start.elapsed(),
                        matches!(ready, Ok(Ok(_))),
                        unused.is_none()
                    );
                }
                drop(unused);
            }
        });
}

// Evaluations and imports are disposable. Keep them out of the user's design
// folder, Folio's recovery area and any standalone SolidCraft installation.
fn import_cache() -> Option<PathBuf> {
    let dir = |key| {
        std::env::var_os(key)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    #[cfg(windows)]
    let base = dir("LOCALAPPDATA")?.join("com.estimate.editor/Cache");
    #[cfg(target_os = "macos")]
    let base = dir("HOME")?.join("Library/Caches/com.estimate.editor");
    #[cfg(not(any(windows, target_os = "macos")))]
    let base = dir("XDG_CACHE_HOME")
        .or_else(|| dir("HOME").map(|home| home.join(".cache")))?
        .join("com.estimate.editor");
    Some(base.join("solid"))
}

impl Worker {
    fn start(path: &Path) -> Result<Self> {
        let mut command = Command::new(path);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        for (name, _) in std::env::vars_os() {
            if name
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("SOLIDCRAFT_")
            {
                command.env_remove(name);
            }
        }
        if let Some(dir) = import_cache() {
            command.env("SOLIDCRAFT_IMPORT_CACHE_DIR", dir);
        }
        command
            .arg("--worker-v1")
            .env("RUST_MIN_STACK", "8388608")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut worker = Self {
            child: command
                .spawn()
                .context("3D 설계 엔진을 시작할 수 없습니다.")?,
            tx: None,
            reader: None,
        };
        let input = worker.child.stdin.take().context("3D 입력 연결 실패")?;
        let output = worker.child.stdout.take().context("3D 출력 연결 실패")?;
        let (tx, rx) = mpsc::channel::<Call>();
        worker.tx = Some(tx);
        worker.reader = Some(thread::Builder::new().name("folio-solid-io".into()).spawn(
            move || {
                let mut writer = input;
                let mut reader = BufReader::with_capacity(65536, output);
                while let Ok((bytes, reply)) = rx.recv() {
                    let result = Self::exchange(&mut writer, &mut reader, &bytes, &reply);
                    let stop = result.is_err();
                    if reply.send(result).is_err() || stop {
                        break;
                    }
                }
            },
        )?);
        Ok(worker)
    }

    fn exchange(
        input: &mut ChildStdin,
        output: &mut BufReader<ChildStdout>,
        bytes: &[u8],
        reply: &SyncSender<Result<Frame>>,
    ) -> Result<Frame> {
        input.write_all(&(bytes.len() as u32).to_le_bytes())?;
        input.write_all(bytes)?;
        input.flush()?;
        loop {
            let frame = Frame::read(&mut *output)?;
            if frame.head["progress"] != true {
                return Ok(frame);
            }
            if let Err(mpsc::TrySendError::Disconnected(_)) = reply.try_send(Ok(frame)) {
                bail!("3D 설계 열기 취소");
            }
        }
    }

    fn call(&self, q: &Value) -> Result<Frame> {
        self.call_watching(q, None)
    }

    fn submit(&self, q: &Value) -> Result<mpsc::Receiver<Result<Frame>>> {
        let bytes = serde_json::to_vec(q)?;
        ensure!(bytes.len() <= MAX_HEADER, "3D 요청이 너무 큽니다.");
        let (tx, rx) = mpsc::sync_channel(2);
        self.tx
            .as_ref()
            .context("3D 연결 종료")?
            .send((bytes, tx))
            .map_err(|_| anyhow::anyhow!("3D 연결 종료"))?;
        Ok(rx)
    }

    fn call_watching(&self, q: &Value, mut report: Option<&mut Report<'_>>) -> Result<Frame> {
        let rx = self.submit(q)?;
        let timeout = Duration::from_secs(180);
        let Some(notify) = report.as_mut() else {
            return rx.recv_timeout(timeout).context("3D 설계 응답 시간 초과")?;
        };
        let mut changed = Instant::now();
        let mut last = None;
        loop {
            let update = match rx.recv_timeout(Duration::from_millis(120)) {
                Ok(Ok(frame)) if frame.head["progress"] == true => {
                    let features = serde_json::from_value(frame.head["features"].clone())?;
                    let work = serde_json::from_value(frame.head["work"].clone())?;
                    if last != Some((features, work)) {
                        last = Some((features, work));
                        changed = Instant::now();
                    }
                    Some(Update::Loading {
                        features,
                        work,
                        rgba: frame.bytes,
                    })
                }
                Ok(frame) => return frame,
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(e) => return Err(e).context("3D 연결 종료"),
            };
            ensure!(notify(update), "3D 설계 열기 취소");
            ensure!(changed.elapsed() < timeout, "3D 설계 응답 시간 초과");
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.tx.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

// A worker can still be writing an optional cache after a large design
// has opened. Allow one such worker to finish off the UI thread. The
// reservation dies with the thread, including on startup or pipe failure.
#[derive(Default)]
struct Closing {
    path: PathBuf,
    // Only the worker may offer an unedited, self-contained design.
    executable: Option<PathBuf>,
    worker: Mutex<Option<Worker>>,
}

impl Closing {
    const POLL: Duration = Duration::from_millis(120);

    fn finish(&self) {
        self.finish_with(thread::sleep);
    }

    fn finish_with(&self, mut pause: impl FnMut(Duration)) {
        let deadline = Instant::now() + Duration::from_secs(45);
        let poll = self.executable.is_some();
        let query = json!({"op":"finish-cache", "poll":poll});
        // A small or quickly written cache can be complete before GPUI
        // mounts the next tab. Give the same unedited file one poll interval
        // to claim its process even in that case. Only the closing thread
        // waits, without holding either lock.
        if poll {
            pause(Self::POLL);
        }
        while Instant::now() < deadline {
            // Never hold the slot or the worker lock across pipe I/O. If
            // a new tab took ownership, this thread simply exits.
            let reply = self
                .worker
                .lock()
                .ok()
                .and_then(|w| w.as_ref()?.submit(&query).ok());
            let Some(reply) = reply else { break };
            match reply.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Ok(frame)) if poll && frame.head["pending"] == true => {
                    pause(Self::POLL);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Stop offering a stuck worker. If a tab already claimed
                    // its queue, keep the outstanding receiver alive until
                    // the reply arrives or the tab disconnects the pipe.
                    if self
                        .worker
                        .lock()
                        .ok()
                        .and_then(|mut slot| slot.take())
                        .is_none()
                    {
                        let _ = reply.recv();
                    }
                    break;
                }
                _ => break,
            }
        }
    }
}

struct ClosingCache(Mutex<Weak<Closing>>);
static CLOSING: ClosingCache = ClosingCache(Mutex::new(Weak::new()));

impl ClosingCache {
    fn reserve(&self, closing: Closing) -> Option<Arc<Closing>> {
        let mut slot = self.0.lock().ok()?;
        if slot.strong_count() != 0 {
            return None;
        }
        let job = Arc::new(closing);
        *slot = Arc::downgrade(&job);
        Some(job)
    }

    fn claim(&self, path: &Path, executable: &Path) -> Option<Worker> {
        let mut slot = self.0.lock().ok()?;
        let job = slot.upgrade()?;
        if job.path != path || job.executable.as_deref() != Some(executable) {
            return None;
        }
        let mut owner = job.worker.lock().ok()?;
        if owner.as_mut()?.child.try_wait().ok()?.is_some() {
            return None;
        }
        *slot = Weak::new();
        owner.take()
    }

    fn wait(&self, path: &Path, report: &mut Report<'_>) -> Result<()> {
        let mut status = Some(Update::FinishingCache);
        while self
            .0
            .lock()
            .ok()
            .and_then(|slot| slot.upgrade())
            .as_deref()
            .is_some_and(|job| job.path == path)
        {
            ensure!(report(status.take()), "3D 설계 열기 취소");
            thread::sleep(Duration::from_millis(60));
        }
        Ok(())
    }
}

struct Source {
    path: PathBuf,
    size: u64,
    modified: Option<SystemTime>,
}
impl Source {
    fn read(path: &Path) -> Result<Self> {
        let meta = path.metadata()?;
        Ok(Self {
            path: path.to_owned(),
            size: meta.len(),
            modified: meta.modified().ok(),
        })
    }

    fn unchanged(&self) -> bool {
        Self::read(&self.path)
            .is_ok_and(|other| self.size == other.size && self.modified == other.modified)
    }
}

// Replay only acknowledged modeling operations after a worker failure. Never
// replay writes or exports. Host autosave is independent and survives exit.
pub(super) struct Kernel {
    executable: PathBuf,
    worker: Option<Worker>,
    cache_write: Option<PathBuf>,
    reusable: bool,
    startup: Option<JoinHandle<Result<Worker>>>,
    journal: Vec<Value>,
    sources: Vec<Source>,
}

impl Drop for Kernel {
    fn drop(&mut self) {
        let Some(job) = self.close_for_cache() else {
            return;
        };
        let _ = thread::Builder::new()
            .name("folio-solid-cache".into())
            .spawn(move || job.finish());
    }
}

impl Kernel {
    fn close_for_cache(&mut self) -> Option<Arc<Closing>> {
        let path = self.cache_write.take()?;
        let worker = self.worker.take()?;
        CLOSING.reserve(Closing {
            path,
            executable: self.reusable.then(|| self.executable.clone()),
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn start(path: Option<&Path>) -> Result<(Self, Model)> {
        Self::start_reporting(path, false, None)
    }

    pub(super) fn start_reporting(
        path: Option<&Path>,
        partial: bool,
        report: Option<&mut Report<'_>>,
    ) -> Result<(Self, Model)> {
        let executable = crate::tools::solid_helper();
        #[cfg(test)]
        let executable = std::env::var_os("FOLIO_TEST_SOLID")
            .map(PathBuf::from)
            .unwrap_or(executable);
        Self::start_with(executable, path, partial, report)
    }

    fn start_with(
        executable: PathBuf,
        path: Option<&Path>,
        partial: bool,
        report: Option<&mut Report<'_>>,
    ) -> Result<(Self, Model)> {
        ensure!(
            executable.is_file(),
            "3D 설계 엔진을 찾을 수 없습니다. Folio 설치 파일을 확인하세요."
        );
        // A blank GPUI grid can paint while the OS validates the worker.
        let worker = path.and_then(|p| CLOSING.claim(p, &executable));
        let claimed = worker.is_some();
        let startup = if worker.is_none() {
            let bin = executable.clone();
            Some(
                thread::Builder::new()
                    .name("folio-solid-start".into())
                    .spawn(move || HOME.take(&bin).map_or_else(|| Worker::start(&bin), Ok))?,
            )
        } else {
            None
        };
        let mut kernel = Self {
            executable,
            worker,
            cache_write: None,
            reusable: false,
            startup,
            journal: Vec::new(),
            sources: Vec::new(),
        };
        let Some(path) = path else {
            return Ok((kernel, Model::default()));
        };
        let mut report = report;
        if kernel.worker.is_none() {
            match &mut report {
                Some(f) => CLOSING.wait(path, *f)?,
                None => CLOSING.wait(path, &mut |_| true)?,
            }
        }
        let source = Source::read(path)?;
        // The same request works with a new process. A reclaimed worker
        // verifies the exact source bytes before returning its existing model.
        let request =
            json!({"op":"open","path":path.to_str().context("파일 경로를 읽을 수 없습니다.")?});
        let mut opening = request.clone();
        opening["reuse_pending"] = json!(true);
        opening["display_cache"] = json!(true);
        if report.is_some() {
            opening["progress"] = json!(true);
            opening["partial"] = json!(partial);
        }
        let frame = kernel
            .connect()?
            .call_watching(&opening, report)?
            .checked()?;
        let reusable = frame.head["reusable"] == true;
        if std::env::var_os("FOLIO_PROFILE").is_some() {
            eprintln!(
                "Folio 3D open claimed {claimed}, reusable {reusable}, recomputed {}, display hits {}.",
                frame.head["recomputed"],
                frame.head["display_hits"].as_u64().unwrap_or_default()
            );
        }
        let model = Model::decode(frame)?;
        // Replay after a crash always performs an ordinary open.
        kernel.journal.push(request);
        kernel.sources.push(source);
        kernel.reusable = reusable;
        if model.recomputed > 0 || reusable {
            kernel.cache_write = Some(path.to_owned());
        }
        Ok((kernel, model))
    }

    fn connect(&mut self) -> Result<&Worker> {
        if self.worker.is_none() {
            let worker = if let Some(job) = self.startup.take() {
                job.join()
                    .map_err(|_| anyhow::anyhow!("3D 작업을 시작하지 못했습니다."))??
            } else {
                ensure!(
                    self.sources.iter().all(Source::unchanged),
                    "원본 파일이 변경되어 자동 복원을 멈췄습니다. 최근 복구본을 여세요."
                );
                let worker = Worker::start(&self.executable)?;
                for item in &self.journal {
                    worker
                        .call(item)?
                        .checked()
                        .context("3D 편집 기록 복원 실패")?;
                }
                worker
            };
            self.worker = Some(worker);
        }
        self.worker.as_ref().context("3D 연결 종료")
    }

    fn request(&mut self, q: &Value) -> Result<Frame> {
        self.reusable = false;
        match self.connect()?.call(q) {
            Ok(reply) => reply.checked(),
            Err(e) => {
                self.worker.take();
                Err(e.context(
                    "3D 엔진이 응답하지 않았습니다. 다시 시도하면 편집 기록을 복원합니다.",
                ))
            }
        }
    }

    fn modify(&mut self, q: Value) -> Result<Model> {
        let frame = self.request(&q)?;
        match Model::decode(frame) {
            Ok(model) => {
                self.journal.push(q);
                Ok(model)
            }
            Err(error) => {
                self.worker.take();
                Err(error)
            }
        }
    }

    pub fn preview(&mut self, command: &str, params: Value) -> Result<Model> {
        let frame = self.request(&json!({"op":"preview","command":command,"params":params}))?;
        Model::decode(frame)
    }

    pub fn edit(&mut self, command: &str, params: Value) -> Result<Model> {
        self.modify(json!({"op":"edit","command":command,"params":params}))
    }

    pub fn read_file(&mut self, op: &str, path: &Path) -> Result<Model> {
        let source = Source::read(path)?;
        let model = self.modify(
            json!({"op":op,"path":path.to_str().context("파일 경로를 읽을 수 없습니다.")?}),
        )?;
        self.sources.push(source);
        Ok(model)
    }

    pub fn query(&mut self, command: &str, params: Value) -> Result<Value> {
        Ok(self
            .request(&json!({"op":"query","command":command,"params":params}))?
            .head["result"]
            .take())
    }

    pub fn save(&mut self, path: &Path, target: super::ProjectWrite<'_>) -> Result<()> {
        use super::ProjectWrite;
        let (dest, recovery) = match target {
            ProjectWrite::Save(dest) => (dest, false),
            ProjectWrite::Recovery(dest) => (dest, true),
        };
        let filename = dest
            .file_name()
            .and_then(|s| s.to_str())
            .context("파일 이름을 읽을 수 없습니다.")?;
        self.write(
            path,
            json!({"op":"save","filename":filename,"recovery":recovery}),
        )
    }

    pub fn export(&mut self, path: &Path) -> Result<()> {
        self.write(path, json!({"op":"export"}))
    }

    fn write(&mut self, path: &Path, mut request: Value) -> Result<()> {
        request["path"] = json!(path.to_str().context("저장 경로를 읽을 수 없습니다.")?);
        self.request(&request)?;
        ensure!(path.metadata()?.len() > 0, "3D 파일이 비어 있습니다.");
        Ok(())
    }

    #[cfg(test)]
    pub fn disconnect(&mut self) {
        self.worker.take();
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Camera, Selection, Size, Style, Surface, X, Y};
    use super::*;

    #[test]
    fn closing_cache_is_bounded_cancellable_and_only_blocks_the_same_file() {
        let pending = ClosingCache(Mutex::new(Weak::new()));
        let project = Path::new("조립품.sc");
        let other = Path::new("판형.sc");
        let reserve = |p: &Path| {
            pending.reserve(Closing {
                path: p.to_owned(),
                ..Default::default()
            })
        };
        let held = reserve(project).unwrap();
        assert!(reserve(other).is_none());
        held.finish_with(|_| panic!("no handoff for a non-reusable worker"));
        pending.wait(other, &mut |_| panic!("unrelated")).unwrap();
        assert!(
            pending
                .wait(project, &mut |update| {
                    assert!(matches!(update, Some(Update::FinishingCache)));
                    false
                })
                .is_err()
        );
        let mut key = Some(held);
        pending
            .wait(project, &mut |_| {
                key.take();
                true
            })
            .unwrap();
        assert!(key.is_none());
        assert!(reserve(other).is_some());
    }

    fn triangle(z: f64, face: u32) -> Vec<u8> {
        let mut bytes = vec![];
        for [x, y] in [[-30f64, -20.], [30., -20.], [0., 30.]] {
            for v in [x, y, z] {
                bytes.extend(v.to_le_bytes());
            }
            for v in [0f32, 0., 1.] {
                bytes.extend(v.to_le_bytes());
            }
        }
        for v in [0u32, 1, 2, face] {
            bytes.extend(v.to_le_bytes());
        }
        bytes
    }

    fn frame() -> Frame {
        let body = |name: &str, color: [f32; 3], opacity: f32| {
            json!({
                "name":name,"feature":1,"visible":true,"mesh":false,"color":color,
                "faces":[],"opacity":opacity,"vertices":3,"triangles":1,"edges":0
            })
        };
        Frame {
            head: json!({"revision":1,"undo":true,"redo":false,"active":null,
                "features":[],"sketches":[],"clouds":[],
                "bodies":[body("표면",[0.,0.,1.],0.35),body("아래",[1.,0.,0.],1.)]}),
            bytes: [triangle(10., 7), triangle(0., 3)].concat(),
        }
    }

    #[test]
    fn missing_engine_and_wrong_protocol_are_errors() -> Result<()> {
        for n in [0, MAX_HEADER as u32 + 1, u32::MAX] {
            assert!(Frame::read(&n.to_le_bytes()[..]).is_err());
        }
        let empty = tempfile::tempdir()?;
        assert!(Kernel::start_with(empty.path().join("folio-solid"), None, false, None).is_err());
        for (header, missing) in [
            (json!({"v":0,"bytes":0}), 0),
            (json!({"v":1,"bytes":MAX_MODEL+1}), 0),
            (json!({"v":1,"bytes":0}), 5),
            (json!({"v":1,"bytes":1024}), 0),
        ] {
            let data = serde_json::to_vec(&header)?;
            let mut packet = (data.len() as u32 + missing).to_le_bytes().to_vec();
            packet.extend(data);
            assert!(Frame::read(&packet[..]).is_err());
        }
        Ok(())
    }

    #[test]
    fn partial_images_have_a_fixed_length_and_leave_the_final_reply_intact() -> Result<()> {
        fn packet(head: Value, payload: &[u8]) -> Vec<u8> {
            let header = head.to_string().into_bytes();
            let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
            bytes.extend(header);
            bytes.extend(payload);
            bytes
        }
        let update = |size: usize| json!({"v":1,"progress":true,"features":[42,1752],"work":null,"bytes":size});
        assert!(Frame::read(&packet(update(4), &[0; 4])[..]).is_err());
        let pixels = vec![123; 512 * 384 * 4];
        let mut stream = packet(update(0), &[]);
        stream.extend(packet(update(pixels.len()), &pixels));
        stream.extend(packet(json!({"v":1,"revision":4,"bytes":3}), b"end"));
        let mut stream = &stream[..];
        assert!(Frame::read(&mut stream)?.bytes.is_empty());
        assert_eq!(Frame::read(&mut stream)?.bytes, pixels);
        let last = Frame::read(&mut stream)?;
        assert_eq!(last.head["revision"], 4);
        assert_eq!(last.bytes, b"end");
        assert!(stream.is_empty());
        Ok(())
    }

    #[test]
    #[ignore = "requires the built folio-solid worker"]
    fn solid_native_immediate_reopen_reuses_the_completed_model() -> Result<()> {
        // The closing worker and its replacement must use the same empty
        // profile. Keep the test runner's environment and user cache intact.
        const INPUT: &str = "FOLIO_TEST_REOPEN_INPUT";
        let Some(path) = std::env::var_os(INPUT).map(PathBuf::from) else {
            let profile = tempfile::tempdir()?;
            let path = profile.path().join("이름 없는 설계.sc");
            // A long timeline schedules the write in the background.
            let features: Vec<_> = (1..=1024)
                .map(|id| {
                    json!({
                        "id":id, "name":format!("Box{id}"), "suppressed":id > 300,
                        "type":"box", "operation":"new_body", "corner":[id*15,0,0],
                        "length":"10", "width":"20", "height":"30"
                    })
                })
                .collect();
            let source = serde_json::to_vec(&json!({
                "format":"solidcraft/101", "name":"Boxes", "units":"mm",
                "params":[], "features":features, "next_id":1025, "next_component_color_index":0
            }))?;
            std::fs::write(&path, &source)?;
            let status = Command::new(std::env::current_exe()?)
                .args([
                    "--ignored",
                    "solid_native_immediate_reopen_reuses_the_completed_model",
                ])
                .env("HOME", profile.path())
                .env("XDG_CACHE_HOME", profile.path())
                .env("LOCALAPPDATA", profile.path())
                .env(INPUT, &path)
                .status()?;
            assert!(status.success());
            assert_eq!(std::fs::read(path)?, source);
            return Ok(());
        };
        let open = || Kernel::start_reporting(Some(&path), true, Some(&mut |_| true));
        let (mut tab, first) = open()?;
        assert!(first.recomputed > 0);
        assert_eq!(first.bodies.len(), 300);
        assert!(tab.reusable);
        let pid = tab.worker.as_ref().unwrap().child.id();
        let executable = tab.executable.clone();
        // Finish the write first. The next tab must be able to reclaim a
        // completed model without depending on a slow disk or thread timing.
        tab.worker
            .as_ref()
            .unwrap()
            .call(&json!({"op":"finish-cache"}))?
            .checked()?;
        let pending = tab.close_for_cache().context("no pending cache")?;
        drop(tab);
        assert!(
            CLOSING
                .claim(&path.with_extension("other"), &executable)
                .is_none()
        );
        assert!(
            CLOSING
                .claim(&path, &executable.with_extension("other"))
                .is_none()
        );
        let mut next = None;
        pending.finish_with(|duration| {
            assert_eq!(duration, Closing::POLL);
            assert!(next.is_none());
            next = Some(open());
        });
        let (resumed, held) = next.context("missed the handoff interval")??;
        assert_eq!(resumed.worker.as_ref().unwrap().child.id(), pid);
        assert_eq!(held.recomputed, 0);
        assert_eq!(held.bodies.len(), first.bodies.len());
        assert!(resumed.reusable);
        assert!(CLOSING.claim(&path, &executable).is_none());
        drop(resumed);
        let (mut reopened, again) = open()?;
        assert_eq!(again.recomputed, 0);
        assert_eq!(again.features.len(), first.features.len());
        assert_eq!(again.bodies.len(), first.bodies.len());
        for (a, b) in first.bodies.iter().zip(&again.bodies) {
            assert_eq!(
                (&a.name, a.feature, a.visible),
                (&b.name, b.feature, b.visible)
            );
            assert_eq!(a.points, b.points);
            assert_eq!(a.facets, b.facets);
            assert_eq!(a.outlines, b.outlines);
        }
        reopened.request(&json!({"op":"state"}))?;
        assert!(!reopened.reusable);
        drop(reopened);
        CLOSING.wait(&path, &mut |_| true)?;
        Ok(())
    }

    #[test]
    #[ignore = "requires the built folio-solid worker"]
    fn solid_native_first_launch_only_hands_off_one_empty_process() -> Result<()> {
        let path = std::env::var_os("FOLIO_TEST_SOLID")
            .map(PathBuf::from)
            .unwrap_or_else(crate::tools::solid_helper);
        let slot = FirstLaunch::default();
        let pending = slot.begin(&path)?;
        assert!(slot.take(Path::new("other")).is_none());
        let worker = slot.take(&path).context("missing first worker")?;
        assert!(slot.take(&path).is_none());
        let next = worker.call(&json!({"op":"state"}))?.checked()?;
        let first = pending.recv_timeout(Duration::from_secs(5))??.checked()?;
        assert_eq!(first.head["revision"], next.head["revision"]);
        assert!(Model::decode(next)?.bodies.is_empty());
        drop(worker);

        // A completed, unused launch can be reaped without a 3D tab.
        let first = slot.begin(&path)?.recv_timeout(Duration::from_secs(30))??;
        assert!(Model::decode(first.checked()?)?.bodies.is_empty());
        drop(slot.take(&path).context("unused worker did not exit")?);
        assert!(slot.take(&path).is_none());
        Ok(())
    }

    #[test]
    #[ignore = "requires the built folio-solid worker"]
    fn solid_native_worker_exits_when_the_host_pipes_close() -> Result<()> {
        let (mut kernel, _) = Kernel::start(None)?;
        kernel.request(&json!({"op":"state"}))?;
        let mut worker = kernel.worker.take().context("worker did not start")?;
        // Close the actual host's IO thread, including its Windows pipe
        // handles. Keep the process handle to prove EOF alone is enough.
        worker.tx.take();
        let start = std::time::Instant::now();
        loop {
            if let Some(status) = worker.child.try_wait()? {
                assert!(status.success(), "3D worker exited with {status}");
                return Ok(());
            }
            ensure!(
                start.elapsed() < Duration::from_secs(10),
                "3D worker ignored pipe close"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn validates_lengths_and_triangle_references() {
        let mut truncated = frame();
        truncated.bytes.pop();
        assert!(Model::decode(truncated).is_err());
        let mut bad = frame();
        bad.bytes[108] = 3;
        assert!(Model::decode(bad).is_err());
        let mut huge = frame();
        huge.head["bodies"][0]["vertices"] = json!(usize::MAX);
        assert!(Model::decode(huge).is_err());
        let mut nan = frame();
        nan.bytes[..8].copy_from_slice(&f64::NAN.to_le_bytes());
        assert!(Model::decode(nan).is_err());
        assert!(Frame::read(u32::MAX.to_le_bytes().as_slice()).is_err());
    }

    #[test]
    fn parallel_drawing_preserves_body_order_and_following_data() -> Result<()> {
        fn packet() -> Frame {
            let mut frame = frame();
            let mut parts = Vec::new();
            frame.bytes.clear();
            for id in 0..4u32 {
                let mut part = frame.head["bodies"][0].clone();
                part["edges"] = json!(1);
                parts.push(part);
                frame.bytes.extend(triangle(id.into(), id));
                let count = 11000 + id;
                frame.bytes.extend(id.to_le_bytes());
                frame.bytes.extend(count.to_le_bytes());
                for point in 0..count {
                    for v in [id as f64, point as f64, -1.] {
                        frame.bytes.extend(v.to_le_bytes());
                    }
                }
            }
            frame.head["bodies"] = json!(parts);
            frame.head["clouds"] = json!([{"name":"sample", "count":1,"total":1}]);
            for v in [7f64, 8., 9.] {
                frame.bytes.extend(v.to_le_bytes());
            }
            frame.bytes.extend([1, 2, 3]);
            assert!(frame.bytes.len() >= 1 << 20);
            frame
        }
        let run = |threads, input| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap()
                .install(|| Model::decode(input))
        };
        let single = run(1, packet())?;
        let parallel = run(3, packet())?;
        assert_eq!(parallel.clouds[0].points, vec![([7., 8., 9.], [1, 2, 3])]);
        assert_eq!(parallel.bodies.len(), 4);
        for (i, (a, b)) in single.bodies.iter().zip(&parallel.bodies).enumerate() {
            assert_eq!(b.facets[0].face, i as u32);
            assert_eq!(a.points, b.points);
            assert_eq!(a.facets, b.facets);
            assert_eq!(a.outlines, b.outlines);
            assert_eq!(a.bounds, b.bounds);
        }

        let mut invalid = packet();
        invalid.bytes[108] = 3;
        assert!(run(3, invalid).is_err());
        let mut oversized = packet();
        oversized.head["bodies"][2]["vertices"] = json!(usize::MAX);
        assert!(run(3, oversized).is_err());
        let mut truncated = packet();
        truncated.bytes.truncate(truncated.bytes.len() - 128);
        assert!(run(3, truncated).is_err());
        let mut bad_line = packet();
        bad_line.bytes[128..132].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(run(3, bad_line).is_err());
        Ok(())
    }

    #[test]
    fn compositing_uses_the_nearest_face_for_picks() -> Result<()> {
        let model = Model::decode(frame())?;
        let mut cam = Camera {
            size: Size {
                w: 320.,
                h: 240.,
                scale: 1.,
            },
            ..Default::default()
        };
        cam.align(X, Y);
        let image = Surface::render(&model, cam, Style::Edges, &[], false);
        let (w, h) = image.image.dimensions();
        let [r, g, b, a] = image.image.get_pixel(w / 2, h / 2).0;
        assert_eq!((g, a), (0, 255));
        assert!(
            r > b && b > 45,
            "expected translucent blue over red, saw {r} {g} {b}"
        );
        assert_eq!(image.image.get_pixel(0, 0)[3], 0);
        let pick = image.pick(&model, cam, [160., 120.], false);
        assert!(
            matches!(pick,Some(Selection::Face {body,index:7,at}) if body=="표면" && (at[2]-10.).abs()<0.000001)
        );
        Ok(())
    }

    #[test]
    fn focused_assembly_keeps_global_face_ids_when_culling() -> Result<()> {
        let mut input = frame();
        for point in input.bytes[..108].as_chunks_mut::<36>().0 {
            let x = f64::from_le_bytes(point[..8].try_into()?);
            point[..8].copy_from_slice(&(x + 1000.).to_le_bytes());
        }
        let mut model = Model::decode(input)?;
        let mut cam = Camera::default();
        cam.align(X, Y);
        let image = Surface::render(&model, cam, Style::Edges, &[], true);
        assert!(matches!(
            image.pick(&model, cam, [440., 310.], false),
            Some(Selection::Face { body, index: 3, .. }) if body == "아래"
        ));
        model.bodies.remove(0);
        let one = Surface::render(&model, cam, Style::Edges, &[], true);
        assert_eq!(image.image, one.image);
        Ok(())
    }
}
