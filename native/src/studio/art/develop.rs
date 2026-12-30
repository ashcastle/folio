//! Non-destructive multi-photo development. Original bytes and adjustment
//! recipes are the model; only the selected source is kept fully decoded.
use super::*;
use camera::Tone;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Cursor, path::PathBuf};

mod catalog;

#[derive(Clone, PartialEq)]
struct Recipe {
    tone: Tone,
    rotate: u8,
    mirror: bool,
    crop: [f32; 4],
}

impl Default for Recipe {
    fn default() -> Self {
        Self {
            tone: Tone::default(),
            rotate: 0,
            mirror: false,
            crop: [0., 0., 1., 1.],
        }
    }
}

impl Recipe {
    fn region(&self, w: u32, h: u32) -> [u32; 4] {
        let [a, b, c, d] = self.crop;
        let x = ((a * w as f32).round() as u32).min(w - 1);
        let y = ((b * h as f32).round() as u32).min(h - 1);
        let r = ((c * w as f32).round() as u32).clamp(x + 1, w);
        let bottom = ((d * h as f32).round() as u32).clamp(y + 1, h);
        [x, y, r - x, bottom - y]
    }

    fn output_size(&self, w: u32, h: u32, batch: Option<&Batch>) -> (u32, u32) {
        let [_, _, mut width, mut height] = self.region(w, h);
        if self.rotate % 2 == 1 {
            std::mem::swap(&mut width, &mut height);
        }
        if let Some(b) = batch {
            let mut scale = if b.upscale { f64::INFINITY } else { 1. };
            if b.width > 0 {
                scale = scale.min(b.width as f64 / width as f64);
            }
            if b.height > 0 {
                scale = scale.min(b.height as f64 / height as f64);
            }
            if scale.is_finite() {
                width = ((width as f64 * scale).round() as u32).max(1);
                height = ((height as f64 * scale).round() as u32).max(1);
            }
        }
        (width, height)
    }

    fn render(
        &self,
        source: &DynamicImage,
        batch: Option<&Batch>,
        preview: u32,
        sixteen: bool,
    ) -> Result<DynamicImage> {
        let (w, h) = source.dimensions();
        let (x, y) = self.output_size(w, h, batch);
        let (mut x, mut y) = raster::scaled(x, y, preview, false);
        if self.rotate % 2 == 1 {
            std::mem::swap(&mut x, &mut y);
        }
        let region = self.region(w, h);
        let crop = (region != [0, 0, w, h]).then_some(region);
        let mut image = raster::render(source, crop, (x, y), &self.tone, preview > 0, sixteen)?;
        if self.mirror {
            image = image.fliph();
        }
        Ok(match self.rotate {
            1 => image.rotate90(),
            2 => image.rotate180(),
            3 => image.rotate270(),
            _ => image,
        })
    }

    fn crop_point(&self, at: Point, rect: Rect) -> Point {
        let x = ((at[0] - rect[0]) / rect[2]).clamp(0., 1.);
        let y = ((at[1] - rect[1]) / rect[3]).clamp(0., 1.);
        let (u, v) = match self.rotate {
            1 => (y, 1. - x),
            2 => (1. - x, 1. - y),
            3 => (1. - y, x),
            _ => (x, y),
        };
        let u = if self.mirror { 1. - u } else { u };
        [
            self.crop[0] + u * (self.crop[2] - self.crop[0]),
            self.crop[1] + v * (self.crop[3] - self.crop[1]),
        ]
    }
}

#[derive(Clone)]
struct Entry {
    id: u64,
    name: String,
    original: Arc<Vec<u8>>,
    key: String,
    width: u32,
    height: u32,
    recipe: Recipe,
    rating: u8,
    metadata: Arc<Value>,
}

impl Entry {
    fn decode(&self) -> Result<DynamicImage> {
        raster::decode(&self.original, &archive::extension(Path::new(&self.name)))
            .with_context(|| format!("{} 파일을 읽을 수 없습니다.", self.name))
    }

    /// Only thumbnails use embedded camera previews. Opening, editing and
    /// exporting always develop the sensor values from the full original.
    fn thumbnail(&self) -> Option<Image> {
        if camera::is_raw(&archive::extension(Path::new(&self.name))) {
            if let Some(bytes) = craft_raw::embedded_jpeg_preview_covering(&self.original, 128)
                && let Ok(mut img) = raster::decode(&bytes, "jpg")
            {
                if (img.width() > img.height()) != (self.width > self.height)
                    && let Some(orientation) = craft_raw::orientation(&self.original)
                        .and_then(|o| image::metadata::Orientation::from_exif(o as u8))
                {
                    img.apply_orientation(orientation);
                }
                return Some(Arc::new(img.thumbnail(128, 84).into_rgba8()));
            }
            // Avoid a second full-size sensor pipeline competing with
            // foreground edits when a camera stores no smaller preview.
            if u64::from(self.width) * u64::from(self.height) > 4 * MIB as u64 {
                return None;
            }
        }
        let image = self.decode().ok()?;
        Some(Arc::new(image.thumbnail(128, 84).into_rgba8()))
    }

    fn xmp(&self) -> String {
        let s = &self.recipe.tone;
        let [left, top, right, bottom] = self.recipe.crop;
        let (ev, c, hi, sh, w, b, v, sat) = (
            s.exposure,
            s.contrast,
            s.highlights,
            s.shadows,
            s.whites,
            s.blacks,
            s.vibrance,
            s.saturation,
        );
        let (tint, temp) = (s.tint, 6500. + 50. * s.temperature);
        let rating = self.rating;
        let orientation = if self.recipe.mirror {
            [2, 7, 4, 5]
        } else {
            [1, 6, 3, 8]
        }[self.recipe.rotate as usize];
        format!(
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmp:Rating="{rating}" tiff:Orientation="{orientation}" crs:HasSettings="True" crs:Exposure2012="{ev}" crs:Contrast2012="{c}" crs:Highlights2012="{hi}" crs:Shadows2012="{sh}" crs:Whites2012="{w}" crs:Blacks2012="{b}" crs:Vibrance="{v}" crs:Saturation="{sat}" crs:Temperature="{temp}" crs:Tint="{tint}" crs:CropLeft="{left}" crs:CropTop="{top}" crs:CropRight="{right}" crs:CropBottom="{bottom}" crs:Texture="{}" crs:Clarity2012="{}" crs:Dehaze="{}" crs:Sharpness="{}" crs:LuminanceSmoothing="{}" crs:ColorNoiseReduction="{}"/></rdf:RDF></x:xmpmeta>"#,
            s.texture, s.clarity, s.dehaze, s.sharpen_amount, s.noise_luminance, s.noise_color
        )
    }

    fn encoded(
        &self,
        source: &DynamicImage,
        batch: Option<&Batch>,
        format: &str,
        quality: u8,
    ) -> Result<Vec<u8>> {
        let sixteen = format == "tiff16";
        let image = self.recipe.render(source, batch, 0, sixteen)?;
        if sixteen {
            let mut buffer = Cursor::new(Vec::new());
            image.write_to(&mut buffer, ImageFormat::Tiff)?;
            return Ok(buffer.into_inner());
        }
        raster::encode(&image.into_rgba8(), format, quality)
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Batch {
    width: u32,
    height: u32,
    upscale: bool,
    quality: u8,
    prefix: String,
    format: String,
}

impl Default for Batch {
    fn default() -> Self {
        Self {
            width: 1600,
            height: 1600,
            upscale: false,
            quality: 90,
            prefix: String::new(),
            format: "jpg".into(),
        }
    }
}

impl Batch {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.width <= 16384
                && self.height <= 16384
                && self.prefix.len() <= 240
                && (1..=100).contains(&self.quality)
                && matches!(
                    self.format.as_str(),
                    "jpg" | "png" | "webp" | "tiff" | "tiff16"
                ),
            "일괄 변환 설정을 확인하세요."
        );
        Ok(())
    }
    fn controls(&self, side: &mut Vec<Control>) {
        side.push(Control::section("일괄 변환"));
        side.push(Control::note(
            "원본 비율을 유지합니다. 제한이 없는 변은 0을 입력하세요.",
        ));
        side.push(Control::field("width", "최대 너비 px", self.width));
        side.push(Control::field("height", "최대 높이 px", self.height));
        side.push(Control::choice("upscale", "작은 사진도 확대", self.upscale));
        side.push(Control::field("prefix", "파일명 앞에 추가", &self.prefix));
        for (fmt, title) in [
            ("jpg", "JPEG"),
            ("png", "PNG"),
            ("webp", "WebP"),
            ("tiff16", "16비트 TIFF"),
        ] {
            side.push(Control::choice(
                format!("output.{fmt}"),
                title,
                self.format == fmt,
            ));
        }
        side.push(Control::field("quality", "JPEG 품질", self.quality));
        side.push(Control::export("zip", "모두 변환 · ZIP", "zip"));
    }
}

#[derive(Clone)]
struct Album {
    photos: Vec<Entry>,
    selected: usize,
    next_id: u64,
    batch: Batch,
    metadata: Arc<Value>,
}

impl Default for Album {
    fn default() -> Self {
        Self {
            photos: vec![],
            selected: 0,
            next_id: 1,
            batch: Batch::default(),
            metadata: Arc::new(json!({"albums":{},"next_album":1,"next_stack":1})),
        }
    }
}
impl Album {
    fn current(&self) -> Result<&Entry> {
        self.photos
            .get(self.selected)
            .context("사진을 먼저 추가하세요.")
    }
    fn allocate(&mut self) -> Result<u64> {
        let id = self.next_id;
        self.next_id = self
            .next_id
            .checked_add(1)
            .context("사진 수가 너무 많습니다.")?;
        Ok(id)
    }
}

struct Developed {
    revision: u64,
    id: u64,
    edge: u32,
    before: bool,
    image: Image,
}

pub(super) struct Develop {
    journal: Journal<Album>,
    batch: bool,
    before: bool,
    source: Option<(String, DynamicImage)>,
    previews: HashMap<String, Option<Image>>,
    pending: Option<std::sync::mpsc::Receiver<(String, Option<Image>)>>,
    cache: Option<Developed>,
    viewport: Viewport,
    bounds: Rect,
    rect: Rect,
    strip: Vec<(Rect, usize)>,
    crop: bool,
    drag: Option<(Point, Point)>,
    panning: bool,
}

impl Develop {
    pub(super) fn open(batch: bool, path: Option<&Path>) -> Result<Self> {
        let project =
            path.filter(|p| matches!(archive::extension(p).as_str(), "olight" | "fbatch"));
        let album = if let Some(path) = project {
            catalog::open(&archive::read(path)?)?
        } else {
            Album::default()
        };
        let mut editor = Self {
            journal: Journal::new(album),
            batch,
            before: false,
            source: None,
            previews: HashMap::new(),
            pending: None,
            cache: None,
            viewport: Viewport::default(),
            bounds: [0.; 4],
            rect: [0.; 4],
            strip: vec![],
            crop: false,
            drag: None,
            panning: false,
        };
        if let Some(path) = path.filter(|_| project.is_none()) {
            editor.import(vec![path.into()], true)?;
        }
        if !editor.journal.state.photos.is_empty() {
            editor.ensure_source()?;
        }
        Ok(editor)
    }

    fn import(&mut self, paths: Vec<PathBuf>, initial: bool) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let mut next = self.journal.state.clone();
        ensure!(
            next.photos.len() + paths.len() <= 4096,
            "보관함에는 사진을 4,096장까지 추가할 수 있습니다."
        );
        let first = next.photos.len();
        let mut keys = std::collections::HashSet::new();
        let mut total: usize = next
            .photos
            .iter()
            .filter(|p| keys.insert(p.key.as_str()))
            .map(|p| p.original.len())
            .sum();
        let old = total;
        let mut last = None;
        let count = paths.len();
        for (index, path) in paths.into_iter().enumerate() {
            let bytes = archive::read(&path)?;
            let key = catalog::key(&bytes);
            let original = if let Some(stored) = next.photos.iter().find(|p| p.key == key) {
                ensure!(
                    stored.original.as_slice() == bytes,
                    "원본 사진의 식별자가 겹칩니다."
                );
                stored.original.clone()
            } else {
                total += bytes.len();
                ensure!(
                    total <= archive::LIMIT - MIB,
                    "보관함의 원본 사진이 511MB를 넘습니다. 나누어 작업하세요."
                );
                Arc::new(bytes)
            };
            let id = next.allocate()?;
            let recipe = if self.batch {
                next.current().map(|p| p.recipe.clone()).unwrap_or_default()
            } else {
                Recipe::default()
            };
            let mut entry = Entry {
                name: archive::name(&path),
                id,
                key: key.clone(),
                original,
                width: 0,
                height: 0,
                recipe,
                rating: 0,
                metadata: Arc::new(json!({})),
            };
            // Read only headers for inactive files where the codec supports
            // probing. Importing a roll should not develop every RAW twice.
            let size = if index + 1 == count {
                None
            } else {
                raster::upright_dimensions(&entry.original, &archive::extension(&path))
                    .with_context(|| format!("{}의 크기를 확인하세요.", entry.name))?
            };
            if let Some(dims) = size {
                (entry.width, entry.height) = dims;
            } else {
                let image = entry.decode()?;
                (entry.width, entry.height) = image.dimensions();
                self.thumbnail(&key, &image);
                if index + 1 == count {
                    last = Some((key, image));
                }
            }
            next.photos.push(entry);
        }
        next.selected = next.photos.len() - 1;
        if initial {
            self.journal = Journal::new(next);
        } else if first < next.photos.len() {
            self.journal.commit(next, total - old);
        }
        self.source = last;
        self.reset_view();
        Ok(())
    }

    fn thumbnail(&mut self, key: &str, image: &DynamicImage) {
        if self.previews.len() >= 80 {
            self.previews.clear();
        }
        self.previews.insert(
            key.to_owned(),
            Some(Arc::new(image.thumbnail(128, 84).into_rgba8())),
        );
    }

    /// Install completed jobs before laying out the filmstrip, even on
    /// frames triggered by navigation. Thumbnail jobs never edit a document.
    fn accept_thumbnail(&mut self) {
        if let Some(receiver) = &self.pending {
            match receiver.try_recv() {
                Ok((key, image)) => {
                    if self.previews.len() >= 80 {
                        self.previews.clear();
                    }
                    self.previews.entry(key).or_insert(image);
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => return,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {}
            }
            self.pending = None;
        }
    }
    /// Schedule at most one visible thumbnail. A missing/unsupported
    /// preview is cached as such, so a bad input never creates a retry loop.
    fn schedule_thumbnail(&mut self) -> bool {
        if self.pending.is_some() {
            return true;
        }
        let photos = &self.journal.state.photos;
        let Some(photo) = self
            .strip
            .iter()
            .filter_map(|(_, i)| photos.get(*i))
            .find(|p| !self.previews.contains_key(&p.key))
            .cloned()
        else {
            return false;
        };
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        self.pending = Some(receive);
        rayon::spawn(move || {
            let image = std::panic::catch_unwind(|| photo.thumbnail())
                .ok()
                .flatten();
            let _ = send.send((photo.key, image));
        });
        true
    }

    fn ensure_source(&mut self) -> Result<&DynamicImage> {
        let entry = self.journal.state.current()?;
        if self.source.as_ref().map(|pair| &pair.0) != Some(&entry.key) {
            let key = entry.key.clone();
            let pixels = entry.decode()?;
            self.thumbnail(&key, &pixels);
            self.source = Some((key, pixels));
        }
        Ok(&self
            .source
            .as_ref()
            .context("원본 사진을 읽지 못했습니다.")?
            .1)
    }

    fn reset_view(&mut self) {
        self.cache = None;
        self.before = false;
        self.viewport = Viewport::default();
        self.drag = None;
        self.panning = false;
    }

    fn select(&mut self, index: usize) -> Result<()> {
        ensure!(
            index < self.journal.state.photos.len(),
            "사진을 찾을 수 없습니다."
        );
        if index != self.journal.state.selected {
            let previous = self.journal.state.selected;
            self.journal.state.selected = index;
            if let Err(e) = self.ensure_source() {
                self.journal.state.selected = previous;
                return Err(e);
            }
            self.reset_view();
        }
        Ok(())
    }

    fn commit_recipe(&mut self, recipe: Recipe) -> Result<()> {
        recipe.tone.settings()?;
        let current = self.journal.state.current()?;
        if current.recipe != recipe {
            let mut next = self.journal.state.clone();
            if self.batch {
                for p in &mut next.photos {
                    p.recipe = recipe.clone();
                }
            } else {
                next.photos[next.selected].recipe = recipe;
            }
            self.journal.commit(next, 0);
            self.before = false;
        }
        Ok(())
    }

    fn action(&mut self, id: &str) -> Result<()> {
        let album = &self.journal.state;
        let count = album.photos.len();
        if let Some(format) = id.strip_prefix("output.") {
            let mut next = album.clone();
            next.batch.format = format.into();
            next.batch.validate()?;
            if next.batch != album.batch {
                self.journal.commit(next, 0);
            }
            return Ok(());
        }
        if id == "upscale" {
            self.journal.begin(0);
            self.journal.state.batch.upscale ^= true;
            return Ok(());
        }
        if count == 0 {
            return Ok(());
        }
        let selected = album.selected;
        let entry = album.current()?;
        let mut recipe = entry.recipe.clone();
        match id {
            "previous" => return self.select((selected + count - 1) % count),
            "next" => return self.select((selected + 1) % count),
            "compare" => self.before ^= true,
            "fit" => self.viewport = Viewport::default(),
            "crop" => {
                self.crop ^= true;
                self.drag = None;
            }
            "uncrop" => {
                recipe.crop = [0., 0., 1., 1.];
                self.crop = false;
            }
            "rotate" => {
                recipe.rotate = (recipe.rotate + 1) % 4;
            }
            "mirror" => recipe.mirror ^= true,
            "reset-all" => recipe = Recipe::default(),
            "copy-all" => {
                if count > 1 {
                    let mut next = album.clone();
                    for photo in &mut next.photos {
                        photo.recipe = recipe.clone();
                    }
                    self.journal.commit(next, 0);
                }
                return Ok(());
            }
            "duplicate" => {
                ensure!(count < 4096, "사진 수가 너무 많습니다.");
                let mut next = album.clone();
                let mut copy = entry.clone();
                copy.id = next.allocate()?;
                Arc::make_mut(&mut copy.metadata)["copy_of"] = json!(entry.id);
                next.selected = next.photos.len();
                next.photos.push(copy);
                self.journal.commit(next, 0);
                self.reset_view();
                return Ok(());
            }
            "remove" => {
                let mut next = album.clone();
                let removed = next.photos.remove(selected);
                next.selected = selected.min(next.photos.len().saturating_sub(1));
                self.journal.commit(next, removed.original.len());
                self.reset_view();
                self.source = None;
                return Ok(());
            }
            _ => {
                if let Some(preset) = id.strip_prefix("preset.") {
                    let preview = if preset == "auto" {
                        Some(self.ensure_source()?.thumbnail(640, 640).into_rgba8())
                    } else {
                        None
                    };
                    recipe.tone.preset(preset, preview.as_ref())?;
                } else {
                    return Ok(());
                }
            }
        }
        self.commit_recipe(recipe)
    }

    fn field(&mut self, key: &str, value: &str) -> Result<()> {
        if let Some(prop) = key.strip_prefix("tone.") {
            let mut recipe = self.journal.state.current()?.recipe.clone();
            recipe.tone.set(prop, value)?;
            return self.commit_recipe(recipe);
        }
        let mut next = self.journal.state.clone();
        match key {
            "rating" => {
                let rating = integer(value, 0, 5)? as u8;
                if next.current()?.rating == rating {
                    return Ok(());
                }
                next.photos[next.selected].rating = rating;
            }
            "quality" => next.batch.quality = integer(value, 1, 100)? as u8,
            "prefix" => {
                next.batch.prefix = if value.is_empty() {
                    String::new()
                } else {
                    archive::safe_name(value)
                }
            }
            "width" => next.batch.width = integer(value, 0, 16384)?,
            "height" => next.batch.height = integer(value, 0, 16384)?,
            _ => return Ok(()),
        }
        next.batch.validate()?;
        if key == "rating" || self.journal.state.batch != next.batch {
            self.journal.commit(next, 0);
        }
        Ok(())
    }

    fn preview(&mut self, edge: u32) -> Result<Image> {
        let photo = self.journal.state.current()?;
        if let Some(cache) = &self.cache
            && cache.revision == self.revision()
            && cache.id == photo.id
            && cache.edge == edge
            && cache.before == self.before
        {
            return Ok(cache.image.clone());
        }
        let id = photo.id;
        let mut recipe = photo.recipe.clone();
        if self.before {
            recipe.tone = Tone::default();
        }
        let batch = self.batch.then(|| self.journal.state.batch.clone());
        let image = Arc::new(
            recipe
                .render(self.ensure_source()?, batch.as_ref(), edge, false)?
                .into_rgba8(),
        );
        self.cache = Some(Developed {
            revision: self.revision(),
            id,
            edge,
            before: self.before,
            image: image.clone(),
        });
        Ok(image)
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        if self.journal.state.photos.is_empty() {
            return Ok(());
        }
        match p.phase {
            Phase::Down => {
                if let Some((_, i)) = self.strip.iter().find(|(r, _)| inside(p.at, *r)) {
                    return self.select(*i);
                }
                if self.crop && p.button == Button::Left && inside(p.at, self.rect) {
                    self.drag = Some((p.at, p.at));
                } else {
                    self.panning = true;
                }
            }
            Phase::Move => {
                if let Some((_, end)) = &mut self.drag {
                    *end = p.at;
                } else if self.panning {
                    self.viewport.pan(p.delta);
                }
            }
            Phase::Wheel => self.viewport.wheel(p, self.bounds),
            Phase::Up => {
                self.panning = false;
                if let Some((start, _)) = self.drag.take()
                    && (p.at[0] - start[0]).abs() > 4.
                    && (p.at[1] - start[1]).abs() > 4.
                {
                    let mut recipe = self.journal.state.current()?.recipe.clone();
                    let [x, y] = recipe.crop_point(start, self.rect);
                    let [r, b] = recipe.crop_point(p.at, self.rect);
                    recipe.crop = [x.min(r), y.min(b), x.max(r), y.max(b)];
                    self.commit_recipe(recipe)?;
                    self.crop = false;
                    self.reset_view();
                }
            }
        }
        Ok(())
    }

    fn export_batch(&mut self, path: &Path) -> Result<()> {
        let album = &self.journal.state;
        ensure!(!album.photos.is_empty(), "내보낼 사진을 먼저 추가하세요.");
        let mut zip = archive::Writer::create(path)?;
        let settings = &album.batch;
        let batch = self.batch.then_some(settings);
        let extension = if settings.format == "tiff16" {
            "tiff"
        } else {
            &settings.format
        };
        for (index, photo) in album.photos.iter().enumerate() {
            let source;
            let pixels = if let Some((key, current)) = &self.source
                && key == &photo.key
            {
                current
            } else {
                source = photo.decode()?;
                &source
            };
            let output = photo.encoded(pixels, batch, &settings.format, settings.quality)?;
            let stem = Path::new(&photo.name)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let prefix = if settings.prefix.is_empty() {
                String::new()
            } else {
                archive::safe_name(&settings.prefix)
            };
            let mut leaf = format!("{}{:03}_{}", prefix, index + 1, archive::safe_name(&stem));
            // Leave room for the extension in a single portable ZIP name,
            // including long Korean file names measured as UTF-8 bytes.
            leaf.truncate(leaf.floor_char_boundary(248));
            let name = format!("{leaf}.{extension}");
            zip.put(&name, &output, false)?;
        }
        zip.finish()
    }
}

impl Editor for Develop {
    fn extension(&self) -> &'static str {
        if self.batch { "fbatch" } else { "olight" }
    }
    fn revision(&self) -> u64 {
        self.journal.revision
    }
    fn can_undo(&self) -> bool {
        !self.journal.past.is_empty()
    }
    fn can_redo(&self) -> bool {
        !self.journal.future.is_empty()
    }

    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Undo | Event::Redo => {
                self.journal.restore(matches!(event, Event::Redo));
                self.reset_view();
            }
            Event::Files(_, paths) => self.import(paths, false)?,
            Event::Action(id) => self.action(&id)?,
            Event::Value(key, value) => self.field(&key, &value)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) if !k.ctrl && !k.alt => match k.key.as_str() {
                "left" => self.action("previous")?,
                "right" => self.action("next")?,
                "\\" => self.action("compare")?,
                "escape" => {
                    self.crop = false;
                    self.drag = None;
                    self.panning = false;
                }
                "0" | "1" | "2" | "3" | "4" | "5" if !self.journal.state.photos.is_empty() => {
                    self.field("rating", &k.key)?
                }
                _ => {}
            },
            _ => {}
        }
        Ok(())
    }

    fn view(&mut self, size: Size) -> Result<View> {
        let mut view = View {
            scene: Scene::new(SURFACE),
            ..View::default()
        };
        view.toolbar
            .push(Control::files("import", "사진 추가", true));
        let scene = &mut view.scene;
        self.accept_thumbnail();
        self.strip.clear();
        if self.batch {
            self.journal.state.batch.controls(&mut view.side);
        }
        if self.journal.state.photos.is_empty() {
            let (heading, detail) = if self.batch {
                (
                    "사진을 한 번에 변환하세요",
                    "크기와 보정을 설정하고 ZIP으로 저장합니다.",
                )
            } else {
                (
                    "RAW 사진 현상",
                    "원본을 보존하고 노출과 색, 구도를 조정합니다.",
                )
            };
            let x = (size.w * 0.5 - 160.).max(12.);
            scene.text([x, size.h * 0.39], heading, 24., INK);
            scene.text([x, size.h * 0.39 + 42.], detail, 14., SUBTLE);
            scene.text(
                [x, size.h * 0.39 + 74.],
                "사진을 여기로 끌어오거나 ‘사진 추가’를 누르세요.",
                14.,
                ACCENT,
            );
            view.side.push(Control::note(
                "DNG · CR2 · CR3 · NEF · ARW · RAF · ORF · RW2 · JPEG · TIFF · PNG 등".to_owned(),
            ));
            view.status = "사진을 추가하면 원본도 프로젝트 안에 저장됩니다.".into();
            return Ok(view);
        }
        view.toolbar.extend([
            Control::button("previous", "이전"),
            Control::button("next", "다음"),
            Control::choice("compare", "보정 전", self.before),
            Control::button("rotate", "90° 회전"),
            Control::button("mirror", "좌우 반전"),
            Control::choice("crop", "자르기", self.crop),
            Control::button("uncrop", "자르기 해제"),
            Control::button("fit", "화면 맞춤"),
        ]);
        let bottom = if size.h >= 250. { 104. } else { 0. };
        self.bounds = content(size, bottom);
        let edge = (size.w.max(size.h) * size.scale * self.viewport.zoom).clamp(180., 1800.) as u32;
        let image = self.preview(edge)?;
        let album = &self.journal.state;
        let photo = album.current()?;
        let (width, height) = photo.recipe.output_size(
            photo.width,
            photo.height,
            self.batch.then_some(&album.batch),
        );
        self.rect = self.viewport.rect(self.bounds, width, height);
        scene.image(self.rect, image.clone());
        if let Some(([x, y], [u, v])) = self.drag {
            scene.outline(
                [x.min(u), y.min(v), (x - u).abs(), (y - v).abs()],
                1.5,
                ACCENT,
            );
        }
        if size.w >= 430. && size.h >= 280. {
            raster::histogram(scene, &image, [size.w - 170., 12., 158., 67.]);
        }
        if self.before {
            scene.text([24., 24.], "보정 전", 16., ACCENT);
        }
        let count = album.photos.len();
        if bottom > 0. {
            let y = size.h - bottom;
            scene.rect([0., y, size.w, bottom], 0x161a20);
            let visible = ((size.w / 116.) as usize).clamp(1, 64).min(count);
            let start = album
                .selected
                .saturating_sub(visible / 2)
                .min(count - visible);
            let x0 = ((size.w - visible as f32 * 116.) * 0.5).max(0.);
            for (slot, index) in (start..start + visible).enumerate() {
                let p = &album.photos[index];
                let r = [x0 + slot as f32 * 116. + 3., y + 8., 110., 88.];
                self.strip.push((r, index));
                scene.rect(r, 0x272c33);
                if let Some(Some(image)) = self.previews.get(&p.key) {
                    scene.image(
                        fit(
                            [r[0] + 2., r[1] + 2., 106., 63.],
                            image.width() as f32 / image.height() as f32,
                        ),
                        image.clone(),
                    );
                } else {
                    scene.text(
                        [r[0] + 42., y + 33.],
                        format!("#{}", index + 1),
                        14.,
                        SUBTLE,
                    );
                }
                let selected = album.selected == index;
                if selected {
                    scene.outline(r, 2., ACCENT);
                }
                scene.text(
                    [r[0] + 5., y + 74.],
                    p.name.chars().take(12).collect::<String>(),
                    11.,
                    if selected { ACCENT } else { INK },
                );
            }
        }
        let side = &mut view.side;
        side.push(Control::section(&photo.name));
        side.push(Control::note(format!(
            "{} × {} → {} × {}",
            photo.width, photo.height, width, height
        )));
        if !self.batch {
            side.push(Control::field("rating", "별점 0–5", photo.rating));
            side.push(Control::button("duplicate", "가상 사본 만들기"));
            if count > 1 {
                side.push(Control::button("copy-all", "보정을 모두에 적용"));
            }
        } else {
            side.push(Control::note("아래 보정은 모든 사진에 적용됩니다."));
        }
        side.push(Control::button("remove", "목록에서 제거"));
        photo.recipe.tone.controls(side);
        side.push(Control::button("reset-all", "구도와 보정 초기화"));
        side.push(Control::section("현재 사진 내보내기"));
        raster::formats(side);
        side.push(Control::export("tiff16", "16비트 TIFF", "tiff"));
        side.push(Control::export("xmp", "보정값 XMP", "xmp"));
        if !self.batch {
            side.push(Control::export("zip", "모두 JPEG로 내보내기", "zip"));
        }
        let tip = if self.crop {
            "드래그하여 사진 영역 선택"
        } else {
            "휠 확대 · 드래그 이동 · ← → 사진 전환"
        };
        view.status = format!(
            "{} / {}    {}    {} × {}    {}",
            album.selected + 1,
            count,
            photo.name,
            width,
            height,
            tip
        );
        if self.schedule_thumbnail() {
            view.repaint_ms = Some(75);
        }
        Ok(view)
    }

    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let album = &self.journal.state;
        match format {
            "" => catalog::save(album, path),
            "zip" => self.export_batch(path),
            "xmp" => Ok(fs::write(path, album.current()?.xmp())?),
            _ => {
                let photo = album.current()?.clone();
                let settings = album.batch.clone();
                let batch = self.batch.then_some(&settings);
                let output =
                    photo.encoded(self.ensure_source()?, batch, format, settings.quality)?;
                Ok(fs::write(path, output)?)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::check::*;
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn batch_fit_rotate_export_and_reopen_without_touching_sources() -> Result<()> {
        let dir = tempdir()?;
        let a = dir.path().join("첫 번째.png");
        let b = dir.path().join("둘.png");
        let orig = png(&a, 110, 70)?;
        png(&b, 60, 90)?;
        let mut doc = Develop::open(true, None)?;
        doc.view(SIZE)?;
        doc.event(Event::Files("drop".into(), vec![a.clone(), b.clone()]))?;
        doc.event(field("width", "45"))?;
        doc.event(field("height", "0"))?;
        doc.event(action("output.png"))?;
        doc.event(field("prefix", "폴더/../"))?;
        doc.event(action("rotate"))?;
        let before = doc.revision();
        doc.event(field("tone.exposure", "1"))?;
        let after = doc.revision();
        assert_ne!(after, before);
        doc.event(Event::Undo)?;
        assert_eq!(doc.revision(), before);
        doc.event(Event::Redo)?;
        assert_eq!(doc.revision(), after);
        assert!(doc.event(field("tone.exposure", "nan")).is_err());
        assert_eq!(doc.revision(), after);
        let batch = dir.path().join("사진.fbatch");
        doc.write(&batch, "")?;
        assert_eq!(fs::read(&a)?, orig);
        fs::remove_file(&a)?;
        fs::remove_file(&b)?;
        let mut doc = Develop::open(true, Some(&batch))?;
        doc.view(SIZE)?;
        assert_eq!(doc.journal.state.photos.len(), 2);
        assert!(
            doc.journal
                .state
                .photos
                .iter()
                .all(|p| p.recipe.tone.exposure == 1. && p.recipe.rotate == 1)
        );
        let output = dir.path().join("결과.zip");
        doc.write(&output, "zip")?;
        let files = archive::unpack(&fs::read(output)?)?;
        assert_eq!(files.len(), 2);
        for ((key, data), expected) in files.iter().zip([(45, 71), (45, 30)]) {
            assert!(!key.contains('/') && key.ends_with(".png"));
            assert_eq!(raster::decode(data, "png")?.dimensions(), expected);
        }
        Ok(())
    }

    #[test]
    fn develop_preserves_virtual_copies_and_crops_independently() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("일몰.png");
        let orig = png(&path, 120, 80)?;
        let mut doc = Develop::open(false, Some(&path))?;
        doc.event(action("duplicate"))?;
        doc.event(action("rotate"))?;
        doc.event(action("mirror"))?;
        doc.event(field("rating", "5"))?;
        doc.event(action("preset.warm"))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        doc.event(action("crop"))?;
        doc.event(pointer(Phase::Down, [x + w * 0.25, y + h * 0.25]))?;
        doc.event(pointer(Phase::Up, [x + w * 0.75, y + h * 0.75]))?;
        let project = dir.path().join("film.olight");
        doc.write(&project, "")?;
        assert_eq!(fs::read(path)?, orig);
        let parts = archive::unpack(&fs::read(&project)?)?;
        assert_eq!(parts.len(), 2);
        assert!(parts.values().any(|bytes| bytes == &orig));
        let mut doc = Develop::open(false, Some(&project))?;
        assert_eq!(doc.journal.state.current()?.rating, 5);
        let out = dir.path().join("developed.png");
        doc.write(&out, "png")?;
        assert_eq!(image::image_dimensions(&out)?, (40, 60));
        let sidecar = dir.path().join("out.xmp");
        doc.write(&sidecar, "xmp")?;
        let xml = fs::read_to_string(sidecar)?;
        roxmltree::Document::parse(&xml)?;
        assert!(xml.contains("xmp:Rating=\"5\""));
        doc.event(action("previous"))?;
        doc.write(&out, "png")?;
        assert_eq!(fs::read(&out)?, orig);
        assert_eq!(doc.revision(), 0);
        Ok(())
    }

    #[test]
    fn develop_real_bayer_dng_with_16_bit_export() -> Result<()> {
        use craft_raw::{
            BlackLevel, Cfa, DngWriteOptions, RawData, RawFormat, RawImage, Rect as Crop,
        };
        let (w, h) = (96usize, 64usize);
        let raw = RawImage {
            format: RawFormat::Dng,
            width: w,
            height: h,
            cpp: 1,
            data: RawData::U16(
                (0..w * h)
                    .map(|n| (100 + 26 * (n % w) + 9 * (n / w)) as u16)
                    .collect(),
            ),
            cfa: Cfa::bayer("RGGB"),
            bits: 12,
            black: BlackLevel::uniform(64.),
            white: vec![4095.],
            active_area: Crop::new(0, 0, w, h),
            crop: Crop::default(),
            orientation: craft_raw::Orientation::Normal,
            color: Default::default(),
            wb_multipliers: Some([1., 1., 1.]),
            linearized: false,
            linearization_table: None,
            opcodes: Default::default(),
            camera: Default::default(),
            cinema: Default::default(),
            lens_metadata: Default::default(),
            level_sources: Default::default(),
            notices: Default::default(),
            pixel_aspect: 1.,
        };
        let bytes = craft_raw::write_dng(&raw, &DngWriteOptions::default())?;
        assert_eq!(
            raster::upright_dimensions(&bytes, "dng")?,
            Some((w as u32, h as u32))
        );
        let dir = tempdir()?;
        let input = dir.path().join("sensor.dng");
        fs::write(&input, &bytes)?;
        let mut doc = Develop::open(false, Some(&input))?;
        let original = doc.preview(160)?;
        assert!(original.get_pixel(10, 20)[1] < original.get_pixel(70, 20)[1]);
        doc.event(field("tone.exposure", "-1"))?;
        assert_ne!(original, doc.preview(160)?);
        let out = dir.path().join("developed.tiff");
        doc.write(&out, "tiff16")?;
        let result = image::open(out)?;
        assert_eq!(result.dimensions(), (96, 64));
        assert!(matches!(result, DynamicImage::ImageRgba16(_)));
        assert_eq!(fs::read(input)?, bytes);
        Ok(())
    }

    #[test]
    fn batch_decodes_only_selected_file_before_first_frame() -> Result<()> {
        let tmp = tempdir()?;
        let paths: Vec<_> = (0..4)
            .map(|i| tmp.path().join(format!("input-{i}.png")))
            .collect();
        for (i, path) in paths.iter().enumerate() {
            png(path, 48 + i as u32, 32)?;
        }
        let mut doc = Develop::open(true, None)?;
        doc.event(Event::Files("drop".into(), paths))?;
        assert_eq!(doc.previews.len(), 1);
        assert_eq!(doc.journal.state.photos[1].width, 49);
        let revision = doc.revision();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut view = doc.view(SIZE)?;
        assert!(view.repaint_ms.is_some());
        while view.repaint_ms.is_some() {
            ensure!(
                std::time::Instant::now() < deadline,
                "Filmstrip did not finish"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
            doc.event(Event::Tick)?;
            view = doc.view(SIZE)?;
        }
        assert_eq!(doc.previews.values().flatten().count(), 4);
        assert_eq!(doc.revision(), revision);
        Ok(())
    }
}
