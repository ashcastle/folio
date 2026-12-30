//! Shared, non-destructive Camera Raw settings. The same pipeline runs on
//! smaller screen proxies and on the original-resolution export.
use super::*;
use craft_develop::{
    camera_raw::{self, CameraRaw, DevelopInputs},
    sensor::{Method, RawDevelopExt, color as sensor_color, highlight},
};
use image::{DynamicImage, Rgba32FImage, metadata::Orientation};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

macro_rules! adjustments {
    ($($key:ident => ($label:literal, $min:expr, $max:expr)),+ $(,)?) => {
        #[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
        #[serde(default,rename_all="camelCase")]
        pub(super) struct Tone { $(pub(super) $key: f32,)+ }

        impl Tone {
            pub(super) fn settings(&self) -> Result<CameraRaw> {
                let mut p = CameraRaw::default();
                $(
                    ensure!(($min..=$max).contains(&self.$key), "{} 값을 확인하세요.", $label);
                    p.$key = self.$key;
                )+
                Ok(p)
            }

            pub(super) fn fields(&self, side: &mut Vec<Control>) {
                $(side.push(Control::field(concat!("tone.",stringify!($key)), $label, self.$key));)+
            }

            pub(super) fn set(&mut self, key: &str, value: &str) -> Result<()> {
                match key {
                    $(stringify!($key) => self.$key = number(value, $min, $max)?,)+
                    _ => bail!("보정 항목을 확인하세요."),
                }
                Ok(())
            }
        }
    }
}

adjustments! {
    exposure => ("노출 EV", -5., 5.),
    contrast => ("대비", -100., 100.),
    highlights => ("밝은 영역", -100., 100.),
    shadows => ("어두운 영역", -100., 100.),
    whites => ("흰색 계열", -100., 100.),
    blacks => ("검은색 계열", -100., 100.),
    temperature => ("색온도", -100., 100.),
    tint => ("색조", -100., 100.),
    vibrance => ("생동감", -100., 100.),
    saturation => ("채도", -100., 100.),
    texture => ("질감", -100., 100.),
    clarity => ("명료도", -100., 100.),
    dehaze => ("안개 제거", -100., 100.),
    sharpen_amount => ("선명 효과", 0., 150.),
    noise_luminance => ("휘도 노이즈 감소", 0., 100.),
    noise_color => ("색 노이즈 감소", 0., 100.),
    vignette_amount => ("비네팅", -100., 100.),
    grain_amount => ("필름 입자", 0., 100.),
    curve_lights => ("곡선 · 밝은 톤", -100., 100.),
    curve_darks => ("곡선 · 어두운 톤", -100., 100.),
}

impl Tone {
    pub(super) fn controls(&self, side: &mut Vec<Control>) {
        side.push(Control::section("사진 보정"));
        for (action, label) in [
            ("auto", "자동 보정"),
            ("warm", "따뜻하게"),
            ("cool", "차갑게"),
            ("mono", "흑백 필름"),
            ("landscape", "풍경"),
            ("reset", "보정 초기화"),
        ] {
            side.push(Control::button(format!("preset.{action}"), label));
        }
        self.fields(side);
    }

    pub(super) fn preset(&mut self, id: &str, image: Option<&RgbaImage>) -> Result<()> {
        *self = match id {
            "reset" => Self::default(),
            "mono" => Self {
                saturation: -100.,
                contrast: 22.,
                grain_amount: 19.,
                vignette_amount: -14.,
                ..Self::default()
            },
            "warm" => Self {
                temperature: 24.,
                tint: 3.,
                shadows: 17.,
                highlights: -24.,
                ..Self::default()
            },
            "cool" => Self {
                temperature: -22.,
                contrast: 12.,
                vibrance: 9.,
                ..Self::default()
            },
            "landscape" => Self {
                vibrance: 27.,
                clarity: 16.,
                shadows: 24.,
                highlights: -28.,
                dehaze: 12.,
                ..Self::default()
            },
            "auto" => {
                let image = image.context("보정할 사진을 먼저 여세요.")?;
                let step = ((image.len() / 4) / 150_000).max(1);
                let pixels: Vec<_> = image
                    .pixels()
                    .step_by(step)
                    .filter(|p| p[3] > 0)
                    .map(|p| p.0.map(|v| v as f32 / 255.))
                    .collect();
                ensure!(
                    !pixels.is_empty(),
                    "투명한 이미지에서는 자동 보정을 사용할 수 없습니다."
                );
                let mut p = CameraRaw::default();
                camera_raw::auto_tone(&pixels, &mut p);
                Self {
                    exposure: p.exposure.clamp(-5., 5.),
                    contrast: p.contrast,
                    highlights: p.highlights,
                    shadows: p.shadows,
                    whites: p.whites,
                    blacks: p.blacks,
                    vibrance: p.vibrance,
                    saturation: p.saturation,
                    ..Self::default()
                }
            }
            _ => bail!("프리셋을 확인하세요."),
        };
        self.settings()?;
        Ok(())
    }

    pub(super) fn adjust(&self, pixels: &mut [[f32; 4]], w: u32, h: u32, scale: f32) -> Result<()> {
        let settings = self.settings()?;
        if !settings.is_identity() {
            let inputs = DevelopInputs {
                pixel_scale: scale,
                ..Default::default()
            };
            camera_raw::develop(pixels, w as usize, h as usize, &settings, &inputs, true);
        }
        Ok(())
    }
}

pub(super) fn is_raw(ext: &str) -> bool {
    matches!(
        ext,
        "dng"
            | "cr2"
            | "cr3"
            | "nef"
            | "nrw"
            | "arw"
            | "orf"
            | "rw2"
            | "raf"
            | "pef"
            | "srw"
            | "3fr"
            | "fff"
            | "crw"
            | "erf"
            | "mrw"
    )
}

pub(super) fn gamma(x: f32) -> f32 {
    if x <= 0.0031308 {
        x * 12.92
    } else {
        1.055 * x.powf(1. / 2.4) - 0.055
    }
}

fn limits() -> craft_raw::Limits {
    let mut limits = craft_raw::Limits::default();
    limits.max_samples = 96 * MIB;
    limits
}

/// Read the developed crop without inflating the mosaic. The dimensions
/// include non-square samples and the camera orientation.
pub(super) fn raw_dimensions(bytes: &[u8]) -> Result<(u32, u32)> {
    let info =
        craft_raw::probe_info_with(bytes, &limits()).context("RAW 헤더를 읽지 못했습니다.")?;
    raster::dimensions(u32::try_from(info.width)?, u32::try_from(info.height)?)?;
    let (w, h) = info.developed_size();
    let mut dims = (u32::try_from(w)?, u32::try_from(h)?);
    if (5..=8).contains(&info.orientation.to_exif()) {
        dims = (dims.1, dims.0);
    }
    raster::dimensions(dims.0, dims.1)?;
    Ok(dims)
}

/// Decode actual camera samples. Keep scene highlights above display white in
/// the float backing store so reducing exposure can bring them back.
pub(super) fn raw(bytes: &[u8]) -> Result<DynamicImage> {
    let image =
        craft_raw::decode_with(bytes, &limits()).context("RAW 센서 데이터를 읽지 못했습니다.")?;
    image.validate()?;
    raster::dimensions(image.width as u32, image.height as u32)?;
    let transform = sensor_color::camera_transform(&image, sensor_color::as_shot_white_xy(&image));
    let wb = if transform.matrix_is_fallback {
        image
            .wb_multipliers
            .filter(|v| v.iter().all(|x| x.is_finite() && *x > 0.))
            .unwrap_or(transform.wb)
    } else {
        transform.wb
    };
    let mut sensor = image.develop_balanced(Method::Malvar, wb)?;
    let orientation = image.orientation.to_exif() as u8;
    drop(image);
    let (w, h) = (sensor.width as u32, sensor.height as u32);
    raster::dimensions(w, h)?;
    highlight::reconstruct(&mut sensor, wb, 0.995);
    let gain = (transform.baseline_exposure as f32).clamp(-8., 8.).exp2();
    let m = transform.matrix.0.map(|row| row.map(|x| x as f32));
    let mut pixels = vec![0.; sensor.data.len() * 4];
    pixels
        .par_chunks_exact_mut(4)
        .zip(sensor.data.par_iter())
        .for_each(|(dest, c)| {
            let rgb = m.map(|a| a[0] * c[0] * wb[0] + a[1] * c[1] * wb[1] + a[2] * c[2] * wb[2]);
            let [r, g, b] = rgb;
            // Both linear Rec.2020 and sRGB have a D65 white.
            let srgb = [
                1.660491 * r - 0.587641 * g - 0.072850 * b,
                -0.124550 * r + 1.1329 * g - 0.008350 * b,
                -0.018151 * r - 0.100579 * g + 1.11873 * b,
            ];
            for i in 0..3 {
                dest[i] = gamma((srgb[i] * gain).max(0.));
            }
            dest[3] = 1.;
        });
    drop(sensor);
    let mut out = DynamicImage::ImageRgba32F(
        Rgba32FImage::from_raw(w, h, pixels).context("RAW 이미지 크기를 확인하세요.")?,
    );
    if let Some(orientation) = Orientation::from_exif(orientation) {
        out.apply_orientation(orientation);
    }
    Ok(out)
}
