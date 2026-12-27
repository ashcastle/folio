// The generic editor receives one opaque 'opts' parameter for these actions.
// Reuse its nested fields, conversion to EMUs and command history. Do not
// parse a TypeScript type string or change the underlying command schema.
type Parameter = { name: string; label?: string; optional?: boolean; kind?: string };
type Command = { params: Parameter[] };

export function pptxCommandFields<T extends Command>(
  id: string, command: T | undefined, gallery: ReadonlyArray<{shapes: string[]}>,
) {
  const shape = id === 'addSlideShape';
  if (!command || (!shape && id !== 'addSlideTextBox')) return command;
  const placement = [
    {name: 'x', label: '가로 위치', kind: 'emu'},
    {name: 'y', label: '세로 위치', kind: 'emu'},
    {name: 'w', label: '너비', kind: 'emu', positive: true},
    {name: 'h', label: '높이', kind: 'emu', positive: true},
  ];
  const fields = [
    ...(shape ? [{name:'preset', label:'도형', kind:'enum', enumValues:[...new Set(gallery.flatMap(group=>group.shapes))]}] : []),
    ...placement,
    {name:'text', label:'내용', kind:'string', optional:shape},
    ...(shape ? [{name:'textAnchor', label:'세로 맞춤', kind:'enum', enumValues:['t','ctr','b'], optional:true}] : []),
    {name:'name', label:'개체 이름', kind:'string', optional:true},
  ].map(field=>({...field,folioGeometry:true}));
  const params = command.params.map(param=>param.name !== 'opts' ? param : {
    ...param, label:shape?'도형 설정':'텍스트 상자 설정', kind:'object', fields,
    initialValue:{
      ...(shape ? {preset:'rect'} : {}), x:360000, y:360000,
      w:shape?1800000:2880000, h:shape?1080000:540000,
    },
  });
  return {...command, params};
}

export function pptxGeometryOption(key: string, value: string, shapeLabel: (value:string)=>string) {
  if (key === 'preset') return shapeLabel(value);
  if (key === 'textAnchor') return value === 't' ? '위쪽' : value === 'ctr' ? '가운데' : value === 'b' ? '아래쪽' : value;
  return value;
}

