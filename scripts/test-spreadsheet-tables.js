import JSZip from 'jszip';

async function xml(zip, part) {
  const doc = new DOMParser().parseFromString(await zip.file('xl/'+part+'.xml').async('string'),'application/xml');
  if (doc.querySelector('parsererror')) throw Error('Invalid XML in '+part);
  return doc;
}

export async function checkTableInsertion({bridge, api, wait, tableBytes}) {
  const sheet = () => api.getActiveWorkbook().getActiveSheet();
  let step=0;
  const inspect = async (expectedRange, expected) => {
    await api.getFormula().onCalculationResultApplied(5000);
    await wait(100);
    const values = sheet().getRange('C2:C'+(1+expected.length)).getValues().flat();
    step++;
    const saved = await bridge.export().catch(error=>{throw Error(`표 검증 ${step} (${expectedRange}) ${error.message}`);});
    const zip = await JSZip.loadAsync(saved.bytes);
    const table = await xml(zip,'tables/table1'), cells = await xml(zip,'worksheets/sheet1'), styles = await xml(zip,'styles');
    const cell = name => cells.querySelector('c[r="'+name+'"]');
    const format = name => styles.querySelector('cellXfs').children[Number(cell(name)?.getAttribute('s') || 0)]?.getAttribute('numFmtId');
    const formats = expected.map((_,i)=>format('C'+(i+2)));
    const validation = [...cells.querySelectorAll('dataValidation')].map(d=>d.getAttribute('sqref')).join(' ');
    const range = table.documentElement.getAttribute('ref');
    const template = table.querySelector('calculatedColumnFormula')?.textContent;
    const formulas = expected.map((_,i)=>cell('C'+(i+2))?.querySelector('f')?.textContent);
    const report = {range, template, formulas, formats, validation, values};
    if (JSON.stringify(values)!==JSON.stringify(expected) || range!==expectedRange ||
        template!=='B2*2' || formulas.some((v,i)=> v!=='B'+(i+2)+'*2') ||
        !formats[0] || formats[0]==='0' || new Set(formats).size!==1 ||
        validation!=='B2:B'+(1+expected.length)) throw Error('Table inheritance '+JSON.stringify(report));
    return {saved,report};
  };
  await bridge.load(new Uint8Array(tableBytes),'매출.xlsx');
  await inspect('A1:C4',[20,40,60]);
  // Follow Univer's keyboard path as well as facade writes. The validator
  // must accept the user's edit before expansion creates its own Undo step.
  const book=api.getActiveWorkbook();
  sheet().setActiveRange(sheet().getRange('A5'));
  if(!book.startEditing()) throw Error('Could not edit below the table');
  await wait(80);
  const model=window.__officerTestDoc(), data=structuredClone(model.getSnapshot());
  data.body.dataStream='넷째\r\n';
  data.body.paragraphs=[{startIndex:2}];
  data.body.textRuns=[];
  model.reset(data);
  window.__officerTestEditing().changeEditorDirty(true);
  await book.endEditingAsync(true);
  await wait(80);
  await inspect('A1:C5',[20,40,60,0]);
  await bridge.command('undo');
  await inspect('A1:C4',[20,40,60]);
  if(sheet().getRange('A5').getValue()!=='넷째' || sheet().getRange('C5').getFormula()) throw Error('Undo expanded cells only');
  await bridge.command('undo');
  if(sheet().getRange('A5').getValue()!=null) throw Error('Undo initial input');
  await bridge.command('redo');
  await bridge.command('redo');
  sheet().getRange('B5').setValue(8);
  const appended=await inspect('A1:C5',[20,40,60,16]);
  await bridge.load(appended.saved.bytes,'표 확장.xlsx');
  await inspect('A1:C5',[20,40,60,16]);
  await bridge.load(new Uint8Array(tableBytes),'매출.xlsx');
  sheet().setActiveRange(sheet().getRange('B2'));
  await bridge.command('row-add');
  sheet().getRange('B3').setValue(12);
  const filled = await inspect('A1:C5',[20,24,40,60]);
  await bridge.command('undo');
  await bridge.command('undo');
  await inspect('A1:C4',[20,40,60]);
  await bridge.command('redo');
  await bridge.command('redo');
  await inspect('A1:C5',[20,24,40,60]);
  await bridge.load(filled.saved.bytes,'매출.xlsx');
  return {...(await inspect('A1:C5',[20,24,40,60])).report,appended:appended.report};
}
