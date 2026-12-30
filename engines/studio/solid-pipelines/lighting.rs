// Both of the original looks are available immediately. Keep the host hint.
pub fn expect_classic(_classic: bool) {}

fn baked(light: Light) -> &'static [u8] {
    match light {
        Light::Studio => include_bytes!("folio-studio.bin"),
        Light::Classic => include_bytes!("folio-classic.bin"),
    }
}

const BAKED_DFG: &[u8; DFG_SIZE * DFG_SIZE * 8] = include_bytes!("folio-dfg.bin");

impl Environment {
    /// Upload only the active light. The BRDF is independent of the look.
    pub fn upload(&self, queue: &wgpu::Queue, light: Light) {
        let before = self.lit.swap(light as u8, std::sync::atomic::Ordering::Relaxed);
        if before == light as u8 {
            return;
        }
        let write = |texture: &wgpu::Texture, mip_level, width: usize, height: usize, data: &[u8]| {
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture,
                    mip_level,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(8 * width as u32),
                    rows_per_image: Some(height as u32),
                },
                wgpu::Extent3d {
                    width: width as u32,
                    height: height as u32,
                    depth_or_array_layers: 1,
                },
            );
        };
        let mut maps = baked(light);
        for mip in 0..SPECULAR_LEVELS {
            let width = (SPECULAR_WIDTH >> mip).max(4);
            let (level, rest) = maps.split_at(width * (width / 2) * 8);
            write(&self.specular_t, mip, width, width / 2, level);
            maps = rest;
        }
        write(&self.diffuse_t, 0, IRRADIANCE_WIDTH, IRRADIANCE_WIDTH / 2, maps);
        if before == 0 {
            write(&self.dfg_t, 0, DFG_SIZE, DFG_SIZE, BAKED_DFG);
        }
    }
}
