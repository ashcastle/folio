"""Merge pinned Korean interface glossaries with labels from the live command list."""
from pathlib import Path
import json, re, sys
from subprocess import check_output

here=Path(__file__).resolve().parent
repos,catalog=map(Path,sys.argv[1:])
pins=json.loads((here/'sources.json').read_text())
def read(id,revision,path):
    root=repos/id
    if check_output(['git','-C',root,'rev-parse','HEAD'],text=True).strip()!=revision:
        raise ValueError('Check revision of '+id)
    return check_output(['git','-C',root,'show','HEAD:'+path]).decode('utf-8-sig')
def key(s):
    return re.sub(r'(\s+|…|&|[:.]|[‐–-]|\(.?\)$)','',s.lower()).replace('colour','color')
def clean(s):return s.strip().rstrip('…').replace('&','')
def korean(s):return re.search('[가-힣]',s)
def tsv(raw):
    lang={}
    for line in raw.splitlines():
        if not line or line.startswith('#'):continue
        parts=line.split('\t')
        if len(parts)!=3 or parts[0].startswith('@') or '{' in parts[1] or not parts[1].strip():continue
        if korean(parts[2]):lang[key(parts[1])]=clean(parts[2])
    return lang
lang={}
for name in ('photo','texture','film','cad','vector','pdf','word','grid','common'):
    owner=name if 'translations' in pins.get(name,{}) else 'word' if name=='grid' else 'photo'
    file='common.tsv' if name=='common' else name+'craft.tsv'
    lang[name]=tsv(read('lang-'+owner,pins[owner]['translations'],'locales/ko/'+file))
lang['vector'].update(tsv(read('vector',pins['vector']['revision'],'crates/ui-egui/src/i18n/ko.tsv')))
for name in ('grid','texture'):
    raw=read(name,pins[name]['revision'],'crates/ui-egui/src/i18n/ko.rs')
    for en,ko in re.findall(r'^\s*"([^"]+)" => "([^"]+)",',raw,re.MULTILINE):
        if korean(ko):lang[name][key(en)]=clean(ko)
lang['solid']={key(k):clean(v) for k,v in json.loads(read('solid',pins['solid']['revision'],'assets/locales/ko.json')).items() if isinstance(v,str) and korean(v)}
local=json.loads((here/'interface-ko.json').read_text())
local.update(json.loads((here/'commands-ko.json').read_text()))
panels=json.loads((here/'panels-ko.json').read_text())
local.update(panels["common"])
glossary={key(k):v for k,v in local.items()}
# Command IDs are persistent, localized menu text varies by active editor.
# Store the reviewed English label per tool, never translate file or tab names.
commands=json.loads((here/'command-glossary-ko.json').read_text())
out=here.parents[1]/'public/studio/ko'
out.mkdir(parents=True,exist_ok=True)
for id in pins:
    translations={**glossary,**{key(k):v for k,v in panels.get(id,{}).items()}}
    overrides=commands.get(id,{})
    for source,value in overrides.items():
        if not source or not value.strip() or re.search(r"[\t\r\n]",value):
            raise ValueError("Invalid command label for "+id+": "+source)
    rows=json.loads((catalog/(id+'.json')).read_text())
    target={}
    for row in rows:
        command=row['id']
        if command.startswith('window.document.'):continue
        label=row.get('local') or row['label'].strip().replace('\n',' ')
        tag=key(label)
        value=overrides.get(row['label'].strip())
        if not value:
            value=clean(label) if korean(label) else lang.get(id,{}).get(tag) or translations.get(tag)
        if not value:
            for other in ('common','film','photo','texture','solid','vector','cad','word','pdf','grid'):
                value=lang[other].get(tag)
                if value:break
        if value and (korean(value) or row['label'].strip() in overrides):target[command]=value
    if not target:raise ValueError('No labels for '+id)
    print(id,len(target),len(rows))
    (out/(id+'.json')).write_text(json.dumps(target,ensure_ascii=False,separators=(',',':'))+'\n')
