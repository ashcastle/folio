import {label,language} from '../ui-language'
import {ids,tools} from './catalog'

// Display only. Parameter docs mix prose with case-sensitive format tokens.
// Don't rewrite the actual protocol, file suffixes, saved names or attributions.
const editorNames=new Map<string,string>(ids.map(id=>[tools[id].engine,tools[id].title]))
export function studioDescription(text:string) {
  return text.replace(' (`soundcraft-cli mcp --connect`)','')
    .replace(/"(?:\\.|[^"\\])*"|`[^`]*`|(^|[^\w./"`])([A-Z][a-zA-Z]*Craft)\b/g,(match,before,key)=>{
      // Quoted ICC names and code spans must be copied verbatim.
      if(!key)return match
      const editor=editorNames.get(key)
      return editor?before+label(editor):match
    })
}

export function disabledReason(id:string,reason?:string) {
  if(!reason)return reason
  const en=language()==='en'
  if(id==='image.detectFaces'&&/face detection isn't available/i.test(reason))
    return en?'Face detection is unavailable in Folio.':'Folio에서는 얼굴 감지를 지원하지 않습니다.'
  if(id==='file.importVanishingPoint'&&reason.includes('.vpe'))
    return en?'Folio cannot import Vanishing Point Exchange (.vpe) files.':'Folio에서는 소실점 교환 파일(.vpe)을 불러올 수 없습니다.'
  return studioDescription(reason)
}

// Keep protocol keys and project data intact. Translate only feedback at
// the boundary where Studio presents it to a person.
const choices: [RegExp, string][] = [
  [/no gaps to close/i,'닫을 빈 구간이 없습니다.'],
  [/no field .+ in the source data/i,'선택한 표의 첫 행에서 필드 이름을 확인하세요. 같은 이름이 여러 번 나오는지도 확인하세요.'],
  [/track is locked/i,'잠긴 트랙입니다. 타임라인에서 트랙의 잠금을 해제하세요.'],
  [/not enough media .* for this trim/i,'원본 클립의 시작과 끝을 넘지 않도록 조절하세요.'],
  [/would make a clip shorter than one frame/i,'클립의 길이는 한 프레임 이상이어야 합니다.'],
  [/this is for boards|make one with File [▸›>] New board/i,'보드에서 쓰는 도구입니다. 파일 메뉴에서 새 보드를 여세요.'],
  [/no objects to array/i,'복제할 개체를 먼저 선택하세요. 잠긴 도면층의 개체는 제외됩니다.'],
  [/no shutter .*aperture.*ISO/i,'셔터 속도·조리개·ISO 정보가 있는 사진을 기준으로 선택하세요.'],
  [/layer reaching past its right edge/i,'선택한 프레임 오른쪽으로 튀어나온 레이어를 안쪽으로 옮기세요.'],
  [/this scene has no camera/i,'타임라인에서 카메라를 먼저 추가하세요.'],
  [/selection has no shapes/i,'채우기 색을 바꿀 도형을 선택하세요. 글자는 글자 색 설정을 사용하세요.'],
  [/camera belongs to a scene/i,'기호 편집을 마치고 장면으로 돌아가 카메라를 설정하세요.'],
  [/not in vector edit mode/i,'벡터 개체를 더블 클릭해 점 편집을 시작하세요.'],
  [/not a type layer/i,'글자 레이어를 선택하세요.'],
  [/not a shape layer/i,'도형 레이어를 선택하세요.'],
  [/no work path/i,'먼저 펜 도구로 작업 패스를 만드세요.'],
  [/no audio or video/i,'이 슬라이드에 오디오나 동영상이 없습니다.'],
  [/no sketch is being edited/i,'새 스케치를 만들거나 기존 스케치의 편집을 시작하세요.'],
  [/must be a function node/i,'함수 노드를 선택하고 해당 노드 번호를 입력하세요.'],
  [/asset warp bends/i,'모양을 변형하려면 도형이나 이미지를 선택하세요. 기호나 글자는 먼저 분리하세요.'],
  [/not between two property keyframes/i,'같은 속성의 두 키프레임 사이로 재생 헤드를 옮기세요.'],
  [/select (an|one) image/i,'이미지 한 개를 선택하세요.'],
  [/select a frame/i,'프레임을 선택하세요.'],
  [/no (open |active )?(document|drawing|project)|no workbook/i,'파일을 열거나 새 작업을 시작하세요.'],
  [/no selection|nothing selected|select .*first|requires a selection/i,'작업할 대상을 먼저 선택하세요.'],
  [/nothing to undo/i,'실행 취소할 작업이 없습니다.'],
  [/nothing to redo/i,'다시 실행할 작업이 없습니다.'],
  [/locked layer|layer .*locked/i,'잠긴 레이어입니다. 편집하려면 레이어 잠금을 해제하세요.'],
  [/read.only|protected (sheet|document)|document is protected/i,'읽기 전용이거나 보호된 문서입니다. 쓰기 권한을 확인하세요.'],
  [/permission denied|notallowederror|access denied/i,'접근 권한이 없습니다. 파일 위치와 앱 권한을 확인하세요.'],
  [/password|encrypted/i,'암호가 필요한 파일입니다. 문서의 보호 설정을 확인하세요.'],
  [/too large|exceed[s ]|size limit/i,'처리할 수 있는 크기를 넘었습니다. 파일 크기나 작업 범위를 줄여 보세요.'],
  [/out of memory|allocation failed/i,'사용 가능한 메모리가 부족합니다. 다른 문서를 닫은 뒤 다시 시도하세요.'],
  [/unsupported (?:file|format)|unknown (?:image|file) format/i,'이 파일 형식을 읽을 수 없습니다. 파일의 형식과 확장자를 확인하세요.'],
  [/unexpected eof|unexpected end|invalid (?:image|archive|signature)|malformed|corrupt|bad zip/i,'파일을 읽지 못했습니다. 파일이 손상되었는지 확인하세요.'],
  [/missing font|font .*not found/i,'사용한 글꼴을 찾지 못했습니다. 글꼴을 확인하세요.'],
  [/overset|text overflow/i,'글상자에 들어가지 않은 글자가 있습니다. 글상자를 늘리거나 글자 크기를 줄이세요.'],
  [/missing link|broken link|linked .*not found/i,'연결한 원본 파일을 찾지 못했습니다. 파일 위치를 확인하세요.'],
  [/low resolution/i,'해상도가 낮아 출력이 흐릿할 수 있습니다.'],
  [/webgl|gpu device|graphics context/i,'그래픽 화면을 준비하지 못했습니다. 편집기를 다시 여세요.'],
  [/not available|disabled|not enabled/i,'현재 선택 상태에서는 이 명령을 사용할 수 없습니다.'],
]
const parameters: Record<string,string> = {
  id:'개체 번호', feature:'작업 이름 또는 번호', material:'재질 이름', component:'구성요소 이름 또는 번호',
  keyword:'키워드', mask:'마스크 번호', track:'트랙 번호', clip:'클립 번호', group:'그룹 번호',
  layer:'레이어 번호', width:'너비', height:'높이', size:'크기', text:'텍스트', color:'색상',
  range:'셀 범위', sheet:'시트 이름', name:'이름', index:'위치', value:'값', target:'대상',
}

export function studioMessage(error: unknown, fallback='명령을 처리하지 못했습니다. 대상을 선택하고 입력값을 확인하세요.') {
  const raw=(error instanceof Error ? error.message : String(error ?? '')).replace(/^(?:(?:Type|Range|Runtime)?Error:\s*)+/,'')
  const originalPrefix = raw.match(/^\d+단계에서 중단했습니다\. \d+개 단계가 적용됐습니다\.\s*/)?.[0] || ''
  const text=raw.slice(originalPrefix.length)
  const en=language()==='en'
  const prefix=en?originalPrefix.replace(/^(\d+)단계에서 중단했습니다\. (\d+)개 단계가 적용됐습니다\.\s*/, 'Stopped at step $1. Steps applied: $2. '):originalPrefix
  const feedback=(message:string)=>prefix+label(message)
  if(text==='a bake is already running'||text==='Finish or cancel the current bake first.'||text==='진행 중인 베이크가 끝나거나 취소한 뒤 다시 시도하세요.')
    return prefix+(en?'Finish or cancel the current bake first.':'진행 중인 베이크가 끝날 때까지 기다리거나 취소하세요.')
  if(text==='Finish the brush stroke before baking.'||text==='브러시로 그리기를 마친 뒤 베이크를 시작하세요.')
    return prefix+(en?'Finish the brush stroke before baking.':'브러시로 그리기를 마친 뒤 베이크를 시작하세요.')
  if(text==='Use the File menu or open the model in a new tab.'||text==='파일 메뉴를 사용하거나 새 탭에서 모델을 여세요.')
    return prefix+(en?'Use the File menu or open the model in a new tab.':'파일 메뉴를 사용하거나 새 탭에서 모델을 여세요.')
  if(text==='Answer the project exit prompt before starting another bake')
    return prefix+(en?'Respond to the close prompt before baking.':'프로젝트 닫기 창에서 먼저 선택하세요.')
  if(en){
    const original=text.match(/^원래 형식인 (\.[a-z0-9]{1,16}) 확장자로 저장하세요\.$/i)
    if(original)return prefix+'Keep the '+original[1]+' extension when saving this file.'
    const unsupported=text.match(/^(\.[a-z0-9]{1,16}) 형식은 아직 지원하지 않습니다\. 다른 형식으로 내보내세요\.$/i)
    if(unsupported)return prefix+unsupported[1]+' is not supported yet. Export in a different format.'
  }
  if (/^[^a-zA-Z]*[가-힣]|^(?:3D|PDF|DXF|DWG|SVG|JSON|PNG|JPEG|ZIP|XLSX|PPTX|DOCX|Folio|Excel|WebGL)\b[^a-zA-Z]*[가-힣]/.test(text)) return feedback(text)
  // An engine may add its English category to Folio's own Korean error.
  const localized=text.replace(/^(?:(?:bad|invalid) parameters?(?: for `[^`]*`)?|command failed|invalid params):\s*/i,'')
  if (/^[가-힣]/.test(localized)) return feedback(localized)
  const png=text.match(/\bthis PNG is ([\d,]+ × [\d,]+ px)(?: \([^)]+\))?; PhotoCraft opens PNGs up to ([\d,]+(?: × [\d,]+)?) px( a side)?/i)
  if(png){
    const [,size,limit,each]=png
    const sides=each||limit.includes('×')
    if(en)return prefix+'This PNG is '+size+'. '+(sides?'Reduce it to '+limit+' px'+(each?' per side':'')+' or less.':'Reduce it to at most '+limit+' pixels in total.')
    return prefix+'PNG 크기가 '+size+'입니다. '+(sides?(each?'가로와 세로를 각각 ':'크기를 ')+limit+' px 이하로 줄여 주세요.':'전체 픽셀 수를 '+limit+' 이하로 줄여 주세요.')
  }
  const locked=text.match(/this edit would break sync: ([AVC]\d+) is sync-locked and has a clip in the way/i)?.[1]
  if(locked)return en?prefix+'A clip on '+locked+' blocks this change. Lock that track or turn off sync lock.':prefix+locked+' 트랙의 클립과 겹칩니다. 해당 트랙을 고정하거나 동기화 잠금을 해제하세요.'
  const commentCap=text.match(/\ba comment can have at most (\d{1,9}) paragraphs\b/i)
  if(commentCap)return en?prefix+'Split the comment into groups of at most '+Number(commentCap[1]).toLocaleString('en-US')+' paragraphs.':prefix+'메모 하나에는 최대 '+Number(commentCap[1]).toLocaleString('ko-KR')+'개 문단을 쓸 수 있습니다. 내용을 나눠서 입력하세요.'
  for(const [pattern,message] of choices) if(pattern.test(text))return feedback(message)
  const param = text.match(/\bmissing (?:required )?(?:field )?[`'"]?([\w.]+)/i)?.[1]
    || text.match(/\b([\w.]+)[`'"]? (?:id )?(?:(?:is )?required|must be\b)/i)?.[1]
    || (/invalid object id/i.test(text)?'id':'')
  if(param && Object.hasOwn(parameters,param))return en?prefix+'Check the '+param+' field.':prefix+parameters[param]+' 항목을 확인하세요.'
  if(/parameters?|invalid argument/i.test(text))return feedback('입력값의 형식과 범위를 확인하세요.')
  if (/[가-힣]/.test(text)&&!/\b(?:failed|missing|invalid|error|expected|could not)\b/i.test(text)) return feedback(text)
  return feedback(fallback)
}

const fields: Record<string,string> = {
  distance:'거리', area:'면적', perimeter:'둘레', radius:'반지름', diameter:'지름', total:'합계', changed:'변경', skipped:'건너뜀',
  charactersWithSpaces:'공백 포함 글자 수', lines:'줄', sheet:'시트', range:'범위', records:'레코드', rows:'행', columns:'열',
  name:'이름', title:'제목', label:'이름', author:'작성자', text:'내용', value:'값', width:'너비', height:'높이',
  size:'크기', x:'가로 위치', y:'세로 위치', opacity:'불투명도', angle:'각도', rotation:'회전', visible:'표시',
  locked:'잠금', selected:'선택', dirty:'수정됨', active:'활성', duration:'길이', frameRate:'프레임 속도',
  page:'페이지', count:'개수', pages:'페이지', pageCount:'페이지 수', words:'단어', paragraphs:'문단', characters:'글자',
  sheets:'시트', slides:'슬라이드', tracks:'트랙', frames:'프레임', clips:'클립', layers:'레이어', bodies:'입체',
  styles:'스타일', components:'구성요소', materials:'재질', fonts:'글꼴', items:'항목', paths:'패스', shapes:'도형',
  comments:'메모', markers:'마커', objects:'개체', nodes:'노드', entities:'도면 요소', effects:'효과',
  warnings:'경고', errors:'오류', history:'기록', undo:'실행 취소', redo:'다시 실행', id:'번호',
}
export function resultSummary(output: object): string[] {
  const lines:string[]=[]
  const en=language()==='en'
  const field=(key:string)=>!en?fields[key]:key==='id'?'ID':key.charAt(0).toUpperCase()+key.slice(1).replace(/[A-Z]/g,c=>' '+c.toLowerCase())
  const count=(n:number)=>n.toLocaleString(en?'en-US':'ko-KR')+(en?'':'개')
  for(const [key,value] of Object.entries(output)){
    if(Array.isArray(value)&&Object.hasOwn(fields,key)){
      lines.push(field(key)+' '+count(value.length))
      continue
    }
    if (Array.isArray(output)) {
      const name=typeof value==='string'?value:value?.name??value?.title??value?.label??value?.text
      if (typeof name==='string' && name.trim()) lines.push(name.slice(0,160))
      if (lines.length>=10) break
    } else if (Object.hasOwn(fields,key)&&value!=null) {
      const formatted=typeof value==='boolean'?label(value?'예':'아니요'):typeof value==='number'?value.toLocaleString(en?'en-US':'ko-KR',{maximumFractionDigits:4}):typeof value==='string'?value.slice(0,160):''
      if (formatted) lines.push(field(key)+'  '+formatted)
    }
  }
  if (Array.isArray(output)) lines.unshift((en?'Items ':'항목 ')+count(output.length))
  if(!lines.length)lines.push(label(Object.keys(output).length?'아래에서 상세 결과를 확인하세요.':'해당 항목이 없습니다.'))
  return lines.slice(0,12)
}
