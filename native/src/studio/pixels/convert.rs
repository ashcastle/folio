//! Runtime-dispatched RGBA to BGRA conversion for GPUI textures.
pub(super) fn convert(src: &[u8], dst: &mut [u8]) {
    assert!(src.len() == dst.len() && src.len().is_multiple_of(4));
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        // SAFETY: dispatch checks the running CPU. Both slices have equal
        // length and the vector loop only visits complete 32-byte chunks.
        return unsafe { avx2(src, dst) };
    } else if std::is_x86_feature_detected!("ssse3") {
        // SAFETY: SSSE3 is detected at runtime, including under emulation.
        return unsafe { ssse3(src, dst) };
    }
    #[cfg(target_arch = "aarch64")]
    if std::arch::is_aarch64_feature_detected!("neon") {
        // SAFETY: the NEON table lookup requires no other CPU features.
        return unsafe { neon(src, dst) };
    }
    scalar(src, dst);
}
pub(super) fn scalar(src: &[u8], dst: &mut [u8]) {
    for (s, d) in src
        .as_chunks::<4>()
        .0
        .iter()
        .zip(dst.as_chunks_mut::<4>().0)
    {
        d.copy_from_slice(&[s[2], s[1], s[0], s[3]]);
    }
}
#[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
const SWAP: [u8; 16] = [2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11, 14, 13, 12, 15];

#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "neon")]
unsafe fn neon(src: &[u8], dst: &mut [u8]) {
    use std::arch::aarch64::*;
    let (input, tail) = src.as_chunks::<16>();
    let (output, rest) = dst.as_chunks_mut::<16>();
    // SAFETY: all loads/stores refer to equally sized, nonoverlapping arrays.
    unsafe {
        let mask = vld1q_u8(SWAP.as_ptr());
        for (s, d) in input.iter().zip(output) {
            vst1q_u8(d.as_mut_ptr(), vqtbl1q_u8(vld1q_u8(s.as_ptr()), mask));
        }
    }
    scalar(tail, rest);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn ssse3(src: &[u8], dst: &mut [u8]) {
    use std::arch::x86_64::*;
    let (input, tail) = src.as_chunks::<16>();
    let (output, rest) = dst.as_chunks_mut::<16>();
    // SAFETY: loadu and storeu accept unaligned 16-byte arrays.
    unsafe {
        let mask = _mm_loadu_si128(SWAP.as_ptr().cast());
        for (s, d) in input.iter().zip(output) {
            _mm_storeu_si128(
                d.as_mut_ptr().cast(),
                _mm_shuffle_epi8(_mm_loadu_si128(s.as_ptr().cast()), mask),
            );
        }
    }
    scalar(tail, rest);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn avx2(src: &[u8], dst: &mut [u8]) {
    use std::arch::x86_64::*;
    let (input, tail) = src.as_chunks::<32>();
    let (output, rest) = dst.as_chunks_mut::<32>();
    // SAFETY: unaligned operations, one complete vector in each iteration.
    unsafe {
        let mask = _mm256_broadcastsi128_si256(_mm_loadu_si128(SWAP.as_ptr().cast()));
        for (s, d) in input.iter().zip(output) {
            _mm256_storeu_si256(
                d.as_mut_ptr().cast(),
                _mm256_shuffle_epi8(_mm256_loadu_si256(s.as_ptr().cast()), mask),
            );
        }
    }
    scalar(tail, rest);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn simd_matches_scalar_with_arbitrary_alignment_and_tails() {
        let bytes: Vec<_> = (0..1200).map(|i| (i * 47) as u8).collect();
        for start in 0..32 {
            for len in 0..=127 {
                let input = &bytes[start..start + 4 * len];
                let mut expect = vec![0; 4 * len];
                let mut out = vec![77; 4 * len + 2];
                scalar(input, &mut expect);
                convert(input, &mut out[1..=4 * len]);
                assert_eq!(&out[1..=4 * len], &expect);
                assert_eq!((out[0], out[4 * len + 1]), (77, 77));
                #[cfg(target_arch = "x86_64")]
                if std::is_x86_feature_detected!("ssse3") {
                    unsafe { ssse3(input, &mut out[1..=4 * len]) };
                    assert_eq!(&out[1..=4 * len], &expect);
                }
            }
        }
    }
}
