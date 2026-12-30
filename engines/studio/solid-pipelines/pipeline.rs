//! Compile only the viewport pipelines a drawing actually uses. A blank
//! design needs a few line and blit passes, not every material, highlight,
//! assembly, section, depth and point-cloud shader. Store the original
//! descriptor per renderer. No GPU objects cross device or document lifetimes.
use std::sync::LazyLock;
use wgpu::{PipelineCompilationOptions, RenderPipeline, RenderPipelineDescriptor};

// Match wgpu's own thread-safety guarantees. Native and egui's browser
// builds store their callback resources in a concurrent type map.
pub(crate) trait Build: FnOnce() -> RenderPipeline + wgpu::WasmNotSendSync {}
impl<F: FnOnce() -> RenderPipeline + wgpu::WasmNotSendSync> Build for F {}
pub(crate) type Pipeline = LazyLock<RenderPipeline, Box<dyn Build>>;

struct Stage {
    module: wgpu::ShaderModule,
    entry: Option<String>,
    constants: Vec<(String, f64)>,
    zero_initialize: bool,
}

impl Stage {
    fn new(module: &wgpu::ShaderModule, entry: Option<&str>, options: &PipelineCompilationOptions<'_>) -> Self {
        Self {
            module: module.clone(),
            entry: entry.map(str::to_owned),
            constants: options
                .constants
                .iter()
                .map(|&(key, value)| (key.to_owned(), value))
                .collect(),
            zero_initialize: options.zero_initialize_workgroup_memory,
        }
    }

    fn constants(&self) -> Vec<(&str, f64)> {
        self.constants
            .iter()
            .map(|(key, value)| (key.as_str(), *value))
            .collect()
    }

    fn options<'a>(&self, constants: &'a [(&'a str, f64)]) -> PipelineCompilationOptions<'a> {
        PipelineCompilationOptions {
            constants,
            zero_initialize_workgroup_memory: self.zero_initialize,
        }
    }
}

pub(super) fn defer(device: &wgpu::Device, descriptor: &RenderPipelineDescriptor<'_>) -> Pipeline {
    // Renderer callbacks build temporary names, vertex attributes
    // and specialization constants. Copy the slices before those go away.
    let device = device.clone();
    let label = descriptor.label.map(str::to_owned);
    let layout = descriptor.layout.cloned();
    let cache = descriptor.cache.cloned();
    let primitive = descriptor.primitive;
    let depth_stencil = descriptor.depth_stencil.clone();
    let multisample = descriptor.multisample;
    let multiview_mask = descriptor.multiview_mask;
    let v = &descriptor.vertex;
    let vertex = Stage::new(v.module, v.entry_point, &v.compilation_options);
    let buffers: Vec<_> = v
        .buffers
        .iter()
        .map(|row| {
            row.as_ref()
                .map(|b| (b.array_stride, b.step_mode, b.attributes.to_vec()))
        })
        .collect();
    let fragment = descriptor.fragment.as_ref().map(|f| {
        (
            Stage::new(f.module, f.entry_point, &f.compilation_options),
            f.targets.to_vec(),
        )
    });

    // LazyLock drops the captured recipe as soon as the pipeline is made.
    // The draw path takes &Pipeline until set_pipeline, after checking for
    // actual geometry. Subsequent frames borrow the same native pipeline.
    LazyLock::new(Box::new(move || {
        let layouts: Vec<_> = buffers
            .iter()
            .map(|row| {
                row.as_ref()
                    .map(|(stride, step_mode, attributes)| wgpu::VertexBufferLayout {
                        array_stride: *stride,
                        step_mode: *step_mode,
                        attributes,
                    })
            })
            .collect();
        let vc = vertex.constants();
        let fc = fragment
            .as_ref()
            .map(|(stage, _)| stage.constants())
            .unwrap_or_default();
        compile(
            &device,
            RenderPipelineDescriptor {
                label: label.as_deref(),
                layout: layout.as_ref(),
                vertex: wgpu::VertexState {
                    module: &vertex.module,
                    entry_point: vertex.entry.as_deref(),
                    compilation_options: vertex.options(&vc),
                    buffers: &layouts,
                },
                primitive,
                depth_stencil,
                multisample,
                fragment: fragment.as_ref().map(|(stage, targets)| wgpu::FragmentState {
                    module: &stage.module,
                    entry_point: stage.entry.as_deref(),
                    compilation_options: stage.options(&fc),
                    targets,
                }),
                multiview_mask,
                cache: cache.as_ref(),
            },
        )
    }))
}
