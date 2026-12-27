// Compose only modern Korean syllables for labels that we measure or draw.
// Preserve isolated jamo, old Hangul and the caller's other Unicode sequences.
const medialOrTail = /[\u1161-\u1175\u11a8-\u11c2]/;
export const modern = /[\u1100-\u1112][\u1161-\u1175][\u11a8-\u11c2]?|[\uac00-\ud7a3][\u11a8-\u11c2]/g;
export function composeHangul(value:string):string {
  return medialOrTail.test(value)?value.replace(modern,s=>s.normalize('NFC')):value;
}

// Slide text may split one syllable over several formatting runs. Measure
// and paint it in the leading run while keeping editing offsets untouched.
export function displayHangulRuns<T extends {text:string;isBreak?:boolean}>(pieces:T[]):T[]{
  if(!pieces.some(p=>!p.isBreak&&medialOrTail.test(p.text)))return pieces;
  const source=pieces.map(p=>p.isBreak?'\n':p.text).join('');
  const matches=source.matchAll(modern);
  let next=matches.next(),end=0,cursor=0;
  if(next.done)return pieces;
  return pieces.map(piece=>{
    if(piece.isBreak){cursor=++end;return piece;}
    end+=piece.text.length;
    let text='';
    while(!next.done&&next.value.index<end){
      const {index,0:raw}=next.value;
      text+=source.slice(cursor,index)+raw.normalize('NFC');
      cursor=index+raw.length;
      next=matches.next();
    }
    if(cursor<end){text+=source.slice(cursor,end);cursor=end;}
    return text===piece.text?piece:{...piece,text};
  });
}
