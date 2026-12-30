//! Bounded previews shared by loading and saving. A partial evaluation is
//! deliberately drawn in a neutral colour and never becomes a saved thumbnail.
use crate::{Session, doc::ModelState, thumbnail};
use solidcraft_viewport::{Camera, Rgb, Scene, SceneMesh};

const MAX_TRIANGLES: usize = 2_500_000;
const MAX_VERTICES: usize = 3_000_000;

// Limit projected work as well as triangle count. A pile of overlapping
// full-screen triangles should never hold up the editable model.
fn fits(scene: &Scene, camera: &Camera, stopped: impl Fn() -> bool) -> bool {
    let [w, h] = thumbnail::SIZE.map(|v| v as f64);
    let view = camera.view_proj(w / h, scene.radius.max(1.));
    let mut pixels = 0.;
    for part in &scene.meshes {
        if stopped() {
            return false;
        }
        let points: Vec<_> = part
            .mesh
            .positions
            .iter()
            .map(|&point| {
                let [x, y, _, z] = view.apply(point);
                if z > 1e-9 {
                    [x * (0.5 * w / z), y * (0.5 * h / z)]
                } else {
                    [f64::NAN; 2]
                }
            })
            .collect();
        for face in &part.mesh.triangles {
            let mut lo = [f64::INFINITY; 2];
            let mut hi = [f64::NEG_INFINITY; 2];
            for &index in face {
                let Some(p) = points.get(index as usize) else {
                    return false;
                };
                for axis in 0..2 {
                    if !p[axis].is_finite() {
                        return false;
                    }
                    lo[axis] = lo[axis].min(p[axis]);
                    hi[axis] = hi[axis].max(p[axis]);
                }
            }
            pixels += (1. + hi[0] - lo[0]) * (1. + hi[1] - lo[1]);
            if !pixels.is_finite() || pixels > 20_000_000. {
                return false;
            }
        }
    }
    true
}

fn render(
    world: &ModelState,
    saved: Option<&Session>,
    stopped: impl Fn() -> bool,
) -> Option<thumbnail::Picture> {
    if world.bodies.is_empty() || world.bodies.len() > 8192 {
        return None;
    }
    let mut parts = Vec::with_capacity(world.bodies.len());
    let mut triangles = 0usize;
    let mut vertices = 0usize;
    for body in &world.bodies {
        if stopped() {
            return None;
        }
        let mesh = if let Some(s) = saved {
            if !s.body_visible(&body.name) || s.display_opacity(&body.name) <= 0. {
                continue;
            }
            // Saving must never trigger extra tessellation for this picture.
            body.cached_mesh()?
        } else {
            body.mesh()
        };
        triangles = triangles.checked_add(mesh.triangles.len())?;
        vertices = vertices.checked_add(mesh.positions.len())?;
        if triangles > MAX_TRIANGLES || vertices > MAX_VERTICES {
            return None;
        }
        let mut part = SceneMesh::solid(mesh, Rgb(167, 192, 218));
        if let Some(s) = saved {
            let to_byte = |v: f32| (v.clamp(0., 1.) * 255.).round() as u8;
            if let Some([r, g, b]) = s.doc.body_color(body) {
                part.color = Rgb(to_byte(r), to_byte(g), to_byte(b));
            }
            part.face_colors = s
                .doc
                .face_colors(body)
                .into_iter()
                .map(|(face, look)| {
                    (
                        face as u32,
                        Rgb(look.color[0], look.color[1], look.color[2]),
                        None,
                    )
                })
                .collect();
            part.opacity = s.doc.model_body_opacity(body) as f32;
            part.shown = s.display_opacity(&body.name) as f32;
            part.closed = body.is_closed();
        }
        parts.push(part);
    }
    thumbnail::render_meshes(parts, |scene, camera| fits(scene, camera, stopped))
}

pub fn partial(world: &ModelState, stopped: impl Fn() -> bool) -> Option<Vec<u8>> {
    render(world, None, stopped).map(|p| p.rgba)
}

/// Fall back only when the regular thumbnail was unavailable. Use the same
/// PNG encoder and document-bound thumbnail entry as every other design.
pub(crate) fn saved(s: &Session) -> Option<Vec<u8>> {
    if !s.pending_moves.is_empty() || !s.drag_moves().is_empty() {
        return None;
    }
    let world = s.cached_world_state()?;
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let image = render(&world, Some(s), || false)?;
        thumbnail::encode(&image)
    }))
    .ok()
    .flatten()
}
