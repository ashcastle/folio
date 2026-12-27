import JSZip from 'jszip';
import { IDescriptionService, IDefinedNamesService } from '@univerjs/engine-formula';

export async function checkSpreadsheetNames(univer, {bridge,api,wait}) {
  const current = () => api.getActiveWorkbook().getActiveSheet();
  await bridge.newDocument();
  current().getRange('A1:A4').setValues([[17],[29],[33],[41]]);
  const tab = current().getSheetName();
  const file = await JSZip.loadAsync((await bridge.export()).bytes);
  const xml = await file.file('xl/workbook.xml').async('string');
  const entries = [
    ['HiddenRate',' hidden="1"',1], ['HiddenUnits',' hidden="true"',2],
    ['ShownRate','',3], ['OverrideRate','',3], ['OverrideRate',' localSheetId="0"',4],
  ];
  const definitions = entries.map(([name,extra,row])=>'<definedName name="'+name+'"'+extra+'>'+tab+'!$A$'+row+'</definedName>').join('');
  file.file('xl/workbook.xml', xml.includes('</definedNames>') ?
    xml.replace('</definedNames>',definitions+'</definedNames>') :
    xml.replace('</sheets>','</sheets><definedNames>'+definitions+'</definedNames>'));
  await bridge.load(await file.generateAsync({type:'uint8array'}),'정의된 이름.xlsx');
  await wait(200);
  const injector=univer.__getInjector();
  const unit=api.getActiveWorkbook().getId();
  const service=injector.get(IDefinedNamesService);
  const desc=injector.get(IDescriptionService);
  const registered=Object.values(service.getDefinedNameMap(unit) ?? {}).map(n=>[n.name, n.hidden]);
  current().getRange('B1').setFormula('=HiddenRate+HiddenUnits');
  await api.getFormula().onCalculationResultApplied(5000);
  await wait(160);
  const value = current().getRange('B1').getValue();
  const suggestions = ['HiddenRate','HiddenUnits','ShownRate'].filter(name => desc.hasDescription(name));
  const box = document.querySelector('[data-u-comp="defined-name"] input');
  const arrow = document.querySelector('[data-u-comp="defined-name"] a');
  if (!box || !arrow) throw Error('Missing name box');
  const toggle = () => {
    arrow.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,buttons:1,pointerType:'mouse'}));
    arrow.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'mouse'}));
    arrow.click();
  };
  toggle();
  await wait(280);
  const offered = [...document.querySelectorAll('[data-u-comp="defined-name-overlay-name"]')].map(n=>n.textContent);
  toggle();
  await wait(100);
  const focus = async text => {
    box.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,text);
    box.dispatchEvent(new Event('input',{bubbles:true}));
    await wait(50);
    box.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',code:'Enter',keyCode:13}));
    await wait(180);
    return current().getActiveRange()?.getA1Notation();
  };
  const active=await focus('OverrideRate');
  const afterHidden=await focus('HiddenRate');
  const saved = await JSZip.loadAsync((await bridge.export()).bytes);
  const book = new DOMParser().parseFromString(await saved.file('xl/workbook.xml').async('string'),'application/xml');
  const hidden = Array.from(book.querySelectorAll('definedName')).filter(name=>['1','true'].includes(name.getAttribute('hidden'))).map(n=>n.getAttribute('name'));
  const result={registered, suggestions, offered, active, afterHidden, value, hidden};
  if (value!==46 || active!=='A4' || afterHidden!=='A4' || !offered.includes('ShownRate') || !suggestions.includes('ShownRate') ||
      [...offered,...suggestions].some(n=>n.includes('Hidden')) || !hidden.includes('HiddenRate') || !hidden.includes('HiddenUnits')) {
    throw Error('Name visibility '+JSON.stringify(result));
  }
  return result;
}
