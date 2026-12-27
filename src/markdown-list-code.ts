import type {Token, Tokens} from 'marked';

// Marked 18.4 expands tab stops while parsing list indentation. A nested
// list sees only the expanded lines (#4525). Recover *content* tabs from
// the original item, never the tabs that form the list indentation.
function columns(s:string) {
  let n=0;
  for (const c of s) n+=c==='\t'?4-n%4:1;
  return n;
}
function restoreLine(line:string|undefined, indent:number, rendered:string) {
  if (!line || !/^[ \t]*\t/.test(line)) return rendered;
  let pos=0, col=0, end=0, partial=0;
  while (line[pos]===' ' || line[pos]==='\t') {
    col+=line[pos++]==='\t'?4-col%4:1;
    if (!end && col>=indent) { end=pos;partial=col-indent; }
  }
  // Only restore if the parsed line matches the tab-expanded source exactly.
  if (!end || !line.slice(end,pos).includes('\t') ||
      ' '.repeat(col-indent)+line.slice(pos)!==rendered) return rendered;
  return ' '.repeat(partial)+line.slice(end);
}

function restoreNested(tokens:Token[], lines:string[], line:number, nested:boolean) {
  for (const token of tokens) {
    if (token.type==='list') {
      let start=line;
      for (const item of (token as Tokens.List).items) {
        restoreNested(item.tokens,lines,start,true);
        start+=item.raw.split('\n').length-1;
      }
    } else if (nested && token.type==='code' && token.codeBlockStyle!=='indented') {
      const code=token as Tokens.Code;
      const fence=code.raw.split('\n',1)[0].trimStart();
      const source=lines[line];
      if (/^(?:`{3}|~{3})/.test(fence) && source?.endsWith(fence)) {
        const indent=columns(source.slice(0,-fence.length));
        code.text=code.text.split('\n').map((s,i)=>restoreLine(lines[line+1+i],indent,s)).join('\n');
      }
    }
    line+=token.raw.split('\n').length-1;
  }
}

export function restoreListCodeTabs(token:Token) {
  if (token.type==='list_item' && /\n *\t/.test(token.raw)) {
    restoreNested((token as Tokens.ListItem).tokens,token.raw.split('\n'),0,false);
  }
}
