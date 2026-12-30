//! Measure the CPU stage independently of WebKit and GPU setup.
//! Run with cargo run --release --example studio_load -- [--stream] [--once] solid [pack-directory].
#[path = "../../engines/studio/reader.rs"]
mod reader;
use std::{hint::black_box, path::PathBuf, time::Instant};

fn sha_extensions() -> &'static str {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("sha") && std::is_x86_feature_detected!("ssse3") {
        return "SHA + SSSE3";
    } else if std::is_x86_feature_detected!("ssse3") {
        return if std::is_x86_feature_detected!("avx") {
            "SSSE3 + AVX, no SHA"
        } else {
            "SSSE3, no SHA"
        };
    }
    #[cfg(target_arch = "aarch64")]
    if std::arch::is_aarch64_feature_detected!("sha2") {
        return "ARMv8 SHA2";
    }
    "none detected"
}

fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    let stream = args.next_if(|arg| arg == "--stream").is_some();
    let once = args.next_if(|arg| arg == "--once").is_some();
    let id = args.next().unwrap_or_else(|| "solid".into());
    let id = id.to_str().expect("studio id");
    let file = reader::pack(id).expect("studio id");
    let path = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../vendor/studio"))
        .join(file);
    // Measure the first request before reading the pack for the digest loop.
    let start = Instant::now();
    let pack = reader::verified_pack(&path, id, file).unwrap();
    let packed_size = std::fs::metadata(&path).unwrap().len();
    let platform = format!("{}-{}", std::env::consts::ARCH, std::env::consts::OS);
    let features = sha_extensions();
    let digest = if stream {
        use sha2::{Digest, Sha256};
        let (len, mut body) = pack.into_reader().unwrap();
        let first = start.elapsed();
        // Compute an independent output digest without retaining the module.
        let mut hash = Sha256::new();
        let mut scratch = vec![0; 256 * 1024];
        let mut count = 0;
        loop {
            let n = body.read(&mut scratch).unwrap();
            if n == 0 {
                break;
            }
            hash.update(&scratch[..n]);
            count += n;
        }
        assert_eq!(count, len);
        println!(
            "{id} {platform} validated {packed_size} packed bytes -> {len} WASM bytes, first block {first:?}, stream including output digest {:?}, CPU extensions: {features}",
            start.elapsed()
        );
        reader::hex_digest(hash.finalize().into())
    } else {
        let raw = pack.unpack().unwrap();
        println!(
            "{id} {platform} validated {packed_size} packed bytes -> {} WASM bytes, first read + verify + decode {:?}, CPU extensions: {features}",
            raw.len(),
            start.elapsed()
        );
        reader::digest(&raw)
    };
    assert_eq!(digest, reader::metadata()["adapted"][id]["wasm"]);
    if once {
        println!("Verified WASM SHA-256 {digest}");
        return;
    }
    let bytes = std::fs::read(&path).unwrap();
    let (mut reads, mut hashes, mut decodes, mut totals) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for _ in 0..9 {
        let start = Instant::now();
        black_box(std::fs::read(&path).unwrap());
        reads.push(start.elapsed());
        let start = Instant::now();
        black_box(reader::digest_bytes(black_box(&bytes)));
        hashes.push(start.elapsed());
        let start = Instant::now();
        let pack = reader::verified_pack(&path, id, file).unwrap();
        let decode_start = Instant::now();
        if stream {
            let (len, mut body) = pack.into_reader().unwrap();
            let written = std::io::copy(&mut body, &mut std::io::sink()).unwrap();
            assert_eq!(written, len as u64);
        } else {
            black_box(pack.unpack().unwrap());
        }
        let end = Instant::now();
        decodes.push(end - decode_start);
        totals.push(end - start);
    }
    for samples in [&mut reads, &mut hashes, &mut decodes, &mut totals] {
        samples.sort_unstable();
    }
    println!(
        "{id} {} median of 9, cached read {:?}, digest {:?}, decode {:?}, read + verify + decode {:?}",
        std::env::consts::ARCH,
        reads[4],
        hashes[4],
        decodes[4],
        totals[4]
    );
}
