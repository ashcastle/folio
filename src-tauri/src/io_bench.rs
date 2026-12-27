//! Opt-in benchmark. This runs native document code against generated local data.
//! Keep setup, byte comparisons and cleanup outside each timed interval.
use super::*;
use std::hint::black_box;
use std::time::Instant;

#[test]
#[ignore = "Run with cargo test --release --lib io_bench -- --ignored --nocapture"]
fn document_io() {
    use tauri::ipc::{InvokeResponseBody, IpcResponse};

    let selected = std::env::var("OFFICER_IO_BENCH").unwrap_or_default();
    if selected == "studio" {
        return studio::bench_packs();
    }
    let run = |name: &str| selected.is_empty() || selected == name;
    assert!([
        "", "scan", "open", "save", "zip", "stored", "deflated", "agent", "utf16", "save16",
        "savexlsx", "workbook"
    ]
    .contains(&selected.as_str()));
    let measure = |name: &str, task: &mut dyn FnMut()| {
        task();
        let mut nanos = Vec::new();
        for _ in 0..9 {
            let start = Instant::now();
            task();
            nanos.push(start.elapsed().as_nanos());
        }
        nanos.sort_unstable();
        let micros: Vec<_> = nanos.iter().map(|value| value / 1000).collect();
        println!(
            "OFFICER_IO {name} median_us={} samples_us={micros:?} samples_ns={nanos:?}",
            micros[4]
        );
    };
    if run("agent") {
        // Local recorded-style SSE, no provider, files or credentials involved.
        let mut wire = Vec::new();
        let mut delta = |index, name, arguments| {
            use std::io::Write;
            let event = serde_json::json!({"choices":[{"delta":{"tool_calls":[{
                "index":index,"function":{"name":name,"arguments":arguments}
            }]}}]});
            write!(wire, "data: {event}\n\n").unwrap();
        };
        for index in 0..12 {
            delta(index, "update_paragraph", "{\"id\":\"block_1\",\"text\":\"");
            for _ in 0..160 {
                delta(index, "", "한글 문서 ");
            }
            delta(index, "", "\"}");
        }
        wire.extend_from_slice(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n");
        let expected = "한글 문서 ".repeat(160);
        let progress: ai_progress::Progress = std::sync::Arc::new(|event| {
            black_box(event);
        });
        measure("agent", &mut || {
            let mut stream = ai_progress::SsePlan::new(AiMode::Document);
            for packet in wire.chunks(4096) {
                stream.feed(black_box(packet), &progress).unwrap();
            }
            let plan = stream.finish(&progress).unwrap();
            assert_eq!(plan.calls.len(), 12);
            assert!(plan
                .calls
                .iter()
                .all(|call| call.arguments["text"] == expected));
        });
    }
    if run("zip") {
        let mut names = vec![
            "[Content_Types].xml".to_owned(),
            "xl/workbook.xml".to_owned(),
        ];
        for i in 0..10_000 {
            names.push(format!("xl/media/image{i}.png"));
        }
        let parts: Vec<_> = names.iter().map(String::as_bytes).collect();
        let package = tests::office_zip_fixture(&parts);
        measure("zip", &mut || assert!(is_xlsx_package(black_box(&package))));
    }
    for case in ["stored", "deflated"] {
        if run(case) {
            let name = b"Pictures/preview.png";
            let package = tests::media_package(name, case == "deflated", 24 * 1024 * 1024);
            measure(case, &mut || {
                let parts = native_conversion::zip_parts(black_box(&package), &[name]).unwrap();
                assert_eq!(parts.len(), 1);
                assert!(parts[0].bytes.is_empty());
            });
        }
    }
    if matches!(selected.as_str(), "zip" | "stored" | "deflated" | "agent") {
        return;
    }

    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp.path().canonicalize().unwrap();
    // Optional real XLSX pair. Only the disposable copy is opened for writing.
    if selected == "workbook" {
        let load = |variable: &str| {
            let input = std::env::var_os(variable).expect("Select two local XLSX samples");
            let workbook = read_document(Path::new(&input)).unwrap();
            assert!(is_xlsx_package(&workbook));
            workbook
        };
        let versions = [
            load("OFFICER_IO_XLSX_BEFORE"),
            load("OFFICER_IO_XLSX_AFTER"),
        ];
        assert!(versions[0] != versions[1], "Select two distinct versions");
        let path = folder.join("통합 문서.xlsx");
        fs::write(&path, &versions[0]).unwrap();
        let mut current = 0;
        let mut version = document_version(&versions[current]);
        measure("workbook", &mut || {
            let (_, file) = read_opened_document(&path).unwrap();
            assert_eq!(file.version, version);
            let response = document_ipc::opened(Some(file)).unwrap();
            let InvokeResponseBody::Raw(body) = response.body().unwrap() else {
                panic!()
            };
            assert!(black_box(body).len() > versions[current].len());
            current ^= 1;
            let updated = &versions[current];
            validate_document_bytes(updated, DocumentFormat::Xlsx).unwrap();
            checked_write(&path, updated, Some(&version)).unwrap();
            version = document_version(updated);
        });
        verify_saved(&path, &versions[current], &version);
        return;
    }
    // Include an Excel-style package with a large stored entry. The synthetic
    // ZIP fixture is for the native structural check, not spreadsheet import.
    if run("savexlsx") {
        let names: &[&[u8]] = &[
            b"[Content_Types].xml",
            b"xl/workbook.xml",
            b"xl/media/image1.png",
        ];
        let mut zip = tests::office_zip_fixture(names);
        let offset = names.iter().map(|n| n.len() + 30).sum::<usize>();
        let mut directory = zip.split_off(offset);
        let size = 24 * 1024 * 1024usize;
        let media = offset - 30 - names[2].len();
        let record = directory.len() - 22 - 46 - names[2].len();
        for field in [
            &mut zip[media + 18..media + 26],
            &mut directory[record + 20..record + 28],
        ] {
            for value in field.chunks_exact_mut(4) {
                value.copy_from_slice(&(size as u32).to_le_bytes());
            }
        }
        let end = directory.len() - 22;
        directory[end + 16..end + 20].copy_from_slice(&((offset + size) as u32).to_le_bytes());
        zip.reserve_exact(size + directory.len());
        zip.resize(offset + size, 42);
        zip.extend(directory);
        let path = folder.join("정산.xlsx");
        let mut version = document_version(&zip);
        fs::write(&path, &zip).unwrap();
        measure("savexlsx", &mut || {
            zip[offset] ^= 1;
            validate_document_bytes(&zip, DocumentFormat::Xlsx).unwrap();
            checked_write(&path, &zip, Some(&version)).unwrap();
            version = document_version(&zip);
        });
        verify_saved(&path, &zip, &version);
    }
    if run("utf16") || run("save16") {
        let path = folder.join("한글 UTF16.md");
        let row: Vec<_> = "매출과 비용 | 2026-12 | 4,200,000 | 입금 확인\r\n"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let mut data = row.repeat(24 * 1024 * 1024 / row.len());
        data[..2].copy_from_slice(&[0xff, 0xfe]);
        if run("utf16") {
            measure("utf16", &mut || {
                assert!(document_import::is_text_input(black_box(&data)))
            });
        }
        if run("save16") {
            fs::write(&path, &data).unwrap();
            let mut version = document_version(&data);
            measure("save16", &mut || {
                let pos = data.len() - 2;
                data[pos] = if data[pos] == 10 { 33 } else { 10 };
                validate_document_bytes(&data, DocumentFormat::Md).unwrap();
                checked_write(&path, &data, Some(&version)).unwrap();
                version = document_version(&data);
            });
            verify_saved(&path, &data, &version);
        }
    }
    if matches!(selected.as_str(), "utf16" | "save16" | "savexlsx") {
        return;
    }
    let path = folder.join("한글 문서.md");
    let line = "사업별 정산 내역 | 2026-12 | 4,200,000 | 입금 확인\r\n".as_bytes();
    let bytes = line.repeat(24 * 1024 * 1024 / line.len());
    let expected = document_version(&bytes);
    println!("OFFICER_IO payload_bytes={}", bytes.len());
    if run("scan") {
        measure("scan", &mut || {
            assert!(document_import::is_text_input(black_box(&bytes)));
        });
    }
    if run("open") {
        fs::write(&path, &bytes).unwrap();
        measure("open", &mut || {
            let (_, file) = read_opened_document(&path).unwrap();
            assert_eq!(file.version, expected);
            let response = document_ipc::opened(Some(file)).unwrap();
            let InvokeResponseBody::Raw(body) = response.body().unwrap() else {
                panic!()
            };
            assert!(black_box(body).len() > bytes.len());
        });
    }
    if run("save") {
        fs::write(&path, &bytes).unwrap();
        let mut current = expected.clone();
        let mut updated = bytes;
        measure("save", &mut || {
            let last = updated.len() - 1;
            updated[last] = if updated[last] == 10 { 33 } else { 10 };
            validate_document_bytes(&updated, DocumentFormat::Md).unwrap();
            checked_write(&path, &updated, Some(&current)).unwrap();
            current = document_version(&updated);
        });
        verify_saved(&path, &updated, &current);
    }
    fn verify_saved(path: &Path, updated: &[u8], current: &str) {
        let mut file = File::open(path).unwrap();
        assert_eq!(file.metadata().unwrap().len(), updated.len() as u64);
        let mut block = [0u8; 32 * 1024];
        for part in updated.chunks(block.len()) {
            file.read_exact(&mut block[..part.len()]).unwrap();
            assert_eq!(part, &block[..part.len()]);
        }
        assert_eq!(current, document_version(updated));
    }
}
