// Explicit local file import only. No formula evaluation or external data requests.
import * as XLSX from 'xlsx';
import {unzipSync} from 'fflate';
import type {SheetData} from './table';

self.onmessage=async(event:MessageEvent<File>)=>{
  try{
    const bytes=new Uint8Array(await event.data.arrayBuffer());
    let size=0,count=0;
    const names=new Set<string>();
    unzipSync(bytes,{filter:item=>{
      size+=item.originalSize;
      if(++count>5000||size>64*1024*1024||item.originalSize>24*1024*1024||names.has(item.name))
        throw Error('통합 문서의 크기나 구조를 확인하세요. 필요한 표만 복사해서 붙여 넣을 수도 있습니다.');
      names.add(item.name);return false;
    }});
    if(!names.has('xl/workbook.xml'))throw Error('일반 XLSX 문서를 선택하세요.');
    const book=XLSX.read(bytes,{type:'array',sheetRows:5002,cellHTML:false,cellFormula:false,cellStyles:true,cellText:true,bookVBA:false});
    const sheets:SheetData[]=[];
    let used=0;
    for(let i=0;i<book.SheetNames.length;i++){
      if(book.Workbook?.Sheets?.[i]?.Hidden)continue;
      const name=book.SheetNames[i],ws=book.Sheets[name];
      if(!ws?.['!ref'])continue;
      const r=XLSX.utils.decode_range(ws['!fullref']||ws['!ref']);
      if(r.e.r>5000||r.e.c-r.s.c>=100){
        sheets.push({name,cells:[],error:'시트가 큽니다. 엑셀에서 필요한 범위만 선택해서 붙여 넣으세요.'});
        continue;
      }
      const cells=XLSX.utils.sheet_to_json<string[]>(ws,{raw:false,header:1,blankrows:false,defval:'',skipHidden:true});
      used+=JSON.stringify(cells).length;
      if(used>4*1024*1024)throw Error('시트 데이터가 너무 큽니다. 필요한 표만 복사해 주세요.');
      if(cells.length>1)sheets.push({name,cells});
    }
    if(!sheets.length)throw Error('열 제목과 데이터가 있는 시트를 찾지 못했습니다.');
    self.postMessage({sheets});
  }catch(error){self.postMessage({error:error instanceof Error?error.message:'통합 문서를 열 수 없습니다.'});}
};
