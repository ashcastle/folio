//! Run CPU mesh-map baking off the tab worker. Commit all selected sets
//! together, so cancellation and failure never publish partial maps.
use super::*;
use std::sync::{
    atomic::{AtomicUsize, Ordering::Relaxed},
    mpsc,
};
use texturecraft_bake::{BakeRequest, Progress};
use texturecraft_compose::BakedMaps;
use texturecraft_core::{BakeResolution, BakeSettings, BakedMap, Generator, GeneratorKind};

const GENERATORS: [(GeneratorKind, &str, &str); 7] = [
    (GeneratorKind::EdgeWear, "wear", "모서리 마모"),
    (GeneratorKind::Dirt, "dirt", "먼지"),
    (GeneratorKind::Position, "position", "위치 그라디언트"),
    (GeneratorKind::Direction, "light", "조명 방향"),
    (GeneratorKind::Curvature, "curvature", "곡률"),
    (GeneratorKind::AmbientOcclusion, "ao", "주변광 차폐"),
    (GeneratorKind::UvBorderDistance, "border", "UV 경계"),
];

fn generator_index(layer: &Layer) -> Option<usize> {
    layer
        .mask
        .as_ref()?
        .effects
        .iter()
        .rposition(|e| matches!(e.kind, EffectKind::Generator(_)))
}

use texturecraft_geom::Bvh;

pub(super) struct Job {
    progress: Arc<Progress>,
    index: Arc<AtomicUsize>,
    count: usize,
    result: mpsc::Receiver<Result<(Model, usize)>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.progress.cancel();
    }
}
impl Job {
    pub fn status(&self) -> String {
        format!(
            "메시 맵 베이크 {}/{} · {:.0}% · Esc 취소",
            self.index.load(Relaxed) + 1,
            self.count,
            self.progress.fraction() * 100.
        )
    }
}

fn run(
    mut model: Model,
    sets: Vec<usize>,
    edge: u32,
    index: &AtomicUsize,
    progress: &Progress,
) -> Result<(Model, usize)> {
    let mesh = &model.source.mesh;
    let bvh = Bvh::new(mesh);
    let mut settings = BakeSettings::default();
    settings.common.resolution =
        BakeResolution::from_pixels(edge).context("베이크 해상도를 확인하세요.")?;
    settings.common.dilation = (edge / 16).min(16);
    settings.maps.ao.parameters.rays.rays = 16;
    settings.maps.thickness.parameters.rays.rays = 16;
    settings.maps.curvature.parameters.mesh.rays = 16;
    let mut cost = 0;
    for (i, set) in sets.into_iter().enumerate() {
        index.store(i, Relaxed);
        progress.done.store(0, Relaxed);
        let target = &mut model.project.texture_sets[set];
        let output = texturecraft_bake::bake(
            &BakeRequest {
                mesh,
                bvh: &bvh,
                material: target.material,
                settings: &settings,
                low_base_color: &[],
                high: None,
                cage: None,
                skew: None,
                cage_paint: None,
                tiles: (1, 1),
            },
            progress,
        )?;
        target.bake = settings.clone();
        target.baked = output.maps.keys().copied().collect();
        target.bake_sources.clear();
        let maps = BakedMaps {
            resolution: output.resolution,
            maps: output
                .maps
                .into_iter()
                .map(|(key, data)| (key, Arc::new(data)))
                .collect(),
        };
        let bytes = |m: &BakedMaps| m.maps.values().map(|v| v.len() * 4).sum::<usize>();
        cost += bytes(&maps);
        if let Some(old) = model.baked.insert(set, maps) {
            cost += bytes(&old);
        }
    }
    Ok((model, cost))
}

fn image(maps: &BakedMaps, map: BakedMap) -> Result<RgbaImage> {
    let data = maps.maps.get(&map).context("베이크한 맵이 없습니다.")?;
    let (w, h) = (maps.resolution, maps.height(map));
    raster::dimensions(w, h)?;
    let mut pixels = RgbaImage::new(w, h);
    for (pixel, value) in pixels.pixels_mut().zip(data.chunks_exact(map.components())) {
        for i in 0..3 {
            pixel[i] = (value[i % value.len()] * 255.).round() as u8;
        }
        pixel[3] = 255;
    }
    Ok(pixels)
}

impl Texture {
    pub(super) fn start_bake(&mut self, all: bool) -> Result<()> {
        let model = self.journal.state.clone();
        let sets = (0..model.project.texture_sets.len())
            .filter(|&i| all || i == model.set)
            .collect::<Vec<_>>();
        let edge = self.bake_size;
        let count = sets.len();
        ensure!(
            sets.iter()
                .all(|&s| model.project.texture_sets[s].tile_grid().is_none()),
            "UDIM 베이크는 지원하지 않습니다."
        );
        ensure!(
            count * edge as usize * edge as usize * 80 <= 192 * MIB,
            "해상도를 줄이거나 한 세트씩 베이크하세요."
        );
        let (tx, result) = mpsc::channel();
        let job = Job {
            progress: Arc::default(),
            index: Arc::default(),
            count,
            result,
        };
        let progress = job.progress.clone();
        let index = job.index.clone();
        std::thread::Builder::new()
            .name("texture-bake".into())
            .spawn(move || {
                let _ = tx.send(run(model, sets, edge, &index, &progress));
            })?;
        self.drag = None;
        self.bake = Some(job);
        Ok(())
    }
    pub(super) fn bake_event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Action(ref s) if s == "bake-cancel" => self.bake = None,
            Event::Key(ref k) if k.key == "escape" => self.bake = None,
            Event::Tick | Event::Visible(true) => {
                let Some(job) = self.bake.take() else {
                    return Ok(());
                };
                match job.result.try_recv() {
                    Ok(result) => {
                        let (next, cost) = result?;
                        self.commit(next, cost)?;
                    }
                    Err(mpsc::TryRecvError::Empty) => self.bake = Some(job),
                    Err(_) => bail!("베이크 작업이 중단되었습니다."),
                }
            }
            _ => {}
        }
        Ok(())
    }
    pub(super) fn generator(&mut self, key: &str, value: Option<&str>) -> Result<()> {
        let mut next = self.journal.state.clone();
        if let Some(&(kind, _, _)) = GENERATORS.iter().find(|(_, id, _)| *id == key) {
            ensure!(
                kind.inputs()
                    .iter()
                    .all(|c| next.current().baked.contains(c)),
                "필요한 메시 맵을 먼저 베이크하세요."
            );
            let id = next.project.alloc_id();
            let mask = next
                .layer_mut()?
                .mask
                .get_or_insert_with(|| Mask::new(MaskBackground::White));
            mask.enabled = true;
            mask.effects
                .push(Effect::new(id, EffectKind::Generator(Generator::new(kind))));
        } else {
            let i = generator_index(next.layer()?).context("마스크 생성기를 추가하세요.")?;
            let effects = &mut next.layer_mut()?.mask.as_mut().unwrap().effects;
            let e = &mut effects[i];
            match key {
                "opacity" => e.opacity = number(value.unwrap_or_default(), 0., 100.)? / 100.,
                "visible" => e.visible ^= true,
                "remove" => {
                    effects.remove(i);
                }
                "invert" => {
                    if let EffectKind::Generator(g) = &mut e.kind {
                        g.invert ^= true;
                    }
                }
                _ => bail!("마스크 생성기를 확인하세요."),
            }
        }
        self.commit(next, 0)
    }

    pub(super) fn generator_controls(&self, side: &mut Vec<Control>) {
        let model = &self.journal.state;
        let Ok(layer) = model.layer() else { return };
        side.push(Control::section("마스크 생성기"));
        if let Some(i) = generator_index(layer) {
            let e = &layer.mask.as_ref().unwrap().effects[i];
            if let EffectKind::Generator(g) = &e.kind {
                side.extend([
                    Control::choice("generator.visible", &e.name, e.visible),
                    Control::choice("generator.invert", "효과 반전", g.invert),
                    Control::field("generator.opacity", "효과 불투명도 %", e.opacity * 100.),
                    Control::button("generator.remove", "마지막 생성기 제거"),
                ]);
            }
        }
        for (kind, key, label) in GENERATORS {
            if kind
                .inputs()
                .iter()
                .all(|c| model.current().baked.contains(c))
            {
                side.push(Control::button(format!("generator.{key}"), label));
            }
        }
        if model.current().baked.is_empty() {
            side.push(Control::note(
                "메시 맵을 베이크하면 마모·먼지·곡률 마스크를 만들 수 있습니다.",
            ));
        }
    }

    pub(super) fn bake_controls(&self, side: &mut Vec<Control>) {
        let model = &self.journal.state;
        side.push(Control::section("메시 맵 베이크"));
        side.push(Control::field("bake-size", "해상도 px", self.bake_size));
        side.push(Control::button("bake", "현재 메시로 베이크"));
        if model.project.texture_sets.len() > 1 {
            side.push(Control::button("bake-all", "모든 세트 베이크"));
        }
        if let Some(maps) = model.baked.get(&model.set) {
            side.push(Control::note("베이크한 맵을 레이어로 추가"));
            for key in maps.maps.keys() {
                side.push(Control::button(
                    format!("bake-layer.{}", key.id()),
                    key.id(),
                ));
            }
            side.push(Control::export("baked", "베이크 맵 ZIP", "zip"));
        }
    }
    pub(super) fn baked_layer(&mut self, id: &str) -> Result<()> {
        let mut next = self.journal.state.clone();
        let key = BakedMap::parse(id).context("메시 맵을 선택하세요.")?;
        let pixels = image(
            next.baked.get(&next.set).context("먼저 베이크하세요.")?,
            key,
        )?;
        let channel = Channel::parse(id)
            .filter(|c| pbr::CHANNELS.iter().any(|(v, _)| v == c))
            .unwrap_or(Channel::BaseColor);
        let old = next.pixels.bytes();
        next.insert_maps(id, &Maps::from([(channel, Arc::new(pixels))]))?;
        let cost = next.pixels.bytes().saturating_sub(old);
        self.commit(next, cost)?;
        self.channel = channel;
        Ok(())
    }
    pub(super) fn write_baked(&self, path: &Path) -> Result<()> {
        let model = &self.journal.state;
        let maps = model.baked.get(&model.set).context("먼저 베이크하세요.")?;
        let mut zip = archive::Writer::create(path)?;
        for &key in maps.maps.keys() {
            zip.put(
                &format!("{}.png", key.id()),
                &raster::encode(&image(maps, key)?, "png", 94)?,
                false,
            )?;
        }
        zip.finish()
    }
}

#[cfg(test)]
#[test]
fn cancel_then_bake_and_reopen() -> Result<()> {
    let mut doc = Texture::open(None)?;
    doc.action("mesh.plane")?;
    doc.field("bake-size", "32")?;
    doc.action("bake")?;
    doc.event(Event::Action("bake-cancel".into()))?;
    assert!(doc.journal.state.baked.is_empty());
    doc.action("bake")?;
    let (model, cost) = doc
        .bake
        .take()
        .unwrap()
        .result
        .recv_timeout(std::time::Duration::from_secs(30))??;
    doc.commit(model, cost)?;
    doc.action("pbr-fill")?;
    doc.action("generator.position")?;
    doc.action("generator.invert")?;
    doc.field("generator.opacity", "62")?;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("baked.tcraft");
    doc.write(&path, "")?;
    let mut again = Texture::open(Some(&path))?;
    assert_eq!(again.journal.state.baked[&0], doc.journal.state.baked[&0]);
    assert_eq!(again.journal.state.baked[&0].maps.len(), 7);
    let e = &again.journal.state.layer()?.mask.as_ref().unwrap().effects[0];
    assert!((e.opacity - 0.62).abs() < 0.0001);
    assert!(matches!(&e.kind,EffectKind::Generator(g) if g.invert));
    again.action("generator.remove")?;
    again.action("bake-layer.position")?;
    assert!(!again.journal.state.pixels.layers.is_empty());
    let zip = dir.path().join("maps.zip");
    again.write(&zip, "baked")?;
    assert_eq!(archive::unpack(&fs::read(zip)?)?.len(), 7);
    Ok(())
}
