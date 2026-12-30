//! Raster PSD/PSB channel access. Advanced Photoshop layers use the stored
//! merged image in an explicitly labelled copy. Never write over a PSD.
use super::*;
use craft_psd::{
    BlendMode as Mode, ColorMode, Header, LayerSpec, MaskSpec, PixelData, PsdBuilder, PsdFile,
};

const MODES: [(Blend, Mode); 13] = [
    (Blend::Normal, Mode::Normal),
    (Blend::Multiply, Mode::Multiply),
    (Blend::Screen, Mode::Screen),
    (Blend::Overlay, Mode::Overlay),
    (Blend::Darken, Mode::Darken),
    (Blend::Lighten, Mode::Lighten),
    (Blend::LinearDodge, Mode::LinearDodge),
    (Blend::LinearBurn, Mode::LinearBurn),
    (Blend::HardLight, Mode::HardLight),
    (Blend::SoftLight, Mode::SoftLight),
    (Blend::Difference, Mode::Difference),
    (Blend::Exclusion, Mode::Exclusion),
    (Blend::Subtract, Mode::Subtract),
];

pub(super) fn save(paper: &Paper) -> Result<Vec<u8>> {
    let mut out = PsdBuilder::new(paper.width, paper.height).resolution(96.);
    let composite = paper.render(0, false)?;
    let adjusted = paper.tone != Tone::default();
    for layer in &paper.layers {
        let [x, y, w, h] = layer.bounds();
        let mut spec = LayerSpec::new(
            &layer.name,
            x,
            y,
            w as u32,
            h as u32,
            PixelData::Rgba8(layer.pixels.as_raw().clone()),
        );
        spec.visible = layer.visible && !adjusted;
        spec.opacity = (layer.opacity * 255.).round() as u8;
        spec.blend_mode = MODES
            .iter()
            .find(|(b, _)| *b == layer.blend)
            .map(|(_, m)| *m)
            .unwrap_or_default();
        if let Some(mask) = &layer.mask {
            spec.mask = Some(MaskSpec {
                rect: craft_psd::Rect {
                    left: x,
                    top: y,
                    right: x + w,
                    bottom: y + h,
                },
                data: mask.pixels().map(|p| p[0]).collect(),
                default_color: 255,
                disabled: false,
            });
        }
        out.push_layer(spec);
    }
    if adjusted {
        out.push_layer(LayerSpec::new(
            "사진 보정",
            0,
            0,
            paper.width,
            paper.height,
            PixelData::Rgba8(composite.as_raw().clone()),
        ));
    }
    out.composite(PixelData::Rgba8(composite.into_raw()));
    Ok(out.to_bytes()?)
}

fn ports(h: &Header) -> Result<usize> {
    Ok(match h.color_mode {
        ColorMode::Grayscale => 1,
        ColorMode::Rgb => 3,
        ColorMode::Cmyk => 4,
        _ => bail!("RGB, CMYK, 회색조 PSD를 열 수 있습니다."),
    })
}

fn sample(data: &[u8], n: usize, depth: u16, color: bool) -> u8 {
    match depth {
        8 => data[n],
        16 => {
            let i = n * 2;
            ((u16::from_be_bytes([data[i], data[i + 1]]) as u32 + 128) / 257) as u8
        }
        32 => {
            // Coverage and mask values are linear fractions, even when the
            // color planes require conversion from linear light to sRGB.
            let v = f32::from_be_bytes(data[n * 4..n * 4 + 4].try_into().unwrap_or_default());
            let value = if color { camera::gamma(v.max(0.)) } else { v };
            (value * 255.).round() as u8
        }
        _ => 0,
    }
}

fn channels(
    w: u32,
    h: u32,
    depth: u16,
    planes: &[&[u8]],
    alpha: Option<&[u8]>,
    merged: bool,
) -> Result<RgbaImage> {
    let len = w as usize * h as usize * (depth / 8) as usize;
    ensure!(
        planes.iter().all(|p| p.len() == len) && alpha.is_none_or(|p| p.len() == len),
        "PSD 색상 채널의 길이가 잘못되었습니다."
    );
    Ok(RgbaImage::from_fn(w, h, |x, y| {
        let n = y as usize * w as usize + x as usize;
        let channel = |i: usize| sample(planes[i], n, depth, true);
        let a = alpha.map_or(255, |p| sample(p, n, depth, false));
        let mut color = match planes.len() {
            1 => [channel(0); 3],
            4 => [0, 1, 2].map(|i| ((channel(i) as u32 * channel(3) as u32 + 127) / 255) as u8),
            _ => [channel(0), channel(1), channel(2)],
        };
        // Photoshop stores flattened translucent colors over white paper.
        if merged && a > 0 && a < 255 && depth != 32 {
            for v in &mut color {
                *v = (((i32::from(*v) + i32::from(a) - 255) * 255) / i32::from(a)).clamp(0, 255)
                    as u8;
            }
        }
        Rgba([color[0], color[1], color[2], a])
    }))
}

fn editable(file: &PsdFile) -> bool {
    !file.layers().is_empty()
        && file.layers().len() <= MAX_LAYERS
        && file.layers().iter().all(|layer| {
            layer.rect.width() > 0
                && layer.rect.height() > 0
                && layer.clipping == 0
                && layer.channel(0).is_some()
                && MODES.iter().any(|(_, mode)| *mode == layer.blend_mode)
                && ![
                    b"lsct", b"lsdk", b"lfx2", b"lrFX", b"vmsk", b"levl", b"curv", b"brit",
                    b"hue2", b"blnc", b"vibA", b"expA",
                ]
                .iter()
                .any(|id| layer.block(id).is_some())
        })
}

pub(super) fn open(bytes: &[u8], name: String) -> Result<Paper> {
    let (file, merged) = PsdFile::from_bytes_and_merged_preflight(
        bytes,
        |file| {
            let h = &file.header;
            let size = h.width as u64 * h.height as u64;
            let total = size
                .saturating_mul(h.channels as u64)
                .saturating_mul(h.depth as u64 / 8);
            if size > 64 * MIB as u64
                || h.width > 32768
                || h.height > 32768
                || total > archive::LIMIT as u64
                || !matches!(h.depth, 8 | 16 | 32)
            {
                return Err(craft_psd::PsdError::LimitExceeded("PSD canvas"));
            }
            Ok(!editable(file))
        },
        |_| false,
    )?;
    let h = &file.header;
    let count = ports(h)?;
    let (w, height) = (h.width, h.height);
    raster::dimensions(w, height)?;
    if let Some(data) = merged {
        let data = data?;
        let stride = w as usize * height as usize * (h.depth / 8) as usize;
        let planes: Vec<&[u8]> = data.chunks_exact(stride).collect();
        ensure!(planes.len() >= count, "PSD 합성 이미지의 채널이 없습니다.");
        let alpha = if file.merged_has_alpha() {
            planes.get(count).copied()
        } else {
            None
        };
        let mut paper = Paper::from_image(
            name,
            channels(w, height, h.depth, &planes[..count], alpha, true)?,
        )?;
        if !file.layers().is_empty() {
            paper.warning =
                Some("복잡한 PSD 레이어는 합성 이미지로 가져왔습니다. 원본은 유지됩니다.".into());
        }
        return Ok(paper);
    }
    let mut layers = vec![];
    let mut remaining = MAX_STORAGE;
    for record in file.layers() {
        let (lw, lh) = (record.rect.width() as u32, record.rect.height() as u32);
        raster::dimensions(lw, lh)?;
        let plane_count = count + usize::from(record.channel(-1).is_some());
        ensure!(
            lw as usize * lh as usize * plane_count * (h.depth / 8) as usize <= archive::LIMIT,
            "PSD 레이어의 색상 채널 용량이 너무 큽니다."
        );
        let mask = record
            .layer_mask()
            .filter(|m| !m.disabled() && record.channel(-2).is_some());
        remaining = remaining
            .checked_sub(lw as usize * lh as usize * 4 * (1 + usize::from(mask.is_some())))
            .context("PSD 레이어 용량을 초과합니다.")?;
        let decode = |id| record.decode_channel(id, h.depth, h.version);
        let planes = (0..count as i16)
            .map(decode)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let planes = planes.iter().map(Vec::as_slice).collect::<Vec<_>>();
        let alpha = record.channel(-1).map(|_| decode(-1)).transpose()?;
        let pixels = channels(lw, lh, h.depth, &planes, alpha.as_deref(), false)?;
        let mut layer = Layer::new(record.name(), pixels);
        layer.offset = [record.rect.left, record.rect.top];
        layer.opacity = (record.opacity as f32 * record.fill_opacity() as f32) / (255. * 255.);
        layer.visible = !record.flags.hidden();
        layer.blend = MODES
            .iter()
            .find(|(_, mode)| *mode == record.blend_mode)
            .map(|(b, _)| *b)
            .unwrap_or_default();
        if let Some(mask) = mask {
            let (mw, mh) = (mask.rect.width() as u32, mask.rect.height() as u32);
            raster::dimensions(mw, mh)?;
            let samples = decode(-2)?;
            ensure!(
                samples.len() == mw as usize * mh as usize * (h.depth / 8) as usize,
                "PSD 마스크 크기를 확인하세요."
            );
            let image = RgbaImage::from_fn(lw, lh, |x, y| {
                let x = x as i64 + layer.offset[0] as i64 - mask.rect.left as i64;
                let y = y as i64 + layer.offset[1] as i64 - mask.rect.top as i64;
                let v = if (0..mw as i64).contains(&x) && (0..mh as i64).contains(&y) {
                    sample(&samples, (y * mw as i64 + x) as usize, h.depth, false)
                } else {
                    mask.default_color
                };
                Rgba([v, v, v, 255])
            });
            layer.mask = Some(Arc::new(image));
        }
        layers.push(layer);
    }
    Paper::new(name, w, height, layers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_hdr_color_and_coverage_use_distinct_transfers() -> Result<()> {
        let sample = 0.5f32.to_be_bytes();
        let image = channels(1, 1, 32, &[&sample], Some(&sample), false)?;
        assert_eq!(image[(0, 0)].0, [188, 188, 188, 128]);
        Ok(())
    }
}
