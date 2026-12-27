import {createBrief,reviseBrief} from './report.js';
import {maxAmount,maxRows} from './model.js';

export function registerBrief({add,output,path,sheetTitle,shape,caption,str,choice,array,requireType,save}){
  const amount={type:'number',minimum:-maxAmount,maximum:maxAmount,description:'소수점 둘째 자리까지'};
  const goal={...amount,minimum:0};
  const label=caption('중복 없는 항목 이름',18);
  const item=shape({label,target:goal,actual:amount},['label','target','actual']);
  const task=shape({task:caption('할 일',32),owner:caption('담당자나 팀',10),due:caption('기한',12)},['task','owner','due']);
  const shared={
    output,title:caption('보고서 제목',38),period:caption('집계 기간',32),unit:caption('금액 또는 수량 단위',10),
    comment:str('검토 의견 한 줄, 84자 이내. 수치를 바꾸면 내용도 검토하세요.',252,0),
    source:str('표 하단의 자료 출처, 56자 이내',168,0),
    labels:{...array(caption('열 제목',8),3),minItems:3,description:'항목, 목표, 실적 순서로 표시할 제목 세 개'},
    actions:{...array(task,3),minItems:0,description:'후속 조치 최대 3건. 빈 배열이면 제거'},
    theme:choice('색상','teal','blue','plum'),chart:choice('편집 가능한 비교 차트 유형','column','bar','line')
  };
  const type=file=>requireType(file,'xlsx','pptx','docx');
  add('brief','목표와 실적 보고서를 XLSX·PPTX·DOCX로 만듭니다. 표와 차트는 편집할 수 있습니다. rows 또는 table 중 하나만 지정합니다. 다른 형식도 필요하면 officer_revise로 내보내세요.',{
    ...shared,rows:array(item,maxRows),table:str('CSV·TSV·XLSX 경로. 첫 행은 열 제목, 아래는 항목·목표·실적 세 열. 수식 없이 최대 '+maxRows+'행',1024),
    sheet:sheetTitle,range:str('XLSX 열 제목을 포함한 범위. 예 B6:D11',25)
  },['output','title','period','unit'],args=>save(args.output,createBrief(args,type(args.output),args.table&&requireType(args.table,'xlsx','csv','tsv'))));
  add('revise','officer_brief 보고서의 항목을 추가·수정·제외하거나 순서와 문구·차트·색을 바꿔 새 파일로 저장합니다. 표, 합계, 요약과 차트 데이터를 함께 갱신합니다. 출력 확장자를 바꿔 XLSX·PPTX·DOCX로 내보낼 수 있습니다.',{
    path,...shared,changes:array(shape({label,newLabel:label,target:goal,actual:amount,
      expectedTarget:{...goal,description:'이전 목표와 다르면 중단'},expectedActual:{...amount,description:'이전 실적과 다르면 중단'}},['label']),maxRows),
    addRows:{...array(item,maxRows),description:'원자료 끝에 추가하는 새 항목. 변경 후에도 1~60행이어야 합니다.'},
    removeRows:{...array(shape({label,expectedTarget:goal,expectedActual:amount},['label','expectedTarget','expectedActual']),maxRows),
      description:'새 파일에서 제외할 항목. 원본의 목표와 실적이 모두 일치할 때만 반영합니다.'},
    order:{...array(label,maxRows),description:'수정과 추가·제외를 모두 반영한 뒤의 전체 항목 이름을 원하는 순서로 지정합니다.'}
  },['path','output'],args=>save(args.output,reviseBrief(args,type(args.path),type(args.output))));
}
