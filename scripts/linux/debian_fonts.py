#!/usr/bin/env python3
"""Build local image and document editor test fonts from the Debian test image.
No downloads, font installation, global cache updates or source mutations.
The optional output is a local manifest fixture, not a checkout of craft-fonts.
"""
import argparse, ctypes as ffi, hashlib, json, os, struct, sys, unicodedata as ud
from pathlib import Path

DEBIAN = Path("/usr/share")
TTC = DEBIAN/"fonts/opentype/noto/NotoSansCJK-Regular.ttc"
BIZ_SHA = "258d7156c165f2ff774b6efee637c22c3b950de0d8a10e501137061bc8085d01"

def require(condition, message):
    if not condition:
        raise ValueError(message)

def sha(buf):
    return hashlib.sha256(buf).hexdigest()

def records(font):
    """Raw sfnt/TTC family names. Match by names, never hard-code a TTC face number."""
    if font[:4] == b"ttcf":
        n = struct.unpack_from(">I",font,8)[0]
        require(0 < n <= 100, "invalid face count")
        faces = struct.unpack_from(">"+str(n)+"I",font,12)
    else:
        faces = [0]
    result = []
    for off in faces:
        names = set()
        for i in range(struct.unpack_from(">H",font,off+4)[0]):
            tag,_,pos,length = struct.unpack_from(">4sIII",font,off+12+i*16)
            if tag != b"name":
                continue
            _,n,base = struct.unpack_from(">HHH",font,pos)
            for j in range(n):
                platform,encoding,lang,name,size,start = struct.unpack_from(">6H",font,pos+6+j*12)
                if name != 1 or platform not in [0,3]:
                    continue
                require(base+start+size <= length, "bad font name table")
                names.add(font[pos+base+start:pos+base+start+size].decode("utf-16-be"))
        result.append(names)
    return result

def face_index(font, expected):
    names=records(font)
    matches=[i for i,row in enumerate(names) if expected in row]
    require(len(matches)==1, f"{expected} should occur exactly once in {names}")
    return matches[0]

def catalog(root, code, app="pdfcraft"):
    points=set()
    files={}
    for name in [app+".tsv","common.tsv"]:
        path=root/"locales"/code/name
        if not path.is_file() and name=="common.tsv":
            continue
        data=path.read_bytes()
        files[str(path.relative_to(root))]=sha(data)
        for line in data.decode('utf-8').splitlines():
            if line.startswith("#"):continue
            fields=line.split('\t')
            if len(fields)>=3:
                points.update(ord(c) for c in fields[2] if ud.category(c)!="Cc")
    require(len(points)>40, f"unexpected empty catalog {code}")
    return points,files

def subset(buf,index,points):
    """Use installed HarfBuzz and verify every requested character the source face covers survives."""
    hb=ffi.CDLL("libharfbuzz.so.0")
    sub=ffi.CDLL("libharfbuzz-subset.so.0")
    voidp,cp,ui,ii=ffi.c_void_p,ffi.c_char_p,ffi.c_uint,ffi.c_int
    def bind(lib,name,returns,*args):
        fn=getattr(lib,name);fn.argtypes=list(args);fn.restype=returns
        return fn
    blob=bind(hb,"hb_blob_create",voidp,cp,ui,ii,voidp,voidp)
    blob_drop=bind(hb,"hb_blob_destroy",None,voidp)
    blob_read=bind(hb,"hb_blob_get_data",voidp,voidp,ffi.POINTER(ui))
    face=bind(hb,"hb_face_create",voidp,voidp,ui)
    face_drop=bind(hb,"hb_face_destroy",None,voidp)
    face_blob=bind(hb,"hb_face_reference_blob",voidp,voidp)
    unicodes=bind(hb,"hb_face_collect_unicodes",None,voidp,voidp)
    new_set=bind(hb,"hb_set_create",voidp)
    add=bind(hb,"hb_set_add",None,voidp,ui)
    contains=bind(hb,"hb_set_has",ii,voidp,ui)
    set_drop=bind(hb,"hb_set_destroy",None,voidp)
    new_input=bind(sub,"hb_subset_input_create_or_fail",voidp)
    drop_input=bind(sub,"hb_subset_input_destroy",None,voidp)
    selections=bind(sub,"hb_subset_input_unicode_set",voidp,voidp)
    run=bind(sub,"hb_subset_or_fail",voidp,voidp,voidp)
    version=bind(hb,"hb_version_string",cp)().decode()
    owners=[]
    def own(ptr,drop):
        if not ptr:raise RuntimeError("HarfBuzz returned a null object")
        owners.append((ptr,drop))
        return ptr
    def covered(f):
        chars=own(new_set(),set_drop)
        unicodes(f,chars)
        return {p for p in points if contains(chars,p)}
    try:
        # HB_MEMORY_MODE_DUPLICATE. The object owns its copy of the font buffer.
        source=own(face(own(blob(buf,len(buf),0,None,None),blob_drop),index),face_drop)
        before=covered(source)
        config=own(new_input(),drop_input)
        wanted=selections(config)
        require(wanted, "empty HarfBuzz subset input")
        for p in sorted(points):add(wanted,p)
        result=own(run(source,config),face_drop)
        require(covered(result)==before,"subsetting changed codepoint coverage")
        output=own(face_blob(result),blob_drop)
        size=ui()
        data=blob_read(output,ffi.byref(size))
        require(data and 0<size.value<=4*1024*1024,f"invalid output size {size.value} (4 MiB CJK limit)")
        return ffi.string_at(data,size.value),before,version
    finally:
        for ptr,drop in reversed(owners):drop(ptr)

def make(args):
    require(sys.platform=='linux' and Path('/etc/debian_version').is_file(),"run only in the isolated Debian test environment")
    out=args.out
    require(not out.exists() and not out.is_symlink() and out.parent.is_dir(),"choose a new output under an existing temporary directory")
    assets={}
    meta=[]
    lines=[]
    def record(family,script,filename,payload,source,license_id,notice,extra):
        require('|' not in str(source) and '|' not in str(notice),'invalid manifest path')
        require(face_index(payload,family)==0,"fixture must be a single face")
        require(notice.is_file(),f"missing input notices: {notice}")
        require(filename not in assets,"filename collision")
        assets[filename]=payload
        lines.append(" | ".join([family,"Regular","fonts/"+filename,script,license_id,str(notice.resolve()),sha(payload),str(source.resolve())]))
        info={'family':family,'scripts':script,'output':filename,'bytes':len(payload),'sha256':sha(payload),
              'source':str(source),'sourceSha256':sha(source.read_bytes()),'notice':str(notice),'noticeSha256':sha(notice.read_bytes()),**extra}
        meta.append(info)
    require(not args.photo or args.profile=="full","--photo requires --profile full")
    def cjk(language,script,region,sample):
        text,files=catalog(args.lang,language) if region!="KR" else (set(),{})
        if args.photo:
            other,inputs=catalog(args.photo_lang,language,"photocraft")
            text.update(other)
            files={"pdf/"+k:v for k,v in files.items()} | {"photo/"+k:v for k,v in inputs.items()}
        points=text.union(map(ord,sample))
        buf=TTC.read_bytes()
        family="Noto Sans CJK "+region
        index=face_index(buf,family)
        result,covered,hb=subset(buf,index,points)
        missing=points-covered
        expected={p for p in points if (0x3040<=p<=0x30ff or 0x3400<=p<=0x9fff or 0xff01<=p<=0xff60 or 0xac00<=p<=0xd7a3)}
        require(not expected.intersection(missing),f"expected CJK coverage missing: {sorted(expected.intersection(missing))}")
        record(family,script,region+'-catalog.otf',result,TTC,"OFL-1.1",DEBIAN/'doc/fonts-noto-cjk/copyright',
               {'faceIndex':index,'catalogs':files,'harfbuzz':hb,'catalogScalars':len(text),'requested':len(points),
                'covered':len(covered),'uncoveredByOriginalFace':['U+%04X'%x for x in sorted(missing)]})
    if args.profile=="jp":
        cjk("ja","Jpan","JP","日本語の文字編集環境設定表示言語キーボードショートカット開く次／前の検索結果ダブルクリック閉じる")
    elif args.profile=="full":
        font=args.app/"public/studio/BIZUDPGothic-Regular.ttf"
        content=font.read_bytes()
        require(sha(content)==BIZ_SHA,"unexpected BIZ font. Check release asset provenance")
        record("BIZ UDPGothic","Jpan",font.name,content,font,"OFL-1.1",font.parent/"NOTICE.txt",{'unmodified':True})
        cjk("zh-hans","Hans","SC","简体中文欢迎中文文字"+("照片文字图层" if args.photo else ""))
        if args.photo:
            cjk("ko","Kore","KR","레이어한글문서사진편집열기저장실행취소텍스트글꼴크기확인선택불투명도마스크"+args.photo_ko_extra)
    if not args.no_bidi:
        ds=DEBIAN/"fonts/truetype/dejavu/DejaVuSans.ttf"
        if ds.is_file():
            record("DejaVu Sans","Arab,Hebr",ds.name,ds.read_bytes(),ds,"LicenseRef-DejaVu",DEBIAN/"doc/fonts-dejavu-core/copyright",{'unmodified':True})
        else:
            for name,script in [('Arabic','Arab'),('Hebrew','Hebr')]:
                f=DEBIAN/'fonts/truetype/noto'/('NotoSans'+name+'-Regular.ttf')
                record("Noto Sans "+name,script,f.name,f.read_bytes(),f,"OFL-1.1",DEBIAN/"doc/fonts-noto-core/copyright",{'unmodified':True})
    require(lines,'no fonts selected')
    out.mkdir(mode=0o700)
    folder=out/'fonts'
    folder.mkdir(mode=0o700)
    def emit(path,payload):
        with path.open('xb') as file:file.write(payload)
    for name,payload in assets.items():emit(folder/name,payload)
    payload=('\n'.join(lines)+'\n').encode()
    emit(folder/'manifest.txt',payload)
    info={'input':'Local Debian font fixture. Not an upstream checkout, not for deployment.','profile':args.profile,'photo':args.photo,
          'manifestSha256':sha(payload),'entries':meta}
    emit(out/'fixture.json',(json.dumps(info,indent=2)+'\n').encode())
    for row in meta:print(row['family'],row['bytes'],row['sha256'],row.get('uncoveredByOriginalFace',[]))
    print("CRAFT_FONTS_DIR="+str(out.resolve()))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--lang',type=Path,required=True)
    parser.add_argument('--app',type=Path,default=Path(__file__).resolve().parents[2])
    parser.add_argument('--profile',choices=['jp','full','bidi'],default='jp')
    parser.add_argument('--no-bidi',action='store_true')
    parser.add_argument('--photo',action='store_true',help="separate full fixture with photo SC input and a Korean face")
    parser.add_argument('--photo-lang',type=Path,help='prepared photo language catalog for --photo')
    parser.add_argument('--photo-ko-extra',default='',help="additional Korean UI sample text")
    args = parser.parse_args()
    if args.photo and not args.photo_lang:
        parser.error('--photo requires --photo-lang')
    make(args)

if __name__=='__main__':main()
