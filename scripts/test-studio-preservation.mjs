// Exercise the actual pinned CLI/WebView modules on disposable in-memory files.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { strFromU8, strToU8, zipSync, unzipSync } from 'fflate'
import { unpackStudio } from './studio-pack.mjs'
import { installedStudio } from './studio-variants.mjs'
import { digest } from './studio-pins.mjs'
import { queryTableFixture } from '../spreadsheet/src/test-support/query-table.ts'

globalThis.self = globalThis
globalThis.officerHeadless = true
globalThis.officerFont = new Uint8Array(readFileSync('public/studio/BIZUDPGothic-Regular.ttf'))
const {manifest:{files}} = await installedStudio(process.env.STUDIO_ENGINE_DIR)
const open = (tool, type) => {
  const script = 'public/studio/'+tool+'.js'
  const pack = 'vendor/studio/'+tool+'.ofw'
  const glue = readFileSync(script)
  const bytes = readFileSync(process.env.STUDIO_ENGINE_DIR ? join(process.env.STUDIO_ENGINE_DIR,tool+'.ofw') : pack)
  assert.equal(digest(glue),files[script])
  assert.equal(digest(bytes),files[pack])
  const engine = runInThisContext('(function(){'+glue.toString()+'\nreturn OfficerEngine;})()')
  engine.initSync({module:unpackStudio(bytes)})
  return (source, steps=[], ext=type) => engine.officerHeadless(
    source ? '샘플.'+ext : '', source || new Uint8Array(), JSON.stringify(steps), ext)
}
const command = (id,params={}) => ({id,params})
const grid = open('grid','xlsx')
const worksheet = 'xl/worksheets/sheet1.xml'
const tab = bytes => strFromU8(unzipSync(bytes)[worksheet])
const edit = [command('range.setValues',{range:'B2',values:[[5300]]})]
const sample = grid(null,[command('file.new'),command('range.setValues',{range:'A1',values:[['품명','금액'],['재료',3000]]})])
function change(bytes,path,fn) {
  const zipped = unzipSync(bytes)
  const xml = strFromU8(zipped[path]), next = fn(xml)
  assert.notEqual(xml,next,'fixture mutation failed for '+path)
  zipped[path] = strToU8(next)
  return zipSync(zipped)
}
function attr(tag,key){
  return tag?.match(new RegExp(' '+key+'="([^"]*)"'))?.[1]
}
test('Grid #4122 keeps object and scenario settings independent through two saves',()=>{
  for(const objects of ['0','1',null]) for(const scenarios of ['0','1',null]) {
    const flags = (objects ? ' objects="'+objects+'"' : '')+(scenarios ? ' scenarios="'+scenarios+'"' : '')
    let doc = change(sample,worksheet,x=>x.replace('</sheetData>',`</sheetData><sheetProtection sheet="1"${flags}/>`))
    for (let i=0;i<2;i++){
      doc = grid(doc)
      const tag = tab(doc).match(/<sheetProtection\b[^>]*>/)?.[0]
      assert.equal(attr(tag,'sheet'),'1')
      assert.equal(attr(tag,'objects') || '0',objects || '0')
      assert.equal(attr(tag,'scenarios') || '0',scenarios || '0')
    }
  }
})
test('Grid #4982 respects a split pane in twips, its active corner and an explicit new freeze',()=>{
  for (const state of [' state="split"','']) {
    const pane = `<pane xSplit="1920.5" ySplit="920" topLeftCell="F9" activePane="bottomRight"${state}/>`
    const cells = '<selection pane="bottomRight" activeCell="G11" sqref="G11"/><selection pane="topLeft" activeCell="A1" sqref="A1"/>'
    const doc = change(sample,worksheet,x=>x.replace(/<selection [^>]*\/>/,pane+cells))
    let saved = grid(doc,edit)
    for(let i=0;i<2;i++){
      const xml=tab(saved), tag=xml.match(/<pane\b[^>]*>/)?.[0]
      assert.equal(attr(tag,'xSplit'),'1920.5')
      assert.equal(attr(tag,'ySplit'),'920')
      assert.equal(attr(tag,'topLeftCell'),'F9')
      assert.equal(attr(tag,'activePane'),'bottomRight')
      assert.match(xml,/activeCell="G11"/)
      assert.match(xml,/<v>5300<\/v>/)
      saved=grid(saved)
    }
    const frozen=tab(grid(doc,[command('view.freezeTopRow')]))
    assert.match(frozen,/state="frozen"/)
    assert.doesNotMatch(frozen,/1920\.5/)
  }
})
for (const [format,delim] of [['csv',','],['csv',';'],['tsv','\t']]) {
  test('Grid #5356 retains trailing empty fields in '+format+' '+JSON.stringify(delim),()=>{
    const text=['이름|수량|||','박스|42|||'].map(x=>x.replaceAll('|',delim)+'\r\n').join('')
    const saved=grid(strToU8(text),[],format)
    assert.equal(strFromU8(saved),text)
    assert.equal(strFromU8(grid(saved,[command('range.setValues',{range:'B2',values:[[43]]})],format)),text.replace('42','43'))
  })
}
const deck = open('deck','pptx')
test('Deck #2368 keeps omitted, empty and authored default text styles distinct from new defaults',()=>{
  const fresh=deck(null,[command('file.new'),command('slide.new',{layout:'blank'})])
  const path='ppt/presentation.xml'
  const xml=bytes=>strFromU8(unzipSync(bytes)[path])
  const def=/<p:defaultTextStyle\b[^>]*>[\s\S]*?<\/p:defaultTextStyle>/
  assert.match(xml(fresh),def)
  for(const style of ['','<p:defaultTextStyle/>','<p:defaultTextStyle><a:lvl1pPr><a:defRPr kern="8800"/></a:lvl1pPr></p:defaultTextStyle>']){
    let doc=change(fresh,path,x=>x.replace(def,style))
    for(let i=0;i<2;i++){
      doc=deck(doc)
      const kept=xml(doc).match(def)?.[0]||''
      if(style.includes('kern')) assert.match(kept,/kern="8800"/)
      else assert.doesNotMatch(kept,/lvl[1-9]pPr|defRPr/)
    }
  }
})

test('Grid #2507 keeps the connection and field bindings after editing and reopening', async () => {
  let doc = await queryTableFixture()
  for (const [steps, wanted] of [
    [edit, ['40','41','42']],
    [[], ['40','41','42']],
  ]) {
    doc = grid(doc,steps)
    const z = unzipSync(doc)
    const part = key => strFromU8(z[key] || new Uint8Array())
    const table = part('xl/tables/table1.xml')
    assert.equal(attr(table,'tableType'),'queryTable')
    assert.equal(attr(table,'connectionId'),'2')
    assert.match(part('xl/connections.xml'),/name="StockData"/)
    assert.match(part('xl/_rels/workbook.xml.rels'),/\/connections"/)
    const target = attr(part('xl/tables/_rels/table1.xml.rels'),'Target')
    assert.match(target,/queryTables\/queryTable\d+.xml$/)
    const path = new URL(target,'https://example.invalid/xl/tables/table1.xml').pathname.slice(1)
    assert.ok(part('[Content_Types].xml').includes('PartName="/'+path+'"'))
    const query = part(path)
    const columns = new Map(Array.from(table.matchAll(/<tableColumn\b[^>]*>/g),([tag])=>[attr(tag,'queryTableFieldId'),attr(tag,'id')]))
    assert.equal(attr(query,'connectionId'),'2')
    assert.equal(attr(query.match(/<queryTableFields\b[^>]*>/)?.[0],'count'),String(wanted.length))
    const fields = Array.from(query.matchAll(/<queryTableField\b[^>]*>/g),([tag])=>[attr(tag,'id'),attr(tag,'tableColumnId')])
    assert.deepEqual(fields, wanted.map(id=>[id,columns.get(id)]))
  }
})
