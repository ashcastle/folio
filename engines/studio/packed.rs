//! Shared by the native app and the headless CLI. The caller checks the
//! packaged file's SHA-256 before allocating or decoding the editor module.
const MAX_BYTES: usize = 320 * 1024 * 1024;
const MAX_BLOCK: usize = 4 * 1024 * 1024;
pub(super) const BAD: &str = "편집기 파일이 손상되었습니다. Folio 설치 파일을 확인하세요.";

fn number(data: &[u8], offset: usize) -> Result<usize, &'static str> {
    let raw = data.get(offset..offset + 4).ok_or(BAD)?;
    Ok(u32::from_le_bytes(raw.try_into().map_err(|_| BAD)?) as usize)
}

pub fn size(data: &[u8]) -> Result<usize, &'static str> {
    if !data.starts_with(b"OFB1") {
        return Err(BAD);
    }
    let n = number(data, 4)?;
    if !(8..=MAX_BYTES).contains(&n) {
        return Err(BAD);
    }
    Ok(n)
}

pub(super) fn portable(compressed: &[u8], out: &mut [u8]) -> bool {
    // OFB1 already provides the exact source and destination slices. Calling
    // the slice decoder also keeps the hot loop in the optimized Brotli crate
    // when the rest of the desktop editor is built with debug assertions.
    let result = brotli_decompressor::brotli_decode(compressed, out);
    matches!(
        result.result,
        brotli_decompressor::BrotliResult::ResultSuccess
    ) && result.decoded_size == out.len()
}

#[cfg(target_os = "macos")]
mod apple {
    use std::ffi::{c_char, c_void};
    use std::sync::OnceLock;

    #[link(name = "compression")]
    unsafe extern "C" {
        fn compression_decode_buffer(
            out: *mut u8,
            capacity: usize,
            input: *const u8,
            length: usize,
            scratch: *mut c_void,
            algorithm: u32,
        ) -> usize;
        fn sysctlbyname(
            name: *const c_char,
            old: *mut c_void,
            len: *mut usize,
            new: *mut c_void,
            new_len: usize,
        ) -> i32;
    }

    fn supported() -> bool {
        static AVAILABLE: OnceLock<bool> = OnceLock::new();
        *AVAILABLE.get_or_init(|| {
            // compression.h introduces COMPRESSION_BROTLI in macOS 12.
            let mut buf = [0_u8; 64];
            let mut len = buf.len();
            // SAFETY: sysctl only writes the supplied buffer and its length.
            let rc = unsafe {
                sysctlbyname(
                    c"kern.osproductversion".as_ptr(),
                    buf.as_mut_ptr().cast(),
                    &mut len,
                    std::ptr::null_mut(),
                    0,
                )
            };
            rc == 0
                && buf
                    .split(|b| *b == b'.' || *b == 0)
                    .next()
                    .and_then(|s| std::str::from_utf8(s).ok()?.parse::<u32>().ok())
                    .is_some_and(|major| major >= 12)
        })
    }

    pub fn decode(compressed: &[u8], out: &mut [u8]) -> bool {
        if !supported() {
            return super::portable(compressed, out);
        }
        // SAFETY: Both buffers remain live for the synchronous, bounded call.
        // Every parallel task exclusively borrows its part of the output.
        let written = unsafe {
            compression_decode_buffer(
                out.as_mut_ptr(),
                out.len(),
                compressed.as_ptr(),
                compressed.len(),
                std::ptr::null_mut(),
                0xB02,
            )
        };
        written == out.len()
    }
}

pub fn decode_into(data: &[u8], output: &mut [u8]) -> Result<(), &'static str> {
    decode_with(data, output, decode_block)
}

#[cfg(target_os = "macos")]
pub(super) use apple::decode as decode_block;
#[cfg(not(target_os = "macos"))]
pub(super) use portable as decode_block;

// Validate all block boundaries before starting workers or writing a response.
pub(super) fn blocks(
    data: &[u8],
    output_size: usize,
) -> Result<(usize, Vec<std::ops::Range<usize>>), &'static str> {
    let n = size(data)?;
    let count = number(data, 8)?;
    let step = number(data, 12)?;
    if n != output_size
        || !(1..=80).contains(&count)
        || !(1..=MAX_BLOCK).contains(&step)
        || n.div_ceil(step) != count
    {
        return Err(BAD);
    }
    let mut tasks = Vec::with_capacity(count);
    let mut at = 16 + count * 4;
    for i in 0..count {
        let len = number(data, 16 + 4 * i)?;
        if len == 0 {
            return Err(BAD);
        }
        let end = at.checked_add(len).ok_or(BAD)?;
        if end > data.len() {
            return Err(BAD);
        }
        tasks.push(at..end);
        at = end;
    }
    if at != data.len() {
        return Err(BAD);
    }
    Ok((step, tasks))
}

pub(super) fn decode_with(
    data: &[u8],
    output: &mut [u8],
    decoder: impl Fn(&[u8], &mut [u8]) -> bool + Sync,
) -> Result<(), &'static str> {
    let (step, spans) = blocks(data, output.len())?;
    let count = spans.len();
    let mut tasks = spans
        .into_iter()
        .map(|range| &data[range])
        .zip(output.chunks_mut(step))
        .collect::<Vec<_>>();
    // Assign the largest independent blocks first. Static runs can leave
    // cores idle when the pack mixes dense geometry and easily decoded text.
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8)
        .min(count);
    if workers == 1 {
        if !tasks.into_iter().all(|(src, dest)| decoder(src, dest)) {
            return Err(BAD);
        }
    } else {
        if count > workers {
            tasks.sort_unstable_by_key(|(src, _)| src.len());
        }
        let queue = std::sync::Mutex::new(tasks);
        let run = || loop {
            let Some((src, dest)) = queue.lock().map_err(|_| BAD)?.pop() else {
                return Ok(());
            };
            if !decoder(src, dest) {
                return Err(BAD);
            }
        };
        // The caller already runs on a blocking thread. It drains the remaining
        // queue if the OS is temporarily unable to create another worker.
        std::thread::scope(|scope| {
            let mut jobs = Vec::with_capacity(workers - 1);
            for _ in 1..workers {
                match std::thread::Builder::new().spawn_scoped(scope, run) {
                    Ok(worker) => jobs.push(worker),
                    Err(_) => break,
                }
            }
            let mut result = run();
            for worker in jobs {
                if !matches!(worker.join(), Ok(Ok(()))) {
                    result = Err(BAD);
                }
            }
            result
        })?;
    }
    if !output.starts_with(b"\0asm\x01\0\0\0") {
        return Err(BAD);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Vec<u8> {
        let mut bytes = b"OFB1".to_vec();
        for n in [8_u32, 2, 5, 9, 7] {
            bytes.extend_from_slice(&n.to_le_bytes());
        }
        bytes.extend_from_slice(&[11, 2, 128, 0, 97, 115, 109, 1, 3, 11, 1, 128, 0, 0, 0, 3]);
        bytes
    }
    #[test]
    fn restores_parallel_and_portable() {
        let data = sample();
        let mut out = [0u8; 8];
        decode_into(&data, &mut out).unwrap();
        assert_eq!(&out, b"\0asm\x01\0\0\0");
        out.fill(0);
        decode_with(&data, &mut out, portable).unwrap();
        assert_eq!(&out, b"\0asm\x01\0\0\0");
    }
    #[test]
    fn portable_requires_both_a_complete_stream_and_the_exact_output_length() {
        let data = sample();
        let first = &data[24..33];
        assert!(portable(first, &mut [0; 5]));
        assert!(!portable(first, &mut [0; 4]));
        assert!(!portable(first, &mut [0; 6]));
        assert!(!portable(&first[..first.len() - 1], &mut [0; 5]));
    }
    #[test]
    fn work_order_preserves_block_offsets_and_propagates_errors() {
        // Use deliberately uneven inputs and a short final output block.
        // A passthrough decoder makes dropped, reordered or duplicated bytes visible.
        let mut expected = b"\0asm\x01\0\0\0".to_vec();
        expected.extend(8..173);
        for step in [5, 16, 173] {
            let blocks: Vec<_> = expected.chunks(step).collect();
            let mut data = b"OFB1".to_vec();
            for value in [expected.len(), blocks.len(), step] {
                data.extend_from_slice(&(value as u32).to_le_bytes());
            }
            for (i, block) in blocks.iter().enumerate() {
                data.extend_from_slice(&((block.len() + i % 7) as u32).to_le_bytes());
            }
            for (i, block) in blocks.iter().enumerate() {
                data.extend_from_slice(block);
                data.extend(std::iter::repeat_n(0, i % 7));
            }
            let mut out = vec![0; expected.len()];
            decode_with(&data, &mut out, |input, output| {
                output.copy_from_slice(&input[..output.len()]);
                true
            })
            .unwrap();
            assert_eq!(out, expected);
            assert_eq!(
                decode_with(&data, &mut out, |input, _| !input.contains(&84)),
                Err(BAD)
            );
        }
    }
    #[test]
    fn rejects_invalid_sizes_and_incomplete_streams() {
        let mut out = [0u8; 8];
        let data = sample();
        for n in 0..data.len() {
            assert!(decode_into(&data[..n], &mut out).is_err());
        }
        for offset in [0, 4, 8, 12, 16, 20] {
            let mut invalid = sample();
            invalid[offset..offset + 4].fill(255);
            assert!(decode_into(&invalid, &mut out).is_err());
            invalid[offset..offset + 4].fill(0);
            assert!(decode_into(&invalid, &mut out).is_err());
        }
        let mut trailing = data;
        trailing.push(0);
        assert!(decode_into(&trailing, &mut out).is_err());
        let mut changed = sample();
        changed[27] = 1;
        assert!(decode_into(&changed, &mut out).is_err());
    }
}
