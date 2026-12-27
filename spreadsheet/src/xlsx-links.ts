import type JSZip from 'jszip';
import type { IWorkbookData } from '@univerjs/core';
import { relocateLink, SheetEdits, type AxisEdit, type WorkbookEdits } from './xlsx-coordinates';
import { descendants, readPart, serialize } from './xlsx-parts';

// ExcelJS reads only relationship targets. Excel itself also writes internal
// destinations with a location but no relationship. Retain the latter on
// the cell, so the source follows ordinary insert, delete and undo operations.
export function readLinkLocations(doc:Document) {
  const links = new Map<string,Element>();
  for (const link of descendants(doc,'hyperlink')) {
    const ref = link.getAttribute('ref');
    if(ref && link.hasAttribute('location'))links.set(ref.replaceAll('$','').toUpperCase(),link);
  }
  return links;
}

export function makeLinkResolver(book:IWorkbookData) {
  const data = book.custom?.officer;
  const original: Record<string,string> = data?.linkSheets ?? {};
  const edits:AxisEdit[] = data?.drawingJournal?.edits ?? [];
  const byId = new Map<string, SheetEdits>(), byName = new Map<string, SheetEdits>();
  for(const [id,name] of Object.entries(original)) {
    const grid = new SheetEdits(id,name,edits.filter(edit=>edit.sheetId===id));
    byId.set(id,grid);
    byName.set(name.toUpperCase(),grid);
  }
  return (id:string, location:string)=>relocateLink(location,byId.get(id),name=>byName.get(name.toUpperCase()),key=>book.sheets[key]?.name);
}

// Some producers write both location and a matching fragment relationship.
// Keep them consistent without treating an external document's location as
// a reference to a sheet in this workbook.
export async function projectPackageLinks(zip:JSZip,path:string,root:Element,grid:SheetEdits,changes:WorkbookEdits) {
  const links=descendants(root,'hyperlink');
  if(!links.length)return false;
  const relPath=path.replace(/([^/]+)$/,'_rels/$1.rels');
  const doc=zip.file(relPath)?await readPart(zip,relPath):undefined;
  const rels=new Map((doc?descendants(doc,'Relationship'):[]).filter(el=>el.getAttribute('Type')?.endsWith('/hyperlink'))
    .map(el=>[el.getAttribute('Id'),el]));
  const move=(text:string)=>{
    const prefix=text.startsWith('#') && text!=='#REF!'?'#':'';
    const value=relocateLink(text.slice(prefix.length),grid,name=>changes.byName(name));
    return value==='#REF!'?'#REF!':prefix+value;
  };
  let changed=false, relChanged=false;
  const visited=new Set<string>();
  for(const link of links){
    const id=link.getAttribute('r:id') ?? link.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');
    const rel=id && rels.get(id);
    const location=link.getAttribute('location');
    if(id && !rel)continue;
    if(rel){
      const target=rel.getAttribute('Target');
      if(!target || (!target.startsWith('#') && target!==location && !visited.has(id)))continue;
      if(!visited.has(id)){
        const next=move(target);
        if(next!==target){rel.setAttribute('Target',next);relChanged=true;}
        visited.add(id);
      }
    }
    if(location){
      const next=move(location);
      if(next!==location){link.setAttribute('location',next);changed=true;}
    }
  }
  if(relChanged && doc)zip.file(relPath,serialize(doc));
  return changed||relChanged;
}

