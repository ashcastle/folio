//! Reuse Folio's bilingual literal tables as data. No JavaScript interpreters,
//! package tools or dynamically evaluated expressions are involved.
use std::{collections::BTreeMap, fs, path::Path};

fn quoted(input: &str) -> Option<(&str, &str)> {
    let input = input.trim_start();
    let delimiter = input.chars().next().filter(|&c| matches!(c, '\'' | '"'))?;
    let (literal, rest) = input[1..].split_once(delimiter)?;
    // The dictionaries only use escaped backslashes, never interpolation.
    (!literal.contains(['\t', '\r', '\n']) && !literal.ends_with('\\')).then_some((literal, rest))
}

fn dictionary(file: &str, labels: &mut BTreeMap<String, String>) {
    println!("cargo:rerun-if-changed={file}");
    for line in fs::read_to_string(file).unwrap().lines() {
        let mut input = line.trim();
        while let Some((key, rest)) = quoted(input) {
            let Some((value, tail)) = rest.trim_start().strip_prefix(':').and_then(quoted) else {
                break;
            };
            let tail = tail.trim_start();
            if !tail.is_empty() && !tail.starts_with(',') {
                break;
            }
            labels.insert(key.replace("\\\\", "\\"), value.replace("\\\\", "\\"));
            input = tail.strip_prefix(',').unwrap_or_default();
        }
    }
}

// Only a literal id + caption pair is eligible. For example a user asset
// named "저장" has a generated id and must never become a Save command.
fn pairs(folder: &Path, out: &mut Vec<String>) {
    for entry in fs::read_dir(folder).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            pairs(&path, out);
        } else if kind.is_file() && path.extension().is_some_and(|ext| ext == "rs") {
            let source = fs::read_to_string(path).unwrap();
            for (i, _) in source.match_indices('"') {
                let Some((id, rest)) = quoted(&source[i..]) else {
                    continue;
                };
                if id.is_empty()
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_+-.:".contains(&c))
                {
                    continue;
                }
                if let Some((label, _)) = rest.trim_start().strip_prefix(',').and_then(quoted)
                    && label.chars().any(|c| ('가'..='힣').contains(&c))
                {
                    out.push(format!("{id}\t{label}"));
                }
            }
        }
    }
}

pub fn build() {
    let target = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let mut labels = BTreeMap::new();
    dictionary("../src/ui-messages.ts", &mut labels);
    dictionary("../src/ui-labels.ts", &mut labels);
    let data = labels
        .into_iter()
        .map(|(k, v)| format!("{k}\t{v}\n"))
        .collect::<String>();
    fs::write(target.join("english.tsv"), data).unwrap();

    println!("cargo:rerun-if-changed=src/studio");
    let mut controls = vec![];
    pairs(Path::new("src/studio"), &mut controls);
    controls.sort_unstable();
    controls.dedup();
    fs::write(target.join("controls.tsv"), controls.join("\n")).unwrap();
}
