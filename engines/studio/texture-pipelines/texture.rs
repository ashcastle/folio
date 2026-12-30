fn compile(device: &wgpu::Device, descriptor: RenderPipelineDescriptor<'_>) -> RenderPipeline {
    use crate::cached_pipelines::CachedPipelines as _;
    device.cached_render_pipeline(descriptor)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn folio_texture_reuses_a_pipeline_and_keeps_unused_effects_cold() {
    let Some(gpu) = crate::headless::Headless::for_required_tests() else {
        return;
    };
    let renderer = &gpu.renderer;
    let surface = &renderer.uv_pipelines[0].surface;
    assert!(LazyLock::get(surface).is_none());
    let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
    assert!(std::ptr::eq(LazyLock::force(surface), LazyLock::force(surface)));
    assert!(LazyLock::get(&renderer.dof_gather_pipeline).is_none());
    assert!(LazyLock::get(&renderer.bloom_pipelines[0]).is_none());
    LazyLock::force(&renderer.dof_gather_pipeline);
    assert!(pollster::block_on(scope.pop()).is_none());
}
