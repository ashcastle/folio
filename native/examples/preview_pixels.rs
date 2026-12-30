//! Exercise the actual GPUI pixel upload preparation on the target CPU.
//! This example is for CI and local profiling, never part of the installer.
#[path = "../src/studio/pixels/convert.rs"]
mod convert;
use std::{hint::black_box, time::Instant};

fn cpu_path() -> &'static str {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        return "avx2";
    } else if std::is_x86_feature_detected!("ssse3") {
        return "ssse3";
    }
    #[cfg(target_arch = "aarch64")]
    if std::arch::is_aarch64_feature_detected!("neon") {
        return "neon";
    }
    "scalar"
}
fn timings(run: fn(&[u8], &mut [u8]), source: &[u8], dest: &mut [u8]) -> f64 {
    let mut times = [0.; 31];
    for elapsed in &mut times {
        let start = Instant::now();
        run(black_box(source), black_box(dest));
        *elapsed = start.elapsed().as_secs_f64() * 1000.;
    }
    times.sort_by(f64::total_cmp);
    times[15]
}
fn main() {
    let quick = std::env::args().any(|v| v == "--once");
    let lengths = if quick {
        &[65537][..]
    } else {
        &[1280 * 720, 1920 * 1080, 3840 * 2160][..]
    };
    for &pixels in lengths {
        let n = pixels * 4;
        let data = (0..n + 3).map(|i| (i * 13) as u8).collect::<Vec<_>>();
        let (src, mut out) = (&data[3..], vec![0; n]);
        let mut expected = vec![0; n];
        convert::scalar(src, &mut expected);
        convert::convert(src, &mut out);
        assert!(out == expected);
        for (rgba, bgra) in src.as_chunks::<4>().0.iter().zip(out.as_chunks::<4>().0) {
            assert_eq!([rgba[2], rgba[1], rgba[0], rgba[3]], *bgra);
        }
        println!(
            "{} {} {} pixels OK",
            std::env::consts::ARCH,
            cpu_path(),
            pixels
        );
        if !quick {
            let reference = timings(convert::scalar, src, &mut expected);
            let actual = timings(convert::convert, src, &mut out);
            assert!(out == expected);
            println!("median    reference {reference:.3} ms    runtime dispatch {actual:.3} ms");
        }
    }
}
