// Exercise the signed CLI via the same MCP transport as the existing tests.
// All input, modified files, and independent negative cases use a private root.
import {readFile,writeFile} from 'node:fs/promises';
import {strFromU8,strToU8,unzipSync,zipSync} from 'fflate';

export async function checkBrief({server,check,same,absent,file,inMemory}){
  const {call,request}=server;
  const input={
    title:'영업 & 운영',period:'11월',unit:'만 원',
    rows:[{label:'서울',target:500,actual:420},{label:'춘천',target:200,actual:240},{label:'부산',target:0,actual:-10}],
    comment:'검수 전',source:'<모의> 집계',actions:[{task:'재고 대조',owner:'운영팀',due:'월요일'}]
  };
  const adjustments=[{label:'서울'.normalize('NFD'),expectedActual:420,actual:530}];
  const objects=async path=>call('read',{path,objects:true,limit:64});
  const parts=async path=>unzipSync(await readFile(file(path)));
  const xml=(data,key)=>strFromU8(data[key]);
  const denied=async(tool,args)=>{await call(tool,args,false);await absent(args.output);};
  for(const type of ['xlsx','pptx','docx']){
    const path='초안.'+type,output='결산.'+type;
    const initial=await call('brief',{...input,output:path});
    same(initial.actual,650);same(initial.gap,-50);same(initial.rate,650/700);
    const before=await readFile(file(path));
    const changed=await call('revise',{path,output,changes:adjustments,comment:'검수 완료',chart:'bar',theme:'plum'});
    same(changed.previous.actual,650);same(changed.actual,760);same(changed.gap,60);
    same(before,await readFile(file(path)));
    const result=await objects(output),o=result.objects;
    same(o.tableCount,type==='xlsx'?1:2);same(o.chartCount,1);
    same(result.brief.actual,760);same(result.brief.editable,true);
    same(o.charts[0].type,'bar');
    same(o.charts[0].series[1].val.values,['530','240','-10']);
    same(o.charts[0].series[1].cat.values,['서울','춘천','부산']);
    const files=await parts(output);
    if(type==='pptx'){
      const key='ppt/theme/theme1.xml',old=unzipSync(before),legacy='이전버전.pptx';
      const current=xml(old,key);
      same(current.match(/name="Folio"/g)?.length,4);
      const previous=current.replaceAll('name="Folio"','name="Officer"');
      old[key]=strToU8(previous);
      await writeFile(file(legacy),zipSync(old));
      const revised=await call('revise',{path:legacy,output:'이전버전-결산.pptx',changes:adjustments});
      same(revised.actual,760);
      same(xml(await parts(revised.output),key),previous);
      same((await objects(revised.output)).objects.charts[0].series[1].val.values[0],'530');
      const custom=previous.replace('162936','162937');
      check(custom!==previous,'custom theme fixture');
      await writeFile(file('사용자테마.pptx'),zipSync({...old,[key]:strToU8(custom)}));
      await denied('revise',{path:'사용자테마.pptx',output:'테마손실.pptx',changes:adjustments});
    }
    if(type==='xlsx'){
      const sheet=xml(files,'xl/worksheets/sheet1.xml');
      for(const tag of ['<pane ySplit="6"','<conditionalFormatting','<f>SUM(D7:D9)</f><v>760</v>','<f>IF(C9=0,','<v>530</v>'])check(sheet.includes(tag),tag);
      check(xml(files,'xl/tables/table1.xml').includes('ref="B6:F9"'),'native table');
      const edit=await call('sheet',{path,output:'셀수정.xlsx',start:'D7',values:[[530]]});
      same(edit.actual,760);same((await objects('셀수정.xlsx')).objects.charts[0].series[1].val.values[0],'530');
      await denied('sheet',{path,start:'E7',values:[[0]],output:'수식훼손.xlsx'});
      const pdf=await call('convert',{path:output,output:'실적표.pdf'});
      same(pdf.pages,1);check((await call('read',{path:pdf.output})).text.includes('서울'),'Korean PDF');
    }else{
      const book=unzipSync(files[(type==='pptx'?'ppt':'word')+'/embeddings/data1.xlsx']);
      const data=xml(book,'xl/worksheets/sheet1.xml');
      check(data.includes('r="C2"')&&data.includes('<v>530</v>'),'editable chart backing data');
      same(o.tables[0].rows[1][2],'530');
      same(o.tables[0].rows[3][4],'—');
      const cells=[{table:1,row:2,column:3,expected:'420',value:'530'},{table:2,row:2,column:2,expected:'운영팀',value:'정산팀'}];
      const edited=await call('table_edit',{path,output:'개별셀.'+type,cells});
      same(edited.actual,760);same((await objects(edited.output)).objects.tables[1].rows[1][1],'정산팀');
      await denied('table_edit',{path:edited.output,output:'중복.'+type,cells});
      await denied('table_edit',{path,output:'계산열.'+type,cells:[{...cells[0],column:4,expected:'-80'}]});
      const tagged=await call('replace',{path:output,output:'보고서 교정.'+type,find:'춘천',replace:'홍천',expectedCount:1});
      same((await objects(tagged.output)).objects.charts[0].series[0].cat.values[1],'홍천');
    }
    await inMemory(request,output,460,type==='pptx'?2:1);
    if(type!=='xlsx'){
      const pdf=await call('convert',{path:output,output:type+'보고.pdf'});
      same(pdf.renderer,'officer-brief');same(pdf.pages,type==='pptx'?4:1);
      const excerpt=(await call('read',{path:pdf.output})).text;
      for(const s of ['서울','530','춘천','240','운영팀','검수 완료'])check(excerpt.includes(s),'formatted PDF text '+s);
    }
    // Changing the number of rows also changes the ranges, totals, page
    // breaks and the number of embedded chart workbooks. Test both ways.
    const addRows=Array.from({length:7},(_,i)=>({label:'신규 '+i,target:100,actual:i+40}));
    const removeRows=[{label:'춘천',expectedTarget:200,expectedActual:240}];
    const order=[...addRows.map(r=>r.label),'부산','본점'];
    const revise={path,changes:[{label:'서울',newLabel:'본점'}],addRows,removeRows,order};
    const extra=await call('revise',{...revise,output:'추가.'+type});
    same(extra.rows,9);same(extra.actual,711);same(extra.target,1200);same(extra.charts,type==='xlsx'?1:2);
    const readExtra=await objects(extra.output);
    same(readExtra.objects.charts.at(-1).series[0].cat.values.at(-1),'본점');
    const undo=await call('revise',{path:extra.output,output:'복원.'+type,
      removeRows:addRows.map(({label,target,actual})=>({label,expectedTarget:target,expectedActual:actual})),
      changes:[{label:'본점',newLabel:'서울'}],addRows:[input.rows[1]],order:input.rows.map(r=>r.label)});
    same(undo.rows,3);same(undo.actual,650);same(undo.charts,1);same(await readFile(file(undo.output)),before);
    await denied('revise',{...revise,output:'순서오류.'+type,order:[...order.slice(1),'부산']});
    await denied('revise',{path,output:'값충돌.'+type,removeRows:[{...removeRows[0],expectedActual:243}]});
    await denied('revise',{path,output:'입력충돌.'+type,removeRows,changes:[{label:'춘천',actual:80}]});
    await denied('revise',{path,output:'누락.'+type,removeRows:[{label:'춘천'}]});
    await denied('revise',{path,output:'중복추가.'+type,addRows:[input.rows[1]]});
    await denied('revise',{path:output,output:'충돌.'+type,changes:adjustments});
    const copy='추가정보.'+type;
    await writeFile(file(copy),zipSync({...files,'extension.xml':strToU8('<additional/>')}));
    await denied('revise',{path:copy,output:'정보손실.'+type,theme:'teal'});
    // Also test an ordinary unlinked table or chart with no layout marker.
    const normal='일반.'+type;
    delete files['docProps/custom.xml'];
    for(const part of ['_rels/.rels','[Content_Types].xml']){
      files[part]=strToU8(xml(files,part).replace(/<(?:Relationship|Override) [^<>]*docProps\/custom\.xml[^<>]*\/>/,''));
    }
    await writeFile(file(normal),zipSync(files));
    const updated='일반수정.'+type;
    if(type==='xlsx'){
      const edit=await call('sheet',{path:normal,output:updated,start:'D7',values:[[550]]});
      same(edit.chartsUpdated,1);
      same((await objects(updated)).objects.charts[0].series[1].val.values[0],'550');
      same(files['xl/styles.xml'],(await parts(updated))['xl/styles.xml']);
    }else{
      const cells=[{table:1,row:2,column:1,expected:'서울',value:'인천'}];
      await call('table_edit',{path:normal,output:updated,cells});
      const edited=await parts(updated);
      for(const k of Object.keys(files))if(k!==(type==='pptx'?'ppt/slides/slide3.xml':'word/document.xml'))same(edited[k],files[k],k);
      const {tables,charts}=(await objects(updated)).objects;
      same(tables[0].rows[1][0],'인천');same(charts[0].series[1].cat.values[0],'서울');
      await denied('table_edit',{path:normal,output:'중복변경.'+type,cells:[...cells,...cells]});
    }
  }
  const row={label:'='.concat('1+1'),target:0,actual:0.1+0.2};
  const shops=Array.from({length:8},(_,i)=>({label:'서울특별시영업지원직영점 '+i,target:1500,actual:i?i*100:-120}));
  const long=await call('brief',{...input,rows:shops,output:'긴이름.docx'});
  same(long.chart,'bar');
  const longSlide=await call('revise',{path:long.output,output:'긴이름.pptx',chart:'column'});
  same(longSlide.chart,'column');
  for(const source of [long,longSlide]){
    const pdf=await call('convert',{path:source.output,output:source.output+'.pdf'});
    const excerpt=(await call('read',{path:pdf.output})).text;
    check(excerpt.includes('서울특별시영업지원직영점')&&excerpt.includes('-120'),'long names, signed numbers');
  }
  const zero=await call('brief',{...input,rows:[row],output:'영점.xlsx'});
  same(zero.rate,null);same(zero.actual,.3);same((await objects(zero.output)).objects.charts[0].series[0].cat.values[0],'=1+1');
  await denied('brief',{...input,rows:[{...row,actual:0.001}],output:'반올림.xlsx'});
  await denied('brief',{...input,rows:[row,row],output:'중복.xlsx'});
  await denied('brief',{...input,rows:[{...row,target:-1}],output:'음수.xlsx'});
  await denied('brief',{...input,table:'셀수정.xlsx',output:'두원본.docx'});
  await denied('brief',{...input,title:'핵심\n내용',output:'개행제목.docx'});
  const table='실적입력.csv';
  await writeFile(file(table),'항목,목표,실적\n제작,"1,200",1234.56\n물류,100,96\n');
  const data={title:input.title,period:input.period,unit:input.unit};
  const csv=await call('brief',{...data,table,chart:'line',output:'원장.xlsx'});
  same(csv.actual,1330.56);
  const from=await call('brief',{...data,output:'원장.pptx',table:csv.output,sheet:csv.sheet,range:csv.dataRange});
  same(from.target,1300);same(from.actual,csv.actual);
  const doc=await call('revise',{path:csv.output,output:'원장.docx'});
  same(doc.chart,'line');same(doc.actual,csv.actual);
  const rows=Array.from({length:17},(_,i)=>({label:'사업장 '+(i+1),target:100,actual:i}));
  const many=await call('brief',{...input,rows,output:'사업장.pptx'});
  same(many.charts,3);same(many.slides,8);
  const large=await call('brief',{...input,rows:Array.from({length:60},(_,i)=>({label:'센터 '+i,target:500,actual:i+400})),output:'전체센터.xlsx'});
  const largeParts=await parts(large.output);
  const ranges=xml(largeParts,'xl/workbook.xml');
  check(ranges.includes("'실적'!$A$1:$G$26,'실적'!$A$27:$G$46,'실적'!$A$47:$G$66,'실적'!$A$67:$G$91"),'balanced table pages followed by intact total, chart and actions');
  check(ranges.includes('_xlnm.Print_Titles'),'repeated table header');
  const chartXML=xml(largeParts,'xl/charts/chart1.xml');
  check(chartXML.includes('<c:tickLblSkip')&&chartXML.includes('!$D$7:$D$66'),'thinning labels must not remove data points');
  const last=await call('revise',{path:large.output,changes:[{label:'센터 59',expectedActual:459,actual:559}],output:'마지막센터.xlsx'});
  same(last.actual,large.actual+100);
  const changed=await call('table_edit',{path:many.output,output:'다음쪽.pptx',cells:[{table:2,row:2,column:3,expected:'6',value:'26'}]});
  same(changed.actual,many.actual+20);
  await call('report',{output:'피벗원본.xlsx',title:'영업 금액',data:'항목\t금액\n온라인\t250\n방문\t470\n온라인\t60'});
  const pivot=await call('sheet',{path:'피벗원본.xlsx',sheet:'Sheet1',start:'B2',values:[[500]],output:'피벗보정.xlsx'});
  same(pivot.pivotsUpdated,1);same(pivot.chartsUpdated,1);
  const series=(await objects(pivot.output)).objects.charts[0].series[0];
  same(series.val.values[series.cat.values.indexOf('온라인')],'560');
  const more=await call('sheet',{path:pivot.output,sheet:'Sheet1',start:'A5',values:[['기타',105]],output:'피벗추가.xlsx'});
  same(more.addedRows,1);same((await objects(more.output)).objects.tables[0].range,'A1:B5');
  const source=await parts('피벗원본.xlsx');
  const tablePart='xl/tables/table1.xml',cache='xl/pivotCache/pivotCacheDefinition1.xml';
  const legacy={...source};
  for(const name of [tablePart,cache]){
    check(xml(source,name).includes('name="FolioData"'),'new reports use the Folio table');
    legacy[name]=strToU8(xml(source,name).replaceAll('FolioData','OfficerData'));
  }
  await writeFile(file('이전피벗.xlsx'),zipSync(legacy));
  const change={sheet:'Sheet1',start:'B2',values:[[500]]};
  const previous=await call('sheet',{...change,path:'이전피벗.xlsx',output:'이전보정.xlsx'});
  same(previous.pivotsUpdated,1);same(previous.chartsUpdated,1);
  const result=await parts(previous.output);
  for(const name of [tablePart,cache])check(xml(result,name).includes('name="OfficerData"'),'keep the legacy table reference');
  const oldSeries=(await objects(previous.output)).objects.charts[0].series[0];
  same(oldSeries.val.values[oldSeries.cat.values.indexOf('온라인')],'560');
  // An independently modified package must never be rebuilt from its data.
  const extra=strToU8('<additional/>');
  await writeFile(file('확장피벗.xlsx'),zipSync({...source,'extension.xml':extra}));
  const kept=await call('sheet',{...change,path:'확장피벗.xlsx',output:'확장보정.xlsx'});
  same(kept.pivotsUpdated,undefined);
  const preserved=await parts(kept.output);
  same(preserved['extension.xml'],extra);same(preserved[cache],source[cache]);
  console.log('Native XLSX, DOCX, PPTX reports, caches, revisions, targeted cells, Korean proofs and pivot refresh OK');
}
