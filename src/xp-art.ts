// Original Folio artwork. The larger launcher icons have their own silhouettes,
// highlights and shadows. The toolbars keep the smaller pixel-aligned drawings.
const colors={
  blue:['#bfeeff','#4082eb','#153485'],paper:['#fff','#f3f6ff','#9db0d7'],
  gold:['#fff9b7','#ffcf4b','#cd7601'],green:['#dfff9b','#6ec93d','#187622'],
  red:['#ffe0ad','#f65d38','#ae1e09'],cyan:['#ceffff','#55cddb','#127da0'],
  violet:['#ead7ff','#9966d9','#552b98'],metal:['#fdfdfc','#c4cddc','#5c7289'],
  slate:['#93aac5','#405575','#19263c'],wood:['#ffe897','#ff9d2e','#9f3411']
};
type Paint=keyof typeof colors;
const path=(d:string,fill:string,stroke?:string,w=1)=>`<path d="${d}" fill="${fill}"${stroke?` stroke="${stroke}" stroke-width="${w}"`:''}/>`;
const paint=(d:string,fill:Paint,stroke='#44527a')=>path(d,'@'+fill,stroke);
const line=(d:string,c='#fff',w=1)=>path(d,'none',c,w);
const circle=(x:number,y:number,r:number,c:string,stroke='none')=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}" stroke="${stroke}"/>`;
const group=(s:string,t:string)=>`<g transform="${t}">${s}</g>`;
const page=paint('M9 3H31L41 13V43H9Z','paper','#415d94')+line('M10 41V4H30')+paint('M30 3V14H41Z','metal','#6179a1')+line('M13 19H35M13 23H35M13 27H35M13 31H35M13 35H30','#8ca6c8',1.4);
const fileFolder=paint('M3 11L18 8L22 12L40 9L43 34L7 42Z','gold','#b37500')+paint('M7 15L39 11V33L9 38Z','paper')+paint('M8 22L45 16L41 38L5 43Z','gold','#b37500')+line('M7 40L9 23L44 17');
const sky=paint('M4 10L41 6L44 36L7 41Z','paper')+paint('M7 13L38 9L41 33L10 37Z','blue','#4786b1')+circle(29,17,4,'#fff6aa')+paint('M9 30Q19 17 26 26Q34 18 40 23L41 33L10 37Z','green','#559131')+line('M7 39L43 35');
const pencil=paint('M5 41L10 29L35 4Q40 1 44 9L18 36Z','wood','#884410')+path('M6 40L10 30L17 36Z','#ffeaaf')+path('M5 41L8 35L11 38Z','#263349')+paint('M31 8L34 5L42 12L39 15Z','metal')+line('M13 29L32 10');
const brush=paint('M13 31L34 5C40 -1 47 1 42 8L20 34Z','wood','#82390c')+line('M25 20L39 4','#ffe685',2)+paint('M10 29L19 21L26 28L18 37Z','metal')+line('M12 29L19 23')+paint('M2 42C10 40 4 29 12 29C24 30 22 47 2 42Z','slate','#283244')+path('M3 42Q9 40 10 35L16 39Q13 44 3 42Z','#ed3826');
const film=paint('M6 16H42V41H6Z','slate','#162943')+paint('M8 18H40V38H8Z','blue')+paint('M3 9L39 2L41 9L5 16Z','slate')+line('M9 8L14 13M20 6L25 11M31 4L36 9','#fff',4)+path('M19 20L34 28L19 36Z','#feffdf');
const cube=paint('M3 14L23 3L44 13L24 25Z','cyan')+paint('M3 14L24 25V45L3 33Z','blue')+paint('M24 25L44 13V33L24 45Z','blue')+line('M4 15L24 26L43 15M24 26V43','#e2fdff',1.6);
const glass=paint('M26 30L31 25L45 39Q46 44 40 45Z','blue','#194890')+circle(18,18,15,'@metal','#405d8a')+circle(18,18,12,'@cyan','#3f6295')+line('M9 18Q10 9 19 9','#fff',2.5);
const globe=circle(24,24,21,'@green','#237324')+path('M7 21Q12 1 31 7Q40 10 41 18Q19 12 7 21Z','#ffffff70');
const arrow=path('M10 24L26 10V19H37V29H26V38Z','#fff','#537f3f');
const notes=paint('M17 7L42 3V33Q35 42 29 36Q23 29 37 27V13L21 16V37C16 46 3 45 4 37Q5 31 17 31Z','blue','#123680')+line('M18 30V8L40 4');
const art:Record<string,string>={
  'new-docx':group(
    paint('M8 4H32L41 13V43H8Z','paper','#355287')+line('M10 41V6H30')+
    paint('M31 4V14H41Z','gold','#ad6a1e')+path('M13 10H27V16H13Z','#2264be')+
    line('M14 22H35M14 27H35M14 32H35M14 37H26','#4a6daf',2)+paint('M4 10H10V31L7 28L4 31Z','blue','#174491'),
    'rotate(-5 24 24)'),
  'new-hwpx':group(
    paint('M7 6Q7 3 11 3H39V42H11Q7 42 7 38Z','cyan','#21627c')+
    paint('M10 38H39V43H10Q6 41 10 38Z','paper','#21627c')+line('M13 5V36','#16657e',2)+
    line('M5 10H14M5 17H14M5 24H14M5 31H14','#fff7d0',2)+path('M24 7H35V33H24Z','#fffdf0','#20607a')+
    line('M28 11H31M27 14H32M27 19H32M27 22H32','#254b64',1.6)+path('M28 26H32V30H28Z','#da5522'),
    'rotate(5 24 24)'),
  'new-xlsx':paint('M3 6H44V39H3Z','paper','#216459')+paint('M3 6H44V14H3Z','cyan','#216459')+
    line('M5 8H42','#ecfffc')+path('M4 15H13V38H4Z','#adddcf')+
    line('M4 22H43M4 30H43M13 14V38M23 14V38M33 14V38','#317668',1.2)+paint('M13 14H23V22H13Z','gold','#835308')+
    line('M17 39L27 30L32 34L44 22','#fff',6)+line('M17 39L27 30L32 34L44 22','#167550',3.3)+circle(44,22,2.8,'@green','#125735'),
  'new-pptx':line('M24 29V36L13 44M24 36L35 44','#334b69',3)+
    paint('M5 7H43V34H5Z','paper','#86532c')+paint('M2 4H46V10H2ZM3 32H45V36H3Z','wood','#a34a17')+
    line('M4 6H44')+paint('M18 13L33 21L18 29Z','red','#af3b1b')+line('M20 26V16L27 20','#ffdc9b'),
  'new-md':paint('M4 6H44V41H4Z','slate','#24395c')+line('M6 8H42','#acc8e4')+
    line('M14 16L11 31M21 16L18 31M9 21H24M8 27H23','#fcfeff',2.7)+
    line('M28 18H38M28 23H36M28 28H34','#abbfdd',2)+path('M30 34H40V37H30Z','#ffd65c'),
  'new-template':fileFolder+group(page,'translate(8 6) scale(.82)')+group(pencil,'translate(15 14) scale(.70)'),
  photo:sky+group(brush,'translate(13 13) scale(.72)'),light:sky+circle(34,12,10,'@gold','#e8a423')+line('M29 10Q30 6 35 6','#fff',2),
  vector:paint('M3 37L17 12L27 35Z','green','#428c32')+circle(28,17,11,'@red','#99250f')+paint('M20 24H44V43H20Z','blue')+path('M6 9L22 20L14 21L11 28Z','#fff','#112a50'),
  fig:paint('M3 5H44V36H3Z','metal')+paint('M6 8H41V32H6Z','paper')+path('M6 8H41V14H6ZM8 16H16V30H8Z','#3372d6')+circle(26,22,6,'@red')+paint('M26 21L42 33L35 34L39 41L35 43L31 35L26 40Z','paper','#192b56'),
  design:group(page,'rotate(-12 24 23)')+group(page,'translate(8 6) scale(.86)')+paint('M20 23H29V36H20Z','violet','#482779')+path('M31 23H40V25H31ZM31 28H40V30H31ZM31 33H40V35H31Z','#48658d'),
  film,ani:group(sky,'rotate(12 24 24)')+group(sky,'translate(-4 6) scale(.94)')+circle(35,33,11,'@green','#236b24')+path('M32 26L42 33L32 40Z','#fff'),
  effect:film+path('M33 2L36 13L47 17L36 20L32 32L29 20L17 17L29 13Z','#ffff9c','#eda220'),
  sound:circle(17,25,15,'@metal','#6f82a2')+circle(17,25,9,'@paper')+circle(17,25,4,'#7691b5')+notes,
  cad:paint('M4 14L35 9L44 39L13 44Z','blue')+line('M11 25L35 20M13 31L37 26M15 37L39 32M14 16L21 41M20 15L27 40M26 14L33 39','#d8ebff')+paint('M12 37L20 7H26L37 39L32 35L23 15L16 33Z','metal')+circle(23,8,5,'@red','#822f1b'),
  solid:cube,texture:cube+group(brush,'translate(13 9) scale(.8)'),
  material:circle(18,17,14,'@green','#407e30')+circle(31,28,14,'@violet','#442b7f')+circle(12,34,10,'@gold','#ab5b0d'),
  batch:group(sky,'translate(9 -2) scale(.89)')+group(sky,'translate(3 3) scale(.89)')+group(sky,'translate(-3 9) scale(.89)'),
  pdf:page+paint('M4 12H26V22H4Z','red','#8f301e')+line('M8 17H22','#fff',2)+group(glass,'translate(14 15) scale(.7)'),
  back:globe+arrow,forward:group(globe+arrow,'translate(48 0) scale(-1 1)'),
  up:fileFolder+group(globe+arrow,'translate(47 0) rotate(90) scale(.63)'),
  search:glass,folder:fileFolder,
  views:paint('M3 7H45V41H3Z','paper')+path('M4 8H44V15H4Z','#4979d7')+line('M8 23H15M8 33H15M20 23H27M20 33H27M32 23H39M32 33H39','#7eaddd',7),
};
art.word=art['new-docx']+group(pencil,'translate(15 14) scale(.7)');
art.grid=art['new-xlsx']+group(glass,'translate(15 14) scale(.7)');
art.deck=art['new-pptx']+group(brush,'translate(15 14) scale(.7)');
let serial=0;
export function xpPicture(id:string){
  const shape=art[id];
  if(!shape)return '';
  const prefix='folioPicture'+(++serial)+'-';
  const defs=Object.entries(colors).filter(([key])=>shape.includes('@'+key))
    .map(([key,[a,b,c]])=>`<linearGradient id="${prefix+key}" x2="65%" y2="100%"><stop stop-color="${a}"/><stop offset=".55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="xp-picture" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true" stroke-linejoin="round" fill-rule="evenodd"><defs>${defs}</defs>${shape.replace(/@(\w+)/g,(_,key)=>'url(#'+prefix+key+')')}</svg>`;
}
export function illustrateChoices(root:Element){
  for(const b of root.querySelectorAll<HTMLButtonElement>('.startup-choices [data-startup-action],.studio-choices [data-studio],#startup-batch')){
    const picture=xpPicture(b.dataset.startupAction||b.dataset.studio||'batch');
    if(!picture)continue;
    b.querySelector('svg')?.remove();
    b.insertAdjacentHTML('afterbegin',picture);
  }
}
