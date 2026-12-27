import {describe, expect, it} from 'vitest';
import {canonicalFormula, copyFormula, packageCellFormula, SheetEdits, shiftSpan, WorkbookEdits, type AxisEdit} from './xlsx-coordinates';

const sheet = {id:'sheet-1',name:"담당자 O'Brien",rowCount:1000,columnCount:26};
const second = {id:'sheet-2',name:'데이터',rowCount:1000,columnCount:26};
const edits: AxisEdit[] = [
  {sheetId:sheet.id,axis:'row',kind:'insert',at:2,count:2},
  {sheetId:sheet.id,axis:'col',kind:'delete',at:1,count:2},
  {sheetId:second.id,axis:'col',kind:'insert',at:0,count:1},
];
const changes = new WorkbookEdits([sheet,second],edits);
const local = changes.sheets.get(sheet.id)!;

describe('Excel coordinate transforms',()=>{
  it('matches the surviving cells of every small interval, including both clipped endpoints',()=>{
    for (let start=0;start<6;start++) for (let end=start;end<7;end++) {
      for (let at=0;at<8;at++) for (let count=1;count<=4;count++) for(const kind of ['insert','delete'] as const) {
        const ids:(number|null)[]=Array.from({length:12},(_,i)=>i);
        if(kind==='insert')ids.splice(at,0,...Array(count).fill(null));else ids.splice(at,count);
        const survivors=ids.flatMap((id,i)=>id!==null&&id>=start&&id<=end?[i]:[]);
        expect(shiftSpan([start,end],{...edits[0],at,count,kind})).toEqual(survivors.length?[survivors[0],survivors.at(-1)]:null);
      }
    }
  });
  it('distinguishes a deleted and replaced column even at identical dimensions',()=>{
    const change=new SheetEdits('x','x',[edits[1],{...edits[1],kind:'insert'}]);
    expect(change.ref('A1:F6')).toBe('A1:F6');
    expect(change.ref('B1:C2')).toBeNull();
    expect(change.ref('C1:F6')).toBe('D1:F6');
    expect(change.index('col',4)).toBe(4);
    expect(change.inserted('col',1)).toBe(true);
    expect(change.inserted('col',3)).toBe(false);
  });
  it('projects sheet-qualified and mixed absolute references without rewriting text or structured/external references',()=>{
    const formula = (f:string)=>changes.formula(f,local);
    expect(formula('=SUM(A1:$E$7,$D3,E$4,B2:C3,$F:$G,$3:$4)')).toBe('=SUM(A1:$C$9,$B5,C$6,#REF!,$D:$E,$5:$6)');
    expect(formula("='담당자 O''Brien'!$D$4+데이터!A1+'다른 시트'!A1")).toBe("='담당자 O''Brien'!$B$6+데이터!B1+'다른 시트'!A1");
    expect(formula('=IF(D4="B4 ""C3""",LOG10(D4),T1[[#Data],[B4]])')).toBe('=IF(B6="B4 ""C3""",LOG10(B6),T1[[#Data],[B4]])');
    expect(formula("=[1]데이터!A4+'[other.xlsx]데이터'!A4+XFE4+name_D4+가D4")).toBe("=[1]데이터!A4+'[other.xlsx]데이터'!A4+XFE4+name_D4+가D4");
    expect(formula('=SUM(A1:A1048576,F8:D4,A:A,2:3,1:1048576)')).toBe('=SUM(A1:A1048576,D10:B6,A:A,2:5,1:1048576)');
    expect(canonicalFormula("='데이터'!$A$4")).toBe(canonicalFormula('=데이터!$A$4'));
    expect(canonicalFormula("='데이터'!$D$3:$D$3")).toBe(canonicalFormula('=데이터!$D$3'));
    expect(canonicalFormula('=$D3:D$3')).toBe('=$D3:D$3');
    expect(formula('=SUM(첫장:데이터!A1)+데이터!A1')).toBe('=SUM(첫장:데이터!A1)+데이터!B1');
    expect(copyFormula('=A4*$B4+D$1+$E$6+[@A4]',2,1)).toBe('=B6*$B6+E$1+$E$6+[@A4]');
  });
  it('requires an ordered history on known sheets and valid coordinates',()=>{
    for(const edit of [{sheetId:'missing'},{count:0},{at:-1},{at:1001},{axis:'diagonal'},{kind:'replace'},{kind:'delete',count:999}]) {
      expect(()=>new WorkbookEdits([sheet],[{...edits[0],...edit} as AxisEdit])).toThrow('행·열 변경 기록');
    }
  });
});

describe('Excel worksheet-only function names (#8643)', () => {
  it('adds both prefixes once for nested functions and mixed imports', () => {
    const exported = '_xlfn._xlws.SORT(_xlfn._xlws.FILTER(B1:B3,B1:B3>1))';
    for (const f of ['=sort(filter(B1:B3,B1:B3>1))','=SORT(_xlfn.FILTER(B1:B3,B1:B3>1))',exported]) {
      expect(packageCellFormula(f)).toBe(exported);
    }
    expect(packageCellFormula('=@_xlws.SORT (A1:A3)')).toBe('@_xlfn._xlws.SORT (A1:A3)');
  });
  it('respects sheet names, literals, structured references, other functions and user names', () => {
    for (const f of [
      '"SORT(FILTER(A1))"&"a""FILTER("', "'FILTER(''SORT('!B5+'SORT('!금액", '표1[[#Headers],[FILTER(]]',
      '_xlfn.SORTBY(C4:C8,B4:B8)', '직원SORT(A1)+custom.FILTER(B2)+[old.xlsx]연락처!SORT(C3)',
    ]) expect(packageCellFormula('='+f)).toBe(f);
  });
});
