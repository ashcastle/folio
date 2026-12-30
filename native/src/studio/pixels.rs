//! GPUI's atlas accepts BGRA. Convert each new raster once on its producer
//! thread, keeping both the render image and its atlas identity across frames.
use super::api::{Mark, Scene};
use gpui::RenderImage;
use image::{Frame, RgbaImage};
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};

type Raster = (Weak<RgbaImage>, Arc<RenderImage>);
#[derive(Default)]
pub struct Cache(HashMap<usize, Raster>);

impl Cache {
    pub fn prepare(&mut self, scene: &Scene) -> Vec<Arc<RenderImage>> {
        let mut next = HashMap::new();
        let mut images = vec![];
        for mark in &scene.marks {
            let Mark::Image(_, rgba) = mark else {
                continue;
            };
            let key = Arc::as_ptr(rgba) as usize;
            let (_, image) = next.entry(key).or_insert_with(|| {
                self.0
                    .remove(&key)
                    .filter(|(source, _)| source.ptr_eq(&Arc::downgrade(rgba)))
                    .unwrap_or_else(|| {
                        let mut bgra = RgbaImage::new(rgba.width(), rgba.height());
                        convert(rgba.as_raw(), bgra.as_mut());
                        let frame = Frame::new(bgra);
                        (Arc::downgrade(rgba), Arc::new(RenderImage::new([frame])))
                    })
            });
            images.push(image.clone());
        }
        self.0 = next;
        images
    }
}

mod convert;
use convert::convert;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn atlas_identity_survives_selection_changes() {
        let mut scene = Scene::new(0);
        let plane = Arc::new(RgbaImage::new(23, 31));
        scene.image([0., 0., 100., 100.], plane.clone());
        let mut cache = Cache::default();
        let first = cache.prepare(&scene);
        scene.image([1., 1., 2., 2.], plane);
        let second = cache.prepare(&scene);
        assert!(Arc::ptr_eq(&first[0], &second[0]) && Arc::ptr_eq(&second[0], &second[1]));
        cache.prepare(&Scene::new(0));
        assert!(cache.0.is_empty());
    }
}
