import {Lexer, type Token, type Tokens} from 'marked';

// Repair only implicit GFM links after tokenization. Registering a custom
// inline tokenizer would disable Marked's delimiter and email fast paths.
const gfm = new Lexer({gfm:true}).tokenizer;
const plain = (raw:string):Tokens.Text => ({type:'text',raw,text:raw});
const link = (raw:string,href:string):Tokens.Link =>
  ({type:'link',raw,text:raw,href,autolink:true,tokens:[plain(raw)]});

// A closing bracket may wrap the address or belong to the path/query.
function trimBrackets(raw:string) {
  if (!raw.endsWith(']')) return raw;
  let depth=0, end=raw.length;
  while (raw[end-1]===']') end--;
  for (let i=0; i<end; i++) {
    if (raw[i]==='[') depth++;
    if (raw[i]===']' && depth) depth--;
  }
  return raw.slice(0,end+depth);
}

// Marked recognizes non-ASCII characters within a host but misses a host
// starting with a non-ASCII letter. Keep its punctuation/parenthesis rules.
function scanPlain(token:Tokens.Text, out:Token[]) {
  const s=token.text;
  if (s!==token.raw || token.escaped || !s.includes('@') && !s.includes('://') && !s.includes('www.')) {
    out.push(token);
    return;
  }
  const starts=/(?<![a-zA-Z])(?:https?:\/\/|www\.)(?=[^\x00-\x7f])|(?<![a-z0-9._+-])_+@/gi;
  let pos=0;
  for (const m of s.matchAll(starts)) {
    const start=m.index;
    if (start<pos) continue;
    const prefix=m[0], tail=start+prefix.length;
    let candidate:Tokens.Link|undefined;
    if (prefix.endsWith('@')) {
      candidate=gfm.url(s.slice(start));
      if (!candidate?.href.startsWith('mailto:') || /\.\d+$/.test(candidate.href)) continue;
    } else {
      if (!/^[\p{L}\p{N}]/u.test(s.slice(tail))) continue;
      // Only the first slot needs an ASCII stand-in. Never write that
      // character to the document, display string or link destination.
      const parsed=gfm.url(prefix+'a'+s.slice(tail));
      if (!parsed) continue;
      const raw=trimBrackets(s.slice(start,start+parsed.raw.length-1));
      const href=prefix==='www.'?'http://'+raw:raw;
      try {
        const url=new URL(href);
        if (!url.hostname || url.username || url.password) continue;
      } catch {continue;}
      candidate=link(raw,href);
    }
    if (pos<start) out.push(plain(s.slice(pos,start)));
    out.push(candidate);
    pos=start+candidate.raw.length;
  }
  if (!pos) out.push(token);
  else if (pos<s.length) out.push(plain(s.slice(pos)));
}

function repairInline(tokens:Token[]) {
  const out:Token[]=[];
  for (const token of tokens) {
    if (token.type==='text' && !token.tokens) {
      scanPlain(token as Tokens.Text,out);
      continue;
    }
    if (token.type==='strong' || token.type==='em' || token.type==='del') {
      token.tokens=repairInline(token.tokens!);
    }
    if (token.type!=='link' || !token.autolink || token.raw.startsWith('<')) {
      out.push(token);
      continue;
    }
    const raw=token.raw;
    if (/^mailto:/i.test(token.href)) {
      // A package version or user@IPv4 in prose is not an email address.
      if (/\.\d+$/.test(token.href)) {
        out.push(plain(raw));
        continue;
      }
      const prev=out.at(-1);
      if (prev?.type==='text' && prev.raw===prev.text && !prev.escaped && token.href==='mailto:'+raw) {
        let at=prev.raw.length;
        while (prev.raw[at-1]==='_') at--;
        if (at<prev.raw.length && (!at || !/[a-zA-Z0-9.+-]/.test(prev.raw[at-1]))) {
          const address=prev.raw.slice(at)+raw;
          out.pop();
          if (at) out.push(plain(prev.raw.slice(0,at)));
          out.push(link(address,'mailto:'+address));
          continue;
        }
      }
    } else if (/^https?:\/\//i.test(token.href) && raw.endsWith(']')) {
      const trimmed=trimBrackets(raw);
      if (trimmed!==raw) {
        out.push(link(trimmed,token.href.slice(0,trimmed.length-raw.length)),plain(raw.slice(trimmed.length)));
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

export function restoreAutoLinks(token:Token) {
  // Enter through block-level containers only. In particular never turn
  // the label of an explicit link or an image into another link.
  if (token.type==='table') {
    const table=token as Tokens.Table;
    for (const row of [table.header,...table.rows]) {
      for (const cell of row) cell.tokens=repairInline(cell.tokens);
    }
  } else if ((token.type==='paragraph'||token.type==='heading'||token.type==='text') && token.tokens) {
    token.tokens=repairInline(token.tokens);
  }
}

