import { DocumentDataModel, JSONX, TextX, type IDocumentBody } from '@univerjs/core';
import { composeHangul } from '../../src/hangul-display';
import { occurrences } from '../../src/text-search';

/** Rich cells end in a paragraph and section marker, neither of which is part
 * of the text entered by the user. The same value is used for whole-cell
 * matching and for deriving replacement ranges. */
function bodyText(body:IDocumentBody):string {
  return body.dataStream.endsWith('\r\n') ? body.dataStream.slice(0,-2) : body.dataStream;
}

// Workbook formulas and the facade read v, while the canvas and serializer
// use p. Keep both views in sync without composing untouched source text.
export function cellPlainValue(body:IDocumentBody){
  return bodyText(body).replace(/\r\n?/g,'\n');
}

export function cellSearchText(value:string|undefined,body?:IDocumentBody){
  return composeHangul(body ? bodyText(body) : value ?? '');
}

export function replaceCellText(value:string,query:string,target:string,caseSensitive:boolean){
  const matches=occurrences(value,query,caseSensitive);
  if(!matches.length)return value;
  let out='',cursor=0;
  for(const {from,to} of matches){
    out+=value.slice(cursor,from)+target;
    cursor=to;
  }
  return out+value.slice(cursor);
}

/** Build one edit against the original data. Re-scanning after each change
 * would loop forever if the replacement contains the search term. Keep
 * paragraph markers, formatting on the leading run and untouched rich text. */
export function replaceCellBody(body:IDocumentBody,query:string,target:string,caseSensitive:boolean):IDocumentBody{
  const matches=occurrences(bodyText(body),query,caseSensitive);
  if(!matches.length)return body;
  const model=new DocumentDataModel({id:'cell-replace',body,documentStyle:{}});
  try{
    const ops=new TextX();
    let cursor=0;
    for(const {from,to} of matches){
      if(from>cursor)ops.retain(from-cursor);
      if(target.length){
        const prior=model.sliceBody(from,to);
        const insert:IDocumentBody={dataStream:target};
        const run=prior?.textRuns?.[0],range=prior?.customRanges?.[0];
        if(run)insert.textRuns=[{...run,st:0,ed:target.length}];
        if(range)insert.customRanges=[{...range,startIndex:0,endIndex:target.length-1}];
        ops.insert(target.length,insert);
      }
      ops.delete(to-from);
      cursor=to;
    }
    model.apply(JSONX.getInstance().editOp(ops.serialize()));
    return model.getBody()!;
  }finally{
    model.dispose();
  }
}

