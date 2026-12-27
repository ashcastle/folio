import JSZip from 'jszip';

const sheetXml = async bytes => new DOMParser().parseFromString(
  await (await JSZip.loadAsync(bytes)).file('xl/worksheets/sheet1.xml').async('string'), 'application/xml',
);
const rawCell = (xml, name) => xml.querySelector('c[r="'+name+'"]');

export async function checkSheetFormulas({bridge, api, wait}) {
  const sh = () => api.getActiveWorkbook().getActiveSheet();
  const check = async () => {
    await api.getFormula().onCalculationResultApplied(6000);
    await wait(100);
    return [
      ...sh().getRange('A1:D1').getValues()[0],
      sh().getRange('D4').getValue(), sh().getRange('E4').getValue(),
      sh().getRange('F4').getValue(), sh().getRange('G4').getValue(),
    ];
  };
  await bridge.newDocument();
  await wait(160);
  sh().getRange('B4:B6').setValues([[3],[1],[2]]);
  sh().getRange('A1:D1').setFormulas([[
    '=WORKDAY(46027,-1.5)', '=WORKDAY(46027,-0.5)', '=WORKDAY(46027,1.5)', '=WORKDAY.INTL(46027,-1.5)',
  ]]);
  sh().getRange('D4:G4').setFormulas([[
    '=_xlfn._xlws.SORT(B4:B6)', '=_xlfn._xlws.FILTER(B4:B6,B4:B6>1)',
    '=SORT(B4:B6)', '=FILTER(B4:B6,B4:B6>1)',
  ]]);
  const first = await check();
  const saved = await bridge.export();
  const xml = await sheetXml(saved.bytes);
  const formulas = ['D4','E4','F4','G4'].map(name => rawCell(xml, name)?.querySelector('f')?.textContent);
  await bridge.load(saved.bytes,'계산식.xlsx');
  const reopened = await check();
  const report = {first, formulas, reopened};
  const expected = [46024,46027,46028,46024,1,3,1,3];
  if ([first, reopened].some(row => JSON.stringify(row)!==JSON.stringify(expected)) ||
      formulas.some((f,i) => f?.split('(')[0] !== '_xlfn._xlws.'+(i%2 ? 'FILTER' : 'SORT'))) {
    throw Error('Worksheet formula regression '+JSON.stringify(report));
  }
  return report;
}
