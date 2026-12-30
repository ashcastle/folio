fn compile(device: &wgpu::Device, descriptor: RenderPipelineDescriptor<'_>) -> RenderPipeline {
    device.create_render_pipeline(&descriptor)
}

/// Order-independent transparency probes device capabilities by creating
/// pipelines under error scopes. Keep that probe eager and its fallback intact.
pub(super) fn validated(pipeline: RenderPipeline) -> Pipeline {
    LazyLock::new(Box::new(move || pipeline))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn folio_compiles_only_the_selected_pipeline_and_reuses_it() {
    use super::{GpuTarget, Renderer};
    let (_, device, _queue) = match crate::open_headless(crate::test_env::policy()) {
        Ok(opened) => opened,
        Err(e) if crate::test_env::skip_unless_required(crate::test_env::required(), &e) => return,
        Err(e) => panic!("no renderer: {e}"),
    };
    let target = GpuTarget {
        format: wgpu::TextureFormat::Rgba8Unorm,
        depth: Some(wgpu::TextureFormat::Depth32Float),
        samples: 1,
        tess: false,
        oit: false,
        edges: false,
    };
    let renderer = Renderer::new(&device, target, None);
    assert!(LazyLock::get(&renderer.line).is_none());
    assert!(LazyLock::get(&renderer.tri_whole[0]).is_none());
    let scopes = crate::error_scopes(&device);
    let line = LazyLock::force(&renderer.line);
    let face = LazyLock::force(&renderer.tri_whole[0]);
    assert!(std::ptr::eq(line, LazyLock::force(&renderer.line)));
    assert!(std::ptr::eq(face, LazyLock::force(&renderer.tri_whole[0])));
    assert!(LazyLock::get(&renderer.tri_instanced_flat).is_none());
    assert!(LazyLock::get(&renderer.pbr_palette).is_none());
    assert_eq!(crate::caught(scopes), None);
}
