//! Importers consume only bounded data inside the selected files. Layer
//! source attributes are archive member names, never host file paths.
use super::*;
use craft_ora as ora;

pub(super) fn open(path: &Path) -> Result<Paper> {
    let bytes = archive::read(path)?;
    paper(&bytes, archive::name(path))
}

pub(super) fn paper(bytes: &[u8], name: String) -> Result<Paper> {
    let ext = archive::extension(Path::new(&name));
    match ext.as_str() {
        "pcraft" => pcraft::open(bytes),
        "psd" | "psb" => psd::open(bytes, name),
        "ora" => open_ora(bytes, name),
        "kra" | "krz" => open_kra(bytes, name),
        "xcf" => open_xcf(bytes, name),
        _ => Paper::from_image(name, raster::decode(bytes, &ext)?.into_rgba8()),
    }
}

pub(super) fn ora(paper: &Paper) -> Result<Vec<u8>> {
    let mut archive = ora::Writer::new();
    let mut stack = vec![];
    let merged = paper.render(0, false)?;
    let bytes = raster::encode(&merged, "png", 90)?;
    archive.add("mergedimage.png", &bytes)?;
    let (w, h) = raster::scaled(paper.width, paper.height, 256, false);
    archive.add(
        "Thumbnails/thumbnail.png",
        &raster::encode(&ops::thumbnail(&merged, w, h), "png", 90)?,
    )?;
    let adjusted = paper.tone != Tone::default();
    if adjusted {
        archive.add("data/adjustment.png", &bytes)?;
        stack.push(ora::Node::Layer(ora::Layer {
            props: ora::Props {
                name: Some("사진 보정".into()),
                ..Default::default()
            },
            src: Some("data/adjustment.png".into()),
            ..Default::default()
        }));
    }
    for (index, layer) in paper.layers.iter().enumerate().rev() {
        let path = format!("data/layer-{index}.png");
        let masked;
        let image = if layer.mask.is_some() {
            masked = layer.masked();
            &masked
        } else {
            &layer.pixels
        };
        archive.add(&path, &raster::encode(image, "png", 90)?)?;
        stack.push(ora::Node::Layer(ora::Layer {
            props: ora::Props {
                name: Some(layer.name.clone()),
                visible: layer.visible && !adjusted,
                opacity: layer.opacity,
                composite_op: Some(format!("svg:{}", layer.blend.key())),
                edit_locked: layer.locked,
                alpha_preserve: false,
            },
            x: layer.offset[0],
            y: layer.offset[1],
            src: Some(path),
        }));
    }
    archive.add_stack(&ora::Image {
        version: Some("0.0.3".into()),
        width: paper.width,
        height: paper.height,
        xres: 96.,
        yres: 96.,
        stack,
    })?;
    Ok(archive.finish()?)
}

fn merged(bytes: Option<Vec<u8>>, w: u32, h: u32, name: String) -> Result<Paper> {
    let image = raster::decode(
        &bytes.context("합성 이미지가 없는 고급 문서입니다.")?,
        "png",
    )?
    .into_rgba8();
    ensure!(
        image.dimensions() == (w, h),
        "합성 이미지 크기를 확인하세요."
    );
    let mut paper = Paper::from_image(name, image)?;
    paper.warning = Some(
        "그룹 또는 고급 효과가 포함된 문서를 합성 이미지로 가져왔습니다. 원본은 유지됩니다.".into(),
    );
    Ok(paper)
}

fn open_ora(bytes: &[u8], name: String) -> Result<Paper> {
    let mut archive = ora::Archive::open(bytes)?;
    let doc = archive.image().clone();
    raster::dimensions(doc.width, doc.height)?;
    ensure!(doc.stack.len() <= MAX_LAYERS, "레이어가 너무 많습니다.");
    let mut layers = vec![];
    let mut remaining = MAX_STORAGE;
    for node in doc.stack.into_iter().rev() {
        let ora::Node::Layer(row) = node else {
            return merged(
                archive.entry("mergedimage.png", archive::LIMIT)?,
                doc.width,
                doc.height,
                name,
            );
        };
        let key = row
            .props
            .composite_op
            .as_deref()
            .unwrap_or("svg:src-over")
            .trim_start_matches("svg:");
        let Ok(blend) = Blend::parse(key) else {
            return merged(
                archive.entry("mergedimage.png", archive::LIMIT)?,
                doc.width,
                doc.height,
                name,
            );
        };
        let src = row.src.context("레이어 원본이 없습니다.")?;
        let data = archive
            .entry(&src, archive::LIMIT)?
            .context("레이어 이미지가 없습니다.")?;
        let image = raster::decode(&data, "png")?.into_rgba8();
        remaining = remaining
            .checked_sub(image.len())
            .context("레이어가 너무 큽니다.")?;
        let mut layer = Layer::new(row.props.name.unwrap_or_else(|| "레이어".into()), image);
        layer.offset = [row.x, row.y];
        layer.visible = row.props.visible;
        layer.locked = row.props.edit_locked;
        layer.opacity = row.props.opacity;
        layer.blend = blend;
        layers.push(layer);
    }
    Paper::new(name, doc.width, doc.height, layers)
}

fn open_kra(bytes: &[u8], name: String) -> Result<Paper> {
    use craft_kra::tiles::{Space, TileFile};
    let mut archive = craft_kra::Archive::open(bytes)?;
    let doc = archive.image().clone();
    let (w, h) = (doc.width, doc.height);
    raster::dimensions(w, h)?;
    if doc.layers.len() > MAX_LAYERS
        || w as u64 * h as u64 * 4 * doc.layers.len() as u64 > MAX_STORAGE as u64
        || doc
            .layers
            .iter()
            .any(|l| l.node_type != "paintlayer" || !l.masks.is_empty() || l.inherit_alpha)
    {
        return merged(archive.merged_image()?, w, h, name);
    }
    let mut budget = archive::LIMIT;
    let mut layers = vec![];
    for row in doc.layers.into_iter().rev() {
        let Some(space) = Space::from_name(
            row.colorspace_name
                .as_deref()
                .unwrap_or(&doc.colorspace_name),
        ) else {
            return merged(archive.merged_image()?, w, h, name);
        };
        let blend = match row.composite_op.as_deref() {
            Some("normal") | None => Blend::Normal,
            Some("soft_light_svg" | "soft_light") => Blend::SoftLight,
            Some("hard_light") => Blend::HardLight,
            Some("add" | "addition") => Blend::LinearDodge,
            Some(key) => match Blend::parse(key) {
                Ok(mode) => mode,
                Err(_) => return merged(archive.merged_image()?, w, h, name),
            },
        };
        let filename = row.filename.context("Krita 레이어 경로가 없습니다.")?;
        let default = archive.default_pixel(&filename, space)?.unwrap_or([0.; 4]);
        let data = archive
            .entry(&format!("{}/layers/{}", doc.name, filename), archive::LIMIT)?
            .context("Krita 레이어를 찾을 수 없습니다.")?;
        let file = TileFile::parse(&data)?;
        ensure!(
            file.pixel_size == space.pixel_size(),
            "Krita 레이어 색 형식을 확인하세요."
        );
        let rgba = |p: [f32; 4]| Rgba(p.map(|v| (v * 255.).round() as u8));
        let mut pixels = RgbaImage::from_pixel(w, h, rgba(default));
        let mut buf = vec![];
        for tile in file.tiles() {
            budget = budget
                .checked_sub(file.tile_bytes())
                .context("Krita 픽셀 타일이 너무 많습니다.")?;
            file.decode(tile, &mut buf)?;
            for (i, px) in buf.chunks_exact(file.pixel_size).enumerate() {
                let u = i as i64 % file.width as i64 + tile.x as i64 + row.x as i64;
                let v = i as i64 / file.width as i64 + tile.y as i64 + row.y as i64;
                if (0..w as i64).contains(&u) && (0..h as i64).contains(&v) {
                    pixels[(u as u32, v as u32)] = rgba(space.rgba(px));
                }
            }
        }
        let mut layer = Layer::new(row.name.unwrap_or_else(|| "레이어".into()), pixels);
        layer.visible = row.visible;
        layer.locked = row.locked;
        layer.opacity = (row.opacity / 255.).clamp(0., 1.) as f32;
        layer.blend = blend;
        layers.push(layer);
    }
    Paper::new(name, w, h, layers)
}

fn xcf_pixels(source: craft_xcf::Pixels) -> Result<RgbaImage> {
    raster::dimensions(source.width, source.height)?;
    ensure!(
        (1..=4).contains(&source.channels)
            && source.data.len()
                == source.width as usize * source.height as usize * source.channels,
        "XCF 색 채널 길이를 확인하세요."
    );
    Ok(RgbaImage::from_fn(source.width, source.height, |x, y| {
        let n = (x as usize + y as usize * source.width as usize) * source.channels;
        let channel = |i: usize| (source.data[n + i] * 255.).round() as u8;
        let l = channel(0);
        match source.channels {
            1 => Rgba([l, l, l, 255]),
            2 => Rgba([l, l, l, channel(1)]),
            3 => Rgba([l, channel(1), channel(2), 255]),
            _ => Rgba([l, channel(1), channel(2), channel(3)]),
        }
    }))
}

fn open_xcf(bytes: &[u8], name: String) -> Result<Paper> {
    let archive = craft_xcf::Xcf::parse(bytes)?;
    let doc = archive.image();
    raster::dimensions(doc.width, doc.height)?;
    ensure!(doc.layers.len() <= MAX_LAYERS, "레이어가 너무 많습니다.");
    let mut layers = vec![];
    let mut budget = archive::LIMIT;
    let mut cost = 0;
    let mut warning = false;
    for (i, row) in doc.layers.iter().enumerate().rev() {
        if row.group {
            warning = true;
            continue;
        }
        let Some(src) = archive.layer_pixels(i, &mut budget, &|| true)? else {
            continue;
        };
        let mut layer = Layer::new(&row.name, xcf_pixels(src)?);
        layer.visible = row.visible;
        layer.offset = [row.x, row.y];
        layer.locked = row.lock_content;
        layer.opacity = row.opacity;
        layer.blend = match row.mode {
            0 | 28 => Blend::Normal,
            3 | 30 => Blend::Multiply,
            4 | 31 => Blend::Screen,
            23 => Blend::Overlay,
            5 | 19 | 45 => Blend::SoftLight,
            18 | 44 => Blend::HardLight,
            6 | 32 => Blend::Difference,
            7 | 33 => Blend::LinearDodge,
            8 | 34 => Blend::Subtract,
            9 | 35 => Blend::Darken,
            10 | 36 => Blend::Lighten,
            _ => {
                warning = true;
                Blend::Normal
            }
        };
        if row.apply_mask
            && let Some((_, mask)) = archive.layer_mask(i, &mut budget, &|| true)?
        {
            layer.mask = Some(Arc::new(xcf_pixels(mask)?));
        }
        cost += layer.cost();
        ensure!(cost <= MAX_STORAGE, "레이어 크기 한도를 초과합니다.");
        layers.push(layer);
    }
    let mut doc = Paper::new(name, doc.width, doc.height, layers)?;
    if warning {
        doc.warning =
            Some("XCF 그룹은 개별 레이어로 열고 일부 혼합 모드는 표준으로 변환했습니다.".into());
    }
    Ok(doc)
}
