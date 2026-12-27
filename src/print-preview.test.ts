import {describe,expect,it} from 'vitest';
import {paperLabel,previewHtml,previewScale} from './print-preview';

describe('print preview isolation',()=>{
  it('fits oversized and mixed sheets within a small screen and labels the actual paper',()=>{
    const doc={html:'',page:{width:210,height:297},pages:[{width:210,height:297},{width:297,height:210}]};
    const scale=previewScale(doc,'fit',390,600);
    expect(297*96/25.4*scale).toBeLessThanOrEqual(390-47);
    expect(previewScale(doc,'width',1100,575)).toBeGreaterThan(previewScale(doc,'fit',1100,575));
    expect(previewScale(doc,'1',390,600)).toBe(1);
    expect(paperLabel(doc.page)).toBe('A4 세로 · 210 × 297 mm');
    expect(paperLabel(doc.pages[1])).toBe('A4 가로 · 297 × 210 mm');
    expect(paperLabel({width:338.66666667,height:190.5})).toBe('가로 · 338.7 × 190.5 mm');
  });
  it('keeps workbook sections separate in the preview without adding print rules',()=>{
    const html='<section>시트 1</section><section>시트 2</section>';
    const preview=previewHtml({html,page:{width:210,height:297,marginLeft:12}},1,true);
    expect(preview).toContain('body>section{');
    expect(preview).toContain('padding:0mm 0mm 0mm 12mm');
    expect(preview).not.toContain('@page');
  });
  it('keeps print sizing unchanged while adding bounded screen-only paper dimensions',()=>{
    const original='<html><head><style>@page{size:A4 landscape;margin:12mm}</style></head><body><p>문서 내용</p></body></html>';
    const result=previewHtml({html:original,page:{width:297,height:210,marginTop:12,marginRight:12,marginBottom:12,marginLeft:12}},.75);
    expect(result).toContain('@page{size:A4 landscape;margin:12mm}');
    expect(result).toContain('@media screen{');expect(result).toContain('width:297mm');expect(result).toContain('zoom:0.75');
    expect(new DOMParser().parseFromString(result,'text/html').querySelector('p')!.textContent).toBe('문서 내용');
    expect(original).not.toContain('@media screen');
  });
  it('rejects malformed page dimensions and bounds screen padding and zoom',()=>{
    expect(()=>previewHtml({html:'<p>x</p>',page:{width:NaN,height:297}})).toThrow('용지');
    const result=previewHtml({html:'<p>x</p>',page:{width:210,height:297,marginTop:Infinity,marginBottom:-2}},99);
    expect(result).toContain('zoom:1.5');expect(result).not.toContain('Infinity');expect(result).toContain('padding:0mm 0mm 0mm 0mm');
  });
  it('shows a fixed print footer after the body in the continuous preview',()=>{
    const html='<header class="document-header">머리말</header><footer class="document-footer">꼬리말</footer><main>본문</main>';
    const result=new DOMParser().parseFromString(previewHtml({html,page:{width:210,height:297}}),'text/html');
    expect(result.body.textContent).toBe('머리말본문꼬리말');
  });
  it('uses the widest physical sheet for screen preview without rewriting page sizes',()=>{
    const html='<main><section class="officer-print-page" style="width:210mm;height:297mm">세로</section><section class="officer-print-page" style="width:297mm;height:210mm">가로</section></main>';
    const result=previewHtml({html,page:{width:210,height:297},pages:[{width:210,height:297},{width:297,height:210}]});
    expect(result).toContain('body{width:297mm');
    const doc=new DOMParser().parseFromString(result,'text/html');
    expect(Array.from(doc.querySelectorAll<HTMLElement>('section')).map(p=>[p.style.width,p.style.height])).toEqual([['210mm','297mm'],['297mm','210mm']]);
    expect(()=>previewHtml({html,page:{width:210,height:297},pages:[{width:NaN,height:210}]})).toThrow('용지');
  });
});

it('keeps individually paginated sheets and their footers together',()=>{
  const html='<html><head><style>@page{margin:0}</style></head><body><main><section class="officer-print-page"><div>첫 쪽</div><div class="document-footer">1</div></section><section class="officer-print-page"><div>둘째 쪽</div><div class="document-footer">2</div></section></main></body></html>';
  const result=previewHtml({html,page:{width:210,height:297},pageCount:2},.75);
  const doc=new DOMParser().parseFromString(result,'text/html');
  expect(doc.querySelectorAll('.officer-print-page')).toHaveLength(2);
  expect(doc.querySelectorAll('.officer-print-page>.document-footer')).toHaveLength(2);
  expect(result).not.toContain('position:static!important');
  expect(result).toContain('@page{margin:0}');
  expect(result).toContain('padding:0;background:transparent');
});
