//! Try the system Brotli decoder on Linux. The Rust decoder remains available
//! if the target image does not ship the library or its stable v1 interface.
use libloading::Library;
use std::sync::OnceLock;

type Decompress = unsafe extern "C" fn(usize, *const u8, *mut usize, *mut u8) -> i32;
pub(super) struct Decoder {
    _library: Library,
    unpack: Decompress,
}

pub(super) fn system() -> Option<&'static Decoder> {
    static DECODER: OnceLock<Option<Decoder>> = OnceLock::new();
    DECODER.get_or_init(load).as_ref()
}

fn load() -> Option<Decoder> {
    // SAFETY: use the standard Linux SONAME. The pointer has the C signature
    // from brotli/decode.h. Its owning library lives as long as the decoder.
    let library = unsafe { Library::new("libbrotlidec.so.1") }.ok()?;
    let unpack = unsafe {
        *library
            .get::<Decompress>(b"BrotliDecoderDecompress\0")
            .ok()?
    };
    Some(Decoder {
        _library: library,
        unpack,
    })
}

impl Decoder {
    pub(super) fn decode(&self, src: &[u8], dst: &mut [u8]) -> bool {
        let mut len = dst.len();
        // SAFETY: the synchronous one-shot API retains no pointers, uses an
        // independent decoder per call and receives two disjoint, sized slices.
        let status = unsafe { (self.unpack)(src.len(), src.as_ptr(), &mut len, dst.as_mut_ptr()) };
        status == 1 && len == dst.len()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn system_decoder_checks_lengths_and_truncation() {
        let Some(decoder) = super::system() else {
            return;
        };
        let block = [11, 2, 128, 0, 97, 115, 109, 1, 3];
        let mut out = [0; 5];
        assert!(decoder.decode(&block, &mut out));
        assert_eq!(&out, b"\0asm\x01");
        assert!(!decoder.decode(&block[..8], &mut out));
        assert!(!decoder.decode(&block, &mut [0; 4]));
        assert!(!decoder.decode(&block, &mut [0; 6]));
    }
}
