//! PhotoCraft v1 pixel planes and type. Tiles are addressed in absolute document
//! coordinates, including negative coordinates. The optional Folio bounds
//! remember transparent layer margins which a sparse surface cannot express.
use super::*;
use craft_pcraft_bundle::{Limits, ObjectKind, ZipBundle, ZipBundleWriter};
use serde_json::{Value, json};

const SIDE: i32 = 256;
const GENERATOR: &str = "Folio GPUI raster 1";

fn surface(
    bundle: &mut ZipBundleWriter,
    img: &RgbaImage,
    [x, y]: [i32; 2],
    mask: bool,
    budget: &mut usize,
) -> Result<Value> {
    let channels = if mask { 1 } else { 4 };
    let default = if mask { 255 } else { 0 };
    let r = x + img.width() as i32;
    let b = y + img.height() as i32;
    let mut tile = vec![default; SIDE as usize * SIDE as usize * channels];
    let mut tiles = vec![];
    for ty in y.div_euclid(SIDE)..=(b - 1).div_euclid(SIDE) {
        for tx in x.div_euclid(SIDE)..=(r - 1).div_euclid(SIDE) {
            tile.fill(default);
            let (left, top) = (tx * SIDE, ty * SIDE);
            let l = x.max(left);
            let width = (r.min(left + SIDE) - l) as usize;
            for row in y.max(top)..b.min(top + SIDE) {
                let i = (((row - y) as usize * img.width() as usize) + (l - x) as usize) * 4;
                let j = ((row - top) * SIDE + l - left) as usize * channels;
                let src = &img.as_raw()[i..i + 4 * width];
                if mask {
                    for (d, s) in tile[j..j + width].iter_mut().zip(src.as_chunks::<4>().0) {
                        *d = s[0];
                    }
                } else {
                    tile[j..j + 4 * width].copy_from_slice(src);
                }
            }
            if tile.iter().all(|v| *v == default) {
                continue;
            }
            // A sparse plane can span many partially filled tiles. Charge
            // every reference, including repeated content-addressed tiles,
            // exactly as the decoder will when reopening the document.
            *budget = budget
                .checked_sub(tile.len())
                .context("사진 타일이 너무 많습니다.")?;
            let path = bundle.add_object(ObjectKind::Tile, &tile)?;
            let hash = path
                .strip_prefix("tiles/")
                .and_then(|s| s.strip_suffix(".zst"))
                .context("픽셀 타일 경로를 확인하세요.")?;
            tiles.push(json!({"tx":tx,"ty":ty,"hash":hash}));
        }
    }
    Ok(json!({
        "format":{"mode":if mask{"Grayscale"}else{"Rgb"},"sample":"U8","alpha":!mask},
        "default":if mask{"ff"}else{"00000000"},"tiles":tiles,
    }))
}

fn base(id: usize, name: &str, locked: bool) -> Value {
    json!({
        "id":id,"name":name,"visible":true,
        "locks":{"pixels":false,"position":false,"transparency":false,"artboard":false,"all":locked},
        "blend":"Normal","opacity":1.0,"fill_opacity":1.0,"clipped":false,
        "effects":{"enabled":true,"items":[]},"label":"None","psd_blocks":[]
    })
}

pub(super) fn save(paper: &Paper) -> Result<Vec<u8>> {
    let mut bundle = ZipBundleWriter::default();
    let mut budget = archive::LIMIT;
    let mut layers = vec![];
    for (i, layer) in paper.layers.iter().enumerate() {
        let mut m = base(i + 2, &layer.name, layer.locked);
        m["visible"] = json!(layer.visible);
        m["opacity"] = json!(layer.opacity);
        m["blend"] = json!(layer.blend);
        m["folio_bounds"] = json!(layer.bounds());
        let pixels = surface(&mut bundle, &layer.pixels, layer.offset, false, &mut budget)?;
        m["content"] = if let Some(text) = &layer.text {
            text.record(layer.offset, pixels)?
        } else {
            json!({"kind":"raster","surface":pixels})
        };
        if let Some(mask) = &layer.mask {
            let pixels = surface(&mut bundle, mask, layer.offset, true, &mut budget)?;
            m["mask"] =
                json!({"enabled":true,"linked":true,"density":1.0,"feather":0.0,"surface":pixels});
        }
        layers.push(m);
    }
    if paper.tone != Tone::default() {
        let mut adjustment = base(layers.len() + 2, "사진 보정", false);
        adjustment["content"] = json!({
            "kind":"adjustment","adjustment":{"RawDevelop":{"settings":paper.tone}}
        });
        layers.push(adjustment);
    }
    let manifest = json!({
        "format_version":1,"generator":GENERATOR,"thumbnail":"thumb.png","composite":"composite/preview.png",
        "full_composite":"composite/full.png",
        "document":{
            "id":1,"name":paper.name,"size":{"width":paper.width,"height":paper.height},
            "resolution_dpi":96.0,"mode":"Rgb","depth":"U8","layers":layers,"channels":[],
            "guides":{"horizontal":[],"vertical":[]},"metadata":{"psd_resources":[],"psd_global_blocks":[]},
            "global_light":{"angle":120.0,"altitude":30.0},"folio_selected":paper.selected
        }
    });
    let manifest = serde_json::to_vec(&manifest)?;
    ensure!(
        manifest.len() as u64 <= limits().max_manifest_bytes,
        "레이어 기록이 너무 큽니다."
    );
    bundle.set_manifest(manifest)?;
    let composite = paper.render(0, false)?;
    for (path, limit) in [
        ("thumb.png", 256),
        ("composite/preview.png", 1280),
        ("composite/full.png", 0),
    ] {
        let resized;
        let img = if limit > 0 && paper.width.max(paper.height) > limit {
            let (w, h) = raster::scaled(paper.width, paper.height, limit, false);
            resized = ops::thumbnail(&composite, w, h);
            &resized
        } else {
            &composite
        };
        bundle.set_preview(path, raster::encode(img, "png", 90)?)?;
    }
    let bytes = bundle.finish()?;
    ensure!(
        bytes.len() <= archive::LIMIT,
        "사진 프로젝트가 512MB를 초과합니다."
    );
    // Validate the entry count and uncompressed ZIP sizes before allowing
    // the desktop's atomic save to replace a previous, readable project.
    ZipBundle::open(&bytes, limits())?;
    Ok(bytes)
}

fn read_surface(
    bundle: &mut ZipBundle<'_>,
    surface: &Value,
    bounds: [i32; 4],
    mask: bool,
    budget: &mut usize,
) -> Result<RgbaImage> {
    let [x, y, w, h] = bounds;
    let format = &surface["format"];
    let gray = matches!(format["mode"].as_str(), Some("Grayscale" | "Bitmap"));
    ensure!(
        gray || (!mask && matches!(format["mode"].as_str(), Some("Rgb" | "Indexed"))),
        "RGB 또는 그레이스케일 레이어만 편집할 수 있습니다."
    );
    let sample = match format["sample"].as_str() {
        Some("U8") => 1,
        Some("U16") => 2,
        Some("F32") => 4,
        _ => bail!("사진의 픽셀 정밀도를 확인하세요."),
    };
    let colors = if gray { 1 } else { 3 };
    let alpha = format["alpha"] == true;
    let stride = (colors + usize::from(alpha)) * sample;
    let raw = surface["default"]
        .as_str()
        .context("타일의 기본 픽셀이 없습니다.")?;
    ensure!(
        raw.len() == 2 * stride && raw.is_ascii(),
        "기본 픽셀을 확인하세요."
    );
    let default = (0..stride)
        .map(|i| u8::from_str_radix(&raw[i * 2..i * 2 + 2], 16))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let pixel = |p: &[u8]| {
        // PhotoCraft's tile records are little-endian on every host.
        let read = |channel: usize| {
            let i = channel * sample;
            match sample {
                1 => p[i],
                2 => ((u16::from_le_bytes([p[i], p[i + 1]]) as u32 + 128) / 257) as u8,
                _ => {
                    (f32::from_le_bytes([p[i], p[i + 1], p[i + 2], p[i + 3]]) * 255.).round() as u8
                }
            }
        };
        let a = if alpha && !mask { read(colors) } else { 255 };
        let r = read(0);
        if gray {
            Rgba([r, r, r, a])
        } else {
            Rgba([r, read(1), read(2), a])
        }
    };
    let mut image = RgbaImage::from_pixel(w as u32, h as u32, pixel(&default));
    let tiles = surface["tiles"]
        .as_array()
        .context("픽셀 타일이 없습니다.")?;
    let mut used = std::collections::HashSet::new();
    for tile in tiles {
        let tx: i32 = serde_json::from_value(tile["tx"].clone())?;
        let ty: i32 = serde_json::from_value(tile["ty"].clone())?;
        ensure!(used.insert((tx, ty)), "중복된 픽셀 타일입니다.");
        ensure!(
            tx.unsigned_abs() <= 4096 && ty.unsigned_abs() <= 4096,
            "타일 위치를 확인하세요."
        );
        let (left, top) = (tx * SIDE, ty * SIDE);
        if left >= x + w || top >= y + h || left + SIDE <= x || top + SIDE <= y {
            continue;
        }
        let size = stride * SIDE as usize * SIDE as usize;
        *budget = budget
            .checked_sub(size)
            .context("사진 타일이 너무 많습니다.")?;
        let hash = tile["hash"].as_str().context("픽셀 식별자가 없습니다.")?;
        let bytes = bundle.object(&format!("tiles/{hash}.zst"))?;
        ensure!(bytes.len() == size, "픽셀 타일 크기가 잘못되었습니다.");
        let l = x.max(left);
        let width = ((x + w).min(left + SIDE) - l) as usize;
        for row in y.max(top)..(y + h).min(top + SIDE) {
            let i = ((row - y) * w + l - x) as usize * 4;
            let j = ((row - top) * SIDE + l - left) as usize * stride;
            let buf = &mut image.as_mut()[i..i + 4 * width];
            let src = &bytes[j..j + stride * width];
            if sample == 1 && stride == 4 {
                buf.copy_from_slice(src);
            } else {
                for (d, p) in buf
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .zip(src.chunks_exact(stride))
                {
                    d.copy_from_slice(&pixel(p).0);
                }
            }
        }
    }
    Ok(image)
}

struct Entry<'a> {
    record: &'a Value,
    visible: bool,
    locked: bool,
}

/// Unmasked pass-through groups simply forward their children's blend stack.
/// Keep each editable plane, carrying the inherited visibility and locks.
fn collect<'a>(
    records: &'a [Value],
    visible: bool,
    locked: bool,
    entries: &mut Vec<Entry<'a>>,
    visited: &mut usize,
) -> Result<()> {
    for record in records {
        *visited += 1;
        ensure!(
            *visited <= MAX_LAYERS * 2 + 1,
            "레이어와 그룹이 너무 많습니다."
        );
        ensure!(
            record["clipped"] != true
                && record["vector_mask"].is_null()
                && record["effects"]["items"]
                    .as_array()
                    .is_none_or(Vec::is_empty),
            "효과 또는 고급 레이어가 포함된 사진입니다."
        );
        let visible = visible && record["visible"] != false;
        let locked = locked || record["locks"]["all"] == true || record["locks"]["pixels"] == true;
        let content = &record["content"];
        if content["kind"] == "group" {
            ensure!(
                record["blend"] == "PassThrough"
                    && record["mask"].is_null()
                    && record["opacity"].as_f64().unwrap_or(1.) == 1.
                    && record["fill_opacity"].as_f64().unwrap_or(1.) == 1.
                    && content["artboard"].is_null()
                    && content["frame_stroke"].is_null(),
                "독립적으로 합성된 레이어 그룹입니다."
            );
            let children = content["children"]
                .as_array()
                .context("그룹에 레이어 목록이 없습니다.")?;
            collect(children, visible, locked, entries, visited)?;
        } else {
            ensure!(entries.len() <= MAX_LAYERS, "레이어가 너무 많습니다.");
            entries.push(Entry {
                record,
                visible,
                locked,
            });
        }
    }
    Ok(())
}

fn layers(bundle: &mut ZipBundle<'_>, manifest: &Value, w: u32, h: u32) -> Result<Paper> {
    let doc = &manifest["document"];
    let records = doc["layers"]
        .as_array()
        .context("레이어 목록이 없습니다.")?;
    let mut entries = Vec::new();
    let mut visited = 0;
    collect(records, true, false, &mut entries, &mut visited)?;
    let grouped = visited != entries.len();
    let mut storage = MAX_STORAGE;
    let mut budget = archive::LIMIT;
    let mut layers = vec![];
    let mut tone = Tone::default();
    let native = manifest["generator"] == GENERATOR;
    let mut rasterized = false;
    let mut converted = false;
    let dpi = doc["resolution_dpi"].as_f64().unwrap_or(96.);
    for (index, entry) in entries.iter().enumerate() {
        let record = entry.record;
        let content = &record["content"];
        if content["kind"] == "adjustment"
            && index + 1 == entries.len()
            && record["mask"].is_null()
            && record["opacity"].as_f64().unwrap_or(1.) == 1.
            && record["fill_opacity"].as_f64().unwrap_or(1.) == 1.
            && record["blend"] == "Normal"
            && let Some(settings) = content["adjustment"]["RawDevelop"].get("settings")
        {
            if entry.visible {
                tone = serde_json::from_value(settings.clone())?;
            }
            continue;
        }
        let bounds = if native {
            serde_json::from_value(record["folio_bounds"].clone())?
        } else {
            [0, 0, w as i32, h as i32]
        };
        let [x, y, width, height] = bounds;
        ensure!(
            x.unsigned_abs() <= MAX_OFFSET as u32 && y.unsigned_abs() <= MAX_OFFSET as u32,
            "레이어 위치를 확인하세요."
        );
        raster::dimensions(width as u32, height as u32)?;
        let mask = record
            .get("mask")
            .filter(|m| !m.is_null() && m["enabled"] != false);
        storage = storage
            .checked_sub(width as usize * height as usize * 4 * (1 + usize::from(mask.is_some())))
            .context("사진이 너무 큽니다.")?;
        // Read only stored pixels for linked files and unsupported styles.
        // A smart object's source never participates in file resolution.
        let (plane, text) = match content["kind"].as_str() {
            Some("raster") => (&content["surface"], None),
            Some("text") => {
                let parsed = text::Type::read(content, dpi, [x, y]);
                let text = if native { Some(parsed?) } else { parsed.ok() };
                rasterized |= text.is_none();
                (&content["cache"], text)
            }
            Some("shape" | "smart") if !native => {
                rasterized = true;
                (&content["cache"], None)
            }
            _ => bail!("지원되지 않는 사진 레이어입니다."),
        };
        converted |= plane["format"]["sample"] != "U8"
            || plane["format"]["mode"] != "Rgb"
            || mask.is_some_and(|m| m["surface"]["format"]["sample"] != "U8");
        let pixels = read_surface(bundle, plane, bounds, false, &mut budget)?;
        let mut layer = Layer::new(record["name"].as_str().unwrap_or("레이어"), pixels);
        layer.text = text;
        if let Some(mask) = mask {
            layer.mask = Some(Arc::new(read_surface(
                bundle,
                &mask["surface"],
                bounds,
                true,
                &mut budget,
            )?));
        }
        layer.offset = [x, y];
        layer.visible = entry.visible;
        layer.locked = entry.locked;
        layer.blend = serde_json::from_value(record["blend"].clone())?;
        layer.opacity = (record["opacity"].as_f64().unwrap_or(1.)
            * record["fill_opacity"].as_f64().unwrap_or(1.)) as f32;
        layers.push(layer);
    }
    let mut paper = Paper::new(doc["name"].as_str().unwrap_or("사진").into(), w, h, layers)?;
    paper.tone = tone;
    if !grouped && let Some(i) = doc["folio_selected"].as_u64() {
        paper.selected = i as usize;
    }
    if grouped || converted || rasterized || !native {
        let mut note = String::from("원본을 유지하고 사본으로 엽니다.");
        if grouped {
            note.push_str(" 그룹을 개별 레이어로 열었습니다.");
        }
        if converted {
            note.push_str(" 픽셀은 8비트 RGB로 변환했습니다.");
        }
        if rasterized {
            note.push_str(" 고급 문자·도형·스마트 개체는 저장된 픽셀 레이어로 가져왔습니다.");
        }
        if !native {
            note.push_str(" 고급 속성과 메타데이터는 원본에 남습니다.");
        }
        paper.warning = Some(note);
    }
    paper.validate()?;
    Ok(paper)
}

fn limits() -> Limits {
    Limits {
        max_entries: 16384,
        max_total_bytes: archive::LIMIT as u64,
        max_manifest_bytes: 16 * MIB as u64,
        max_object_bytes: archive::LIMIT as u64,
        max_decoded_object_bytes: (16 * SIDE * SIDE) as u64,
    }
}
pub(super) fn open(bytes: &[u8]) -> Result<Paper> {
    let mut bundle = ZipBundle::open(bytes, limits())?;
    let manifest: Value = serde_json::from_slice(&bundle.manifest()?)?;
    ensure!(
        manifest["format_version"] == 1,
        "지원되지 않는 PhotoCraft 프로젝트 버전입니다."
    );
    let doc = &manifest["document"];
    let w: u32 = serde_json::from_value(doc["size"]["width"].clone())?;
    let h: u32 = serde_json::from_value(doc["size"]["height"].clone())?;
    raster::dimensions(w, h)?;
    match layers(&mut bundle, &manifest, w, h) {
        Ok(paper) => Ok(paper),
        Err(reason) if manifest["generator"] != GENERATOR => {
            let Some(preview) = bundle.preview("composite/full.png")? else {
                return Err(reason);
            };
            let image = raster::decode(&preview, "png")?.into_rgba8();
            ensure!(
                image.dimensions() == (w, h),
                "저장된 합성 이미지가 원본과 다릅니다."
            );
            let mut paper =
                Paper::from_image(doc["name"].as_str().unwrap_or("합성 이미지").into(), image)?;
            paper.warning = Some(
                "이 문서의 고급 레이어는 합성 이미지 사본으로 열었습니다. 원본은 유지됩니다."
                    .into(),
            );
            Ok(paper)
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_layer_budget_counts_partial_tiles_and_shared_references() {
        let mut writer = ZipBundleWriter::default();
        let pixels = RgbaImage::from_pixel(1, 257, Rgba([90, 100, 120, 255]));
        let mut available = 4 * 256 * 256;
        assert!(surface(&mut writer, &pixels, [0, 0], false, &mut available).is_err());
        assert_eq!(available, 0);
    }

    #[test]
    fn deep_group_keeps_separate_planes_and_never_reads_a_smart_link() -> Result<()> {
        let mut writer = ZipBundleWriter::default();
        let mut tile = vec![0; 8 * 256 * 256];
        tile[..8].copy_from_slice(&[0, 0, 0, 128, 255, 255, 0, 64]);
        let path = writer.add_object(ObjectKind::Tile, &tile)?;
        let hash = path
            .strip_prefix("tiles/")
            .unwrap()
            .strip_suffix(".zst")
            .unwrap();
        let image = json!({
            "default":"0000000000000000","format":{"mode":"Rgb","sample":"U16","alpha":true},
            "tiles":[{"tx":0,"ty":0,"hash":hash}]
        });
        let mut bottom = base(2, "16비트", false);
        bottom["content"] = json!({"kind":"raster","surface":image});
        let mut object = base(4, "스마트 개체", false);
        object["content"] = json!({
            "kind":"smart","source":{"linked":"file:///never-resolve-me.png"},
            "cache":{"default":"0000003f0000803e","format":{"mode":"Grayscale","sample":"F32","alpha":true},"tiles":[]}
        });
        let mut group = base(3, "묶음", true);
        group["visible"] = json!(false);
        group["blend"] = json!("PassThrough");
        group["content"] = json!({"kind":"group","children":[object]});
        let manifest = json!({
            "format_version":1,"generator":"PhotoCraft",
            "document":{"name":"photo","size":{"width":2,"height":1},"layers":[bottom,group]}
        });
        writer.set_manifest(serde_json::to_vec(&manifest)?)?;
        let doc = open(&writer.finish()?)?;
        assert_eq!(doc.layers.len(), 2);
        assert!(doc.warning.as_deref().unwrap().contains("8비트 RGB"));
        assert_eq!(doc.layers[0].pixels[(0, 0)].0, [0, 128, 255, 64]);
        assert_eq!(doc.layers[0].pixels[(1, 0)].0, [0; 4]);
        assert_eq!(doc.layers[1].pixels[(0, 0)].0, [128, 128, 128, 64]);
        assert!(doc.layers[1].locked && !doc.layers[1].visible);
        assert!(open(&save(&doc)?)?.warning.is_none());
        Ok(())
    }
}
