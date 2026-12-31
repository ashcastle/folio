//! Non-destructive multi-photo development. Original bytes and adjustment
//! recipes are the model; only the selected source is kept fully decoded.
use super::*;
use camera::Tone;
use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Cursor, path::PathBuf};

mod catalog;
mod queue;

const LABELS: [(&str, &str, Color); 6] = [
    ("red", "빨강", 0xe75d5d),
    ("yellow", "노랑", 0xf2bf57),
    ("green", "초록", 0x55c689),
    ("blue", "파랑", 0x4e97e7),
    ("purple", "보라", 0xb98ae5),
    ("none", "분류 없음", 0x272c33),
];
// LightCraft's relative white balance scale uses 6500 K as the original.
const ILLUMINANTS: [(&str, &str, f32, f32); 7] = [
    ("asShot", "촬영 시 설정", 6500., 0.),
    ("daylight", "태양광", 5500., 10.),
    ("cloudy", "흐림", 6500., 10.),
    ("shade", "그늘", 7500., 10.),
    ("tungsten", "백열등", 2850., 0.),
    ("fluorescent", "형광등", 3800., 21.),
    ("flash", "플래시", 5500., 0.),
];

fn illuminant(name: &str) -> Option<(f32, f32)> {
    ILLUMINANTS
        .iter()
        .find(|i| i.0 == name)
        .map(|row| ((row.2 - 6500.) / 50., row.3))
}

fn white_balance(side: &mut Vec<Control>, current: &Tone, has_source: bool) {
    side.push(Control::section("화이트 밸런스"));
    if has_source {
        side.push(Control::button("wb-auto", "자동 화이트 밸런스"));
    }
    for (key, label, _, _) in ILLUMINANTS {
        side.push(Control::choice(
            format!("wb.{key}"),
            label,
            illuminant(key) == Some((current.temperature, current.tint)),
        ));
    }
}

const RATIOS: [(&str, f32); 7] = [
    ("1×1", 1.),
    ("4×5", 0.8),
    ("5×7", 5. / 7.),
    ("4×3", 4. / 3.),
    ("3×2", 1.5),
    ("16×9", 16. / 9.),
    ("9×16", 9. / 16.),
];

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Recipe {
    pub tone: Tone,
    pub rotate: u8,
    pub mirror: bool,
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
    fn validate(&self) -> Result<()> {
        self.tone.settings()?;
        let [l, t, r, b] = self.crop;
        ensure!(
            self.rotate < 4 && l >= 0. && t >= 0. && l < r && t < b && r <= 1. && b <= 1.,
            "사진 보정과 구도를 확인하세요."
        );
        Ok(())
    }
    pub(super) fn region(&self, w: u32, h: u32) -> [u32; 4] {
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
            let (bw, bh) = b
                .sizes
                .first()
                .map_or((b.width, b.height), |&edge| (edge, edge));
            if bw > 0 {
                scale = scale.min(bw as f64 / width as f64);
            }
            if bh > 0 {
                scale = scale.min(bh as f64 / height as f64);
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
        let fast = preview > 0 || batch.is_some_and(|b| b.fast);
        let mut image = raster::render(source, crop, (x, y), &self.tone, fast, sixteen)?;
        if batch.is_some_and(|b| b.cutout) {
            let mask = photo::background_mask(&image.to_rgba8());
            if let Ok(mask) = mask {
                if let Some(pixels) = image.as_mut_rgba8() {
                    for (p, m) in pixels.pixels_mut().zip(mask.pixels()) {
                        if m[0] == 0 {
                            p[3] = 0;
                        }
                    }
                } else if let Some(pixels) = image.as_mut_rgba16() {
                    for (p, m) in pixels.pixels_mut().zip(mask.pixels()) {
                        if m[0] == 0 {
                            p[3] = 0;
                        }
                    }
                }
            } else if preview == 0 {
                mask?;
            }
        }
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

    fn pick_white(&mut self, source: &DynamicImage, point: Point) -> Result<()> {
        let [u, v] = point;
        let (w, h) = source.dimensions();
        let x = ((u * w as f32) as u32).min(w - 1);
        let y = ((v * h as f32) as u32).min(h - 1);
        let mut rgb = [0f32; 3];
        for j in y.saturating_sub(1)..h.min(y + 2) {
            for i in x.saturating_sub(1)..w.min(x + 2) {
                let pixel = source.get_pixel(i, j);
                for k in 0..3 {
                    let c = pixel[k] as f32 / 255.;
                    rgb[k] += pixel[3] as f32
                        * if c <= 0.04045 {
                            c / 12.92
                        } else {
                            ((c + 0.055) / 1.055).powf(2.4)
                        };
                }
            }
        }
        self.balance(rgb)
    }

    fn balance(&mut self, [r, g, b]: [f32; 3]) -> Result<()> {
        ensure!(r.min(g).min(b) > 0., "중간 밝기의 회색을 선택하세요.");
        // Invert camera_raw::white_balance_gains in linear RGB.
        let t = ((b - r) / (b + r)).clamp(-0.35, 0.35);
        self.tone.temperature = (t / 0.35) * 100.;
        self.tone.tint =
            (400. * (1. - (r * (1. + t) + b * (1. - t)) / (2. * g))).clamp(-100., 100.);
        Ok(())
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
    fn picked(&self) -> bool {
        self.metadata["folio_pick"] == true
    }
    fn label(&self) -> &'static str {
        LABELS
            .iter()
            .find(|(key, _, _)| self.metadata["folio_label"] == *key)
            .map_or("none", |row| row.0)
    }
    fn skipped(&self) -> bool {
        self.metadata["folio_skip"] == true
    }

    fn decode(&self) -> Result<DynamicImage> {
        photo::decode(&self.original, &self.name)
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

    fn apply_xmp(&mut self, xml: &str) -> Result<()> {
        const CRS: &str = "http://ns.adobe.com/camera-raw-settings/1.0/";
        let doc = roxmltree::Document::parse(xml)?;
        let mut found = false;
        let recipe = &mut self.recipe;
        for node in doc.descendants().filter(|n| {
            n.has_tag_name(("http://www.w3.org/1999/02/22-rdf-syntax-ns#", "Description"))
        }) {
            let attrs = node
                .attributes()
                .map(|a| (a.namespace(), a.name(), a.value()));
            let fields = node
                .children()
                .filter(|n| n.is_element())
                .filter_map(|n| Some((n.tag_name().namespace(), n.tag_name().name(), n.text()?)));
            for (ns, key, v) in attrs.chain(fields) {
                match (ns, key) {
                    (Some("http://ns.adobe.com/xap/1.0/"), "Label") => {
                        if let Some((key, _, _)) = LABELS
                            .iter()
                            .find(|(key, _, _)| key.eq_ignore_ascii_case(v))
                        {
                            Arc::make_mut(&mut self.metadata)["folio_label"] = json!(key);
                        } else {
                            continue;
                        }
                    }
                    (Some("http://ns.adobe.com/xap/1.0/"), "Rating") => {
                        self.rating = integer(v, 0, 5)? as u8
                    }
                    (Some("http://ns.adobe.com/tiff/1.0/"), "Orientation") => {
                        let orientation = integer(v, 1, 8)?;
                        recipe.mirror = matches!(orientation, 2 | 4 | 5 | 7);
                        recipe.rotate = [0, 0, 0, 2, 2, 3, 1, 1, 3][orientation as usize];
                    }
                    (Some(CRS), "Temperature") => {
                        recipe.tone.temperature = (number(v, 1500., 11500.)? - 6500.) / 50.
                    }
                    (Some(CRS), key) => {
                        if let Some(i) = ["CropLeft", "CropTop", "CropRight", "CropBottom"]
                            .iter()
                            .position(|&k| k == key)
                        {
                            recipe.crop[i] = number(v, 0., 1.)?;
                        } else {
                            let field = match key {
                                "Exposure2012" => "exposure",
                                "Contrast2012" => "contrast",
                                "Highlights2012" => "highlights",
                                "Shadows2012" => "shadows",
                                "Whites2012" => "whites",
                                "Blacks2012" => "blacks",
                                "Tint" => "tint",
                                "Vibrance" => "vibrance",
                                "Saturation" => "saturation",
                                "Texture" => "texture",
                                "Clarity2012" => "clarity",
                                "Dehaze" => "dehaze",
                                "Sharpness" => "sharpen_amount",
                                "LuminanceSmoothing" => "noise_luminance",
                                "ColorNoiseReduction" => "noise_color",
                                "GrainAmount" => "grain_amount",
                                "PostCropVignetteAmount" => "vignette_amount",
                                "ParametricLights" => "curve_lights",
                                "ParametricDarks" => "curve_darks",
                                _ => continue,
                            };
                            recipe.tone.set(field, v)?;
                        }
                    }
                    _ => continue,
                }
                found = true;
            }
        }
        let [l, t, r, b] = recipe.crop;
        ensure!(
            found && l < r && t < b,
            "지원하는 XMP 보정값과 자르기 영역을 확인하세요."
        );
        Ok(())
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
        let label = self.label();
        let orientation = if self.recipe.mirror {
            [2, 7, 4, 5]
        } else {
            [1, 6, 3, 8]
        }[self.recipe.rotate as usize];
        format!(
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmp:Label="{label}" xmp:Rating="{rating}" tiff:Orientation="{orientation}" crs:HasSettings="True" crs:Exposure2012="{ev}" crs:Contrast2012="{c}" crs:Highlights2012="{hi}" crs:Shadows2012="{sh}" crs:Whites2012="{w}" crs:Blacks2012="{b}" crs:Vibrance="{v}" crs:Saturation="{sat}" crs:Temperature="{temp}" crs:Tint="{tint}" crs:CropLeft="{left}" crs:CropTop="{top}" crs:CropRight="{right}" crs:CropBottom="{bottom}" crs:Texture="{}" crs:Clarity2012="{}" crs:Dehaze="{}" crs:Sharpness="{}" crs:LuminanceSmoothing="{}" crs:ColorNoiseReduction="{}" crs:GrainAmount="{}" crs:PostCropVignetteAmount="{}" crs:ParametricLights="{}" crs:ParametricDarks="{}"/></rdf:RDF></x:xmpmeta>"#,
            s.texture,
            s.clarity,
            s.dehaze,
            s.sharpen_amount,
            s.noise_luminance,
            s.noise_color,
            s.grain_amount,
            s.vignette_amount,
            s.curve_lights,
            s.curve_darks
        )
    }

    fn encoded(
        &self,
        source: &DynamicImage,
        batch: Option<&Batch>,
        format: &str,
        quality: u8,
    ) -> Result<Vec<u8>> {
        if matches!(format, "pcraft" | "psd" | "ora") {
            let size = self
                .recipe
                .output_size(source.width(), source.height(), batch);
            return photo::convert(
                &self.original,
                &self.name,
                format,
                &self.recipe,
                size,
                batch.is_some_and(|b| b.cutout),
            );
        }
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
    recipe: Recipe,
    fast: bool,
    sidecars: bool,
    cutout: bool,
    sizes: Vec<u32>,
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
            recipe: Recipe::default(),
            fast: false,
            sidecars: false,
            cutout: false,
            sizes: vec![],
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
    fn sizes(value: &str) -> Result<Vec<u32>> {
        let mut sizes = Vec::new();
        for token in value
            .split(|c: char| c.is_whitespace() || matches!(c, ',' | '，'))
            .filter(|s| !s.is_empty())
        {
            let edge = if token == "원본" || token.eq_ignore_ascii_case("original") {
                0
            } else {
                ensure!(
                    token.bytes().all(|b| b.is_ascii_digit()),
                    "긴 변 크기를 확인하세요."
                );
                token.parse()?
            };
            if !sizes.contains(&edge) {
                sizes.push(edge);
            }
        }
        ensure!(
            value.trim().is_empty() || !sizes.is_empty(),
            "크기를 입력하세요."
        );
        Ok(sizes)
    }

    fn validate(&self) -> Result<()> {
        self.recipe.validate()?;
        ensure!(
            self.sizes.len() <= 4
                && self
                    .sizes
                    .iter()
                    .enumerate()
                    .all(|(i, &n)| (n == 0 || (8..=16384).contains(&n))
                        && !self.sizes[..i].contains(&n))
                && self.width <= 16384
                && self.height <= 16384
                && self.prefix.len() <= 240
                && (1..=100).contains(&self.quality)
                && matches!(
                    self.format.as_str(),
                    "jpg" | "png" | "webp" | "tiff" | "tiff16" | "psd" | "pcraft" | "ora"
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
        let sizes = self
            .sizes
            .iter()
            .map(|&n| {
                if n == 0 {
                    "원본".into()
                } else {
                    n.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        side.push(Control::field("sizes", "긴 변 px · 최대 4개", sizes));
        side.push(Control::note(
            "예: 원본, 1920, 640 · 첫 크기로 미리 보기. 비우면 아래 제한 사용",
        ));
        side.push(Control::field("width", "최대 너비 px", self.width));
        side.push(Control::field("height", "최대 높이 px", self.height));
        side.push(Control::choice("upscale", "작은 사진도 확대", self.upscale));
        side.push(Control::field("prefix", "파일명 앞에 추가", &self.prefix));
        for (fmt, title) in [
            ("jpg", "JPEG"),
            ("png", "PNG"),
            ("webp", "WebP"),
            ("psd", "Photoshop PSD"),
            ("pcraft", "PhotoCraft"),
            ("ora", "OpenRaster"),
            ("tiff", "TIFF"),
            ("tiff16", "16비트 TIFF"),
        ] {
            side.push(Control::choice(
                format!("output.{fmt}"),
                title,
                self.format == fmt,
            ));
        }
        side.push(Control::field("quality", "JPEG 품질", self.quality));
        if !matches!(self.format.as_str(), "psd" | "pcraft" | "ora") {
            side.push(Control::choice("batch-fast", "빠른 크기 변경", self.fast));
            side.push(Control::note(
                "평면 이미지에서 원본 EXIF 및 XMP를 제외합니다.",
            ));
        }
        side.push(Control::choice(
            "remove-background",
            "단색 배경 제거",
            self.cutout,
        ));
        side.push(Control::choice(
            "batch-xmp",
            "보정값 XMP도 저장",
            self.sidecars,
        ));
        side.push(Control::export(
            "batch-preset",
            "사진 없이 설정만 저장",
            "fbatch",
        ));
        side.push(Control::files(
            "batch-settings",
            "일괄 설정 불러오기",
            false,
        ));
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
    inspector: Inspector,
    journal: Journal<Album>,
    // Transient filmstrip targets. The active photo is the source, and
    // persistent pick flags/ratings are independent of this selection.
    targets: std::collections::BTreeSet<u64>,
    batch: bool,
    before: bool,
    split: bool,
    source: Option<(String, DynamicImage)>,
    previews: HashMap<String, Option<Image>>,
    pending: Option<std::sync::mpsc::Receiver<(String, Option<Image>)>>,
    cache: Option<Developed>,
    viewport: Viewport,
    bounds: Rect,
    rect: Rect,
    strip: Vec<(Rect, usize)>,
    clipboard: Option<Recipe>,
    picker: bool,
    advance: bool,
    failures: Vec<String>,
    queue: queue::Queue,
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
            inspector: Inspector::default(),
            journal: Journal::new(album),
            targets: Default::default(),
            batch,
            before: false,
            split: false,
            source: None,
            previews: HashMap::new(),
            pending: None,
            cache: None,
            viewport: Viewport::default(),
            bounds: [0.; 4],
            rect: [0.; 4],
            strip: vec![],
            clipboard: None,
            picker: false,
            advance: false,
            failures: vec![],
            queue: Default::default(),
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
        let mut failures = vec![];
        for (index, path) in paths.into_iter().enumerate() {
            let previous = total;
            let imported = (|| -> Result<Entry> {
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
                    next.current()
                        .map(|p| p.recipe.clone())
                        .unwrap_or_else(|_| next.batch.recipe.clone())
                } else if first == 0 {
                    next.batch.recipe.clone()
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
                let size = if index + 1 == count || photo::layered(&entry.name) {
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
                Ok(entry)
            })();
            match imported {
                Ok(entry) => next.photos.push(entry),
                Err(e) if self.batch && !initial => {
                    total = previous;
                    failures.push(format!("{} · {e}", archive::name(&path)));
                }
                Err(e) => return Err(e),
            }
        }
        // A rejected final input leaves only header probes. Select a decodable source.
        while last.is_none() && next.photos.len() > first {
            let photo = next.photos.last().unwrap();
            match photo.decode() {
                Ok(image) => last = Some((photo.key.clone(), image)),
                Err(e) => {
                    failures.push(e.to_string());
                    next.photos.pop();
                }
            }
        }
        if next.photos.len() == first {
            bail!(
                "{}",
                failures
                    .first()
                    .map(String::as_str)
                    .unwrap_or("사진을 읽을 수 없습니다.")
            );
        }
        if !self.batch {
            next.batch.recipe = Recipe::default();
        }
        self.failures = failures;
        next.selected = next.photos.len() - 1;
        if initial {
            self.journal = Journal::new(next);
        } else {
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
        self.split = false;
        self.picker = false;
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
        self.targets.clear();
        Ok(())
    }

    fn commit_recipe(&mut self, recipe: Recipe) -> Result<()> {
        recipe.validate()?;
        if self.journal.state.photos.is_empty() {
            if self.journal.state.batch.recipe != recipe {
                self.journal.begin(0);
                self.journal.state.batch.recipe = recipe;
            }
            return Ok(());
        }
        let current = self.journal.state.current()?;
        if current.recipe != recipe {
            let mut next = self.journal.state.clone();
            if self.batch {
                next.batch.recipe = recipe.clone();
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
        if self.inspector.open(id) {
            return Ok(());
        }
        if !self.batch
            && let Some(value) = id.strip_prefix("rating.")
        {
            self.field("rating", value)?;
            if self.advance {
                self.action("next")?;
            }
            return Ok(());
        }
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
        if matches!(
            id,
            "upscale" | "batch-fast" | "batch-xmp" | "remove-background"
        ) {
            self.journal.begin(0);
            let b = &mut self.journal.state.batch;
            match id {
                "upscale" => b.upscale ^= true,
                "batch-fast" => b.fast ^= true,
                "remove-background" => b.cutout ^= true,
                _ => b.sidecars ^= true,
            }
            return Ok(());
        }
        if let Some(key) = id.strip_prefix("wb.") {
            let mut recipe = album
                .current()
                .map(|e| &e.recipe)
                .unwrap_or(&album.batch.recipe)
                .clone();
            (recipe.tone.temperature, recipe.tone.tint) =
                illuminant(key).context("광원을 확인하세요.")?;
            return self.commit_recipe(recipe);
        }
        if count == 0 {
            if let Some(preset) = id.strip_prefix("preset.") {
                let mut recipe = album.batch.recipe.clone();
                recipe.tone.preset(preset, None)?;
                self.commit_recipe(recipe)?;
            }
            return Ok(());
        }
        let selected = album.selected;
        let entry = album.current()?;
        let mut recipe = entry.recipe.clone();
        match id {
            "select-all" if !self.batch => {
                self.targets = album
                    .photos
                    .iter()
                    .filter(|p| p.id != entry.id)
                    .map(|p| p.id)
                    .collect();
                return Ok(());
            }
            "select-none" => {
                self.targets.clear();
                return Ok(());
            }
            "pick" if !self.batch => {
                let value = !entry.picked();
                self.journal.begin(0);
                Arc::make_mut(&mut self.journal.state.photos[selected].metadata)["folio_pick"] =
                    json!(value);
                return Ok(());
            }
            "next-picked" => {
                let next = (1..=count)
                    .map(|n| (selected + n) % count)
                    .find(|&i| album.photos[i].picked())
                    .context("선택 표시된 사진이 없습니다.")?;
                return self.select(next);
            }
            _ if id.starts_with("label.") => {
                let label = &id[6..];
                ensure!(
                    LABELS.iter().any(|row| row.0 == label),
                    "색상 분류를 확인하세요."
                );
                if label != entry.label() {
                    self.journal.begin(0);
                    Arc::make_mut(&mut self.journal.state.photos[selected].metadata)["folio_label"] =
                        json!(label);
                }
                return Ok(());
            }
            _ if id.starts_with("ratio.") => {
                let (_, mut aspect) = *RATIOS
                    .get(id[6..].parse::<usize>()?)
                    .context("사진 비율을 확인하세요.")?;
                if recipe.rotate % 2 == 1 {
                    aspect = 1. / aspect;
                }
                let (w, h) = (entry.width as f32, entry.height as f32);
                let x = (1. - (h * aspect / w).min(1.)) * 0.5;
                let y = (1. - (w / aspect / h).min(1.)) * 0.5;
                recipe.crop = [x, y, 1. - x, 1. - y];
                self.crop = false;
            }
            "actual" => {
                let (w, h) = recipe.output_size(
                    entry.width,
                    entry.height,
                    self.batch.then_some(&album.batch),
                );
                self.viewport = Viewport::default();
                self.viewport.zoom = w as f32 / self.viewport.rect(self.bounds, w, h)[2];
            }
            "rotate-left" => recipe.rotate = (recipe.rotate + 3) % 4,
            "version-save" | "balance" if !self.batch => {
                let mut versions = entry.metadata["folio_versions"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                ensure!(
                    versions.len() < 32,
                    "보정 버전은 사진마다 32개까지 저장할 수 있습니다."
                );
                versions.push(serde_json::to_value(recipe)?);
                self.journal.begin(0);
                let photo = &mut self.journal.state.photos[selected];
                Arc::make_mut(&mut photo.metadata)["folio_versions"] = Value::Array(versions);
                self.inspector.0 = "versions".into();
                if id == "balance" {
                    let tone = &mut photo.recipe.tone;
                    tone.exposure = 0.2;
                    tone.contrast = 10.;
                    tone.highlights = -25.;
                    tone.shadows = 20.;
                    tone.vibrance = 10.;
                    tone.clarity = 5.;
                    self.before = false;
                }
                return Ok(());
            }
            _ if id.starts_with("version.") => {
                let i = id[8..].parse::<usize>()?;
                recipe = serde_json::from_value(entry.metadata["folio_versions"][i].clone())?;
                recipe.validate()?;
            }
            "develop.copy" => self.clipboard = Some(recipe.clone()),
            "develop.paste" => {
                recipe = self.clipboard.clone().context("먼저 보정을 복사하세요.")?
            }
            "exposure-up" | "exposure-down" => {
                let delta = if id == "exposure-up" {
                    1. / 3.
                } else {
                    -1. / 3.
                };
                recipe.tone.exposure = (recipe.tone.exposure + delta).clamp(-5., 5.);
            }
            "wb-auto" => {
                let img = self.ensure_source()?.thumbnail(384, 384).into_rgba8();
                let mut avg = [0.; 3];
                for p in img
                    .pixels()
                    .filter(|p| p[3] > 0 && p[0].max(p[1]).max(p[2]) < 252)
                {
                    for i in 0..3 {
                        avg[i] +=
                            texturecraft_texel::srgb_to_linear(p[i] as f32 / 255.) * p[3] as f32;
                    }
                }
                recipe.balance(avg)?;
            }
            "wb-picker" => {
                self.inspector.0 = "wb".into();
                self.picker ^= true;
                self.crop = false;
                self.drag = None;
            }
            "advance" => self.advance ^= true,
            "skip" if self.batch => {
                let skip = !entry.skipped();
                self.journal.begin(0);
                Arc::make_mut(&mut self.journal.state.photos[selected].metadata)["folio_skip"] =
                    json!(skip);
                return Ok(());
            }
            "clear" if self.batch => {
                let bytes = album.photos.iter().map(|p| p.original.len()).sum();
                self.journal.begin(bytes);
                self.journal.state.photos.clear();
                self.journal.state.selected = 0;
                self.source = None;
                self.failures.clear();
                self.reset_view();
                return Ok(());
            }
            "previous" => return self.select((selected + count - 1) % count),
            "next" => return self.select((selected + 1) % count),
            "compare" => {
                self.before ^= true;
                self.split = false;
                self.cache = None;
            }
            "split" => {
                self.before = false;
                self.split ^= true;
                self.cache = None;
            }
            "fit" => self.viewport = Viewport::default(),
            "crop" => {
                self.inspector.0 = "crop".into();
                self.picker = false;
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
            "copy-all" | "copy-picked" | "sync-selected" => {
                let mut next = album.clone();
                let mut changed = false;
                for photo in &mut next.photos {
                    let apply = match id {
                        "copy-all" => true,
                        "copy-picked" => photo.picked(),
                        _ => self.targets.contains(&photo.id),
                    };
                    if apply && photo.recipe != recipe {
                        photo.recipe = recipe.clone();
                        changed = true;
                    }
                }
                if changed {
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
            let album = &self.journal.state;
            let mut recipe = album
                .current()
                .map(|e| &e.recipe)
                .unwrap_or(&album.batch.recipe)
                .clone();
            recipe.tone.set(prop, value)?;
            return self.commit_recipe(recipe);
        }
        let mut next = self.journal.state.clone();
        if let Some(i) = key.strip_prefix("version-name.") {
            let value = value.trim();
            ensure!(
                value.len() <= 180 && !value.chars().any(char::is_control),
                "버전 이름은 180바이트까지 입력하세요."
            );
            let index = i.parse::<usize>()?;
            let photo = next
                .photos
                .get_mut(next.selected)
                .context("사진을 선택하세요.")?;
            let record = Arc::make_mut(&mut photo.metadata)["folio_versions"]
                .get_mut(index)
                .and_then(Value::as_object_mut)
                .context("버전을 다시 선택하세요.")?;
            record.insert("name".into(), json!(value));
            self.journal.commit(next, 0);
            return Ok(());
        }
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
            "sizes" => next.batch.sizes = Batch::sizes(value)?,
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
        let mut pixels = recipe
            .render(self.ensure_source()?, batch.as_ref(), edge, false)?
            .into_rgba8();
        if self.split {
            recipe.tone = Tone::default();
            let before = recipe
                .render(self.ensure_source()?, batch.as_ref(), edge, false)?
                .into_rgba8();
            let mid = pixels.width() / 2;
            for (row, src) in pixels.rows_mut().zip(before.rows()) {
                for (dst, p) in row.take(mid as usize).zip(src) {
                    *dst = *p;
                }
            }
        }
        let image = Arc::new(pixels);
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
                if let Some(&(_, i)) = self.strip.iter().find(|(r, _)| inside(p.at, *r)) {
                    let album = &self.journal.state;
                    if !self.batch
                        && (p.ctrl || p.shift)
                        && let Some(photo) = album.photos.get(i)
                    {
                        let anchor = album.selected;
                        if p.shift {
                            if !p.ctrl {
                                self.targets.clear();
                            }
                            let selected = &album.photos[anchor.min(i)..=anchor.max(i)];
                            self.targets.extend(
                                selected
                                    .iter()
                                    .filter(|other| other.id != album.photos[anchor].id)
                                    .map(|other| other.id),
                            );
                        } else if i != anchor && !self.targets.insert(photo.id) {
                            self.targets.remove(&photo.id);
                        }
                        return Ok(());
                    }
                    return self.select(i);
                }
                if self.picker && p.button == Button::Left && inside(p.at, self.rect) {
                    let mut recipe = self.journal.state.current()?.recipe.clone();
                    let point = recipe.crop_point(p.at, self.rect);
                    recipe.pick_white(self.ensure_source()?, point)?;
                    self.picker = false;
                    self.before = false;
                    return self.commit_recipe(recipe);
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
}

impl Editor for Develop {
    fn export_warning(&self) -> Option<&'static str> {
        match self.queue {
            queue::Queue::Running(..) => {
                Some("지금 닫으면 일괄 변환이 중단되고 결과가 사라집니다.")
            }
            queue::Queue::Ready(..) => {
                Some("아직 ZIP을 저장하지 않았습니다. 닫으면 변환 결과가 사라집니다.")
            }
            _ => None,
        }
    }
    fn export_published(&mut self, format: &str) {
        if format == "zip" && matches!(self.queue, queue::Queue::Ready(..)) {
            self.queue = queue::Queue::Notice("ZIP을 저장했습니다.".into());
        }
    }
    fn extension(&self) -> &'static str {
        if self.batch { "fbatch" } else { "olight" }
    }
    fn revision(&self) -> u64 {
        self.journal.revision
    }
    fn can_undo(&self) -> bool {
        !self.queue.locked() && !self.journal.past.is_empty()
    }
    fn can_redo(&self) -> bool {
        !self.queue.locked() && !self.journal.future.is_empty()
    }

    fn event(&mut self, event: Event) -> Result<()> {
        if self.queue.locked() {
            return self.queue.event(event);
        }
        let revision = self.revision();
        let anchor = self.journal.state.selected;
        let count = self.journal.state.photos.len();
        match event {
            Event::Action(id) if id == "batch-run" => {
                self.queue.start(&self.journal.state, self.batch)?;
                self.drag = None;
                self.panning = false;
            }
            Event::Undo | Event::Redo => {
                self.journal.restore(matches!(event, Event::Redo));
                self.reset_view();
            }
            Event::Files(id, paths) if id == "batch-settings" && self.batch => {
                if let Some(path) = paths.first() {
                    let preset = catalog::open(&archive::read(path)?)?;
                    let mut next = self.journal.state.clone();
                    next.batch = preset.batch;
                    if let Some(photo) = preset.photos.get(preset.selected) {
                        next.batch.recipe = photo.recipe.clone();
                    }
                    for entry in &mut next.photos {
                        entry.recipe = next.batch.recipe.clone();
                    }
                    self.journal.commit(next, 0);
                    self.reset_view();
                }
            }
            Event::Files(id, paths) if id == "import-xmp" => {
                let Some(path) = paths.first() else {
                    return Ok(());
                };
                let meta = fs::metadata(path)?;
                ensure!(
                    meta.is_file() && meta.len() <= 4 * MIB as u64,
                    "XMP 파일이 너무 큽니다."
                );
                let mut next = self.journal.state.clone();
                let current = next.current()?;
                let mut photo = current.clone();
                photo.apply_xmp(&fs::read_to_string(path)?)?;
                if self.batch {
                    self.commit_recipe(photo.recipe)?;
                } else if photo.recipe != current.recipe
                    || photo.rating != current.rating
                    || photo.label() != current.label()
                {
                    next.photos[next.selected] = photo;
                    self.journal.commit(next, 0);
                    self.reset_view();
                }
            }
            Event::Files(_, paths) => self.import(paths, false)?,
            Event::Action(id) => self.action(&id)?,
            Event::Value(key, value) => self.field(&key, &value)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) if !self.batch && k.ctrl && !k.alt && k.key == "a" => {
                self.action("select-all")?
            }
            Event::Key(k) if !k.ctrl && !k.alt => match k.key.as_str() {
                "p" if !self.batch => self.action("pick")?,
                "left" => self.action("previous")?,
                "right" => self.action("next")?,
                "\\" => self.action("compare")?,
                "escape" => {
                    self.targets.clear();
                    self.picker = false;
                    self.crop = false;
                    self.drag = None;
                    self.panning = false;
                }
                "0" | "1" | "2" | "3" | "4" | "5"
                    if !self.batch && !self.journal.state.photos.is_empty() =>
                {
                    self.action(&format!("rating.{}", k.key))?;
                }
                _ => {}
            },
            _ => {}
        }
        if count != self.journal.state.photos.len() || anchor != self.journal.state.selected {
            self.targets.clear();
        }
        if self.revision() != revision && matches!(self.queue, queue::Queue::Notice(_)) {
            self.queue = Default::default();
        }
        Ok(())
    }

    fn view(&mut self, size: Size) -> Result<View> {
        let mut view = View {
            scene: Scene::new(SURFACE),
            ..View::default()
        };
        if self.queue.locked() {
            self.queue.progress(&mut view, size);
            return Ok(view);
        }
        view.toolbar
            .push(Control::files("import", "사진 추가", true));
        let scene = &mut view.scene;
        self.accept_thumbnail();
        self.strip.clear();
        if self.batch {
            let batch = &self.journal.state.batch;
            view.toolbar.extend([
                Control::files("batch-settings", "설정 불러오기", false),
                Control::export("batch-preset", "설정 저장", "fbatch"),
                Control::choice("output.jpg", "JPEG", batch.format == "jpg"),
                Control::choice("output.png", "PNG", batch.format == "png"),
                Control::choice("output.webp", "WebP", batch.format == "webp"),
                Control::choice("remove-background", "배경 제거", batch.cutout),
            ]);
            batch.controls(&mut view.side);
        }
        if self.journal.state.photos.is_empty() {
            let adjust = view.side.len();
            view.side
                .push(Control::section("가져올 사진에 적용할 보정"));
            for (key, title) in [
                ("warm", "따뜻하게"),
                ("cool", "차갑게"),
                ("mono", "흑백 필름"),
                ("landscape", "풍경"),
                ("reset", "보정 초기화"),
            ] {
                view.toolbar
                    .push(Control::button(format!("preset.{key}"), title));
            }
            let tone = &self.journal.state.batch.recipe.tone;
            white_balance(&mut view.side, tone, false);
            tone.fields(&mut view.side);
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
            let mut groups = vec![("panel.adjust", "보정", adjust)];
            if self.batch {
                groups.push(("panel.size", "출력 설정", 0));
            }
            self.inspector
                .show(&mut view.toolbar, &mut view.side, 1, &groups);
            view.status = "사진을 추가하면 원본도 프로젝트 안에 저장됩니다.".into();
            return Ok(view);
        }
        view.toolbar.extend([
            Control::button("previous", "이전"),
            Control::button("next", "다음"),
            Control::choice("compare", "보정 전", self.before),
            Control::choice("split", "전후 비교", self.split),
            Control::button("rotate-left", "왼쪽 90°"),
            Control::button("rotate", "오른쪽 90°"),
            Control::button("mirror", "좌우 반전"),
            Control::panel("crop", "자르기", self.crop),
            Control::button("uncrop", "자르기 해제"),
            Control::button("fit", "화면 맞춤"),
            Control::button("actual", "100%"),
            Control::button("preset.auto", "자동 보정"),
            Control::button("exposure-down", "노출 −⅓ EV"),
            Control::button("exposure-up", "노출 +⅓ EV"),
            Control::button("preset.mono", "흑백 필름"),
            Control::button("preset.reset", "보정 초기화"),
            Control::panel("wb-picker", "화이트 밸런스", self.picker),
            Control::files("import-xmp", "XMP 가져오기", false),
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
        if self.split {
            let [x, y, w, h] = self.rect;
            scene.line([x + w / 2., y], [x + w / 2., y + h], 1.5, INK);
            scene.text([24., 24.], "왼쪽 원본 · 오른쪽 보정", 14., ACCENT);
        }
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
                if !self.batch {
                    if let Some((_, _, c)) = LABELS.iter().find(|(key, _, _)| *key == p.label()) {
                        scene.rect([r[0], r[1] + r[3] - 4., r[2], 4.], *c);
                    }
                    if p.picked() {
                        scene.text([r[0] + 86., y + 12.], "✓", 15., ACCENT);
                    }
                }
                if self.batch && p.skipped() {
                    scene.text([r[0] + 5., y + 12.], "제외", 13., ACCENT);
                } else if !self.batch && p.rating > 0 {
                    scene.text(
                        [r[0] + 5., y + 12.],
                        "★".repeat(p.rating as usize),
                        12.,
                        ACCENT,
                    );
                }
                let selected = album.selected == index;
                if selected {
                    scene.outline(r, 2., ACCENT);
                } else if self.targets.contains(&p.id) {
                    scene.outline(r, 2., 0xffc568);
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
        let rating = side.len();
        let mut version_group = 0;
        side.push(Control::section(&photo.name));
        side.push(Control::note(format!(
            "{} × {} → {} × {}",
            photo.width, photo.height, width, height
        )));
        if !self.batch {
            if count > 1 {
                side.push(Control::note(
                    "기준 사진에서 Ctrl/⌘ 클릭으로 대상 추가 · Shift 클릭으로 구간 선택",
                ));
                side.push(Control::button("select-all", "모든 사진 선택"));
                if !self.targets.is_empty() {
                    let title = format!("선택한 {}장에 보정 동기화", self.targets.len());
                    side.push(Control::button("sync-selected", &title));
                    side.push(Control::button("select-none", "추가 선택 해제"));
                    view.toolbar
                        .insert(1, Control::button("sync-selected", title));
                }
            }
            view.toolbar.extend([
                Control::choice("pick", "선택 표시", photo.picked()),
                Control::button("duplicate", "가상 사본"),
                Control::panel("version-save", "버전 저장", false),
                Control::button("develop.copy", "보정 복사"),
            ]);
            if self.inspector.0 == "panel.adjust" {
                view.toolbar
                    .push(Control::button("balance", "버전 저장 후 보정"));
            }
            if self.clipboard.is_some() {
                view.toolbar
                    .push(Control::button("develop.paste", "보정 붙여넣기"));
            }
            side.push(Control::field("rating", "별점 0–5", photo.rating));
            if self.inspector.0 == "panel.rating" {
                for n in 0..=5 {
                    side.push(Control::choice(
                        format!("rating.{n}"),
                        if n == 0 {
                            "별점 지우기".to_owned()
                        } else {
                            format!("{n}점  {}", "★".repeat(n as usize))
                        },
                        n == photo.rating,
                    ));
                }
            }
            side.push(Control::choice(
                "advance",
                "버튼·숫자 키로 별점 후 다음 사진",
                self.advance,
            ));
            side.push(Control::choice("pick", "선택 표시 · P", photo.picked()));
            if album.photos.iter().any(Entry::picked) {
                side.push(Control::button("next-picked", "다음 표시 사진"));
                side.push(Control::button("copy-picked", "표시한 사진에 보정 동기화"));
            }
            for (key, name, _) in LABELS {
                side.push(Control::choice(
                    format!("label.{key}"),
                    name,
                    photo.label() == key,
                ));
            }
            side.push(Control::button("develop.copy", "보정과 구도 복사"));
            if self.clipboard.is_some() {
                side.push(Control::button("develop.paste", "보정과 구도 붙여넣기"));
            }
            side.push(Control::choice(
                "wb-picker",
                "화이트 밸런스 스포이드",
                self.picker,
            ));

            side.push(Control::button("duplicate", "가상 사본 만들기"));
            version_group = side.len();
            side.push(Control::section("보정 버전"));
            side.push(Control::button("version-save", "현재 보정 버전 저장"));
            if let Some(versions) = photo.metadata["folio_versions"].as_array() {
                for (i, v) in versions.iter().enumerate().take(32).rev() {
                    side.push(Control::field(
                        format!("version-name.{i}"),
                        format!("버전 {} 이름", i + 1),
                        v["name"].as_str().unwrap_or_default(),
                    ));
                    side.push(Control::button(
                        format!("version.{i}"),
                        format!("보정 버전 {} 복원", i + 1),
                    ));
                }
            }
            if count > 1 {
                side.push(Control::button("copy-all", "보정을 모두에 적용"));
            }
        } else {
            view.toolbar
                .push(Control::choice("skip", "변환 제외", photo.skipped()));
            let n = album.photos.iter().filter(|p| !p.skipped()).count();
            side.push(Control::choice(
                "skip",
                "ZIP에서 이 사진 제외",
                photo.skipped(),
            ));
            side.push(Control::note(format!(
                "{n}장 → {}개",
                n * album.batch.sizes.len().max(1)
            )));
            if let Some(error) = self.failures.first() {
                side.push(Control::note(format!(
                    "{}장 가져오기 실패 · {error}",
                    self.failures.len()
                )));
            }
            side.push(Control::button("clear", "목록 비우기"));
            side.push(Control::note("아래 보정은 모든 사진에 적용됩니다."));
        }
        let wb = side.len();
        white_balance(side, &photo.recipe.tone, true);
        side.push(Control::files("import-xmp", "XMP 보정 가져오기", false));
        side.push(Control::button("remove", "목록에서 제거"));
        let adjust = side.len();
        photo.recipe.tone.controls(side);
        if !self.batch {
            side.insert(
                adjust + 1,
                Control::button("balance", "버전 저장 후 밝기·색감 보정"),
            );
        }
        side.push(Control::button("reset-all", "구도와 보정 초기화"));
        let crop = side.len();
        side.push(Control::section("원본 중심 기준 자르기"));
        for (i, (name, _)) in RATIOS.iter().enumerate() {
            side.push(Control::button(format!("ratio.{i}"), *name));
        }
        let export = side.len();
        side.push(Control::section("현재 사진 내보내기"));
        raster::formats(side);
        side.push(Control::export("tiff16", "16비트 TIFF", "tiff"));
        side.push(Control::export("xmp", "보정값 XMP", "xmp"));

        let tip = if self.picker {
            "회색 부분 클릭 · Esc 취소"
        } else if self.crop {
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
        let group = if self.batch {
            ("panel.size", "출력 설정", 0)
        } else {
            ("panel.rating", "별점·분류", rating)
        };
        self.inspector.show(
            &mut view.toolbar,
            side,
            1,
            &[
                group,
                ("panel.adjust", "보정", adjust),
                ("panel.export", "사진 내보내기", export),
                ("versions", "", version_group),
                ("wb", "", wb),
                ("crop", "", crop),
            ],
        );
        let count = view.toolbar.len();
        self.queue.controls(&mut view);
        // Keep Run next to Import, even on narrow screens.
        let buttons = view.toolbar.len() - count;
        view.toolbar[1..].rotate_right(buttons);
        Ok(view)
    }

    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let album = &self.journal.state;
        match format {
            "" => catalog::save(album, path),
            "batch-preset" => {
                let mut preset = Album {
                    batch: album.batch.clone(),
                    ..Default::default()
                };
                if let Ok(entry) = album.current() {
                    preset.batch.recipe = entry.recipe.clone();
                }
                catalog::save(&preset, path)
            }
            "zip" => {
                if !self.queue.save(path)? {
                    album.export_batch(
                        self.batch,
                        self.source.as_ref(),
                        archive::Writer::create(path)?,
                        |_, _| Ok(()),
                    )?;
                }
                Ok(())
            }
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
    fn light_and_batch_offer_source_independent_balance_before_import() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("first.png");
        png(&path, 18, 12)?;
        for batch in [false, true] {
            let mut doc = Develop::open(batch, None)?;
            doc.event(action("panel.adjust"))?;
            let side = doc.view(SIZE)?.side;
            assert!(
                !side
                    .iter()
                    .any(|c| matches!(c, Control::Button { id, .. } if id == "wb-auto"))
            );
            for (key, _, _, _) in ILLUMINANTS {
                let command = format!("wb.{key}");
                assert!(
                    side.iter()
                        .any(|c| matches!(c, Control::Button { id, .. } if id == &command))
                );
                doc.event(action(&command))?;
                let tone = &doc.journal.state.batch.recipe.tone;
                assert_eq!(Some((tone.temperature, tone.tint)), illuminant(key));
            }
            doc.event(action("wb.fluorescent"))?;
            doc.event(Event::Files(
                "import".into(),
                vec![path.clone(), path.clone()],
            ))?;
            for entry in &doc.journal.state.photos {
                let tone = &entry.recipe.tone;
                assert_eq!((tone.temperature, tone.tint), (-54., 21.));
            }
            assert!(doc.view(SIZE)?.side.iter().any(
                |c| matches!(c, Control::Button { id, active: true, .. } if id == "wb.fluorescent")
            ));
        }
        Ok(())
    }

    #[test]
    fn background_batch_cancels_and_reuses_layered_settings() -> Result<()> {
        let dir = tempdir()?;
        let path = |name: &str| dir.path().join(name);
        let input = path("a.png");
        png(&input, 40, 20)?;
        let mut editor = photo::Photo::open(Some(&input))?;
        editor.event(action("new-layer"))?;
        editor.event(action("mask-add"))?;
        let layered = path("two.pcraft");
        editor.write(&layered, "")?;
        let mut doc = Develop::open(true, Some(&layered))?;
        doc.event(action("rotate-left"))?;
        doc.event(action("batch-xmp"))?;
        doc.event(action("output.pcraft"))?;
        doc.event(field("sizes", "Original, 16"))?;
        let preset = path("settings.fbatch");
        doc.write(&preset, "batch-preset")?;
        let mut doc = Develop::open(true, Some(&preset))?;
        assert!(doc.journal.state.photos.is_empty());
        doc.event(Event::Files("import".into(), vec![layered]))?;
        doc.event(action("batch-run"))?;
        let revision = doc.revision();
        assert!(doc.event(action("output.png")).is_err());
        assert!(doc.event(Event::Undo).is_err());
        assert!(!doc.can_undo());
        let running = doc.view(SIZE)?;
        assert!(
            running
                .toolbar
                .iter()
                .any(|c| matches!(c, Control::Button { id, .. } if id == "batch-cancel"))
        );
        assert_eq!(doc.revision(), revision);
        doc.event(action("batch-cancel"))?;
        assert!(matches!(doc.queue, queue::Queue::Notice(_)));
        doc.event(action("batch-run"))?;
        let limit = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while matches!(doc.queue, queue::Queue::Running(..)) {
            ensure!(std::time::Instant::now() < limit, "batch timeout");
            std::thread::sleep(std::time::Duration::from_millis(5));
            doc.event(Event::Tick)?;
        }
        assert!(matches!(doc.queue, queue::Queue::Ready(..)));
        for edit in [
            action("output.png"),
            field("prefix", "new"),
            action("clear"),
            action("batch-run"),
        ] {
            assert!(doc.event(edit).is_err());
        }
        doc.event(action("batch-discard"))?;
        doc.event(action("batch-reset"))?;
        assert!(
            doc.view(SIZE)?
                .toolbar
                .iter()
                .any(|c| matches!(c, Control::Button {id, ..} if id == "batch-discard"))
        );
        doc.event(action("batch-keep"))?;
        assert!(doc.write(dir.path(), "zip").is_err());
        assert!(
            doc.view(SIZE)?
                .toolbar
                .iter()
                .any(|c| matches!(c, Control::Export {id, ..} if id == "zip"))
        );
        assert_eq!(doc.revision(), revision);
        let zip = path("two.zip");
        doc.write(&zip, "zip")?;
        let files = archive::unpack(&fs::read(zip)?)?;
        assert!(files.contains_key("XMP/001_two.xmp"));
        let result = path("out.pcraft");
        fs::write(&result, &files["16px/001_two.pcraft"])?;
        let mut editor = photo::Photo::open(Some(&result))?;
        editor.event(action("layer.1"))?;
        editor.event(action("mask-edit"))?;
        editor.write(&input, "png")?;
        assert_eq!(image::image_dimensions(&input)?, (8, 16));
        doc.event(action("batch-reset"))?;
        doc.event(action("batch-discard"))?;
        assert!(matches!(doc.queue, queue::Queue::Idle));
        doc.event(field("prefix", "edit"))?;
        assert_ne!(doc.revision(), revision);
        Ok(())
    }
    #[test]
    fn filmstrip_sync_uses_selection_not_flags_and_balance_is_reversible() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("roll.png");
        png(&path, 20, 10)?;
        let mut doc = Develop::open(false, Some(&path))?;
        doc.event(action("pick"))?;
        doc.event(Event::Files("import".into(), vec![path.clone(), path]))?;
        doc.event(field("tone.tint", "17"))?;
        doc.event(action("balance"))?;
        assert_eq!(doc.journal.state.current()?.recipe.tone.exposure, 0.2);
        let revision = doc.revision();
        doc.view(SIZE)?;
        let ([x, y, _, _], _) = doc.strip[1];
        let mut click = pointer(Phase::Down, [x + 3., y + 3.]);
        if let Event::Pointer(p) = &mut click {
            p.ctrl = true;
        }
        doc.event(click)?;
        assert_eq!(doc.targets.len(), 1);
        assert_eq!(doc.revision(), revision);
        assert!(
            doc.view(SIZE)?
                .toolbar
                .iter()
                .any(|c| matches!(c,Control::Button{id,..} if id=="sync-selected"))
        );
        doc.event(action("sync-selected"))?;
        let photos = &doc.journal.state.photos;
        assert!(photos[0].picked() && photos[0].recipe == Recipe::default());
        assert!(photos[1].recipe == photos[2].recipe);
        assert_eq!(photos[1].recipe.tone.tint, 17.);
        doc.event(Event::Undo)?;
        assert!(doc.journal.state.photos[1].recipe == Recipe::default());
        doc.event(action("select-all"))?;
        assert_eq!(doc.targets.len(), 2);
        doc.event(action("version.0"))?;
        assert_eq!(doc.journal.state.current()?.recipe.tone.exposure, 0.);
        assert_eq!(doc.journal.state.current()?.recipe.tone.tint, 17.);
        Ok(())
    }
    #[test]
    fn picked_photos_keep_labels_and_receive_only_the_chosen_edits() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("a.png");
        png(&path, 40, 20)?;
        let mut doc = Develop::open(false, Some(&path))?;
        doc.event(action("duplicate"))?;
        doc.event(action("duplicate"))?;
        doc.event(action("pick"))?;
        doc.event(action("label.blue"))?;
        doc.event(action("rating.4"))?;
        doc.event(action("previous"))?;
        doc.event(action("ratio.0"))?;
        doc.event(action("copy-picked"))?;
        doc.event(action("next-picked"))?;
        let saved = dir.path().join("album.olight");
        doc.event(action("version-save"))?;
        doc.event(field("version-name.0", "첫 구도"))?;
        doc.event(action("rotate"))?;
        doc.write(&saved, "")?;
        let mut again = Develop::open(false, Some(&saved))?;
        assert_eq!(
            again.journal.state.current()?.metadata["folio_versions"][0]["name"],
            "첫 구도"
        );
        again.event(action("version.0"))?;
        assert_eq!(again.journal.state.current()?.recipe.rotate, 0);
        again.event(field("tone.exposure", "1"))?;
        again.event(action("split"))?;
        let split = again.preview(100)?;
        assert_eq!(split[(0, 1)][2], 40);
        assert!(split[(15, 1)][2] > 40);
        let current = again.journal.state.current()?;
        assert!(current.picked());
        assert_eq!(current.label(), "blue");
        assert_eq!(current.rating, 4);
        assert_eq!(current.recipe.crop, [0.25, 0., 0.75, 1.]);
        assert_eq!(again.journal.state.photos[0].recipe.crop, [0., 0., 1., 1.]);
        Ok(())
    }

    #[test]
    fn batch_sizes_skip_and_partial_import_round_trip() -> Result<()> {
        let dir = tempdir()?;
        let path = |name: &str| dir.path().join(name);
        png(&path("a.png"), 160, 80)?;
        png(&path("b.png"), 80, 160)?;
        fs::write(path("bad.png"), b"invalid")?;
        let mut doc = Develop::open(true, None)?;
        doc.event(Event::Files(
            "import".into(),
            vec![path("a.png"), path("b.png"), path("bad.png")],
        ))?;
        assert_eq!(doc.failures.len(), 1);
        doc.event(action("skip"))?;
        doc.event(field("sizes", "Original, 원본，128 64,128"))?;
        for bad in ["7", "16385", "0,8,9,10,11", "NaN"] {
            assert!(doc.event(field("sizes", bad)).is_err());
        }
        doc.event(action("output.png"))?;
        doc.write(&path("test.fbatch"), "")?;
        let mut doc = Develop::open(true, Some(&path("test.fbatch")))?;
        doc.write(&path("test.zip"), "zip")?;
        let files = archive::unpack(&fs::read(path("test.zip"))?)?;
        assert_eq!(files.len(), 3);
        for (folder, w) in [("원본", 160), ("128px", 128), ("64px", 64)] {
            let key = format!("{folder}/001_a.png");
            assert_eq!(
                raster::decode(&files[&key], "png")?.dimensions(),
                (w, w / 2)
            );
        }
        doc.event(action("previous"))?;
        doc.event(action("skip"))?;
        assert!(doc.write(&path("none.zip"), "zip").is_err());
        doc.event(action("clear"))?;
        doc.event(Event::Undo)?;
        assert_eq!(doc.journal.state.photos.len(), 2);
        Ok(())
    }

    #[test]
    fn picker_clipboard_and_sidecar_are_independent_of_rating() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("cast.png");
        image::RgbaImage::from_pixel(24, 16, image::Rgba([150, 130, 120, 255])).save(&path)?;
        let mut doc = Develop::open(false, Some(&path))?;
        doc.event(action("duplicate"))?;
        doc.event(action("rotate"))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.rect;
        doc.event(action("wb-picker"))?;
        doc.event(pointer(Phase::Down, [x + w / 2., y + h / 2.]))?;
        assert!(doc.journal.state.current()?.recipe.tone.temperature < 0.);
        let pixel = doc.preview(160)?.get_pixel(8, 8).0;
        assert!(pixel[0].abs_diff(pixel[2]) <= 2);
        doc.event(field("rating", "4"))?;
        doc.event(action("develop.copy"))?;
        let sidecar = dir.path().join("cast.xmp");
        doc.write(&sidecar, "xmp")?;
        doc.event(action("advance"))?;
        doc.event(Event::Key(Key {
            key: "5".into(),
            ctrl: false,
            alt: false,
            shift: false,
        }))?;
        assert_eq!(doc.journal.state.selected, 0);
        assert_eq!(doc.journal.state.photos[1].rating, 5);
        doc.event(action("develop.paste"))?;
        assert_eq!(doc.journal.state.current()?.rating, 0);
        assert_eq!(doc.journal.state.current()?.recipe.rotate, 1);
        doc.event(Event::Undo)?;
        let import = || Event::Files("import-xmp".into(), vec![sidecar.clone()]);
        doc.event(import())?;
        let photo = doc.journal.state.current()?;
        assert_eq!(photo.rating, 4);
        assert_eq!(photo.recipe.rotate, 1);
        assert!(photo.recipe.tone.temperature < 0.);
        let revision = doc.revision();
        fs::write(
            &sidecar,
            photo.xmp().replace("CropRight=\"1\"", "CropRight=\"0\""),
        )?;
        assert!(doc.event(import()).is_err());
        assert_eq!(revision, doc.revision());
        doc.event(action("wb.tungsten"))?;
        assert_eq!(doc.journal.state.current()?.recipe.tone.temperature, -73.);
        doc.event(action("wb-auto"))?;
        let pixel = doc.preview(160)?.get_pixel(8, 8).0;
        assert!(pixel[0].abs_diff(pixel[2]) <= 2);
        doc.event(action("exposure-up"))?;
        assert_eq!(doc.journal.state.current()?.recipe.tone.exposure, 1. / 3.);
        Ok(())
    }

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
    #[test]
    fn empty_albums_apply_visible_presets_to_the_first_import() -> Result<()> {
        let dir = tempdir()?;
        let source = dir.path().join("source.png");
        png(&source, 20, 10)?;
        for batch in [false, true] {
            let mut doc = Develop::open(batch, None)?;
            assert!(
                doc.view(SIZE)?
                    .toolbar
                    .iter()
                    .any(|c| matches!(c,Control::Button{id,..} if id=="preset.mono"))
            );
            doc.event(action("preset.mono"))?;
            doc.event(field("tone.exposure", "0.8"))?;
            doc.event(Event::Files("import".into(), vec![source.clone()]))?;
            let tone = &doc.journal.state.current()?.recipe.tone;
            assert_eq!(tone.exposure, 0.8);
            assert_eq!(tone.saturation, -100.);
            doc.event(Event::Files("import".into(), vec![source.clone()]))?;
            assert_eq!(
                doc.journal.state.current()?.recipe.tone.exposure,
                if batch { 0.8 } else { 0. }
            );
        }
        Ok(())
    }
}
