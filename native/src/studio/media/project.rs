//! Lossless native projects are a versioned JSON edit list plus the original
//! input files. ZIP paths are internal numeric names, never filesystem paths.
//! File-backed media keeps long videos out of RAM and protects undo against
//! later changes to, or removal of, the imported source.
use super::*;
use image::{AnimationDecoder, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, Write},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

pub(super) const MAX_PAYLOAD: u64 = 16 << 30;
const MAX_MANIFEST: u64 = 32 << 20;

fn is_video(ext: &str) -> bool {
    matches!(
        ext,
        "mp4" | "m4v" | "mov" | "mkv" | "webm" | "avi" | "qt" | "3gp" | "mxf"
    )
}
fn is_image(ext: &str) -> bool {
    matches!(
        ext,
        "png"
            | "apng"
            | "jpg"
            | "jpeg"
            | "gif"
            | "bmp"
            | "webp"
            | "tif"
            | "tiff"
            | "pnm"
            | "ppm"
            | "ico"
            | "hdr"
    )
}

pub(super) fn visual_asset(ext: &str) -> bool {
    is_video(ext) || is_image(ext) || matches!(ext, "srt" | "vtt")
}

pub(super) fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}
pub(super) fn dimensions(w: u32, h: u32) -> Result<()> {
    ensure!(
        w > 0
            && h > 0
            && w <= MAX_DIMENSION
            && h <= MAX_DIMENSION
            && w as u64 * h as u64 <= MAX_PIXELS,
        "지원하지 않는 크기입니다. {w} × {h}"
    );
    Ok(())
}

enum Visual {
    None,
    Images(Vec<(f64, Rc<tiny_skia::Pixmap>)>),
    Video(Box<video::Video>),
}

pub(super) struct Asset {
    pub(super) name: String,
    raw: Arc<File>,
    recovered: std::cell::OnceCell<String>,
    pub(super) bytes: u64,
    pub(super) size: Option<(u32, u32)>,
    pub(super) length: Option<f64>,
    visual: Visual,
    pub(super) audio: Option<Arc<audio::Audio>>,
    pub(super) warning: Option<String>,
}

impl Asset {
    pub(super) fn decoded_bytes(&self) -> usize {
        let visual = match &self.visual {
            Visual::None => 0,
            Visual::Video(v) => v.bytes(),
            Visual::Images(v) => v.iter().map(|(_, p)| p.data().len()).sum(),
        };
        visual + self.audio.as_ref().map_or(0, |a| a.bytes())
    }
    pub(super) fn picture(&self, time: f64) -> Result<Rc<tiny_skia::Pixmap>> {
        match &self.visual {
            Visual::Video(v) => v.picture(time),
            Visual::Images(pictures) => {
                let n = pictures.partition_point(|(end, _)| time >= *end);
                Ok(pictures[n.min(pictures.len() - 1)].1.clone())
            }
            Visual::None => bail!("이미지가 없는 미디어입니다."),
        }
    }
    pub(super) fn idle(&self) {
        if let Visual::Video(v) = &self.visual {
            v.idle();
        }
    }
    fn read(
        name: String,
        mut input: impl Read,
        size: u64,
        budget: usize,
        tool: Tool,
    ) -> Result<Self> {
        ensure!(
            valid_filename(&name) && size > 0 && size <= MAX_PAYLOAD,
            "미디어 파일 이름이나 크기가 올바르지 않습니다."
        );
        let mut temp = tempfile::tempfile()?;
        ensure!(
            io::copy(&mut (&mut input).take(size + 1), &mut temp)? == size,
            "미디어 파일이 손상되었습니다."
        );
        temp.rewind()?;
        let raw = Arc::new(temp);
        let ext = extension(Path::new(&name));
        let mut asset = Self {
            name,
            raw: raw.clone(),
            recovered: Default::default(),
            bytes: size,
            size: None,
            length: None,
            visual: Visual::None,
            audio: None,
            warning: None,
        };
        if tool != Tool::Sound && is_video(&ext) {
            let video = video::Video::open(raw.clone(), &ext)?;
            asset.size = Some(video.size);
            asset.length = Some(video.duration);
            if video.audio {
                match audio::Audio::decode(raw, &ext, budget.saturating_sub(video.bytes())) {
                    Ok(a) => asset.audio = Some(a),
                    Err(e) => {
                        asset.warning = Some(format!("영상만 가져왔습니다. 오디오 오류 • {e}"))
                    }
                }
            }
            asset.visual = Visual::Video(Box::new(video));
        } else if tool != Tool::Sound && is_image(&ext) {
            asset.read_images(budget)?;
        } else {
            let audio = audio::Audio::decode(raw, &ext, budget)?;
            if matches!(ext.as_str(), "mid" | "midi") {
                asset.warning =
                    Some("MIDI 원본은 보관되며 미리듣기와 출력에는 기본 음색을 사용합니다.".into());
            }
            asset.length = Some(audio.duration());
            asset.audio = Some(audio);
        }
        ensure!(
            asset.decoded_bytes() <= budget,
            "디코딩할 미디어 크기가 너무 큽니다."
        );
        Ok(asset)
    }
    fn read_images(&mut self, budget: usize) -> Result<()> {
        let read = || -> io::Result<_> {
            let mut f = &*self.raw;
            f.rewind()?;
            Ok(BufReader::new(f))
        };
        let mut limits = Limits::default();
        limits.max_image_width = Some(MAX_DIMENSION);
        limits.max_image_height = Some(MAX_DIMENSION);
        limits.max_alloc = Some(budget.min(256 << 20) as u64);
        let mut reader = ImageReader::new(read()?).with_guessed_format()?;
        reader.limits(limits.clone());
        let fmt = reader.format();
        let (w, h) = reader.into_dimensions()?;
        dimensions(w, h)?;
        ensure!(
            w as usize * h as usize * 4 <= budget,
            "이미지 메모리 한도를 초과했습니다."
        );
        let frames = match fmt {
            Some(ImageFormat::Gif) => {
                let mut decoder = image::codecs::gif::GifDecoder::new(read()?)?;
                decoder.set_limits(limits.clone())?;
                Some(decoder.into_frames())
            }
            Some(ImageFormat::Png) => {
                let decoder = image::codecs::png::PngDecoder::with_limits(read()?, limits.clone())?;
                if decoder.is_apng()? {
                    Some(decoder.apng()?.into_frames())
                } else {
                    None
                }
            }
            Some(ImageFormat::WebP) => {
                let mut decoder = image::codecs::webp::WebPDecoder::new(read()?)?;
                decoder.set_limits(limits.clone())?;
                if decoder.has_animation() {
                    Some(decoder.into_frames())
                } else {
                    None
                }
            }
            _ => None,
        };
        let mut pictures = vec![];
        if let Some(frames) = frames {
            let mut elapsed = 0.;
            let mut remaining = budget;
            for frame in frames {
                let frame = frame?;
                let (n, d) = frame.delay().numer_denom_ms();
                elapsed += if n == 0 {
                    0.01
                } else {
                    n as f64 / d.max(1) as f64 / 1000.
                };
                let buf = frame.into_buffer();
                ensure!(
                    buf.dimensions() == (w, h) && pictures.len() < 65_536,
                    "잘못된 애니메이션 프레임입니다."
                );
                remaining = remaining
                    .checked_sub(buf.as_raw().len())
                    .context("애니메이션 이미지가 너무 큽니다.")?;
                pictures.push((elapsed, Rc::new(paint::pixmap(buf)?)));
            }
            ensure!(!pictures.is_empty(), "애니메이션에 프레임이 없습니다.");
            if pictures.len() > 1 {
                self.length = Some(elapsed);
            }
        } else {
            let mut reader = ImageReader::new(read()?).with_guessed_format()?;
            reader.limits(limits);
            let mut decoder = reader.into_decoder()?;
            let orientation = decoder
                .orientation()
                .unwrap_or(image::metadata::Orientation::NoTransforms);
            let mut img = image::DynamicImage::from_decoder(decoder)?;
            img.apply_orientation(orientation);
            pictures.push((0., Rc::new(paint::pixmap(img.into_rgba8())?)));
        }
        self.size = Some((pictures[0].1.width(), pictures[0].1.height()));
        self.visual = Visual::Images(pictures);
        Ok(())
    }
}

fn valid_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 1024
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
        && !matches!(name, "." | "..")
}
impl Session {
    pub(super) fn match_source(&mut self, id: usize) {
        if self.doc != Document::new(Tool::Film) {
            return;
        }
        if let Visual::Video(video) = &self.assets[id].visual {
            let (w, h) = video.size;
            self.doc.width = w.next_multiple_of(2);
            self.doc.height = h.next_multiple_of(2);
            self.doc.fps = video.fps;
        }
    }
    pub(super) fn add_source(
        &mut self,
        name: String,
        reader: impl Read,
        bytes: u64,
    ) -> Result<usize> {
        let id = self.assets.len();
        ensure!(
            id < MAX_ASSETS
                && bytes
                    <= MAX_PAYLOAD.saturating_sub(self.assets.iter().map(|a| a.bytes).sum::<u64>()),
            "프로젝트가 미디어 한도를 초과합니다."
        );
        let budget = MAX_DECODED.saturating_sub(self.decoded_bytes());
        let asset = Asset::read(name, reader, bytes, budget, self.doc.tool)?;
        self.assets.push(Rc::new(asset));
        Ok(id)
    }
    pub(super) fn add_path(&mut self, path: &Path) -> Result<usize> {
        let meta = path.metadata()?;
        ensure!(meta.is_file(), "가져올 파일을 선택하세요.");
        let name = path
            .file_name()
            .context("파일 이름이 없습니다.")?
            .to_string_lossy()
            .to_string();
        self.add_source(name, File::open(path)?, meta.len())
            .with_context(|| format!("미디어를 열 수 없습니다. {}", path.display()))
    }
    pub(super) fn media_clip(&self, id: usize, time: f64) -> Result<Clip> {
        let asset = self.assets.get(id).context("원본 파일이 없습니다.")?;
        let mut c = Clip::new(
            Source::Media(id),
            asset.name.clone(),
            time,
            asset.length.unwrap_or(3.),
        );
        if let Some((w, h)) = asset.size {
            let ratio = w as f32 / h as f32 * self.doc.height as f32 / self.doc.width as f32;
            c.pose.w = 100. * ratio.min(1.);
            c.pose.h = 100. / ratio.max(1.);
        }
        Ok(c)
    }
    pub(super) fn validate(&self) -> Result<()> {
        let d = &self.doc;
        dimensions(d.width, d.height)?;
        d.validate_arrangement()?;
        ensure!(
            (1..=120).contains(&d.fps)
                && matches!(d.rate, 44_100 | 48_000)
                && d.background <= 0xffffff,
            "프로젝트 설정을 확인하세요."
        );
        ensure!(
            d.clips.len() <= MAX_CLIPS && self.assets.len() <= MAX_ASSETS,
            "클립이나 파일이 너무 많습니다."
        );
        ensure!(
            self.decoded_bytes() <= MAX_DECODED
                && self.assets.iter().map(|a| a.bytes).sum::<u64>() <= MAX_PAYLOAD,
            "프로젝트가 미디어 크기 한도를 초과합니다."
        );
        let mut points = 0;
        for c in &d.clips {
            ensure!(
                c.start >= 0.
                    && c.length > EPS
                    && c.end() <= MAX_TIME
                    && c.offset >= 0.
                    && c.offset <= MAX_TIME
                    && (0.05..=16.).contains(&c.speed)
                    && c.layer < MAX_LAYERS,
                "클립의 위치, 길이 또는 속도를 확인하세요."
            );
            ensure!(
                (-96.0..=24.).contains(&c.gain)
                    && c.pan.abs() <= 100.
                    && (0.0..=MAX_TIME).contains(&c.fade_in)
                    && (0.0..=MAX_TIME).contains(&c.fade_out)
                    && (0.0..=MAX_TIME).contains(&c.lead)
                    && (0.0..=MAX_TIME).contains(&c.tail),
                "볼륨, 패닝 또는 페이드 범위를 확인하세요."
            );
            ensure!(
                (0.0..=200.).contains(&c.fx.width)
                    && (0.0..=100.).contains(&c.fx.echo)
                    && (1.0..=3000.).contains(&c.fx.delay_ms)
                    && (1..=8).contains(&c.fx.repeat),
                "스테레오 폭, 에코 크기, 간격 또는 반복 횟수를 확인하세요."
            );
            ensure!(
                c.color <= 0xffffff
                    && c.pose.valid()
                    && c.crop.iter().all(|v| (0.0..100.0).contains(v))
                    && c.crop[0] + c.crop[2] <= 99.9
                    && c.crop[1] + c.crop[3] <= 99.9
                    && c.brightness.abs() <= 100.
                    && (0.0..=300.).contains(&c.contrast)
                    && (0.0..=300.).contains(&c.saturation)
                    && (0.1..=500.).contains(&c.stroke_width)
                    && c.name.len() <= 4096,
                "클립 속성의 범위를 확인하세요."
            );
            ensure!(
                c.keys
                    .iter()
                    .all(|k| k.at.abs() <= MAX_TIME && k.pose.valid())
                    && c.keys.windows(2).all(|w| w[1].at - w[0].at > EPS),
                "키프레임 정보를 확인하세요."
            );
            points += c.keys.len();
            match &c.source {
                Source::Media(i) => {
                    let asset = self
                        .assets
                        .get(*i)
                        .context("클립 원본을 찾을 수 없습니다.")?;
                    if let Some(max) = asset.length {
                        ensure!(
                            c.offset + c.speed * c.length <= max + EPS,
                            "클립이 원본 길이를 초과합니다."
                        );
                    }
                }
                Source::Vector(commands, _) => {
                    points += commands.len();
                    ensure!(
                        commands.iter().all(legacy::Command::valid),
                        "잘못된 벡터 경로입니다."
                    );
                    legacy::path(commands, 1., 1.)?;
                }
                Source::Missing(name) => {
                    ensure!(valid_filename(name), "원본 파일 이름을 확인하세요.")
                }
                Source::Stroke(path) => {
                    ensure!(
                        !path.is_empty() && path.iter().flatten().all(|v| v.abs() <= 5.),
                        "펜 경로를 확인하세요."
                    );
                    points += path.len();
                }
                Source::Title(t) => {
                    ensure!(t.len() <= 4096, "제목은 4096바이트 이하로 입력하세요.")
                }
                _ => {}
            }
            ensure!(points <= MAX_POINTS, "키프레임과 펜 경로가 너무 많습니다.");
            if d.tool == Tool::Sound {
                ensure!(
                    matches!(
                        c.source,
                        Source::Media(_) | Source::Missing(_) | Source::Silence
                    ),
                    "오디오 프로젝트가 아닙니다."
                );
            }
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    document: Document,
    sources: Vec<String>,
}

pub(super) fn write(s: &Session, path: &Path) -> Result<()> {
    let manifest = Manifest {
        version: 1,
        document: s.doc.clone(),
        sources: s.assets.iter().map(|a| a.name.clone()).collect(),
    };
    let json = serde_json::to_vec(&manifest)?;
    ensure!(
        json.len() as u64 <= MAX_MANIFEST,
        "편집 데이터가 너무 큽니다."
    );
    let mut zip = ZipWriter::new(File::create(path)?);
    zip.start_file(
        "timeline.json",
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
    )?;
    zip.write_all(&json)?;
    for (id, asset) in s.assets.iter().enumerate() {
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(asset.bytes >= u32::MAX as u64);
        zip.start_file(format!("media/{id}"), options)?;
        let mut file = &*asset.raw;
        file.rewind()?;
        ensure!(
            io::copy(&mut file, &mut zip)? == asset.bytes,
            "미디어 파일을 저장할 수 없습니다."
        );
    }
    zip.finish()?;
    Ok(())
}

pub(super) fn open(tool: Tool, path: &Path) -> Result<(Session, String)> {
    let ext = extension(path);
    let mut s = Session::empty(tool);
    let mut note = String::new();
    if ext == tool.extension() {
        let mut zip = ZipArchive::new(File::open(path)?)?;
        ensure!(zip.len() <= MAX_ASSETS + 1, "미디어 파일이 너무 많습니다.");
        let mut json = vec![];
        {
            let mut entry = zip.by_name("timeline.json")?;
            ensure!(
                entry.size() <= MAX_MANIFEST && !entry.encrypted() && !entry.is_symlink(),
                "프로젝트를 읽을 수 없습니다."
            );
            (&mut entry).take(MAX_MANIFEST + 1).read_to_end(&mut json)?;
            ensure!(
                json.len() as u64 == entry.size(),
                "편집 데이터가 손상되었습니다."
            );
        }
        let manifest: Manifest = serde_json::from_slice(&json)?;
        ensure!(
            manifest.version == 1
                && manifest.document.tool == tool
                && zip.len() == 1 + manifest.sources.len(),
            "도구 또는 프로젝트 버전을 확인하세요."
        );
        s.doc = manifest.document;
        for (id, name) in manifest.sources.into_iter().enumerate() {
            let file = zip.by_name(&format!("media/{id}"))?;
            ensure!(
                !file.is_symlink()
                    && !file.encrypted()
                    && file.compression() == CompressionMethod::Stored,
                "미디어 항목이 올바르지 않습니다."
            );
            let size = file.size();
            s.add_source(name, file, size)?;
        }
    } else if legacy::recognizes(&ext) {
        note = legacy::load(&mut s, path)?;
    } else {
        let id = s.add_path(path)?;
        s.match_source(id);
        s.doc.clips.push(s.media_clip(id, 0.)?);
    }
    if let Some(w) = s.assets.iter().find_map(|a| a.warning.as_ref()) {
        note = w.clone();
    }
    s.validate()?;
    s.selected = (!s.doc.clips.is_empty()).then_some(0);
    Ok((s, note))
}

// Recovery descriptors are accepted only through the worker's private restore
// entry point. No paths supplied by a project or a source name are dereferenced.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Recovery {
    version: u32,
    document: Document,
    files: Vec<(String, String)>,
}

fn private_dir(path: &Path) -> Result<PathBuf> {
    let dir = path
        .parent()
        .context("복구 위치가 없습니다.")?
        .join("media");
    if !dir.try_exists()? {
        std::fs::create_dir(&dir)?;
    }
    ensure!(
        dir.symlink_metadata()?.file_type().is_dir(),
        "복구 위치를 확인하세요."
    );
    Ok(dir)
}
fn hash_file(input: &File, mut copy: impl Write) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut reader = input;
    reader.rewind()?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        copy.write_all(&buffer[..n])?;
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
pub(super) fn recoverable(s: &Session, path: &Path) -> Result<()> {
    let dir = private_dir(path)?;
    let mut files = vec![];
    for a in &s.assets {
        let valid = |sha: &str| {
            dir.join(sha)
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() == a.bytes)
        };
        let digest = if let Some(sha) = a.recovered.get().filter(|sha| valid(sha)) {
            sha.clone()
        } else {
            let mut file = tempfile::NamedTempFile::new_in(&dir)?;
            let hash = hash_file(&a.raw, &mut file)?;
            if !valid(&hash) {
                file.as_file().sync_all()?;
                file.persist_noclobber(dir.join(&hash))?;
            }
            let _ = a.recovered.set(hash.clone());
            hash
        };
        files.push((a.name.clone(), digest));
    }
    let json = serde_json::to_vec(&Recovery {
        version: 1,
        document: s.doc.clone(),
        files,
    })?;
    ensure!(
        json.len() as u64 <= MAX_MANIFEST,
        "편집 데이터가 너무 큽니다."
    );
    std::fs::write(path, json)?;
    Ok(())
}

pub(super) fn restore(tool: Tool, path: &Path) -> Result<Session> {
    let dir = private_dir(path)?;
    let mut input = vec![];
    ensure!(
        path.symlink_metadata()?.is_file(),
        "복구 파일을 확인하세요."
    );
    File::open(path)?
        .take(MAX_MANIFEST + 1)
        .read_to_end(&mut input)?;
    ensure!(
        input.len() as u64 <= MAX_MANIFEST,
        "편집 데이터가 너무 큽니다."
    );
    let data: Recovery = serde_json::from_slice(&input)?;
    ensure!(
        data.version == 1 && data.document.tool == tool && data.files.len() <= MAX_ASSETS,
        "잘못된 복구 파일입니다."
    );
    let mut s = Session::empty(tool);
    s.doc = data.document;
    for (name, digest) in data.files {
        ensure!(
            digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
            "잘못된 미디어 식별자입니다."
        );
        let file = dir.join(&digest);
        let meta = file.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() <= MAX_PAYLOAD,
            "복구 미디어를 확인하세요."
        );
        let mut reader = File::open(file)?;
        ensure!(
            hash_file(&reader, io::sink())? == digest,
            "복구 미디어가 손상되었습니다."
        );
        reader.rewind()?;
        let id = s.add_source(name, reader, meta.len())?;
        let _ = s.assets[id].recovered.set(digest);
    }
    s.selected = (!s.doc.clips.is_empty()).then_some(0);
    s.validate()?;
    Ok(s)
}
