// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import init, { HwpDocument } from './core/rhwp.js';
import JSZip from 'jszip';
import { CFB } from 'xlsx';
import { assertEditableHwp } from './studio/src/officer-protection';
import { consumeWasmDocumentExport, parseContentLossReport } from './studio/src/core/export-content-loss';

beforeAll(async () => { await init({ module_or_path: readFileSync(new URL('./core/rhwp_bg.wasm', import.meta.url)) }); });
function blank() { const document=HwpDocument.createEmpty(); document.createBlankDocument(); return document; }
function exportBytes(document:HwpDocument,format:'hwp'|'hwpx') { return consumeWasmDocumentExport(format==='hwpx'?document.exportHwpxWithReport():document.exportHwpWithReport()); }
function headerOffset(bytes:Uint8Array) { const needle=new TextEncoder().encode('HWP Document File'); for(let at=0;at<=bytes.length-40;at++)if(needle.every((value,index)=>bytes[at+index]===value))return at; throw new Error('test FileHeader missing'); }

// Generated from the pinned upstream parser's Hwp3DocInfo/Hwp3ParaInfo layouts.
// This fixture contains only our ASCII label; no customer or upstream sample data.
function legacyFixture() {
  const label='Officer HWP3 fixture', bytes=new Uint8Array(30+128+1008+16+43+label.length*2+43), view=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05'));
  view.setUint16(36,21047,true); view.setUint16(38,14882,true);
  for(const offset of [40,42,44,46])view.setUint16(offset,1417,true);
  const paragraph=30+128+1008+16; bytes[paragraph]=1; view.setUint16(paragraph+1,label.length,true); view.setUint16(paragraph+12,250,true);
  for(let i=0;i<label.length;i++)view.setUint16(paragraph+43+i*2,label.charCodeAt(i),true);
  return bytes;
}

describe('pinned HWP WASM 실제 저장·재열기',()=>{
  it('새 문서와 HWPX에서 변환한 문서에 예전 작성자와 링크 경로를 남기지 않는다',async()=>{
    const document=blank();
    try {
      const hwpx=exportBytes(document,'hwpx').bytes;
      const archive=await JSZip.loadAsync(hwpx);
      const metadata=await archive.file('Contents/content.hpf')!.async('string');
      expect(metadata).toMatch(/name="creator"[^>]*>rhwp<\/opf:meta>/);
      const converted=new HwpDocument(hwpx);
      try {
        for(const source of [document,converted]){
          const bytes=exportBytes(source,'hwp').bytes;
          const streams: {name:string,content:Buffer}[]=CFB.read(Buffer.from(bytes),{type:'buffer'}).FileIndex;
          const link=streams.find(f=>f.name==='_LinkDoc')!.content;
          expect(link.length).toBeGreaterThan(0);
          expect(link.some(Boolean)).toBe(false);
          const summary=Buffer.from(streams.find(f=>f.name.endsWith('HwpSummaryInformation'))!.content);
          const start=summary.readUInt32LE(44);
          const fields=new Map<number,number>();
          for(let i=0;i<summary.readUInt32LE(start+4);i++){
            const offset=start+8+i*8;
            fields.set(summary.readUInt32LE(offset),start+summary.readUInt32LE(offset+4));
          }
          for(const id of [4,8,9,20]){
            const pos=fields.get(id)!;
            expect(summary.readUInt32LE(pos)).toBe(31);
            expect(summary.readUInt32LE(pos+4)).toBe(1);
            expect(summary.readUInt16LE(pos+8)).toBe(0);
          }
          for(const id of [11,12,13]){
            const pos=fields.get(id)!;
            expect(summary.readUInt32LE(pos)).toBe(64);
            expect(summary.readBigUInt64LE(pos+4)).toBe(0n);
          }
        }
      } finally { converted.free(); }
    } finally { document.free(); }
  });
  it('직접 생성한 HWP3를 열고 편집하여 HWP5로 손실 없이 저장한다',async()=>{
    const bytes=legacyFixture(); await expect(assertEditableHwp(bytes,'legacy.hwp')).resolves.toBeUndefined();
    const document=new HwpDocument(bytes);
    try {
      expect(JSON.parse(document.getTextFileUnicode())).toContain('Officer HWP3 fixture');
      document.insertText(0,0,0,'편집 ');
      const artifact=exportBytes(document,'hwp'); expect(artifact.contentLoss.count).toBe(0);
      expect(Array.from(artifact.bytes.slice(0,8))).toEqual([208,207,17,224,161,177,26,225]);
      const reopened=new HwpDocument(artifact.bytes);
      try { expect(JSON.parse(reopened.getTextFileUnicode())).toContain('편집 Officer HWP3 fixture'); } finally { reopened.free(); }
      bytes[126]=1; await expect(assertEditableHwp(bytes,'locked.hwp')).rejects.toThrow('보호된 문서');
    } finally { document.free(); }
  });
  it.each(['hwp','hwpx'] as const)('%s 이미지 개체와 실제 PNG 바이트가 재열기까지 유지된다',format=>{
    const document=blank(), png=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWBQAAAAASUVORK5CYII=','base64'));
    try {
      document.insertPicture(0,0,0,'[]',png,7200,7200,1,1,'png','Officer test pixel');
      const artifact=exportBytes(document,format); expect(artifact.contentLoss.count).toBe(0);
      const reopened=new HwpDocument(artifact.bytes);
      try { expect(JSON.parse(reopened.getControls()).some((control:{ctrlId:string})=>control.ctrlId==='gso')).toBe(true); expect(reopened.renderPageSvg(0)).toContain('data:image/png;base64,'); expect(exportBytes(reopened,format).contentLoss.count).toBe(0); } finally { reopened.free(); }
    } finally { document.free(); }
  });
  it.each(['hwp','hwpx'] as const)('%s 본문과 표에서 한글 찾아 바꾸기는 원래 글자 범위만 편집한다',format=>{
    const doc=blank(), phrase='닭값', parts=[phrase.normalize('NFD'),'닭값',phrase];
    const value='앞😀'+parts.join('·')+' 뒤';
    try{
      doc.insertText(0,0,0,value);
      const table=JSON.parse(doc.createTable(0,0,[...value].length,2,2));
      doc.insertTextInCell(0,table.paraIdx,table.controlIdx,0,0,0,value);
      for(const query of parts){
        const hits=JSON.parse(doc.searchAllText(query,true,true));
        expect(hits.map((h:{charOffset:number;length:number})=>[h.charOffset,h.length])).toEqual([[2,6],[9,4],[14,2],[2,6],[9,4],[14,2]]);
      }
      expect(JSON.parse(doc.searchAllText('다',true,true))).toEqual([]);
      expect(JSON.parse(doc.replaceAll(phrase,'닭값(수정)',true))).toMatchObject({ok:true,count:6});
      const expected='앞😀닭값(수정)·닭값(수정)·닭값(수정) 뒤';
      const saved=exportBytes(doc,format);
      const opened=new HwpDocument(saved.bytes);
      try{expect(JSON.parse(opened.getTextFileUnicode()).split(expected)).toHaveLength(3);}
      finally{opened.free();}
    }finally{doc.free();}
  });
  it('모두 바꾸기에서 겹쳐 찾은 문자 뒤의 내용을 지우지 않는다',()=>{
    const doc=blank();
    try{
      doc.insertText(0,0,0,'앞가가가뒤');
      expect(JSON.parse(doc.replaceAll('가가','나',false))).toMatchObject({ok:true,count:1});
      expect(JSON.parse(doc.getTextFileUnicode())).toContain('앞나가뒤');
    }finally{doc.free();}
  });
  it.each(['hwp','hwpx'] as const)('%s 분리형 한글은 화면 폭과 글꼴을 맞추면서 표 셀과 본문 원문을 유지한다',format=>{
    const text='한글 닭값 꽃잎 읽기';
    function inspect(value:string) {
      const doc=blank();
      try{
        doc.insertText(0,0,0,value);
        const table=JSON.parse(doc.createTable(0,0,value.length,2,2));
        doc.insertTextInCell(0,table.paraIdx,table.controlIdx,0,0,0,value);
        const saved=exportBytes(doc,format);
        expect(saved.contentLoss.count).toBe(0);
        const opened=new HwpDocument(saved.bytes);
        try{
          expect(JSON.parse(opened.getTextFileUnicode()).split(value)).toHaveLength(3);
          const svg=opened.renderPageSvg(0);
          const glyphs=Array.from(svg.matchAll(/<text\b([^>]*)>([^<]+)<\/text>/g),([,attrs,ch])=>({
            ch, x:Number(attrs.match(/\bx="([^"]+)"/)?.[1]), font:attrs.match(/font-family="([^"]+)"/)?.[1],
          }));
          expect(glyphs.map(g=>g.ch).join('').replace(/\s/g,'')).toContain('한글닭값꽃잎읽기');
          return glyphs;
        }finally{opened.free();}
      }finally{doc.free();}
    }
    const normal=inspect(text);
    for(const variant of [text.normalize('NFD'),text.replace('닭값','닭값')]){
      const projected=inspect(variant);
      expect(projected.map(g=>g.ch)).toEqual(normal.map(g=>g.ch));
      expect(projected.map(g=>g.font)).toEqual(normal.map(g=>g.font));
      projected.forEach((glyph,i)=>expect(glyph.x).toBeCloseTo(normal[i].x,1));
    }
  });
  it.each(['hwp','hwpx'] as const)('%s 자모가 서식 경계나 양쪽 정렬 줄 안에 있어도 같은 음절을 배치한다',format=>{
    function inspect(value:string,styled=0) {
      const doc=blank();
      try{
        doc.insertText(0,0,0,value);
        if(styled)doc.applyCharFormat(0,0,0,styled,JSON.stringify({bold:true,fontSize:1200}));
        const table=JSON.parse(doc.createTable(0,0,value.length,2,2));
        doc.insertTextInCell(0,table.paraIdx,table.controlIdx,0,0,0,value);
        const result=exportBytes(doc,format);
        expect(result.contentLoss.count).toBe(0);
        const opened=new HwpDocument(result.bytes);
        try{
          expect(JSON.parse(opened.getTextFileUnicode()).split(value)).toHaveLength(3);
          const svg=opened.renderPageSvg(0);
          return Array.from(svg.matchAll(/<text\b([^>]*)>([^<]+)<\/text>/g),([,attrs,ch])=>[
            ch,...['x','y','font-size'].map(attr=>Number(attrs.match(new RegExp('\\b'+attr+'="([^"]+)"'))?.[1]).toFixed(2)),
          ]);
        }finally{opened.free();}
      }finally{doc.free();}
    }
    const short='닭값 한글';
    const base=inspect(short,1);
    expect(base.map(g=>g[0]).join('')).toBe('닭값한글닭값한글');
    for(const span of [1,2,3])expect(inspect(short.normalize('NFD'),span)).toEqual(base);
    for(const input of ['닭값한글읽기','한글 닭값 꽃잎 읽기 ','서울·한글(한글) 보기! ','부산 TEST 2026년 A호관. ']){
      const text=input.repeat(8).trim(),glyphs=inspect(text);
      expect(glyphs.length).toBeGreaterThan(70);
      expect(inspect(text.normalize('NFD'))).toEqual(glyphs);
    }
  });
  it.each(['hwp','hwpx'] as const)('%s 글자·서식·표 편집이 실제 WithReport 출력과 재열기에서 유지된다',async format=>{
    const document=blank();
    try{
      document.insertText(0,0,0,'한글 프로젝트 견적');
      document.applyCharFormat(0,0,0,2,JSON.stringify({bold:true,fontSize:1200}));
      const table=JSON.parse(document.createTable(0,0,10,2,2));
      document.insertTextInCell(0,table.paraIdx,table.controlIdx,0,0,0,'개발비 3,600,000원');
      const artifact=exportBytes(document,format);
      expect(artifact.contentLoss).toMatchObject({count:0,losses:[],outputFormat:format});
      await expect(assertEditableHwp(artifact.bytes,`견적.${format}`)).resolves.toBeUndefined();
      const reopened=new HwpDocument(artifact.bytes);
      try{
        expect(JSON.parse(reopened.getTextFileUnicode())).toContain('한글 프로젝트 견적');
        expect(JSON.parse(reopened.getTextFileUnicode())).toContain('개발비 3,600,000원');
        expect(JSON.parse(reopened.getCharPropertiesAt(0,0,1))).toMatchObject({bold:true,fontSize:1200});
        const control=JSON.parse(reopened.getControls()).find((value:{ctrlId:string})=>value.ctrlId==='tbl');
        expect(control).toBeTruthy();
        expect(JSON.parse(reopened.getTableDimensions(0,control.para,control.controlIndex))).toMatchObject({rowCount:2,colCount:2,cellCount:4});
        expect(exportBytes(reopened,format).contentLoss.count).toBe(0);
      }finally{reopened.free();}
    }finally{document.free();}
  });
  it.each([0x2,0x4,0x10,0x80,0x100,0x200,0x400])('CFB FileHeader의 보호 플래그 0x%s를 원본 파싱 전에 거부한다',async flag=>{
    const document=blank();try{
      const bytes=exportBytes(document,'hwp').bytes,offset=headerOffset(bytes)+36,view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      view.setUint32(offset,view.getUint32(offset,true)|flag,true);
      await expect(assertEditableHwp(bytes,'protected.hwp')).rejects.toThrow('보호된 문서');
    }finally{document.free();}
  });
  it('실제 엔진으로 암호화한 HWP를 평문 편집 경로에 넘기지 않는다',async()=>{
    const document=blank();try{
      const bytes=document.exportHwpWithPassword('fixture-only-password');
      await expect(assertEditableHwp(bytes,'password.hwp')).rejects.toThrow('보호된 문서');
    }finally{document.free();}
  });
  it.each(['META-INF/encryption.xml','META-INF/signatures.xml','rights.xml'])('HWPX의 %s 보안 정보를 거부한다',async path=>{
    const document=blank();try{
      const zip=await JSZip.loadAsync(exportBytes(document,'hwpx').bytes);zip.file(path,'<protection/>');
      await expect(assertEditableHwp(await zip.generateAsync({type:'uint8array'}),'protected.hwpx')).rejects.toThrow('보호된 문서');
    }finally{document.free();}
  });
  it('파일명은 manifest여도 encryption-data가 있으면 거부한다',async()=>{
    const zip=new JSZip();zip.file('META-INF/manifest.xml','<manifest><encryption-data/></manifest>');
    await expect(assertEditableHwp(await zip.generateAsync({type:'uint8array'}),'protected.hwpx')).rejects.toThrow('보호된 문서');
  });
  it('깨진 CFB 포인터·잘못된 서명은 안전하게 거부한다',async()=>{
    const bytes=new Uint8Array(512);bytes.set([208,207,17,224,161,177,26,225]);
    await expect(assertEditableHwp(bytes,'broken.hwp')).rejects.toThrow();
    await expect(assertEditableHwp(new Uint8Array([1,2,3]),'fake.hwpx')).rejects.toThrow('파일이 아닙니다');
  });
  it('내용 손실 보고의 수·항목 불일치와 구버전 스키마를 거부한다',()=>{
    expect(()=>parseContentLossReport({schemaVersion:1,outputFormat:'hwp',count:1,losses:[]})).toThrow('올바르지');
    expect(()=>parseContentLossReport({schemaVersion:0,outputFormat:'hwp',count:0,losses:[]})).toThrow('형식');
  });
});

describe('표 수식 쓰기 · rhwp #9683',()=>{
  it('필수 주소가 없거나 잘못된 JSON이면 첫 번째 셀을 덮어쓰지 않는다',()=>{
    const doc=blank();
    try{
      const {paraIdx,controlIdx}=JSON.parse(doc.createTable(0,0,0,1,3));
      const values=()=>[0,1,2].map(i=>doc.getTextInCell(0,paraIdx,controlIdx,i,0,0,32));
      ['유지','23','19'].forEach((v,i)=>doc.insertTextInCell(0,paraIdx,controlIdx,i,0,0,v));
      const data={sectionIdx:0,parentParaIdx:paraIdx,controlIdx,targetRow:0,targetCol:0,formula:'=SUM(B1:C1)'};
      const original=values();
      expect(original).toEqual(['유지','23','19']);
      const bad=Object.keys(data).map(k=>({...data,[k]:undefined,writeResult:true}));
      for(const wrong of [...bad,...[null,-1,1.1,2**32,'0',true,{},[]].map(targetCol=>({...data,targetCol,writeResult:true})),
          {...data,writeResult:1},{...data,formula:12,writeResult:true},
          {...data,targetCol:undefined,metadata:{targetCol:0},writeResult:true},Object.values(data),[]]){
        let failed=false;
        try{doc.evaluateTableFormulaEx(JSON.stringify(wrong));}catch{failed=true;}
        expect(values()).toEqual(original);
        expect(failed).toBe(true);
      }
      const calculate=(args:object)=>JSON.parse(doc.evaluateTableFormulaEx(JSON.stringify(args)));
      expect(calculate(data).ok).toBe(true);expect(values()).toEqual(original);
      expect(calculate({...data,writeResult:true}).ok).toBe(true);
      expect(values()).toEqual(['42','23','19']);
    }finally{doc.free();}
  });
});

describe('표와 셀의 부분 서식 저장', () => {
  const line = {type: 1, width: 15, color: '#114466'};
  function tableIndex(doc: HwpDocument) {
    const controls: {ctrlId: string; controlIndex: number}[] = JSON.parse(doc.getControls());
    const table = controls.find(item => item.ctrlId === 'tbl');
    if (!table) throw new Error('첫 문단의 표가 없습니다.');
    return table.controlIndex;
  }
  it.each(['gradient', 'image'])('쪽과 셀에 쓰인 %s의 실데이터를 HWPX와 HWP로 다시 연다', async type => {
    const doc = blank();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWBQAAAAASUVORK5CYII=', 'base64');
    try {
      doc.createTable(0, 0, 0, 1, 1);
      const zip = await JSZip.loadAsync(doc.exportHwpx());
      const header = await zip.file('Contents/header.xml')!.async('string');
      const fill = type === 'image'
        ? '<hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush>'
        : '<hc:gradation type="LINEAR" angle="30" centerX="50" centerY="50" step="10" stepCenter="50" alpha="0"><hc:color value="#FF8800"/><hc:color value="#2255DD"/></hc:gradation>';
      zip.file('Contents/header.xml', header.replace(/<hc:fillBrush>.*?<\/hc:fillBrush>/gs, '')
        .replaceAll('</hh:borderFill>', `<hc:fillBrush>${fill}</hc:fillBrush></hh:borderFill>`));
      if (type === 'image') {
        zip.file('BinData/image1.png', png);
        const manifest = await zip.file('Contents/content.hpf')!.async('string');
        zip.file('Contents/content.hpf', manifest.replace('</opf:manifest>',
          '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'));
      }
      const fromXml = new HwpDocument(await zip.generateAsync({type: 'uint8array'}));
      try {
        const ci = tableIndex(fromXml);
        const settings = JSON.parse(fromXml.getPageBorderFill(0));
        expect(settings.fillType).toBe(type);
        fromXml.setPageBorderFill(0, JSON.stringify({...settings, borderTop: line}));
        fromXml.setCellProperties(0, 0, ci, 0, JSON.stringify({borderBottom: line}));
        for (const format of ['hwpx', 'hwp'] as const) {
          const reopened = new HwpDocument(exportBytes(fromXml, format).bytes);
          try {
            expect(JSON.parse(reopened.getPageBorderFill(0))).toMatchObject({fillType: type, borderTop: line});
            expect(JSON.parse(reopened.getCellOwnProperties(0, 0, tableIndex(reopened), 0))).toMatchObject({fillType: type, borderBottom: line});
            if (type === 'image') {
              expect(reopened.renderPageSvg(0)).toContain(`data:image/png;base64,${png.toString('base64')}`);
            } else {
              const roundtrip = await JSZip.loadAsync(reopened.exportHwpx());
              const xml = await roundtrip.file('Contents/header.xml')!.async('string');
              expect(xml).toContain('<hc:color value="#FF8800"/><hc:color value="#2255DD"/>');
              expect(xml).toContain('angle="30"');
            }
          } finally { reopened.free(); }
        }
      } finally { fromXml.free(); }
    } finally { doc.free(); }
  });
  it.each(['hwpx', 'hwp'] as const)('표 오른쪽 선을 바꿔도 각 셀의 채우기와 대각선을 보존한다 (%s)', format => {
    const doc = blank();
    try {
      doc.createTable(0, 0, 0, 1, 2);
      const ci = tableIndex(doc);
      const changes = [
        {fillType: 'solid', fillColor: '#fcf111', patternType: 0, patternColor: '#543210'},
        {fillType: 'solid', fillColor: '#1256ad', patternType: -1, diagonalSlash: 2, diagonalLine: 1, diagonalWidth: 12},
      ];
      changes.forEach((patch, i) => doc.setCellProperties(0, 0, ci, i, JSON.stringify(patch)));
      doc.setTableProperties(0, 0, ci, JSON.stringify({borderRight: line}));
      const verify = (d: HwpDocument) => {
        const table = tableIndex(d);
        expect(JSON.parse(d.getTableProperties(0, 0, table)).borderRight).toEqual(line);
        changes.forEach((p, i) => expect(JSON.parse(d.getCellOwnProperties(0, 0, table, i))).toMatchObject({...p, borderRight: line}));
      };
      verify(doc);
      const reloaded = new HwpDocument(exportBytes(doc, format).bytes);
      try { verify(reloaded); } finally { reloaded.free(); }
      doc.setTableProperties(0, 0, ci, JSON.stringify({borderLeft: line, fillType: 'solid', fillColor: '#11ff44', patternType: -1}));
      expect(JSON.parse(doc.getCellOwnProperties(0, 0, ci, 1))).toMatchObject({fillColor: '#11ff44', diagonalWidth: 12, borderRight: line, borderLeft: line});
    } finally { doc.free(); }
  });
});

