// Appended to the exact pinned CPU lighting code. Each map stores the
// upstream upload bytes in mip order, followed by the diffuse irradiance.
fn bake(light: Light) -> Vec<u8> {
    let (levels, diffuse) = prefilter(studio(light));
    assert_eq!(levels.len(), SPECULAR_LEVELS as usize);
    let mut bytes = Vec::new();
    for (mip, level) in levels.iter().enumerate() {
        assert_eq!(level.width, (SPECULAR_WIDTH >> mip).max(4));
        bytes.extend(half_bytes(&level.rgb));
    }
    assert_eq!(diffuse.width, IRRADIANCE_WIDTH);
    bytes.extend(half_bytes(&diffuse.rgb));
    bytes
}

#[cfg(not(test))]
fn main() -> std::io::Result<()> {
    std::fs::write("folio-studio.bin", bake(Light::Studio))?;
    std::fs::write("folio-classic.bin", bake(Light::Classic))?;
    std::fs::write("folio-dfg.bin", half_bytes(&dfg()))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn folio_baked_lights_match_every_original_upload_byte() {
    for light in [Light::Studio, Light::Classic] {
        assert!(bake(light) == baked(light));
    }
    assert!(half_bytes(&dfg()) == BAKED_DFG);
}
