// ExcelJS rounds split positions to integers, keeps one selection and only
// recognises the numeric spelling of sheet-protection flags. These options
// do not have editable counterparts in the default spreadsheet canvas.
type Fields = Record<string, string>
type Pane = { split: Fields; selections: Fields[] }
type Settings = { splitPane?: Pane; protectionFields?: Fields }

const splitKeys = ['state','xSplit','ySplit','topLeftCell','activePane']
const selectionKeys = ['pane','activeCell','activeCellId','sqref']
const protectionKeys = [
  'sheet','objects','scenarios','formatCells','formatColumns','formatRows',
  'insertColumns','insertRows','insertHyperlinks','deleteColumns','deleteRows',
  'selectLockedCells','sort','autoFilter','pivotTables','selectUnlockedCells',
  'algorithmName','hashValue','saltValue','spinCount','password',
]

function fields(node: Element, keys: string[]): Fields {
  return Object.fromEntries(keys.filter(key => node.hasAttribute(key)).map(key => [key,node.getAttribute(key)!]))
}

export function readSheetSettings(doc: Document): Settings {
  const result: Settings = {}
  const children = Array.from(doc.documentElement.children)
  const view = children.find(el => el.localName === 'sheetViews')?.firstElementChild
  if (view?.localName === 'sheetView') {
    const nodes = Array.from(view.children), pane = nodes.find(el => el.localName === 'pane')
    // A split is measured in twentieths of a point, a freeze in rows/columns.
    if (pane && (pane.getAttribute('state') ?? 'split') === 'split') {
      result.splitPane = {
        split: fields(pane,splitKeys),
        selections: nodes.filter(el => el.localName === 'selection').map(el => fields(el,selectionKeys)),
      }
    }
  }
  const locked = children.find(el => el.localName === 'sheetProtection')
  if (locked) result.protectionFields = fields(locked,protectionKeys)
  return result
}

function tag(name: string, data: Fields, keys: string[]) {
  const attrs = keys.filter(key => typeof data[key] === 'string').map(key => {
    const value = data[key].replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;').replaceAll('>','&gt;')
    return ` ${key}="${value}"`
  })
  return '<'+name+attrs.join('')+'/>'
}

// Only the worksheet serialised by the pinned ExcelJS writer enters here.
// Names are fixed and values are always re-escaped, including on recovery.
export function restoreSheetSettings(source: string, settings: Settings, frozen: boolean) {
  const { splitPane, protectionFields } = settings
  if (splitPane && !frozen) {
    const panes = tag('pane',splitPane.split,splitKeys)
      +splitPane.selections.map(s => tag('selection',s,selectionKeys)).join('')
    source = source.replace(/<sheetView\b([^>]*?)(?:\/>|>([\s\S]*?)<\/sheetView>)/,(_,attrs,inner='') => {
      const rest = inner.replace(/<(?:pane|selection)\b[^>]*\/>/g,'')
      return `<sheetView${attrs}>${panes}${rest}</sheetView>`
    })
  }
  if (protectionFields) {
    const lock = tag('sheetProtection',protectionFields,protectionKeys)
    source = source.replace(/<sheetProtection\b[^>]*\/>/,'')
      .replace(/<\/sheetData>|<sheetData\s*\/>/,end => end+lock)
  }
  return source
}
