import { PDFBool, PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';

declare global { interface Window { officerPdfResult?: unknown; officerPdfProgress?: string } }
const checks: string[] = [];
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); checks.push(message); window.officerPdfProgress = message; };
const missingComputed = 'delete Map.prototype.getOrInsertComputed; delete WeakMap.prototype.getOrInsertComputed;';
const missingOthers = 'delete Map.prototype.getOrInsert; delete WeakMap.prototype.getOrInsert;';
const NativeWorker = window.Worker;
let stripOthers = false, workers = 0;
const probes: { computed: string; resolvers: string }[] = [];
// This WKWebView is intentionally offscreen; keep PDF.js render continuations
// running without depending on visibility-throttled animation frames.
window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 0);
window.cancelAnimationFrame = id => window.clearTimeout(id);
// Strip the built-ins in the actual worker realm too. Main-thread polyfills
// alone cannot fix a PDF parser that runs in a separate worker.
window.Worker = class extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    const source = missingComputed + (stripOthers ? missingOthers : '')
      + ';self.postMessage({officerProbe:true,computed:typeof Map.prototype.getOrInsertComputed,resolvers:typeof Promise.withResolvers});'
      + 'await import(' + JSON.stringify(new URL(String(url), location.href).href) + ');';
    const blob = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    super(blob, { ...options, type: 'module' });
    workers++;
    this.addEventListener('message', event => { if (event.data?.officerProbe) probes.push(event.data); });
    this.addEventListener('error', () => URL.revokeObjectURL(blob), { once: true });
  }
};

async function run() {
  const fixture = await PDFDocument.create();
  fixture.setTitle('Compatibility fixture');
  const font = await fixture.embedFont(StandardFonts.Helvetica);
  fixture.addPage([300, 300]).drawText('Folio WebKit compatibility', { x: 20, y: 230, size: 14, font, color: rgb(0, 0, 0) });
  const bytes = await fixture.save();
  Reflect.deleteProperty(Map.prototype, 'getOrInsertComputed');
  Reflect.deleteProperty(WeakMap.prototype, 'getOrInsertComputed');
  assert(typeof (Map.prototype as any).getOrInsertComputed === 'undefined', 'Missing Map.getOrInsertComputed reproduced');
  const modern = await import('pdfjs-dist');
  modern.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const broken = modern.getDocument({ data: bytes.slice(), useSystemFonts: true });
  let baselineError = '';
  try { const doc = await broken.promise; await doc.getMetadata(); }
  catch (error) { baselineError = String(error); }
  finally { await broken.destroy().catch(() => {}); }
  assert(/getOrInsertComputed/.test(baselineError), 'Original modern build fails with the reported API error');
  stripOthers = true;
  for (const proto of [Map.prototype, WeakMap.prototype]) Reflect.deleteProperty(proto, 'getOrInsert');
  const { loadPdfRuntime } = await import('../src/pdf-runtime');
  const pdf = await loadPdfRuntime();
  assert(typeof (Map.prototype as any).getOrInsertComputed === 'function' && typeof (WeakMap.prototype as any).getOrInsertComputed === 'function', 'Official compatibility build supplies missing Map and WeakMap built-ins');
  const worker = new pdf.PDFWorker();
  await worker.promise;
  assert(worker.port instanceof NativeWorker, 'Compatibility test uses a real Web Worker');
  const task = pdf.getDocument({ data: bytes.slice(), worker, standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href });
  try {
    const doc = await task.promise;
    assert((await doc.getMetadata()).info.Title === 'Compatibility fixture', 'Metadata request cache works without native getOrInsertComputed');
    const page = await doc.getPage(1), text = await page.getTextContent();
    assert(text.items.some(item => 'str' in item && item.str.includes('Folio WebKit')), 'Real PDF text extraction succeeds');
    const viewport = page.getViewport({ scale: 1 }), canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height; document.body.append(canvas);
    const context = canvas.getContext('2d')!;
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    assert(pixels.some((value, index) => index % 4 !== 3 && value < 100), 'Actual canvas rendering produces PDF content');
  } finally { await task.destroy(); worker.destroy(); }
  const { PdfEditor } = await import('../src/pdf-editor');
  const editor = new PdfEditor(document.querySelector('#editor')!);
  try {
    const state = await editor.load(bytes.slice(), 'compatibility.pdf');
    assert(state.pageCount === 1 && !!document.querySelector('#editor canvas'), 'Production PDF editor opens and renders the fixture');
    assert((await editor.export())?.bytes.length === bytes.length, 'Untouched PDF export preserves original length');
    const { saveStamp, deleteStamp } = await import('../src/pdf-stamps');
    const { openPdf } = await import('../src/pdf-codec');
    const image = document.createElement('canvas'); image.width = 200; image.height = 100;
    image.getContext('2d')!.fillRect(20, 20, 160, 60);
    await saveStamp({ id: 'compat-stamp', name: 'Synthetic stamp', createdAt: Date.now(), data: image.toDataURL('image/png'), width: 200, height: 100 });
    await editor.command('stamps');
    for (let count = 0; count < 100 && !document.querySelector('.pdf-stamp-card button'); count++) await new Promise(resolve => setTimeout(resolve, 10));
    (document.querySelector('.pdf-stamp-card button') as HTMLButtonElement).click();
    const host = document.querySelector<HTMLElement>('#editor')!;
    const page = host.querySelector<HTMLElement>('.pdf-page')!;
    const fire = (target: Element, type: string, x: number, y: number, buttons = type === 'pointerup' ? 0 : 1) => target.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    const centre = (target: Element) => { const rect = target.getBoundingClientRect(); return [rect.left + rect.width / 2, rect.top + rect.height / 2]; };
    const marks = async () => (await openPdf((await editor.export()).bytes)).marks;
    const rect = page.getBoundingClientRect();
    page.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch', isPrimary: false, button: 0, buttons: 1, clientX: rect.left + 100, clientY: rect.top + 110, bubbles: true }));
    assert((await marks()).length === 0, 'A second touch does not place a stamp');
    fire(page, 'pointerdown', rect.left + 100, rect.top + 110); fire(page, 'pointerup', rect.left + 100, rect.top + 110);
    const original = (await marks())[0];
    assert(original?.kind === 'image' && host.querySelector('[data-pdf-action=stamps]')?.getAttribute('aria-pressed') === 'true', 'Stamp library placement keeps repeat mode and a selected stamp');
    const handle = host.querySelector('[data-resize]')!, start = centre(handle);
    fire(handle, 'pointerdown', start[0], start[1]); fire(page, 'pointermove', start[0] + 40, start[1] + 20); fire(page, 'pointerup', start[0] + 40, start[1] + 20);
    const resized = (await marks())[0];
    assert((await marks()).length === 1 && resized.width > original.width && Math.abs(resized.width / resized.height - 2) < .001, 'Existing stamp resizes proportionally while stamp mode is active, without an extra impression');
    const mark = host.querySelector('[data-mark]')!, position = centre(mark);
    fire(mark, 'pointerdown', position[0], position[1]); fire(page, 'pointermove', position[0] + 20, position[1] - 10); fire(page, 'pointerup', position[0] + 20, position[1] - 10);
    const moved = (await marks())[0];
    assert((await marks()).length === 1 && moved.x !== resized.x && moved.width === resized.width, 'Selected stamp moves without changing size or creating a duplicate');
    await editor.command('undo'); assert(Math.abs((await marks())[0].x - resized.x) < .001, 'One Undo reverses one stamp drag');
    await editor.command('undo'); assert(Math.abs((await marks())[0].width - original.width) < .001, 'Another Undo reverses the stamp resize');
    await editor.command('redo'); await editor.command('redo');
    await editor.command('stamps');
    for (let count = 0; count < 100 && !document.querySelector('.pdf-stamp-card button'); count++) await new Promise(resolve => setTimeout(resolve, 10));
    (document.querySelector('.pdf-stamp-card button') as HTMLButtonElement).click();
    document.body.tabIndex = -1; document.body.focus();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert(host.querySelector('[data-pdf-action=select]')?.getAttribute('aria-pressed') === 'true', 'Escape returns to select even when keyboard focus is outside the PDF');
    const selectedStamp = host.querySelector('[data-mark]')!, selectedPoint = centre(selectedStamp);
    fire(selectedStamp, 'pointerdown', selectedPoint[0], selectedPoint[1]); fire(page, 'pointerup', selectedPoint[0], selectedPoint[1]);
    const resizing = host.querySelector('[data-resize]')!, corner = centre(resizing), beforeCancel = (await marks())[0];
    fire(resizing, 'pointerdown', corner[0], corner[1]); fire(page, 'pointermove', corner[0] + 20, corner[1] + 10);
    assert(await editor.export({ recovery: true }) === null, 'Stamp resize preview blocks incomplete recovery export');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert(JSON.stringify((await marks())[0]) === JSON.stringify(beforeCancel), 'Escape cancels an in-progress stamp resize without saving its preview');
    for (const reason of ['contextmenu','blur','chord','secondary-release','return','lost-release']) {
      const item=host.querySelector('[data-mark]')!, [x,y]=centre(item);
      fire(item,'pointerdown',x,y);
      fire(page,'pointermove',x+40,y+28);
      assert(await editor.export({recovery:true})===null,'A real stamp preview started before '+reason);
      if(reason==='contextmenu') page.dispatchEvent(new MouseEvent('contextmenu',{button:2,buttons:2,bubbles:true}));
      if(reason==='blur') window.dispatchEvent(new Event('blur'));
      if(reason==='chord') fire(page,'pointermove',x+45,y+32,3);
      if(reason==='secondary-release') page.dispatchEvent(new PointerEvent('pointerup',{button:2,pointerId:1,buttons:0,bubbles:true,clientX:x+40,clientY:y+28}));
      if(reason==='lost-release') fire(document.body,'pointermove',x+50,y+27,0);
      fire(page,'pointerup',reason==='return'?x+1:x+40,reason==='return'?y:y+28);
      assert(JSON.stringify((await marks())[0])===JSON.stringify(beforeCancel),reason+' leaves saved stamp coordinates unchanged');
    }
    const saved = await editor.export();
    await editor.load(saved.bytes, 'reopened-stamp.pdf');
    assert(host.querySelectorAll('.pdf-mark-image').length === 1 && (await marks())[0].width === beforeCancel.width, 'Moved and resized stamp persists after PDF save and reopen');
    const reopenedPage=host.querySelector('.pdf-page')!,clickTarget=host.querySelector('[data-mark]')!,clickPoint=centre(clickTarget),beforeClick=(await marks())[0];
    fire(clickTarget,'pointerdown',clickPoint[0],clickPoint[1]);fire(reopenedPage,'pointermove',clickPoint[0]+3,clickPoint[1]);fire(document.body,'pointerup',clickPoint[0]+3,clickPoint[1]);
    fire(reopenedPage,'pointermove',clickPoint[0]+60,clickPoint[1]+30,0);
    assert(JSON.stringify((await marks())[0])===JSON.stringify(beforeClick),'Click wobble and pointer movement after outside release do not drag the stamp');
    fire(host.querySelector('[data-mark]')!,'pointerdown',clickPoint[0],clickPoint[1]);fire(reopenedPage,'pointermove',clickPoint[0]+20,clickPoint[1]+10);fire(reopenedPage,'pointermove',clickPoint[0]+40,clickPoint[1]+20,0);
    assert(JSON.stringify((await marks())[0])===JSON.stringify(beforeClick),'Missing pointer release cancels preview as soon as no mouse button is held');
    await deleteStamp('compat-stamp');
    const paperFixture = await PDFDocument.create();
    paperFixture.addPage([595, 842]);
    paperFixture.addPage([612, 792]);
    await editor.load(await paperFixture.save(), 'a4.pdf');
    const portrait = await editor.export();
    assert(portrait.paper.width === 595 && portrait.paper.height === 842 && portrait.paper.pages === 2,
      'PDF print uses first page size and page count from the export');
    await editor.command('rotate');
    const landscape = await editor.export();
    assert(landscape.paper.width === 842 && landscape.paper.height === 595 && landscape.paper.pages === 2 &&
      portrait.paper.width === 595, 'PDF print orientation changes with edits without changing earlier snapshots');
    const printCopy = await editor.export({androidPrint:true});
    const page1 = (await PDFDocument.load(printCopy.bytes)).getPage(0);
    assert(page1.getRotation().angle === 0 && page1.getWidth() === 842 && page1.getHeight() === 595 &&
      (await PDFDocument.load(landscape.bytes)).getPage(0).getRotation().angle === 90,
      'Android print applies rotation once and preserves the editable copy');
    // PDF.js #22541. A saved value can be present without a normal appearance.
    // Use a blank page, no border and one field so any ink must come from its value.
    const form = await PDFDocument.create(), sheet = form.addPage([400, 240]);
    const amount = form.getForm().createTextField('amount');
    amount.addToPage(sheet,{x:24,y:95,width:352,height:50,borderWidth:0});
    amount.setText('청구액 12,000원 · 漢字 ✦'.normalize('NFD'));
    amount.enableReadOnly();
    amount.acroField.getWidgets()[0].dict.delete(PDFName.of('AP'));
    const input = await form.save({updateFieldAppearances:false});
    const ink = () => {
      const page = host.querySelector<HTMLCanvasElement>('.pdf-page canvas')!;
      const data = page.getContext('2d')!.getImageData(0,0,page.width,page.height).data;
      return data.filter((v,i)=>i%4===0 && v<100 && data[i+3]>128).length;
    };
    const opened = await editor.load(input.slice(), '양식.pdf');
    assert(!opened.dirty && ink()>150,'Missing text appearance is visible on a clean form');
    const untouched = (await editor.export()).bytes;
    assert(untouched.length===input.length && untouched.every((v,i)=>v===input[i]),'Viewing a form does not change its original bytes');
    for (const mobile of [false,true]) {
      const result = await editor.export({androidPrint:mobile});
      const copy = await PDFDocument.load(result.bytes);
      const restored = copy.getForm().getTextField('amount');
      assert(restored.getText()===amount.getText() && restored.acroField.getWidgets()[0].dict.has(PDFName.of('AP')),
        'Printing preserves field value and supplies its appearance '+(mobile?'Android':'Mac'));
    }
    // A reset value (/DV) is not the current answer. Render the same empty
    // field as an explicit empty value to catch synthetic text in PDF.js.
    const appearance = async (selection: 'reset'|'blank'|'filled'|'first'|'second'|'solo', mixed = false) => {
      const file = await PDFDocument.create(), sheet = file.addPage([400,240]);
      const acro = file.getForm(), key = PDFName.of;
      acro.acroForm.dict.set(key('NeedAppearances'),PDFBool.True);
      const face = await file.embedFont(StandardFonts.Helvetica);
      acro.acroForm.dict.set(key('DR'),file.context.obj({Font:{Helvetica:face.ref}}));
      const bounds = {x:24,y:95,width:352,height:50,borderWidth:0,font:face};
      if (selection === 'first' || selection === 'second' || selection === 'solo') {
        const combo = acro.createDropdown('city');
        combo.addOptions(['I','WWWWWWWW']);
        combo.addToPage(sheet,bounds);
        const ref = combo.acroField;
        ref.setOptions(['I','WWWWWWWW'].map((v,i)=>({
          value:PDFString.of(i===0 && selection==='solo'?'A':'B'),display:PDFString.of(v),
        })));
        ref.dict.set(key('V'),PDFString.of('B'));
        ref.dict.set(key('I'),file.context.obj([selection==='first'?0:1]));
        ref.getWidgets()[0].dict.delete(key('AP'));
      } else {
        const field = acro.createTextField('paid');
        field.addToPage(sheet,bounds);
        const ref = field.acroField;
        ref.dict.set(key('DV'),PDFString.of('PAID'));
        if(selection==='reset') ref.dict.delete(key('V'));
        else ref.dict.set(key('V'),PDFString.of(selection==='filled'?'PAID':''));
        ref.getWidgets()[0].dict.delete(key('AP'));
      }
      // A checkbox on another page keeps dynamic redraw enabled. It must
      // not cause the repaired widget to revert to the wrong appearance.
      if(mixed) {
        const other = acro.createCheckBox('approved');
        other.addToPage(file.addPage([400,240]),{x:10,y:10,width:20,height:20});
        other.check();
      }
      const source = await file.save({updateFieldAppearances:false});
      await editor.load(source.slice(),'양식 '+selection+'.pdf');
      const result = ink(), exported = (await editor.export()).bytes;
      assert(exported.length===source.length && exported.every((v,i)=>v===source[i]),'Original value and index retained '+selection);
      return result;
    };
    const reset = await appearance('reset'), blank = await appearance('blank'), filled = await appearance('filled');
    const first = await appearance('first'), second = await appearance('second'), solo = await appearance('solo');
    assert(blank === reset && filled>blank+25 && first+25<second && solo===second,
      'Form current values and selected indices '+[blank,reset,filled,first,second,solo].join('/'));
    const mixedBlank = await appearance('reset', true);
    const mixedSecond = await appearance('second', true);
    const mixedSolo = await appearance('solo', true);
    assert(mixedBlank===0 && mixedSecond>150 && mixedSecond===mixedSolo,
      'Mixed form field values '+[mixedBlank,mixedSecond,mixedSolo].join('/'));
  } finally { editor.destroy(); }
  const { readAiAttachment } = await import('../src/ai-attachments');
  const attachment = await readAiAttachment(new File([bytes], 'reference.pdf', { type: 'application/pdf' }));
  assert(attachment.text?.includes('Folio WebKit compatibility'), 'Production AI attachment reader extracts PDF text');
  assert(probes.some(probe => probe.computed === 'undefined'), 'Worker started without native Map upsert');
  return { engine: 'macOS WKWebView', checks, baselineError, workers, probes, errors: [] };
}
Promise.race([run(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out after: ' + window.officerPdfProgress)), 35000))]).then(result => { window.officerPdfResult = result; }, error => {
  window.officerPdfResult = { checks, errors: [String(error), error?.stack], workers, probes };
});
