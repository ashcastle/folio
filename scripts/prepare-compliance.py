#!/usr/bin/env python3
from pathlib import Path
import subprocess,shutil,json,tarfile,html,sys
root=Path(__file__).resolve().parents[1]
subprocess.run([sys.executable,str(root/'scripts/collect-mpl-sources.py'),'--verify'],check=True)
source=root/'vendor/compliance/mpl';out=root/'public/compliance/mpl'
shutil.copytree(source,out,dirs_exist_ok=True)
m=json.loads((source/'manifest.json').read_text())
body=['<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MPL 소스</title><style>body{font:14px/1.5 system-ui;padding:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}a{color:#126}</style><h1>MPL 구성요소 소스</h1><p>수정하지 않은 원본 소스이며 MPL-2.0 조건이 유지됩니다. 압축본은 공개 소스 묶음의 vendor/compliance/mpl/sources/에도 포함됩니다.</p><a href="MPL-2.0.txt">라이선스 원문</a>']
for c in m['crates']:
 name=c['name']+' '+c['version'];body.append('<h2>'+html.escape(name)+'</h2><a download href="'+c['sourceArchive']+'">원본 .crate 다운로드</a>')
 with tarfile.open(source/c['sourceArchive']) as t:
  for f in t:
   if not f.isfile():continue
   data=t.extractfile(f).read()
   try:text=data.decode('utf-8')
   except UnicodeDecodeError:continue
   body.append('<details><summary>'+html.escape(f.name)+'</summary><pre>'+html.escape(text)+'</pre></details>')
body.append('</html>');(out/'index.html').write_text('\n'.join(body), encoding='utf-8', newline='\n')
print('MPL source archives and readable source pages prepared.')
