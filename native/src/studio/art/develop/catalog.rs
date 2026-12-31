//! The .olight catalog and its content-addressed originals share the wire
//! format used by the original LightCraft importer. Keep opaque metadata,
//! versions, keywords and local adjustments for editors that understand them.
use super::*;
use serde_json::{Value, json};
use siphasher::sip128::{Hasher128, SipHasher13};
use std::{
    collections::{BTreeMap, BTreeSet},
    hash::Hasher,
};

const METADATA: &str = "Officer/1/catalog.json";

pub(super) fn key(bytes: &[u8]) -> String {
    let mut hasher = SipHasher13::new_with_keys(0x4c69_6768_7443_7261, 0x6674_2043_6f6e_7465);
    hasher.write(bytes);
    format!("{:032x}", hasher.finish128().as_u128())
}

fn settings(source: &Value) -> Result<Recipe> {
    let d = &source["develop"];
    let read = |prop: &str, field: &str| d[prop][field].as_f64().unwrap_or_default() as f32;
    let mut tone = Tone {
        exposure: read("light", "exposure"),
        contrast: read("light", "contrast"),
        highlights: read("light", "highlights"),
        shadows: read("light", "shadows"),
        whites: read("light", "whites"),
        blacks: read("light", "blacks"),
        vibrance: read("color", "vibrance"),
        saturation: read("color", "saturation"),
        temperature: if d["wb"]["mode"] == "custom" {
            (read("wb", "temp") - 6500.) / 50.
        } else {
            0.
        },
        tint: read("wb", "tint").clamp(-100., 100.),
        texture: read("effects", "texture"),
        clarity: read("effects", "clarity"),
        dehaze: read("effects", "dehaze"),
        sharpen_amount: read("detail", "sharpen_amount"),
        noise_color: read("detail", "nr_color"),
        noise_luminance: read("detail", "nr_luminance"),
        grain_amount: read("grain", "amount"),
        vignette_amount: read("vignette", "amount"),
        curve_lights: read("curve", "lights"),
        curve_darks: read("curve", "darks"),
    };
    if let Some((temp, tint)) = d["wb"]["mode"].as_str().and_then(illuminant) {
        tone.temperature = temp;
        tone.tint = tint;
    }
    if d["treatment"] == "bw" {
        tone.saturation = -100.;
    }
    tone.temperature = tone.temperature.clamp(-100., 100.);
    tone.settings()?;
    let rect = &d["crop"]["geometry"]["rect"];
    let edge = |key: &str, default: f64| rect[key].as_f64().unwrap_or(default) as f32;
    let crop = [
        edge("x0", 0.),
        edge("y0", 0.),
        edge("x1", 1.),
        edge("y1", 1.),
    ];
    ensure!(
        crop.iter().all(|v| (0.0..=1.0).contains(v)) && crop[0] < crop[2] && crop[1] < crop[3],
        "잘못된 자르기 영역입니다."
    );
    let mut rotate = match d["orientation"].as_str() {
        Some("Rotate90" | "Transpose") => 1,
        Some("Rotate180" | "FlipV") => 2,
        Some("Rotate270" | "Transverse") => 3,
        _ => 0,
    };
    let vertical = d["crop"]["flip_v"] == true;
    if vertical {
        rotate = (rotate + 2) % 4;
    }
    let mirror = matches!(
        d["orientation"].as_str(),
        Some("FlipH" | "FlipV" | "Transpose" | "Transverse")
    ) ^ vertical
        ^ (d["crop"]["flip_h"] == true);
    Ok(Recipe {
        tone,
        rotate,
        mirror,
        crop,
    })
}

fn merge(target: &mut Value, update: Value) {
    if let (Some(old), Some(changes)) = (target.as_object_mut(), update.as_object()) {
        for (key, value) in changes {
            merge(old.entry(key).or_insert(Value::Null), value.clone());
        }
    } else {
        *target = update;
    }
}

fn develop_fields(recipe: &Recipe) -> Value {
    let Recipe {
        tone: s,
        rotate,
        mirror,
        crop: [x0, y0, x1, y1],
    } = recipe;
    json!({
        "light":{"exposure":s.exposure,"contrast":s.contrast,"highlights":s.highlights,"shadows":s.shadows,"whites":s.whites,"blacks":s.blacks},
        "color":{"vibrance":s.vibrance,"saturation":s.saturation},
        "effects":{"texture":s.texture,"clarity":s.clarity,"dehaze":s.dehaze},
        "detail":{"sharpen_amount":s.sharpen_amount,"nr_color":s.noise_color,"nr_luminance":s.noise_luminance},
        "vignette":{"amount":s.vignette_amount}, "grain":{"amount":s.grain_amount},
        "curve":{"lights":s.curve_lights,"darks":s.curve_darks},
        "crop":{"geometry":{"rect":{"x0":x0,"y0":y0,"x1":x1,"y1":y1},"angle":0.},"flip_h":mirror,"flip_v":false},
        "orientation":(["Normal","Rotate90","Rotate180","Rotate270"][*rotate as usize]),
        "wb":{"mode":if s.temperature==0. && s.tint==0. {"asShot"} else {"custom"},"temp":6500.+s.temperature*50.,"tint":s.tint}
    })
}

/// Preserve upstream values that are more precise than the controls offered
/// here, including profiles, crop angle, WB presets, local masks and versions.
/// Never write approximations of controls the user did not touch.
fn changed(before: &Value, after: &Value) -> Option<Value> {
    if before == after {
        return None;
    }
    if let (Some(old), Some(new)) = (before.as_object(), after.as_object()) {
        let mut changes = serde_json::Map::new();
        for (k, v) in new {
            if let Some(edit) = changed(old.get(k).unwrap_or(&Value::Null), v) {
                changes.insert(k.clone(), edit);
            }
        }
        Some(Value::Object(changes))
    } else {
        Some(after.clone())
    }
}

fn record(entry: &Entry) -> Result<Value> {
    let mut out = (*entry.metadata).clone();
    let ext = archive::extension(Path::new(&entry.name));
    let recipe = &entry.recipe;
    if out.get("id").is_some() {
        let original = settings(&out)?;
        let after = develop_fields(recipe);
        if let Some(mut changes) = changed(&develop_fields(&original), &after) {
            // WB presets and the two-step orientation each encode one
            // control across several coupled parameters.
            if changes.get("wb").is_some() {
                changes["wb"] = after["wb"].clone();
            }
            if recipe.rotate != original.rotate || recipe.mirror != original.mirror {
                changes["orientation"] = after["orientation"].clone();
                changes["crop"]["flip_h"] = json!(recipe.mirror);
                changes["crop"]["flip_v"] = json!(false);
            }
            if out["develop"]["treatment"] == "bw"
                && recipe.tone.saturation != original.tone.saturation
            {
                changes["treatment"] = json!("color");
            }
            merge(&mut out["develop"], changes);
        }
        out["id"] = json!(entry.id);
        out["rating"] = json!(entry.rating);
    } else {
        merge(
            &mut out,
            json!({
                "id":entry.id, "source":{"type":"file","path":format!("web/{}/{}",entry.key,entry.name)},
                "file_name":entry.name,"format":ext.to_uppercase(),"file_size":entry.original.len(),
                "width":entry.width,"height":entry.height,"rating":entry.rating,
                "kind":if camera::is_raw(&ext) {"raw"} else {"image"},
                "content_hash":entry.key,"develop":develop_fields(recipe)
            }),
        );
    }
    if !out["imported"].is_string() {
        out["imported"] = json!("");
    }
    Ok(out)
}

pub(super) fn save(album: &Album, path: &Path) -> Result<()> {
    let mut catalog = (*album.metadata).clone();
    let mut photos = serde_json::Map::new();
    for photo in &album.photos {
        photos.insert(photo.id.to_string(), record(photo)?);
    }
    catalog["photos"] = Value::Object(photos);
    catalog["next_photo"] = json!(album.next_id);
    catalog["folio_batch"] = serde_json::to_value(&album.batch)?;
    let selected = album.photos.get(album.selected).map(|p| p.id);
    let metadata = serde_json::to_vec(&(catalog, selected))?;
    ensure!(metadata.len() <= 32 * MIB, "사진 보정 기록이 너무 큽니다.");
    let mut zip = archive::Writer::create(path)?;
    zip.put(METADATA, &metadata, false)?;
    let mut seen = BTreeSet::new();
    for entry in &album.photos {
        if seen.insert(&entry.key) {
            zip.put(&format!("originals/{}", entry.key), &entry.original, false)?;
        }
    }
    zip.finish()
}

pub(super) fn open(bytes: &[u8]) -> Result<Album> {
    let mut parts = archive::unpack(bytes)?;
    let meta = parts
        .remove(METADATA)
        .context("사진 보정 기록을 찾을 수 없습니다.")?;
    ensure!(
        meta.len() <= 32 * MIB && parts.len() <= 4096,
        "사진 보관함이 너무 큽니다."
    );
    let (mut catalog, active): (Value, Option<u64>) = serde_json::from_slice(&meta)?;
    ensure!(catalog.is_object(), "잘못된 사진 보관함입니다.");
    let batch: Batch =
        serde_json::from_value(catalog.get("folio_batch").cloned().unwrap_or(json!({})))?;
    batch.validate()?;
    let mut originals = BTreeMap::new();
    for (part, bytes) in parts {
        let hash = part
            .strip_prefix("originals/")
            .context("알 수 없는 사진 자료입니다.")?;
        ensure!(
            key(&bytes) == hash,
            "프로젝트의 원본 사진이 손상되었습니다."
        );
        originals.insert(hash.to_owned(), Arc::new(bytes));
    }
    let mut photos = Vec::new();
    let records = catalog["photos"].take();
    let records = records.as_object().context("사진 목록이 없습니다.")?;
    ensure!(
        records.len() <= 4096 && (!records.is_empty() || active.is_none()),
        "사진 목록을 확인하세요."
    );
    let mut next_id = catalog["next_photo"].as_u64().unwrap_or(1);
    let mut used = BTreeSet::new();
    for (number, stored) in records {
        let id = stored["id"].as_u64().context("사진 식별자가 없습니다.")?;
        ensure!(
            id.to_string() == *number && id < u64::MAX,
            "잘못된 사진 식별자입니다."
        );
        next_id = next_id.max(id + 1);
        let name = stored["file_name"]
            .as_str()
            .context("사진 이름이 없습니다.")?;
        ensure!(
            !name.is_empty() && name.len() <= 4096 && !name.contains(['/', '\\', '\0']),
            "사진 이름을 확인하세요."
        );
        let path = stored["source"]["path"]
            .as_str()
            .context("프로젝트의 원본 파일이 필요합니다.")?;
        let (key, leaf) = path
            .strip_prefix("web/")
            .and_then(|rest| rest.split_once('/'))
            .context("원본 파일 경로를 확인하세요.")?;
        ensure!(
            name == leaf && stored["source"]["type"] == "file",
            "잘못된 사진 경로입니다."
        );
        let original = originals
            .get(key)
            .context("프로젝트에 원본 파일이 없습니다.")?
            .clone();
        used.insert(key);
        let dimension =
            |k: &str| stored[k].as_u64().unwrap_or_default().min(u32::MAX as u64) as u32;
        let (width, height) = (dimension("width"), dimension("height"));
        raster::dimensions(width, height)?;
        photos.push(Entry {
            name: name.into(),
            id,
            key: key.into(),
            original,
            width,
            height,
            rating: stored["rating"].as_u64().unwrap_or(0).min(5) as u8,
            recipe: settings(stored)?,
            metadata: Arc::new(stored.clone()),
        });
    }
    ensure!(
        used.len() == originals.len(),
        "보관함에 연결되지 않은 사진이 있습니다."
    );
    photos.sort_by_key(|p| p.id);
    let selected = photos
        .iter()
        .position(|p| Some(p.id) == active)
        .unwrap_or(0);
    Ok(Album {
        photos,
        selected,
        next_id,
        metadata: Arc::new(catalog),
        batch,
    })
}

#[cfg(test)]
mod tests {
    use super::super::super::check::*;
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn editing_exposure_keeps_unrelated_catalog_fields_exactly() -> Result<()> {
        let dir = tempdir()?;
        let path = dir.path().join("input.png");
        png(&path, 12, 8)?;
        let mut doc = Develop::open(false, Some(&path))?;
        let entry = &mut doc.journal.state.photos[0];
        let mut metadata = record(entry)?;
        let crop = json!({"flip_v":true,"geometry":{"angle":17.733,"rect":{"x0":0.123456789,"y0":0.,"x1":1.,"y1":1.}}});
        let wb = json!({"mode":"cloudy","temp":5820,"tint":3});
        metadata["develop"]["crop"] = crop.clone();
        metadata["develop"]["wb"] = wb.clone();
        metadata["develop"]["treatment"] = json!("bw");
        metadata["develop"]["color"]["saturation"] = json!(18.3757);
        metadata["develop"]["local"] = json!({"stroke":[1,2,3]});
        entry.recipe = settings(&metadata)?;
        entry.metadata = Arc::new(metadata);
        let project = dir.path().join("album.olight");
        doc.event(field("tone.exposure", "0.75"))?;
        doc.write(&project, "")?;
        let reopened = Develop::open(false, Some(&project))?;
        let photo = reopened.journal.state.current()?;
        assert_eq!(photo.recipe.tone.exposure, 0.75);
        let d = &photo.metadata["develop"];
        assert_eq!(d["crop"], crop);
        assert_eq!(d["wb"], wb);
        assert_eq!(d["color"]["saturation"], 18.3757);
        assert_eq!(d["local"]["stroke"][2], 3);
        Ok(())
    }

    #[test]
    fn removing_last_original_allows_saving_and_reusing_the_batch_recipe() -> Result<()> {
        let dir = tempdir()?;
        let input = dir.path().join("source.png");
        png(&input, 30, 18)?;
        let mut doc = Develop::open(true, Some(&input))?;
        doc.event(field("width", "200"))?;
        doc.event(action("remove"))?;
        let project = dir.path().join("recipe.fbatch");
        assert!(doc.autosave(&project)?);
        let mut again = Develop::open(true, Some(&project))?;
        assert_eq!(again.journal.state.batch.width, 200);
        assert!(again.journal.state.photos.is_empty());
        again.view(SIZE)?;
        again.event(Event::Files("drop".into(), vec![input]))?;
        assert_eq!(again.journal.state.photos.len(), 1);
        Ok(())
    }
}
