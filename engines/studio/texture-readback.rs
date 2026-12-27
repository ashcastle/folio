// On the web a blocking buffer read always returns None. Submit a copy, let
// the event loop run the GPU callback, then ask again for the packed pixels.
#[cfg(target_arch = "wasm32")]
impl Renderer {
    pub fn officer_copy(&self, device: &wgpu::Device, queue: &wgpu::Queue, id: u64) -> Option<crate::readback::Readback> {
        let texture = &self.views.get(&id)?.resolve;
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {label:Some("officer_view")});
        let read = crate::readback::Readback::new_level(device, &mut encoder, texture, 0)?;
        queue.submit([encoder.finish()]);
        read.map();
        Some(read)
    }
}
