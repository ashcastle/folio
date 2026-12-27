"""Keep labels out of document data. Only newly requested Officer reports
and comparison notes receive localized defaults, never an imported file."""
from pathlib import Path
from subprocess import check_output
import json,sys
root=Path(__file__).resolve().parent
tool,location=sys.argv[1:]
repo=Path(location)
ui='crates/ui-egui/src/'
def git(*args):return check_output(['git','-C',repo,*args]).decode()
if git('rev-parse','HEAD').strip()!=json.loads((root/'sources.json').read_text())[tool]['revision']:
    raise ValueError('Check the '+tool+' revision')
files={}
def patch(path,old,new):
    if path not in files:
        # The rebuild driver has checked the clean pin and applied backports.
        # Extend the working file so tab hooks retain history and save fixes.
        files[path]=(repo/path).read_text(encoding='utf-8')
    if files[path].count(old)!=1:raise ValueError((path,old))
    files[path]=files[path].replace(old,new)
def quote(s):return json.dumps(s,ensure_ascii=False)
def pairs(labels):return ''.join('        '+quote(k)+' => '+quote(v)+',\n' for k,v in labels.items())

if tool=='grid':
    path=ui+'i18n/ko.rs'
    labels={
        "PivotTable Fields":"피벗 테이블 필드","Choose fields to add to report:":"보고서에 추가할 필드 선택",
        "Use a field's menu to move it between areas:":"필드 메뉴에서 영역을 옮길 수 있습니다.",
        "Calculated Field…":"계산 필드…","Refresh":"새로 고침","Remove Field":"필드 제거","Report Layout":"보고서 레이아웃",
        "Rows":"행","Columns":"열","Values":"값","Filters":"필터","Compact":"압축 형식","Outline":"개요 형식","Tabular":"테이블 형식",
        "Move to Column Labels":"열 레이블로 이동","Move to Row Labels":"행 레이블로 이동","Move to Values":"값으로 이동",
        "Move to Report Filter":"보고서 필터로 이동","Group by Months":"월별 그룹","Group by Quarters":"분기별 그룹","Group by Years":"연도별 그룹",
        "Show as % of Grand Total":"총합계 비율로 표시","Show as No Calculation":"계산 없이 표시","Show as Rank":"순위로 표시","Show as Running Total":"누계로 표시",
        "Sort A to Z":"오름차순 정렬","Sort Z to A":"내림차순 정렬","Ungroup":"그룹 해제",
        **{"Summarize by "+k:v+" 집계" for k,v in {"Average":"평균","Count":"개수","Distinct Count":"고유 개수","Sum":"합계","Max":"최댓값","Min":"최솟값"}.items()}
    }
    original=git('show','HEAD:'+path)
    marker='    Some(match text {\n'
    patch(path,marker,marker+pairs({k:v for k,v in labels.items() if quote(k)+' =>' not in original}))
    # Only supplied captions override PivotTable defaults. Excel stores these
    # directly in the table definition so a refresh keeps the same headings.
    marker='let mut pt = PivotTable { id, name: name.clone(), source: source.clone(), anchor, ..Default::default() };'
    patch('crates/engine/src/cmd/pivot/create.rs',marker,marker+'''
        pt.row_header_caption = str_param(p, "rowHeaderCaption").map(str::to_owned);
        pt.grand_total_caption = str_param(p, "grandTotalCaption").map(str::to_owned);''')
elif tool=='word':
    # Borrow the inactive document for a snapshot. Switching a live editor
    # to the tab (even briefly) can commit its pending Markdown or caret.
    marker='    /// Every open document in the order they were opened, the active one included.'
    patch('crates/engine/src/session/documents.rs',marker,'''    pub fn officer_document(&self, id:u64) -> Option<(&Document,u64)>{
        if self.document_id==id {self.password.is_none().then_some((&self.doc,self.rev))}
        else {self.others.iter().find(|d|d.document_id==id && d.password.is_none()).map(|d|(&d.doc,d.rev))}
    }

'''+marker)
    patch(ui+'prefs.rs','show_discord: true,','show_discord: false,')
    patch(ui+'dialogs/find_replace.rs','            Ok(r) => format!("All done. We made {} replacements.", r["replaced"]),',
          '''            Ok(r) if crate::i18n::current().code()=="ko" => format!("{}곳을 바꿨습니다.",r["replaced"]),
            Ok(r) => format!("All done. We made {} replacements.", r["replaced"]),''')
    labels={"Paragraph\nTools":"문단\n도구","Paragraph Tools":"문단 도구","Delete Blank Paragraphs":"빈 문단 삭제",
        "Remove Leading Spaces":"앞 공백 제거","Remove Extra Spaces":"중복 공백 제거","Indent Leading Spaces":"앞 공백을 들여쓰기로",
        "Indents to Leading Spaces":"들여쓰기를 앞 공백으로","Join Lines":"줄 합치기"}
    for k,v in list(labels.items())[2:]:labels[k+" in the Whole Document"]="문서 전체에서 "+v
    marker='pub fn tr(lang: Lang, s: &str) -> &str {\n'
    patch(ui+'i18n.rs',marker,marker+'    if lang.code()=="ko" {match s {\n'+pairs(labels).replace('=> ','=> return ')+'        _ => (),\n    }}\n')
elif tool=='pdf':
    patch(ui+'chrome.rs','            // One click to the community, from anywhere in the app (hidden in embedded mode, #2490).\n            if !embedded {\n                Button::command("help.discord")\n                    .variant(Variant::GHOST)\n                    .label("Discord")\n                    .icon(IconId::new("messages-square"))\n                    .tooltip(tl!("Join the ArtCraft Discord"))\n                    .show(ui);\n            }\n','')
    path='crates/engine/src/compare.rs'
    marker='    pub fn mark_differences_of(&mut self, old: DocId, new: DocId, pages: &[usize]) -> Result<usize, EditError> {'
    patch(path,marker,marker+'''
        self.officer_mark_changes(old, new, pages, false)
    }

    pub fn officer_mark_changes(&mut self, old: DocId, new: DocId, pages: &[usize], korean: bool) -> Result<usize, EditError> {''')
    marker='            let contents = match ch.kind {'
    patch(path,marker,marker+'''
                Kind::Replaced if korean => format!("변경  ‘{}’ → ‘{}’", ch.old.text, ch.new.text),
                Kind::Inserted if korean => format!("추가  ‘{}’", ch.new.text),
                Kind::Deleted if korean => format!("삭제  ‘{}’", ch.old.text),''')
    patch(path,'edits.push(Edit::AddAnnotation(NewAnnotation { page: ch.new.page, shape, style, contents, author: "Compare".into()','edits.push(Edit::AddAnnotation(NewAnnotation { page: ch.new.page, shape, style, contents, author: (if korean {"문서 비교"} else {"Compare"}).into()')
else:raise ValueError(tool)
for path,content in files.items():(repo/path).write_text(content)
