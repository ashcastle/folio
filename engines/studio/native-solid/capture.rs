    use std::sync::{Arc, LazyLock, atomic::Ordering};

    let (adapter, device, queue) = (rs.adapter.clone(), rs.device.clone(), rs.queue.clone());
    let lost = solidcraft_viewport_egui::window_device(rs).lost.flag();
    let first = Arc::new(LazyLock::new(move || {
        if lost.load(Ordering::Acquire) {
            return None;
        }
        match solidcraft_viewport_gpu::capture::Capturer::new(&adapter, device, queue) {
            Ok(capturer) => Some(Arc::new(capturer.watching(lost))),
            Err(e) => {
                log::warn!("GPU pictures unavailable, using the CPU rasterizer: {e}");
                None
            }
        }
    }));
    let next = first.clone();
    solidcraft_engine::capture::install(Arc::new(move |scene, cam, w, h| {
        match LazyLock::force(&first) {
            Some(capturer) => picture(capturer, scene, cam, w, h),
            None => Ok(cpu_picture(scene, cam, w, h)),
        }
    }));
    solidcraft_engine::capture::install_sequence(Arc::new(move |scene, w, h| {
        let Some(capturer) = LazyLock::force(&next) else { return Ok(None) };
        if capturer.is_lost() {
            return Ok(None);
        }
        let seq = capturer.begin_sequence(scene, w, h).map_err(|e| e.to_string())?;
        Ok(Some(Box::new(GpuSequence { seq })))
    }));
