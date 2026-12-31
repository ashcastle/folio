//! Optional, per-user GPUI drawing buffers. Kernel objects, measurements,
//! previews of changed bodies, saved designs and exports always use the
//! evaluated model. The normal worker protocol and renderer limits apply.

use serde_json::Value;
use solidcraft_engine::{Session, doc::ModelBody, io::ImportCache};
use std::{
    any::Any,
    collections::HashMap,
    ops::Range,
    sync::{Arc, Weak},
};

pub(super) struct Entry {
    cache: ImportCache,
    key: String,
}

struct Segment {
    // A weak handle prevents address reuse without retaining the mesh.
    _identity: Weak<dyn Any + Send + Sync>,
    range: Range<usize>,
    counts: [usize; 3],
}

#[derive(Default)]
pub(super) struct Display {
    bytes: Vec<u8>,
    segments: HashMap<usize, Segment>,
}

impl Display {
    pub(super) fn get(&self, body: &ModelBody) -> Option<(&[u8], [usize; 3])> {
        if self.segments.is_empty() {
            return None;
        }
        // Inserting a body can shift every other index. A transformed or
        // edited body has a new display cell and must be drawn afresh.
        let key = Arc::as_ptr(&body.display_identity()) as *const () as usize;
        let item = self.segments.get(&key)?;
        Some((self.bytes.get(item.range.clone())?, item.counts))
    }
}

fn word(bytes: &[u8], at: &mut usize) -> Option<usize> {
    let end = at.checked_add(4)?;
    let raw = bytes.get(*at..end)?;
    *at = end;
    Some(u32::from_le_bytes(raw.try_into().ok()?) as usize)
}

impl Entry {
    pub(super) fn new(s: &Session, name: &str) -> Option<Self> {
        if std::env::var_os("SOLIDCRAFT_NO_MODEL_CACHE").is_some()
            || s.path.as_deref() != Some(name)
        {
            return None;
        }
        let directory =
            std::env::var_os("SOLIDCRAFT_IMPORT_CACHE_DIR").filter(|p| !p.is_empty())?;
        let state = s.world_state().ok()?;
        if !(128..=100_000).contains(&state.bodies.len()) {
            return None;
        }
        let disk = s.disk.as_ref()?;
        if !disk.same_opened_file(name) {
            return None;
        }
        let order: Vec<_> = state
            .bodies
            .iter()
            .map(|b| {
                let visible = s.body_visible(&b.name) && s.display_opacity(&b.name) > 0.0;
                (
                    &b.name,
                    b.feature,
                    visible,
                    b.body.is_mesh(),
                    b.display_tol().to_bits(),
                )
            })
            .collect();
        let key = ImportCache::display_key(name, disk, &serde_json::to_vec(&order).ok()?)?;
        let cache = ImportCache::new(directory.into()).within("opened-designs");
        Some(Self { cache, key })
    }

    pub(super) fn load(&self, s: &Session) -> Option<Display> {
        // Rebuilding even one feature always regenerates the drawing.
        if s.model.recomputed != 0 {
            return None;
        }
        let bytes = self.cache.read_display(&self.key)?;
        let state = s.world_state().ok()?;
        // Three counts per body, then the worker's ordinary vertex,
        // facet and outline records. Skip the whole cache on a bad span.
        let mut table = 0;
        let mut at = state.bodies.len().checked_mul(12)?;
        let mut segments = HashMap::with_capacity(state.bodies.len());
        for body in &state.bodies {
            let start = at;
            let vertices = word(&bytes, &mut table)?;
            let triangles = word(&bytes, &mut table)?;
            let edges = word(&bytes, &mut table)?;
            at = at
                .checked_add(vertices.checked_mul(36)?)?
                .checked_add(triangles.checked_mul(16)?)?;
            if at > bytes.len() || edges > (bytes.len() - at) / 8 {
                return None;
            }
            for _ in 0..edges {
                word(&bytes, &mut at)?;
                let count = word(&bytes, &mut at)?;
                if count < 2 {
                    return None;
                }
                at = at.checked_add(count.checked_mul(24)?)?;
            }
            if start != at {
                let identity = Arc::downgrade(&body.display_identity());
                let key = identity.as_ptr() as *const () as usize;
                segments.insert(
                    key,
                    Segment {
                        _identity: identity,
                        range: start..at,
                        counts: [vertices, triangles, edges],
                    },
                );
            }
        }
        (at == bytes.len()).then_some(Display { bytes, segments })
    }

    pub(super) fn save(&self, bodies: &[Value], payload: &[u8]) -> Option<()> {
        let len = bodies.len() * 12 + payload.len();
        if !(1 << 20..=ImportCache::DISPLAY_LIMIT).contains(&len) {
            return None;
        }
        // Reserve space for the key and checksum appended by the writer.
        let mut bytes = Vec::new();
        bytes.try_reserve_exact(len + 96).ok()?;
        for body in bodies {
            for name in ["vertices", "triangles", "edges"] {
                bytes.extend(u32::try_from(body[name].as_u64()?).ok()?.to_le_bytes());
            }
        }
        bytes.extend_from_slice(payload);
        self.cache.write_display(self.key.clone(), bytes);
        Some(())
    }
}
