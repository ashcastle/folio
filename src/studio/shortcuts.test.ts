import {expect,it} from 'vitest';
import {buildActions,filterActions} from './actions';
import type {Command} from './bridge';
import {commandShortcut,formatShortcut} from './shortcuts';

const prefs={favorites:[],recent:[],sequences:[]};
const command=(id:string,shortcut:string):Command=>({
  id,shortcut,label:'Action',menu:['Edit','Action'],params:'{}',enabled:true,aliases:[]
});

it('orders Mac modifiers and keeps the physical Control key distinct from the primary modifier',()=>{
  expect(formatShortcut('Cmd+Shift+Alt+K',true)).toBe('⌥⇧⌘K');
  expect(formatShortcut('Cmd+Ctrl+=',true)).toBe('⌃⌘=');
  expect(formatShortcut('Mod+Left / Alt+Left',true)).toBe('⌘← / ⌥←');
  expect(formatShortcut('Mod+G / F3 / Shift+F4 / Mod+PageDown',true)).toBe('⌘G / F3 / ⇧F4 / ⌘⇟');
  expect(formatShortcut('Mod+Y / Mod+Shift+Z',false)).toBe('Ctrl+Y / Ctrl+Shift+Z');
  expect(formatShortcut('Cmd+Alt+S',false)).toBe('Ctrl+Alt+S');
  expect(formatShortcut('Cmd+Ctrl+S',false)).toBe('Meta+Ctrl+S');
});
it('keeps punctuation, ranges and sequences intact',()=>{
  expect(formatShortcut('Ctrl+Shift++',true)).toBe('⌃⇧+');
  expect(formatShortcut('Cmd+/',true)).toBe('⌘/');
  expect(formatShortcut('Cmd+Alt+[ / ]',true)).toBe('⌥⌘[ / ]');
  expect(formatShortcut('F5-F9, F6+F7, F7+F8, Cmd+6-7',true)).toBe('F5-F9, F6+F7, F7+F8, ⌘6-7');
  expect(formatShortcut('Period + n + Period',true)).toBe('. + n + .');
});
it('does not advertise shortcuts intercepted by the workspace or the anchor of a different recipe',()=>{
  expect(commandShortcut(command('edit.freeTransform','Cmd+T'),true)).toBe('');
  expect(commandShortcut(command('file.place','Cmd+Shift+P'),true)).toBe('');
  expect(commandShortcut(command('window.search','Cmd+Ctrl+S'),true)).toBe('');
  expect(commandShortcut(command('styles.apply','Mod+Shift+S / F6'),true)).toBe('F6');
  expect(commandShortcut(command('file.save','Mod+S / Shift+F12'),true)).toBe('⌘S / ⇧F12');
  expect(commandShortcut(command('type.createOutlines','Cmd+Shift+O'),true)).toBe('⇧⌘O');
  const actions=buildActions('grid',[command('file.new','Cmd+N')],{},prefs);
  const anchored=actions.filter(a=>a.recipe&&a.cmd&&a.id!==a.cmd.id);
  expect(anchored.length).toBeGreaterThan(0);
  expect(anchored.every(a=>!a.shortcut)).toBe(true);
});
it('retains raw command names and makes the displayed key combination searchable',()=>{
  const actions=buildActions('word',[command('test.goBack','Mod+Shift+G')],{},prefs);
  const a=actions.find(x=>x.id==='test.goBack')!;
  expect(a.cmd!.shortcut).toBe('Mod+Shift+G');
  expect(['⇧⌘G','Ctrl+Shift+G']).toContain(a.shortcut);
  for(const key of [a.shortcut!,'Mod+Shift+G'])expect(filterActions(actions,key,prefs,'all')[0]).toBe(a);
});

