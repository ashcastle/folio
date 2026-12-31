//! Data-only archive loading. In particular, a graph may name an installed
//! library node, but it may never choose a path for the application to read.
use super::*;
use std::collections::{BTreeSet, VecDeque};

const ACTIVE: &str = "folio/material.json";

fn members(pkg: &Package) -> impl Iterator<Item = &Package> {
    std::iter::once(pkg).chain(pkg.dependencies.values().map(AsRef::as_ref))
}

pub(super) fn resource_bytes(pkg: &Package) -> usize {
    members(pkg)
        .flat_map(|p| &p.resources)
        .map(|r| r.bytes.len())
        .sum()
}

pub(super) fn validate(pkg: &Package) -> Result<()> {
    ensure!(
        pkg.dependencies.len() <= 256,
        "재질 패키지가 너무 많습니다."
    );
    let mut total = 0;
    for package in members(pkg) {
        ensure!(
            package.graphs.len() <= 512 && package.resources.len() <= 2048,
            "재질 패키지가 너무 큽니다."
        );
        let mut count = 0;
        for graph in &package.graphs {
            count += graph.nodes.len();
            total += graph.nodes.len();
            ensure!(
                graph.nodes.len() <= 1024
                    && graph.frames.len() + graph.comments.len() <= 1024
                    && count <= 4096
                    && total <= 16384
                    && graph.connections.len() <= 8192,
                "그래프의 노드 또는 연결이 너무 많습니다."
            );
            ensure!(
                graph
                    .nodes
                    .iter()
                    .all(|n| n.pos.iter().all(|p| p.is_finite() && p.abs() < 1e7)),
                "노드 위치를 확인하세요."
            );
            ensure!(
                arrange::annotations(graph).all(|item| {
                    let r = item.rect(graph);
                    r.into_iter().all(|v| v.is_finite() && v.abs() < 1e7) && r[2] > 0. && r[3] > 0.
                }),
                "프레임과 주석 위치를 확인하세요."
            );
        }
    }
    ensure!(
        resource_bytes(pkg) <= 256 * MIB,
        "재질의 첨부 파일 용량이 너무 큽니다."
    );
    Ok(())
}

/// Dependencies shipped by the pinned library and used by common procedural
/// graphs. These names are application constants rather than import data.
const BUILTINS: &[&str] = &[
    "functions",
    "functions_hash",
    "histogram_scan",
    "blur_hq",
    "non_uniform_blur",
    "invert",
    "white_noise",
    "shape",
    "blend_switch",
    "bnw_spots_2",
    "moisture_noise",
    "pattern_tile_generator",
    "safe_transform",
    "clouds_2",
    "auto_levels",
    "cells_1",
    "noise_clouds_2",
    "noise_moisture_noise",
    "noise_gaussian_noise",
    "highpass",
    "tile_generator",
    "noise_fractal_sum_base",
    "noise_clouds_1",
    "fractal_sum_base",
    "ambient_occlusion",
    "contrast_luminosity",
    "noise_bnw_spots_3",
    "normal_normalise",
    "perlin_noise_zoom",
    "noise_bnw_spots_2",
    "rgba_merge",
    "noise_upscale_1",
    "noise_clouds_3",
    "noise_dirt_1",
    "dirt_1",
    "mosaic",
    "height_normal_blend",
    "gradient_linear_2",
    "ambient_occlusion_2",
    "bnw_spots_1",
    "scratches_4",
    "blend",
    "normal_blend",
    "gaussian_spots_2",
    "rgba_split",
];

fn references(pkg: &Package) -> impl Iterator<Item = &str> {
    let instances = pkg
        .graphs
        .iter()
        .flat_map(|g| g.instances())
        .map(|i| i.package.as_str());
    let legacy = pkg
        .graphs
        .iter()
        .flat_map(|g| g.nodes.iter())
        .filter_map(|n| match n.params.get("sbs_package") {
            Some(Value::Text(file)) => Some(file.as_str()),
            _ => None,
        });
    instances
        .chain(legacy)
        .chain(pkg.metadata_dependencies())
        .filter(|name| !name.is_empty())
}

fn builtin(reference: &str) -> Option<Package> {
    // Do not follow a user-configured folder when resolving project links.
    if std::env::var_os("MATERIALCRAFT_SBS_DIR").is_some() {
        return None;
    }
    let name = reference.strip_prefix("sbs://")?.strip_suffix(".sbs")?;
    let fixed = BUILTINS
        .iter()
        .copied()
        .chain(GENERATORS.iter().map(|p| p.0))
        .find(|s| *s == name)?;
    let uri = format!("sbs://{fixed}.sbs");
    let bytes = formats::sbs::library::read(&uri).ok()?;
    if bytes.len() > 8 * MIB {
        return None;
    }
    let files = formats::project::unpack(&bytes).ok()?;
    let mut read = formats::project::read_files(&files, &uri, None, &|_| None).ok()?;
    if !read.warnings.is_empty() {
        return None;
    }
    // An unreferenced root alias is not a second dependency.
    let root = format!(
        "{}{}",
        formats::project::dependency_prefix(&uri),
        files.entry
    );
    read.pkg.dependencies.remove(&root);
    if !read.pkg.dependencies.is_empty() {
        return None;
    }
    Some(read.pkg)
}

/// The evaluator receives immutable, resolved function bodies. Source
/// instances retain their portable, editable graph and parameter identity.
fn attach_functions(package: &mut Package, registry: &BTreeMap<String, Arc<Package>>) {
    let source = package.clone();
    let mut resolver = nodes::function::InstanceResolver::new(&source, registry);
    for graph in &mut package.graphs {
        if !graph
            .functions()
            .any(|f| f.nodes.iter().any(|n| n.instance.is_some()))
        {
            continue;
        }
        for function in graph.functions_mut() {
            if function.nodes.iter().any(|n| n.instance.is_some()) {
                resolver.resolve(function);
            }
        }
    }
}

fn resolve(pkg: &mut Package) -> bool {
    let mut queue = references(pkg)
        .chain(pkg.dependencies.values().flat_map(|p| references(p)))
        .map(str::to_owned)
        .collect::<VecDeque<_>>();
    let mut seen = BTreeSet::new();
    let mut complete = true;
    while let Some(uri) = queue.pop_front() {
        if pkg.dependencies.contains_key(&uri) || !seen.insert(uri.clone()) {
            continue;
        }
        if let Some(graphs) = builtin(&uri) {
            queue.extend(references(&graphs).map(str::to_owned));
            pkg.dependencies.insert(uri, Arc::new(graphs));
        } else {
            complete = false;
        }
    }
    let registry = pkg.dependencies.clone();
    for dep in pkg.dependencies.values_mut() {
        attach_functions(Arc::make_mut(dep), &registry);
    }
    attach_functions(pkg, &registry);
    complete
}

impl Model {
    pub(super) fn read(bytes: &[u8], ext: &str) -> Result<Self> {
        let mut active = None;
        let mut selected = None;
        let (mut package, mut warning) = if ext == "mcmat" {
            let (pkg, index) = formats::material::read_material(bytes)?;
            active = Some(pkg.graph(index)?.sbs_path());
            (pkg, None)
        } else {
            let read = if formats::project::is_archive(bytes) {
                let files = formats::project::unpack(bytes)?;
                if let Some(view) = files.files.get(ACTIVE)
                    && view.len() < 4096
                    && let Ok((path, node)) =
                        serde_json::from_slice::<(String, Option<usize>)>(view.as_slice())
                {
                    active = Some(path);
                    selected = node;
                }
                let mut read =
                    formats::project::read_files(&files, "Material.mcraft", None, &|_| None)?;
                let root = format!(
                    "{}{}",
                    formats::project::dependency_prefix("Material.mcraft"),
                    files.entry
                );
                if !references(&read.pkg)
                    .chain(read.pkg.dependencies.values().flat_map(|p| references(p)))
                    .any(|s| s == root)
                {
                    read.pkg.dependencies.remove(&root);
                }
                read
            } else {
                ensure!(bytes.len() <= 32 * MIB, "SBS XML 파일이 너무 큽니다.");
                formats::sbs::read_sbs(bytes, "Material.sbs", &|_| None)?
            };
            let warning = (!read.warnings.is_empty()).then(|| {
                format!(
                    "{}개 항목을 불러오지 못해 사본으로 엽니다. 외부 경로는 읽지 않습니다.",
                    read.warnings.len()
                )
            });
            (read.pkg, warning)
        };
        let index = active
            .as_ref()
            .and_then(|path| {
                package
                    .graphs
                    .iter()
                    .position(|g| g.function.is_none() && g.sbs_path() == *path)
            })
            .or_else(|| {
                package
                    .graphs
                    .iter()
                    .position(|g| g.function.is_none() && g.folder.is_empty())
            })
            .or_else(|| package.graphs.iter().position(|g| g.function.is_none()))
            .context("이미지 그래프가 없습니다.")?;
        let selected = selected
            .and_then(|i| package.graphs[index].nodes.get(i))
            .or_else(|| {
                package.graphs[index]
                    .nodes
                    .iter()
                    .find(|n| n.def != "output")
            })
            .map(|n| n.id);
        validate(&package)?;
        if !resolve(&mut package)
            || package.graphs.iter().any(|g| {
                g.nodes.iter().any(|n| {
                    n.def != "graph_instance" && nodes::find(&n.def).is_none()
                        || n.def == "graph_instance" && package.instance_graph(n).is_none()
                })
            })
        {
            warning = Some(
                "연결되지 않은 노드가 있어 사본으로 엽니다. 외부 파일은 자동으로 읽지 않습니다."
                    .into(),
            );
        }
        let model = Self {
            package,
            index,
            selected,
            others: Default::default(),
            annotation: None,
            warning,
        };
        model.validate()?;
        Ok(model)
    }

    /// Install a private copy in the containing document's package registry.
    /// Identities are generated locally and the native writer embeds every
    /// reachable graph and bitmap. Two drops may use the same source names.
    pub(super) fn add_material(&mut self, path: &Path, ext: &str, at: Point) -> Result<NodeId> {
        let source = Self::read(&archive::read(path)?, ext)?;
        ensure!(
            source.warning.is_none(),
            "누락된 그래프나 외부 참조가 있는 재질입니다. 별도 탭에서 여세요."
        );
        let graph = source.graph();
        let (inputs, outputs) = nodes::graph_interface::graph_ports(graph);
        ensure!(!outputs.is_empty(), "가져올 재질에 출력 단자가 없습니다.");
        let mut n = self.package.dependencies.len() + 1;
        let prefix = loop {
            let key = format!("mcraft://FolioImport_{n}/");
            if !self
                .package
                .dependencies
                .keys()
                .any(|key_in_use| key_in_use.starts_with(&key))
            {
                break key;
            }
            n += 1;
        };
        let root = format!("{prefix}material.sbs");
        let instance = GraphInstance {
            label: archive::name(path),
            package: root.clone(),
            graph: graph.sbs_path(),
            inputs,
            outputs,
            defaults: BTreeMap::new(),
        };
        let mut package = source.package;
        let deps = std::mem::take(&mut package.dependencies);
        let names = deps
            .keys()
            .enumerate()
            .map(|(i, key)| (key.clone(), format!("{prefix}part_{i}.sbs")))
            .collect::<BTreeMap<_, _>>();
        formats::project::remap_package_references(&mut package, &names);
        for (key, mut child) in deps {
            formats::project::remap_package_references(Arc::make_mut(&mut child), &names);
            self.package.dependencies.insert(names[&key].clone(), child);
        }
        self.package.dependencies.insert(root, Arc::new(package));
        self.place_instance(instance, at)
    }

    pub(super) fn project_bytes(&self) -> Result<Vec<u8>> {
        let mut archive =
            formats::project::ProjectFiles::build(&self.package, "Material.mcraft", true)?;
        let selected = self
            .graph()
            .nodes
            .iter()
            .position(|n| Some(n.id) == self.selected);
        let view = serde_json::to_vec(&(self.graph().sbs_path(), selected))?;
        archive
            .files
            .insert(ACTIVE.into(), ResourceBytes::new(view));
        let bytes = archive.zip()?;
        ensure!(
            bytes.len() <= archive::LIMIT,
            "재질 프로젝트가 512MB를 초과합니다."
        );
        Ok(bytes)
    }
}
