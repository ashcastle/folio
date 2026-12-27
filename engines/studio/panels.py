"""Korean UI catalogs for pinned editors without upstream Korean panels.

Only touch their presentation APIs, not user text, command IDs, units or
document data. Keep every existing language selectable.
"""
from pathlib import Path
from subprocess import check_output
import json,re,sys

tool,where=sys.argv[1:]
root=Path(__file__).resolve().parent
repo=Path(where).resolve()
ui='crates/ui-egui/src/'
read=lambda file:json.loads((root/file).read_text())
def git(*args):return check_output(["git","-C",repo,*args]).decode()
if git("rev-parse","HEAD").strip()!=read("sources.json")[tool]["revision"]:
    raise ValueError("Check revision of "+tool)
def quoted(s):return json.dumps(s,ensure_ascii=False)
labels=read("panels-ko.json")
merged={**read("interface-ko.json"),**read("commands-ko.json"),**labels["common"],**labels.get(tool,{})}
# Different menus use a typographic ellipsis or three dots for the same dialog.
words={}
for k,v in merged.items():
    if not k.strip() or any(c in k+v for c in "\t\r\n{}"):raise ValueError(k)
    key=re.sub(r"(\.\.\.|…)$","",k)
    ko=re.sub(r"(\.\.\.|…)$","",v)
    words[key]=ko
    for suffix in ("…","...",":"):
        words[key+suffix]=ko+("…" if suffix=="..." else suffix)
def table(var):
    return "match "+var+" {\n"+",\n".join(quoted(k)+"=>"+quoted(v) for k,v in words.items())+",\n_=>"+var+"\n}"
sources={}
def patch(path,old,new):
    if path not in sources:sources[path]=git("show","HEAD:"+path)
    if sources[path].count(old)!=1:raise ValueError((path,old,sources[path].count(old)))
    sources[path]=sources[path].replace(old,new)
def generated(path,text):
    if (repo/path).exists() and (repo/path).read_text()!=text and git("ls-files",path):
        raise ValueError("Cannot overwrite upstream file "+path)
    (repo/path).write_text(text)

if tool=="sound":
    p=ui+"localization.rs"
    patch(p,'    #[default]\n    #[serde(rename = "en")]','    #[default]\n    #[serde(rename = "ko")]\n    Korean,\n    #[serde(rename = "en")]')
    patch(p,'[Self; 6] = [Self::English,','[Self; 7] = [Self::Korean, Self::English,')
    for old,value in [('"en"','"ko"'),('"English"','"한국어"'),('number.to_owned()','number.to_owned()'),('source',table('source'))]:
        branch='            Self::English => '+old+','
        patch(p,branch,'            Self::Korean => '+value+',\n'+branch)
    patch(p,'        Language::English => &[],','        Language::English | Language::Korean => &[],')
    patch(p,'Cell::new(Language::English)','Cell::new(Language::Korean)')
elif tool=="light":
    p=ui+"i18n.rs"
    patch(p,'    En, "en";','    En, "en";\n    Ko, "ko", "한국어", "Kore", include_str!("../locales/ko.json");')
    patch(p,'        .or_else(|| DEFAULT_LANGUAGE.with(std::cell::Cell::get))\n        .unwrap_or(Locale::En)',
            '        .unwrap_or(Locale::Ko)')
    generated("crates/ui-egui/locales/ko.json",quoted(words))
elif tool=="ani":
    p='src/i18n/mod.rs'
    # Officer supplies Noto Sans KR to egui and the scene rasterizer.
    patch(p,'    let mut codes = READY.to_vec();','    let mut codes = READY.to_vec();\n    codes.push("ko");')
    patch(p,'include!(concat!(env!("OUT_DIR"), "/craft_i18n.rs"));',
          'pub static CRAFT_I18N: &[(&str,&str,&str)] = &[("ko", "", include_str!("officer-ko.tsv"))];')
    patch(p,'    let i = LANGUAGES.resolve(pref, system.as_deref());',
          '    let i = LANGUAGES.resolve(if pref==AUTO{"ko"}else{pref}, system.as_deref());')
    generated("src/i18n/officer-ko.tsv","@id\tlanguage.name\t한국어\n"+''.join('\t'+k+'\t'+v+'\n' for k,v in words.items()))
elif tool=="effect":
    p=ui+"i18n.rs"
    patch(p,'const CATALOG_CODES: [&str; 15] = [','const CATALOG_CODES: [&str; 16] = ["ko", ')
    patch(p,'        "system" => code(system_language()),','        "system" if cfg!(target_arch="wasm32") => "ko",\n        "system" => code(system_language()),')
    patch(p,'    menu_catalog(language).map_or(source, |catalog| lookup(catalog, command, source))',
          '    if language=="ko"{return ui::korean(source)}\n    menu_catalog(language).map_or(source, |catalog| lookup(catalog, command, source))')
    marker='pub(crate) fn submenu(app: &EffectcraftApp, source: &str, shown: String) -> String {'
    patch(p,marker,marker+'\n    if language(app)=="ko" && shown==source{return ui::korean(source).into();}')
    marker='pub fn tr(text: &str) -> &str {'
    patch(ui+"i18n/ui.rs",marker,'pub(super) fn korean(text: &str)->&str{'+table('text')+'}\n'+marker+'\n    if current()=="ko"{return korean(text)}')
    patch("crates/engine/src/settings/prefs/choices.rs",'    ("English", "en"),','    ("English", "en"),\n    ("한국어", "ko"),')
    p=ui+"header.rs"
    header=(repo/p).read_text()
    begin=header.index('    let label = p.layout_no_wrap(tr("Discord")')
    patch(p,header[begin:header.index('    let mut rx = appearance_button',begin)],
          '    let compact = right - left < 70.;\n    let end = right;\n    let rx = right;\n')
else:raise ValueError(tool)

for p,s in sources.items():
    marker="// Officer Korean panel catalog\n"
    old=(repo/p).read_text()
    if old!=git("show","HEAD:"+p) and not old.endswith(marker):raise ValueError("Changed "+p)
    (repo/p).write_text(s+"\n"+marker)
print(tool,len(merged),"base UI keys")
