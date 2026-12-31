//! Shared orthographic and perspective preview for texture painting and procedural materials.
//! The same triangle rasterization supplies the visible UV/normal/tangent at
//! every cursor location, so a brush never paints an occluded triangle.
use super::*;
use image::Rgba;
use rayon::prelude::*;
use std::collections::BTreeMap;
pub(super) use texturecraft_core::Channel;
use texturecraft_geom::{
    Mesh,
    glam::{Mat3, Vec2, Vec3, Vec4, Vec4Swizzles},
};

pub(super) const CHANNELS: [(Channel, &str); 8] = [
    (Channel::BaseColor, "기본 색상"),
    (Channel::Roughness, "거칠기"),
    (Channel::Metallic, "금속성"),
    (Channel::Height, "높이"),
    (Channel::Normal, "노멀"),
    (Channel::AmbientOcclusion, "앰비언트 오클루전"),
    (Channel::Emissive, "발광"),
    (Channel::Opacity, "불투명도"),
];

pub(super) fn title(channel: Channel) -> &'static str {
    CHANNELS
        .iter()
        .find(|(c, _)| *c == channel)
        .map(|(_, s)| *s)
        .unwrap_or_else(|| channel.id())
}

pub(super) type Maps = BTreeMap<Channel, Image>;

pub(super) fn export_maps(path: &Path, maps: &Maps) -> Result<()> {
    let mut zip = archive::Writer::create(path)?;
    for (channel, pixels) in maps {
        zip.put(
            &format!("{}.png", channel.id()),
            &raster::encode(pixels, "png", 94)?,
            false,
        )?;
    }
    zip.finish()
}

pub(super) fn slope(height: &RgbaImage, x: u32, y: u32, strength: f32) -> Vec3 {
    let (w, h) = height.dimensions();
    let dx = (height[((x + w - 1) % w, y)][0] as f32 - height[((x + 1) % w, y)][0] as f32)
        * strength
        / 255.;
    let dy = (height[(x, (y + 1) % h)][0] as f32 - height[(x, (y + h - 1) % h)][0] as f32)
        * strength
        / 255.;
    Vec3::new(dx, dy, 1.).normalize()
}

pub(super) fn normal_map(height: &RgbaImage, strength: f32) -> RgbaImage {
    let (w, h) = height.dimensions();
    let mut result = RgbaImage::new(w, h);
    result
        .as_mut()
        .par_chunks_mut(4 * w as usize)
        .enumerate()
        .for_each(|(j, row)| {
            let y = j as u32;
            for (p, x) in row.as_chunks_mut::<4>().0.iter_mut().zip(0..w) {
                let n = slope(height, x, y, strength) * 127.5 + Vec3::splat(127.5);
                p.copy_from_slice(&[n.x.round() as u8, n.y.round() as u8, n.z.round() as u8, 255]);
            }
        });
    result
}

#[derive(Clone, Copy, Default)]
struct Hit {
    uv: Vec2,
    normal: Vec3,
    tangent: Vec4,
    material: usize,
}

struct Frame {
    edge: usize,
    hits: Vec<Hit>,
    image: Option<(u64, Image)>,
}

impl Frame {
    fn rasterize(mesh: &Mesh, edge: usize, orbit: Vec2, zoom: f32, perspective: bool) -> Self {
        let mut hits = vec![Hit::default(); edge * edge];
        let mut depths = vec![f32::NEG_INFINITY; edge * edge];
        let (lo, hi) = mesh.bounds();
        let center = lo.lerp(hi, 0.5);
        let extent = mesh
            .positions
            .iter()
            .map(|p| p.distance_squared(center))
            .fold(1e-15, f32::max)
            .sqrt();
        let scale = edge as f32 * 0.465 * zoom / extent;
        let inv_distance = if perspective { 1. / (3. * extent) } else { 0. };
        let weight = |z: f32| 1. / (1. - z * inv_distance);
        let rot = Mat3::from_rotation_x(orbit.y) * Mat3::from_rotation_y(orbit.x);
        let points: Vec<_> = mesh
            .positions
            .iter()
            .map(|p| {
                let d = rot * (*p - center);
                let scale = scale * weight(d.z);
                Vec3::new(
                    d.x * scale + edge as f32 * 0.5,
                    -d.y * scale + edge as f32 * 0.5,
                    d.z,
                )
            })
            .collect();
        let mut budget = edge * edge * 100;
        for part in &mesh.submeshes {
            let Some(indices) = mesh
                .indices
                .get(part.start as usize..part.start as usize + part.count as usize)
            else {
                continue;
            };
            for tri in indices.as_chunks::<3>().0 {
                let idx = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
                let [a, b, c] = idx.map(|i| points[i]);
                let first = a.min(b).min(c).floor().max(Vec3::ZERO);
                let last = a.max(b).max(c).ceil().min(Vec3::splat(edge as f32));
                if first.x >= last.x || first.y >= last.y {
                    continue;
                }
                let count = (last.x - first.x) as usize * (last.y - first.y) as usize;
                if count > budget {
                    break;
                }
                budget -= count;
                let d = (b - a).truncate();
                let e = (c - a).truncate();
                let det = d.perp_dot(e);
                if det.abs() < 1e-6 {
                    continue;
                }
                let inv = 1. / det;
                let face = (mesh.positions[idx[1]] - mesh.positions[idx[0]])
                    .cross(mesh.positions[idx[2]] - mesh.positions[idx[0]])
                    .normalize_or_zero();
                let normal = idx.map(|i| rot * mesh.normals.get(i).copied().unwrap_or(face));
                let tangent = idx.map(|i| {
                    let t = mesh
                        .tangents
                        .get(i)
                        .copied()
                        .unwrap_or(Vec4::new(1., 0., 0., 1.));
                    (rot * t.xyz()).extend(t.w)
                });
                let uv = idx.map(|i| mesh.uvs.get(i).copied().unwrap_or_default());
                for y in first.y as usize..last.y as usize {
                    for x in first.x as usize..last.x as usize {
                        let q = Vec2::new(x as f32 + 0.5, y as f32 + 0.5) - a.truncate();
                        let v = q.perp_dot(e) * inv;
                        let w = d.perp_dot(q) * inv;
                        let u = 1. - v - w;
                        if u.min(v).min(w) < -0.00001 {
                            continue;
                        }
                        // Attributes, depth and picking all use the same
                        // perspective-correct barycentric coordinates.
                        let (u, v, w) = if perspective {
                            let (i, j, k) = (u * weight(a.z), v * weight(b.z), w * weight(c.z));
                            let inv = 1. / (i + j + k);
                            (i * inv, j * inv, k * inv)
                        } else {
                            (u, v, w)
                        };
                        let pos = y * edge + x;
                        let z = u * a.z + v * b.z + w * c.z;
                        if z <= depths[pos] {
                            continue;
                        }
                        depths[pos] = z;
                        let mut n =
                            (u * normal[0] + v * normal[1] + w * normal[2]).normalize_or_zero();
                        if n.z < 0. {
                            n = -n;
                        }
                        hits[pos] = Hit {
                            material: part.material,
                            normal: n,
                            tangent: u * tangent[0] + v * tangent[1] + w * tangent[2],
                            uv: u * uv[0] + v * uv[1] + w * uv[2],
                        };
                    }
                }
            }
        }
        Self {
            edge,
            hits,
            image: None,
        }
    }

    fn draw(&mut self, maps: &[(usize, &Maps)], revision: u64, angle: f32, normal_y: f32) -> Image {
        if let Some((key, img)) = &self.image
            && *key == revision
        {
            return img.clone();
        }
        let materials: Vec<_> = maps.iter().map(|(i, m)| (*i, Material::new(m))).collect();
        let blank = Material::default();
        let light = Vec3::new(angle.sin(), 0.76, angle.cos()).normalize();
        let half = (light + Vec3::Z).normalize_or_zero();
        let edge = self.edge;
        let mut image = RgbaImage::new(edge as u32, edge as u32);
        image
            .as_mut()
            .par_chunks_mut(4 * edge)
            .enumerate()
            .for_each(|(y, row)| {
                for (x, p) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let hit = self.hits[y * edge + x];
                    if hit.normal == Vec3::ZERO {
                        continue;
                    }
                    let m = materials
                        .iter()
                        .find(|(i, _)| *i == hit.material)
                        .map(|(_, m)| m)
                        .unwrap_or(&blank);
                    p.copy_from_slice(&m.shade(hit, light, half, normal_y).0);
                }
            });
        let image = Arc::new(image);
        self.image = Some((revision, image.clone()));
        image
    }
}

#[derive(Default)]
struct Material<'a> {
    base: Option<&'a RgbaImage>,
    normal: Option<&'a RgbaImage>,
    rough: Option<&'a RgbaImage>,
    metal: Option<&'a RgbaImage>,
    emissive: Option<&'a RgbaImage>,
    ao: Option<&'a RgbaImage>,
    alpha: Option<&'a RgbaImage>,
}

fn texel(image: &RgbaImage, uv: Vec2) -> [u8; 4] {
    let x = ((uv.x * image.width() as f32) as u32).min(image.width() - 1);
    let y = ((uv.y * image.height() as f32) as u32).min(image.height() - 1);
    image[(x, y)].0
}

impl<'a> Material<'a> {
    fn new(maps: &'a Maps) -> Self {
        let get = |c| maps.get(&c).map(AsRef::as_ref);
        Self {
            base: get(Channel::BaseColor),
            normal: get(Channel::Normal),
            rough: get(Channel::Roughness),
            metal: get(Channel::Metallic),
            emissive: get(Channel::Emissive),
            ao: get(Channel::AmbientOcclusion),
            alpha: get(Channel::Opacity),
        }
    }

    fn shade(&self, h: Hit, l: Vec3, half: Vec3, normal_y: f32) -> Rgba<u8> {
        let uv = h.uv - h.uv.floor();
        let scalar = |map: Option<&RgbaImage>, default: f32| {
            map.map_or(default, |m| texel(m, uv)[0] as f32 / 255.)
        };
        let color = |map: &RgbaImage| {
            let [r, g, b, _] = texel(map, uv);
            Vec3::new(r as f32, g as f32, b as f32) / 255.
        };
        let mut n = h.normal;
        if let Some(normal) = self.normal {
            let v = color(normal) * 2. - Vec3::ONE;
            let tangent = h.tangent.xyz();
            let t = (tangent - n * n.dot(tangent)).normalize_or_zero();
            let b = n.cross(t) * h.tangent.w.signum();
            n = (t * v.x - b * v.y * normal_y + n * v.z).normalize_or_zero();
        }
        let base = self.base.map_or(Vec3::splat(0.75), color);
        let linear = base * base;
        let rough = scalar(self.rough, 0.48).clamp(0.08, 1.);
        let metal = scalar(self.metal, 0.);
        let ao = scalar(self.ao, 1.);
        // GGX distribution, Smith visibility and Schlick Fresnel. Two
        // studio strips reflected by the environment expose roughness.
        let nl = n.dot(l).max(0.);
        let nv = n.z.clamp(0.002, 1.);
        let nh = n.dot(half).max(0.);
        let f0 = Vec3::splat(0.04).lerp(linear, metal);
        let f = f0 + (Vec3::ONE - f0) * (1. - half.z).powi(5);
        let a2 = rough.powi(4);
        let d = a2 / (std::f32::consts::PI * (nh * nh * (a2 - 1.) + 1.).powi(2)).max(0.00001);
        let k = (rough + 1.).powi(2) / 8.;
        let g = |v: f32| v / (v * (1. - k) + k);
        let spec = f * d * g(nv) * g(nl) / (4. * nl * nv).max(0.001);
        let diffuse = linear * (1. - metal) * (Vec3::ONE - f);
        let reflection = 2. * nv * n - Vec3::Z;
        let streak = ((reflection.y - 0.48).abs() / (0.04 + rough * 0.5)).powi(2);
        let fill = ((reflection.x + 0.74).abs() / (0.07 + rough * 0.47)).powi(2);
        let sky = Vec3::new(0.66, 0.79, 1.) * (0.26 + 0.17 * reflection.y)
            + Vec3::ONE * ((1.5 / (1. + streak) + 0.65 / (1. + fill)) * (1. - rough));
        let fresnel = f0 + (Vec3::ONE - f0) * (1. - nv).powi(5);
        let ambient = diffuse * Vec3::new(0.24, 0.26, 0.3) * (1. + n.y * 0.5) + sky * fresnel;
        let mut result = (ambient * ao) + (diffuse + spec * std::f32::consts::PI) * nl * 0.91;
        if let Some(emission) = self.emissive {
            let c = color(emission);
            result += c * c;
        }
        let display = result.max(Vec3::ZERO).min(Vec3::ONE);
        let rgb = display.to_array().map(|c| (c.sqrt() * 255.).round() as u8);
        let a = scalar(self.alpha, 1.) * self.base.map_or(1., |m| texel(m, uv)[3] as f32 / 255.);
        Rgba([rgb[0], rgb[1], rgb[2], (a * 255.).round() as u8])
    }
}

pub(super) struct Viewer {
    frame: Option<Frame>,
    orbit: Vec2,
    zoom: f32,
    angle: f32,
    pub perspective: bool,
    pub rect: Rect,
}

impl Default for Viewer {
    fn default() -> Self {
        Self {
            frame: None,
            orbit: Vec2::new(-0.43, 0.24),
            zoom: 1.,
            angle: -0.68,
            perspective: false,
            rect: [0.; 4],
        }
    }
}

impl Viewer {
    pub fn degrees(&self) -> Point {
        [
            (-self.orbit.x.to_degrees() + 180.).rem_euclid(360.) - 180.,
            self.orbit.y.to_degrees(),
        ]
    }
    pub fn angles(&mut self, yaw: f32, pitch: f32) {
        self.orbit = Vec2::new(-yaw, pitch);
        self.invalidate();
    }
    pub fn camera(&self, mesh: &Mesh, name: String) -> texturecraft_core::Camera {
        let (lo, hi) = mesh.bounds();
        let center = lo.lerp(hi, 0.5);
        let extent = mesh
            .positions
            .iter()
            .map(|p| p.distance_squared(center))
            .fold(1e-15, f32::max)
            .sqrt();
        texturecraft_core::Camera {
            name,
            target: center.to_array(),
            yaw: -self.orbit.x,
            pitch: self.orbit.y,
            distance: 3. * extent,
            fov: 2. * (1. / (3. * 0.93 * self.zoom)).atan().to_degrees(),
            ortho: !self.perspective,
            orientation: None,
        }
    }
    pub fn recall(&mut self, camera: &texturecraft_core::Camera, mesh: &Mesh) {
        let reference = self.camera(mesh, String::new());
        let factor = (camera.fov.to_radians() * 0.5).tan();
        self.zoom = (reference.distance / (camera.distance * 3. * 0.93 * factor)).clamp(0.25, 5.);
        self.perspective = !camera.ortho;
        self.angles(camera.yaw, camera.pitch);
    }
    pub fn invalidate(&mut self) {
        self.frame = None;
    }
    pub fn orbit(&mut self, d: Point) {
        self.orbit.x += d[0] * 0.011;
        self.orbit.y = (self.orbit.y + d[1] * 0.011).clamp(-1.55, 1.55);
        self.invalidate();
    }
    pub fn wheel(&mut self, dy: f32) {
        self.zoom = (self.zoom * (dy * 0.006).clamp(-1., 1.).exp()).clamp(0.25, 5.);
        self.invalidate();
    }
    pub fn relight(&mut self, dx: f32) {
        self.angle += dx * 0.013;
        if let Some(frame) = &mut self.frame {
            frame.image = None;
        }
    }
    pub fn fit(&mut self) {
        *self = Self::default();
    }
    pub fn scene(
        &mut self,
        scene: &mut Scene,
        rect: Rect,
        mesh: &Mesh,
        maps: &[(usize, &Maps)],
        revision: u64,
        normal_y: f32,
    ) {
        self.rect = fit(rect, 1.);
        let edge = (self.rect[2].ceil() as usize).clamp(80, 768);
        if self.frame.as_ref().is_none_or(|f| f.edge != edge) {
            self.frame = Some(Frame::rasterize(
                mesh,
                edge,
                self.orbit,
                self.zoom,
                self.perspective,
            ));
        }
        if let Some(frame) = &mut self.frame {
            scene.image(self.rect, frame.draw(maps, revision, self.angle, normal_y));
        }
    }
    pub fn hit(&self, at: Point) -> Option<(usize, Point)> {
        if !inside(at, self.rect) {
            return None;
        }
        let frame = self.frame.as_ref()?;
        let edge = frame.edge;
        let [x, y] = to_image(at, self.rect, edge as u32, edge as u32);
        let hit = frame
            .hits
            .get((y as usize).min(edge - 1) * edge + (x as usize).min(edge - 1))?;
        (hit.normal != Vec3::ZERO).then_some((hit.material, (hit.uv - hit.uv.floor()).to_array()))
    }
}
