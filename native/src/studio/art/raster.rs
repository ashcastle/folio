use super::*;
use camera::Tone;
use craft_image_codecs as codecs;
use image::{
    DynamicImage, GenericImageView, ImageDecoder, ImageFormat, ImageReader,
    codecs::jpeg::JpegEncoder, imageops::FilterType,
};
use rayon::prelude::*;
use std::io::Cursor;

const MAX_EDGE: u32 = 32768;
const MAX_PIXELS: u64 = 64 * MIB as u64;

pub(super) fn dimensions(width: u32, height: u32) -> Result<()> {
    ensure!(
        width > 0
            && height > 0
            && width <= MAX_EDGE
            && height <= MAX_EDGE
            && u64::from(width) * u64::from(height) <= MAX_PIXELS,
        "이미지 한 변은 32,768px, 전체는 6,700만 화소 이하여야 합니다."
    );
    Ok(())
}

fn extra_codec(ext: &str) -> bool {
    matches!(
        ext,
        "avif"
            | "heif"
            | "heic"
            | "hif"
            | "jxl"
            | "jp2"
            | "j2k"
            | "qoi"
            | "dds"
            | "xpm"
            | "iff"
            | "jls"
            | "pcx"
    )
}

/// Keep the same limits, format selection and orientation in the header
/// probe and the decoder so unselected images have trustworthy geometry.
fn decoder<'a>(
    bytes: &'a [u8],
    ext: &str,
) -> Result<(
    impl ImageDecoder + 'a + use<'a>,
    Option<image::metadata::Orientation>,
)> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    if reader.format().is_none() {
        reader.set_format(
            ImageFormat::from_extension(ext).context("이 이미지 형식은 열 수 없습니다.")?,
        );
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_EDGE);
    limits.max_image_height = Some(MAX_EDGE);
    limits.max_alloc = Some(512 * MIB as u64);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .context("이미지 헤더를 읽지 못했습니다.")?;
    let (w, h) = decoder.dimensions();
    dimensions(w, h)?;
    ensure!(
        decoder.total_bytes() <= 512 * MIB as u64,
        "이미지의 메모리 사용량이 너무 큽니다."
    );
    let orientation = decoder.orientation().ok();
    Ok((decoder, orientation))
}

pub(super) fn upright_dimensions(bytes: &[u8], ext: &str) -> Result<Option<(u32, u32)>> {
    if camera::is_raw(ext) {
        return Ok(Some(camera::raw_dimensions(bytes)?));
    }
    if extra_codec(ext) {
        if let Ok((w, h)) = codecs::probe_size(bytes) {
            dimensions(w, h)?;
            return Ok(Some((w, h)));
        }
        return Ok(None);
    }
    let (decoder, orientation) = decoder(bytes, ext)?;
    let (w, h) = decoder.dimensions();
    let swapped = orientation.is_some_and(|o| o.to_exif() >= 5);
    Ok(Some(if swapped { (h, w) } else { (w, h) }))
}

pub(super) fn decode(bytes: &[u8], ext: &str) -> Result<DynamicImage> {
    if camera::is_raw(ext) {
        return camera::raw(bytes);
    }
    if extra_codec(ext) {
        let limits = codecs::Limits::new(MAX_EDGE, MAX_EDGE, MAX_PIXELS, 512 * MIB as u64);
        let options = codecs::DecodeOptions {
            limits,
            ..Default::default()
        };
        let img = codecs::decode_with(bytes, &options).context("이미지 압축을 풀지 못했습니다.")?;
        let (w, h) = (img.width(), img.height());
        dimensions(w, h)?;
        if img.sample_type() != codecs::SampleType::U8 {
            let pixels = img.try_to_rgba16(&options.limits)?;
            return Ok(DynamicImage::ImageRgba16(
                image::ImageBuffer::from_raw(w, h, pixels).context("이미지 길이를 확인하세요.")?,
            ));
        }
        let pixels = img.into_rgba8(&options.limits)?;
        return Ok(DynamicImage::ImageRgba8(
            RgbaImage::from_raw(w, h, pixels).context("이미지 길이를 확인하세요.")?,
        ));
    }
    let (decoder, orientation) = decoder(bytes, ext)?;
    let mut image =
        DynamicImage::from_decoder(decoder).context("손상되었거나 지원하지 않는 이미지입니다.")?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    // HDR/EXR files are linear. The shared Camera Raw stage accepts
    // display-encoded floating point values and preserves super-white samples.
    match &mut image {
        DynamicImage::ImageRgb32F(img) => {
            img.iter_mut().for_each(|v| *v = camera::gamma(v.max(0.)))
        }
        DynamicImage::ImageRgba32F(img) => img.pixels_mut().for_each(|p| {
            for c in 0..3 {
                p[c] = camera::gamma(p[c].max(0.));
            }
        }),
        _ => {}
    }
    Ok(image)
}

pub(super) fn scaled(w: u32, h: u32, max: u32, upscale: bool) -> (u32, u32) {
    if max == 0 || (!upscale && w.max(h) <= max) {
        return (w, h);
    }
    let k = max as f64 / w.max(h) as f64;
    (
        ((w as f64 * k).round() as u32).max(1),
        ((h as f64 * k).round() as u32).max(1),
    )
}

/// Convert a full-resolution original to a limited preview or a 16-bit export.
/// Crop and resampling precede the point operations, with the appropriate pixel
/// scale applied to detail filters. No preview becomes the next edit's input.
pub(super) fn render(
    source: &DynamicImage,
    crop: Option<[u32; 4]>,
    size: (u32, u32),
    tone: &Tone,
    preview: bool,
    sixteen: bool,
) -> Result<DynamicImage> {
    let (w, h) = size;
    dimensions(w, h)?;
    let region;
    let src = if let Some([x, y, cw, ch]) = crop {
        ensure!(
            cw > 0
                && ch > 0
                && cw <= source.width().saturating_sub(x)
                && ch <= source.height().saturating_sub(y),
            "자르기 영역이 원본을 벗어났습니다."
        );
        region = source.crop_imm(x, y, cw, ch);
        &region
    } else {
        source
    };
    let scale = w as f32 / src.width() as f32;
    let resized;
    let src = if src.dimensions() != size {
        // At a large reduction an area average reads each source pixel
        // once. Keep the interpolating filter near 1:1 and Lanczos for output.
        resized = if preview && scale <= 0.34 {
            src.thumbnail_exact(w, h)
        } else if preview {
            src.resize_exact(w, h, FilterType::Triangle)
        } else {
            src.resize_exact(w, h, FilterType::Lanczos3)
        };
        &resized
    } else {
        src
    };
    if tone == &Tone::default() {
        return Ok(if sixteen {
            DynamicImage::ImageRgba16(src.to_rgba16())
        } else {
            DynamicImage::ImageRgba8(src.to_rgba8())
        });
    }
    let mut pixels = src.to_rgba32f();
    tone.adjust(pixels.as_mut().as_chunks_mut::<4>().0, w, h, scale)?;
    let pixels = DynamicImage::ImageRgba32F(pixels);
    Ok(if sixteen {
        DynamicImage::ImageRgba16(pixels.into_rgba16())
    } else {
        DynamicImage::ImageRgba8(pixels.into_rgba8())
    })
}

pub(super) fn apply(image: &mut RgbaImage, tone: &Tone, scale: f32) -> Result<()> {
    if tone == &Tone::default() {
        return Ok(());
    }
    let mut floats: Vec<[f32; 4]> = image
        .as_raw()
        .par_chunks_exact(4)
        .map(|p| {
            [
                p[0] as f32 / 255.,
                p[1] as f32 / 255.,
                p[2] as f32 / 255.,
                p[3] as f32 / 255.,
            ]
        })
        .collect();
    tone.adjust(&mut floats, image.width(), image.height(), scale)?;
    image
        .as_mut()
        .par_chunks_exact_mut(4)
        .zip(floats)
        .for_each(|(p, c)| {
            p.copy_from_slice(&c.map(|v| (v * 255.).round() as u8));
        });
    Ok(())
}

pub(super) fn formats(side: &mut Vec<Control>) {
    for (key, title) in [
        ("png", "PNG"),
        ("jpg", "JPEG"),
        ("webp", "WebP"),
        ("tiff", "TIFF"),
        ("bmp", "BMP"),
        ("qoi", "QOI"),
        ("jxl", "JPEG XL"),
    ] {
        side.push(Control::export(key, format!("{title} 내보내기"), key));
    }
}

pub(super) fn encode(image: &RgbaImage, format: &str, quality: u8) -> Result<Vec<u8>> {
    if matches!(format, "qoi" | "jxl") {
        let source = codecs::Image::from_u8(
            image.width(),
            image.height(),
            codecs::ChannelLayout::Rgba,
            image.as_raw().clone(),
        )?;
        let fmt = if format == "jxl" {
            codecs::Format::Jxl
        } else {
            codecs::Format::Qoi
        };
        return Ok(codecs::encode(
            &source,
            fmt,
            &codecs::EncodeOptions::default(),
        )?);
    }
    let mut bytes = Cursor::new(Vec::new());
    if matches!(format, "jpg" | "jpeg") {
        let mut rgb = Vec::with_capacity(image.len() / 4 * 3);
        for p in image.pixels() {
            let a = p[3] as u32;
            for v in &p.0[..3] {
                rgb.push(((*v as u32 * a + 255 * (255 - a) + 127) / 255) as u8);
            }
        }
        JpegEncoder::new_with_quality(&mut bytes, quality.clamp(1, 100)).encode(
            &rgb,
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgb8,
        )?;
    } else {
        let format = match format {
            "png" => ImageFormat::Png,
            "webp" => ImageFormat::WebP,
            "bmp" => ImageFormat::Bmp,
            "tif" | "tiff" => ImageFormat::Tiff,
            _ => bail!("이미지 내보내기 형식을 확인하세요."),
        };
        image::write_buffer_with_format(
            &mut bytes,
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgba8,
            format,
        )?;
    }
    Ok(bytes.into_inner())
}

pub(super) fn histogram(scene: &mut Scene, image: &RgbaImage, [x, y, w, h]: Rect) {
    let mut bins = [[0u32; 64]; 3];
    for pixel in image.pixels().step_by((image.len() / 4 / 200_000).max(1)) {
        if pixel[3] > 0 {
            for i in 0..3 {
                bins[i][pixel[i] as usize / 4] += 1;
            }
        }
    }
    let peak = (*bins.iter().flatten().max().unwrap_or(&1)).max(1) as f32;
    scene.rect([x, y, w, h], 0x181b1e);
    for (channel, c) in bins.iter().zip([0xe98272, 0x6bdaa3, 0x74aff9]) {
        scene.path(
            channel
                .iter()
                .enumerate()
                .map(|(i, n)| {
                    [
                        x + w * i as f32 / 63.,
                        y + h - (*n as f32 / peak).sqrt() * h,
                    ]
                })
                .collect(),
            1.25,
            c,
        );
    }
}

/// A dab mask is continuous at the outside of the brush and identical in
/// photo layers and UV maps. Each segment is resampled in image coordinates.
#[derive(Clone, Copy)]
pub(super) struct Brush {
    pub color: Color,
    pub radius: f32,
    pub hardness: f32,
    pub clip: Option<[u32; 4]>,
    pub opacity: f32,
}

impl Default for Brush {
    fn default() -> Self {
        Self {
            color: 0x2a77ce,
            radius: 18.,
            hardness: 0.8,
            clip: None,
            opacity: 1.,
        }
    }
}

impl Brush {
    pub(super) fn controls(&self, side: &mut Vec<Control>) {
        side.push(Control::section("브러시"));
        side.push(Control::field(
            "brush.color",
            "색상",
            format!("#{:06X}", self.color),
        ));
        side.push(Control::field(
            "brush.radius",
            "반경 px",
            self.radius.round(),
        ));
        side.push(Control::field(
            "brush.hardness",
            "경도 %",
            (100. * self.hardness).round(),
        ));
        side.push(Control::field(
            "brush.opacity",
            "농도 %",
            (100. * self.opacity).round(),
        ));
    }

    pub(super) fn set(&mut self, key: &str, value: &str) -> Result<()> {
        match key {
            "brush.color" => self.color = color(value)?,
            "brush.radius" => self.radius = number(value, 1., 512.)?,
            "brush.hardness" => self.hardness = number(value, 0., 100.)? / 100.,
            "brush.opacity" => self.opacity = number(value, 1., 100.)? / 100.,
            _ => bail!("브러시 항목을 확인하세요."),
        }
        Ok(())
    }

    pub(super) fn stamp(&self, img: &mut RgbaImage, [x, y]: Point, erase: bool) {
        let radius = self.radius;
        let [r, g, b] = rgb(self.color);
        let edge = (radius * (1. - self.hardness)).max(0.5);
        let [l, t, w, h] = self.clip.unwrap_or([0, 0, img.width(), img.height()]);
        for j in ((y - radius).floor() as u32).max(t)..((y + radius).ceil() as u32).min(t + h) {
            for i in ((x - radius).floor() as u32).max(l)..((x + radius).ceil() as u32).min(l + w) {
                let dx = i as f32 + 0.5 - x;
                let dy = j as f32 + 0.5 - y;
                let dist2 = dx * dx + dy * dy;
                if dist2 > radius * radius {
                    continue;
                }
                let a = ((radius - dist2.sqrt()) / edge).clamp(0., 1.) * self.opacity;
                let dst = img.get_pixel_mut(i, j);
                if erase {
                    dst[3] = (dst[3] as f32 * (1. - a)).round() as u8;
                } else {
                    Blend::Normal.over(&mut dst.0, &[r, g, b, 255], (a * 255.).round() as u8);
                }
            }
        }
    }

    pub(super) fn line(&self, img: &mut RgbaImage, from: Point, to: Point, erase: bool) {
        let dx = to[0] - from[0];
        let dy = to[1] - from[1];
        let count = (dx.hypot(dy) / (self.radius * 0.25).max(0.7))
            .ceil()
            .clamp(1., 65536.) as u32;
        for n in 1..=count {
            let f = n as f32 / count as f32;
            self.stamp(img, [from[0] + f * dx, from[1] + f * dy], erase);
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize)]
pub(super) enum Blend {
    #[default]
    Normal,
    Multiply,
    Screen,
    Overlay,
    HardLight,
    SoftLight,
    Darken,
    Lighten,
    LinearDodge,
    LinearBurn,
    Difference,
    Exclusion,
    Subtract,
}

impl Blend {
    pub const OPTIONS: [(Self, &'static str, &'static str); 13] = [
        (Self::Normal, "src-over", "표준"),
        (Self::Multiply, "multiply", "곱하기"),
        (Self::Screen, "screen", "스크린"),
        (Self::Overlay, "overlay", "오버레이"),
        (Self::HardLight, "hard-light", "하드 라이트"),
        (Self::SoftLight, "soft-light", "소프트 라이트"),
        (Self::Darken, "darken", "어둡게"),
        (Self::Lighten, "lighten", "밝게"),
        (Self::LinearDodge, "plus", "더하기"),
        (Self::LinearBurn, "linear-burn", "선형 번"),
        (Self::Difference, "difference", "차이"),
        (Self::Exclusion, "exclusion", "제외"),
        (Self::Subtract, "subtract", "빼기"),
    ];
    pub fn parse(key: &str) -> Result<Self> {
        Self::OPTIONS
            .into_iter()
            .find(|(_, k, _)| *k == key)
            .map(|(b, _, _)| b)
            .context("혼합 모드를 확인하세요.")
    }
    pub fn key(self) -> &'static str {
        Self::OPTIONS
            .into_iter()
            .find(|(b, _, _)| *b == self)
            .map(|(_, k, _)| k)
            .unwrap_or("src-over")
    }
    pub fn controls(self, side: &mut Vec<Control>) {
        side.push(Control::section("혼합 모드"));
        for (blend, key, title) in Self::OPTIONS {
            side.push(Control::choice(
                format!("blend.{key}"),
                title,
                blend == self,
            ));
        }
    }
    fn blend(self, d: u32, s: u32) -> u32 {
        fn overlay(a: u32, b: u32) -> u32 {
            if a < 128 {
                (2 * a * b + 127) / 255
            } else {
                255 - (2 * (255 - a) * (255 - b) + 127) / 255
            }
        }
        match self {
            Self::Normal => s,
            Self::Multiply => (d * s + 127) / 255,
            Self::Screen => 255 - ((255 - d) * (255 - s) + 127) / 255,
            Self::Overlay => overlay(d, s),
            Self::HardLight => overlay(s, d),
            Self::SoftLight => {
                let x = d as f32 / 255.;
                let y = s as f32 / 255.;
                let v = if x <= 0.25 {
                    ((16. * x - 12.) * x + 4.) * x
                } else {
                    x.sqrt()
                };
                let b = if y <= 0.5 {
                    x - (1. - 2. * y) * x * (1. - x)
                } else {
                    x + (2. * y - 1.) * (v - x)
                };
                (b * 255.).round() as u32
            }
            Self::Darken => s.min(d),
            Self::Lighten => s.max(d),
            Self::LinearDodge => (s + d).min(255),
            Self::LinearBurn => (s + d).saturating_sub(255),
            Self::Difference => d.abs_diff(s),
            Self::Exclusion => s + d - (2 * s * d + 127) / 255,
            Self::Subtract => d.saturating_sub(s),
        }
    }

    /// Straight RGBA, source-over alpha. The blend function is used only
    /// where both planes have coverage, including when painting over clear.
    pub fn over(self, dst: &mut [u8], src: &[u8], opacity: u8) {
        let a = (u32::from(src[3]) * u32::from(opacity) + 127) / 255;
        if a == 0 {
            return;
        }
        if dst[3] == 0 || (a == 255 && self == Self::Normal) {
            dst[..3].copy_from_slice(&src[..3]);
            dst[3] = a as u8;
            return;
        }
        let b = u32::from(dst[3]);
        let alpha = a * 255 + b * (255 - a);
        for c in 0..3 {
            let s = u32::from(src[c]);
            let d = u32::from(dst[c]);
            let mix = s * (255 - b) * a + self.blend(d, s) * a * b + d * b * (255 - a);
            dst[c] = ((mix + alpha / 2) / alpha) as u8;
        }
        dst[3] = ((alpha + 127) / 255) as u8;
    }
}
