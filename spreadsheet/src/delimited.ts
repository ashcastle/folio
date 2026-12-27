const MAX_CELLS = 250_000, MAX_BYTES = 32 * 1024 * 1024;
const bad = (message: string): never => { throw new Error(message); };
const isXmlChar = (point: number) => point === 9 || point === 10 || point === 13 || point >= 32 && point <= 0xd7ff || point >= 0xe000 && point <= 0xfffd || point >= 0x10000 && point <= 0x10ffff;

/** Infer a consistent delimiter outside quoted fields, retaining Excel's common dialects. */
function csvDelimiter(text:string):string{
  const candidates=['\t',',',';','|'],samples:number[][]=[];
  let counts=[0,0,0,0],quoted=false,start=true,hasText=false;
  const record=()=>{if(hasText)samples.push(counts);counts=[0,0,0,0];hasText=false;start=true;};
  for(let i=0;i<Math.min(text.length,65536)&&samples.length<16;i++){
    const char=text[i];
    if(quoted){if(char==='"'){if(text[i+1]==='"')i++;else quoted=false;}continue;}
    if(char==='"'&&start){quoted=true;hasText=true;start=false;continue;}
    if(char==='\r'||char==='\n'){if(char==='\r'&&text[i+1]==='\n')i++;record();continue;}
    const delimiter=candidates.indexOf(char);hasText=true;
    if(delimiter>=0){counts[delimiter]++;start=true;}else start=false;
  }
  record();let best=',',score=0;
  for(const [index,candidate] of candidates.entries()){
    const frequencies=new Map<number,number>();
    for(const sample of samples)if(sample[index]>0)frequencies.set(sample[index],(frequencies.get(sample[index])??0)+1);
    const consistent=Math.max(0,...frequencies.values());
    if(consistent>score){score=consistent;best=candidate;}
  }
  return best;
}

export function delimitedRows(bytes:Uint8Array,warnings:Set<string>,format:'CSV'|'TSV'):string[][]{
  if(bytes.length>MAX_BYTES)bad(`${format} 파일은 32MB 이하로 열 수 있습니다.`);
  let text: string;
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { text = new TextDecoder('euc-kr', { fatal: true }).decode(bytes); warnings.add(`${format} 인코딩을 CP949/EUC-KR로 해석했습니다. 한글을 확인해 주세요.`); }
    }
  } catch { return bad(`${format} 문자 인코딩을 읽을 수 없습니다. UTF-8로 다시 저장해 주세요.`); }
  for (const char of text) if (!isXmlChar(char.codePointAt(0)!)) bad(`${format}에 XLSX로 저장할 수 없는 제어 문자가 있습니다.`);
  if (text.includes('\ufffd')) warnings.add(`${format} 원문에 대체 문자(�)가 있습니다. 원본 인코딩을 확인해 주세요.`);
  let delimiter='\t';
  if(format==='CSV'){
    const directive=/^sep=([^\r\n"])(?:\r\n?|\n|$)/i.exec(text);
    if(directive){delimiter=directive[1];text=text.slice(directive[0].length);}else delimiter=csvDelimiter(text);
  }
  const rows: string[][] = [], row: string[] = [];
  let field = '', quoted = false, closed = false, cells = 0, lastWasNewline = false;
  const finishCell = () => {
    if (++cells > MAX_CELLS) bad('편집 가능한 셀 수는 250,000개까지입니다.');
    if (row.length >= 16384) bad(`${format}의 열 수가 Excel 한도를 초과합니다.`);
    row.push(field); field = ''; closed = false;
  };
  const finishRow = () => { finishCell(); rows.push(row.splice(0)); };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]; lastWasNewline = false;
    if (quoted) {
      if (char === '"') { if (text[index + 1] === '"') { field += '"'; index++; } else { quoted = false; closed = true; } }
      else field += char;
    } else if (char === delimiter) finishCell();
    else if (char === '\r' || char === '\n') { if (char === '\r' && text[index + 1] === '\n') index++; finishRow(); lastWasNewline = true; }
    else if (closed) bad(`${format} 따옴표 뒤에 구분자 이외의 문자가 있습니다.`);
    else if (char === '"' && field === '') quoted = true;
    else field += char;
    if (field.length > 32767) bad(`${format} 셀 내용이 Excel의 32,767자 한도를 초과합니다.`);
  }
  if (quoted) bad(`${format}의 따옴표가 닫히지 않았습니다.`);
  if (!lastWasNewline || !rows.length) finishRow();
  return rows;
}
