//! Linux counterparts for path handling. These do not execute the Windows-only checks.
//! Fixtures are regular files or directories under an isolated temporary directory.
#![cfg(target_os = "linux")]

use std::fs;
use std::path::Path;
use std::sync::Arc;

use gridcraft_engine::file_access::{Access, AutomationRoots, confine};
use gridcraft_engine::io::{read_file, write_file};

fn name(path: &Path) -> &str {
    path.to_str().expect("UTF-8 temporary path")
}

fn access(folder: &Path) -> Arc<AutomationRoots> {
    AutomationRoots::new(Some(folder), Some(folder)).expect("open roots").expect("both roots present")
}

#[test]
fn linux_distinct_case_siblings_do_not_share_read_or_write_access() {
    let tmp = tempfile::tempdir().expect("private fixture directory");
    let inside = tmp.path().join("in");
    let sibling = tmp.path().join("IN");
    fs::create_dir(&inside).expect("lowercase folder");
    fs::create_dir(&sibling).expect("run this check on a case-sensitive Linux volume");
    let a = inside.join("a.csv");
    let b = sibling.join("A.CSV");
    fs::write(&a, b"inside").expect("inside fixture");
    fs::write(&b, b"separate").expect("sibling fixture");
    let roots = access(&inside);
    confine(Some(&roots), || {
        assert_eq!(roots.check(name(&a), Access::Read), Ok(()));
        assert_eq!(read_file(name(&a)).expect("read authorized file"), b"inside");
        assert!(roots.check(name(&b), Access::Read).unwrap_err().contains("outside the read root"));
        assert!(roots.check(name(&b), Access::Write).unwrap_err().contains("outside the write root"));
        assert!(read_file(name(&b)).is_err());
        assert!(write_file(name(&b), b"rejected").is_err());
        write_file(name(&a), b"updated").expect("update authorized file");
    });
    assert_eq!(fs::read(&a).expect("read back authorized file"), b"updated");
    assert_eq!(fs::read(&b).expect("sibling preserved"), b"separate");
}

#[test]
fn linux_windows_device_spellings_are_distinct_regular_files() {
    let tmp = tempfile::tempdir().expect("private fixture directory");
    let roots = access(tmp.path());
    let names = ["NUL", "com1.txt", "console.txt"];
    confine(Some(&roots), || {
        for leaf in names {
            let file = tmp.path().join(leaf);
            assert_eq!(roots.check(name(&file), Access::Write), Ok(()));
            write_file(name(&file), leaf.as_bytes()).expect("write regular Linux file");
        }
        for leaf in names {
            let file = tmp.path().join(leaf);
            assert!(fs::symlink_metadata(&file).expect("saved file").is_file());
            assert_eq!(read_file(name(&file)).expect("read Linux file"), leaf.as_bytes());
        }
    });
}

#[test]
fn linux_non_regular_document_is_refused_without_replacing_it() {
    let tmp = tempfile::tempdir().expect("private fixture directory");
    let roots = access(tmp.path());
    let folder = tmp.path().join("folder.xlsx");
    fs::create_dir(&folder).expect("directory with a document suffix");
    let marker = folder.join("marker");
    fs::write(&marker, b"preserved").expect("marker");
    confine(Some(&roots), || {
        let error = read_file(name(&folder)).unwrap_err().to_string();
        assert!(error.contains("only regular files"), "{error}");
        assert!(write_file(name(&folder), b"not a directory").is_err());
    });
    assert!(folder.is_dir());
    assert_eq!(fs::read(marker).expect("original directory contents"), b"preserved");
    assert_eq!(fs::read_dir(tmp.path()).expect("fixture root").count(), 1, "temporary save files must be removed");
}
