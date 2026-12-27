"""Korean UI strings and the OFL font shipped by Folio."""
from pathlib import Path
from hashlib import sha256
from json import dumps,loads
root=Path(__file__).resolve().parent
font=root.parents[1]/'public/pdfjs/fonts/FolioSans-Regular.ttf'
if sha256(font.read_bytes()).hexdigest()!='0a97915f69d277e020b566c4ed569350b51e934e84fb2b70745bcf2ad55525ae':
    raise ValueError("Check the bundled font before rebuilding")
font_bytes='include_bytes!('+dumps(str(font),ensure_ascii=False)+')'
def localized(expression):
    labels=loads((root/'interface-ko.json').read_text())
    mapping=',\n'.join(dumps(k,ensure_ascii=False)+'=>return '+dumps(v,ensure_ascii=False) for k,v in labels.items())
    return 'match '+expression+' {\n'+mapping+',\n_=>{}\n}\n'

def ui_fonts(defs):
    return f"""
    {defs}.font_data.insert("officer-ko".into(),std::sync::Arc::new(egui::FontData::from_static({font_bytes})));
    for keys in {defs}.families.values_mut(){{keys.push("officer-ko".into());}}
    """
def design(change):
    face="crates/fonts/src/fontdb/face.rs"
    marker='    include_bytes!("../../../../assets/fonts/JetBrainsMono-Regular.ttf"),'
    change(face,marker,marker+'\n    '+font_bytes+',')
    ui="crates/ui-egui/src/"
    change(ui+"theme.rs",'    ctx.set_fonts(defs);\n    found',ui_fonts("defs")+'ctx.set_fonts(defs);\n    found')
    marker="pub fn tr<'a>(lang: &str, s: &'a str) -> &'a str {"
    change(ui+"i18n.rs",marker,marker+'\nif matches!(lang,"en"|""|"ko"|"ko-KR") {\n'+localized('s')+'}')
    change(ui+"chrome/start_screen.rs",'                GroupBox::new(tr("Join the ArtCraft community"), None).id_salt("start_community").show(ui, |ui, _| {\n                    Row::new().id_salt("start_community_row").fill_width().show(ui, |ui, _| {\n                        Picture::painter("", ThumbAspect::SQUARE, move |cx, rect| {\n                            crate::about::paint_mark_in(cx.painter.ctx(), &cx.painter, rect, crate::about::BRAND);\n                        })\n                        .id_salt("start_mark")\n                        .extent(PictureSize::Thumb(ThumbSize::Large))\n                        .show(ui);\n                        Stack::new().id_salt("start_community_text").fill_width().show(ui, |ui, _| {\n                            Text::new(tr("Get help, share your layouts and shape what we build next."))\n                                .shade(Shade::Muted)\n                                .sizing(Sizing::FillWidth)\n                                .show(ui);\n                            Row::new().id_salt("start_links").wrap(true).show(ui, |ui, _| {\n                                for (text, id) in\n                                    [("DesignCraft page", "help.appPage"), ("GitHub", "help.github"), ("getartcraft.com", "help.website")]\n                                {\n                                    let url = designcraft_engine::links::get(&id[5..]).unwrap_or_default();\n                                    if Link::new(text).url(url.to_string()).id_salt(id).show(ui).clicked() {\n                                        asks.push(Ask::Run(id, json!({})));\n                                    }\n                                }\n                            });\n                        });\n                        if crate::about::discord_framework(ui, tr("Join our Discord"), "start_discord") {\n                            asks.push(Ask::Run("help.discord", json!({})));\n                        }\n                    });\n                });',"")

