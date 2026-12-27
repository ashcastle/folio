import { artworkBounds } from './pptx-placement.mjs';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// A version- and digest-checked adapter. The upstream files are never modified.
// The editor's public snapshot omits live text, and its file menus own the file
// destination. These hooks make those boundaries explicit for the desktop host.
const root = fileURLToPath(new URL('../', import.meta.url));
const original = path.join(root, 'node_modules/@office-kit/pptx-editor');
const output = path.join(root, 'node_modules/@officer/pptx-editor');
const metadata = JSON.parse(await readFile(path.join(original, 'package.json'), 'utf8'));
if (metadata.version !== '0.3.3') throw new Error('Review the Folio PPTX adapter before updating pptx-editor.');
const chunk = 'src-3c98d1c0.js';
let source = await readFile(path.join(original, 'dist', chunk), 'utf8');
if (createHash('sha256').update(source).digest('hex') !== '29f8bb12550164b47403b36447e86dd8675e050bf58f8c8c25f8f6cabbe97621') throw new Error('Unexpected pptx-editor source; refusing an unverified adapter.');
function replace(before, after) {
  if (source.split(before).length !== 2) throw new Error(`PPTX adapter anchor is not unique: ${before.slice(0, 100)}`);
  source = source.replace(before, after);
}
function inComponent(name, before, after) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf('\n// src/', start);
  const part = source.slice(start, end);
  if (start < 0 || end < 0 || part.split(before).length !== 2) throw new Error(`PPTX adapter component anchor: ${name}`);
  source = source.slice(0, start) + part.replace(before, after) + source.slice(end);
}
// The default foreignObject path is not scaled correctly by WKWebView inside
// the canvas and thumbnail transforms. Share the SVG-text renderer with print.
replace('paragraphNumberLabels, renderSlideLayoutToSvg, renderSlideToSvg, renderTextEffectsSvg', 'paragraphNumberLabels, renderTextEffectsSvg');
replace('// ../../node_modules/.pnpm/svelte@5.61.0/node_modules/svelte/src/internal/client/constants.js', 'import { renderSlideToSvg, renderSlideLayoutToSvg } from "../../../src/pptx-render.ts";\n// ../../node_modules/.pnpm/svelte@5.61.0/node_modules/svelte/src/internal/client/constants.js');
// Upstream 0.3.3 has English/Japanese only. Extend its UI translation boundary,
// not document strings, menu IDs, keyboard shortcuts or formatting values.
replace('const STORAGE_KEY = "ok-editor-locale";', 'import { translatePptxKo, localizePptxMenus, translatePptxTableStyle, pptxFieldLabel, pptxOptionLabel, pptxSearchText } from "../../../src/pptx-locale.ts";\nconst STORAGE_KEY = "ok-editor-locale";');
replace('if (stored === "ja" || stored === "en") return stored;', 'if (stored === "ko" || stored === "ja" || stored === "en") return stored;');
replace('if (typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("ja")) return "ja";', 'if (typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("ko")) return "ko";\n\tif (typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("ja")) return "ja";');
replace('const LOCALES = [{\n\tid: "en",', 'const LOCALES = [{ id: "ko", label: "한국어" }, {\n\tid: "en",');
replace('function t(key) {\n\tif (get(locale) === "en") return key;', 'function t(key) {\n\tif (get(locale) === "ko") return translatePptxKo(key);\n\tif (get(locale) === "en") return key;');
replace('return get(locale) === "ja" ? cap.labelJa : cap.labelEn;', 'return get(locale) === "ja" ? cap.labelJa : t(cap.labelEn);');
replace('return get(locale) === "ja" ? label.ja : label.en;', 'return get(locale) === "ja" ? label.ja : t(label.en);');
replace('return (editor.feedbackUrl === void 0 ? MENUS_WITHOUT_FEEDBACK : MENUS)[getLocale()];', 'const menus = editor.feedbackUrl === void 0 ? MENUS_WITHOUT_FEEDBACK : MENUS;\n\treturn getLocale() === "ko" ? localizePptxMenus(menus.en) : menus[getLocale()];');
replace('return NATIVE_MENUBAR[getLocale()];', 'return getLocale() === "ko" ? localizePptxMenus(NATIVE_MENUBAR.en) : NATIVE_MENUBAR[getLocale()];');
replace('label: APPLY_TO_DEFAULTS[getLocale()]', 'label: getLocale() === "ko" ? t(APPLY_TO_DEFAULTS.en) : APPLY_TO_DEFAULTS[getLocale()]');
replace('function tableStyleName(name, locale) {', 'function tableStyleName(name, locale) {\n\tif (locale === "ko") return translatePptxTableStyle(name);');
replace('getLocale() === "ja" ? MASTER_TAB_JA[key] ?? t(key) : key', 'getLocale() === "ja" ? MASTER_TAB_JA[key] ?? t(key) : t(key)');
// These are the bounded bilingual gallery-label sites, outside upstream t().
for (const [before, after, expected] of [
  ['getLocale() === "ja" ? item.ja : item.en', 'getLocale() === "ja" ? item.ja : t(item.en)', 4],
  ['getLocale() === "ja" ? tile.ja : tile.en', 'getLocale() === "ja" ? tile.ja : t(tile.en)', 1],
  ['getLocale() === "ja" ? get(group).ja : get(group).en', 'getLocale() === "ja" ? get(group).ja : t(get(group).en)', 2],
]) {
  if (source.split(before).length !== expected + 1) throw new Error(`PPTX locale label anchor changed: ${before}`);
  source = source.replaceAll(before, after);
}
replace('getLocale() === "ja" ? "標準スタイル" : "Presets"', 'getLocale() === "ja" ? "標準スタイル" : t("Presets")');
replace('getLocale() === "ja" ? japanese : english', 'getLocale() === "ja" ? japanese : t(english)');
{
  const before = 'getLocale() === "ja" ? "線 (単色)" : "Solid line"';
  if (source.split(before).length !== 3) throw new Error('PPTX solid-line labels changed.');
  source = source.replaceAll(before, 'getLocale() === "ja" ? "線 (単色)" : t("Solid line")');
}
inComponent('TopBar', 'set_attribute(label_1, "title", $8);', 'set_attribute(label_1, "title", $8);\n\t\tset_attribute(select, "aria-label", $8);');
inComponent('TopBar', 'set_attribute(button_7, "title", $10);',
  'set_attribute(button_7, "title", $10);\n\t\tset_attribute(button_7, "aria-label", $11);');
// "Normal" is also the presentation view label. Give this one spacing option
// its own Korean UI key without changing its numeric formatting value.
inComponent('CharacterSpacingMenu', '() => t(get(preset).key)', '() => t(getLocale() === "ko" && get(preset).key === "Normal" ? "Normal spacing" : get(preset).key)');
inComponent('FontDialog', '() => t("Normal")', '() => t(getLocale() === "ko" ? "Normal spacing" : "Normal")');
for (const label of ['Single', 'Double']) inComponent('FontDialog', `() => t("${label}")`, `() => t(getLocale() === "ko" ? "${label} underline" : "${label}")`);
// Use translated captions for the command palette and the parameter dialog.
// Preserve the API keys for dispatch, saved values and searches by command ID.
inComponent('CommandPalette', 'set_attribute(input, "placeholder", $0);',
  'set_attribute(div_1, "aria-label", getLocale() === "ko" ? t("Command palette") : "Command palette");\n\t\tset_attribute(input, "placeholder", $0);');
inComponent('CommandPalette', 'return capabilities.filter((c) => {',
  'const koQuery = getLocale() === "ko" ? pptxSearchText(q) : "";\n\t\treturn capabilities.filter((c) => {');
inComponent('CommandPalette', 'return c.id.toLowerCase().includes(q)',
  'if (koQuery && (pptxSearchText(capLabel(c)).includes(koQuery) || pptxSearchText(catLabel(CATEGORY_LABELS[c.category])).includes(koQuery))) return true;\n\t\t\treturn c.id.toLowerCase().includes(q)');
// This Svelte build inlines the <code> element into only_child(). Bind the
// element at that exact point so an upstream change fails the build, and
// the locale effect never refers to a free variable when the dialog opens.
for (const [component, siblingOf, node, value] of [
  ['CommandPalette', 'span_1', 'text_2', 'get(cap).id'],
  ['CommandDialog', 'strong', 'text_1', '$$props.id'],
]) {
  const find = `sibling(${siblingOf}, 2)`;
  inComponent(component, `var ${node} = only_child(${find}, true);`,
    `const folioCommandId = ${find};\n\t\tvar ${node} = only_child(folioCommandId, true);`);
  const line = `set_text(${node}, ${value});`;
  inComponent(component, line, () => 'folioCommandId.hidden = getLocale() === "ko";\n\t\t' + line);
}
inComponent('ParamField_1', '$$props.spec.label ?? $$props.spec.name',
  () => 'getLocale() === "ko" ? pptxFieldLabel($$props.spec) : $$props.spec.label ?? $$props.spec.name');
inComponent('CommandDialog', '.map((p) => p.label ?? p.name)',
  '.map((p) => getLocale() === "ko" ? pptxFieldLabel(p) : p.label ?? p.name)');
// Geometry created through the command dispatcher has no paint of its own.
// Apply the ribbon's appearance inside the same undo transaction. Only name
// a new object when no name was supplied. Imported shapes are untouched.
replace('applyResultSelection(ctx.doc, cap, result);', () => `if (cap.id === "addSlideShape" && result && args.opts) {
                const preset = args.opts.preset;
                setShapeStyle(result, OPEN_SHAPES.has(preset) ? OPEN_SHAPE_STYLE : quickStyleReferences("Colored Fill", "accent1"));
                if (!args.opts.textAnchor) setShapeTextAnchor(result, "center");
                setShapeAlignment(result, "center");
                if (getLocale() === "ko" && !args.opts.name && SHAPE_GALLERY.some(group => group.shapes.includes(preset))) {
                    const name = Object.hasOwn(NAMES, preset) ? t(galleryShapeLabel(preset)) : pptxOptionLabel(preset);
                    renameShape(result, name + " " + (getShapeId(result) - 1));
                }
            }
            applyResultSelection(ctx.doc, cap, result);`);
// The command palette can insert a shape or text box without exposing the
// internal geometry schema. Keep the original parameter editor in other locales.
replace('const SHAPE_GALLERY = [',
  'import { pptxCommandFields, pptxGeometryOption } from "../../../src/pptx-command-fields.ts";\nconst SHAPE_GALLERY = [');
inComponent('CommandDialog', 'user_derived(() => editor.command($$props.id))',
  () => 'user_derived(() => getLocale() === "ko" ? pptxCommandFields($$props.id, editor.command($$props.id), SHAPE_GALLERY) : editor.command($$props.id))');
inComponent('CommandDialog', 'else if (p.default !== void 0) seed[p.name] = coerceDefault(p.default, p.kind);',
  'else if (p.initialValue) seed[p.name] = { ...p.initialValue };\n\t\telse if (p.default !== void 0) seed[p.name] = coerceDefault(p.default, p.kind);');
inComponent('ParamField_1', 'let unit = /* @__PURE__ */ state("in");',
  () => 'let unit = state($$props.spec.folioGeometry ? "cm" : "in");');
for (const input of ['input', 'input_2', 'select_1']) {
  const initial = 'set_attribute(' + input + ', "id", `p-${$$props.spec.name}`);';
  inComponent('ParamField_1', initial, () =>
    initial + '\n\t\t\tif ($$props.spec.folioGeometry) ' + input + '.required = !$$props.spec.optional;');
}
inComponent('ParamField_1', 'set_value(input_2, $0);',
  () => 'if ($$props.spec.positive) input_2.min = String(1 / toEmu(1, get(unit)));\n\t\t\tset_value(input_2, $0);');
inComponent('ParamField_1', 'delegated("change", select_1, (e) => $$props.onchange(e.currentTarget.value));',
  () => 'delegated("change", select_1, (e) => $$props.onchange($$props.spec.folioGeometry && !e.currentTarget.value ? void 0 : e.currentTarget.value));');
inComponent('ParamField_1', 'append($$anchor, root$31());',
  () => 'const optionalHint=root$31();\n\t\ttemplate_effect(() => { optionalHint.textContent = getLocale() === "ko" ? "(선택)" : "(optional)"; });\n\t\tappend($$anchor,optionalHint);');
inComponent('ParamField_1', 'option_1.value = option_1.__value = "";',
  () => 'option_1.value = option_1.__value = "";\n\t\ttemplate_effect(() => { const auto = $$props.spec.folioGeometry && $$props.spec.optional; option_1.disabled = !auto; option_1.textContent = getLocale() === "ko" ? (auto ? "기본값" : "선택…") : "Choose…"; });');
inComponent('ParamField_1', 'set_text(text_3, opt);',
  () => 'set_text(text_3, getLocale() !== "ko" ? opt : $$props.spec.folioGeometry ? pptxGeometryOption($$props.spec.name, opt, preset => Object.hasOwn(NAMES, preset) ? t(galleryShapeLabel(preset)) : pptxOptionLabel(preset)) : pptxOptionLabel(opt));');
// Never show generated type declarations and library source comments as
// instructions. Advanced arguments still accept their original JSON values.
inComponent('ParamField_1', 'set_attribute(textarea, "placeholder", $$props.spec.type);',
  () => 'set_attribute(textarea, "placeholder", getLocale() === "ko" ? "JSON 형식으로 입력" : $$props.spec.type);');
inComponent('ParamField_1', 'set_text(text_4, $$props.spec.type);',
  () => 'set_text(text_4, getLocale() === "ko" ? "" : $$props.spec.type);');
inComponent('ParamField_1', 'if (raw === "") return $$props.onchange(void 0);',
  () => 'if (raw === "") { e.currentTarget.setCustomValidity(""); return $$props.onchange(void 0); }');
inComponent('ParamField_1', 'e.currentTarget.setCustomValidity("Invalid JSON");',
  'e.currentTarget.setCustomValidity(getLocale() === "ko" ? "JSON의 괄호와 따옴표를 확인해 주세요." : "Invalid JSON");');

inComponent('ParamField_1', 'set_value(input_2, $0);',
  'set_attribute(select, "aria-label", getLocale() === "ko" ? t("Unit") : "unit");\n\t\t\tset_value(input_2, $0);');
inComponent('ParamField_1', '`${get(label)} swatch`',
  'getLocale() === "ko" ? get(label) + " 색상표" : `${get(label)} swatch`');
inComponent('PropertiesPanel', 'if (n <= 0) return t("run");',
  'if (n <= 0) return t("run");\n\t\tif (getLocale() === "ko") return "인수 " + n + "개";');
inComponent('ArrowStyleFields', 'getLocale() === "ja" ? `${t("Arrow Size")}', 'getLocale() !== "en" ? `${t("Arrow Size")}');
inComponent('FontDialog', 'function invalidOffsetMessage(value) {',
  'function invalidOffsetMessage(value) {\n\t\tif (getLocale() === "ko") return `올바른 오프셋을 입력하세요. 입력한 값은 “${value}”입니다.`;');
// These two galleries build labels such as "Bent Arrow" from preset
// identifiers. Change only their title/aria-label, never the stored shape name.
{
  const caption = '() => t(galleryShapeLabel(preset))';
  if (source.split(caption).length !== 5) throw new Error('PPTX shape gallery captions changed.');
  source = source.replaceAll(caption, '() => getLocale() === "ko" && !Object.hasOwn(NAMES, preset) ? pptxOptionLabel(preset) : t(galleryShapeLabel(preset))');
}
// Keep the gallery trigger recognized after its accessible name is localized.
inComponent('ShapeGallery', 'eventTarget(event).closest?.(".shape-gallery, [aria-label=\\\"Shapes\\\"]")', 'eventTarget(event).closest?.(".shape-gallery, [aria-label=\\\"" + t("Shapes") + "\\\"]")');
// Cloud sharing is unavailable. A visible copy action must use Folio's
// commit/IME/validation/destination flow rather than downloadPptx directly.
inComponent('Ribbon', 'async function sendCopy() {', 'async function sendCopy() {\n\t\tif (editor.officerHost) return editor.officerHost.action("save-as");');
inComponent('Ribbon', 'set_attribute(button_3, "aria-expanded", get(shareOpen));', 'set_attribute(button_3, "aria-expanded", editor.officerHost ? null : get(shareOpen));\n\t\tset_attribute(button_3, "aria-haspopup", editor.officerHost ? null : "menu");\n\t\tif (editor.officerHost) button_3.querySelector("span[aria-hidden]")?.remove();');
inComponent('Ribbon', '() => t("Share"),\n\t\t() => t("Share"),', '() => t(editor.officerHost ? "Save a Copy" : "Share"),\n\t\t() => t(editor.officerHost ? "Save a Copy" : "Share"),');
inComponent('Ribbon', 'delegated("click", button_3, () => set$1(shareOpen, !get(shareOpen)));', 'delegated("click", button_3, () => editor.officerHost ? editor.officerHost.action("save-as") : set$1(shareOpen, !get(shareOpen)));');
replace('function menuCommand(editor, host, id) {', `function menuCommand(editor, host, id) {
  const action = {"file/new-presentation":"new-pptx","file/open":"open","file/save":"save","file/save-as":"save-as","file/print":"print"}[id];
  if (action && editor.officerHost) return { run: () => editor.officerHost.action(action) };`);
// Provide the stage locally without granting the embedded editor iframe IPC.
// Recording requires devices and is distinct from playing a deck.
replace('get canPresent() {\n\t\treturn this.hostFrame;', 'get canPresent() {\n\t\treturn this.hostFrame || typeof this.officerHost?.present === "function";');
replace('present(action) {\n\t\tif (!this.canPresent) return;', `present(action) {
    if (!this.canPresent) return;
    if (this.officerHost) return this.officerHost.present(action);`);
replace('case "slide-show/record-slide-show": return present("start");',
  'case "slide-show/record-slide-show": return editor.officerHost ? unavailable("슬라이드 쇼 녹화는 지원하지 않습니다.") : present("start");');
replace('button_9.disabled = !editor.canPresent;', 'button_9.disabled = !!editor.officerHost || !editor.canPresent;');
replace('ownsEvent(event) {\n\t\tconst shell', 'ownsEvent(event) {\n\t\tif (this.officerHost && !this.officerHost.active()) return false;\n\t\tconst shell');
inComponent('TopBar', 'function newPresentation() {', 'function newPresentation() {\n\t\tif (editor.officerHost) return editor.officerHost.action("new-pptx");');
inComponent('TopBar', 'async function onOpen(e) {', 'async function onOpen(e) {\n\t\tif (editor.officerHost) { e.currentTarget.value = ""; return editor.officerHost.action("open"); }');
inComponent('TopBar', 'async function onSave() {', 'async function onSave() {\n\t\tif (editor.officerHost) return editor.officerHost.action("save-as");');
// Search fields are queries, not pending slide edits. Use a stable marker
// rather than a translated title or Svelte-generated class.
// The preview composes modern Hangul syllables. Search the same displayed
// text but give both single and all replacements the original UTF-16 ranges.
// The API's regular-expression bulk path cannot map a 1:3 contraction, so
// apply Korean matches back-to-front inside the existing single transaction.
replace('function searchPattern(query, matchCase) {', 'import { occurrences as officerOccurrences } from "../../../src/text-search.ts";\nfunction searchPattern(query, matchCase) {');
inComponent('findText', 'const pattern = searchPattern(query, matchCase);', '');
inComponent('findText', 'for (const match of text.matchAll(pattern)) matches.push({',
  'for (const span of officerOccurrences(text, query, matchCase)) matches.push({');
inComponent('findText', 'start: match.index,', 'start: span.from,');
inComponent('findText', 'end: match.index + match[0].length', 'end: span.to');
inComponent('FindReplaceDialog', 'if (all) {\n\t\t\t\t\tconst pattern = searchPattern(get(query), get(matchCase));', String.raw`if (all && /[\u1100-\u11ff\uac00-\ud7a3]/.test(get(query))) {
          const replacementText = get(replacement);
          for (const item of [...get(matches)].reverse()) {
            if (item.text.slice(item.start, item.end) === replacementText) continue;
            const options = { range: {start:item.start, end:item.end} };
            if (item.target.kind === "cell") setTableCellText(item.target.cell, replacementText, options);
            else setShapeText(item.target.shape, replacementText, options);
          }
        } else if (all) {
          const pattern = searchPattern(get(query), get(matchCase));`);
inComponent('FindReplaceDialog', 'bind_this(dialog_1,', 'dialog_1.dataset.officerFind = "";\n\tbind_this(dialog_1,');
inComponent('FindReplaceDialog', 'if (event.isComposing) return;', 'if (event.isComposing || event.keyCode === 229) return;');
// The slide stops pointerdown before it bubbles. Dismiss an open context
// menu in capture, but allow clicks in the menu and its nested submenus.
inComponent('ContextMenu', 'event("pointerdown", $window, () => editor.closeContextMenu());',
  'event("pointerdown", $window, (e) => { if (!e.composedPath().includes(div)) editor.closeContextMenu(); }, true);');
// The dialog's footer otherwise exposes TypeScript return types (even "void").
inComponent('CommandDialog', 'set_text(text_4, get(cap).operand);',
  'set_text(text_4, getLocale() === "ko" ? t(get(cap).operand) : get(cap).operand);');
inComponent('CommandDialog', 'set_text(text_6, get(cap).category);',
  'set_text(text_6, getLocale() === "ko" ? catLabel(CATEGORY_LABELS[get(cap).category]) : get(cap).category);');
inComponent('CommandDialog', 'set_text(text_7, ` · ${$2 ?? ""} `);',
  'set_text(text_7, getLocale() === "ko" ? "" : ` · ${$2 ?? ""} `);');
inComponent('CommandDialog', 'set_text(text_8, get(cap).returns || "void");',
  'set_text(text_8, getLocale() === "ko" ? "" : get(cap).returns || "void");');
inComponent('PropertiesPanel', 'set_attribute(button_1, "title", get(cap).id);',
  'set_attribute(button_1, "title", getLocale() === "ko" ? $0 : get(cap).id);');
// Keep internal command identifiers out of Korean tooltips.
const capabilityTip = 'return cap ? `${capLabel(cap)} — ${cap.id}` : id;';
if (source.split(capabilityTip).length !== 3) throw new Error('PPTX tooltip anchors changed');
source = source.replaceAll(capabilityTip, 'if (cap && getLocale() === "ko") return capLabel(cap); ' + capabilityTip);
// Track the pointer on the stable slide surface. Selection can replace the
// hit element during pointerdown, leaving the old capture detached.
const slidePatch = (before, after) => inComponent('SlideCanvas', before, after);
// The built-in title layout is 4:3 while the starter deck is 16:9. Center
// its two empty placeholders only on a fresh deck, never on imported slides.
inComponent('createInitial', 'addTitleSlide(pres, "Untitled presentation");', `const cover = addTitleSlide(pres, "");
  const size = getSlideSize(pres);
  for (const shape of getSlideShapes(cover)) {
    if (!["ctrTitle", "subTitle"].includes(getShapePlaceholderType(shape))) continue;
    const box = getShapeBoundsResolved(pres, shape);
    if (size && box) setShapeBounds(shape, { ...box, x: Math.round((size.width - box.w) / 2) });
  }`);
const hitClass = 'classes_1 = set_class(div_11, 1, "hit svelte-qetldx", null, classes_1, { selected: get(isSel) });';
slidePatch(hitClass, hitClass + `
      const item = get(box);
      const role = getShapeKind(item.shape) === "shape" ? getShapePlaceholderType(item.shape) : null;
      let prompt = null;
      if ((role === "title" || role === "ctrTitle" || role === "subTitle") &&
          get(editing)?.id !== item.id && !getShapeText(item.shape)) {
        const sub = role === "subTitle";
        prompt = getLocale() === "ja" ? (sub ? "ダブルクリックしてサブタイトルを入力" : "ダブルクリックしてタイトルを入力")
          : t(sub ? "Double-click to add subtitle" : "Double-click to add title");
      }
      set_attribute(div_11, "data-officer-prompt", prompt);`);
slidePatch('let gestureSelection = null;', `let gestureSelection = null;
    let dragPointer = null;
    function primarySlidePress(e) {
      const macContextClick = e.ctrlKey && /Mac/.test(navigator.platform);
      // WKWebView can report zero buttons on the initial primary press.
      // Only a later held move is allowed to change the slide.
      return e.button === 0 && e.buttons <= 1 && e.isPrimary !== false && !macContextClick && !cancelling;
    }
    function cancelPointer(e) {
      if (dragPointer !== null && e.pointerId === dragPointer) cancelGesture();
    }
    function releaseOutside(e) {
      if (e.pointerId === dragPointer && !e.composedPath().includes(get(stageEl))) onPointerUp(e, false);
    }
    function moveOutside(e) {
      if (dragPointer === e.pointerId && e.buttons !== 1 && !e.composedPath().includes(get(stageEl))) cancelGesture();
    }
    function interruptSlideDrag(e) {
      if (dragPointer === null) return;
      if (e.type === "pointerdown" && e.pointerId !== dragPointer) return;
      if (e.type === "visibilitychange" && !document.hidden) return;
      cancelGesture();
    }`);
slidePatch('e.target.setPointerCapture?.(e.pointerId);', 'dragPointer = e.pointerId; get(stageEl)?.setPointerCapture?.(e.pointerId);');
for (const signature of ['beginMove(e, box)', 'onStagePointerDown(e)', 'onHandleDown(e, box, handle)', 'onRotateDown(e, box)']) {
  const start = 'function ' + signature + ' {\n\t\t';
  slidePatch(start + 'if (e.button !== 0 || cancelling) return;', start + 'if (!primarySlidePress(e)) return;');
}
slidePatch('function cancelGesture() {', `function cancelGesture() {
      const pointer = dragPointer;
      dragPointer = null;
      const stage = get(stageEl);
      if (pointer !== null && stage?.hasPointerCapture?.(pointer)) stage.releasePointerCapture(pointer);`);
slidePatch('function onPointerMove(e) {', `function onPointerMove(e) {
      if (dragPointer === null || e.pointerId !== dragPointer) return;
      if (e.buttons !== 1) { cancelGesture(); return; }`);
slidePatch('function onPointerUp(event) {', `function onPointerUp(event, allowTextEdit = true) {
      if (dragPointer === null || event.pointerId !== dragPointer) return;
      if (event.button !== 0 || event.buttons !== 0) { cancelGesture(); return; }
      const gesture = get(drag);
      if (gesture?.moved) {
        if (Math.max(Math.abs(event.clientX - gesture.startClient.x),
          Math.abs(event.clientY - gesture.startClient.y)) < 4) { cancelGesture(); return; }
        gesture.last = {x:event.clientX, y:event.clientY};
        gesture.shift = event.shiftKey;
      }
      dragPointer = null;`);
slidePatch('Math.abs(e.clientX - get(drag).startClient.x) > 2 || Math.abs(e.clientY - get(drag).startClient.y) > 2',
  'Math.abs(e.clientX - get(drag).startClient.x) >= 4 || Math.abs(e.clientY - get(drag).startClient.y) >= 4');
slidePatch('if (clicked && !event.metaKey', 'if (allowTextEdit && clicked && !event.metaKey');
// Pointer capture on the stable stage also retargets click and dblclick
// there in WebKit. Route a real double click to the same hit twice, never
// to a preceding drag, background click or cancelled gesture.
slidePatch('let dragPointer = null;', `let dragPointer = null;
    let lastHit = null, doubleHit = null;
    function stageDoubleClick(e) {
      const id = doubleHit;
      lastHit = doubleHit = null;
      if (id == null || e.target !== get(stageEl) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || get(editing)) return;
      const box = get(boxes).find(item => item.id === id);
      if (box && get(selectedIds).has(id) && !get(lockedIds).has(id)) {
        e.stopPropagation();
        editAtPointer(e, box);
      }
    }`);
slidePatch('function onStagePointerDown(e) {', 'function onStagePointerDown(e) {\n      lastHit = doubleHit = null;');
slidePatch('function cancelGesture() {', 'function cancelGesture() {\n      lastHit = doubleHit = null;');
slidePatch('if (allowTextEdit && clicked && !event.metaKey', `const nextHit = allowTextEdit && !event.ctrlKey && !event.metaKey && !event.shiftKey ? clicked?.id ?? null : null;
      doubleHit = nextHit === lastHit ? nextHit : null;
      lastHit = nextHit;
      if (allowTextEdit && clicked && !event.metaKey`);
slidePatch('delegated("pointerup", div_4, onPointerUp);', 'delegated("pointerup", div_4, onPointerUp);\n    event("dblclick", div_4, stageDoubleClick);');
for (const type of ['pointercancel','lostpointercapture']) {
  slidePatch(`event("${type}", div_4, cancelGesture);`, `event("${type}", div_4, cancelPointer);`);
}
for (const op of ['add','remove']) {
  const blur = `window.${op}EventListener("blur", cancelGesture);`;
  slidePatch(blur, blur + `
        window.${op}EventListener("pointerup", releaseOutside, true);
        window.${op}EventListener("pointermove", moveOutside, true);
        window.${op}EventListener("pointercancel", cancelPointer, true);
        window.${op}EventListener("contextmenu", interruptSlideDrag, true);
        window.${op}EventListener("pointerdown", interruptSlideDrag, true);
        document.${op}EventListener("visibilitychange", interruptSlideDrag);`);
}
// Restore the saved state by history entry, not by the live frame counter.
// #restore advances version even for a cancelled drag. Keep that monotonic
// counter for concurrent writes and track the bytes' origin separately.
replace('#snapshot(label) {', `get officerSnapshotVersion() {
    return this.liveEditing ? undefined : get(this.#history)[get(this.#cursor)]?.officerVersion;
  }
  #snapshot(label) {
    if (!this.dirty) this.officerSavedVersion = this.version;`);
replace('kept.push({\n\t\t\tbytes,', 'kept.push({\n\t\t\tofficerVersion: this.version, bytes,');
replace('...snapshot,\n\t\t\t\tbytes\n\t\t\t} : snapshot)', '...snapshot,\n\t\t\t\tofficerVersion: this.version, bytes\n\t\t\t} : snapshot)');
replace('if (version === this.version) this.dirty = false;', `if (version === this.version && !this.liveEditing) {
    this.officerSavedVersion = this.officerSnapshotVersion;
    this.dirty = false;
  }`);
replace('this.committedVersion = this.version;\n\t\t\tthis.dirty = true;\n\t\t\treturn true;',
  'this.committedVersion = this.version;\n\t\t\tthis.dirty = snap.officerVersion !== this.officerSavedVersion;\n\t\t\treturn true;');
// Both the File menu and quick-access Open button must delegate before a picker.
{
  const start = source.indexOf('function TopBar('), end = source.indexOf('\n// src/', start);
  const topbar = source.slice(start, end);
  if (start < 0 || end < 0 || topbar.split('get(fileInput)?.click()').length !== 3) throw new Error('Unexpected quick-access Open actions.');
  source = source.slice(0, start) + topbar.replaceAll('get(fileInput)?.click()', 'editor.officerHost ? editor.officerHost.action("open") : get(fileInput)?.click()') + source.slice(end);
}
replace('async loadBytes(bytes, name, dirty = false) {', 'async loadBytes(bytes, name, dirty = false, inspectedPresentation) {');
replace('let pres;\n\t\ttry {\n\t\t\tpres = await loadPresentation(bytes);', 'let pres;\n\t\ttry {\n\t\t\tpres = inspectedPresentation ?? await loadPresentation(bytes);');
replace('if (source) await doc.loadBytes(source, fileName ?? doc.fileName);', 'if (source) await doc.loadBytes(source, fileName ?? doc.fileName, false, options.presentation);');
replace('...onSave ? { onsave: () => saveToHost(onSave) } : {}', '...onSave ? { onsave: () => options.officerHost ? options.officerHost.action("save") : saveToHost(onSave) } : {}');
replace('const pres = system.deck().then(loadPresentation);', 'const pres = system.deck().then(bytes => this.officerHost ? this.officerHost.inspect(bytes).then(result => result.presentation) : loadPresentation(bytes));');
replace('const doc = editor.doc;\n\tconst listeners = {', `const doc = editor.doc;
  editor.officerHost = options.officerHost;
  editor.officerDrafts = new Set();
  editor.officerFailedDrafts = [];
  editor.officerValidText = text => {
    const valid = [...text].every(char => { const c = char.codePointAt(0); return c===9 || c===10 || c===13 || c>=32 && c<=55295 || c>=57344 && c<=65533 || c>=65536 && c<=1114111; });
    if (!valid) editor.toast("error", "입력에 PPTX에서 지원하지 않는 제어 문자가 있습니다. 해당 문자를 제거해 주세요.");
    return valid;
  };
  const originalTransact = doc.transact.bind(doc);
  doc.transact = (...args) => {
    try { return originalTransact(...args); }
    catch (error) {
      for (const draft of editor.officerDrafts) if (draft.pending()) {
        const failure = {text:draft.text(), message:String(error)};
        editor.officerFailedDrafts.push(failure);
        editor.officerHost?.failedDraft(failure);
      }
      throw error;
    }
  };
\tconst listeners = {`);
// Do not discard a draft before its transaction succeeds. A rollback can
// replace the presentation/component, so the host also retains failed text.
inComponent('SlideCanvas', '\t\tset$1(editing, null);\n\t\tif (!box) return;\n\t\tif (!cur.changes.length) return;', '\t\tif (!box) throw new Error("편집 중인 개체를 찾지 못했습니다.");\n\t\tif (!cur.changes.length) { set$1(editing, null); return; }');
inComponent('SlideCanvas', '\t\t\treplayEdits(box, cur);\n\t\t});\n\t}', '\t\t\treplayEdits(box, cur);\n\t\t});\n\t\tset$1(editing, null);\n\t}');
inComponent('OutlineText', '\t\tconst edits = flushDraft();\n\t\tif (!edits.length) return;', '\t\tconst edits = changes;\n\t\tif (!edits.length) return;');
inComponent('OutlineText', '\t\tif (shape) doc.transact(t("Edit text"), () => replayTextEdits(shape, edits));', '\t\tif (!shape) throw new Error("편집 중인 개체를 찾지 못했습니다.");\n\t\tdoc.transact(t("Edit text"), () => replayTextEdits(shape, edits));\n\t\tflushDraft();');
inComponent('NotesPane', '\t\tpending = false;\n\t\tconst edits = changes;\n\t\tchanges = [];\n\t\tpendingParagraphs.clear();', '\t\tconst edits = changes;');
inComponent('NotesPane', '\t\t} catch (error) {\n\t\t\teditor.toast("error", String(error));\n\t\t}', '\t\t\tpending = false;\n\t\t\tchanges = [];\n\t\t\tpendingParagraphs.clear();\n\t\t} catch (error) {\n\t\t\teditor.toast("error", String(error));\n\t\t}');
for (const [component, commit, pending, composing, text] of [
  ['SlideCanvas', 'commitEditing', '!!get(editing)?.changes.length', 'composingText', 'get(editing)?.text ?? ""'],
  ['OutlineText', 'commit', 'changes.length > 0', 'composing', 'get(value)'],
  ['NotesPane', 'commit', 'pending', 'composing', 'get(value)'],
]) {
  const anchor = `function ${commit}() {`;
  inComponent(component, anchor, `onMount(() => {
    const draft = { pending: () => ${pending}, composing: () => ${composing}, text: () => ${text}, commit: ${commit} };
    editor.officerDrafts?.add(draft);
    return () => editor.officerDrafts?.delete(draft);
  });
  ${anchor}
    if (${composing}) return;
    if (editor.officerFailedDrafts?.length || !editor.officerValidText(${text})) return;`);
}
replace('const handle = {\n\t\tready,', `const handle = {
    officerPresentation() { assertOpen(); return doc.pres; },
    officerRehearsal(timings) {
      assertOpen();
      editor.rehearsalTimings = timings;
      editor.activeDialog = "rehearsal";
    },
    officerState() {
      assertOpen();
      const drafts = [...editor.officerDrafts];
      return {version:doc.version,snapshotVersion:doc.officerSnapshotVersion,dirty:doc.dirty,pending:!!editor.officerFailedDrafts.length || drafts.some(d=>d.pending()),composing:drafts.some(d=>d.composing()),liveEditing:doc.liveEditing,dialog:!!editor.activeDialog,pageCount:doc.slides.length,currentPage:doc.selection.slideIndex+1,canUndo:doc.canUndo,canRedo:doc.canRedo,zoom:editor.viewZoom};
    },
    async officerCommit() {
      assertOpen();
      if (editor.officerFailedDrafts.length) throw new Error("입력 확정에 실패했습니다. 보관된 입력을 복사한 뒤 문서를 다시 열어 주세요.");
      if (doc.liveEditing || [...editor.officerDrafts].some(d=>d.composing())) throw new Error("입력 또는 개체 이동이 끝난 뒤 저장해 주세요.");
      if ([...editor.officerDrafts].some(d=>!editor.officerValidText(d.text()))) throw new Error("입력에 PPTX에서 지원하지 않는 제어 문자가 있습니다.");
      for (const draft of editor.officerDrafts) draft.commit();
      await tick();
      if (editor.officerFailedDrafts.length || [...editor.officerDrafts].some(d=>d.pending())) throw new Error("입력을 확정하지 못했습니다. 입력 내용은 보관되어 있습니다.");
    },
    officerMarkSaved(version, name) { assertOpen(); if (editor.officerFailedDrafts.length || version !== doc.version || [...editor.officerDrafts].some(d=>d.pending()||d.composing())) return false; doc.markSaved(version); if(name) doc.fileName=name; return true; },
    async officerCommand(id, value) {
      assertOpen();
      if(id === "studio-image"){
        if(editor.activeDialog || doc.liveEditing) throw new Error("슬라이드 편집을 마친 뒤 그림을 넣어 주세요.");
        const slide=doc.currentSlide, size=getSlideSize(doc.pres);
        if(!size||!slide)return false;
        const rect=(${artworkBounds.toString()})(size.width,size.height,value.width,value.height,
          getSlideShapes(slide).map(s=>getShapeBoundsResolved(doc.pres,s)));
        doc.transact("그림 삽입",()=>{
          // artworkBounds already emits integer EMUs. A private identifier
          // named emu in the editor bundle may instead be a boolean validator.
          const picture=addSlideImage(slide,value.bytes,{name:value.name,...rect});
          doc.selectShape(getSlides(doc.pres).indexOf(slide),getShapeId(picture));
        });
        return true;
      }
      if(id === "zoom") { editor.setZoom(value); return; }
      if(id === "undo") return doc.undo();
      if(id === "redo") return doc.redo();
      if(id === "select-all") return editor.selectAll();
      const mapped = {search:"edit/find/find","pptx-add-slide":"insert/new-slide"}[id] ?? id;
      const command = menuCommand(editor, {}, mapped);
      if(command?.run && !command.disabled) return command.run();
      throw new Error("지원하지 않는 슬라이드 명령입니다: " + id);
    },
    officerWatch(listener) {
      assertOpen();
      return watchValue(() => JSON.stringify(handle.officerState()), () => listener());
    },
\t\tready,`);
// WebKit can signal the final IME key as 229 without isComposing.
source = source.replaceAll('if (e.isComposing ||', 'if (e.isComposing || e.keyCode === 229 ||');
source = source.replaceAll('if (event.isComposing ||', 'if (event.isComposing || event.keyCode === 229 ||');
source = source.replaceAll('if (event.isComposing) return;', 'if (event.isComposing || event.keyCode === 229) return;');
source = source.replaceAll('!event.isComposing', '!event.isComposing && event.keyCode !== 229');
source = source.replaceAll('if (e.isComposing) return;', 'if (e.isComposing || e.keyCode === 229) return;');
source = source.replaceAll('!e.isComposing', '!e.isComposing && e.keyCode !== 229');
await mkdir(output, {recursive:true});
await cp(path.join(original, 'dist'), output, {recursive:true});
await writeFile(path.join(output, chunk), source);
await writeFile(path.join(output, 'package.json'), JSON.stringify({name:'@officer/pptx-editor',version:'0.3.3-officer.1',type:'module',main:'./index.js',types:'./officer.d.ts'}, null, 2));
await writeFile(path.join(output, 'officer.d.ts'), 'export declare function mountEditor(target: HTMLElement, options?: unknown): unknown;\n');
const notices = [];
for (const name of ['pptx', 'pptx-preview', 'pptx-editor']) {
  const base = path.join(root, 'node_modules/@office-kit', name);
  const pkg = JSON.parse(await readFile(path.join(base, 'package.json'), 'utf8'));
  notices.push(`@office-kit/${name} ${pkg.version}\n${await readFile(path.join(base, 'LICENSE'), 'utf8')}`);
}
await mkdir(path.join(root, 'public/pptx'), {recursive:true});
await writeFile(path.join(root, 'public/pptx/NOTICE'), notices.join('\n\n'));
console.log('Prepared pinned PPTX editor host adapter.');
