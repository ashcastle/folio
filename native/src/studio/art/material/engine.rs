use super::*;
use image::Rgba;

pub(super) struct Render {
    pub maps: Maps,
    pub authored: std::collections::BTreeSet<Channel>,
    pub thumbnails: BTreeMap<NodeId, Image>,
    pub errors: BTreeMap<NodeId, String>,
}
impl Render {
    pub fn require_outputs(&self) -> Result<()> {
        if let Some((_, e)) = self.errors.first_key_value() {
            bail!("재질 계산 오류 · {e}");
        }
        ensure!(!self.maps.is_empty(), "이미지 노드를 출력에 연결하세요.");
        Ok(())
    }
}

type Output = (NodeId, Channel);

fn is_color(channel: Channel) -> bool {
    matches!(
        channel,
        Channel::BaseColor | Channel::Emissive | Channel::Diffuse
    )
}

/// A custom output must never replace an authored base-color map. Keep
/// consecutive unknown and duplicate outputs in numbered user channels.
fn outputs(graph: &Graph) -> Result<Vec<Output>> {
    let raw: Vec<_> = graph
        .nodes
        .iter()
        .filter(|n| n.def == "output")
        .map(|n| {
            let channel = Channel::parse(eval::output_usage(n))
                .or_else(|| Channel::parse(&eval::identifier(n)));
            (n.id, channel)
        })
        .collect();
    let mut reserved: std::collections::BTreeSet<_> = raw.iter().filter_map(|(_, c)| *c).collect();
    let mut seen = std::collections::BTreeSet::new();
    raw.into_iter()
        .map(|(id, c)| {
            let channel = match c {
                Some(c) if seen.insert(c) => c,
                None if !reserved.contains(&Channel::Diffuse)
                    && reserved.insert(Channel::BaseColor) =>
                {
                    Channel::BaseColor
                }
                _ => Channel::ALL[Channel::User0.index()..]
                    .iter()
                    .copied()
                    .find(|&c| reserved.insert(c))
                    .context("사용자 출력 채널은 32개까지 지원합니다.")?,
            };
            Ok((id, channel))
        })
        .collect()
}

/// Plan only connected output branches. A 2K graph with four independent
/// maps should not allocate or budget every floating-point plane at once.
fn batches(graph: &Graph, edge: u32, outputs: &[Output]) -> Result<Vec<Vec<Output>>> {
    let index = materialcraft_core::GraphIndex::new(graph);
    let bytes = 384 * MIB;
    let side = edge.max(1) as usize;
    let capacity = bytes / 16 / side / side;
    let mut batches = vec![];
    let mut working = std::collections::BTreeSet::new();
    let mut batch = vec![];
    for &(id, channel) in outputs {
        let need = index.required_nodes(&[id]);
        if need.len() > capacity {
            let max_edge = (bytes as f64 / (16. * need.len() as f64)).sqrt() as usize;
            bail!(
                "{} 출력의 해상도를 {max_edge}px 이하로 줄여 주세요.",
                pbr::title(channel)
            );
        }
        if working.union(&need).count() > capacity {
            batches.push(std::mem::take(&mut batch));
            working.clear();
        }
        working.extend(need);
        batch.push((id, channel));
    }
    if !batch.is_empty() {
        batches.push(batch);
    }
    Ok(batches)
}

fn process(
    model: &Model,
    edge: u32,
    cache: &Mutex<eval::Cache>,
    preview: bool,
    selected: Option<Channel>,
    mut receive: impl FnMut(&eval::Cooked, &[Output]) -> Result<()>,
) -> Result<()> {
    let graph = model.graph();
    let package = &model.package;
    let mut outputs = outputs(graph)?;
    if let Some(channel) = selected {
        outputs.retain(|(_, c)| *c == channel);
        ensure!(
            !outputs.is_empty(),
            "선택한 채널을 그래프의 출력에 연결하세요."
        );
    }
    let source = |id: &str| {
        let (resource, space) = nodes::BitmapColorSpace::split_resource_key(id);
        let src = if let Some((owner, name)) = resource.split_once('\0') {
            package.dependencies.get(owner)?.resource(name)?
        } else {
            package.resource(resource)?
        };
        let bytes = src.bytes.as_slice();
        if src.is_mesh() || bytes.len() > 128 * MIB {
            return None;
        }
        if let Some(info) = materialcraft_core::png_raster_info(bytes)
            && u64::from(info.size[0]) * u64::from(info.size[1]) > 16 * MIB as u64
        {
            return None;
        }
        formats::decode_with_color_space(bytes, space).ok()
    };
    let mut options = eval::Options::new(&source);
    options.max_size = Some(edge);

    if preview {
        let count = graph.nodes.len().max(1);
        let limit = ((384. * MIB as f64 / (count as f64 * 16.)).sqrt() as u32).max(96);
        options.max_size = Some(edge.min(limit));
        return receive(&eval::cook(package, model.index, &options, cache), &outputs);
    }
    ensure!(!outputs.is_empty(), "이미지 노드를 출력에 연결하세요.");
    let size = graph.size_px();
    let edge = edge.min(size[0].max(size[1]));
    options.max_size = Some(edge);
    for batch in batches(graph, edge, &outputs)? {
        options.only = Some(batch.iter().map(|(id, _)| *id).collect());
        let cooked = eval::cook(package, model.index, &options, cache);
        if let Some(error) = cooked.nodes.values().find_map(|n| n.error.as_ref()) {
            bail!(
                "재질 계산 오류 · {}",
                error.chars().take(240).collect::<String>()
            );
        }
        receive(&cooked, &batch)?;
    }
    Ok(())
}

/// Write the authored map directly from the linear floating-point node.
/// Never round to the 8-bit display planes on the way to a 16-bit file.
pub(super) fn export16(
    model: &Model,
    cache: &Mutex<eval::Cache>,
    path: &Path,
    selected: Option<Channel>,
) -> Result<()> {
    let size = model.graph().size_px();
    let mut zip = if selected.is_none() {
        Some(archive::Writer::create(path)?)
    } else {
        None
    };
    process(
        model,
        size[0].max(size[1]),
        cache,
        false,
        selected,
        |cooked, outputs| {
            for &(id, channel) in outputs {
                let image = cooked.image(id, 0).with_context(|| {
                    format!("{} 출력에 이미지를 연결하세요.", pbr::title(channel))
                })?;
                let bytes = formats::encode(image, "png", formats::Depth::U16, is_color(channel))?;
                if let Some(zip) = zip.as_mut() {
                    zip.put(&format!("{}.png", channel.id()), &bytes, false)?;
                } else {
                    fs::write(path, bytes)?;
                }
            }
            Ok(())
        },
    )?;
    if let Some(zip) = zip {
        zip.finish()?;
    }
    Ok(())
}

pub(super) fn render(
    model: &Model,
    edge: u32,
    cache: &Mutex<eval::Cache>,
    preview: bool,
) -> Result<Render> {
    let mut result = Render {
        maps: Maps::new(),
        authored: Default::default(),
        thumbnails: BTreeMap::new(),
        errors: BTreeMap::new(),
    };
    let mut remaining = 256 * MIB;
    process(model, edge, cache, preview, None, |cooked, outputs| {
        for (id, node) in &cooked.nodes {
            if let Some(e) = &node.error {
                result.errors.insert(*id, e.chars().take(240).collect());
            }
            if preview && let Some(image) = cooked.image(*id, 0) {
                let (w, h) = raster::scaled(image.width(), image.height(), 96, false);
                let thumb = RgbaImage::from_fn(w, h, |x, y| {
                    let p = image.sample(
                        (x as f32 + 0.5) / w as f32,
                        (y as f32 + 0.5) / h as f32,
                        false,
                    );
                    let rgb = [p[0], p[1], p[2]]
                        .map(|v| (linear_to_srgb(v.max(0.)) * 255.).round() as u8);
                    Rgba([rgb[0], rgb[1], rgb[2], 255])
                });
                result.thumbnails.insert(*id, Arc::new(thumb));
            }
        }

        for &(id, channel) in outputs {
            let Some(image) = cooked.image(id, 0) else {
                continue;
            };
            result.authored.insert(channel);
            let color = is_color(channel);
            let (w, h) = (image.width(), image.height());
            raster::dimensions(w, h)?;
            remaining = remaining
                .checked_sub(w as usize * h as usize * 4)
                .context("재질 이미지가 너무 큽니다. 고정밀 ZIP 내보내기를 사용하세요.")?;
            let pixels = RgbaImage::from_fn(w, h, |x, y| {
                let p = image.get(x as i64, y as i64, false);
                let rgb = [p[0], p[1], p[2]].map(|v| {
                    let c = if color { linear_to_srgb(v.max(0.)) } else { v };
                    (c * 255.).round() as u8
                });
                Rgba([
                    rgb[0],
                    rgb[1],
                    rgb[2],
                    if color {
                        (p[3] * 255.).round() as u8
                    } else {
                        255
                    },
                ])
            });
            result.maps.insert(channel, Arc::new(pixels));
        }

        Ok(())
    })?;
    if !result.maps.contains_key(&Channel::BaseColor)
        && let Some(diffuse) = result.maps.get(&Channel::Diffuse)
    {
        result.maps.insert(Channel::BaseColor, diffuse.clone());
    }
    if !result.maps.contains_key(&Channel::Normal)
        && let Some(height) = result.maps.get(&Channel::Height)
    {
        result
            .maps
            .insert(Channel::Normal, Arc::new(pbr::normal_map(height, 5.)));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_k_authoring_uses_independent_batches_and_skips_unconnected_nodes() -> Result<()> {
        let mut model = Model::new()?;
        let targets = outputs(model.graph())?;
        for _ in 0..30 {
            model.graph_mut().add_node("uniform", [0., 0.]);
        }
        let graph = model.graph();
        let groups = batches(graph, 2048, &targets)?;
        assert!(groups.len() > 1);
        let index = materialcraft_core::GraphIndex::new(graph);
        for group in &groups {
            let roots = group.iter().map(|p| p.0).collect::<Vec<_>>();
            let affected = index.required_nodes(&roots);
            assert!(affected.len() <= 6);
        }
        assert_eq!(groups.concat(), targets);
        assert!(batches(graph, 4096, &targets).is_err());
        Ok(())
    }

    #[test]
    fn duplicate_graph_outputs_do_not_overwrite_the_base_color() -> Result<()> {
        let mut model = Model::new()?;
        let before = outputs(model.graph())?;
        let original = model.output(Channel::BaseColor, [0., 0.])?;
        let duplicate = model.graph_mut().add_node("output", [0., 0.]);
        let params = model.graph().node(original)?.params.clone();
        model.graph_mut().node_mut(duplicate)?.params = params;
        let after = outputs(model.graph())?;
        assert_eq!(after.len(), before.len() + 1);
        assert!(after.contains(&(original, Channel::BaseColor)));
        assert!(after.contains(&(duplicate, Channel::User0)));
        Ok(())
    }
}
