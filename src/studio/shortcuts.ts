import type {Command} from './bridge';

const apple=()=>/Mac|iPhone|iPad/i.test(globalThis.navigator?.platform??'');
const keys:Record<string,string>={
  ArrowLeft:'←',Left:'←',ArrowRight:'→',Right:'→',ArrowUp:'↑',Up:'↑',ArrowDown:'↓',Down:'↓',
  Enter:'↩',Return:'↩',Tab:'⇥',PageUp:'⇞',PageDown:'⇟',Home:'↖',End:'↘',
  Backspace:'⌫',Delete:'⌦',Escape:'Esc',Space:'스페이스',Insert:'Ins',
};
const names:Record<string,string>={'⌃':'Ctrl','⌥':'Alt','⇧':'Shift','⌘':'Cmd'};

// Match the modifier prefix only. The final key may itself be "+" or "/",
// and some tools supply several alternatives or a sequence of keys.
export function formatShortcut(raw:string,mac=apple()):string{
  if(!raw)return '';
  const words=raw.replace(/^[⌃⌥⇧⌘]+/,mods=>Array.from(mods,m=>names[m]+'+').join(''));
  const result=words.replace(/\b(?:(?:Mod|Ctrl|Cmd|Alt|Shift)\+)+/g,mods=>{
    const primary=mods.includes('Mod+')||mods.includes('Cmd+');
    const ctrl=mods.includes('Ctrl+'),alt=mods.includes('Alt+'),shift=mods.includes('Shift+');
    if(mac)return (ctrl?'⌃':'')+(alt?'⌥':'')+(shift?'⇧':'')+(primary?'⌘':'');
    return (ctrl&&primary?'Meta+':'')+(primary||ctrl?'Ctrl+':'')+(alt?'Alt+':'')+(shift?'Shift+':'');
  }).replace(/\bPeriod\b/g,'.').replace(/\bPlus\/Minus\b/g,'+ / −');
  return mac?result.replace(/[A-Za-z]+/g,k=>keys[k]??k):result;
}

// The frame owns file and tab shortcuts. A catalog action like Free Transform
// can still run from the menu, but advertising the frame's ⌘T for it is wrong.
const fileKeys:Record<string,RegExp>={
  N:/^(?:new|file\.new(?:Dialog)?|app\.newDocumentDialog|session\.new)$/,
  O:/^(?:open|file\.open|app\.openDialog|session\.open|ui\.open)$/,
  W:/^(?:close|file\.close|window\.close)$/,
  S:/^(?:qsave|file\.save|app\.save|session\.save)$/,
  'Shift+S':/^(?:saveas|file\.saveAs|file\.save_as|app\.saveDialog|session\.save_as)$/,
};
function available(id:string,chord:string){
  if(!/^(?:(?:Cmd|Mod|Ctrl|Shift)\+)+[A-Z]$/.test(chord))return true;
  const primary=/\b(?:Cmd|Mod)\+/.test(chord),ctrl=chord.includes('Ctrl+');
  if(!primary&&!ctrl)return true;
  const letter=chord.slice(-1);
  if(primary&&ctrl)return letter!=='S';
  const key=(chord.includes('Shift+')?'Shift+':'')+letter;
  if(key==='T'||key==='Shift+P')return false;
  return !fileKeys[key]||fileKeys[key].test(id);
}
export function commandShortcut(cmd:Command,mac=apple()):string{
  const chords=(cmd.shortcut??'').split(' / ').filter(key=>available(cmd.id,key));
  return formatShortcut(chords.join(' / '),mac);
}
