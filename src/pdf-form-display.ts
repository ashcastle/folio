import {
  AcroChoiceFlags, AcroTextFlags, PDFAcroText, PDFArray, PDFBool, PDFDict, PDFDocument, PDFFont, PDFHexString,
  PDFName, PDFNumber, PDFObject, PDFStream, PDFString, PDFTextField, PDFWidgetAnnotation,
  defaultTextFieldAppearanceProvider,
} from 'pdf-lib';
import { composeHangul } from './hangul-display';

const key = PDFName.of;
const integer = (v: PDFObject | undefined) => v instanceof PDFNumber ? v.asNumber() : 0;

const textValue = (v: PDFObject | undefined) =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;

// A combo box may have several entries sharing one export value. The index
// is authoritative. Read the display label without changing V, I or Opt.
function comboLabel(field: PDFDict, value: PDFObject | undefined) {
  if (!(integer(field.lookup(key('Ff'))) & AcroChoiceFlags.Combo)) return;
  const options = field.lookup(key('Opt')), indices = field.lookup(key('I'));
  const current = textValue(value instanceof PDFArray && value.size() === 1 ? value.lookup(0) : value);
  if (!(options instanceof PDFArray)) return current;
  if (options.size() > 16384) throw Error('Too many form choices');
  if (indices instanceof PDFArray && indices.size()) {
    const selected = indices.lookup(0);
    if (indices.size() !== 1 || !(selected instanceof PDFNumber)) return;
    const i = selected.asNumber();
    if (!Number.isInteger(i) || i < 0 || i >= options.size()) return;
    const item = options.lookup(i);
    return textValue(item instanceof PDFArray ? item.lookup(1) : item);
  }
  if (current === undefined) return;
  for (let i = 0; i < options.size(); i++) {
    const item = options.lookup(i);
    if (textValue(item instanceof PDFArray ? item.lookup(0) : item) === current) {
      return item instanceof PDFArray ? textValue(item.lookup(1)) : current;
    }
  }
  return current; // An editable combo can hold a free-form value.
}

/** A Widget can inherit its value, flags and layout from several parent fields. */
function displayField(widget: PDFDict, print: boolean, redraw: boolean): PDFDict | undefined {
  if (widget.get(key('Subtype')) !== key('Widget')) return;
  const flags = integer(widget.lookup(key('F')));
  if ((flags & 3) || (print ? !(flags & 4) : flags & 32)) return;
  const ap = widget.lookup(key('AP'));
  if (ap instanceof PDFDict && ap.lookup(key('N')) instanceof PDFStream) return;
  const field = widget.clone();
  field.delete(key('Parent'));
  field.delete(key('Kids'));
  field.delete(key('AP'));
  const seen = new Set<PDFDict>();
  for (let node: PDFObject | undefined = widget; node instanceof PDFDict; node = node.lookup(key('Parent'))) {
    if (seen.has(node) || seen.size >= 32) return;
    seen.add(node);
    if (integer(node.lookup(key('Ff'))) & AcroTextFlags.Password) return;
    for (const name of ['FT', 'Ff', 'V', 'Q', 'DA', 'MaxLen', 'DV', 'I', 'Opt']) {
      const attr = key(name), value = node.get(attr);
      if (value && !field.has(attr)) field.set(attr, value);
    }
  }
  const type = field.lookup(key('FT')), value = field.lookup(key('V'));
  let text: string | undefined;
  if (type === key('Tx')) {
    // DV belongs to Reset. Never draw it as an answer to a blank question.
    text = textValue(value);
    if (!text?.trim()) {
      if (!redraw || value !== undefined || !textValue(field.lookup(key('DV')))?.trim()) return;
      field.delete(key('I'));
      field.delete(key('Opt'));
      text = '';
    }
  } else if (type === key('Ch')) {
    text = comboLabel(field, value);
    if (text === undefined) return;
    // Reuse text layout only on our scratch dictionary. Choice flags have
    // different meanings from text flags.
    field.set(key('FT'), key('Tx'));
    field.delete(key('Ff'));
    field.delete(key('MaxLen'));
  } else return;
  if (text.length > 4096 || integer(field.lookup(key('MaxLen'))) > 4096) throw Error('Field too long');
  field.set(key('V'), PDFHexString.fromText(composeHangul(text)));
  return field;
}

// If the rest of a form still requires automatic appearance generation,
// PDF.js reads the first matching combo entry and can substitute DV for a
// missing answer. Shadow only that lookup on our temporary page widget.
// Keep the field's actual export value, selection index and source options.
function protectRedraw(note: PDFDict, field: PDFDict) {
  if (!field.has(key('Opt')) && textValue(field.lookup(key('V'))) === '' && field.has(key('DV'))) {
    if (!note.has(key('V'))) note.set(key('V'), PDFString.of(''));
    return;
  }
  const indices = field.lookup(key('I')), options = field.lookup(key('Opt'));
  if (!(indices instanceof PDFArray && options instanceof PDFArray) || indices.size() !== 1) return;
  const selected = integer(indices.lookup(0));
  if (!Number.isInteger(selected) || selected < 1 || selected >= options.size()) return;
  const exportKey = (index: number) => {
    const item = options.lookup(index);
    return textValue(item instanceof PDFArray ? item.lookup(0) : item);
  };
  const value = exportKey(selected);
  if (value === undefined) return;
  for (let i = 0; i < selected; i++) {
    if (exportKey(i) !== value) continue;
    const displayed = options.clone();
    displayed.set(i, options.get(selected));
    note.set(key('Opt'), displayed);
    return;
  }
}

/** Only for transient display and print documents. Never modify V, DA or a valid
 * normal appearance. A field can have several widgets with different appearances. */
export async function renderMissingFields(document: PDFDocument, print: boolean, getFont: () => Promise<PDFFont>) {
  const { context } = document;
  const form = document.catalog.lookup(key('AcroForm'));
  const redraw = form instanceof PDFDict && form.lookup(key('NeedAppearances')) === PDFBool.True;
  const generated: [PDFDict, PDFDict][] = [];
  let complete = true;
  let font: PDFFont | undefined, count = 0, drawn = 0, skipped = false;
  pages: for (const page of document.getPages()) {
    const notes = page.node.lookup(key('Annots'));
    if (!(notes instanceof PDFArray)) continue;
    for (let i = 0; i < notes.size(); i++) {
      const note = notes.lookup(i);
      if (!(note instanceof PDFDict)) continue;
      try {
        const copy = displayField(note, print, redraw);
        if (!copy) {
          if (redraw && note.lookup(key('Subtype')) === key('Widget')) complete = false;
          continue;
        }
        if (++count > 512) { skipped = true; break pages; }
        const widget = PDFWidgetAnnotation.fromDict(copy);
        const { width, height } = widget.getRectangle();
        if (!(width > 1 && height > 1 && width <= 14400 && height <= 14400)) { complete = false; continue; }
        const ref = context.nextRef();
        const field = PDFTextField.of(PDFAcroText.fromDict(copy, ref), ref, document);
        font ??= await getFont();
        const appearance = defaultTextFieldAppearanceProvider(field, widget, font);
        const stream = context.formXObject(Array.isArray(appearance) ? appearance : appearance.normal, {
          Resources: { Font: { [font.name]: font.ref } },
          BBox: context.obj([0, 0, width, height]),
        });
        const ap = note.lookup(key('AP'));
        const map = ap instanceof PDFDict ? ap.clone() : context.obj({});
        map.set(key('N'), context.register(stream));
        note.set(key('AP'), map);
        if (redraw) generated.push([note, copy]);
        drawn++;
      } catch {
        // An unreadable widget must not prevent the rest of the page from opening.
        skipped = true;
        if (count && !font) break pages;
      }
    }
  }
  // Requesting a second pass would let the renderer overwrite our
  // appearances with DV or the first matching export value. Never turn off
  // regeneration for other widgets that still depend on it.
  if (redraw && drawn && complete && !skipped) form.set(key('NeedAppearances'), PDFBool.False);
  else for (const [note, copy] of generated) {
    try { protectRedraw(note, copy); } catch { skipped = true; }
  }
  return { drawn, skipped };
}
