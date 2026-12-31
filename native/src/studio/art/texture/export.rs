//! Export from the authoritative 16-bit compositor. The upstream CPU map
//! renderer handles UV padding, baked maps, height detail, color spaces and
//! normal conventions. No preview pixels enter a project or a texture export.
use super::*;
use texturecraft_compose::BakedMaps;
use texturecraft_formats::{self as formats, ExportInput, ExportOptions, ExportedFile, export};

fn map_options(only: Option<Channel>) -> Result<ExportOptions> {
    let mut preset =
        formats::builtin_preset(formats::DEFAULT_PRESET).context("PBR 출력 설정이 없습니다.")?;
    for spec in &mut preset.maps {
        let suffix = spec
            .file
            .strip_prefix("$mesh_$textureSet_")
            .unwrap_or("$channel");
        spec.file = if suffix == "$channel" {
            export::channel_label(spec)
        } else {
            suffix
        }
        .to_owned();
    }
    if let Some(channel) = only {
        preset.maps.retain(|m| m.file == channel.id());
        ensure!(
            !preset.maps.is_empty(),
            "선택한 채널은 이미지로 내보낼 수 없습니다."
        );
    }
    let mut options = ExportOptions::new(preset);
    options.atlas = true;
    Ok(options)
}

impl Texture {
    fn exported(&self, index: usize, options: &ExportOptions) -> Result<Vec<ExportedFile>> {
        let model = &self.journal.state;
        let set = &model.project.texture_sets[index];
        let full;
        let surface = if let Some(s) = self.sets.get(&index)
            && s.size() == set.size()
            && set
                .channel_list()
                .iter()
                .all(|c| s.composite.channels.contains_key(c))
        {
            s
        } else {
            full = compose::CompositeSet::new(model, index, false)?;
            &full
        };
        let blank = BakedMaps::default();
        let coverage = surface.buffer.coverage_mask();
        let input = ExportInput {
            project: &model.project,
            ts: index,
            mesh_name: "Mesh",
            composite: &surface.composite,
            baked: model.baked.get(&index).unwrap_or(&blank),
            coverage: &coverage,
            seams: None,
        };
        let planned = formats::list_outputs(&model.project, index, input.mesh_name, options)?;
        ensure!(!planned.is_empty(), "내보낼 맵이 없습니다.");
        let mut files = vec![];
        let mut remaining = archive::LIMIT;
        export::render_planned_maps_streaming(
            &input,
            options,
            planned,
            64 * MIB as u64,
            &mut |batch| {
                for f in batch {
                    remaining = remaining.checked_sub(f.bytes.len()).ok_or_else(|| {
                        formats::FormatError::TooLarge("텍스처 출력이 512MB를 초과합니다.".into())
                    })?;
                    files.push(f);
                }
                Ok(())
            },
        )?;
        Ok(files)
    }

    pub(super) fn write_maps(&self, path: &Path, all: bool) -> Result<()> {
        let model = &self.journal.state;
        let options = map_options(None)?;
        let mut zip = archive::Writer::create(path)?;
        for index in 0..model.project.texture_sets.len() {
            if !all && index != model.set {
                continue;
            }
            for file in self.exported(index, &options)? {
                let name = if all {
                    format!("set-{:02}/{}", index + 1, file.name)
                } else {
                    file.name
                };
                zip.put(&name, &file.bytes, false)?;
            }
        }
        zip.finish()
    }

    pub(super) fn write_channel(&self, path: &Path) -> Result<()> {
        let options = map_options(Some(self.channel))?;
        let mut files = self.exported(self.journal.state.set, &options)?;
        ensure!(files.len() == 1, "선택한 채널이 비어 있습니다.");
        fs::write(path, files.remove(0).bytes)?;
        Ok(())
    }

    pub(super) fn write_mesh(&self, path: &Path, format: &str) -> Result<()> {
        let model = &self.journal.state;
        let mesh = &model.source.mesh;
        let name = &model.project.name;
        // A standalone OBJ contains the geometry, normals and UVs. It has
        // no material sidecars, so it need not render any texture maps.
        if format == "obj" {
            let bytes = formats::obj_bytes(mesh, name)?;
            ensure!(
                bytes.len() <= archive::LIMIT,
                "3D 모델이 512MB를 초과합니다."
            );
            fs::write(path, bytes)?;
            return Ok(());
        }
        let mut options = if format == "glb" {
            formats::glb_export_options()
        } else {
            formats::usd_export_options()
        };
        options.atlas = true;
        let mut materials = Vec::new();
        let mut remaining = archive::LIMIT;
        for id in 0..mesh.materials.len().max(1) {
            let Some(index) = model
                .project
                .texture_sets
                .iter()
                .position(|s| s.material == id)
            else {
                materials.push(vec![]);
                continue;
            };
            let files = self.exported(index, &options)?;
            for file in &files {
                remaining = remaining
                    .checked_sub(file.bytes.len())
                    .context("텍스처 합계가 512MB를 초과합니다.")?;
            }
            materials.push(files);
        }
        let bytes = if format == "glb" {
            let textures = materials
                .into_iter()
                .map(formats::GlbTextures::from_files)
                .collect::<Vec<_>>();
            formats::glb_bytes(mesh, name, &textures)?
        } else {
            let archive = formats::usd_bytes(mesh, name, &materials, formats::UsdFormat::Usdz)?;
            ensure!(
                archive.textures.is_empty(),
                "USDZ에 텍스처를 포함할 수 없습니다."
            );
            archive.bytes
        };
        ensure!(
            bytes.len() <= archive::LIMIT,
            "3D 모델이 512MB를 초과합니다."
        );
        fs::write(path, bytes)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::check::*;
    use super::*;
    use tempfile::tempdir;
    #[test]
    fn obj_button_exports_a_standalone_mesh_with_uvs() -> Result<()> {
        let dir = tempdir()?;
        let mut doc = Texture::open(None)?;
        doc.event(field("resolution", "128"))?;
        doc.event(action("mesh.cube"))?;
        let view = doc.view(SIZE)?;
        assert!(
            view.side
                .iter()
                .any(|c| matches!(c,Control::Export{id, ext, ..} if id=="obj" && ext=="obj"))
        );
        let path = dir.path().join("mesh.obj");
        let revision = doc.revision();
        doc.write(&path, "obj")?;
        assert_eq!(revision, doc.revision());
        let obj = fs::read_to_string(&path)?;
        for prefix in ["v ", "vt ", "vn ", "f "] {
            assert!(obj.lines().any(|row| row.starts_with(prefix)), "{prefix}");
        }
        assert!(!obj.contains("mtllib "));
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        let mut reopened = Texture::open(Some(&path))?;
        reopened.view(SIZE)?;
        Ok(())
    }
    #[test]
    fn exported_models_embed_their_textures_and_height_png_keeps_16_bits() -> Result<()> {
        let dir = tempdir()?;
        let mut doc = Texture::open(None)?;
        doc.event(field("resolution", "128"))?;
        doc.event(action("mesh.cube"))?;
        doc.event(action("pattern.checker"))?;
        doc.event(action("channel.height"))?;
        let png = dir.path().join("height.png");
        doc.write(&png, "png")?;
        assert!(matches!(
            image::open(&png)?,
            image::DynamicImage::ImageLuma16(_)
        ));
        let glb = dir.path().join("surface.glb");
        doc.write(&glb, "glb")?;
        let bytes = fs::read(&glb)?;
        assert_eq!(&bytes[..4], b"glTF");
        let k = u32::from_le_bytes(bytes[12..16].try_into()?) as usize;
        let json: serde_json::Value = serde_json::from_slice(&bytes[20..20 + k])?;
        assert!(json["images"].as_array().is_some_and(|v| v.len() >= 3));
        assert!(json["images"][0]["bufferView"].is_number());
        assert!(
            json["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"].is_number()
        );
        let mut imported = Texture::open(Some(&glb))?;
        imported.view(SIZE)?;
        let initial = imported.current_maps()?[&Channel::BaseColor].clone();
        assert!(
            initial.pixels().any(|p| p != &initial[(0, 0)]),
            "No embedded texture was imported"
        );
        assert_eq!(initial.dimensions(), (128, 128));
        let saved = dir.path().join("from-glb.tcraft");
        imported.write(&saved, "")?;
        let mut restored = Texture::open(Some(&saved))?;
        assert!(initial == restored.current_maps()?[&Channel::BaseColor]);
        let usdz = dir.path().join("surface.usdz");
        doc.write(&usdz, "usdz")?;
        let parts = archive::unpack(&fs::read(&usdz)?)?;
        assert!(
            parts
                .keys()
                .any(|name| name.ends_with(".usdc") || name.ends_with(".usda"))
        );
        assert!(parts.keys().filter(|name| name.ends_with(".png")).count() >= 3);
        Texture::open(Some(&usdz))?.view(SIZE)?;
        Ok(())
    }
    #[test]
    fn painting_color_does_not_erase_existing_height_normals() -> Result<()> {
        let mut doc = Texture::open(None)?;
        doc.event(field("resolution", "128"))?;
        doc.event(action("uv"))?;
        doc.event(action("channel.height"))?;
        doc.event(field("value", "100"))?;
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.uv_rect;
        let target = [x + w * 0.28, y + h * 0.32];
        doc.event(pointer(Phase::Down, target))?;
        doc.event(pointer(Phase::Up, target))?;
        let initial = doc.current_maps()?[&Channel::Normal].clone();
        assert!(initial.pixels().any(|p| p[2] < 253));
        doc.event(action("channel.baseColor"))?;
        doc.event(pointer(Phase::Down, target))?;
        doc.event(pointer(Phase::Up, target))?;
        assert!(initial == doc.current_maps()?[&Channel::Normal]);
        Ok(())
    }
}
