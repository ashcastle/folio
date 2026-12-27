import { afterEach,expect,it,vi } from 'vitest';

afterEach(()=>{document.body.innerHTML='';window.history.replaceState(null,'','/');vi.unstubAllGlobals();});

it('publishes the real preset bridge before a first workbook registers sheet-scoped services',async()=>{
  window.history.replaceState(null,'','/spreadsheet/?defer-document=1&lang=en');
  document.body.innerHTML='<main id="sheet-shell"><div id="sheet-formatting"></div><div id="sheet-app"></div></main>';
  // jsdom lacks these browser layout APIs; the actual preset, injector and
  // Folio entry point remain unmocked so eager sheet-service lookups fail.
  vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
  vi.stubGlobal('Path2D',class{});
  vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}));
  await import('./main');
  const bridge=(window as unknown as {officerSheets:{version:number;atomicLoad:boolean;ready:Promise<void>;context():{sheetCount:number;dirty:boolean}}}).officerSheets;
  expect(bridge.version).toBe(1);expect(bridge.atomicLoad).toBe(true);
  await bridge.ready;
  expect(bridge.context()).toMatchObject({sheetCount:0,dirty:false});
  expect(document.documentElement.lang).toBe('en');
  expect(document.title).toBe('Folio Spreadsheet');
  expect(document.querySelector('#sheet-formatting')!.getAttribute('aria-label')).toBe('Format');
  expect(document.querySelector('[data-command=bold]')!.getAttribute('title')).toBe('Bold');
  expect(Number(document.documentElement.dataset.readyMs)).toBeGreaterThanOrEqual(0);
});
