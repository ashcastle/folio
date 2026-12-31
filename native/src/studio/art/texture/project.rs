//! Keep imported mesh bytes, resources and bake data in a shared immutable
//! source. Only the graph and the touched copy-on-write tiles enter history.
use super::*;
use texturecraft_formats::{
    mesh_import::{self, import_mesh_bytes_with_layout, import_mesh_bytes_with_uvs},
    project_file::{ProjectFile, RamReservation},
};
use texturecraft_geom::primitives;

pub(super) struct SourceFile {
    pub mesh: Mesh,
    pub import_note: Option<String>,
    pub file: ProjectFile,
}

impl Model {
    pub fn open(path: &Path) -> Result<Self> {
        let ext = archive::extension(path);
        let bytes = archive::read(path)?;
        if ext != "tcraft" && !mesh_import::MESH_EXTENSIONS.contains(&ext.as_str()) {
            let mut model = Self::builtin("sphere", 512)?;
            model.insert_maps(
                &archive::name(path),
                &maps(&bytes, &ext, Channel::BaseColor, 512)?,
            )?;
            return Ok(model);
        }
        if ext == "tcraft" {
            let mut pf = texturecraft_formats::load_project_bytes(&bytes)?;
            pf.project.validate()?;
            pf.validate_mesh_uvs()?;
            let mut mesh = if let Some(id) = pf.project.mesh.strip_prefix("builtin:") {
                primitives::builtin(id).context("프로젝트의 기본 메시를 찾을 수 없습니다.")?
            } else {
                let (ext, data) = pf
                    .mesh
                    .as_ref()
                    .context("프로젝트 안에 원본 메시가 없습니다.")?;
                let filename = format!("mesh.{ext}");
                if let Some(layout) = &pf.mesh_uvs {
                    import_mesh_bytes_with_layout(&filename, data, layout)?.mesh
                } else {
                    import_mesh_bytes_with_uvs(&filename, data, pf.project.mesh_rebuild_uvs)?.mesh
                }
            };
            Self::check_mesh(&mesh)?;
            let mut texels = 0;
            for set in &pf.project.texture_sets {
                let (w, h) = set.size();
                ensure!(
                    w <= 4096 && h <= 4096 && w > 0 && h > 0,
                    "텍스처 해상도는 4,096px 이하여야 합니다."
                );
                ensure!(
                    set.material < mesh.materials.len().max(1),
                    "메시와 재질의 개수가 다릅니다."
                );
                texels += w as u64 * h as u64;
                if let Some(grid) = set.tile_grid() {
                    mesh.map_material_uvs(set.material, |uv| grid.to_atlas(uv.to_array()).into());
                }
            }
            ensure!(
                texels <= 16 * MIB as u64,
                "합계 1,677만 화소 이하의 텍스처 세트를 열 수 있습니다."
            );
            let mut images = compose::ImageStore::new();
            let mut budget = 16 * MIB as u64;
            for (key, bytes) in &pf.resources {
                if let Ok(img) = texturecraft_formats::image_res::decode_image_within(bytes, budget)
                {
                    budget -= u64::from(img.width) * u64::from(img.height);
                    images.insert(
                        key.clone(),
                        Arc::new(compose::ImageRes::new(
                            img.width, img.height, img.rgba, img.srgb,
                        )),
                    );
                }
            }
            let pixels = std::mem::take(&mut pf.pixels);
            let project = std::mem::replace(&mut pf.project, Project::new("", ""));
            let selected = project
                .texture_sets
                .first()
                .context("텍스처 세트가 없는 프로젝트입니다.")?
                .stack
                .last()
                .copied();
            let mut model = Self {
                baked: std::mem::take(&mut pf.baked),
                source: Arc::new(SourceFile {
                    mesh,
                    import_note: None,
                    file: pf,
                }),
                images,
                imports: Default::default(),
                project,
                pixels,
                selected,
                set: 0,
            };
            model.ensure_layer()?;
            Ok(model)
        } else {
            ensure!(
                mesh_import::MESH_EXTENSIONS.contains(&ext.as_str()),
                "OBJ, GLB, FBX 등 메시 파일을 선택하세요."
            );
            ensure!(
                bytes.len() <= 128 * MIB,
                "메시 파일 크기는 128MB 이하여야 합니다."
            );
            let name = archive::name(path);
            let imported = import_mesh_bytes_with_uvs(&name, &bytes, false)?;
            let mut model = Self::new(
                imported.mesh,
                name.clone(),
                format!("mesh.{ext}"),
                Some((ext, bytes)),
                512,
            )?;
            model.project.mesh_file = name;
            model.project.cameras = imported.cameras;
            if matches!(archive::extension(path).as_str(), "glb" | "gltf") {
                gltf::apply(&mut model)?;
            }
            Ok(model)
        }
    }
    fn check_mesh(mesh: &Mesh) -> Result<()> {
        mesh.validate()?;
        ensure!(
            mesh.triangle_count() <= 1_000_000 && mesh.materials.len() <= 64,
            "메시가 너무 큽니다. 삼각형 100만 개, 재질 64개 이하로 줄여 주세요."
        );
        Ok(())
    }
    pub fn builtin(id: &str, resolution: u32) -> Result<Self> {
        let mesh = primitives::builtin(id).context("기본 메시를 확인하세요.")?;
        Self::new(
            mesh,
            "새 텍스처".into(),
            format!("builtin:{id}"),
            None,
            resolution,
        )
    }
    fn new(
        mesh: Mesh,
        name: String,
        uri: String,
        bytes: Option<(String, Vec<u8>)>,
        resolution: u32,
    ) -> Result<Self> {
        Self::check_mesh(&mesh)?;
        let mut project = Project::new(name, uri);
        let mut selected = None;
        for i in 0..mesh.materials.len().max(1) {
            let name = mesh
                .materials
                .get(i)
                .cloned()
                .unwrap_or_else(|| "기본 재질".into());
            let mut set = TextureSet::new(name, i, resolution);
            let id = project.alloc_id();
            let layer = Layer::new(id, "페인트 1", LayerKind::Paint, &set.channel_list());
            project.layers.insert(id, layer);
            set.stack.push(id);
            project.texture_sets.push(set);
            if i == 0 {
                selected = Some(id);
            }
        }
        project.validate()?;
        let file = ProjectFile {
            project: Project::new("", ""),
            pixels: PixelStore::default(),
            baked: BTreeMap::new(),
            mesh: bytes,
            resources: BTreeMap::new(),
            thumbnail: None,
            high_poly: vec![],
            cage: None,
            stroke_replay: None,
            bake_paint: BTreeMap::new(),
            mesh_uvs: None,
            warnings: vec![],
        };
        Ok(Self {
            project,
            pixels: PixelStore::default(),
            baked: BTreeMap::new(),
            selected,
            set: 0,
            source: Arc::new(SourceFile {
                mesh,
                import_note: None,
                file,
            }),
            images: Default::default(),
            imports: Default::default(),
        })
    }

    pub fn save(&self, path: &Path, thumbnail: Option<Vec<u8>>) -> Result<()> {
        self.project.validate()?;
        let file = &self.source.file;
        let project = ProjectFile {
            project: self.project.clone(),
            pixels: self.pixels.clone(),
            mesh: file.mesh.as_ref().map(|(ext, b)| (ext.clone(), b)),
            mesh_uvs: file.mesh_uvs.clone(),
            high_poly: file.high_poly.iter().map(|(n, b)| (n.clone(), b)).collect(),
            cage: file.cage.as_ref().map(|(n, b)| (n.clone(), b)),
            bake_paint: file.bake_paint.clone(),
            resources: file
                .resources
                .iter()
                .map(|(n, b)| (n.clone(), b))
                .chain(self.imports.iter().map(|(n, b)| (n.clone(), b.as_ref())))
                .collect(),
            // Edited tiles supersede optional input-stroke replay metadata.
            stroke_replay: None,
            baked: self.baked.clone(),
            thumbnail,
            warnings: vec![],
        };
        let bytes = RamReservation::for_save()?.save_bytes(&project)?;
        ensure!(
            bytes.len() <= archive::LIMIT,
            "텍스처 프로젝트가 512MB를 초과합니다."
        );
        Ok(std::fs::write(path, bytes)?)
    }
}
