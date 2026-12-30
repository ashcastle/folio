//! Verified, bounded pack access shared by the desktop hosts.
use std::sync::OnceLock;
#[cfg(folio_linux_decoder)]
#[path = "linux_decoder.rs"]
mod linux;
#[path = "packed.rs"]
mod packed;
#[cfg(not(folio_tauri))]
#[path = "stream.rs"]
mod stream;

pub(crate) fn metadata() -> &'static serde_json::Value {
    static METADATA: OnceLock<serde_json::Value> = OnceLock::new();
    METADATA.get_or_init(|| {
        #[cfg(studio_beta_one)]
        let manifest = include_str!("compatibility/beta-1.json");
        #[cfg(not(studio_beta_one))]
        let manifest = include_str!("../../vendor/studio.json");
        serde_json::from_str(manifest).expect("verified editor manifest")
    })
}

// Ring checks CPUID for SHA-NI, AVX or SSSE3 on x64, and asks Windows for
// ARMv8 crypto support on ARM64. No target-wide CPU flags are required.
#[cfg(all(not(folio_tauri), any(target_arch = "x86_64", windows)))]
pub(crate) fn digest_bytes(bytes: &[u8]) -> [u8; 32] {
    ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .try_into()
        .expect("SHA-256 output size")
}

#[cfg(any(folio_tauri, not(any(target_arch = "x86_64", windows))))]
pub(crate) fn digest_bytes(bytes: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).into()
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    hex_digest(digest_bytes(bytes))
}

pub(crate) fn hex_digest(bytes: [u8; 32]) -> String {
    use std::fmt::Write;
    let mut text = String::with_capacity(64);
    for byte in bytes {
        write!(&mut text, "{byte:02x}").expect("writing to a string");
    }
    text
}

// Keep the checked bytes with their own trusted output size. A cache
// validator can discard this value without allocating the expanded module.
pub(crate) struct VerifiedPack {
    bytes: Vec<u8>,
    size: usize,
}

pub(crate) fn verified_pack(
    path: &std::path::Path,
    id: &str,
    file: &str,
) -> Result<VerifiedPack, String> {
    use std::io::Read;
    let invalid = "편집기와 앱 버전이 일치하지 않습니다. Folio 설치 파일을 확인하세요.";
    const LIMIT: u64 = 96 * 1024 * 1024;
    let unreadable = "편집기를 읽지 못했습니다. Folio 설치 파일을 확인하세요.";
    let source = std::fs::File::open(path).map_err(|_| unreadable)?;
    let attrs = source.metadata().map_err(|_| unreadable)?;
    let len = attrs.len();
    if !attrs.is_file() || !(20..=LIMIT).contains(&len) {
        return Err(invalid.into());
    }
    // Reserve once and allow one extra byte to catch changes during the read.
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(len as usize + 1)
        .map_err(|_| unreadable)?;
    source
        .take(len + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unreadable)?;
    let expected = &metadata()["files"][format!("vendor/studio/{file}")];
    if bytes.len() != len as usize || expected.as_str() != Some(&digest(&bytes)) {
        return Err(invalid.into());
    }
    let n = packed::size(&bytes)?;
    if metadata()["adapted"][id]["bytes"].as_u64() != Some(n as u64) {
        return Err(invalid.into());
    }
    Ok(VerifiedPack { bytes, size: n })
}

impl VerifiedPack {
    pub(crate) fn unpack(self) -> Result<Vec<u8>, String> {
        let mut raw = vec![0; self.size];
        #[cfg(folio_linux_decoder)]
        if let Some(decoder) = linux::system() {
            packed::decode_with(&self.bytes, &mut raw, |src, dst| decoder.decode(src, dst))?;
            return Ok(raw);
        }
        packed::decode_into(&self.bytes, &mut raw)?;
        Ok(raw)
    }
}

#[cfg(folio_tauri)]
pub(crate) fn read_pack(path: &std::path::Path, id: &str, file: &str) -> Result<Vec<u8>, String> {
    verified_pack(path, id, file)?.unpack()
}

pub(crate) fn pack(id: &str) -> Result<&'static str, String> {
    match id {
        "solid" => Ok("solid.ofw"),
        "photo" => Ok("photo.ofw"),
        "cad" => Ok("cad.ofw"),
        "film" => Ok("film.ofw"),
        "texture" => Ok("texture.ofw"),
        "effect" => Ok("effect.ofw"),
        "sound" => Ok("sound.ofw"),
        "light" => Ok("light.ofw"),
        "vector" => Ok("vector.ofw"),
        "fig" => Ok("fig.ofw"),
        "design" => Ok("design.ofw"),
        "ani" => Ok("ani.ofw"),
        "material" => Ok("material.ofw"),
        "word" => Ok("word.ofw"),
        "grid" => Ok("grid.ofw"),
        "deck" => Ok("deck.ofw"),
        "pdf" => Ok("pdf.ofw"),
        _ => Err("등록되지 않은 편집기입니다.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn installed_pack_digest_matches_reference_at_block_boundaries() {
        use sha2::{Digest, Sha256};
        let data: Vec<u8> = (0..4098).map(|i| (i % 251) as u8).collect();
        for size in [
            0, 1, 55, 56, 63, 64, 65, 127, 128, 255, 256, 4095, 4096, 4097,
        ] {
            let bytes = &data[1..1 + size];
            let expected: [u8; 32] = Sha256::digest(bytes).into();
            assert_eq!(digest_bytes(bytes), expected, "{size}");
        }
        assert_eq!(
            digest(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn only_pinned_modules_can_be_opened() {
        assert!(pack("../file").is_err());
        assert!(pack("solid").is_ok());
        for name in metadata()["adapted"].as_object().unwrap().keys() {
            assert_eq!(pack(name).unwrap(), format!("{name}.ofw"));
        }
    }
    #[test]
    fn corrupt_packs_are_rejected_before_decoding() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("solid.ofw");
        std::fs::write(&path, [0; 64]).unwrap();
        let result = verified_pack(&path, "solid", "solid.ofw");
        assert!(result.is_err());
    }
}
