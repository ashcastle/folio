import {homedir} from 'node:os';

// Scan decoded bytes. A valid hash only establishes identity, not privacy.
// Search short prefixes in native code before decoding small windows of a large module.
const patterns=[
  ['/Users/',/^\/Users\/[^/\x00\s]+\//i],['/home/',/^\/home\/[^/\x00\s]+\//,true],
  ['/'+'root/',/./,true],['/tmp/',/./],['/var/folders/',/./],
  ['\\Users\\',/^\\Users\\[^\\\x00\s]+\\/i],
  ['-----BEGIN ',/^-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['gh',/^gh[pousr]_[A-Za-z0-9]{30,}/],['github_pat_',/^github_pat_[A-Za-z0-9_]{40,}/],
  // WASM string pools concatenate SVG "mask-" attributes and language tags.
  ['sk-',/^sk-[A-Za-z0-9_-]{40,}/,true],
  ['sk-proj-',/^sk-proj-[A-Za-z0-9_-]{40,}/],['sk-or-v1-',/^sk-or-v1-[A-Za-z0-9_-]{40,}/],
  ['AKIA',/^AKIA[A-Z0-9]{16}(?![A-Z0-9])/],['AIza',/^AIza[A-Za-z_0-9-]{35}/],
  ['npm_',/^npm_[A-Za-z0-9]{36,}/],['xox',/^xox[baprs]-[a-zA-Z0-9-]{22,}/],
];
export function checkModule(id,bytes){
  const fail=()=>{throw Error('Review a possible local path or credential in the decoded module: '+id);};
  const home=homedir();
  if(home!=='/root'&&home.length>3 && (bytes.includes(home+'/')||bytes.includes(home+'\\')))fail();
  for(const [start,test,absolute] of patterns){
    for(let i=bytes.indexOf(start);i!==-1;i=bytes.indexOf(start,i+start.length)){
      if(absolute&&i>0&&/[\w./-]/.test(String.fromCharCode(bytes[i-1])))continue;
      if(test.test(bytes.toString('latin1',i,i+240)))fail();
    }
  }
}
