//! Native texture painting. The visible 3D surface and 2D atlas address the
//! same sparse 16-bit paint tiles. A drag shares one undo checkpoint.
use super::*;
use pbr::{Channel, Maps, Viewer};
use raster::Brush;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
};
use texturecraft_compose::PixelStore;
use texturecraft_core::{
    BlendMode, ChannelKind, Effect, EffectKind, Fill, Layer, LayerId, LayerKind, Mask,
    MaskBackground, NormalFormat, Procedural, ProceduralKind, Project, Source, TextureSet,
};
use texturecraft_geom::Mesh;
use texturecraft_texel::{TILE, TileImage, from_u16, srgb_to_linear, to_u16};
mod bake;
mod compose;
mod export;
mod gltf;
mod project;
mod projection;
mod tools;
use tools::Tool;

#[derive(Clone)]
struct Model {
    source: Arc<project::SourceFile>,
    project: Project,
    images: compose::ImageStore,
    imports: BTreeMap<String, Arc<Vec<u8>>>,
    pixels: PixelStore,
    baked: BTreeMap<usize, texturecraft_compose::BakedMaps>,
    selected: Option<LayerId>,
    set: usize,
}

fn maps(bytes: &[u8], ext: &str, channel: Channel, size: u32) -> Result<Maps> {
    if matches!(ext, "mcmat" | "mcraft" | "sbs") {
        super::material::maps_from(bytes, ext, size.min(2048))
    } else {
        Ok(Maps::from([(
            channel,
            Arc::new(photo::decode(bytes, &format!("map.{ext}"))?.into_rgba8()),
        )]))
    }
}

impl Model {
    fn paint_mask(&mut self) -> Result<LayerId> {
        let layer = self.layer()?;
        let mask = layer.mask.as_ref().context("마스크가 없습니다.")?;
        ensure!(
            layer.visible && mask.enabled,
            "레이어와 마스크를 먼저 표시하세요."
        );
        if let Some(e) = mask
            .effects
            .last()
            .filter(|e| e.visible && matches!(e.kind, EffectKind::Paint))
        {
            return Ok(e.id);
        }
        let id = self.project.alloc_id();
        self.layer_mut()?
            .mask
            .as_mut()
            .unwrap()
            .effects
            .push(Effect::new(id, EffectKind::Paint));
        Ok(id)
    }

    fn current(&self) -> &TextureSet {
        &self.project.texture_sets[self.set]
    }
    fn id(&self) -> Result<LayerId> {
        self.selected.context("레이어를 먼저 선택하세요.")
    }
    fn layer(&self) -> Result<&Layer> {
        Ok(self.project.layer(self.id()?)?)
    }
    fn layer_mut(&mut self) -> Result<&mut Layer> {
        Ok(self.project.layer_mut(self.id()?)?)
    }
    fn add(&mut self, name: &str, kind: LayerKind, channels: &[Channel]) -> Result<LayerId> {
        ensure!(self.project.layers.len() < 512, "레이어가 너무 많습니다.");
        let id = self.project.alloc_id();
        let layer = Layer::new(id, name, kind, channels);
        self.project
            .insert_layer(self.set, layer, self.selected, false)?;
        self.selected = Some(id);
        Ok(id)
    }
    fn add_paint(&mut self) -> Result<LayerId> {
        let channels = self.current().channel_list();
        self.add(
            &format!("페인트 {}", self.project.layers.len() + 1),
            LayerKind::Paint,
            &channels,
        )
    }
    fn ensure_layer(&mut self) -> Result<()> {
        if self.selected.is_none() {
            self.add_paint()?;
        }
        Ok(())
    }
    fn paint_layer(&mut self, channel: Channel) -> Result<LayerId> {
        if !self.current().has_channel(channel) {
            self.project.texture_sets[self.set].add_channel(channel);
        }
        let layer = self.layer()?;
        if !matches!(layer.kind, LayerKind::Paint) {
            self.add_paint()?;
        } else {
            ensure!(layer.visible, "레이어를 표시한 다음 칠하세요.");
            self.layer_mut()?.channels.entry(channel).or_default();
        }
        self.id()
    }
    fn select_set(&mut self, index: usize) -> Result<()> {
        ensure!(
            index < self.project.texture_sets.len(),
            "텍스처 세트를 찾을 수 없습니다."
        );
        self.set = index;
        self.selected = self.current().stack.last().copied();
        Ok(())
    }
    fn resize(&mut self, resolution: u32) -> Result<()> {
        ensure!(
            [128, 256, 512, 1024, 2048, 4096].contains(&resolution),
            "128부터 4,096까지 2의 거듭제곱인 크기를 선택하세요."
        );
        ensure!(
            self.current().tile_grid().is_none() && self.baked.is_empty(),
            "UDIM이나 베이크 데이터가 있는 세트는 원본 해상도를 유지해야 합니다."
        );
        let total: u64 = self
            .project
            .texture_sets
            .iter()
            .enumerate()
            .map(|(i, set)| {
                let (w, h) = if i == self.set {
                    (resolution, resolution)
                } else {
                    set.size()
                };
                w as u64 * h as u64
            })
            .sum();
        ensure!(
            total <= 16 * MIB as u64,
            "텍스처 세트의 전체 화소 수가 너무 큽니다."
        );
        let belongs = |id| {
            self.project
                .locate(id)
                .is_some_and(|(ts, _, _)| ts == self.set)
        };
        let mut budget = 384 * MIB;
        for (id, image) in self
            .pixels
            .layers
            .iter_mut()
            .map(|((i, _), img)| (*i, img))
            .chain(self.pixels.masks.iter_mut().map(|(&id, v)| (id, v)))
        {
            if !belongs(id) {
                continue;
            }
            let comps = image.comps();
            budget = budget
                .checked_sub(resolution as usize * resolution as usize * comps * 2)
                .context("크기 변경에 필요한 메모리가 너무 많습니다.")?;
            let mut out = TileImage::new(resolution, resolution, comps);
            for y in 0..resolution {
                for x in 0..resolution {
                    let raw = image.get(
                        x * image.width() / resolution,
                        y * image.height() / resolution,
                    );
                    if raw[comps - 1] != 0 {
                        out.set(x, y, &raw[..comps]);
                    }
                }
            }
            *image = out;
        }
        self.project.texture_sets[self.set].set_size(resolution, resolution);
        Ok(())
    }

    fn insert_maps(&mut self, name: &str, maps: &Maps) -> Result<()> {
        let channels: Vec<_> = maps.keys().copied().collect();
        ensure!(!channels.is_empty(), "적용할 텍스처 맵이 없습니다.");
        for &channel in &channels {
            if !self.current().has_channel(channel) {
                self.project.texture_sets[self.set].add_channel(channel);
            }
        }
        let id = self.add(name, LayerKind::Paint, &channels)?;
        let size = self.current().size();
        let expanded: usize = channels
            .iter()
            .map(|c| (c.components() + 1) * 2 * size.0 as usize * size.1 as usize)
            .sum();
        ensure!(
            self.pixels.bytes() + expanded <= 384 * MIB,
            "페인트 이미지 용량 한도를 초과합니다."
        );
        for (&channel, img) in maps {
            let resized;
            let image = if img.dimensions() == size {
                &**img
            } else {
                resized = image::imageops::resize(
                    &**img,
                    size.0,
                    size.1,
                    image::imageops::FilterType::Triangle,
                );
                &resized
            };
            let out = self.pixels.layer_mut(id, channel, size);
            let n = channel.components();
            let linear: [f32; 256] = std::array::from_fn(|v| srgb_to_linear(v as f32 / 255.));
            for ty in 0..size.1.div_ceil(TILE) {
                for tx in 0..size.0.div_ceil(TILE) {
                    let mut used = false;
                    let tile = out
                        .tile_mut(tx, ty, &[])
                        .context("페인트 타일을 만들 수 없습니다.")?;
                    for y in ty * TILE..((ty + 1) * TILE).min(size.1) {
                        for x in tx * TILE..((tx + 1) * TILE).min(size.0) {
                            let p = &image[(x, y)].0;
                            if p[3] == 0 {
                                continue;
                            }
                            used = true;
                            let a = p[3] as f32 / 255.;
                            let pos = (((y % TILE) * TILE + x % TILE) as usize) * (n + 1);
                            for i in 0..n {
                                let v = p[i] as f32 / 255.;
                                tile[pos + i] = match channel.kind() {
                                    ChannelKind::Color => to_u16(linear[p[i] as usize] * a),
                                    ChannelKind::Signed => to_u16(0.5 + (v - 0.5) * a),
                                    _ => to_u16(v * a),
                                };
                            }
                            tile[pos + n] = to_u16(a);
                        }
                    }
                    if !used {
                        out.set_tile(tx, ty, None);
                    }
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Layout {
    Split,
    Model,
    Uv,
}
#[derive(Clone, Copy, Eq, PartialEq)]
enum Motion {
    Orbit,
    Light,
    Paint3d,
    PaintUv,
    Pan,
}
struct Drag {
    motion: Motion,
    last: Point,
    started: bool,
    sample: Option<tools::Sample>,
}

pub(super) struct Texture {
    inspector: Inspector,
    coat_color: Color,
    coat_roughness: f32,
    journal: Journal<Model>,
    viewer: Viewer,
    sets: BTreeMap<usize, compose::CompositeSet>,
    layout: Layout,
    uv: Viewport,
    uv_bounds: Rect,
    uv_rect: Rect,
    uv_wire: bool,
    drag: Option<Drag>,
    brush: Brush,
    tool: Tool,
    clone_from: Option<(usize, Point)>,
    path: Vec<(Motion, Point)>,
    mask: bool,
    bake: Option<bake::Job>,
    bake_size: u32,
    symmetry: bool,
    channel: Channel,
    scalar: f32,
    normal_y: f32,
}

const BLENDS: [(BlendMode, &str, &str); 6] = [
    (BlendMode::Normal, "normal", "표준"),
    (BlendMode::Multiply, "multiply", "곱하기"),
    (BlendMode::Screen, "screen", "스크린"),
    (BlendMode::Overlay, "overlay", "오버레이"),
    (BlendMode::Darken, "darken", "어둡게"),
    (BlendMode::Lighten, "lighten", "밝게"),
];
const PATTERNS: [(ProceduralKind, &str, &str); 7] = [
    (ProceduralKind::Checker, "checker", "체커"),
    (ProceduralKind::Wood, "wood", "나뭇결"),
    (ProceduralKind::Clouds, "clouds", "구름"),
    (ProceduralKind::Stripes, "stripes", "줄무늬"),
    (ProceduralKind::Cells, "cells", "셀"),
    (ProceduralKind::Scratches, "scratches", "긁힌 자국"),
    (ProceduralKind::Grunge, "grunge", "얼룩"),
];

impl Texture {
    pub(super) fn open(path: Option<&Path>) -> Result<Self> {
        let model = if let Some(path) = path {
            Model::open(path)?
        } else {
            Model::builtin("sphere", 512)?
        };
        let normal_y = if model.project.normal_format == NormalFormat::DirectX {
            -1.
        } else {
            1.
        };
        Ok(Self {
            inspector: Inspector::default(),
            coat_color: 0xc9af82,
            coat_roughness: 0.32,
            journal: Journal::new(model),
            viewer: Viewer::default(),
            sets: BTreeMap::new(),
            layout: Layout::Split,
            uv: Viewport::default(),
            uv_bounds: [0.; 4],
            uv_rect: [0.; 4],
            uv_wire: false,
            drag: None,
            brush: Brush {
                color: 0x2475c8,
                radius: 12.,
                ..Default::default()
            },
            tool: Tool::Brush,
            clone_from: None,
            path: Vec::new(),
            mask: false,
            bake: None,
            bake_size: 256,
            symmetry: false,
            channel: Channel::BaseColor,
            scalar: 0.72,
            normal_y,
        })
    }
    fn invalidate(&mut self) {
        self.drag = None;
        self.path.clear();
        self.sets.clear();
        self.viewer.invalidate();
        self.normal_y = if self.journal.state.project.normal_format == NormalFormat::DirectX {
            -1.
        } else {
            1.
        };
    }
    fn ensure(&mut self, index: usize) -> Result<()> {
        if !self.sets.contains_key(&index) {
            let data = compose::CompositeSet::new(&self.journal.state, index, true)?;
            self.sets.insert(index, data);
        }
        Ok(())
    }
    fn current_maps(&mut self) -> Result<&Maps> {
        let i = self.journal.state.set;
        self.ensure(i)?;
        Ok(&self.sets[&i].maps)
    }
    fn commit(&mut self, next: Model, cost: usize) -> Result<()> {
        next.project.validate()?;
        if next.selected != self.journal.state.selected
            || next.layer().is_ok_and(|l| l.mask.is_none())
        {
            self.mask = false;
        }
        self.journal.commit(next, cost);
        self.invalidate();
        Ok(())
    }
    fn replace_mesh(&mut self, mut next: Model) -> Result<()> {
        let prev = &self.journal.state;
        let old_count = prev.project.texture_sets.len();
        let new_count = next.project.texture_sets.len();
        let cost = prev.pixels.bytes() + prev.source.file.mesh.as_ref().map_or(0, |s| s.1.len());
        if !prev.pixels.masks.is_empty()
            || !prev.baked.is_empty()
            || !prev.pixels.layers.is_empty()
            || prev.project.layers.len() > old_count
            || prev
                .project
                .layers
                .values()
                .any(|l| l.mask.is_some() || !matches!(l.kind, LayerKind::Paint))
        {
            ensure!(
                old_count == new_count
                    && prev.source.file.resources.is_empty()
                    && prev.baked.is_empty()
                    && prev
                        .project
                        .texture_sets
                        .iter()
                        .all(|s| s.tile_grid().is_none()),
                "기존 재질과 호환되지 않는 메시입니다. 새 텍스처 문서로 열어 주세요."
            );
            next.pixels = prev.pixels.clone();
            next.images = prev.images.clone();
            next.imports = prev.imports.clone();
            next.project.layers = prev.project.layers.clone();
            next.project.texture_sets = prev.project.texture_sets.clone();
            next.project.next_id = prev.project.next_id;
            next.selected = prev.selected;
            next.set = prev.set;
        }
        self.commit(next, cost)?;
        self.clone_from = None;
        self.viewer.fit();
        self.uv = Viewport::default();
        Ok(())
    }
    fn import(&mut self, id: &str, paths: Vec<PathBuf>) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        if id == "projection-image" {
            return self.import_projection(&paths[0]);
        }
        if id == "mesh"
            || texturecraft_formats::mesh_import::MESH_EXTENSIONS
                .contains(&archive::extension(&paths[0]).as_str())
        {
            ensure!(
                paths.len() == 1
                    && texturecraft_formats::mesh_import::MESH_EXTENSIONS
                        .contains(&archive::extension(&paths[0]).as_str()),
                "메시 파일을 하나 선택하세요."
            );
            return self.replace_mesh(Model::open(&paths[0])?);
        }
        let mut next = self.journal.state.clone();
        let old = next.pixels.bytes();
        for path in paths {
            let ext = archive::extension(&path);
            let bytes = archive::read(&path)?;
            let maps = maps(&bytes, &ext, self.channel, next.current().size().0)?;
            next.insert_maps(&archive::name(&path), &maps)?;
        }
        let bytes = next.pixels.bytes().saturating_sub(old);
        self.commit(next, bytes)
    }
    fn value(&self) -> [f32; 3] {
        match self.channel.kind() {
            ChannelKind::Color => rgb(self.brush.color).map(|v| srgb_to_linear(v as f32 / 255.)),
            ChannelKind::NormalMap => rgb(self.brush.color).map(|v| v as f32 / 255.),
            ChannelKind::Signed => [self.scalar * 2. - 1.; 3],
            ChannelKind::Scalar => [self.scalar; 3],
        }
    }
    fn action(&mut self, id: &str) -> Result<()> {
        if self.inspector.open(id) {
            return Ok(());
        }
        match id {
            "brush" | "erase" => self.inspector.0 = "brush".into(),
            "orbit" => self.inspector.0 = "orbit".into(),
            "new-layer" | "mask-add" | "mask-edit" => self.inspector.0 = "panel.layers".into(),
            "bake" | "bake-all" => self.inspector.0 = "panel.bake".into(),
            _ => {}
        }
        if let Some(&(tool, _, _)) = tools::ADVANCED.iter().find(|(_, key, _)| *key == id) {
            self.inspector.0.clear();
            self.tool = tool;
            self.path.clear();
            return Ok(());
        }
        if let Some(key) = id.strip_prefix("generator.") {
            return self.generator(key, None);
        }
        if let Some(key) = id.strip_prefix("mesh.") {
            return self.replace_mesh(Model::builtin(
                key,
                self.journal.state.current().resolution,
            )?);
        }
        if let Some(key) = id.strip_prefix("set.") {
            let index = integer(key, 0, 63)? as usize;
            self.mask = false;
            return self.journal.state.select_set(index);
        }
        if let Some(key) = id.strip_prefix("layer.") {
            let id = LayerId(key.parse()?);
            let model = &mut self.journal.state;
            ensure!(
                model
                    .project
                    .locate(id)
                    .is_some_and(|(s, _, _)| s == model.set),
                "레이어가 없습니다."
            );
            model.selected = Some(id);
            self.mask = false;
            return Ok(());
        }
        if let Some(key) = id.strip_prefix("channel.") {
            let channel = Channel::parse(key).context("채널을 확인하세요.")?;
            ensure!(
                pbr::CHANNELS.iter().any(|(c, _)| *c == channel),
                "지원되지 않는 채널입니다."
            );
            self.channel = channel;
            return Ok(());
        }
        if let Some(key) = id.strip_prefix("camera.") {
            let model = &self.journal.state;
            let camera = model
                .project
                .cameras
                .get(key.parse::<usize>()?)
                .context("시점을 확인하세요.")?;
            self.viewer.recall(camera, &model.source.mesh);
            if self.layout == Layout::Uv {
                self.layout = Layout::Split;
            }
            self.path.clear();
            return Ok(());
        }
        let mut next = self.journal.state.clone();
        let mut cost = 0;
        match id {
            "split" | "model" | "uv" => {
                self.path.clear();
                self.layout = if id == "split" {
                    Layout::Split
                } else if id == "uv" {
                    Layout::Uv
                } else {
                    Layout::Model
                };
                return Ok(());
            }
            "camera-save" => {
                let name = format!("시점 {}", next.project.cameras.len() + 1);
                next.project
                    .cameras
                    .push(self.viewer.camera(&next.source.mesh, name));
            }
            "camera-front" | "camera-top" | "camera-right" | "camera-ortho"
            | "camera-perspective" => {
                use std::f32::consts::FRAC_PI_2;
                match id {
                    "camera-front" => self.viewer.angles(0., 0.),
                    "camera-top" => self.viewer.angles(0., FRAC_PI_2),
                    "camera-right" => self.viewer.angles(FRAC_PI_2, 0.),
                    _ => {
                        self.viewer.perspective = id == "camera-perspective";
                        self.viewer.invalidate();
                    }
                }
                self.path.clear();
                if self.layout == Layout::Uv {
                    self.layout = Layout::Split;
                }
                return Ok(());
            }
            "wire" => {
                self.uv_wire ^= true;
                return Ok(());
            }
            "symmetry" => {
                self.symmetry ^= true;
                return Ok(());
            }
            "brush" | "erase" | "orbit" | "pick" => {
                self.tool = match id {
                    "pick" => Tool::Pick,
                    "erase" => Tool::Erase,
                    "orbit" => Tool::Orbit,
                    _ => Tool::Brush,
                };
                self.path.clear();
                return Ok(());
            }
            "path-apply" => return self.apply_path(),
            "path-clear" => {
                self.path.clear();
                return Ok(());
            }
            "fit" => {
                self.path.clear();
                self.uv = Viewport::default();
                self.viewer.fit();
                return Ok(());
            }
            "bake" | "bake-all" => return self.start_bake(id == "bake-all"),
            _ if id.starts_with("bake-layer.") => return self.baked_layer(&id[11..]),
            "mask-add" | "mask-black" => {
                ensure!(next.layer()?.mask.is_none(), "이미 마스크가 있습니다.");
                next.layer_mut()?.mask = Some(Mask::new(if id == "mask-add" {
                    MaskBackground::White
                } else {
                    MaskBackground::Black
                }));
                self.commit(next, 0)?;
                self.mask = true;
                self.action("brush")?;
                return Ok(());
            }
            "mask-edit" => {
                ensure!(next.layer()?.mask.is_some(), "마스크를 추가하세요.");
                self.mask ^= true;
                return Ok(());
            }
            "mask-enable" => {
                next.layer_mut()?
                    .mask
                    .as_mut()
                    .context("마스크를 추가하세요.")?
                    .enabled ^= true
            }
            "mask-remove" | "mask-clear" => {
                let mask = next.layer()?.mask.clone().context("마스크를 추가하세요.")?;
                for effect in &mask.effects {
                    if let Some(img) = next.pixels.masks.remove(&effect.id) {
                        cost += img.bytes();
                    }
                }
                if id == "mask-remove" {
                    next.layer_mut()?.mask = None;
                }
            }
            "pbr-fill" | "metal-coat" => {
                let coat = id == "metal-coat";
                let mut fill = Fill::default();
                let channels = [Channel::BaseColor, Channel::Metallic, Channel::Roughness];
                let (base, metal, roughness) = if coat {
                    (self.coat_color, 1., self.coat_roughness)
                } else {
                    (self.brush.color, 0., 0.45)
                };
                let color = rgb(base).map(|v| srgb_to_linear(v as f32 / 255.));
                for (c, value) in channels
                    .into_iter()
                    .zip([color, [metal; 3], [roughness; 3]])
                {
                    if !next.current().has_channel(c) {
                        next.project.texture_sets[next.set].add_channel(c);
                    }
                    fill.sources.insert(c, Source::Uniform(value));
                }
                next.add(
                    if coat {
                        "금속 바탕"
                    } else {
                        "표면 재질"
                    },
                    LayerKind::Fill(fill),
                    &channels,
                )?;
                if coat {
                    next.add_paint()?;
                    next.layer_mut()?.name = "표면 도색".into();
                }
                self.commit(next, 0)?;
                self.channel = Channel::BaseColor;
                if coat {
                    self.action("brush")?;
                }
                return Ok(());
            }
            _ if id.starts_with("project.") => return self.projection(&id[8..]),
            "group" => {
                let child = next.id()?;
                let group =
                    next.add("그룹", LayerKind::folder(), &next.current().channel_list())?;
                next.project.move_above(child, Some(group), true)?;
                next.selected = Some(child);
            }
            "ungroup" => {
                let child = next.id()?;
                let (_, parent, _) = next.project.locate(child).context("레이어를 확인하세요.")?;
                let group = parent.context("그룹 안의 레이어를 선택하세요.")?;
                next.project.move_above(child, Some(group), false)?;
            }
            "new-layer" => {
                next.add_paint()?;
            }
            "visibility" => next.layer_mut()?.visible ^= true,
            "clear" => {
                let key = (next.id()?, self.channel);
                let data = next
                    .pixels
                    .layers
                    .remove(&key)
                    .context("선택한 채널에 칠한 픽셀이 없습니다.")?;
                cost = data.bytes();
            }
            "delete" => {
                ensure!(
                    next.current().stack.len() > 1
                        || next
                            .project
                            .locate(next.id()?)
                            .is_some_and(|(_, parent, _)| parent.is_some()),
                    "마지막 레이어는 삭제할 수 없습니다."
                );
                next.project.remove_layer(next.id()?)?;
                let old = next.pixels.bytes();
                next.pixels.retain(|id| {
                    next.project.layers.contains_key(&id) || next.project.effect(id).is_some()
                });
                cost = old.saturating_sub(next.pixels.bytes());
                next.selected = next.current().stack.last().copied();
                next.ensure_layer()?;
            }
            "duplicate" => {
                let mut layer = next.layer()?.clone();
                ensure!(
                    layer.children().is_empty()
                        && layer.mask.iter().flat_map(|m| &m.effects).all(|e| matches!(
                            e.kind,
                            EffectKind::Paint | EffectKind::Generator(_)
                        ))
                        && layer.content_effects.is_empty(),
                    "단일 페인트 또는 채우기 레이어를 선택하세요."
                );
                let channels = layer.channels.keys().copied().collect::<Vec<_>>();
                let copy = next.add(
                    &format!("{} 사본", layer.name),
                    layer.kind.clone(),
                    &channels,
                )?;
                for effect in layer.mask.iter_mut().flat_map(|m| &mut m.effects) {
                    let old = effect.id;
                    effect.id = next.project.alloc_id();
                    if let Some(img) = next.pixels.masks.get(&old).cloned() {
                        next.pixels.masks.insert(effect.id, img);
                    }
                }
                for c in channels {
                    if let Some(img) = next.pixels.layer(layer.id, c).cloned() {
                        next.pixels.layers.insert((copy, c), img);
                    }
                }
                layer.id = copy;
                layer.name.push_str(" 사본");
                *next.layer_mut()? = layer;
            }
            "up" | "down" => {
                let layer = next.id()?;
                let (_, parent, i) = next
                    .project
                    .locate(layer)
                    .context("레이어 순서를 확인하세요.")?;
                let n = if let Some(pid) = parent {
                    next.project.layer(pid)?.children().len()
                } else {
                    next.current().stack.len()
                };
                let target = if id == "up" {
                    (i + 1).min(n.saturating_sub(1))
                } else {
                    i.saturating_sub(1)
                };
                if i == target {
                    return Ok(());
                }
                next.project.move_layer(layer, target)?;
            }
            "flip-normal" => {
                next.project.normal_format = if next.project.normal_format == NormalFormat::OpenGl {
                    NormalFormat::DirectX
                } else {
                    NormalFormat::OpenGl
                }
            }
            _ => {
                if let Some(key) = id.strip_prefix("blend.") {
                    let (mode, _, _) = BLENDS
                        .iter()
                        .find(|(_, k, _)| *k == key)
                        .context("혼합 모드를 확인하세요.")?;
                    next.layer_mut()?
                        .channels
                        .entry(self.channel)
                        .or_default()
                        .mode = *mode;
                } else if id == "fill" || id.starts_with("pattern.") {
                    let channel = self.channel;
                    if !next.current().has_channel(channel) {
                        next.project.texture_sets[next.set].add_channel(channel);
                    }
                    let mut fill = Fill::default();
                    let (name, source) = if let Some(key) = id.strip_prefix("pattern.") {
                        let (kind, _, name) = PATTERNS
                            .iter()
                            .find(|(_, k, _)| *k == key)
                            .context("패턴을 확인하세요.")?;
                        let mut pattern = Procedural::new(*kind);
                        pattern.scale = 6.;
                        (
                            *name,
                            Source::Procedural {
                                pattern,
                                low: [0.025; 3],
                                high: self.value(),
                                ramp: vec![],
                            },
                        )
                    } else {
                        ("채우기", Source::Uniform(self.value()))
                    };
                    fill.sources.insert(channel, source);
                    next.add(name, LayerKind::Fill(fill), &[channel])?;
                } else {
                    return Ok(());
                }
            }
        }
        self.commit(next, cost)
    }

    fn field(&mut self, key: &str, value: &str) -> Result<()> {
        if key == "coat-color" {
            self.coat_color = color(value)?;
            return Ok(());
        }
        if key == "coat-roughness" {
            self.coat_roughness = number(value, 0., 1.)?;
            return Ok(());
        }
        if let Some(index) = key.strip_prefix("camera-name.") {
            let name = value.trim();
            ensure!(
                !name.is_empty() && name.len() <= 256 && !name.chars().any(char::is_control),
                "카메라 이름을 확인하세요."
            );
            let mut next = self.journal.state.clone();
            let camera = next
                .project
                .cameras
                .get_mut(index.parse::<usize>()?)
                .context("카메라를 확인하세요.")?;
            camera.name = name.to_owned();
            return self.commit(next, 0);
        }
        if matches!(key, "camera-yaw" | "camera-pitch") {
            let [mut yaw, mut pitch] = self.viewer.degrees();
            if key == "camera-yaw" {
                yaw = number(value, -360., 360.)?;
            } else {
                pitch = number(value, -90., 90.)?;
            }
            self.viewer.angles(yaw.to_radians(), pitch.to_radians());
            self.path.clear();
            return Ok(());
        }
        if let Some(key) = key.strip_prefix("generator.") {
            return self.generator(key, Some(value));
        }
        if key.starts_with("brush.") {
            return self.brush.set(key, value);
        }
        if key == "bake-size" {
            let size = integer(value, 32, 1024)?;
            ensure!(
                size.is_power_of_two(),
                "32~1024 사이의 2의 거듭제곱을 선택하세요."
            );
            self.bake_size = size;
            return Ok(());
        }
        if key == "value" {
            self.scalar = number(value, 0., 100.)? / 100.;
            return Ok(());
        }
        let mut next = self.journal.state.clone();
        let mut bytes = 0;
        match key {
            "roughness" | "metallic" | "decal-width" | "decal-height" | "decal-rotation"
            | "decal-depth" | "projection-scale" => return self.fill_field(key, value),
            "name" => {
                let name = value.trim();
                ensure!(
                    !name.is_empty() && name.len() <= 512 && !name.chars().any(char::is_control),
                    "레이어 이름을 확인하세요."
                );
                next.layer_mut()?.name = name.into();
            }
            "resolution" => {
                bytes = next.pixels.bytes();
                next.resize(integer(value, 128, 4096)?)?;
            }
            "strength" => {
                next.project.texture_sets[next.set].height_strength = number(value, 0., 10.)?
            }
            "layer-opacity" => {
                let alpha = number(value, 0., 100.)? / 100.;
                for blend in next.layer_mut()?.channels.values_mut() {
                    blend.opacity = alpha;
                }
            }
            "opacity" => {
                next.layer_mut()?
                    .channels
                    .entry(self.channel)
                    .or_default()
                    .opacity = number(value, 0., 100.)? / 100.
            }
            "scale" | "seed" | "pattern-color" => {
                let LayerKind::Fill(fill) = &mut next.layer_mut()?.kind else {
                    bail!("패턴 레이어를 선택하세요.")
                };
                let source = fill
                    .sources
                    .get_mut(&self.channel)
                    .context("이 레이어의 채널을 선택하세요.")?;
                match (source, key) {
                    (Source::Procedural { pattern, .. }, "seed") => {
                        pattern.seed = integer(value, 0, 1_000_000)?
                    }
                    (Source::Procedural { pattern, .. }, "scale") => {
                        pattern.scale = number(value, 0.01, 1000.)?
                    }
                    (Source::Procedural { high, .. } | Source::Uniform(high), "pattern-color") => {
                        *high = rgb(color(value)?).map(|c| srgb_to_linear(c as f32 / 255.));
                    }
                    _ => bail!("패턴 속성을 확인하세요."),
                }
            }
            _ => return Ok(()),
        }
        self.commit(next, bytes)
    }

    fn hit(&self, motion: Motion, at: Point) -> Option<(usize, Point)> {
        if motion == Motion::Paint3d {
            let (material, uv) = self.viewer.hit(at)?;
            let index = self
                .journal
                .state
                .project
                .texture_sets
                .iter()
                .position(|set| set.material == material)?;
            Some((index, uv))
        } else if inside(at, self.uv_rect) && inside(at, self.uv_bounds) {
            Some((self.journal.state.set, to_image(at, self.uv_rect, 1, 1)))
        } else {
            None
        }
    }
    fn pen(&self) -> Pen {
        let mut value = self.value();
        let signed = !self.mask && self.channel.kind() == ChannelKind::Signed;
        if signed {
            value = value.map(|v| v * 0.5 + 0.5);
        }
        Pen {
            brush: self.brush,
            erase: self.tool == Tool::Erase,
            value,
            signed,
        }
    }

    fn stroke(&mut self, drag: &mut Drag, to: Point) -> Result<()> {
        let delta = [to[0] - drag.last[0], to[1] - drag.last[1]];
        let steps = delta[0].hypot(delta[1]).ceil().clamp(1., 4096.) as usize;
        let mut points = vec![];
        let mut set = None;
        let mut last: Option<Point> = None;
        for i in 1..=steps {
            let t = i as f32 / steps as f32;
            let at = [drag.last[0] + delta[0] * t, drag.last[1] + delta[1] * t];
            let Some((index, uv)) = self.hit(drag.motion, at) else {
                last = None;
                continue;
            };
            if ((drag.started || self.mask) && index != self.journal.state.set)
                || set.is_some_and(|s| s != index)
            {
                last = None;
                continue;
            }
            set = Some(index);
            let (w, h) = self.journal.state.project.texture_sets[index].size();
            let next = [uv[0] * w as f32, uv[1] * h as f32];
            if let Some([u, v]) = last {
                let (dx, dy) = (next[0] - u, next[1] - v);
                let distance = dx.hypot(dy);
                let spacing = (self.brush.radius * 0.28).max(0.8);
                if distance < spacing && i != steps {
                    continue;
                }
                // Never join distant UV islands with a line through the atlas.
                if distance < (w.max(h) as f32 * 0.05).max(8.) {
                    let count = (distance / spacing).ceil() as u32;
                    for n in 1..count {
                        let f = n as f32 / count as f32;
                        points.push([u + dx * f, v + dy * f]);
                    }
                }
            }
            points.push(next);
            last = Some(next);
        }
        let Some(index) = set else { return Ok(()) };
        let (w, h) = self.journal.state.project.texture_sets[index].size();
        let mut pen = self.pen();
        let mut draft = (!drag.started).then(|| self.journal.state.clone());
        if let Some(state) = &mut draft {
            if drag.sample.is_none() && matches!(self.tool, Tool::Smudge | Tool::Clone) {
                drag.sample = Some(self.sample(index, points[0])?);
            }
            if index != state.set {
                state.select_set(index)?;
            }
            state.ensure_layer()?;
            if !self.mask && !state.current().has_channel(self.channel) {
                self.sets.remove(&index);
            }
        }
        let state = draft.as_mut().unwrap_or(&mut self.journal.state);
        let target = pen.target(state, self.mask, self.channel)?;
        let cost = if drag.started { 0 } else { target.bytes() };
        let mut dirty = BTreeSet::new();
        for at @ [x, y] in points {
            if let Some(sample) = &mut drag.sample {
                let [dx, dy] = sample.advance(at, self.tool == Tool::Smudge);
                if self.tool == Tool::Smudge
                    && (dx.hypot(dy) < 0.5 || dx.hypot(dy) > (w.max(h) as f32 * 0.05).max(8.))
                {
                    continue;
                }
            }
            pen.stamp(target, at, &mut dirty, drag.sample.as_ref(), false);
            if self.symmetry {
                pen.stamp(
                    target,
                    [w as f32 - x, y],
                    &mut dirty,
                    drag.sample.as_ref(),
                    true,
                );
            }
        }
        if dirty.is_empty() {
            return Ok(());
        }
        if let Some(state) = draft {
            self.journal.commit(state, cost);
            drag.started = true;
        } else {
            self.journal.touch();
        }
        let state = &self.journal.state;
        if let Some(cache) = self.sets.get_mut(&index) {
            cache.repaint(state, index, dirty);
        }
        Ok(())
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        let atlas = self.layout != Layout::Model && inside(p.at, self.uv_bounds);
        match p.phase {
            Phase::Wheel => {
                self.path.clear();
                if atlas {
                    self.uv.wheel(p, self.uv_bounds)
                } else {
                    self.viewer.wheel(p.delta[1])
                }
            }
            Phase::Down => {
                let orbit = p.button != Button::Left || p.shift || self.tool == Tool::Orbit;
                let motion = if atlas {
                    if orbit { Motion::Pan } else { Motion::PaintUv }
                } else if p.alt {
                    Motion::Light
                } else if orbit {
                    Motion::Orbit
                } else {
                    Motion::Paint3d
                };
                let mut drag = Drag {
                    motion,
                    last: p.at,
                    started: false,
                    sample: None,
                };
                if matches!(motion, Motion::Paint3d | Motion::PaintUv) {
                    if self.tool == Tool::Clone && p.ctrl {
                        self.clone_from = self.hit(motion, p.at);
                        return Ok(());
                    }
                    if p.ctrl || self.tool == Tool::Pick {
                        if let Some((set, [u, v])) = self.hit(motion, p.at) {
                            if self.journal.state.set != set {
                                self.journal.state.select_set(set)?;
                                self.mask = false;
                            }
                            let channel = self.channel;
                            if let Some(img) = self.current_maps()?.get(&channel) {
                                let p = img[(
                                    ((u * img.width() as f32) as u32).min(img.width() - 1),
                                    ((v * img.height() as f32) as u32).min(img.height() - 1),
                                )];
                                self.brush.color = packed([p[0], p[1], p[2]]);
                                self.scalar = p[0] as f32 / 255.;
                            }
                        }
                        return Ok(());
                    }
                    if matches!(
                        self.tool,
                        Tool::Island | Tool::Polygon | Tool::Projection | Tool::Path
                    ) {
                        let Some((index, uv)) = self.hit(motion, p.at) else {
                            return Ok(());
                        };
                        if self.tool == Tool::Path {
                            ensure!(self.path.len() < 512, "경로를 먼저 적용하세요.");
                            ensure!(
                                self.path.first().is_none_or(|p| p.0 == motion),
                                "한 화면에서 경로를 이어 주세요."
                            );
                            let rect = self.path_rect(motion);
                            self.path.push((motion, to_image(p.at, rect, 1, 1)));
                            if p.clicks >= 2 {
                                return self.apply_path();
                            }
                            return Ok(());
                        }
                        if self.tool == Tool::Projection {
                            return self.place_decal(index, uv);
                        }
                        return self.paint_region(index, uv);
                    }
                    self.stroke(&mut drag, p.at)?;
                } else {
                    self.path.clear();
                }
                self.drag = Some(drag);
            }
            Phase::Move | Phase::Up => {
                let Some(mut drag) = self.drag.take() else {
                    return Ok(());
                };
                let delta = [p.at[0] - drag.last[0], p.at[1] - drag.last[1]];
                if p.at != drag.last {
                    match drag.motion {
                        Motion::Orbit => self.viewer.orbit(delta),
                        Motion::Pan => self.uv.pan(delta),
                        Motion::Light => self.viewer.relight(delta[0]),
                        Motion::Paint3d | Motion::PaintUv => self.stroke(&mut drag, p.at)?,
                    }
                }
                if p.phase == Phase::Move {
                    drag.last = p.at;
                    self.drag = Some(drag);
                } else if drag.started && self.channel == Channel::Height {
                    self.sets.remove(&self.journal.state.set);
                    self.viewer.invalidate();
                }
            }
        }
        Ok(())
    }
}

struct Pen {
    brush: Brush,
    erase: bool,
    value: [f32; 3],
    signed: bool,
}
impl Pen {
    fn target<'a>(
        &mut self,
        state: &'a mut Model,
        mask: bool,
        channel: Channel,
    ) -> Result<&'a mut TileImage> {
        let size = state.current().size();
        if mask {
            let id = state.paint_mask()?;
            let black = state.layer()?.mask.as_ref().unwrap().background == MaskBackground::Black;
            self.value = [if black { 1. } else { 0. }; 3];
            Ok(state.pixels.mask_mut(id, size))
        } else {
            let id = state.paint_layer(channel)?;
            Ok(state.pixels.layer_mut(id, channel, size))
        }
    }
    #[cfg(test)]
    fn dab(&self, image: &mut TileImage, at: Point, dirty: &mut BTreeSet<(u32, u32)>) {
        self.stamp(image, at, dirty, None, false);
    }
    fn stamp(
        &self,
        image: &mut TileImage,
        [x, y]: Point,
        dirty: &mut BTreeSet<(u32, u32)>,
        sample: Option<&tools::Sample>,
        mirror: bool,
    ) {
        let radius = self.brush.radius;
        let softness = ((1. - self.brush.hardness) * radius).max(0.5);
        for j in
            ((y - radius).floor().max(0.) as u32)..((y + radius).ceil() as u32).min(image.height())
        {
            for i in ((x - radius).floor().max(0.) as u32)
                ..((x + radius).ceil() as u32).min(image.width())
            {
                let distance = (i as f32 + 0.5 - x).hypot(j as f32 + 0.5 - y);
                if distance >= radius {
                    continue;
                }
                let a = ((radius - distance) / softness).min(1.) * self.brush.opacity;
                let value = if let Some(src) = sample {
                    let Some(v) = src.get(i, j, mirror) else {
                        continue;
                    };
                    v
                } else {
                    self.value
                };
                self.blend(image, i, j, value, a);
                dirty.insert((i / TILE, j / TILE));
            }
        }
    }
    fn blend(&self, image: &mut TileImage, i: u32, j: u32, value: [f32; 3], a: f32) {
        let n = image.comps() - 1;
        let mut raw = image.get(i, j);
        let old = from_u16(raw[n]) * (1. - a);
        // Stored RGB/normal/scalar samples are premultiplied by
        // coverage. Signed heights encode zero at the midpoint.
        let zero = if self.signed { 0.5 } else { 0. };
        let empty = raw[n] == 0;
        for (v, &incoming) in raw[..n].iter_mut().zip(value.iter()) {
            let previous = if empty { zero } else { from_u16(*v) };
            let target = if self.erase { zero } else { incoming };
            *v = to_u16(previous * (1. - a) + target * a);
        }
        raw[n] = to_u16(if self.erase { old } else { a + old });
        image.set(i, j, &raw[..=n]);
    }
}

impl Texture {
    fn controls(&self, view: &mut View) -> Result<()> {
        let model = &self.journal.state;
        let set = model.current();
        let (w, h) = set.size();
        let scene = &mut view.scene;
        let layer = model.layer().ok();
        view.toolbar.extend([
            Control::files("mesh", "메시 열기", false),
            Control::files("maps", "맵 · 재질 추가", true),
            Control::panel("brush", "브러시", self.tool == Tool::Brush),
            Control::choice("pick", "스포이트", self.tool == Tool::Pick),
            Control::choice("erase", "지우개", self.tool == Tool::Erase),
            Control::panel("orbit", "회전", self.tool == Tool::Orbit),
            Control::choice("split", "3D + UV", self.layout == Layout::Split),
            Control::choice("model", "3D", self.layout == Layout::Model),
            Control::choice("uv", "UV", self.layout == Layout::Uv),
            Control::choice("wire", "UV 선", self.uv_wire),
            Control::button("fit", "맞춤"),
        ]);
        for (tool, key, name) in tools::ADVANCED {
            view.toolbar
                .push(if matches!(tool, Tool::Projection | Tool::Path) {
                    Control::panel(key, name, self.tool == tool)
                } else {
                    Control::choice(key, name, self.tool == tool)
                });
        }
        view.toolbar.extend([
            Control::files("projection-image", "데칼 이미지", false),
            Control::button("new-layer", "새 레이어"),
            Control::button("pbr-fill", "재질 채우기"),
        ]);
        view.toolbar
            .push(Control::panel("bake", "지금 베이크", false));
        if let Some(layer) = layer {
            view.toolbar.push(if layer.mask.is_some() {
                Control::choice("mask-edit", "마스크 편집", self.mask)
            } else {
                Control::button("mask-add", "마스크 추가")
            });
        }
        if self.tool == Tool::Path && self.path.len() >= 2 {
            view.toolbar
                .push(Control::button("path-apply", "경로에 붓칠"));
        }
        let side = &mut view.side;
        if let Some(note) = &model.source.import_note {
            side.push(Control::note(note));
        }
        if self.source_warning() {
            side.push(Control::note("추가 리소스 또는 스트로크 재생 정보가 있어 사본으로 엽니다. 칠한 픽셀은 유지됩니다."));
        }
        self.tool_controls(side, scene);
        self.projection_controls(side);
        let channels = side.len();
        side.push(Control::section("텍스처 채널"));
        for (c, name) in pbr::CHANNELS {
            side.push(Control::choice(
                format!("channel.{}", c.id()),
                name,
                self.channel == c,
            ));
        }
        let brush = side.len();
        self.brush.controls(side);
        if self.channel.components() == 1 {
            side.push(Control::field(
                "value",
                "칠할 값 %",
                (self.scalar * 100.).round(),
            ));
        }
        side.push(Control::choice("symmetry", "UV 좌우 대칭", self.symmetry));
        if model.project.texture_sets.len() > 1 {
            side.push(Control::section("재질 세트"));
            for (i, set) in model.project.texture_sets.iter().enumerate() {
                side.push(Control::choice(
                    format!("set.{i}"),
                    &set.name,
                    i == model.set,
                ));
            }
        }
        let layers = side.len();
        side.push(Control::section("레이어"));
        side.push(Control::button("new-layer", "페인트 레이어 추가"));
        side.push(Control::button("fill", "현재 값으로 채우기"));
        side.push(Control::button("pbr-fill", "색상·거칠기·금속성 재질"));
        side.extend([
            Control::field(
                "coat-color",
                "금속 바탕색",
                format!("#{:06X}", self.coat_color),
            ),
            Control::field("coat-roughness", "금속 거칠기", self.coat_roughness),
            Control::button("metal-coat", "금속 바탕과 도색층 추가"),
        ]);
        if self.inspector.0 == "panel.layers" {
            view.toolbar
                .push(Control::panel("metal-coat", "금속 바탕과 도색", false));
        }
        for (id, depth) in model.project.walk(model.set).into_iter().rev() {
            let l = model.project.layer(id)?;
            let flag = if l.visible { "●" } else { "○" };
            side.push(Control::choice(
                format!("layer.{}", id.0),
                format!("{}{flag} {}", "　".repeat(depth), l.name),
                Some(id) == model.selected,
            ));
        }
        if let Some(layer) = layer {
            side.push(Control::field("name", "이름", &layer.name));
            side.push(Control::choice("visibility", "레이어 표시", layer.visible));
            side.push(Control::button("group", "그룹으로 묶기"));
            if model
                .project
                .locate(layer.id)
                .is_some_and(|(_, parent, _)| parent.is_some())
            {
                side.push(Control::button("ungroup", "그룹 밖으로 이동"));
            }
            if let Some(mask) = &layer.mask {
                side.push(Control::choice("mask-edit", "마스크 편집", self.mask));
                side.push(Control::choice("mask-enable", "마스크 사용", mask.enabled));
                side.push(Control::note(if mask.background == MaskBackground::White {
                    "브러시로 가리기 · 지우개로 복원"
                } else {
                    "브러시로 표시 · 지우개로 가리기"
                }));
                side.push(Control::button("mask-clear", "마스크 붓질 초기화"));
                side.push(Control::button("mask-remove", "마스크 제거"));
            } else {
                side.push(Control::button("mask-add", "흰색 마스크 추가"));
                side.push(Control::button("mask-black", "검은색 마스크 추가"));
            }
            if let LayerKind::Fill(fill) = &layer.kind
                && let Some(source) = fill.sources.get(&self.channel)
            {
                if let Source::Procedural { pattern, .. } = source {
                    side.push(Control::field("scale", "패턴 크기", pattern.scale));
                    side.push(Control::field("seed", "시드", pattern.seed));
                }
                if self.channel.kind() == ChannelKind::Color
                    && let Source::Procedural { high, .. } | Source::Uniform(high) = source
                {
                    let c = packed(
                        high.map(|v| (texturecraft_texel::linear_to_srgb(v) * 255.).round() as u8),
                    );
                    side.push(Control::field(
                        "pattern-color",
                        "패턴 색상",
                        format!("#{c:06X}"),
                    ));
                }
            }
            if layer.channels.len() > 1 {
                let mut values = layer.channels.values().map(|blend| blend.opacity);
                if let Some(alpha) = values.next() {
                    let value = if values.all(|x| x == alpha) {
                        (alpha * 100.).round().to_string()
                    } else {
                        String::new()
                    };
                    side.push(Control::field(
                        "layer-opacity",
                        "모든 채널 불투명도 %",
                        value,
                    ));
                }
            }
            if let Some(blend) = layer.blend(self.channel) {
                side.push(Control::field(
                    "opacity",
                    "채널 불투명도 %",
                    (blend.opacity * 100.).round(),
                ));
                for (mode, key, title) in BLENDS {
                    side.push(Control::choice(
                        format!("blend.{key}"),
                        title,
                        blend.mode == mode,
                    ));
                }
            }
            for (id, title) in [
                ("duplicate", "복제"),
                ("up", "위로"),
                ("down", "아래로"),
                ("clear", "현재 채널 지우기"),
                ("delete", "레이어 삭제"),
            ] {
                side.push(Control::button(id, title));
            }
        }
        side.push(Control::section("패턴 레이어 추가"));
        for (_, key, title) in PATTERNS {
            side.push(Control::button(format!("pattern.{key}"), title));
        }
        let camera = side.len();
        let [yaw, pitch] = self.viewer.degrees();
        side.extend([
            Control::section("카메라"),
            Control::field("camera-yaw", "좌우 회전 °", yaw),
            Control::field("camera-pitch", "상하 회전 °", pitch),
            Control::button("camera-front", "정면"),
            Control::button("camera-top", "위에서 보기"),
            Control::button("camera-right", "오른쪽"),
            Control::choice("camera-ortho", "직교 투영", !self.viewer.perspective),
            Control::choice("camera-perspective", "원근 투영", self.viewer.perspective),
            Control::button("camera-save", "현재 시점 저장"),
        ]);
        for (i, camera) in model.project.cameras.iter().enumerate() {
            side.push(Control::button(format!("camera.{i}"), &camera.name));
            side.push(Control::field(
                format!("camera-name.{i}"),
                "시점 이름",
                &camera.name,
            ));
        }
        let bake = side.len();
        self.bake_controls(side);
        self.generator_controls(side);
        let setup = side.len();
        side.push(Control::section("텍스처 설정"));
        side.push(Control::field("resolution", "해상도 px", w));
        side.push(Control::note("정사각형 · 128, 256, 512, 1024, 2048, 4096"));
        side.push(Control::field("strength", "높이 강도", set.height_strength));
        side.push(Control::choice(
            "flip-normal",
            "DirectX 노멀",
            self.normal_y < 0.,
        ));
        side.push(Control::section("기본 메시"));
        for (key, label) in [
            ("sphere", "구"),
            ("cube", "정육면체"),
            ("rounded_cube", "둥근 상자"),
            ("torus", "도넛"),
            ("cylinder", "원기둥"),
            ("plane", "평면"),
            ("material_ball", "재질 테스트 볼"),
        ] {
            side.push(Control::choice(
                format!("mesh.{key}"),
                label,
                model.project.mesh == format!("builtin:{key}"),
            ));
        }
        let export = side.len();
        side.push(Control::section("내보내기"));
        side.push(Control::export("png", "현재 채널 PNG", "png"));
        side.push(Control::export("maps", "현재 세트 · PBR 맵 ZIP", "zip"));
        if model.project.texture_sets.len() > 1 {
            side.push(Control::export("maps-all", "모든 세트 · PBR 맵 ZIP", "zip"));
        }
        side.push(Control::export("glb", "텍스처 포함 GLB", "glb"));
        side.push(Control::export("usdz", "텍스처 포함 USDZ", "usdz"));
        side.push(Control::export("obj", "메시와 UV · OBJ", "obj"));
        side.push(Control::export("preview", "3D 렌더 PNG", "png"));
        self.inspector.show(
            &mut view.toolbar,
            side,
            2,
            &[
                ("panel.layers", "레이어", layers),
                ("panel.channels", "채널", channels),
                ("panel.size", "메시·크기", setup),
                ("panel.bake", "베이크 설정", bake),
                ("panel.export", "내보내기", export),
                ("brush", "", brush),
                ("orbit", "", camera),
            ],
        );
        let tip = if self.layout == Layout::Uv {
            "드래그 칠하기 · 우클릭 이동"
        } else {
            "왼쪽 칠하기 · 우클릭 회전 · Alt 조명 · 휠 확대"
        };
        view.status = format!(
            "{}   {} × {}   {}   삼각형 {}개   {tip}",
            set.name,
            w,
            h,
            pbr::title(self.channel),
            model.source.mesh.triangle_count()
        );
        scene.rect([12., 12., 22., 22.], self.brush.color);
        scene.outline([12., 12., 22., 22.], 1., INK);
        Ok(())
    }
    fn source_warning(&self) -> bool {
        let s = &self.journal.state.source;
        !s.file.warnings.is_empty()
            || s.file.stroke_replay.is_some()
            || self.journal.state.images.len()
                != s.file.resources.len() + self.journal.state.imports.len()
    }
    fn draw_mesh(&mut self, scene: &mut Scene, bounds: Rect) {
        let maps: Vec<_> = self.sets.values().map(|s| (s.material, &s.maps)).collect();
        self.viewer.scene(
            scene,
            bounds,
            &self.journal.state.source.mesh,
            &maps,
            self.revision(),
            self.normal_y,
        );
    }
    fn draw_uv(&mut self, scene: &mut Scene, bounds: Rect) {
        let model = &self.journal.state;
        let (w, h) = model.current().size();
        self.uv_bounds = bounds;
        self.uv_rect = self.uv.rect(bounds, w, h);
        let rect = self.uv_rect;
        scene.rect(rect, 0x4a515c);
        if let Some(img) = self
            .sets
            .get(&model.set)
            .and_then(|s| s.maps.get(&self.channel))
        {
            scene.image(rect, img.clone());
        } else {
            scene.text(
                [rect[0] + 12., rect[1] + 12.],
                "브러시로 새 채널에 칠하기",
                13.,
                INK,
            );
        }
        if self.uv_wire {
            let mesh = &model.source.mesh;
            let to_screen = |i: usize| {
                let uv = mesh.uvs[i];
                [rect[0] + uv.x * rect[2], rect[1] + uv.y * rect[3]]
            };
            for t in mesh.triangles_of(model.current().material).take(5000) {
                if let Some([a, b, c]) = mesh.tri(t) {
                    let points = vec![to_screen(a), to_screen(b), to_screen(c), to_screen(a)];
                    if points.iter().all(|p| {
                        inside(*p, [rect[0] - 1., rect[1] - 1., rect[2] + 2., rect[3] + 2.])
                    }) {
                        scene.path(points, 0.5, 0x33e4cd);
                    }
                }
            }
        }
        scene.outline(rect, 1., SUBTLE);
        scene.text(
            [bounds[0], 12.],
            format!("UV · {}", pbr::title(self.channel)),
            13.,
            INK,
        );
    }
}
impl Editor for Texture {
    fn extension(&self) -> &'static str {
        "tcraft"
    }
    fn can_replace_source(&self) -> bool {
        !self.source_warning()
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
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.drag.is_some() || self.bake.is_some() {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn event(&mut self, event: Event) -> Result<()> {
        if self.bake.is_some() {
            return self.bake_event(event);
        }
        match event {
            Event::Undo | Event::Redo => {
                self.mask = false;
                self.journal.restore(matches!(event, Event::Redo));
                self.invalidate();
            }
            Event::Action(id) => self.action(&id)?,
            Event::Value(key, value) => self.field(&key, &value)?,
            Event::Files(id, paths) => self.import(&id, paths)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(k) if !k.ctrl && !k.alt => match k.key.as_str() {
                "enter" if self.tool == Tool::Path => self.apply_path()?,
                "escape" => self.path.clear(),
                "b" => self.action("brush")?,
                "e" => self.action("erase")?,
                "i" => self.action("pick")?,
                "r" => self.action("orbit")?,
                "1" => self.action("model")?,
                "2" => self.action("uv")?,
                "3" => self.action("split")?,
                "[" => self.brush.radius = (self.brush.radius / 1.2).max(1.),
                "]" => self.brush.radius = (self.brush.radius * 1.2).min(512.),
                "f" => self.action("fit")?,
                _ => {}
            },
            Event::Tick if self.drag.is_none() && self.layout != Layout::Uv => {
                if let Some(index) = (0..self.journal.state.project.texture_sets.len())
                    .find(|i| !self.sets.contains_key(i))
                {
                    self.ensure(index)?;
                    self.viewer.invalidate();
                }
            }
            Event::Visible(false) => self.invalidate(),
            _ => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        let mut view = View {
            scene: Scene::new(SURFACE),
            ..View::default()
        };
        self.ensure(self.journal.state.set)?;
        if self.layout != Layout::Uv
            && self.sets.len() < self.journal.state.project.texture_sets.len()
        {
            view.repaint_ms = Some(65);
        }
        let area = [16., 42., (size.w - 32.).max(1.), (size.h - 58.).max(1.)];
        let scene = &mut view.scene;
        match self.layout {
            Layout::Model => self.draw_mesh(scene, area),
            Layout::Uv => self.draw_uv(scene, area),
            Layout::Split => {
                let mid = size.w * 0.55;
                scene.line([mid, 0.], [mid, size.h], 1., 0x46515c);
                self.draw_mesh(scene, [6., area[1], (mid - 12.).max(1.), area[3]]);
                self.draw_uv(
                    scene,
                    [mid + 16., area[1], (size.w - mid - 32.).max(1.), area[3]],
                );
            }
        }
        if self.layout != Layout::Uv {
            scene.text([43., 14.], "3D · 재질 미리 보기", 13., INK);
        }
        self.controls(&mut view)?;
        if let Some(job) = &self.bake {
            view.repaint_ms = Some(100);
            view.status = job.status();
            view.toolbar = vec![Control::button("bake-cancel", "베이크 취소")];
            view.side = vec![
                Control::note(&view.status),
                Control::button("bake-cancel", "베이크 취소"),
            ];
        }
        Ok(view)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        ensure!(
            self.bake.is_none(),
            "베이크를 마치거나 취소한 다음 저장하세요."
        );
        match format {
            "baked" => self.write_baked(path),
            "" => {
                let image = self.current_maps()?.get(&Channel::BaseColor).cloned();
                let thumb = image
                    .map(|img| {
                        let (w, h) = raster::scaled(img.width(), img.height(), 256, false);
                        raster::encode(&image::imageops::thumbnail(&*img, w, h), "png", 90)
                    })
                    .transpose()?;
                self.journal.state.save(path, thumb)
            }
            "maps" | "maps-all" => self.write_maps(path, format == "maps-all"),
            "glb" | "usdz" | "obj" => self.write_mesh(path, format),
            "preview" => {
                for i in 0..self.journal.state.project.texture_sets.len() {
                    self.ensure(i)?;
                }
                let mut scene = Scene::new(SURFACE);
                let old = self.viewer.rect;
                self.draw_mesh(&mut scene, [0., 0., 768., 768.]);
                self.viewer.rect = old;
                let Some(Mark::Image(_, img)) = scene.marks.last() else {
                    bail!("3D 이미지를 만들지 못했습니다.")
                };
                Ok(fs::write(path, raster::encode(img, "png", 90)?)?)
            }
            "png" => self.write_channel(path),
            _ => bail!("지원하지 않는 내보내기 형식입니다."),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::check::*;
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn metal_coat_builds_two_editable_layers_in_one_step() -> Result<()> {
        let mut doc = Texture::open(None)?;
        let count = doc.journal.state.project.layers.len();
        doc.event(action("orbit"))?;
        doc.event(field("coat-roughness", "0.17"))?;
        doc.event(action("metal-coat"))?;
        let model = &doc.journal.state;
        assert_eq!(model.project.layers.len(), count + 2);
        assert!(doc.tool == Tool::Brush && matches!(model.layer()?.kind, LayerKind::Paint));
        let base = model
            .project
            .layers
            .values()
            .find(|l| l.name == "금속 바탕")
            .unwrap();
        assert!(
            matches!(&base.kind,LayerKind::Fill(f) if matches!(f.sources[&Channel::Metallic],Source::Uniform(v) if v==[1.;3]))
        );
        assert!(
            matches!(&base.kind,LayerKind::Fill(f) if matches!(f.sources[&Channel::Roughness],Source::Uniform(v) if v==[0.17;3]))
        );
        doc.event(field("layer-opacity", "35"))?;
        assert!(
            doc.journal
                .state
                .layer()?
                .channels
                .values()
                .all(|b| b.opacity == 0.35)
        );
        doc.event(Event::Undo)?;
        doc.event(Event::Undo)?;
        assert_eq!(doc.journal.state.project.layers.len(), count);
        Ok(())
    }
    #[test]
    fn masks_are_independent_paint_targets_and_picker_preserves_selection() -> Result<()> {
        let mut doc = Texture::open(None)?;
        doc.event(field("resolution", "128"))?;
        doc.event(action("uv"))?;
        doc.event(field("brush.color", "#fe1307"))?;
        doc.event(action("fill"))?;
        doc.event(action("mask-black"))?;
        let layer = doc.journal.state.id()?;
        let hidden = doc.current_maps()?[&Channel::BaseColor][(64, 64)];
        doc.view(SIZE)?;
        let [x, y, w, h] = doc.uv_rect;
        let point = [x + w / 2., y + h / 2.];
        doc.event(pointer(Phase::Down, point))?;
        doc.event(pointer(Phase::Up, point))?;
        let shown = doc.current_maps()?[&Channel::BaseColor][(64, 64)];
        assert_ne!(shown, hidden);
        assert!(shown[0] >= 252);
        assert_eq!(doc.journal.state.pixels.masks.len(), 1);
        assert!(doc.journal.state.pixels.layers.is_empty());
        let revision = doc.revision();
        doc.event(action("pick"))?;
        doc.event(field("brush.color", "#000000"))?;
        doc.event(pointer(Phase::Down, point))?;
        assert_eq!(doc.brush.color, packed([shown[0], shown[1], shown[2]]));
        assert_eq!(doc.journal.state.id()?, layer);
        assert_eq!(doc.revision(), revision);
        doc.event(action("duplicate"))?;
        assert_eq!(doc.journal.state.pixels.masks.len(), 2);
        doc.event(action("mask-clear"))?;
        doc.event(action("group"))?;
        doc.event(action("ungroup"))?;
        assert_eq!(doc.journal.state.pixels.masks.len(), 1);
        let dir = tempdir()?;
        let file = dir.path().join("mask.tcraft");
        doc.write(&file, "")?;
        let mut doc = Texture::open(Some(&file))?;
        doc.event(action(&format!("layer.{}", layer.0)))?;
        assert_eq!(doc.current_maps()?[&Channel::BaseColor][(64, 64)], shown);
        doc.event(action("mask-clear"))?;
        assert_eq!(doc.current_maps()?[&Channel::BaseColor][(64, 64)], hidden);
        doc.event(Event::Undo)?;
        assert_eq!(doc.current_maps()?[&Channel::BaseColor][(64, 64)], shown);
        Ok(())
    }

    #[test]
    fn projected_brush_is_visible_in_atlas_and_roundtrips_sparse_tiles() -> Result<()> {
        let dir = tempdir()?;
        let mut doc = Texture::open(None)?;
        doc.event(field("resolution", "128"))?;
        doc.event(field("brush.color", "#d26423"))?;
        doc.event(field("brush.radius", "6"))?;
        doc.view(SIZE)?;
        let center = [SIZE.w * 0.275, SIZE.h * 0.5 + 12.];
        let (_, uv) = doc.viewer.hit(center).context("No sphere at center")?;
        let xy = ((uv[0] * 128.) as u32, (uv[1] * 128.) as u32);
        let before = doc.revision();
        doc.event(pointer(Phase::Down, center))?;
        doc.event(pointer(Phase::Move, [center[0] + 24., center[1]]))?;
        assert!(!doc.autosave(&dir.path().join("skip.tcraft"))?);
        doc.event(pointer(Phase::Up, [center[0] + 44., center[1]]))?;
        let painted = doc.revision();
        let color = doc.current_maps()?[&Channel::BaseColor][xy];
        assert!(
            color[0].abs_diff(210) <= 1
                && color[1].abs_diff(100) <= 1
                && color[2].abs_diff(35) <= 1,
            "{color:?}"
        );
        doc.event(Event::Undo)?;
        assert_eq!(doc.revision(), before);
        assert_ne!(doc.current_maps()?[&Channel::BaseColor][xy], color);
        doc.event(Event::Redo)?;
        assert_eq!(doc.revision(), painted);
        doc.event(action("uv"))?;
        doc.view(SIZE)?;
        doc.event(action("channel.roughness"))?;
        doc.event(field("value", "15"))?;
        let [x, y, w, h] = doc.uv_rect;
        let target = [x + w * 0.5, y + h * 0.5];
        doc.event(pointer(Phase::Down, target))?;
        doc.event(pointer(Phase::Up, target))?;
        let project = dir.path().join("paint.tcraft");
        doc.write(&project, "")?;
        let file = texturecraft_formats::load_project_bytes(&fs::read(&project)?)?;
        file.project.validate()?;
        assert_eq!(file.pixels.layers.len(), 2);
        let mut reopened = Texture::open(Some(&project))?;
        let maps = reopened.current_maps()?;
        assert_eq!(maps[&Channel::BaseColor][xy], color);
        assert!(maps[&Channel::Roughness][(64, 64)][0].abs_diff(38) <= 1);
        let archive = dir.path().join("maps.zip");
        reopened.write(&archive, "maps")?;
        let entries = archive::unpack(&fs::read(archive)?)?;
        for key in [
            "baseColor.png",
            "roughness.png",
            "normal.png",
            "metallic.png",
            "height.png",
        ] {
            assert!(entries.contains_key(key), "{key}");
        }
        Ok(())
    }

    #[test]
    fn open_self_contained_obj_and_edit_procedural_layers() -> Result<()> {
        let dir = tempdir()?;
        let obj = dir.path().join("triangle.obj");
        fs::write(
            &obj,
            "v -1 -1 0\nv 1 -1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0.5 1\nf 1/1 2/2 3/3\n",
        )?;
        let mut doc = Texture::open(Some(&obj))?;
        doc.event(field("resolution", "128"))?;
        doc.event(action("pattern.checker"))?;
        doc.event(field("scale", "8"))?;
        doc.event(field("pattern-color", "#ac8033"))?;
        doc.event(field("opacity", "87"))?;
        doc.view(SIZE)?;
        let prior = doc.current_maps()?[&Channel::BaseColor].clone();
        assert!(prior.pixels().any(|p| p != &prior[(17, 17)]));
        let path = dir.path().join("triangle.tcraft");
        doc.write(&path, "")?;
        fs::remove_file(&obj)?;
        let mut doc = Texture::open(Some(&path))?;
        assert_eq!(doc.journal.state.source.mesh.triangle_count(), 1);
        assert!(doc.current_maps()?[&Channel::BaseColor] == prior);
        doc.event(action("visibility"))?;
        assert!(doc.current_maps()?[&Channel::BaseColor] != prior);
        Ok(())
    }

    #[test]
    fn premultiplied_dabs_and_eraser_reduce_both_samples_and_coverage() {
        let mut tile = TileImage::new(128, 128, 4);
        let mut pen = Pen {
            brush: Brush {
                opacity: 0.5,
                ..Default::default()
            },
            erase: false,
            value: [1., 0.4, 0.],
            signed: false,
        };
        let mut dirty = BTreeSet::new();
        pen.dab(&mut tile, [64., 64.], &mut dirty);
        let texel = tile.get(64, 64);
        assert_eq!(texel[0], texel[3]);
        assert!(texel[1].abs_diff(13107) <= 1);
        pen.erase = true;
        pen.dab(&mut tile, [64., 64.], &mut dirty);
        let texel = tile.get(64, 64);
        assert_eq!(texel[0], texel[3]);
        assert!(texel[3].abs_diff(16384) <= 1);
        assert_eq!(dirty.len(), 4);
    }
}
