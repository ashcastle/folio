/** Original 16 px toolbar artwork, drawn on an integer grid for XP-style chrome. */
const rect = (x: number, y: number, width: number, height: number, fill: string) => `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`;
const path = (d: string, fill: string) => `<path d="${d}" fill="${fill}" fill-rule="evenodd"/>`;
const ink = '#172d57', blue = '#245fbb', lightBlue = '#91c5ff', paper = '#fffef5';
const file = path('M3 1H10L14 5V15H3Z', ink)
  + path('M4 2H9V6H13V14H4Z', paper)
  + path('M10 2V5H13Z', lightBlue);
const undo = path('M6 1V4H10V5H12V6H13V8H14V11H13V13H11V14H8V12H10V11H11V8H10V7H6V10L1 5Z', '#21468b')
  + path('M5 3V5H10V6H11V7H12V11H11V12H9V13H11V12H12V11H13V8H12V6H10V5H5V3L3 5L5 7V6H9V5H5Z', '#71a4f3');

const icons: Record<string, string> = {
  'sheet-picture':rect(0,1,16,14,ink)+rect(1,2,14,12,paper)+rect(2,3,12,10,'#b6defa')+
    rect(10,4,3,3,'#ffca28')+path('M2 10L5 6L9 11L11 8L14 11V13H2Z','#378349')+path('M2 12L6 9L10 13H2Z','#85bb48'),
  'sheet-chart':rect(0,1,1,14,ink)+rect(0,14,16,1,ink)+rect(2,7,3,6,'#245fbb')+rect(7,2,3,11,'#b73c2e')+
    rect(12,5,3,8,'#317b43')+rect(2,7,2,5,'#7daeff')+rect(7,2,2,10,'#ff885a')+rect(12,5,2,7,'#87bf54'),
  'wrap-text':rect(1,2,13,2,ink)+rect(1,6,11,2,ink)+rect(1,11,5,2,ink)
    +path('M12 6H14V7H15V12H14V13H10V15L7 12L10 9V11H13V8H12Z',blue),
  'hwp-document': file
    + rect(1,6,12,9,'#11528b') + rect(2,7,10,7,'#1983c2')
    + rect(5,8,4,1,'#ffffff') + rect(4,10,6,1,'#ffffff') + rect(5,11,1,2,'#ffffff')
    + rect(8,11,1,2,'#ffffff') + rect(5,13,4,1,'#ffffff'),
  'pdf-document': file
    + rect(1,6,14,8,'#8b2421') + rect(2,7,12,6,'#be322a')
    + path('M2 8H5V11H3V12H2ZM3 9V10H4V9ZM6 8H8V9H9V11H8V12H6ZM7 9V11H8V9ZM10 8H13V9H11V10H13V11H11V12H10Z','#fff'),
  presentation: rect(1,1,14,11,'#71330c')+rect(2,2,12,9,paper)+rect(2,2,12,2,'#e87627')
    +rect(4,6,4,1,'#945120')+rect(4,8,6,1,'#945120')+path('M9 5H12V8H9Z','#eeaa37')+path('M7 12H9V14H12V15H4V14H7Z',ink),
  markdown: rect(0,2,16,12,ink)+rect(1,3,14,10,paper)
    +path('M2 11V5H4L6 8L8 5H9V11H7V8L6 10L4 8V11Z',ink)+path('M11 5H13V8H15L12 11L9 8H11Z',blue),
  'sheet-document': rect(1,1,14,14,'#243c3c')+rect(2,2,12,12,'#f5f0e5')+rect(2,2,12,3,'#d6ae74')+rect(5,5,1,9,'#708782')+rect(10,5,1,9,'#708782')+rect(2,8,12,1,'#708782')+rect(2,11,12,1,'#708782')+rect(11,12,3,2,'#d57151'),
  'sort-asc': path('M1 1H5V2H6V7H4V5H2V7H0V2H1ZM2 2V4H4V2Z','#16429a')+path('M1 9H6V10H5V11H4V12H3V13H6V15H0V13H1V12H2V11H3V10H1Z','#d12b23')+path('M10 2H12V10H15L11 15L7 10H10Z','#333'),
  'sort-desc': path('M1 1H6V2H5V3H4V4H3V5H6V7H0V5H1V4H2V3H3V2H1Z','#d12b23')+path('M1 9H5V10H6V15H4V13H2V15H0V10H1ZM2 10V12H4V10Z','#16429a')+path('M10 2H12V10H15L11 15L7 10H10Z','#333'),
  filter: path('M1 2H15V4L10 9V14H6V9L1 4Z','#434b3f')+path('M2 3H14L9 8V13H7V8Z','#e8d256'),
  'file-text': file
    + rect(5, 8, 6, 1, '#507baa') + rect(5, 10, 7, 1, '#507baa') + rect(5, 12, 4, 1, '#507baa'),
  'file-new': file + rect(1, 5, 5, 2, '#14821b') + rect(3, 3, 2, 6, '#14821b'),
  'folder-open': path('M1 4H2V2H7L9 4H14V7H16L13 14H1Z', '#80591b')
    + path('M3 3H7V5H13V7H5L2 12V5H3Z', '#ffdf73')
    + path('M5 8H14L12 13H2Z', '#efbd46')
    + rect(5, 8, 9, 1, '#fff0a7') + rect(3, 12, 9, 1, '#d79524'),
  save: path('M2 1H13L15 3V15H1V2Z', '#173465')
    + path('M2 2H4V7H12V2H13V4H14V14H12V9H4V14H2Z', '#3f77c5')
    + rect(5, 2, 6, 4, '#e9edf1') + rect(8, 2, 2, 3, '#738497')
    + rect(5, 10, 6, 4, '#fffef5') + rect(6, 11, 4, 1, '#a3a7a7')
    + rect(2, 3, 1, 9, '#93b6ec'),
  'undo-2': undo,
  'redo-2': `<g transform="translate(16 0) scale(-1 1)">${undo}</g>`,
  bold: path('M4 2H10V3H12V6H10V7H12V8H13V11H12V13H4V11H5V4H4ZM7 4V6H10V4ZM7 8V11H10V10H11V9H10V8Z', 'currentColor'),
  italic: path('M7 2H13V4H11L7 11H10V13H3V11H5L9 4H7Z', 'currentColor'),
  underline: path('M3 2H6V3H5V9H6V10H10V9H11V3H10V2H13V10H12V11H11V12H5V11H4V10H3Z', 'currentColor')
    + rect(3, 14, 10, 1, 'currentColor'),
  'align-left': rect(2, 2, 12, 2, '#252525') + rect(2, 5, 8, 2, '#252525')
    + rect(2, 8, 12, 2, '#252525') + rect(2, 11, 8, 2, '#252525'),
  'align-center': rect(2, 2, 12, 2, '#252525') + rect(4, 5, 8, 2, '#252525')
    + rect(2, 8, 12, 2, '#252525') + rect(4, 11, 8, 2, '#252525'),
  'align-right': rect(2, 2, 12, 2, '#252525') + rect(6, 5, 8, 2, '#252525')
    + rect(2, 8, 12, 2, '#252525') + rect(6, 11, 8, 2, '#252525'),
  'rows-3': rect(2, 2, 12, 2, '#252525') + rect(2, 5, 12, 2, '#252525')
    + rect(2, 8, 12, 2, '#252525') + rect(2, 11, 12, 2, '#252525'),
  'table-2': rect(1, 2, 14, 12, ink) + rect(2, 3, 12, 10, '#fff')
    + rect(2, 3, 12, 3, '#538bcc') + rect(2, 3, 12, 1, '#a2ccff')
    + rect(1, 6, 14, 1, '#506882') + rect(1, 10, 14, 1, '#506882')
    + rect(5, 3, 1, 10, '#506882') + rect(10, 3, 1, 10, '#506882'),
  search: path('M4 1H8V2H10V4H11V8H10V10H8V11H4V10H2V8H1V4H2V2H4ZM4 3H3V4H2V8H3V9H4V10H8V9H9V8H10V4H9V3H8V2H4Z', '#204273')
    + path('M4 3H8V4H9V8H8V9H4V8H3V4H4Z', '#bce3fa')
    + rect(4, 3, 3, 2, '#fff')
    + path('M10 9L15 14L14 15L9 10Z', '#292d35')
    + path('M11 10L15 14L14 15L10 11Z', '#346eb5'),
  'panel-right-close': rect(1, 2, 14, 12, ink) + rect(2, 3, 12, 10, '#fff')
    + rect(9, 3, 5, 10, '#c3c1b7') + rect(9, 3, 1, 10, '#808080')
    + path('M4 5L7 8L4 11V9H2V7H4Z', blue),
  plus: rect(3, 7, 10, 2, 'currentColor') + rect(7, 3, 2, 10, 'currentColor'),
  'return-home': path('M1 8L8 1L11 4V2H13V6L16 9H14V15H3V9H1Z', '#684724')
    + path('M4 8L8 4L13 9V14H4Z', '#fff7c5') + rect(6,9,4,5,'#3868b3')
    + path('M0 8L8 0L16 8L15 9L8 3L1 9Z', '#bb4320') + rect(8,10,1,1,'#ffcf4b'),
  minus: rect(3, 7, 10, 2, 'currentColor'),
  x: path('M3 3H5V4H6V5H7V6H9V5H10V4H11V3H13V5H12V6H11V7H10V9H11V10H12V11H13V13H11V12H10V11H9V10H7V11H6V12H5V13H3V11H4V10H5V9H6V7H5V6H4V5H3Z', 'currentColor'),
  square: path('M3 3H13V13H3ZM4 6V12H12V6Z', 'currentColor'),
  check: path('M1 7H3V9H5V11H6V9H7V7H8V5H9V3H11V1H14V3H12V5H11V7H10V9H9V11H8V13H7V15H5V13H3V11H1Z', '#14671a')
    + path('M2 8H3V10H5V12H6V10H7V8H8V6H9V4H10V3H12V2H13V3H11V5H10V7H9V9H8V11H7V13H6V14H5V12H3V10H2Z', '#45ab43'),
  sparkles: path('M6 1H8V4H10V6H13V8H10V10H8V13H6V10H4V8H1V6H4V4H6Z', '#9a6800')
    + path('M7 3V5H9V7H11H9V9H7V11V9H5V7H3H5V5H7Z', '#ffd742')
    + rect(12, 1, 2, 4, '#557acf') + rect(11, 2, 4, 2, '#557acf')
    + rect(12, 11, 1, 4, '#4c78c3') + rect(11, 12, 3, 1, '#4c78c3'),
  printer: path('M4 1H12V5H14V6H15V12H12V15H4V12H1V6H2V5H4Z', '#374a64')
    + rect(5, 2, 6, 4, paper) + rect(6, 3, 4, 1, '#a0a7aa')
    + rect(2, 6, 12, 5, '#b1b9c5') + rect(3, 6, 10, 1, '#edf1f5')
    + rect(11, 8, 2, 1, '#30953b') + rect(4, 9, 8, 3, '#65768d')
    + rect(5, 10, 6, 4, paper) + rect(6, 11, 4, 1, '#8b9298') + rect(6, 13, 3, 1, '#8b9298'),
};

export function icon(name: string): string {
  const drawing = icons[name];
  if (!drawing) return '';
  return `<svg class="xp-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="none" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${drawing}</svg>`;
}
