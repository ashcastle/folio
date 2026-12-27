#!/usr/bin/env python3
"""Collect/verify complete published source archives for Folio's five reviewed MPL crates.
No downloads or dependency changes. Collection requires Cargo's existing source/cache;
verification needs only the checked-in source archives, manifest and Cargo.lock.
"""
from pathlib import Path
import argparse, hashlib, json, os, shutil, tarfile, tomllib
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'vendor/compliance/mpl'
REVIEWED={'cssparser':'0.37.0','cssparser-macros':'0.7.1','dtoa-short':'0.3.5','option-ext':'0.2.0','selectors':'0.38.0'}
LOCK=ROOT/'src-tauri/Cargo.lock'

def sha(data): return hashlib.sha256(data).hexdigest()
def archive_files(path):
    result={}
    with tarfile.open(path) as tar:
        for member in tar:
            if member.isdir(): continue
            if not member.isfile() or Path(member.name).is_absolute() or '..' in Path(member.name).parts:
                raise SystemExit(f'Unsafe source archive member: {member.name}')
            result[member.name]=sha(tar.extractfile(member).read())
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    actions=parser.add_mutually_exclusive_group(required=True)
    actions.add_argument('--collect',action='store_true');actions.add_argument('--verify',action='store_true')
    args=parser.parse_args()
    lock=tomllib.loads(LOCK.read_text());packages={(p['name'],p['version']):p for p in lock['package']}
    if args.collect:
        cargo=Path(os.environ.get('CARGO_HOME',str(Path.home()/'.cargo')))
        (BASE/'sources').mkdir(parents=True,exist_ok=True)
        crates=[]
        for name,version in REVIEWED.items():
            pkg=packages[(name,version)];filename=f'{name}-{version}.crate'
            candidates=list((cargo/'registry/cache').glob('*/'+filename))
            archive=next((p for p in candidates if sha(p.read_bytes())==pkg['checksum']),None)
            if not archive: raise SystemExit(f'No checksum-matching cached source archive: {filename}')
            files=archive_files(archive)
            cached=cargo/'registry/src'/archive.parent.name
            for relative,digest in files.items():
                source=cached/relative
                if not source.is_file() or sha(source.read_bytes())!=digest:
                    raise SystemExit(f'Cached compiled source differs from archive: {relative}')
            manifest=tomllib.loads((cached/f'{name}-{version}/Cargo.toml').read_text())
            if manifest['package'].get('license')!='MPL-2.0': raise SystemExit(f'Unexpected license for {filename}')
            shutil.copyfile(archive,BASE/'sources'/filename)
            crates.append({'name':name,'version':version,'license':'MPL-2.0','sourceArchive':'sources/'+filename,'crateSha256':pkg['checksum'],'files':files,'cachedSourceMatchesArchive':True,'modifications':'none','upstream':manifest['package'].get('repository'),'sourceForm':'Complete unmodified crates.io source package, including Rust sources and Cargo manifests.'})
        result={'schemaVersion':1,'cargoLockSha256':sha(LOCK.read_bytes()),'licenseFile':'MPL-2.0.txt','licenseSha256':sha((BASE/'MPL-2.0.txt').read_bytes()),'licenseOrigin':'https://www.mozilla.org/media/MPL/2.0/index.txt','noticeFile':'NOTICE.txt','noticeSha256':sha((BASE/'NOTICE.txt').read_bytes()),'crates':crates}
        (BASE/'manifest.json').write_text(json.dumps(result,indent=2)+'\n')
    manifest=json.loads((BASE/'manifest.json').read_text())
    if manifest['cargoLockSha256']!=sha(LOCK.read_bytes()): raise SystemExit('MPL source review is stale: Cargo.lock changed')
    for key,hashkey in [('licenseFile','licenseSha256'),('noticeFile','noticeSha256')]:
        if sha((BASE/manifest[key]).read_bytes())!=manifest[hashkey]: raise SystemExit('MPL source notice/license changed; review and recollect')
    if {(p['name'],p['version']) for p in manifest['crates']}!=set(REVIEWED.items()): raise SystemExit('Incomplete MPL source manifest')
    for package in manifest['crates']:
        archive=BASE/package['sourceArchive'];expected=packages[(package['name'],package['version'])]['checksum']
        if sha(archive.read_bytes())!=expected or package['crateSha256']!=expected: raise SystemExit(f'Source checksum mismatch: {archive.name}')
        if archive_files(archive)!=package['files']: raise SystemExit(f'Source member hashes changed: {archive.name}')
    print('Verified five complete MPL source archives against Cargo.lock and all archived file hashes.')

if __name__=='__main__': main()
